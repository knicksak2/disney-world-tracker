/**
 * Pure domain ranking, filtering, and payload validation for Community
 * Experiences and Community Dishes Leaderboards.
 *
 * No I/O, no DB, no clock. Validates: Requirements 5.1–5.4, 6.1–6.5.
 */

import {
  COMMUNITY_DISH_MIN_RATERS,
  COMMUNITY_LEADERBOARD_MIN_RATINGS,
  communityDishesResponseSchema,
  communityExperiencesResponseSchema,
  type AreaType,
  type CommunityDishEntryDTO,
  type CommunityDishesResponseDTO,
  type CommunityExperienceCategoryFilter,
  type CommunityExperienceEntryDTO,
  type CommunityExperiencesResponseDTO,
  type ExperienceCategory,
  type LeaderboardScope,
  type Park,
} from '@dwt/shared';

export interface ScopeTarget {
  readonly park: Park | null;
  readonly areaType: AreaType;
  readonly isResortRepresentation: boolean;
}

export function matchesLeaderboardScope(
  target: ScopeTarget,
  scope: LeaderboardScope,
): boolean {
  if (scope === 'all') {
    return true;
  }
  if (scope === 'Resorts') {
    // Community Resorts scope includes resort-representing hotel rows (R5.2, R6.4).
    return target.areaType === 'Resort';
  }
  return target.park === scope;
}

export interface RawCommunityExperienceInput {
  readonly experienceId: string;
  readonly name: string;
  readonly park: Park | null;
  readonly land: string | null;
  readonly category: ExperienceCategory;
  readonly areaType: AreaType;
  readonly isResortRepresentation: boolean;
  readonly active: boolean;
  readonly meanX10: number;
  readonly count: number;
}

export interface RawCommunityExperienceRow {
  readonly experienceId: string;
  readonly name: string;
  readonly park: Park | null;
  readonly land: string | null;
  readonly category: ExperienceCategory;
  readonly meanX10: number;
  readonly count: number;
}

export function formatCommunityExperienceRows(
  rows: readonly RawCommunityExperienceRow[],
): readonly CommunityExperienceEntryDTO[] {
  return rows.map((row, index) => ({
    rank: index + 1,
    experienceId: row.experienceId,
    name: row.name,
    park: row.park,
    land: row.land,
    category: row.category,
    value: row.meanX10 / 10,
    count: row.count,
  }));
}

export function rankCommunityExperiences(
  rows: readonly RawCommunityExperienceInput[],
  filter: {
    readonly scope: LeaderboardScope;
    readonly category: CommunityExperienceCategoryFilter;
    readonly limit: number;
  },
): readonly CommunityExperienceEntryDTO[] {
  const { scope, category, limit } = filter;
  const eligible = rows.filter(
    (row) =>
      row.active &&
      row.count >= COMMUNITY_LEADERBOARD_MIN_RATINGS &&
      matchesLeaderboardScope(row, scope) &&
      (category === 'all' || row.category === category),
  );

  eligible.sort((a, b) => {
    if (b.meanX10 !== a.meanX10) return b.meanX10 - a.meanX10;
    if (b.count !== a.count) return b.count - a.count;
    const nameA = a.name.toLowerCase();
    const nameB = b.name.toLowerCase();
    if (nameA < nameB) return -1;
    if (nameA > nameB) return 1;
    if (a.experienceId < b.experienceId) return -1;
    if (a.experienceId > b.experienceId) return 1;
    return 0;
  });

  return formatCommunityExperienceRows(eligible.slice(0, limit));
}

export interface RawCommunityDishMeta {
  readonly foodItemId: string;
  readonly dishName: string;
  readonly source: 'menu_sync' | 'user_submitted';
  readonly experienceId: string | null;
  readonly restaurantName: string;
  readonly park: Park | null;
  readonly land: string | null;
  readonly areaType: AreaType;
  readonly isResortRepresentation: boolean;
  readonly experienceActive: boolean;
}

export interface RawRatedFoodLog {
  readonly foodItemId: string;
  readonly userId: string;
  readonly rating: number;
  readonly userActive: boolean;
}

