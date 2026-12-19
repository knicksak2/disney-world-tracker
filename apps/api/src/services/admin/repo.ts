/**
 * Admin repository for operational queries and maintenance actions.
 *
 * Validates: Requirements 3, 5, 6, 7, 8, 9, 10, 11, 13
 */

import type { Redis } from 'ioredis';
import { PINS, PIN_SETS } from '@dwt/shared';
import type { DbPool } from '../../db/pool.js';
import type { SyncRunStatus, SyncRunOutcome } from '../catalog/repo.js';
import type { SamplingRunRow } from '../intelligence/IntelligenceRepo.js';
import { createReportsRepo } from '../photos/reportsRepo.js';
import {
  evaluatePinSetHealth,
  summarizePinAwards,
  type PinAwardCountRow,
  type PinSetHealthRow,
} from '../pins/evaluator.js';
import { toEvalExperience, type ExperienceRow } from '../pins/repo.js';
import {
  USER_DIRECTORY_PAGE_SIZE,
  computePagination,
  deriveOnboardingStatus,
  escapeLikePattern,
  parseUserDirectoryQuery,
  type AdminOnboardingStatus,
  type AdminUserDirectoryFilter,
  type AdminUserDirectorySort,
} from './userDirectory.js';

export {
  USER_DIRECTORY_PAGE_SIZE,
  type AdminOnboardingStatus,
  type AdminUserDirectoryFilter,
  type AdminUserDirectorySort,
};

// ---------------------------------------------------------------------------
// Configuration & Constants (from design.md)
// ---------------------------------------------------------------------------

export const RECENT_SYNC_RUNS_LIMIT = 20;
export const RECENT_SAMPLING_RUNS_LIMIT = 20;
export const TOP_EXPERIENCE_ACCURACY_LIMIT = 50;
export const TOP_WEATHER_SENSITIVITY_LIMIT = 50;
export const TOP_RIDE_CASCADE_LIMIT = 50;
export const TOP_BASELINE_COVERAGE_LIMIT = 20;
export const CROWD_INDEX_HISTORY_DAYS = 14;
export const WAIT_FORECAST_HISTORY_LIMIT = 200;
export const RECENT_PUSH_DELIVERY_LIMIT = 100;
export const PUSH_DELIVERY_LOOKBACK_HOURS = 24;
export const GROWTH_DAILY_LOOKBACK_DAYS = 7;
export const SAMPLING_HEALTH_STALE_MINUTES = 30;
export const NEON_FREE_TIER_BYTES = 536_870_912; // 0.5 GB
export const UPSTASH_FREE_TIER_DAILY_COMMANDS = 10_000;
export const PUSH_DELIVERY_LOG_RETENTION_DAYS = 30;

// ---------------------------------------------------------------------------
// Data transfer types
// ---------------------------------------------------------------------------

export interface SyncRunRow {
  readonly id: string;
  readonly status: SyncRunStatus;
  readonly outcome: SyncRunOutcome | null;
  readonly started_at: string | Date;
  readonly completed_at: string | Date | null;
  readonly error_message: string | null;
  readonly entities_processed: number | null;
}

export interface CatalogDataQuality {
  readonly missingImageUrlCount: number;
  readonly missingCoordinatesCount: number;
  readonly unresolvedEntityCount: number;
}

export interface ForecastAccuracyRow {
  readonly park: string;
  readonly leadDays: number;
  readonly mae: number | null;
  readonly bias: number | null;
  readonly sampleCount: number;
}

export interface WaitForecastAccuracyWithNameRow {
  readonly experienceId: string;
  readonly name: string;
  readonly park: string;
  readonly leadDays: number;
  readonly mae: number | null;
  readonly bias: number | null;
  readonly sampleCount: number;
  readonly challengerMae?: number | null;
  readonly challengerBias?: number | null;
  readonly challengerSampleCount?: number | null;
}

export interface WaitForecastLogRow {
  readonly experienceId: string;
  readonly targetDate: string;
  readonly targetHour: number;
  readonly predictedWaitMinutes: number | null;
  readonly actualWaitMinutes: number | null;
  readonly errorMinutes: number | null;
}

export interface RideBaselineCoverage {
  readonly totalExperiences: number;
  readonly establishedCount: number;
  readonly coldStartCount: number;
  readonly coveragePercent: number;
  readonly topDensityExperiences: readonly {
    readonly experienceId: string;
    readonly name: string;
    readonly populatedBuckets: number;
  }[];
}

export interface WeatherSensitivityWithNameRow {
  readonly experienceId: string;
  readonly name: string;
  readonly condition: string;
  readonly waitMultiplier: number;
  readonly sampleCount: number;
}

export interface RideCascadeWithNamesRow {
  readonly downExperienceId: string;
  readonly downExperienceName: string;
  readonly affectedExperienceId: string;
  readonly affectedExperienceName: string;
  readonly waitDelta: number;
  readonly waitPctDelta: number;
  readonly baselineWait: number;
  readonly sampleCount: number;
}

export interface ShowTimePatternWithNameRow {
  readonly experienceId: string;
  readonly name: string;
  readonly dayOfWeek: number;
  readonly startMinutes: number;
  readonly frequency: number;
  readonly sampleCount: number;
}

export interface ParkCrowdIndexRow {
  readonly park: string;
  readonly date: string;
  readonly crowdIndex: number;
  readonly dailyAvgWait?: number;
  readonly sampleCount?: number;
}

export interface DatabaseTableSize {
  readonly tableName: string;
  readonly sizeBytes: number;
  readonly prettySize: string;
}

export interface DatabaseSizeSnapshot {
  readonly totalSizeBytes: number;
  readonly prettyTotalSize: string;
  readonly percentOfBudget: number;
  readonly topTables: readonly DatabaseTableSize[];
}

export interface RedisCommandBudget {
  readonly totalCommands: number;
  readonly percentOfBudget: number;
}

export interface LockoutRow {
  readonly userId: string;
  readonly email: string | null;
  readonly failedAttempts: number;
  readonly lockedUntilMs: number | null;
  readonly isPermanent: boolean;
}

export interface PushDeliveryRow {
  readonly id: string;
  readonly occurredAt: string;
  readonly userId: string;
  readonly status: 'ok' | 'device_unregistered' | 'error';
  readonly notificationKind: string;
}

export interface PushDeliveryCounts {
  readonly total: number;
  readonly ok: number;
  readonly deviceUnregistered: number;
  readonly error: number;
}

/** A tombstone is never returned to admin (account-deletion R5.7). */
export type AdminDeletionState = 'active' | 'pending_deletion' | 'purging';

export interface AdminUserOnboarding {
  readonly status: AdminOnboardingStatus;
  readonly initialIntent: string | null;
  readonly selectedPark: string | null;
  readonly completedAt: string | null;
  readonly skippedAt: string | null;
  readonly grandfatheredAt: string | null;
}

export interface AdminUserModeration {
  readonly photoUploadStrikes: number;
  readonly lastPhotoStrikeAt: string | null;
  readonly isPhotoBanned: boolean;
  readonly photoBanReason: string | null;
  readonly photoBannedAt: string | null;
  readonly isMickeyBanned: boolean;
  readonly mickeyBanReason: string | null;
  readonly mickeyBannedAt: string | null;
  readonly blockingCount: number;
  readonly blockedByCount: number;
}

