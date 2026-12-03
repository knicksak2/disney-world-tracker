/**
 * Leaderboards service (`apps/api/src/services/leaderboards/service.ts`).
 *
 * Composes `LeaderboardsRepo`, Redis cache (`cache.ts`), pure ranking/domain
 * modules, and `computePercentileRank`.
 */

import type {
  CommunityDishesQuery,
  CommunityDishesResponseDTO,
  CommunityExperiencesQuery,
  CommunityExperiencesResponseDTO,
  FriendsLeaderboardMetric,
  FriendsLeaderboardQuery,
  FriendsLeaderboardResponseDTO,
  LeaderboardScope,
} from '@dwt/shared';

import { AppError } from '../../errors/AppError.js';
import { computePercentileRank } from '../stats/percentile.js';
import {
  communityDishesCacheKey,
  communityExperiencesCacheKey,
  getCachedOrLoad,
  type CacheWriteFailureEvent,
  type LeaderboardsRedis,
} from './cache.js';
import {
  formatCommunityDishRows,
  formatCommunityExperienceRows,
  validateCommunityDishesPayload,
  validateCommunityExperiencesPayload,
} from './domain/communityRanking.js';
import {
  buildPinTierCounts,
  rankFriendsEntries,
  type RawFriendsMetricRow,
} from './domain/friendsRanking.js';
import type { LeaderboardsRepo } from './repo.js';

export const DEFAULT_LEADERBOARDS_STATEMENT_TIMEOUT_MS = 5000;
const PG_QUERY_CANCELED = '57014';

export interface LeaderboardsService {
  getFriendsLeaderboard(
    viewerId: string,
    query: FriendsLeaderboardQuery,
  ): Promise<FriendsLeaderboardResponseDTO>;
  getCommunityExperiences(
    query: CommunityExperiencesQuery,
  ): Promise<CommunityExperiencesResponseDTO>;
  getCommunityDishes(
    query: CommunityDishesQuery,
  ): Promise<CommunityDishesResponseDTO>;
}

export interface FriendsQueryFailureEvent {
  readonly kind: 'leaderboards_friends_query_failure';
  readonly code: 'leaderboards_timeout' | 'leaderboards_unavailable';
  readonly viewerId: string;
  readonly metric: FriendsLeaderboardMetric;
  readonly scope: LeaderboardScope;
  readonly error: unknown;
}

export type LeaderboardsLogEvent =
  | CacheWriteFailureEvent
  | FriendsQueryFailureEvent;

export type LeaderboardsLogger = (event: LeaderboardsLogEvent) => void;

export interface CreateLeaderboardsServiceOptions {
  readonly repo: LeaderboardsRepo;
  readonly redis: LeaderboardsRedis;
  readonly statementTimeoutMs?: number;
  readonly logger?: LeaderboardsLogger;
}

function isQueryTimeoutError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === PG_QUERY_CANCELED
  );
}

