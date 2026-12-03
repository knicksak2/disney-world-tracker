/**
 * Leaderboards repository (`apps/api/src/services/leaderboards/repo.ts`).
 *
 * Implements:
 *   - `getFriendsSnapshot`: single `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`
 *     transaction with optional transaction-local `statement_timeout`, reading:
 *       1) Friends cohort (`{viewer} ∪ active_friendships ∩ profile_identity(is_visible) \ user_blocks`),
 *       2) Selected All-Time metric (`coverage | pins | visits | food | mickeys`),
 *       3) Live global percentile material (`ACTIVE_USER_SQL`, >= 1 active completion).
 *   - `getCommunityExperiences`: cached-miss DB query over `aggregate_ratings` + `experiences`.
 *   - `getCommunityDishes`: cached-miss DB query over `food_item_logs` + `food_items` + `experiences`
 *     averaging per-(food_item_id, user_id) first with `>= 3` distinct active raters.
 *
 * All SQL avoids `HAVING`, correlated `EXISTS`/`NOT EXISTS`, window functions,
 * and `substr` so it runs identically on both Postgres and `pg-mem`.
 */

import {
  COMMUNITY_DISH_MIN_RATERS,
  COMMUNITY_LEADERBOARD_MIN_RATINGS,
  type CommunityExperienceCategoryFilter,
  type ExperienceCategory,
  type FriendsLeaderboardMetric,
  type LeaderboardScope,
  type Park,
} from '@dwt/shared';

import type { DbPool } from '../../db/pool.js';
import { ACTIVE_USER_SQL } from '../accountDeletion/visibility.js';
import type {
  RawCommunityDishRow,
  RawCommunityExperienceRow,
} from './domain/communityRanking.js';

export interface CohortMemberRow {
  readonly userId: string;
  readonly displayName: string;
  readonly avatarPreset: string | null;
  readonly isViewer: boolean;
}

export type FriendsMetricSnapshotData =
  | {
      readonly metric: 'coverage';
      readonly scopeTotal: number;
      readonly completedByUser: ReadonlyMap<string, number>;
    }
  | {
      readonly metric: 'pins';
      readonly pinIdsByUser: ReadonlyMap<string, readonly string[]>;
    }
  | {
      readonly metric: 'visits';
      readonly visitsByUser: ReadonlyMap<
        string,
        { readonly visitCount: number; readonly uniqueExperiences: number }
      >;
    }
  | {
      readonly metric: 'food';
      readonly foodByUser: ReadonlyMap<
        string,
        { readonly uniqueDishes: number; readonly totalLogs: number }
      >;
    }
  | {
      readonly metric: 'mickeys';
      readonly foundByUser: ReadonlyMap<string, number>;
    };

export interface FriendsSnapshot {
  readonly cohort: readonly CohortMemberRow[];
  readonly metricData: FriendsMetricSnapshotData;
  readonly viewerCompletionCount: number;
  readonly otherActiveTotals: readonly number[];
}

export interface GetFriendsSnapshotInput {
  readonly viewerId: string;
  readonly metric: FriendsLeaderboardMetric;
  readonly scope: LeaderboardScope;
  readonly statementTimeoutMs?: number;
}

export interface GetCommunityExperiencesInput {
  readonly scope: LeaderboardScope;
  readonly category: CommunityExperienceCategoryFilter;
  readonly limit: number;
}

export interface GetCommunityDishesInput {
  readonly scope: LeaderboardScope;
  readonly limit: number;
}

export interface LeaderboardsRepo {
  getFriendsSnapshot(input: GetFriendsSnapshotInput): Promise<FriendsSnapshot>;
  getCommunityExperiences(
    input: GetCommunityExperiencesInput,
  ): Promise<readonly RawCommunityExperienceRow[]>;
  getCommunityDishes(
    input: GetCommunityDishesInput,
  ): Promise<readonly RawCommunityDishRow[]>;
}

function buildExperienceScopeFilter(
  scope: LeaderboardScope,
  alias: string,
  params: unknown[],
  mode: 'friends_coverage' | 'community',
): string {
  if (scope === 'all') {
    return '';
  }
  if (scope === 'Resorts') {
    if (mode === 'friends_coverage') {
      return `AND ${alias}.area_type = 'Resort' AND (${alias}.represents_resort_id IS NOT NULL) = FALSE`;
    }
    return `AND ${alias}.area_type = 'Resort'`;
  }
  params.push(scope);
  return `AND ${alias}.park = $${params.length}`;
}

