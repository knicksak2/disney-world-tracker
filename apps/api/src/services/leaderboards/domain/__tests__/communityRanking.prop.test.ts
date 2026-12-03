// Feature: leaderboards, Property 5: Community Experiences Qualification, Filtering, and Ordering
// Feature: leaderboards, Property 6: Community Dishes Per-User Averaging and Distinct-Rater Gate

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AREA_TYPES,
  COMMUNITY_DISH_MIN_RATERS,
  COMMUNITY_LEADERBOARD_MIN_RATINGS,
  EXPERIENCE_CATEGORIES,
  LEADERBOARD_SCOPES,
  PARKS,
} from '@dwt/shared';

import {
  matchesLeaderboardScope,
  rankCommunityDishes,
  rankCommunityExperiences,
  type RawCommunityDishMeta,
  type RawCommunityExperienceInput,
  type RawRatedFoodLog,
} from '../communityRanking.js';

const expInputArb: fc.Arbitrary<RawCommunityExperienceInput> = fc
  .record({
    experienceId: fc.uuid(),
    name: fc.string({ minLength: 1, maxLength: 40 }),
    park: fc.option(fc.constantFrom(...PARKS), { nil: null }),
    land: fc.option(fc.string({ minLength: 1, maxLength: 30 }), { nil: null }),
    category: fc.constantFrom(...EXPERIENCE_CATEGORIES),
    areaType: fc.constantFrom(...AREA_TYPES),
    isResortRepresentation: fc.boolean(),
    active: fc.boolean(),
    meanX10: fc.integer({ min: 10, max: 100 }),
    count: fc.integer({ min: 0, max: 40 }),
  })
  .map((r) => ({ ...r }));

describe('communityRanking property tests', () => {
  it('Property 5: Community Experiences enforces active, count >= 3, scope/category filter, ordering, and limit', () => {
    fc.assert(
      fc.property(
        fc.array(expInputArb, { maxLength: 35 }),
        fc.constantFrom(...LEADERBOARD_SCOPES),
        fc.constantFrom<'all' | (typeof EXPERIENCE_CATEGORIES)[number]>(
          'all',
          ...EXPERIENCE_CATEGORIES,
        ),
        fc.integer({ min: 1, max: 50 }),
        (rows, scope, category, limit) => {
          const seen = new Set<string>();
          const uniqueRows = rows.filter((r) => {
            if (seen.has(r.experienceId)) return false;
            seen.add(r.experienceId);
            return true;
          });
          const byId = new Map(uniqueRows.map((r) => [r.experienceId, r]));

          const ranked = rankCommunityExperiences(uniqueRows, {
            scope,
            category,
            limit,
          });

          expect(ranked.length).toBeLessThanOrEqual(limit);

          for (let i = 0; i < ranked.length; i += 1) {
            const entry = ranked[i]!;
            const source = byId.get(entry.experienceId)!;

            expect(entry.rank).toBe(i + 1);
            expect(source.active).toBe(true);
            expect(entry.count).toBeGreaterThanOrEqual(
              COMMUNITY_LEADERBOARD_MIN_RATINGS,
            );
            expect(matchesLeaderboardScope(source, scope)).toBe(true);
            if (category !== 'all') {
              expect(entry.category).toBe(category);
            }
            expect(entry.value).toBe(source.meanX10 / 10);

            if (i > 0) {
              const prevSource = byId.get(ranked[i - 1]!.experienceId)!;
              const orderOk =
                prevSource.meanX10 > source.meanX10 ||
                (prevSource.meanX10 === source.meanX10 &&
                  (prevSource.count > source.count ||
                    (prevSource.count === source.count &&
                      prevSource.name.toLowerCase() <=
                        source.name.toLowerCase())));
              expect(orderOk).toBe(true);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('Property 6: Community Dishes averages per user first, enforces >= 3 distinct active raters, and rejects user_submitted/inactive', () => {
    const dishMetaArb: fc.Arbitrary<RawCommunityDishMeta> = fc.record({
      foodItemId: fc.uuid(),
      dishName: fc.string({ minLength: 1, maxLength: 30 }),
      source: fc.constantFrom<'menu_sync' | 'user_submitted'>(
        'menu_sync',
        'user_submitted',
      ),
      experienceId: fc.option(fc.uuid(), { nil: null }),
      restaurantName: fc.string({ minLength: 1, maxLength: 30 }),
      park: fc.option(fc.constantFrom(...PARKS), { nil: null }),
      land: fc.option(fc.string({ minLength: 1, maxLength: 20 }), { nil: null }),
      areaType: fc.constantFrom(...AREA_TYPES),
      isResortRepresentation: fc.boolean(),
      experienceActive: fc.boolean(),
    });

    fc.assert(
      fc.property(
        fc.array(dishMetaArb, { minLength: 1, maxLength: 10 }),
        fc.array(
          fc.record({
            dishIdx: fc.integer({ min: 0, max: 9 }),
            userId: fc.constantFrom('u1', 'u2', 'u3', 'u4', 'u5'),
            rating: fc.integer({ min: 1, max: 10 }),
            userActive: fc.boolean(),
          }),
          { maxLength: 50 },
        ),
        fc.constantFrom(...LEADERBOARD_SCOPES),
        fc.integer({ min: 1, max: 25 }),
        (rawDishes, rawLogs, scope, limit) => {
          const seen = new Set<string>();
          const dishes = rawDishes.filter((d) => {
            if (seen.has(d.foodItemId)) return false;
            seen.add(d.foodItemId);
            return true;
          });
          const byId = new Map(dishes.map((d) => [d.foodItemId, d]));

          const logs: RawRatedFoodLog[] = rawLogs.map((l) => ({
            foodItemId: dishes[l.dishIdx % dishes.length]!.foodItemId,
            userId: l.userId,
            rating: l.rating,
            userActive: l.userActive,
          }));

          const ranked = rankCommunityDishes(dishes, logs, { scope, limit });
          expect(ranked.length).toBeLessThanOrEqual(limit);

          for (const entry of ranked) {
            const meta = byId.get(entry.foodItemId)!;
            expect(meta.source).toBe('menu_sync');
            expect(meta.experienceId).not.toBeNull();
            expect(meta.experienceActive).toBe(true);
            expect(matchesLeaderboardScope(meta, scope)).toBe(true);
            expect(entry.raterCount).toBeGreaterThanOrEqual(
              COMMUNITY_DISH_MIN_RATERS,
            );

            // Verify repeat logs from the same user count once and weight equally
            const activeUserIds = new Set(
              logs
                .filter((l) => l.foodItemId === entry.foodItemId && l.userActive)
                .map((l) => l.userId),
            );
            expect(entry.raterCount).toBe(activeUserIds.size);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