export function createLeaderboardsService(
  options: CreateLeaderboardsServiceOptions,
): LeaderboardsService {
  const {
    repo,
    redis,
    statementTimeoutMs = DEFAULT_LEADERBOARDS_STATEMENT_TIMEOUT_MS,
    logger,
  } = options;

  return {
    async getFriendsLeaderboard(
      viewerId: string,
      query: FriendsLeaderboardQuery,
    ): Promise<FriendsLeaderboardResponseDTO> {
      const effectiveScope = query.metric === 'coverage' ? query.scope : 'all';

      let snapshot;
      try {
        snapshot = await repo.getFriendsSnapshot({
          viewerId,
          metric: query.metric,
          scope: effectiveScope,
          statementTimeoutMs,
        });
      } catch (err) {
        const code = isQueryTimeoutError(err)
          ? 'leaderboards_timeout'
          : 'leaderboards_unavailable';
        logger?.({
          kind: 'leaderboards_friends_query_failure',
          code,
          viewerId,
          metric: query.metric,
          scope: effectiveScope,
          error: err,
        });
        if (code === 'leaderboards_timeout') {
          throw new AppError(
            'leaderboards_timeout',
            'Friends leaderboard took too long to load. Please try again.',
            { cause: err },
          );
        }
        throw new AppError(
          'leaderboards_unavailable',
          'Friends leaderboard is temporarily unavailable.',
          { cause: err },
        );
      }

      const { cohort, metricData, viewerCompletionCount, otherActiveTotals } =
        snapshot;

      const rawRows: RawFriendsMetricRow[] = cohort.map((member) => {
        if (metricData.metric === 'coverage') {
          return {
            userId: member.userId,
            displayName: member.displayName,
            avatarPreset: member.avatarPreset,
            isViewer: member.isViewer,
            primaryValue: metricData.completedByUser.get(member.userId) ?? 0,
            secondaryValue: null,
            highestTier: null,
            tierCounts: null,
          };
        }
        if (metricData.metric === 'pins') {
          const pinIds = metricData.pinIdsByUser.get(member.userId) ?? [];
          const { total, tierCounts, highestTier } = buildPinTierCounts(pinIds);
          return {
            userId: member.userId,
            displayName: member.displayName,
            avatarPreset: member.avatarPreset,
            isViewer: member.isViewer,
            primaryValue: total,
            secondaryValue: null,
            highestTier,
            tierCounts,
          };
        }
        if (metricData.metric === 'visits') {
          const stats = metricData.visitsByUser.get(member.userId);
          return {
            userId: member.userId,
            displayName: member.displayName,
            avatarPreset: member.avatarPreset,
            isViewer: member.isViewer,
            primaryValue: stats?.visitCount ?? 0,
            secondaryValue: stats?.uniqueExperiences ?? 0,
            highestTier: null,
            tierCounts: null,
          };
        }
        if (metricData.metric === 'food') {
          const stats = metricData.foodByUser.get(member.userId);
          return {
            userId: member.userId,
            displayName: member.displayName,
            avatarPreset: member.avatarPreset,
            isViewer: member.isViewer,
            primaryValue: stats?.uniqueDishes ?? 0,
            secondaryValue: stats?.totalLogs ?? 0,
            highestTier: null,
            tierCounts: null,
          };
        }
        // metricData.metric === 'mickeys'
        return {
          userId: member.userId,
          displayName: member.displayName,
          avatarPreset: member.avatarPreset,
          isViewer: member.isViewer,
          primaryValue: metricData.foundByUser.get(member.userId) ?? 0,
          secondaryValue: null,
          highestTier: null,
          tierCounts: null,
        };
      });

      const scopeTotal =
        metricData.metric === 'coverage' ? metricData.scopeTotal : null;
      const { entries, viewerRank } = rankFriendsEntries({
        metric: query.metric,
        scopeTotal,
        rows: rawRows,
      });

      const viewerPercentile = computePercentileRank({
        targetTotal: viewerCompletionCount,
        otherTotals: otherActiveTotals,
      });

      const friendCount = Math.max(0, cohort.length - 1);

      return {
        metric: query.metric,
        scope: effectiveScope,
        scopeTotal,
        friendCount,
        viewerRank,
        viewerCompletionCount,
        viewerPercentile,
        entries,
      };
    },

    async getCommunityExperiences(
      query: CommunityExperiencesQuery,
    ): Promise<CommunityExperiencesResponseDTO> {
      const key = communityExperiencesCacheKey(
        query.scope,
        query.category,
        query.limit,
      );
      return getCachedOrLoad({
        redis,
        key,
        validate: validateCommunityExperiencesPayload,
        load: async () => {
          const rows = await repo.getCommunityExperiences(query);
          return {
            scope: query.scope,
            category: query.category,
            entries: formatCommunityExperienceRows(rows),
          };
        },
        ...(logger !== undefined ? { logger } : {}),
      });
    },

    async getCommunityDishes(
      query: CommunityDishesQuery,
    ): Promise<CommunityDishesResponseDTO> {
      const key = communityDishesCacheKey(query.scope, query.limit);
      return getCachedOrLoad({
        redis,
        key,
        validate: validateCommunityDishesPayload,
        load: async () => {
          const rows = await repo.getCommunityDishes(query);
          return {
            scope: query.scope,
            entries: formatCommunityDishRows(rows),
          };
        },
        ...(logger !== undefined ? { logger } : {}),
      });
    },
  };
}