export interface AdminUserDirectoryQuery {
  readonly search?: string;
  readonly filter?: AdminUserDirectoryFilter;
  readonly sort?: AdminUserDirectorySort;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface AdminUserDirectoryRow {
  readonly id: string;
  readonly email: string;
  readonly displayName: string | null;
  readonly createdAt: string;
  readonly lastActiveAt: string | null;
  readonly deletionState: AdminDeletionState;
  readonly purgeAttempts: number;
  readonly onboardingStatus: AdminOnboardingStatus;
  readonly onboardingIntent: string | null;
  readonly completionCount: number;
  readonly foodLogCount: number;
  readonly tripCount: number;
  readonly photoUploadStrikes: number;
  readonly isPhotoBanned: boolean;
  readonly isMickeyBanned: boolean;
}

export interface AdminUserDirectoryPage {
  readonly rows: readonly AdminUserDirectoryRow[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
}

export interface AdminUserSummary {
  readonly id: string;
  readonly email: string;
  readonly createdAt: string;
  readonly displayName: string | null;
  readonly lastActiveAt: string | null;
  /** Lifecycle state of the account; admin sees a pending account with its status (R5.7). */
  readonly deletionState: AdminDeletionState;
  /** ISO-8601 UTC; non-null iff `deletionState` is not `active`. */
  readonly deletionRequestedAt: string | null;
  /** ISO-8601 UTC; non-null iff `deletionState` is not `active`. */
  readonly scheduledPurgeAt: string | null;
  /** `users.purge_stage`, 0..4. */
  readonly purgeStage: number;
  /** `users.purge_attempts`; above zero means the purge is failing (R8.12). */
  readonly purgeAttempts: number;
  readonly onboarding: AdminUserOnboarding;
  readonly completionCount: number;
  readonly ratingCount: number;
  readonly noteCount: number;
  readonly friendCount: number;
  readonly tripCount: number;
  readonly activeSessionCount: number;
  readonly foodLogCount: number;
  readonly pinsUnlockedCount: number;
  readonly pinsClaimedCount: number;
  readonly photoCount: number;
  readonly mickeysFoundCount: number;
  readonly mickeysSubmittedCount: number;
  readonly customListCount: number;
  readonly favoriteCount: number;
  readonly moderation: AdminUserModeration;
  readonly recentPushRegistrations: readonly {
    readonly id: string;
    readonly status: string;
    readonly updatedAt: string;
  }[];
}

export interface GrowthTotals {
  /** Active accounts only: pending, purging and tombstone rows are excluded (account-deletion R17.2). */
  readonly totalUsers: number;
  /** Accounts in `pending_deletion` (`purging` is excluded: already past restore). */
  readonly pendingDeletionCount: number;
  /** Newest `account_deletion_ledger.purged_at`, ISO-8601 UTC, or null when the ledger is empty. */
  readonly lastPurgeAt: string | null;
  readonly totalTrips: number;
  readonly totalCompletions: number;
  readonly totalRatings: number;
  readonly totalFriendships: number;
  readonly totalNotes: number;
  readonly totalFoodLogs: number;
}

/** One UTC day of the purge ledger: a count, never an identity (the ledger has no user column). */
export interface PurgeLedgerDay {
  /** `YYYY-MM-DD`, UTC. */
  readonly dayUtc: string;
  readonly count: number;
}

export interface DailyGrowthRow {
  readonly date: string;
  readonly newUsers: number;
  readonly newCompletions: number;
  readonly newRatings: number;
  readonly newNotes: number;
  readonly newTrips: number;
  readonly newFoodLogs: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(2)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

interface AdminUserBaseRow {
  readonly id: string;
  readonly email: string;
  readonly created_at: string;
  readonly display_name: string | null;
  readonly deletion_state: AdminDeletionState;
  readonly deletion_requested_at: string | null;
  readonly scheduled_purge_at: string | null;
  readonly purge_stage: number | string;
  readonly purge_attempts: number | string;
  readonly onboarding_initial_intent: string | null;
  readonly onboarding_selected_park: string | null;
  readonly onboarding_completed_at: string | null;
  readonly onboarding_skipped_at: string | null;
  readonly onboarding_grandfathered_at: string | null;
  readonly photo_upload_strikes: number | string | null;
  readonly last_photo_strike_at: string | null;
  readonly is_photo_banned: boolean;
  readonly photo_ban_reason: string | null;
  readonly photo_banned_at: string | null;
  readonly is_mickey_banned: boolean;
  readonly mickey_ban_reason: string | null;
  readonly mickey_banned_at: string | null;
}

const ADMIN_USER_BASE_SELECT = `
  SELECT
    u.id,
    u.email,
    to_char(u.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
    p.display_name,
    u.deletion_state,
    to_char(u.deletion_requested_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS deletion_requested_at,
    to_char(u.scheduled_purge_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS scheduled_purge_at,
    u.purge_stage,
    u.purge_attempts,
    o.initial_intent AS onboarding_initial_intent,
    o.selected_park AS onboarding_selected_park,
    to_char(o.completed_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS onboarding_completed_at,
    to_char(o.skipped_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS onboarding_skipped_at,
    to_char(o.grandfathered_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS onboarding_grandfathered_at,
    COALESCE(pus.upheld_count, 0)::int AS photo_upload_strikes,
    to_char(pus.last_upheld_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_photo_strike_at,
    (pub.user_id IS NOT NULL) AS is_photo_banned,
    pub.reason AS photo_ban_reason,
    to_char(pub.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS photo_banned_at,
    (msb.user_id IS NOT NULL) AS is_mickey_banned,
    msb.reason AS mickey_ban_reason,
    to_char(msb.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS mickey_banned_at
  FROM users u
  LEFT JOIN profiles p ON p.user_id = u.id
  LEFT JOIN user_onboarding o ON o.user_id = u.id
  LEFT JOIN photo_upload_strikes pus ON pus.user_id = u.id
  LEFT JOIN photo_upload_bans pub ON pub.user_id = u.id
  LEFT JOIN mickey_submission_bans msb ON msb.user_id = u.id
`;

interface AdminUserStatsRow {
  readonly completion_count: number | string;
  readonly rating_count: number | string;
  readonly note_count: number | string;
  readonly friend_count: number | string;
  readonly active_session_count: number | string;
  readonly last_active_at: string | null;
  readonly food_log_count: number | string;
  readonly pins_unlocked_count: number | string;
  readonly pins_claimed_count: number | string;
  readonly photo_count: number | string;
  readonly mickeys_found_count: number | string;
  readonly mickeys_submitted_count: number | string;
  readonly food_list_count: number | string;
  readonly experience_list_count: number | string;
  readonly favorite_count: number | string;
  readonly blocking_count: number | string;
  readonly blocked_by_count: number | string;
}

async function hydrateUserSummary(
  pool: DbPool,
  row: AdminUserBaseRow,
): Promise<AdminUserSummary> {
  const userId = row.id;

  const [statsRes, tripsRes, pushRes] = await Promise.all([
    pool.query<AdminUserStatsRow>(`
      SELECT
        comp.completion_count,
        rat.rating_count,
        nt.note_count,
        fr.friend_count,
        sess_act.active_session_count,
        sess_last.last_active_at,
        food.food_log_count,
        pins.pins_unlocked_count,
        pins.pins_claimed_count,
        ph.photo_count,
        mp.mickeys_found_count,
        hm.mickeys_submitted_count,
        fl.food_list_count,
        el.experience_list_count,
        fav.favorite_count,
        blk_out.blocking_count,
        blk_in.blocked_by_count
      FROM (SELECT COUNT(*)::int AS completion_count FROM completions WHERE user_id = $1) comp
      INNER JOIN (SELECT COUNT(*)::int AS rating_count FROM ratings WHERE user_id = $1) rat ON TRUE
      INNER JOIN (SELECT COUNT(*)::int AS note_count FROM notes WHERE user_id = $1) nt ON TRUE
      INNER JOIN (SELECT COUNT(*)::int AS friend_count FROM friendships WHERE user_lo_id = $1 OR user_hi_id = $1) fr ON TRUE
      INNER JOIN (SELECT COUNT(*)::int AS active_session_count FROM sessions WHERE user_id = $1 AND revoked_at IS NULL AND absolute_expires_at > now()) sess_act ON TRUE
      INNER JOIN (SELECT to_char(MAX(last_seen_at), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_active_at FROM sessions WHERE user_id = $1) sess_last ON TRUE
      INNER JOIN (SELECT COUNT(*)::int AS food_log_count FROM food_item_logs WHERE user_id = $1) food ON TRUE
      INNER JOIN (SELECT COUNT(*)::int AS pins_unlocked_count, COUNT(claimed_at)::int AS pins_claimed_count FROM user_pins WHERE user_id = $1) pins ON TRUE
      INNER JOIN (SELECT COUNT(*)::int AS photo_count FROM photos WHERE owner_id = $1 AND status <> 'deleted') ph ON TRUE
      INNER JOIN (SELECT COUNT(*)::int AS mickeys_found_count FROM mickey_progress WHERE user_id = $1 AND found_at IS NOT NULL) mp ON TRUE
      INNER JOIN (SELECT COUNT(*)::int AS mickeys_submitted_count FROM hidden_mickeys WHERE submitter_id = $1) hm ON TRUE
      INNER JOIN (SELECT COUNT(*)::int AS food_list_count FROM food_lists WHERE owner_id = $1) fl ON TRUE
      INNER JOIN (SELECT COUNT(*)::int AS experience_list_count FROM experience_lists WHERE owner_id = $1) el ON TRUE
      INNER JOIN (SELECT COUNT(*)::int AS favorite_count FROM experience_favorites WHERE user_id = $1) fav ON TRUE
      INNER JOIN (SELECT COUNT(*)::int AS blocking_count FROM user_blocks WHERE blocker_id = $1) blk_out ON TRUE
      INNER JOIN (SELECT COUNT(*)::int AS blocked_by_count FROM user_blocks WHERE blocked_id = $1) blk_in ON TRUE
    `, [userId]),
    pool.query<{ trip_id: string }>(`
      SELECT id AS trip_id FROM trips WHERE creator_id = $1
      UNION
      SELECT trip_id FROM trip_memberships WHERE user_id = $1
    `, [userId]),
    pool.query<{
      id: string;
      status: string;
      updated_at: string;
    }>(`
      SELECT
        id,
        status,
        to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at
      FROM push_registrations
      WHERE user_id = $1
      ORDER BY updated_at DESC
      LIMIT 5
    `, [userId]),
  ]);

  const stats = statsRes.rows[0]!;
  const onboardingCompletedAt = row.onboarding_completed_at ?? null;
  const onboardingSkippedAt = row.onboarding_skipped_at ?? null;
  const onboardingGrandfatheredAt = row.onboarding_grandfathered_at ?? null;

  return {
    id: row.id,
    email: row.email,
    createdAt: row.created_at,
    displayName: row.display_name ?? null,
    lastActiveAt: stats.last_active_at ?? null,
    deletionState: row.deletion_state,
    deletionRequestedAt: row.deletion_requested_at ?? null,
    scheduledPurgeAt: row.scheduled_purge_at ?? null,
    purgeStage: Number(row.purge_stage),
    purgeAttempts: Number(row.purge_attempts),
    onboarding: {
      status: deriveOnboardingStatus({
        completedAt: onboardingCompletedAt,
        skippedAt: onboardingSkippedAt,
        grandfatheredAt: onboardingGrandfatheredAt,
      }),
      initialIntent: row.onboarding_initial_intent ?? null,
      selectedPark: row.onboarding_selected_park ?? null,
      completedAt: onboardingCompletedAt,
      skippedAt: onboardingSkippedAt,
      grandfatheredAt: onboardingGrandfatheredAt,
    },
    completionCount: Number(stats.completion_count),
    ratingCount: Number(stats.rating_count),
    noteCount: Number(stats.note_count),
    friendCount: Number(stats.friend_count),
    tripCount: tripsRes.rows.length,
    activeSessionCount: Number(stats.active_session_count),
    foodLogCount: Number(stats.food_log_count),
    pinsUnlockedCount: Number(stats.pins_unlocked_count),
    pinsClaimedCount: Number(stats.pins_claimed_count),
    photoCount: Number(stats.photo_count),
    mickeysFoundCount: Number(stats.mickeys_found_count),
    mickeysSubmittedCount: Number(stats.mickeys_submitted_count),
    customListCount: Number(stats.food_list_count) + Number(stats.experience_list_count),
    favoriteCount: Number(stats.favorite_count),
    moderation: {
      photoUploadStrikes: Number(row.photo_upload_strikes ?? 0),
      lastPhotoStrikeAt: row.last_photo_strike_at ?? null,
      isPhotoBanned: Boolean(row.is_photo_banned),
      photoBanReason: row.photo_ban_reason ?? null,
      photoBannedAt: row.photo_banned_at ?? null,
      isMickeyBanned: Boolean(row.is_mickey_banned),
      mickeyBanReason: row.mickey_ban_reason ?? null,
      mickeyBannedAt: row.mickey_banned_at ?? null,
      blockingCount: Number(stats.blocking_count),
      blockedByCount: Number(stats.blocked_by_count),
    },
    recentPushRegistrations: pushRes.rows.map((p) => ({
      id: p.id,
      status: p.status,
      updatedAt: p.updated_at,
    })),
  };
}

export interface AdminPhotoQueueItem {
  readonly id: string;
  readonly targetKind: string;
  readonly status: string;
  readonly ownerId: string | null;
  readonly uploaderName: string | null;
  readonly avatarPreset: string | null;
  readonly createdAt: Date;
  readonly objectKey: string;
  readonly thumbKey: string;
  readonly visionFields: unknown | null;
  readonly reportCount: number;
  readonly reportReasons: readonly string[];
}

export interface PhotoUsageDailyRow {
  readonly day: string | Date;
  readonly uploads: number;
  readonly uploadBytes: number;
  readonly harmCalls: number;
  readonly visionCalls: number;
  readonly visionPromptTokens: number;
  readonly visionOutputTokens: number;
  readonly rejections: number;
  readonly needsReview: number;
  readonly exifPresent: number;
}

export interface PinSystemSummary {
  readonly catalogTotal: number;
  readonly setTotal: number;
  readonly byTier: Readonly<Record<string, number>>;
  readonly byTrack: Readonly<Record<string, number>>;
  readonly activeUsers: number;
  readonly totalUnlocked: number;
  readonly totalClaimed: number;
  readonly usersWithUnlockedPins: number;
  readonly showcasePlacements: number;
  readonly showcaseUsers: number;
  readonly setHealth: readonly PinSetHealthRow[];
  readonly awardsByPin: readonly PinAwardCountRow[];
}

// ---------------------------------------------------------------------------
// AdminRepo Interface
// ---------------------------------------------------------------------------

export interface AdminRepo {
  // Requirement 3 — Catalog & Sync
  getRecentSyncRuns(limit?: number): Promise<readonly SyncRunRow[]>;
  getCatalogDataQuality(
    resolveMap?: ReadonlyMap<string, string>,
  ): Promise<CatalogDataQuality>;

