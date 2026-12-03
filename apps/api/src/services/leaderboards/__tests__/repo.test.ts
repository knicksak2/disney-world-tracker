// Feature: leaderboards, Property 2: Cohort Visibility, Block, and Deletion Exclusion
// Feature: leaderboards, Property 3: Coverage Scope Denominator and Percentage Invariant
// Feature: leaderboards, Property 6: Community Dishes Per-User Averaging and Distinct-Rater Gate
// Feature: leaderboards, Property 8: Global Percentile Live Consistency
// Feature: leaderboards, Property 9: Mickeys Metric Counts Only Official Approved Finds

import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DataType, newDb, type IMemoryDb } from 'pg-mem';
import { beforeEach, describe, expect, it } from 'vitest';

import { PINS } from '@dwt/shared';

import type { DbPool } from '../../../db/pool.js';
import { computePercentileRank } from '../../stats/percentile.js';
import { createLeaderboardsRepo, type LeaderboardsRepo } from '../repo.js';
import { createLeaderboardsService, type LeaderboardsService } from '../service.js';

const MIGRATIONS_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  '..',
  'migrations',
);

const USER_VIEWER = '11111111-1111-4111-8111-111111111111';
const USER_FRIEND_A = '22222222-2222-4222-8222-222222222222';
const USER_FRIEND_B = '33333333-3333-4333-8333-333333333333';
const USER_BLOCKED_BY_VIEWER = '44444444-4444-4444-8444-444444444444';
const USER_BLOCKED_VIEWER = '55555555-5555-4555-8555-555555555555';
const USER_PENDING_DEL = '66666666-6666-4666-8666-666666666666';
const USER_PENDING_REQ = '77777777-7777-4777-8777-777777777777';
const USER_STRANGER = '88888888-8888-4888-8888-888888888888';

function buildPgMemDatabase(): IMemoryDb {
  const db = newDb({ noAstCoverageCheck: true });
  db.registerExtension('citext', () => {});
  db.registerExtension('pg_trgm', () => {});
  db.registerExtension('pgcrypto', (schema) => {
    schema.registerFunction({
      name: 'gen_random_uuid',
      returns: DataType.uuid,
      implementation: () => randomUUID(),
      impure: true,
    });
  });

  const pub = db.public;
  pub.registerFunction({
    name: 'char_length',
    args: [DataType.text],
    returns: DataType.integer,
    implementation: (s: unknown): number => (typeof s === 'string' ? s.length : 0),
  });
  pub.registerFunction({
    name: 'lower',
    args: [DataType.text],
    returns: DataType.text,
    implementation: (s: unknown): string =>
      typeof s === 'string' ? s.toLowerCase() : '',
  });
  pub.registerFunction({
    name: 'trim',
    args: [DataType.text],
    returns: DataType.text,
    implementation: (s: unknown): string =>
      typeof s === 'string' ? s.trim() : '',
  });
  pub.registerFunction({
    name: 'btrim',
    args: [DataType.text],
    returns: DataType.text,
    implementation: (s: unknown): string =>
      typeof s === 'string' ? s.trim() : '',
  });
  pub.registerFunction({
    name: 'length',
    args: [DataType.text],
    returns: DataType.integer,
    implementation: (s: unknown): number => (typeof s === 'string' ? s.length : 0),
  });
  pub.registerFunction({
    name: 'set_config',
    args: [DataType.text, DataType.text, DataType.bool],
    returns: DataType.text,
    implementation: (_k: unknown, val: unknown): string =>
      typeof val === 'string' ? val : '',
  });
  pub.registerFunction({
    name: 'round',
    args: [DataType.float],
    returns: DataType.float,
    // Match PostgreSQL double-precision ROUND (half to even / banker's rounding).
    implementation: (n: unknown): number => {
      if (typeof n !== 'number') return 0;
      const floored = Math.floor(n);
      const frac = n - floored;
      if (frac === 0.5) {
        return floored % 2 === 0 ? floored : floored + 1;
      }
      return Math.round(n);
    },
  });
  pub.registerFunction({
    name: 'round',
    args: [DataType.decimal],
    returns: DataType.decimal,
    // Match PostgreSQL numeric ROUND (half away from zero).
    implementation: (n: unknown): number =>
      typeof n === 'number' ? Math.round(n) : 0,
  });
  pub.registerFunction({
    name: 'jsonb_typeof',
    args: [DataType.jsonb],
    returns: DataType.text,
    implementation: (val: unknown): string => {
      if (val === null || val === undefined) return 'null';
      let parsed = val;
      if (typeof val === 'string') {
        try {
          parsed = JSON.parse(val);
        } catch {
          return 'string';
        }
      }
      if (parsed === null) return 'null';
      if (Array.isArray(parsed)) return 'array';
      if (typeof parsed === 'object') return 'object';
      if (typeof parsed === 'number') return 'number';
      if (typeof parsed === 'boolean') return 'boolean';
      if (typeof parsed === 'string') return 'string';
      return 'object';
    },
  });
  return db;
}

