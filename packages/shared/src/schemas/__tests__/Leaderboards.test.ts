import { describe, expect, it } from 'vitest';

import {
  COMMUNITY_DISH_MIN_RATERS,
  COMMUNITY_LEADERBOARD_DEFAULT_LIMIT,
  COMMUNITY_LEADERBOARD_KINDS,
  COMMUNITY_LEADERBOARD_MAX_LIMIT,
  COMMUNITY_LEADERBOARD_MIN_RATINGS,
  ERROR_CODES,
  EXPERIENCE_CATEGORIES,
  FRIENDS_LEADERBOARD_METRICS,
  LEADERBOARD_SCOPES,
  PARKS,
  communityDishEntrySchema,
  communityDishesQuerySchema,
  communityDishesResponseSchema,
  communityExperienceEntrySchema,
  communityExperiencesQuerySchema,
  communityExperiencesResponseSchema,
  errorCodeToHttpStatus,
  friendsLeaderboardEntrySchema,
  friendsLeaderboardQuerySchema,
  friendsLeaderboardResponseSchema,
  pinTierCountsSchema,
} from '../../index.js';

const USER_1 = '11111111-1111-4111-8111-111111111111';
const EXP_1 = '22222222-2222-4222-8222-222222222222';
const FOOD_1 = '33333333-3333-4333-8333-333333333333';

describe('leaderboards constants', () => {
  it('defines the expected metrics, scopes, kinds, and thresholds', () => {
    expect(FRIENDS_LEADERBOARD_METRICS).toEqual([
      'coverage',
      'pins',
      'visits',
      'food',
      'mickeys',
    ]);
    expect(LEADERBOARD_SCOPES).toEqual(['all', ...PARKS, 'Resorts']);
    expect(COMMUNITY_LEADERBOARD_KINDS).toEqual(['experiences', 'dishes']);
    expect(COMMUNITY_LEADERBOARD_DEFAULT_LIMIT).toBe(25);
    expect(COMMUNITY_LEADERBOARD_MAX_LIMIT).toBe(50);
    expect(COMMUNITY_LEADERBOARD_MIN_RATINGS).toBe(3);
    expect(COMMUNITY_DISH_MIN_RATERS).toBe(3);
  });
});

describe('leaderboards error codes', () => {
  it('includes leaderboards_unavailable and leaderboards_timeout mapped to 503', () => {
    expect(ERROR_CODES).toContain('leaderboards_unavailable');
    expect(ERROR_CODES).toContain('leaderboards_timeout');
    expect(errorCodeToHttpStatus.leaderboards_unavailable).toBe(503);
    expect(errorCodeToHttpStatus.leaderboards_timeout).toBe(503);
  });
});

describe('friendsLeaderboardQuerySchema', () => {
  it('defaults metric to coverage and scope to all', () => {
    expect(friendsLeaderboardQuerySchema.parse({})).toEqual({
      metric: 'coverage',
      scope: 'all',
    });
  });

  it('accepts every valid metric and scope combination', () => {
    for (const metric of FRIENDS_LEADERBOARD_METRICS) {
      for (const scope of LEADERBOARD_SCOPES) {
        expect(friendsLeaderboardQuerySchema.parse({ metric, scope })).toEqual({
          metric,
          scope,
        });
      }
    }
  });

  it('rejects invalid metrics, scopes, and unknown keys', () => {
    expect(friendsLeaderboardQuerySchema.safeParse({ metric: 'badges' }).success).toBe(false);
    expect(friendsLeaderboardQuerySchema.safeParse({ scope: 'Tokyo Disneyland' }).success).toBe(
      false,
    );
    expect(
      friendsLeaderboardQuerySchema.safeParse({ metric: 'coverage', extra: 'nope' }).success,
    ).toBe(false);
  });
});