  // Requirement 5/6 — Intelligence
  getParkForecastAccuracies(): Promise<readonly ForecastAccuracyRow[]>;
  getTopWaitForecastAccuracies(
    limit?: number,
  ): Promise<readonly WaitForecastAccuracyWithNameRow[]>;
  getWaitForecastHistory(
    experienceId: string,
    limit?: number,
  ): Promise<readonly WaitForecastLogRow[]>;
  getRideBaselineCoverage(): Promise<RideBaselineCoverage>;
  getTopWeatherSensitivities(
    limit?: number,
  ): Promise<readonly WeatherSensitivityWithNameRow[]>;
  getTopRideCascades(
    limit?: number,
  ): Promise<readonly RideCascadeWithNamesRow[]>;
  getShowTimePatterns(): Promise<readonly ShowTimePatternWithNameRow[]>;
  getParkCrowdIndexHistory(
    park: string,
    days?: number,
  ): Promise<readonly ParkCrowdIndexRow[]>;

  // Requirement 7 — Sampling & derived-stats health
  getRecentSamplingRuns(limit?: number): Promise<readonly SamplingRunRow[]>;

  // Requirement 8 — Infra budget
  getDatabaseSizeSnapshot(): Promise<DatabaseSizeSnapshot>;
  getRedisCommandBudget(): Promise<RedisCommandBudget | null>;

  // Requirement 9 — Lockouts
  getActiveLockouts(): Promise<readonly LockoutRow[]>;
  clearLockout(userId: string): Promise<boolean>;

  // Requirement 10 — Push delivery
  getRecentPushDeliveries(limit?: number): Promise<readonly PushDeliveryRow[]>;
  getPushDeliveryCounts(sinceHours?: number): Promise<PushDeliveryCounts>;
  prunePushDeliveryLog(days?: number): Promise<number>;

  // Requirement 11 & 22 — User directory, lookup, and enriched detail
  listUsers(query?: AdminUserDirectoryQuery): Promise<AdminUserDirectoryPage>;
  findUserByEmail(email: string): Promise<AdminUserSummary | null>;
  findUserById(userId: string): Promise<AdminUserSummary | null>;
  getUserLockout(userId: string): Promise<LockoutRow | null>;
  revokeAllSessions(userId: string): Promise<number>;
  userExists(userId: string): Promise<boolean>;

  // Helpers
  getExperience(experienceId: string): Promise<{ id: string; name: string } | null>;