function applyMigrations(db: IMemoryDb): void {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((n) => /^\d{4}_.*\.sql$/u.test(n))
    .sort((a, b) => a.localeCompare(b));

  for (const name of files) {
    if (
      /^00(70|71|74)_.*backfill/u.test(name) ||
      /^0074_trip_stays_backfill/u.test(name)
    ) {
      continue;
    }
    let sql = readFileSync(resolve(MIGRATIONS_DIR, name), 'utf8');
    sql = sql.replace(/CREATE INDEX[^;]+USING gin[^;]+;/gms, '');
    sql = sql.replace(/\s+AT\s+TIME\s+ZONE\s+('[^']*'|[A-Za-z_][\w.]*)/gimu, '');
    sql = sql.replace(
      /CREATE INDEX IF NOT EXISTS mickey_progress_mickey_idx ON mickey_progress\(mickey_id\) WHERE found_at IS NOT NULL;/g,
      'CREATE INDEX IF NOT EXISTS mickey_progress_mickey_idx ON mickey_progress(mickey_id);',
    );
    db.public.none(sql);
  }
}

async function seedUser(
  pool: DbPool,
  id: string,
  displayName: string,
  deletionState: 'active' | 'pending_deletion' = 'active',
): Promise<void> {
  if (deletionState === 'pending_deletion') {
    await pool.query(
      `INSERT INTO users (
         id, email, password_hash, deletion_state,
         deletion_requested_at, scheduled_purge_at, placeholder_id
       ) VALUES ($1, $2, 'hash', 'pending_deletion', now(), now() + interval '30 days', gen_random_uuid())`,
      [id, `${id}@example.com`],
    );
  } else {
    await pool.query(
      `INSERT INTO users (id, email, password_hash, deletion_state)
       VALUES ($1, $2, 'hash', 'active')`,
      [id, `${id}@example.com`],
    );
  }
  await pool.query(
    `INSERT INTO profiles (user_id, display_name) VALUES ($1, $2)`,
    [id, displayName],
  );
}

async function seedFriendship(pool: DbPool, a: string, b: string): Promise<void> {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  await pool.query(
    `INSERT INTO friendships (user_lo_id, user_hi_id) VALUES ($1, $2)`,
    [lo, hi],
  );
}

async function seedExperience(
  pool: DbPool,
  opts: {
    id: string;
    name: string;
    park: string | null;
    category: string;
    areaType: string;
    active?: boolean;
    land?: string | null;
    resortId?: string | null;
    representsResortId?: string | null;
  },
): Promise<void> {
  await pool.query(
    `INSERT INTO experiences (
       id, upstream_entity_id, name, park, land, category, area_type,
       resort_id, represents_resort_id, active
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      opts.id,
      `ent-${opts.id}`,
      opts.name,
      opts.park,
      opts.land ?? null,
      opts.category,
      opts.areaType,
      opts.resortId ?? null,
      opts.representsResortId ?? null,
      opts.active ?? true,
    ],
  );
}

describe('LeaderboardsRepo & Service SQL integration (pg-mem)', () => {
  let db: IMemoryDb;
  let pool: DbPool;
  let repo: LeaderboardsRepo;
  let service: LeaderboardsService;

  const EXP_MK_RIDE = 'aaaaaaaa-0000-4000-8000-000000000001';
  const EXP_EP_RIDE = 'aaaaaaaa-0000-4000-8000-000000000002';
  const EXP_RESORT_DINING = 'aaaaaaaa-0000-4000-8000-000000000003';
  const EXP_RESORT_REP = 'aaaaaaaa-0000-4000-8000-000000000004';
  const EXP_INACTIVE = 'aaaaaaaa-0000-4000-8000-000000000005';
  const RESORT_ID = 'bbbbbbbb-0000-4000-8000-000000000001';

  beforeEach(async () => {
    db = buildPgMemDatabase();
    applyMigrations(db);
    const pg = db.adapters.createPg();
    pool = new pg.Pool() as unknown as DbPool;
    repo = createLeaderboardsRepo(pool);

    const noopRedis = {
      get: async () => null,
      set: async () => 'OK',
    };
    service = createLeaderboardsService({ repo, redis: noopRedis });

    await pool.query(`DELETE FROM experiences`);
    await pool.query(`DELETE FROM resorts`);

    await pool.query(
      `INSERT INTO resorts (id, upstream_entity_id, name, active)
       VALUES ($1, 'res-1', 'Animal Kingdom Lodge', TRUE)`,
      [RESORT_ID],
    );

    await seedExperience(pool, {
      id: EXP_MK_RIDE,
      name: 'Space Mountain',
      park: 'Magic Kingdom',
      land: 'Tomorrowland',
      category: 'Ride',
      areaType: 'ThemePark',
    });
    await seedExperience(pool, {
      id: EXP_EP_RIDE,
      name: 'Cosmic Rewind',
      park: 'EPCOT',
      land: 'World Discovery',
      category: 'Ride',
      areaType: 'ThemePark',
    });
    await seedExperience(pool, {
      id: EXP_RESORT_DINING,
      name: 'Sanaa',
      park: null,
      category: 'Restaurant',
      areaType: 'Resort',
      resortId: RESORT_ID,
    });
    await seedExperience(pool, {
      id: EXP_RESORT_REP,
      name: 'Animal Kingdom Lodge',
      park: null,
      category: 'Resort',
      areaType: 'Resort',
      resortId: RESORT_ID,
      representsResortId: RESORT_ID,
    });
    await seedExperience(pool, {
      id: EXP_INACTIVE,
      name: 'Splash Mountain (Retired)',
      park: 'Magic Kingdom',
      category: 'Ride',
      areaType: 'ThemePark',
      active: false,
    });

    await seedUser(pool, USER_VIEWER, 'Viewer');
    await seedUser(pool, USER_FRIEND_A, 'Friend A');
    await seedUser(pool, USER_FRIEND_B, 'Friend B');
    await seedUser(pool, USER_BLOCKED_BY_VIEWER, 'Blocked By Viewer');
    await seedUser(pool, USER_BLOCKED_VIEWER, 'Blocked Viewer');
    await seedUser(pool, USER_PENDING_DEL, 'Pending Deletion', 'pending_deletion');
    await seedUser(pool, USER_PENDING_REQ, 'Pending Req');
    await seedUser(pool, USER_STRANGER, 'Stranger');
  });

  it('Property 2: excludes blocks in both directions, pending requests, non-active users, and strangers', async () => {
    await seedFriendship(pool, USER_VIEWER, USER_FRIEND_A);
    await seedFriendship(pool, USER_VIEWER, USER_BLOCKED_BY_VIEWER);
    await seedFriendship(pool, USER_VIEWER, USER_BLOCKED_VIEWER);
    await seedFriendship(pool, USER_VIEWER, USER_PENDING_DEL);
    await pool.query(
      `INSERT INTO friend_requests (sender_id, recipient_id) VALUES ($1, $2)`,
      [USER_PENDING_REQ, USER_VIEWER],
    );
    await pool.query(
      `INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2), ($3, $4)`,
      [USER_VIEWER, USER_BLOCKED_BY_VIEWER, USER_BLOCKED_VIEWER, USER_VIEWER],
    );

    const res = await service.getFriendsLeaderboard(USER_VIEWER, {
      metric: 'coverage',
      scope: 'all',
    });

    expect(res.friendCount).toBe(1);
    expect(res.entries.map((e) => e.userId)).toEqual([
      USER_FRIEND_A,
      USER_VIEWER,
    ]); // equal 0 scores sorted by displayName ('Friend A' before 'Viewer')
  });

  it('returns only viewer at rank 1 with friendCount=0 when user has zero qualifying friends', async () => {
    const res = await service.getFriendsLeaderboard(USER_VIEWER, {
      metric: 'coverage',
      scope: 'all',
    });
    expect(res.friendCount).toBe(0);
    expect(res.viewerRank).toBe(1);
    expect(res.entries).toHaveLength(1);
    expect(res.entries[0]!.isViewer).toBe(true);
  });

  it('Property 3: coverage respects Park and Resorts scopes and excludes resort-representing & inactive rows', async () => {
    await seedFriendship(pool, USER_VIEWER, USER_FRIEND_A);
    // Viewer completed resort dining + resort rep + inactive + MK ride
    await pool.query(
      `INSERT INTO completions (user_id, experience_id, completed_on, user_tz) VALUES
       ($1, $2, '2026-10-01', 'America/New_York'),
       ($1, $3, '2026-10-01', 'America/New_York'),
       ($1, $4, '2026-10-01', 'America/New_York'),
       ($1, $5, '2026-10-01', 'America/New_York')`,
      [USER_VIEWER, EXP_RESORT_DINING, EXP_RESORT_REP, EXP_INACTIVE, EXP_MK_RIDE],
    );
    // Friend A completed EPCOT ride
    await pool.query(
      `INSERT INTO completions (user_id, experience_id, completed_on, user_tz) VALUES
       ($1, $2, '2026-10-01', 'America/New_York')`,
      [USER_FRIEND_A, EXP_EP_RIDE],
    );

    const allRes = await service.getFriendsLeaderboard(USER_VIEWER, {
      metric: 'coverage',
      scope: 'all',
    });
    expect(allRes.scopeTotal).toBe(4); // 4 active experiences (MK, EP, Resort dining, Resort rep)
    expect(allRes.entries.find((e) => e.isViewer)!.primaryValue).toBe(3);

    const resortsRes = await service.getFriendsLeaderboard(USER_VIEWER, {
      metric: 'coverage',
      scope: 'Resorts',
    });
    // Only non-representing Resort row counts in Resorts scope
    expect(resortsRes.scopeTotal).toBe(1);
    const viewerResorts = resortsRes.entries.find((e) => e.isViewer)!;
    expect(viewerResorts.primaryValue).toBe(1);
    expect(viewerResorts.percent).toBe(100);

    const epcotRes = await service.getFriendsLeaderboard(USER_VIEWER, {
      metric: 'coverage',
      scope: 'EPCOT',
    });
    expect(epcotRes.scopeTotal).toBe(1);
    expect(epcotRes.entries[0]!.userId).toBe(USER_FRIEND_A);
    expect(epcotRes.entries[0]!.primaryValue).toBe(1);
  });

  it('Pins counts unclaimed awarded pins, ignores retired IDs, and echoes scope=all when metric != coverage', async () => {
    await seedFriendship(pool, USER_VIEWER, USER_FRIEND_A);
    const bronzeId = PINS.find((p) => p.tier === 'bronze')!.id;
    const goldId = PINS.find((p) => p.tier === 'gold')!.id;

    // Viewer: 1 unclaimed bronze + 1 unknown retired pin
    await pool.query(
      `INSERT INTO user_pins (user_id, pin_id, claimed_at) VALUES
       ($1, $2, NULL),
       ($1, 'retired_pin_id', NULL)`,
      [USER_VIEWER, bronzeId],
    );
    // Friend A: 1 claimed gold
    await pool.query(
      `INSERT INTO user_pins (user_id, pin_id, claimed_at) VALUES
       ($1, $2, now())`,
      [USER_FRIEND_A, goldId],
    );

    const res = await service.getFriendsLeaderboard(USER_VIEWER, {
      metric: 'pins',
      scope: 'EPCOT',
    });
    expect(res.scope).toBe('all');
    expect(res.scopeTotal).toBeNull();
    // Same primaryValue=1 -> both rank 1, Friend A ahead due to gold > bronze
    expect(res.entries[0]!.userId).toBe(USER_FRIEND_A);
    expect(res.entries[0]!.rank).toBe(1);
    expect(res.entries[0]!.highestTier).toBe('gold');
    expect(res.entries[1]!.userId).toBe(USER_VIEWER);
    expect(res.entries[1]!.rank).toBe(1);
    expect(res.entries[1]!.primaryValue).toBe(1);
  });

  it('Visits counts repeat active logs with uniqueExperiences tiebreak; Food includes user_submitted dishes', async () => {
    await seedFriendship(pool, USER_VIEWER, USER_FRIEND_A);
    // Viewer: 3 visits on MK ride + 1 visit on inactive ride (ignored)
    await pool.query(
      `INSERT INTO experience_logs (user_id, experience_id, visited_on, user_tz) VALUES
       ($1, $2, '2026-10-01', 'America/New_York'),
       ($1, $2, '2026-10-02', 'America/New_York'),
       ($1, $2, '2026-10-03', 'America/New_York'),
       ($1, $3, '2026-10-03', 'America/New_York')`,
      [USER_VIEWER, EXP_MK_RIDE, EXP_INACTIVE],
    );
    // Friend A: 3 visits across 2 unique active rides (wins tiebreak!)
    await pool.query(
      `INSERT INTO experience_logs (user_id, experience_id, visited_on, user_tz) VALUES
       ($1, $2, '2026-10-01', 'America/New_York'),
       ($1, $2, '2026-10-02', 'America/New_York'),
       ($1, $3, '2026-10-03', 'America/New_York')`,
      [USER_FRIEND_A, EXP_MK_RIDE, EXP_EP_RIDE],
    );

    const visitsRes = await service.getFriendsLeaderboard(USER_VIEWER, {
      metric: 'visits',
      scope: 'all',
    });
    expect(visitsRes.entries[0]!.userId).toBe(USER_FRIEND_A);
    expect(visitsRes.entries[0]!.rank).toBe(1);
    expect(visitsRes.entries[0]!.primaryValue).toBe(3);
    expect(visitsRes.entries[0]!.secondaryValue).toBe(2);
    expect(visitsRes.entries[1]!.userId).toBe(USER_VIEWER);
    expect(visitsRes.entries[1]!.rank).toBe(1);
    expect(visitsRes.entries[1]!.secondaryValue).toBe(1);

    // Food: menu_sync + user_submitted both count on Friends Food board
    const menuItem = 'cccccccc-0000-4000-8000-000000000001';
    const customItem = 'cccccccc-0000-4000-8000-000000000002';
    await pool.query(
      `INSERT INTO food_items (id, experience_id, name, source) VALUES
       ($1, $3, 'Bread Service', 'menu_sync'),
       ($2, $3, 'Secret Chai', 'user_submitted')`,
      [menuItem, customItem, EXP_RESORT_DINING],
    );
    await pool.query(
      `INSERT INTO food_item_logs (user_id, food_item_id, visited_on, user_tz, rating) VALUES
       ($1, $2, '2026-10-01', 'America/New_York', 9),
       ($1, $3, '2026-10-01', 'America/New_York', 8),
       ($1, $3, '2026-10-02', 'America/New_York', 9)`,
      [USER_VIEWER, menuItem, customItem],
    );

    const foodRes = await service.getFriendsLeaderboard(USER_VIEWER, {
      metric: 'food',
      scope: 'all',
    });
    const viewerFood = foodRes.entries.find((e) => e.isViewer)!;
    expect(viewerFood.primaryValue).toBe(2);
    expect(viewerFood.secondaryValue).toBe(3);
  });

  it('Property 9: Mickeys counts only Official approved finds (excludes Community, retired, unfound)', async () => {
    const mOfficialApproved = 'dddddddd-0000-4000-8000-000000000001';
    const mCommunityApproved = 'dddddddd-0000-4000-8000-000000000002';
    const mOfficialRetired = 'dddddddd-0000-4000-8000-000000000003';
    const mOfficialUnfound = 'dddddddd-0000-4000-8000-000000000004';

    await pool.query(
      `INSERT INTO hidden_mickeys (id, experience_id, zone, difficulty, clue_1, clue_2, reveal, source, official, status, text_screen) VALUES
       ($1, $5, 'queue', 'easy', 'First clue text here', 'Second clue text here', 'Full reveal text here', 'seed', TRUE, 'approved', 'pass'),
       ($2, $5, 'queue', 'easy', 'First clue text here', 'Second clue text here', 'Full reveal text here', 'user', FALSE, 'approved', 'pass'),
       ($3, $5, 'queue', 'easy', 'First clue text here', 'Second clue text here', 'Full reveal text here', 'seed', TRUE, 'retired', 'pass'),
       ($4, $5, 'queue', 'easy', 'First clue text here', 'Second clue text here', 'Full reveal text here', 'seed', TRUE, 'approved', 'pass')`,
      [
        mOfficialApproved,
        mCommunityApproved,
        mOfficialRetired,
        mOfficialUnfound,
        EXP_MK_RIDE,
      ],
    );

    await pool.query(
      `INSERT INTO mickey_progress (user_id, mickey_id, found_at, found_on) VALUES
       ($1, $2, now(), '2026-10-01'),
       ($1, $3, now(), '2026-10-01'),
       ($1, $4, now(), '2026-10-01'),
       ($1, $5, NULL, NULL)`,
      [
        USER_VIEWER,
        mOfficialApproved,
        mCommunityApproved,
        mOfficialRetired,
        mOfficialUnfound,
      ],
    );

    const res = await service.getFriendsLeaderboard(USER_VIEWER, {
      metric: 'mickeys',
      scope: 'all',
    });
    expect(res.entries[0]!.primaryValue).toBe(1);
  });

  it('Property 6: Community Dishes enforces 3 distinct active raters with per-user averaging and menu_sync filter', async () => {
    const dishTwoRaters = 'eeeeeeee-0000-4000-8000-000000000001';
    const dishThreeRaters = 'eeeeeeee-0000-4000-8000-000000000002';
    const dishUserSubmitted = 'eeeeeeee-0000-4000-8000-000000000003';

    await pool.query(
      `INSERT INTO food_items (id, experience_id, name, source) VALUES
       ($1, $4, 'Two Raters Dish', 'menu_sync'),
       ($2, $4, 'Bread Service', 'menu_sync'),
       ($3, $4, 'Custom Dish', 'user_submitted')`,
      [dishTwoRaters, dishThreeRaters, dishUserSubmitted, EXP_RESORT_DINING],
    );

    // dishTwoRaters: 2 distinct raters, even though Friend A logged it 3 times
    await pool.query(
      `INSERT INTO food_item_logs (user_id, food_item_id, visited_on, user_tz, rating) VALUES
       ($1, $4, '2026-10-01', 'America/New_York', 10),
       ($2, $4, '2026-10-01', 'America/New_York', 9),
       ($2, $4, '2026-10-02', 'America/New_York', 9),
       ($2, $4, '2026-10-03', 'America/New_York', 9)`,
      [USER_VIEWER, USER_FRIEND_A, USER_FRIEND_B, dishTwoRaters],
    );

    // dishThreeRaters: Viewer logs twice (8 & 10 -> user mean 9), Friend A logs 9, Friend B logs 9,
    // plus Pending Deletion user logs 1 (excluded by ACTIVE_USER_SQL) -> dish mean = 9.0, raterCount = 3
    await pool.query(
      `INSERT INTO food_item_logs (user_id, food_item_id, visited_on, user_tz, rating) VALUES
       ($1, $5, '2026-10-01', 'America/New_York', 8),
       ($1, $5, '2026-10-02', 'America/New_York', 10),
       ($2, $5, '2026-10-01', 'America/New_York', 9),
       ($3, $5, '2026-10-01', 'America/New_York', 9),
       ($4, $5, '2026-10-01', 'America/New_York', 1)`,
      [
        USER_VIEWER,
        USER_FRIEND_A,
        USER_FRIEND_B,
        USER_PENDING_DEL,
        dishThreeRaters,
      ],
    );

    // user_submitted dish with 3 raters should still be excluded
    await pool.query(
      `INSERT INTO food_item_logs (user_id, food_item_id, visited_on, user_tz, rating) VALUES
       ($1, $4, '2026-10-01', 'America/New_York', 10),
       ($2, $4, '2026-10-01', 'America/New_York', 10),
       ($3, $4, '2026-10-01', 'America/New_York', 10)`,
      [USER_VIEWER, USER_FRIEND_A, USER_FRIEND_B, dishUserSubmitted],
    );

    const res = await service.getCommunityDishes({
      scope: 'Resorts',
      limit: 25,
    });
    expect(res.entries).toHaveLength(1);
    expect(res.entries[0]).toMatchObject({
      rank: 1,
      foodItemId: dishThreeRaters,
      dishName: 'Bread Service',
      experienceId: EXP_RESORT_DINING,
      restaurantName: 'Sanaa',
      park: null,
      land: 'Animal Kingdom Lodge',
      value: 9.0,
      raterCount: 3,
    });

    const mkRes = await service.getCommunityDishes({
      scope: 'Magic Kingdom',
      limit: 25,
    });
    expect(mkRes.entries).toEqual([]);
  });

  it('rounds half away from zero on Community Dishes (8, 8, 8, 9 -> 8.3, not 8.2) via numeric SQL cast', async () => {
    const repoSource = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'repo.ts'),
      'utf8',
    );
    expect(repoSource).toContain('fil.rating::numeric');
    expect(repoSource).not.toContain('fil.rating::float');

    const dishHalf = 'eeeeeeee-0000-4000-8000-000000000009';
    await pool.query(
      `INSERT INTO food_items (id, experience_id, name, source) VALUES
       ($1, $2, 'Chai Cream', 'menu_sync')`,
      [dishHalf, EXP_RESORT_DINING],
    );
    await pool.query(
      `INSERT INTO food_item_logs (user_id, food_item_id, visited_on, user_tz, rating) VALUES
       ($1, $5, '2026-10-01', 'America/New_York', 8),
       ($2, $5, '2026-10-01', 'America/New_York', 8),
       ($3, $5, '2026-10-01', 'America/New_York', 8),
       ($4, $5, '2026-10-01', 'America/New_York', 9)`,
      [USER_VIEWER, USER_FRIEND_A, USER_FRIEND_B, USER_STRANGER, dishHalf],
    );

    const rows = await repo.getCommunityDishes({ scope: 'Resorts', limit: 25 });
    expect(rows[0]).toMatchObject({
      foodItemId: dishHalf,
      meanX10: 83,
      raterCount: 4,
    });
    const res = await service.getCommunityDishes({ scope: 'Resorts', limit: 25 });
    expect(res.entries[0]?.value).toBe(8.3);
  });

  it('Community Experiences filters by active, count >= 3, scope (including hotel stand-ins on Resorts), category, and orders deterministically', async () => {
    await pool.query(
      `INSERT INTO aggregate_ratings (experience_id, mean_x10, count_ratings) VALUES
       ($1, 95, 4),
       ($2, 95, 6),
       ($3, 88, 3),
       ($4, 92, 5),
       ($5, 99, 10)`,
      [EXP_MK_RIDE, EXP_EP_RIDE, EXP_RESORT_DINING, EXP_RESORT_REP, EXP_INACTIVE],
    );

    const allRes = await service.getCommunityExperiences({
      scope: 'all',
      category: 'all',
      limit: 25,
    });
    expect(allRes.entries.map((e) => e.experienceId)).toEqual([
      EXP_EP_RIDE, // 9.5 with 6 ratings beats 9.5 with 4 ratings
      EXP_MK_RIDE,
      EXP_RESORT_REP,
      EXP_RESORT_DINING,
    ]);
    expect(allRes.entries[3]!.land).toBe('Animal Kingdom Lodge');

    const resortsAllRes = await service.getCommunityExperiences({
      scope: 'Resorts',
      category: 'all',
      limit: 25,
    });
    expect(resortsAllRes.entries.map((e) => e.experienceId)).toEqual([
      EXP_RESORT_REP,
      EXP_RESORT_DINING,
    ]);

    const resortsHotelRes = await service.getCommunityExperiences({
      scope: 'Resorts',
      category: 'Resort',
      limit: 25,
    });
    expect(resortsHotelRes.entries).toHaveLength(1);
    expect(resortsHotelRes.entries[0]!.experienceId).toBe(EXP_RESORT_REP);

    const resortsDiningRes = await service.getCommunityExperiences({
      scope: 'Resorts',
      category: 'Restaurant',
      limit: 25,
    });
    expect(resortsDiningRes.entries).toHaveLength(1);
    expect(resortsDiningRes.entries[0]!.experienceId).toBe(EXP_RESORT_DINING);
  });

  it('Property 8: global percentile matches computePercentileRank and excludes non-active users', async () => {
    await pool.query(
      `INSERT INTO completions (user_id, experience_id, completed_on, user_tz) VALUES
       ($1, $4, '2026-10-01', 'America/New_York'),
       ($1, $5, '2026-10-01', 'America/New_York'),
       ($2, $4, '2026-10-01', 'America/New_York'),
       ($3, $4, '2026-10-01', 'America/New_York'),
       ($3, $5, '2026-10-01', 'America/New_York'),
       ($3, $6, '2026-10-01', 'America/New_York')`,
      [
        USER_VIEWER,
        USER_FRIEND_A,
        USER_PENDING_DEL,
        EXP_MK_RIDE,
        EXP_EP_RIDE,
        EXP_RESORT_DINING,
      ],
    );

    const res = await service.getFriendsLeaderboard(USER_VIEWER, {
      metric: 'coverage',
      scope: 'all',
    });
    expect(res.viewerCompletionCount).toBe(2);
    // Only USER_FRIEND_A (1) is an active other tracker; USER_PENDING_DEL is excluded.
    expect(res.viewerPercentile).toBe(
      computePercentileRank({ targetTotal: 2, otherTotals: [1] }),
    );
  });
});