describe('communityExperiencesQuerySchema', () => {
  it('defaults scope=all, category=all, and limit=25', () => {
    expect(communityExperiencesQuerySchema.parse({})).toEqual({
      scope: 'all',
      category: 'all',
      limit: 25,
    });
  });

  it('coerces string limits within 1..50 and accepts every ExperienceCategory', () => {
    expect(
      communityExperiencesQuerySchema.parse({
        scope: 'Magic Kingdom',
        category: 'Character_Meet',
        limit: '1',
      }),
    ).toEqual({
      scope: 'Magic Kingdom',
      category: 'Character_Meet',
      limit: 1,
    });

    expect(
      communityExperiencesQuerySchema.parse({
        scope: 'Resorts',
        category: EXPERIENCE_CATEGORIES[0],
        limit: '50',
      }),
    ).toEqual({
      scope: 'Resorts',
      category: 'Ride',
      limit: 50,
    });
  });

  it('rejects out-of-range limits, non-integer limits, bad filters, and unknown keys', () => {
    expect(communityExperiencesQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
    expect(communityExperiencesQuerySchema.safeParse({ limit: '51' }).success).toBe(false);
    expect(communityExperiencesQuerySchema.safeParse({ limit: '-1' }).success).toBe(false);
    expect(communityExperiencesQuerySchema.safeParse({ limit: '12.5' }).success).toBe(false);
    expect(communityExperiencesQuerySchema.safeParse({ limit: 'abc' }).success).toBe(false);
    expect(communityExperiencesQuerySchema.safeParse({ scope: 'OtherPark' }).success).toBe(false);
    expect(communityExperiencesQuerySchema.safeParse({ category: 'Pool' }).success).toBe(false);
    expect(
      communityExperiencesQuerySchema.safeParse({ scope: 'all', extra: true }).success,
    ).toBe(false);
  });
});

describe('communityDishesQuerySchema', () => {
  it('defaults scope=all and limit=25', () => {
    expect(communityDishesQuerySchema.parse({})).toEqual({
      scope: 'all',
      limit: 25,
    });
  });

  it('accepts valid scope and coerced limit', () => {
    expect(
      communityDishesQuerySchema.parse({ scope: 'EPCOT', limit: '40' }),
    ).toEqual({
      scope: 'EPCOT',
      limit: 40,
    });
  });

  it('rejects out-of-bounds limit, non-integer limit, invalid scope, and unknown keys', () => {
    expect(communityDishesQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(communityDishesQuerySchema.safeParse({ limit: 51 }).success).toBe(false);
    expect(communityDishesQuerySchema.safeParse({ limit: 10.2 }).success).toBe(false);
    expect(communityDishesQuerySchema.safeParse({ scope: 'Invalid' }).success).toBe(false);
    expect(communityDishesQuerySchema.safeParse({ category: 'Restaurant' }).success).toBe(false);
  });
});

describe('leaderboards entry and response schemas', () => {
  const validTierCounts = {
    bronze: 5,
    silver: 3,
    gold: 2,
    amethyst: 1,
    pearl: 0,
    prism: 0,
    mythic: 0,
  };

  it('validates pinTierCountsSchema and rejects missing or unknown tiers', () => {
    expect(pinTierCountsSchema.safeParse(validTierCounts).success).toBe(true);
    const { mythic: _m, ...missingMythic } = validTierCounts;
    expect(pinTierCountsSchema.safeParse(missingMythic).success).toBe(false);
    expect(pinTierCountsSchema.safeParse({ ...validTierCounts, platinum: 1 }).success).toBe(
      false,
    );
  });

  it('validates friendsLeaderboardResponseSchema and rejects unknown keys', () => {
    const entry = {
      userId: USER_1,
      displayName: 'Mickey Fan',
      avatarPreset: 'castle',
      isViewer: true,
      rank: 1,
      primaryValue: 11,
      secondaryValue: null,
      percent: null,
      highestTier: 'amethyst' as const,
      tierCounts: validTierCounts,
    };
    expect(friendsLeaderboardEntrySchema.safeParse(entry).success).toBe(true);

    const payload = {
      metric: 'pins' as const,
      scope: 'all' as const,
      scopeTotal: null,
      friendCount: 0,
      viewerRank: 1,
      viewerCompletionCount: 12,
      viewerPercentile: 75.5,
      entries: [entry],
    };
    expect(friendsLeaderboardResponseSchema.safeParse(payload).success).toBe(true);
    expect(
      friendsLeaderboardResponseSchema.safeParse({ ...payload, extra: 1 }).success,
    ).toBe(false);
    expect(
      friendsLeaderboardResponseSchema.safeParse({ ...payload, entries: [] }).success,
    ).toBe(false);
  });

  it('validates communityExperiencesResponseSchema and enforces count >= 3 and value in [1, 10]', () => {
    const entry = {
      rank: 1,
      experienceId: EXP_1,
      name: 'Guardians of the Galaxy: Cosmic Rewind',
      park: 'EPCOT' as const,
      land: 'World Discovery',
      category: 'Ride' as const,
      value: 9.7,
      count: 14,
    };
    expect(communityExperienceEntrySchema.safeParse(entry).success).toBe(true);
    expect(
      communityExperiencesResponseSchema.safeParse({
        scope: 'EPCOT',
        category: 'all',
        entries: [entry],
      }).success,
    ).toBe(true);

    expect(
      communityExperienceEntrySchema.safeParse({ ...entry, count: 2 }).success,
    ).toBe(false);
    expect(
      communityExperienceEntrySchema.safeParse({ ...entry, value: 10.5 }).success,
    ).toBe(false);
    expect(
      communityExperienceEntrySchema.safeParse({ ...entry, value: 0.5 }).success,
    ).toBe(false);
  });

  it('validates communityDishesResponseSchema and enforces raterCount >= 3', () => {
    const entry = {
      rank: 1,
      foodItemId: FOOD_1,
      dishName: 'Bread Service',
      experienceId: EXP_1,
      restaurantName: 'Sanaa',
      park: null,
      land: "Disney's Animal Kingdom Villas - Kidani Village",
      value: 9.4,
      raterCount: 5,
    };
    expect(communityDishEntrySchema.safeParse(entry).success).toBe(true);
    expect(
      communityDishesResponseSchema.safeParse({
        scope: 'Resorts',
        entries: [entry],
      }).success,
    ).toBe(true);

    expect(
      communityDishEntrySchema.safeParse({ ...entry, raterCount: 2 }).success,
    ).toBe(false);
    expect(
      communityDishEntrySchema.safeParse({ ...entry, value: 11 }).success,
    ).toBe(false);
  });
});