export function createLeaderboardsRepo(pool: DbPool): LeaderboardsRepo {
  return {
    async getFriendsSnapshot(
      input: GetFriendsSnapshotInput,
    ): Promise<FriendsSnapshot> {
      const { viewerId, metric, scope, statementTimeoutMs } = input;
      const client = await pool.connect();
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');

        if (statementTimeoutMs !== undefined) {
          await client.query(
            "SELECT set_config('statement_timeout', $1, true)",
            [String(statementTimeoutMs)],
          );
        }

        // 1. Friends cohort (viewer + accepted active friends, excluding blocks)
        const cohortResult = await client.query<{
          user_id: string;
          display_name: string;
          avatar_preset: string | null;
          is_viewer: boolean;
        }>(
          `WITH member_ids AS (
             SELECT $1::uuid AS user_id
             UNION
             SELECT af.user_hi_id AS user_id
               FROM active_friendships af
              WHERE af.user_lo_id = $1
             UNION
             SELECT af.user_lo_id AS user_id
               FROM active_friendships af
              WHERE af.user_hi_id = $1
           ),
           blocked_ids AS (
             SELECT ub.blocked_id AS user_id
               FROM user_blocks ub
              WHERE ub.blocker_id = $1
             UNION
             SELECT ub.blocker_id AS user_id
               FROM user_blocks ub
              WHERE ub.blocked_id = $1
           )
           SELECT pi.user_id,
                  pi.display_name,
                  pi.avatar_preset,
                  (pi.user_id = $1) AS is_viewer
             FROM member_ids m
             JOIN profile_identity pi
               ON pi.user_id = m.user_id
              AND pi.is_visible = TRUE
             LEFT JOIN blocked_ids b
               ON b.user_id = m.user_id
            WHERE b.user_id IS NULL`,
          [viewerId],
        );

        const cohort: CohortMemberRow[] = cohortResult.rows.map((row) => ({
          userId: row.user_id,
          displayName: row.display_name,
          avatarPreset: row.avatar_preset,
          isViewer: Boolean(row.is_viewer),
        }));

        const cohortIds = cohort.map((m) => m.userId);

        // 2. Metric read scoped to cohortIds
        let metricData: FriendsMetricSnapshotData;

        if (metric === 'coverage') {
          const totalParams: unknown[] = [];
          const totalScopeSql = buildExperienceScopeFilter(
            scope,
            'e',
            totalParams,
            'friends_coverage',
          );
          const totalResult = await client.query<{ total: number }>(
            `SELECT COUNT(*)::int AS total
               FROM experiences e
              WHERE e.active = TRUE
                ${totalScopeSql}`,
            totalParams,
          );
          const scopeTotal = Number(totalResult.rows[0]?.total ?? 0);

          const completedByUser = new Map<string, number>();
          if (cohortIds.length > 0) {
            const countParams: unknown[] = [cohortIds];
            const countScopeSql = buildExperienceScopeFilter(
              scope,
              'e',
              countParams,
              'friends_coverage',
            );
            const countsResult = await client.query<{
              user_id: string;
              completed: number;
            }>(
              `SELECT c.user_id,
                      COUNT(DISTINCT c.experience_id)::int AS completed
                 FROM completions c
                 JOIN experiences e ON e.id = c.experience_id
                WHERE c.user_id = ANY($1::uuid[])
                  AND e.active = TRUE
                  ${countScopeSql}
                GROUP BY c.user_id`,
              countParams,
            );
            for (const row of countsResult.rows) {
              completedByUser.set(row.user_id, Number(row.completed));
            }
          }

          metricData = { metric: 'coverage', scopeTotal, completedByUser };
        } else if (metric === 'pins') {
          const pinIdsByUser = new Map<string, string[]>();
          if (cohortIds.length > 0) {
            const pinsResult = await client.query<{
              user_id: string;
              pin_id: string;
            }>(
              `SELECT up.user_id, up.pin_id
                 FROM user_pins up
                WHERE up.user_id = ANY($1::uuid[])`,
              [cohortIds],
            );
            for (const row of pinsResult.rows) {
              const list = pinIdsByUser.get(row.user_id);
              if (list) {
                list.push(row.pin_id);
              } else {
                pinIdsByUser.set(row.user_id, [row.pin_id]);
              }
            }
          }
          metricData = { metric: 'pins', pinIdsByUser };
        } else if (metric === 'visits') {
          const visitsByUser = new Map<
            string,
            { readonly visitCount: number; readonly uniqueExperiences: number }
          >();
          if (cohortIds.length > 0) {
            const visitsResult = await client.query<{
              user_id: string;
              visit_count: number;
              unique_experiences: number;
            }>(
              `SELECT el.user_id,
                      COUNT(*)::int AS visit_count,
                      COUNT(DISTINCT el.experience_id)::int AS unique_experiences
                 FROM experience_logs el
                 JOIN experiences e ON e.id = el.experience_id
                WHERE el.user_id = ANY($1::uuid[])
                  AND e.active = TRUE
                GROUP BY el.user_id`,
              [cohortIds],
            );
            for (const row of visitsResult.rows) {
              visitsByUser.set(row.user_id, {
                visitCount: Number(row.visit_count),
                uniqueExperiences: Number(row.unique_experiences),
              });
            }
          }
          metricData = { metric: 'visits', visitsByUser };
        } else if (metric === 'food') {
          const foodByUser = new Map<
            string,
            { readonly uniqueDishes: number; readonly totalLogs: number }
          >();
          if (cohortIds.length > 0) {
            const foodResult = await client.query<{
              user_id: string;
              unique_dishes: number;
              total_logs: number;
            }>(
              `SELECT fil.user_id,
                      COUNT(DISTINCT fil.food_item_id)::int AS unique_dishes,
                      COUNT(*)::int AS total_logs
                 FROM food_item_logs fil
                WHERE fil.user_id = ANY($1::uuid[])
                GROUP BY fil.user_id`,
              [cohortIds],
            );
            for (const row of foodResult.rows) {
              foodByUser.set(row.user_id, {
                uniqueDishes: Number(row.unique_dishes),
                totalLogs: Number(row.total_logs),
              });
            }
          }
          metricData = { metric: 'food', foodByUser };
        } else {
          // metric === 'mickeys': Official approved finds only.
          const foundByUser = new Map<string, number>();
          if (cohortIds.length > 0) {
            const mickeysResult = await client.query<{
              user_id: string;
              found: number;
            }>(
              `SELECT mp.user_id,
                      COUNT(DISTINCT mp.mickey_id)::int AS found
                 FROM mickey_progress mp
                 JOIN hidden_mickeys hm ON hm.id = mp.mickey_id
                WHERE mp.user_id = ANY($1::uuid[])
                  AND mp.found_at IS NOT NULL
                  AND hm.status = 'approved'
                  AND hm.official = TRUE
                GROUP BY mp.user_id`,
              [cohortIds],
            );
            for (const row of mickeysResult.rows) {
              foundByUser.set(row.user_id, Number(row.found));
            }
          }
          metricData = { metric: 'mickeys', foundByUser };
        }

        // 3. Global percentile material over active users with >= 1 active completion
        const percentileResult = await client.query<{
          user_id: string;
          total: number;
        }>(
          `SELECT c.user_id,
                  COUNT(*)::int AS total
             FROM completions c
             JOIN experiences e ON e.id = c.experience_id
             JOIN users u ON u.id = c.user_id
            WHERE e.active = TRUE
              AND ${ACTIVE_USER_SQL('u')}
            GROUP BY c.user_id`,
        );

        let viewerCompletionCount = 0;
        const otherActiveTotals: number[] = [];
        for (const row of percentileResult.rows) {
          const total = Number(row.total);
          if (row.user_id === viewerId) {
            viewerCompletionCount = total;
          } else if (total >= 1) {
            otherActiveTotals.push(total);
          }
        }

        await client.query('COMMIT');
        return {
          cohort,
          metricData,
          viewerCompletionCount,
          otherActiveTotals,
        };
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Preserve original error if rollback also fails.
        }
        throw err;
      } finally {
        client.release();
      }
    },

    async getCommunityExperiences(
      input: GetCommunityExperiencesInput,
    ): Promise<readonly RawCommunityExperienceRow[]> {
      const { scope, category, limit } = input;
      const params: unknown[] = [COMMUNITY_LEADERBOARD_MIN_RATINGS];
      const scopeSql = buildExperienceScopeFilter(
        scope,
        'e',
        params,
        'community',
      );
      let categorySql = '';
      if (category !== 'all') {
        params.push(category);
        categorySql = `AND e.category = $${params.length}`;
      }
      params.push(limit);
      const limitIdx = params.length;

      const result = await pool.query<{
        experience_id: string;
        name: string;
        park: Park | null;
        land: string | null;
        category: ExperienceCategory;
        mean_x10: number;
        count: number;
      }>(
        `SELECT e.id AS experience_id,
                e.name,
                e.park,
                COALESCE(e.land, CASE WHEN r.name <> e.name THEN r.name ELSE NULL END) AS land,
                e.category,
                ar.mean_x10::int AS mean_x10,
                ar.count_ratings::int AS count
           FROM aggregate_ratings ar
           JOIN experiences e ON e.id = ar.experience_id
           LEFT JOIN resorts r ON r.id = e.resort_id
          WHERE e.active = TRUE
            AND ar.count_ratings >= $1
            ${scopeSql}
            ${categorySql}
          ORDER BY ar.mean_x10 DESC, ar.count_ratings DESC, lower(e.name) ASC
          LIMIT $${limitIdx}`,
        params,
      );

      return result.rows.map((row) => ({
        experienceId: row.experience_id,
        name: row.name,
        park: row.park,
        land: row.land,
        category: row.category,
        meanX10: Number(row.mean_x10),
        count: Number(row.count),
      }));
    },

    async getCommunityDishes(
      input: GetCommunityDishesInput,
    ): Promise<readonly RawCommunityDishRow[]> {
      const { scope, limit } = input;
      const params: unknown[] = [COMMUNITY_DISH_MIN_RATERS];
      const scopeSql = buildExperienceScopeFilter(
        scope,
        'e',
        params,
        'community',
      );
      params.push(limit);
      const limitIdx = params.length;

      const result = await pool.query<{
        food_item_id: string;
        dish_name: string;
        experience_id: string;
        restaurant_name: string;
        park: Park | null;
        land: string | null;
        mean_x10: number;
        rater_count: number;
      }>(
        `WITH per_user AS (
           SELECT fil.food_item_id,
                  fil.user_id,
                  AVG(fil.rating::numeric) AS user_mean
             FROM food_item_logs fil
             JOIN users u ON u.id = fil.user_id
            WHERE fil.rating IS NOT NULL
              AND ${ACTIVE_USER_SQL('u')}
            GROUP BY fil.food_item_id, fil.user_id
         ),
         dish_totals AS (
           SELECT pu.food_item_id,
                  COUNT(*)::int AS rater_count,
                  ROUND(AVG(pu.user_mean) * 10)::int AS mean_x10
             FROM per_user pu
            GROUP BY pu.food_item_id
         ),
         dish_agg AS (
           SELECT dt.food_item_id,
                  dt.rater_count,
                  dt.mean_x10
             FROM dish_totals dt
            WHERE dt.rater_count >= $1
         )
         SELECT fi.id AS food_item_id,
                fi.name AS dish_name,
                e.id AS experience_id,
                e.name AS restaurant_name,
                e.park,
                COALESCE(e.land, CASE WHEN r.name <> e.name THEN r.name ELSE NULL END) AS land,
                da.mean_x10::int AS mean_x10,
                da.rater_count::int AS rater_count
           FROM dish_agg da
           JOIN food_items fi ON fi.id = da.food_item_id
           JOIN experiences e ON e.id = fi.experience_id
           LEFT JOIN resorts r ON r.id = e.resort_id
          WHERE fi.source = 'menu_sync'
            AND e.active = TRUE
            ${scopeSql}
          ORDER BY da.mean_x10 DESC, da.rater_count DESC, lower(fi.name) ASC
          LIMIT $${limitIdx}`,
        params,
      );

      return result.rows.map((row) => ({
        foodItemId: row.food_item_id,
        dishName: row.dish_name,
        experienceId: row.experience_id,
        restaurantName: row.restaurant_name,
        park: row.park,
        land: row.land,
        meanX10: Number(row.mean_x10),
        raterCount: Number(row.rater_count),
      }));
    },
  };
}