export interface RawCommunityDishRow {
  readonly foodItemId: string;
  readonly dishName: string;
  readonly experienceId: string;
  readonly restaurantName: string;
  readonly park: Park | null;
  readonly land: string | null;
  readonly meanX10: number;
  readonly raterCount: number;
}

export function formatCommunityDishRows(
  rows: readonly RawCommunityDishRow[],
): readonly CommunityDishEntryDTO[] {
  return rows.map((row, index) => ({
    rank: index + 1,
    foodItemId: row.foodItemId,
    dishName: row.dishName,
    experienceId: row.experienceId,
    restaurantName: row.restaurantName,
    park: row.park,
    land: row.land,
    value: row.meanX10 / 10,
    raterCount: row.raterCount,
  }));
}

/**
 * Pure reference model of the SQL Community Dishes aggregation:
 * averages each active user's ratings per dish first, applies the >= 3
 * distinct-rater gate, restricts to active menu_sync items matching `scope`,
 * sorts by `meanX10 DESC, raterCount DESC, lower(dishName) ASC`, and caps at `limit`.
 */
export function rankCommunityDishes(
  dishes: readonly RawCommunityDishMeta[],
  ratedLogs: readonly RawRatedFoodLog[],
  filter: { readonly scope: LeaderboardScope; readonly limit: number },
): readonly CommunityDishEntryDTO[] {
  const { scope, limit } = filter;
  const dishMap = new Map<string, RawCommunityDishMeta>();
  for (const dish of dishes) {
    if (
      dish.source === 'menu_sync' &&
      dish.experienceId !== null &&
      dish.experienceActive &&
      matchesLeaderboardScope(dish, scope)
    ) {
      dishMap.set(dish.foodItemId, dish);
    }
  }

  // Group ratings by foodItemId -> userId -> { sum, count }
  const byDish = new Map<string, Map<string, { sum: number; count: number }>>();
  for (const log of ratedLogs) {
    if (!log.userActive || !dishMap.has(log.foodItemId)) {
      continue;
    }
    let perUser = byDish.get(log.foodItemId);
    if (!perUser) {
      perUser = new Map();
      byDish.set(log.foodItemId, perUser);
    }
    const existing = perUser.get(log.userId);
    if (existing) {
      existing.sum += log.rating;
      existing.count += 1;
    } else {
      perUser.set(log.userId, { sum: log.rating, count: 1 });
    }
  }

  const aggregated: RawCommunityDishRow[] = [];
  for (const [foodItemId, perUser] of byDish.entries()) {
    if (perUser.size < COMMUNITY_DISH_MIN_RATERS) {
      continue;
    }
    let userMeanSum = 0;
    for (const stats of perUser.values()) {
      userMeanSum += stats.sum / stats.count;
    }
    const meanX10 = Math.round((userMeanSum / perUser.size) * 10);
    const meta = dishMap.get(foodItemId)!;
    aggregated.push({
      foodItemId,
      dishName: meta.dishName,
      experienceId: meta.experienceId!,
      restaurantName: meta.restaurantName,
      park: meta.park,
      land: meta.land,
      meanX10,
      raterCount: perUser.size,
    });
  }

  aggregated.sort((a, b) => {
    if (b.meanX10 !== a.meanX10) return b.meanX10 - a.meanX10;
    if (b.raterCount !== a.raterCount) return b.raterCount - a.raterCount;
    const nameA = a.dishName.toLowerCase();
    const nameB = b.dishName.toLowerCase();
    if (nameA < nameB) return -1;
    if (nameA > nameB) return 1;
    if (a.foodItemId < b.foodItemId) return -1;
    if (a.foodItemId > b.foodItemId) return 1;
    return 0;
  });

  return formatCommunityDishRows(aggregated.slice(0, limit));
}

export function validateCommunityExperiencesPayload(
  candidate: unknown,
): CommunityExperiencesResponseDTO | null {
  const res = communityExperiencesResponseSchema.safeParse(candidate);
  return res.success ? res.data : null;
}

export function validateCommunityDishesPayload(
  candidate: unknown,
): CommunityDishesResponseDTO | null {
  const res = communityDishesResponseSchema.safeParse(candidate);
  return res.success ? res.data : null;
}