  // Requirement 13 — Growth
  getGrowthTotals(): Promise<GrowthTotals>;
  getDailyGrowth(days?: number): Promise<readonly DailyGrowthRow[]>;
  /** Purges per UTC day for the trailing `days` (default 7), zero-filled, oldest first. */
  getPurgeLedgerDaily(days?: number): Promise<readonly PurgeLedgerDay[]>;

  // Requirement 18 — Photos
  listPhotoQueue(): Promise<readonly AdminPhotoQueueItem[]>;
  getPhotoUsage(days?: number): Promise<readonly PhotoUsageDailyRow[]>;
  restorePhoto(photoId: string): Promise<boolean>;
  removePhoto(photoId: string): Promise<{ removed: boolean; ownerId: string | null }>;
  dismissPhotoReports(photoId: string): Promise<number>;
  banUploader(photoId: string, reason?: string | null): Promise<{ banned: boolean; userId: string | null }>;
  getUploaderStrikes(photoId: string): Promise<number>;

  // Requirement 21 — Pins & Achievements
  getPinSystemSummary(): Promise<PinSystemSummary>;
}

export function createAdminRepo(pool: DbPool, redis: Redis): AdminRepo {
  return {
    async getRecentSyncRuns(limit = RECENT_SYNC_RUNS_LIMIT): Promise<readonly SyncRunRow[]> {
      const res = await pool.query<{
        id: string;
        status: SyncRunStatus;
        outcome: SyncRunOutcome | null;
        started_at: Date;
        completed_at: Date | null;
        error_message: string | null;
        entities_processed: number | null;
      }>(`
        SELECT
          id,
          status,
          outcome,
          started_at,
          finished_at AS completed_at,
          error_message,
          entities_processed
        FROM catalog_sync_runs
        ORDER BY started_at DESC
        LIMIT $1
      `, [limit]);
      return res.rows;
    },

    async getCatalogDataQuality(
      resolveMap?: ReadonlyMap<string, string>,
    ): Promise<CatalogDataQuality> {
      const result = await pool.query<{
        missing_image_url_count: string;
        missing_coordinates_count: string;
      }>(`
        SELECT
          COUNT(*) FILTER (WHERE image_url IS NULL)::int AS missing_image_url_count,
          COUNT(*) FILTER (WHERE latitude IS NULL OR longitude IS NULL)::int AS missing_coordinates_count
        FROM experiences
        WHERE active = TRUE
      `);
      const missingImageUrlCount = parseInt(result.rows[0]?.missing_image_url_count ?? '0', 10);
      const missingCoordinatesCount = parseInt(result.rows[0]?.missing_coordinates_count ?? '0', 10);

      let unresolvedEntityCount = 0;
      if (resolveMap !== undefined) {
        const experiencesResult = await pool.query<{ upstream_entity_id: string }>(`
          SELECT upstream_entity_id FROM experiences WHERE active = TRUE
        `);
        for (const row of experiencesResult.rows) {
          if (!resolveMap.has(row.upstream_entity_id)) {
            unresolvedEntityCount++;
          }
        }
      }

      return {
        missingImageUrlCount,
        missingCoordinatesCount,
        unresolvedEntityCount,
      };
    },

    async getParkForecastAccuracies(): Promise<readonly ForecastAccuracyRow[]> {
      const res = await pool.query<{
        park: string;
        lead_days: number;
        mae: number | null;
        bias: number | null;
        sample_count: number;
      }>(`
        SELECT
          park,
          lead_days,
          mae,
          bias,
          sample_count
        FROM crowd_forecast_accuracy
        ORDER BY park ASC, lead_days ASC
      `);
      return res.rows.map((r) => ({
        park: r.park,
        leadDays: r.lead_days,
        mae: r.mae !== null ? Number(r.mae) : null,
        bias: r.bias !== null ? Number(r.bias) : null,
        sampleCount: Number(r.sample_count),
      }));
    },

    async getTopWaitForecastAccuracies(
      limit = TOP_EXPERIENCE_ACCURACY_LIMIT,
    ): Promise<readonly WaitForecastAccuracyWithNameRow[]> {
      const res = await pool.query<{
        experience_id: string;
        name: string;
        park: string;
        lead_days: number;
        mae: number | null;
        bias: number | null;
        sample_count: number;
        challenger_mae: number | null;
        challenger_bias: number | null;
        challenger_sample_count: number;
      }>(`
        SELECT
          w.experience_id,
          e.name,
          e.park,
          w.lead_days,
          w.mae,
          w.bias,
          w.sample_count,
          w.challenger_mae,
          w.challenger_bias,
          w.challenger_sample_count
        FROM wait_forecast_accuracy w
        JOIN experiences e ON e.id = w.experience_id
        ORDER BY w.sample_count DESC
        LIMIT $1
      `, [limit]);
      return res.rows.map((r) => ({
        experienceId: r.experience_id,
        name: r.name,
        park: r.park,
        leadDays: r.lead_days,
        mae: r.mae !== null ? Number(r.mae) : null,
        bias: r.bias !== null ? Number(r.bias) : null,
        sampleCount: Number(r.sample_count),
        challengerMae: r.challenger_mae !== null && r.challenger_mae !== undefined ? Number(r.challenger_mae) : null,
        challengerBias: r.challenger_bias !== null && r.challenger_bias !== undefined ? Number(r.challenger_bias) : null,
        challengerSampleCount: r.challenger_sample_count !== null && r.challenger_sample_count !== undefined ? Number(r.challenger_sample_count) : null,
      }));
    },

    async getWaitForecastHistory(
      experienceId: string,
      limit = WAIT_FORECAST_HISTORY_LIMIT,
    ): Promise<readonly WaitForecastLogRow[]> {
      const res = await pool.query<{
        experience_id: string;
        target_date: string;
        target_hour: number;
        predicted_wait_minutes: number | null;
        actual_wait_minutes: number | null;
        error_minutes: number | null;
      }>(`
        SELECT
          experience_id,
          to_char(date, 'YYYY-MM-DD') AS target_date,
          hour AS target_hour,
          predicted_wait_minutes,
          observed_wait_minutes AS actual_wait_minutes,
          error AS error_minutes
        FROM wait_forecast_log
        WHERE experience_id = $1
        ORDER BY date DESC, hour DESC
        LIMIT $2
      `, [experienceId, limit]);
      return res.rows.map((r) => ({
        experienceId: r.experience_id,
        targetDate: r.target_date,
        targetHour: r.target_hour,
        predictedWaitMinutes: r.predicted_wait_minutes,
        actualWaitMinutes: r.actual_wait_minutes,
        errorMinutes: r.error_minutes,
      }));
    },

    async getExperience(experienceId: string): Promise<{ id: string; name: string } | null> {
      const res = await pool.query<{ id: string; name: string }>(
        `SELECT id, name FROM experiences WHERE id = $1`,
        [experienceId],
      );
      const row = res.rows[0];
      return row ? { id: row.id, name: row.name } : null;
    },

    async getRideBaselineCoverage(): Promise<RideBaselineCoverage> {
      const res = await pool.query<{
        id: string;
        name: string;
        established_buckets: string;
        populated_buckets: string;
      }>(`
        WITH exp AS (
          SELECT id, name FROM experiences WHERE active = TRUE AND category = 'Ride'
        ),
        counts AS (
          SELECT
            experience_id,
            COUNT(*) FILTER (WHERE baseline_wait_minutes IS NOT NULL)::int AS established_buckets,
            COUNT(*) FILTER (WHERE sample_count > 0)::int AS populated_buckets
          FROM ride_shapes
          GROUP BY experience_id
        )
        SELECT
          e.id,
          e.name,
          COALESCE(c.established_buckets, 0) AS established_buckets,
          COALESCE(c.populated_buckets, 0) AS populated_buckets
        FROM exp e
        LEFT JOIN counts c ON c.experience_id = e.id
      `);

      const totalExperiences = res.rows.length;
      let establishedCount = 0;
      for (const row of res.rows) {
        if (parseInt(row.established_buckets, 10) > 0) {
          establishedCount++;
        }
      }
      const coldStartCount = totalExperiences - establishedCount;
      const coveragePercent =
        totalExperiences > 0 ? Number(((establishedCount / totalExperiences) * 100).toFixed(1)) : 0;

      const topDensityExperiences = res.rows
        .map((r) => ({
          experienceId: r.id,
          name: r.name,
          populatedBuckets: parseInt(r.populated_buckets, 10),
        }))
        .sort((a, b) => b.populatedBuckets - a.populatedBuckets)
        .slice(0, TOP_BASELINE_COVERAGE_LIMIT);

      return {
        totalExperiences,
        establishedCount,
        coldStartCount,
        coveragePercent,
        topDensityExperiences,
      };
    },

    async getTopWeatherSensitivities(
      limit = TOP_WEATHER_SENSITIVITY_LIMIT,
    ): Promise<readonly WeatherSensitivityWithNameRow[]> {
      const res = await pool.query<{
        experience_id: string;
        name: string;
        condition: string;
        wait_multiplier: number;
        sample_count: number;
      }>(`
        SELECT
          w.experience_id,
          e.name,
          w.condition,
          w.wait_multiplier,
          w.sample_count
        FROM experience_weather_sensitivity w
        JOIN experiences e ON e.id = w.experience_id
        ORDER BY w.sample_count DESC
        LIMIT $1
      `, [limit]);
      return res.rows.map((r) => ({
        experienceId: r.experience_id,
        name: r.name,
        condition: r.condition,
        waitMultiplier: r.wait_multiplier,
        sampleCount: r.sample_count,
      }));
    },

    async getTopRideCascades(
      limit = TOP_RIDE_CASCADE_LIMIT,
    ): Promise<readonly RideCascadeWithNamesRow[]> {
      const res = await pool.query<{
        down_experience_id: string;
        down_name: string;
        affected_experience_id: string;
        affected_name: string;
        wait_delta: number;
        wait_pct_delta: number;
        baseline_wait: number;
        sample_count: number;
      }>(`
        SELECT
          c.down_experience_id,
          e1.name AS down_name,
          c.affected_experience_id,
          e2.name AS affected_name,
          c.wait_delta,
          c.wait_pct_delta,
          c.baseline_wait,
          c.sample_count
        FROM ride_cascade c
        JOIN experiences e1 ON e1.id = c.down_experience_id
        JOIN experiences e2 ON e2.id = c.affected_experience_id
        ORDER BY c.sample_count DESC
        LIMIT $1
      `, [limit]);
      return res.rows.map((r) => ({
        downExperienceId: r.down_experience_id,
        downExperienceName: r.down_name,
        affectedExperienceId: r.affected_experience_id,
        affectedExperienceName: r.affected_name,
        waitDelta: r.wait_delta,
        waitPctDelta: r.wait_pct_delta,
        baselineWait: r.baseline_wait,
        sampleCount: r.sample_count,
      }));
    },

    async getShowTimePatterns(): Promise<readonly ShowTimePatternWithNameRow[]> {
      const res = await pool.query<{
        experience_id: string;
        name: string;
        day_of_week: number;
        start_minutes: number;
        frequency: number;
        sample_count: number;
      }>(`
        SELECT
          s.experience_id,
          e.name,
          s.day_of_week,
          s.start_minutes,
          s.frequency,
          s.sample_count
        FROM show_time_patterns s
        JOIN experiences e ON e.id = s.experience_id
        ORDER BY s.sample_count DESC
      `);
      return res.rows.map((r) => ({
        experienceId: r.experience_id,
        name: r.name,
        dayOfWeek: r.day_of_week,
        startMinutes: r.start_minutes,
        frequency: r.frequency,
        sampleCount: r.sample_count,
      }));
    },

    async getParkCrowdIndexHistory(
      park: string,
      days = CROWD_INDEX_HISTORY_DAYS,
    ): Promise<readonly ParkCrowdIndexRow[]> {
      const res = await pool.query<{
        park: string;
        date: string;
        crowd_index: number;
        daily_avg_wait: number;
        sample_count: number;
      }>(`
        SELECT
          park,
          to_char(date, 'YYYY-MM-DD') AS date,
          crowd_index,
          daily_avg_wait,
          sample_count
        FROM park_crowd_index
        WHERE park = $1
        ORDER BY date DESC
        LIMIT $2
      `, [park, days]);
      return res.rows.map((r) => ({
        park: r.park,
        date: r.date,
        crowdIndex: r.crowd_index,
        dailyAvgWait: r.daily_avg_wait,
        sampleCount: r.sample_count,
      }));
    },

    async getRecentSamplingRuns(
      limit = RECENT_SAMPLING_RUNS_LIMIT,
    ): Promise<readonly SamplingRunRow[]> {
      const res = await pool.query<SamplingRunRow>(`
        SELECT
          id,
          started_at,
          completed_at,
          outcome,
          error_message,
          parks_sampled_count,
          experiences_mapped_count,
          wait_samples_recorded_count,
          unmapped_with_wait_count,
          unmapped_sample
        FROM sampling_runs
        ORDER BY started_at DESC
        LIMIT $1
      `, [limit]);
      return res.rows;
    },

    async getDatabaseSizeSnapshot(): Promise<DatabaseSizeSnapshot> {
      try {
        const sizeRes = await pool.query<{ total_size: string }>(`
          SELECT pg_database_size(current_database())::bigint AS total_size
        `);
        const totalSizeBytes = parseInt(sizeRes.rows[0]?.total_size ?? '0', 10);
        const percentOfBudget = Number(
          ((totalSizeBytes / NEON_FREE_TIER_BYTES) * 100).toFixed(2),
        );

        const tablesRes = await pool.query<{ table_name: string; size_bytes: string }>(`
          SELECT
            c.relname AS table_name,
            pg_total_relation_size(c.oid)::bigint AS size_bytes
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind = 'r'
            AND n.nspname = 'public'
          ORDER BY size_bytes DESC
          LIMIT 10
        `);

        const topTables: DatabaseTableSize[] = tablesRes.rows.map((r) => {
          const bytes = parseInt(r.size_bytes, 10);
          return {
            tableName: r.table_name,
            sizeBytes: bytes,
            prettySize: formatBytes(bytes),
          };
        });

        return {
          totalSizeBytes,
          prettyTotalSize: formatBytes(totalSizeBytes),
          percentOfBudget,
          topTables,
        };
      } catch {
        return {
          totalSizeBytes: 0,
          prettyTotalSize: '0 B',
          percentOfBudget: 0,
          topTables: [],
        };
      }
    },

    async getRedisCommandBudget(): Promise<RedisCommandBudget | null> {
      try {
        const raw = await redis.info('commandstats');
        if (!raw || typeof raw !== 'string') return null;
        let totalCommands = 0;
        const lines = raw.split('\n');
        for (const line of lines) {
          const match = /cmdstat_[^:]+:calls=(\d+)/.exec(line.trim());
          if (match && match[1]) {
            totalCommands += parseInt(match[1], 10);
          }
        }
        const percentOfBudget = Number(
          ((totalCommands / UPSTASH_FREE_TIER_DAILY_COMMANDS) * 100).toFixed(2),
        );
        return {
          totalCommands,
          percentOfBudget,
        };
      } catch {
        return null;
      }
    },

    async getActiveLockouts(): Promise<readonly LockoutRow[]> {
      try {
        const userIds = new Set<string>();

        let cursor = '0';
        do {
          const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', 'locked:*', 'COUNT', 100);
          cursor = nextCursor;
          for (const k of keys) {
            const parts = k.split(':');
            if (parts[1]) userIds.add(parts[1]);
          }
        } while (cursor !== '0');

        cursor = '0';
        do {
          const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', 'lockout:*', 'COUNT', 100);
          cursor = nextCursor;
          for (const k of keys) {
            const parts = k.split(':');
            if (parts[1]) userIds.add(parts[1]);
          }
        } while (cursor !== '0');

        if (userIds.size === 0) {
          return [];
        }

        const idList = Array.from(userIds);
        const userRows = await pool.query<{ id: string; email: string }>(`
          SELECT id, email FROM users WHERE id = ANY($1::uuid[])
        `, [idList]);
        const emailMap = new Map(userRows.rows.map((r) => [r.id, r.email]));

        const rows: LockoutRow[] = [];
        for (const userId of idList) {
          const pttl = await redis.pttl(`locked:${userId}`);
          const failedAttempts = await redis.zcard(`lockout:${userId}`);
          rows.push({
            userId,
            email: emailMap.get(userId) ?? null,
            failedAttempts,
            lockedUntilMs: pttl > 0 ? Date.now() + pttl : null,
            isPermanent: false,
          });
        }

        return rows;
      } catch {
        return [];
      }
    },

    async clearLockout(userId: string): Promise<boolean> {
      const deleted = await redis.del(`locked:${userId}`, `lockout:${userId}`);
      return deleted > 0;
    },

    async getRecentPushDeliveries(
      limit = RECENT_PUSH_DELIVERY_LIMIT,
    ): Promise<readonly PushDeliveryRow[]> {
      const res = await pool.query<{
        id: string;
        occurred_at: string;
        user_id: string;
        status: 'ok' | 'device_unregistered' | 'error';
        notification_kind: string;
      }>(`
        SELECT
          id,
          to_char(occurred_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS occurred_at,
          user_id,
          status,
          notification_kind
        FROM push_delivery_log
        ORDER BY occurred_at DESC
        LIMIT $1
      `, [limit]);
      return res.rows.map((r) => ({
        id: r.id,
        occurredAt: r.occurred_at,
        userId: r.user_id,
        status: r.status,
        notificationKind: r.notification_kind,
      }));
    },

    async getPushDeliveryCounts(
      sinceHours = PUSH_DELIVERY_LOOKBACK_HOURS,
    ): Promise<PushDeliveryCounts> {
      const res = await pool.query<{
        total: string;
        ok: string;
        device_unregistered: string;
        error: string;
      }>(`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE status = 'ok')::int AS ok,
          COUNT(*) FILTER (WHERE status = 'device_unregistered')::int AS device_unregistered,
          COUNT(*) FILTER (WHERE status = 'error')::int AS error
        FROM push_delivery_log
        WHERE occurred_at >= now() - ($1 || ' hours')::interval
      `, [sinceHours]);
      const row = res.rows[0];
      return {
        total: parseInt(row?.total ?? '0', 10),
        ok: parseInt(row?.ok ?? '0', 10),
        deviceUnregistered: parseInt(row?.device_unregistered ?? '0', 10),
        error: parseInt(row?.error ?? '0', 10),
      };
    },

    async prunePushDeliveryLog(days = PUSH_DELIVERY_LOG_RETENTION_DAYS): Promise<number> {
      const res = await pool.query<{ count: string }>(`
        WITH deleted AS (
          DELETE FROM push_delivery_log
           WHERE occurred_at < now() - ($1 || ' days')::interval
          RETURNING 1
        )
        SELECT COUNT(*)::int AS count FROM deleted;
      `, [days]);
      return parseInt(res.rows[0]?.count ?? '0', 10);
    },

    async listUsers(query: AdminUserDirectoryQuery = {}): Promise<AdminUserDirectoryPage> {
      const normalized = parseUserDirectoryQuery({
        q: query.search ?? '',
        status: query.filter ?? 'all',
        sort: query.sort ?? 'newest',
        page: query.page ?? 1,
        pageSize: query.pageSize ?? USER_DIRECTORY_PAGE_SIZE,
      });

      const fromClause = `
        FROM users u
        LEFT JOIN profiles p ON p.user_id = u.id
        LEFT JOIN user_onboarding o ON o.user_id = u.id
        LEFT JOIN photo_upload_strikes pus ON pus.user_id = u.id
        LEFT JOIN photo_upload_bans pub ON pub.user_id = u.id
        LEFT JOIN mickey_submission_bans msb ON msb.user_id = u.id
        LEFT JOIN (
          SELECT user_id, MAX(last_seen_at) AS last_active_at
          FROM sessions
          GROUP BY user_id
        ) sess ON sess.user_id = u.id
        LEFT JOIN (
          SELECT user_id, COUNT(*)::int AS cnt
          FROM completions
          GROUP BY user_id
        ) comp ON comp.user_id = u.id
        LEFT JOIN (
          SELECT user_id, COUNT(*)::int AS cnt
          FROM food_item_logs
          GROUP BY user_id
        ) food ON food.user_id = u.id
        LEFT JOIN (
          SELECT creator_id AS user_id, COUNT(*)::int AS cnt
          FROM trips
          GROUP BY creator_id
        ) tc ON tc.user_id = u.id
        LEFT JOIN (
          SELECT user_id, COUNT(*)::int AS cnt
          FROM trip_memberships
          GROUP BY user_id
        ) tm ON tm.user_id = u.id
      `;

      const conditions: string[] = [`u.deletion_state <> 'tombstone'`];
      const params: unknown[] = [];

      if (normalized.search !== '') {
        params.push(`%${escapeLikePattern(normalized.search)}%`);
        const idx = params.length;
        conditions.push(
          `(lower(u.email) LIKE lower($${idx}) OR lower(COALESCE(p.display_name, '')) LIKE lower($${idx}))`,
        );
      }

      switch (normalized.filter) {
        case 'active':
          conditions.push(`u.deletion_state = 'active'`);
          break;
        case 'deleting':
          conditions.push(`u.deletion_state IN ('pending_deletion', 'purging')`);
          break;
        case 'flagged':
          conditions.push(
            `(COALESCE(pus.upheld_count, 0) > 0 OR pub.user_id IS NOT NULL OR msb.user_id IS NOT NULL OR u.purge_attempts > 0)`,
          );
          break;
        case 'dormant':
          conditions.push(
            `(COALESCE(comp.cnt, 0) = 0 AND COALESCE(food.cnt, 0) = 0 AND COALESCE(tc.cnt, 0) = 0 AND COALESCE(tm.cnt, 0) = 0)`,
          );
          break;
        case 'all':
        default:
          break;
      }

      const whereClause = `WHERE ${conditions.join(' AND ')}`;

      const countRes = await pool.query<{ total: string | number }>(
        `SELECT COUNT(*)::int AS total ${fromClause} ${whereClause}`,
        params,
      );
      const total = parseInt(String(countRes.rows[0]?.total ?? '0'), 10);
      const pagination = computePagination(total, normalized.page, normalized.pageSize);

      let orderClause: string;
      switch (normalized.sort) {
        case 'last_active':
          orderClause = 'ORDER BY sess.last_active_at DESC NULLS LAST, u.created_at DESC, u.id DESC';
          break;
        case 'completions':
          orderClause = 'ORDER BY COALESCE(comp.cnt, 0) DESC, u.created_at DESC, u.id DESC';
          break;
        case 'newest':
        default:
          orderClause = 'ORDER BY u.created_at DESC, u.id DESC';
          break;
      }

      const pageParams = [...params, pagination.pageSize, pagination.offset];
      const limitIdx = params.length + 1;
      const offsetIdx = params.length + 2;

      const listRes = await pool.query<{
        id: string;
        email: string;
        display_name: string | null;
        created_at: string;
        last_active_at: string | null;
        deletion_state: AdminDeletionState;
        purge_attempts: number | string;
        onboarding_completed_at: string | null;
        onboarding_skipped_at: string | null;
        onboarding_grandfathered_at: string | null;
        onboarding_intent: string | null;
        completion_count: number | string;
        food_log_count: number | string;
        photo_upload_strikes: number | string;
        is_photo_banned: boolean;
        is_mickey_banned: boolean;
      }>(`
        SELECT
          u.id,
          u.email,
          p.display_name,
          to_char(u.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
          to_char(sess.last_active_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_active_at,
          u.deletion_state,
          u.purge_attempts,
          to_char(o.completed_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS onboarding_completed_at,
          to_char(o.skipped_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS onboarding_skipped_at,
          to_char(o.grandfathered_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS onboarding_grandfathered_at,
          o.initial_intent AS onboarding_intent,
          COALESCE(comp.cnt, 0)::int AS completion_count,
          COALESCE(food.cnt, 0)::int AS food_log_count,
          COALESCE(pus.upheld_count, 0)::int AS photo_upload_strikes,
          (pub.user_id IS NOT NULL) AS is_photo_banned,
          (msb.user_id IS NOT NULL) AS is_mickey_banned
        ${fromClause}
        ${whereClause}
        ${orderClause}
        LIMIT $${limitIdx} OFFSET $${offsetIdx}
      `, pageParams);

      const userIds = listRes.rows.map((r) => r.id);
      const tripSets = new Map<string, Set<string>>();
      if (userIds.length > 0) {
        const [createdTripsRes, memberTripsRes] = await Promise.all([
          pool.query<{ user_id: string; trip_id: string }>(
            `SELECT creator_id AS user_id, id AS trip_id FROM trips WHERE creator_id = ANY($1::uuid[])`,
            [userIds],
          ),
          pool.query<{ user_id: string; trip_id: string }>(
            `SELECT user_id, trip_id FROM trip_memberships WHERE user_id = ANY($1::uuid[])`,
            [userIds],
          ),
        ]);
        for (const r of [...createdTripsRes.rows, ...memberTripsRes.rows]) {
          let set = tripSets.get(r.user_id);
          if (!set) {
            set = new Set<string>();
            tripSets.set(r.user_id, set);
          }
          set.add(r.trip_id);
        }
      }

      const rows: AdminUserDirectoryRow[] = listRes.rows.map((r) => ({
        id: r.id,
        email: r.email,
        displayName: r.display_name,
        createdAt: r.created_at,
        lastActiveAt: r.last_active_at ?? null,
        deletionState: r.deletion_state,
        purgeAttempts: Number(r.purge_attempts ?? 0),
        onboardingStatus: deriveOnboardingStatus({
          completedAt: r.onboarding_completed_at ?? null,
          skippedAt: r.onboarding_skipped_at ?? null,
          grandfatheredAt: r.onboarding_grandfathered_at ?? null,
        }),
        onboardingIntent: r.onboarding_intent ?? null,
        completionCount: Number(r.completion_count ?? 0),
        foodLogCount: Number(r.food_log_count ?? 0),
        tripCount: tripSets.get(r.id)?.size ?? 0,
        photoUploadStrikes: Number(r.photo_upload_strikes ?? 0),
        isPhotoBanned: Boolean(r.is_photo_banned),
        isMickeyBanned: Boolean(r.is_mickey_banned),
      }));

      return {
        rows,
        total: pagination.total,
        page: pagination.page,
        pageSize: pagination.pageSize,
        totalPages: pagination.totalPages,
      };
    },

    async findUserByEmail(email: string): Promise<AdminUserSummary | null> {
      const userRes = await pool.query<AdminUserBaseRow>(`
        ${ADMIN_USER_BASE_SELECT}
        WHERE lower(u.email) = lower($1)
          AND u.deletion_state <> 'tombstone'
      `, [email]);

      if (userRes.rows.length === 0) {
        return null;
      }

      return hydrateUserSummary(pool, userRes.rows[0]!);
    },

    async findUserById(userId: string): Promise<AdminUserSummary | null> {
      if (!UUID_PATTERN.test(userId)) {
        return null;
      }
      const userRes = await pool.query<AdminUserBaseRow>(`
        ${ADMIN_USER_BASE_SELECT}
        WHERE u.id = $1
          AND u.deletion_state <> 'tombstone'
      `, [userId]);

      if (userRes.rows.length === 0) {
        return null;
      }

      return hydrateUserSummary(pool, userRes.rows[0]!);
    },

    async getUserLockout(userId: string): Promise<LockoutRow | null> {
      try {
        const pttl = await redis.pttl(`locked:${userId}`);
        if (pttl <= 0) {
          return null;
        }
        const failedAttempts = await redis.zcard(`lockout:${userId}`);
        return {
          userId,
          email: null,
          failedAttempts,
          lockedUntilMs: Date.now() + pttl,
          isPermanent: false,
        };
      } catch {
        return null;
      }
    },

    async revokeAllSessions(userId: string): Promise<number> {
      const res = await pool.query<{ count: string }>(`
        WITH updated AS (
          UPDATE sessions
             SET revoked_at = now()
           WHERE user_id = $1
             AND revoked_at IS NULL
          RETURNING 1
        )
        SELECT COUNT(*)::int AS count FROM updated;
      `, [userId]);
      return parseInt(res.rows[0]?.count ?? '0', 10);
    },

    async userExists(userId: string): Promise<boolean> {
      const res = await pool.query<{ exists: boolean }>(
        `SELECT EXISTS(SELECT 1 FROM users WHERE id = $1 AND deletion_state <> 'tombstone') AS exists`,
        [userId],
      );
      return Boolean(res.rows[0]?.exists);
    },

    async getGrowthTotals(): Promise<GrowthTotals> {
      const res = await pool.query<{
        total_users: string;
        pending_deletion_count: string;
        last_purge_at: string | null;
        total_trips: string;
        total_completions: string;
        total_ratings: string;
        total_friendships: string;
        total_notes: string;
        total_food_logs: string;
      }>(`
        SELECT
          (SELECT COUNT(*)::int FROM users WHERE deletion_state = 'active') AS total_users,
          (SELECT COUNT(*)::int FROM users WHERE deletion_state = 'pending_deletion') AS pending_deletion_count,
          (SELECT to_char(MAX(purged_at), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') FROM account_deletion_ledger) AS last_purge_at,
          (SELECT COUNT(*)::int FROM trips) AS total_trips,
          (SELECT COUNT(*)::int FROM completions) AS total_completions,
          (SELECT COUNT(*)::int FROM ratings) AS total_ratings,
          (SELECT COUNT(*)::int FROM friendships) AS total_friendships,
          (SELECT COUNT(*)::int FROM notes) AS total_notes,
          (SELECT COUNT(*)::int FROM food_item_logs) AS total_food_logs;
      `);
      const row = res.rows[0];
      return {
        totalUsers: parseInt(row?.total_users ?? '0', 10),
        pendingDeletionCount: parseInt(row?.pending_deletion_count ?? '0', 10),
        lastPurgeAt: row?.last_purge_at ?? null,
        totalTrips: parseInt(row?.total_trips ?? '0', 10),
        totalCompletions: parseInt(row?.total_completions ?? '0', 10),
        totalRatings: parseInt(row?.total_ratings ?? '0', 10),
        totalFriendships: parseInt(row?.total_friendships ?? '0', 10),
        totalNotes: parseInt(row?.total_notes ?? '0', 10),
        totalFoodLogs: parseInt(row?.total_food_logs ?? '0', 10),
      };
    },

    async getDailyGrowth(days = GROWTH_DAILY_LOOKBACK_DAYS): Promise<readonly DailyGrowthRow[]> {
      const result: DailyGrowthRow[] = [];
      const now = new Date();
      const dateKeys: string[] = [];
      for (let i = 0; i < days; i++) {
        const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
        dateKeys.push(d.toISOString().slice(0, 10));
      }
      const oldestDate = dateKeys[dateKeys.length - 1]!;

      const userRes = await pool.query<{ day: string; count: string }>(`
        SELECT to_char(created_at, 'YYYY-MM-DD') AS day, COUNT(*)::int AS count
        FROM users
        WHERE created_at >= $1::timestamptz
          AND deletion_state <> 'tombstone'
        GROUP BY to_char(created_at, 'YYYY-MM-DD')
      `, [oldestDate]);

      // `completions` has no insertion timestamp — only `completed_on`, the
      // (user-editable, possibly backdated) visit date. This counts
      // completions whose *visit date* falls in the window, not completions
      // actually logged in the window; there is no column that records the
      // latter. Documented here and in the rendered label (routes.ts) so the
      // distinction isn't silently lost.
      const compRes = await pool.query<{ day: string; count: string }>(`
        SELECT to_char(completed_on, 'YYYY-MM-DD') AS day, COUNT(*)::int AS count
        FROM completions
        WHERE completed_on >= $1::date
        GROUP BY to_char(completed_on, 'YYYY-MM-DD')
      `, [oldestDate]);

      const userMap = new Map(userRes.rows.map((r) => [r.day, parseInt(r.count, 10)]));
      const compMap = new Map(compRes.rows.map((r) => [r.day, parseInt(r.count, 10)]));

      for (const date of dateKeys) {
        result.push({
          date,
          newUsers: userMap.get(date) ?? 0,
          newCompletions: compMap.get(date) ?? 0,
          newRatings: 0,
          newNotes: 0,
          newTrips: 0,
          newFoodLogs: 0,
        });
      }
      return result;
    },

    async getPurgeLedgerDaily(days = 7): Promise<readonly PurgeLedgerDay[]> {
      const now = new Date();
      // Oldest first, one entry per UTC day, today last.
      const dayKeys: string[] = [];
      for (let i = days - 1; i >= 0; i--) {
        dayKeys.push(
          new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i)).toISOString().slice(0, 10),
        );
      }
      const windowStart = new Date(`${dayKeys[0]}T00:00:00.000Z`);

      // The ledger is pruned to 1000 rows, so this read is bounded. Bucketing in TypeScript keeps the UTC
      // grouping correct by construction. The ledger has no user column: nothing here can name an account.
      const res = await pool.query<{ purged_at: Date | string }>(
        `SELECT purged_at FROM account_deletion_ledger WHERE purged_at >= $1::timestamptz`,
        [windowStart],
      );
      const counts = new Map<string, number>();
      for (const row of res.rows) {
        const key = new Date(row.purged_at).toISOString().slice(0, 10);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      return dayKeys.map((dayUtc) => ({ dayUtc, count: counts.get(dayUtc) ?? 0 }));
    },

    async listPhotoQueue(): Promise<readonly AdminPhotoQueueItem[]> {
      const photosSql = `
        SELECT
          p.id,
          p.target_kind,
          p.status,
          p.owner_id,
          pr.display_name AS uploader_name,
          pr.avatar_preset,
          p.created_at,
          p.object_key,
          p.thumb_key,
          p.vision_fields
        FROM photos p
        LEFT JOIN profiles pr ON pr.user_id = p.owner_id
        WHERE p.status IN ('hidden', 'needs_review')
           OR (p.status <> 'deleted' AND p.id IN (SELECT photo_id FROM photo_reports WHERE status = 'open'))
        ORDER BY p.created_at ASC, p.id ASC;
      `;
      const photoRes = await pool.query<{
        id: string;
        target_kind: string;
        status: string;
        owner_id: string | null;
        uploader_name: string | null;
        avatar_preset: string | null;
        created_at: string | Date;
        object_key: string;
        thumb_key: string;
        vision_fields: unknown | null;
      }>(photosSql);

      if (photoRes.rows.length === 0) {
        return [];
      }

      const reportsSql = `
        SELECT photo_id, reason
          FROM photo_reports
         WHERE status = 'open';
      `;
      const reportsRes = await pool.query<{ photo_id: string; reason: string }>(reportsSql);
      const reportsMap = new Map<string, string[]>();
      for (const r of reportsRes.rows) {
        const list = reportsMap.get(r.photo_id) ?? [];
        list.push(r.reason);
        reportsMap.set(r.photo_id, list);
      }

      return photoRes.rows.map((row) => {
        const reasons = reportsMap.get(row.id) ?? [];
        return {
          id: row.id,
          targetKind: row.target_kind,
          status: row.status,
          ownerId: row.owner_id,
          uploaderName: row.uploader_name,
          avatarPreset: row.avatar_preset,
          createdAt: new Date(row.created_at),
          objectKey: row.object_key,
          thumbKey: row.thumb_key,
          visionFields: row.vision_fields,
          reportCount: reasons.length,
          reportReasons: Array.from(new Set(reasons)),
        };
      });
    },

    async getPhotoUsage(days = 14): Promise<readonly PhotoUsageDailyRow[]> {
      const sql = `
        SELECT
          day,
          uploads,
          upload_bytes,
          harm_calls,
          vision_calls,
          vision_prompt_tokens,
          vision_output_tokens,
          rejections,
          needs_review,
          exif_present
        FROM photo_usage_daily
        ORDER BY day DESC
        LIMIT $1;
      `;
      const res = await pool.query<{
        day: string | Date;
        uploads: number | string;
        upload_bytes: number | string;
        harm_calls: number | string;
        vision_calls: number | string;
        vision_prompt_tokens: number | string;
        vision_output_tokens: number | string;
        rejections: number | string;
        needs_review: number | string;
        exif_present: number | string;
      }>(sql, [days]);

      return res.rows.map((r) => ({
        day: r.day,
        uploads: Number(r.uploads),
        uploadBytes: Number(r.upload_bytes),
        harmCalls: Number(r.harm_calls),
        visionCalls: Number(r.vision_calls),
        visionPromptTokens: Number(r.vision_prompt_tokens),
        visionOutputTokens: Number(r.vision_output_tokens),
        rejections: Number(r.rejections),
        needsReview: Number(r.needs_review),
        exifPresent: Number(r.exif_present),
      }));
    },

    async restorePhoto(photoId: string): Promise<boolean> {
      const sql = `
        UPDATE photos
           SET status = 'approved',
               hidden_reason = NULL
         WHERE id = $1 AND status = 'hidden'
        RETURNING id;
      `;
      const res = await pool.query(sql, [photoId]);
      return res.rows.length > 0;
    },

    async removePhoto(photoId: string): Promise<{ removed: boolean; ownerId: string | null }> {
      const reportsRepo = createReportsRepo(pool);
      return reportsRepo.removePhotoByOperator(photoId);
    },

    async dismissPhotoReports(photoId: string): Promise<number> {
      const sql = `
        UPDATE photo_reports
           SET status = 'dismissed',
               resolved_at = now()
         WHERE photo_id = $1 AND status = 'open';
      `;
      const res = await pool.query(sql, [photoId]);
      return res.rowCount ?? res.rows.length ?? 0;
    },

    async banUploader(photoId: string, reason?: string | null): Promise<{ banned: boolean; userId: string | null }> {
      const photoRes = await pool.query<{ owner_id: string | null }>(
        `SELECT owner_id FROM photos WHERE id = $1;`,
        [photoId]
      );
      const ownerId = photoRes.rows[0]?.owner_id ?? null;
      if (!ownerId) {
        return { banned: false, userId: null };
      }
      const reportsRepo = createReportsRepo(pool);
      await reportsRepo.addBan(ownerId, reason ?? null);
      return { banned: true, userId: ownerId };
    },

    async getUploaderStrikes(photoId: string): Promise<number> {
      const sql = `
        SELECT s.upheld_count
          FROM photos p
          JOIN photo_upload_strikes s ON s.user_id = p.owner_id
         WHERE p.id = $1;
      `;
      const res = await pool.query<{ upheld_count: number }>(sql, [photoId]);
      return res.rows[0]?.upheld_count ?? 0;
    },

    async getPinSystemSummary(): Promise<PinSystemSummary> {
      const [catalogRes, activeUsersRes, pinRowsRes, showcaseRes] = await Promise.all([
        pool.query<ExperienceRow>(
          `SELECT upstream_entity_id AS upstream_id, category, park, land,
                  world_showcase_country, grouped_facets, name
             FROM experiences
            WHERE active = TRUE`,
        ),
        pool.query<{ cnt: string | number }>(
          `SELECT COUNT(*) AS cnt
             FROM users
            WHERE deletion_state = 'active'`,
        ),
        pool.query<{ user_id: string; pin_id: string; claimed_at: Date | string | null }>(
          `SELECT up.user_id, up.pin_id, up.claimed_at
             FROM user_pins up
             JOIN users u ON u.id = up.user_id
            WHERE u.deletion_state = 'active'`,
        ),
        pool.query<{ user_id: string }>(
          `SELECT psp.user_id
             FROM pin_showcase_placements psp
             JOIN users u ON u.id = psp.user_id
            WHERE u.deletion_state = 'active'`,
        ),
      ]);

      const nameByUpstreamId = new Map<string, string | null>();
      const evalCatalog = catalogRes.rows
        .filter((r): r is ExperienceRow & { upstream_id: string } => r.upstream_id !== null)
        .map((r) => {
          nameByUpstreamId.set(r.upstream_id, r.name);
          return toEvalExperience(r);
        });

      const byTier: Record<string, number> = {};
      const byTrack: Record<string, number> = {};
      for (const pin of PINS) {
        byTier[pin.tier] = (byTier[pin.tier] ?? 0) + 1;
        byTrack[pin.track] = (byTrack[pin.track] ?? 0) + 1;
      }

      const awardSummary = summarizePinAwards(pinRowsRes.rows);
      const showcaseUsers = new Set(showcaseRes.rows.map((r) => r.user_id)).size;

      return {
        catalogTotal: PINS.length,
        setTotal: Object.keys(PIN_SETS).length,
        byTier,
        byTrack,
        activeUsers: Number(activeUsersRes.rows[0]?.cnt ?? 0),
        totalUnlocked: awardSummary.totalUnlocked,
        totalClaimed: awardSummary.totalClaimed,
        usersWithUnlockedPins: awardSummary.usersWithUnlockedPins,
        showcasePlacements: showcaseRes.rows.length,
        showcaseUsers,
        setHealth: evaluatePinSetHealth(evalCatalog, nameByUpstreamId),
        awardsByPin: awardSummary.byPin,
      };
    },
  };
}
