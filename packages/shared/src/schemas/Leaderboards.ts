/**
 * Zod schemas for the Leaderboards feature (`.kiro/specs/leaderboards`).
 */

import { z } from 'zod';

import {
  COMMUNITY_DISH_MIN_RATERS,
  COMMUNITY_LEADERBOARD_DEFAULT_LIMIT,
  COMMUNITY_LEADERBOARD_KINDS,
  COMMUNITY_LEADERBOARD_MAX_LIMIT,
  COMMUNITY_LEADERBOARD_MIN_RATINGS,
  FRIENDS_LEADERBOARD_METRICS,
  LEADERBOARD_SCOPES,
} from '../constants/leaderboards.js';
import {
  experienceCategorySchema,
  parkSchema,
  uuidSchema,
} from './primitives.js';
import { pinTierSchema } from './Pin.js';

export const friendsLeaderboardMetricSchema = z.enum(FRIENDS_LEADERBOARD_METRICS);
export const leaderboardScopeSchema = z.enum(LEADERBOARD_SCOPES);
export const communityLeaderboardKindSchema = z.enum(COMMUNITY_LEADERBOARD_KINDS);
export const communityExperienceCategoryFilterSchema = z.union([
  z.literal('all'),
  experienceCategorySchema,
]);

export const friendsLeaderboardQuerySchema = z
  .object({
    metric: friendsLeaderboardMetricSchema.default('coverage'),
    scope: leaderboardScopeSchema.default('all'),
  })
  .strict();

export const communityExperiencesQuerySchema = z
  .object({
    scope: leaderboardScopeSchema.default('all'),
    category: communityExperienceCategoryFilterSchema.default('all'),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(COMMUNITY_LEADERBOARD_MAX_LIMIT)
      .default(COMMUNITY_LEADERBOARD_DEFAULT_LIMIT),
  })
  .strict();

export const communityDishesQuerySchema = z
  .object({
    scope: leaderboardScopeSchema.default('all'),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(COMMUNITY_LEADERBOARD_MAX_LIMIT)
      .default(COMMUNITY_LEADERBOARD_DEFAULT_LIMIT),
  })
  .strict();

export type FriendsLeaderboardQuery = z.infer<typeof friendsLeaderboardQuerySchema>;
export type CommunityExperiencesQuery = z.infer<typeof communityExperiencesQuerySchema>;
export type CommunityDishesQuery = z.infer<typeof communityDishesQuerySchema>;

export const pinTierCountsSchema = z
  .object({
    bronze: z.number().int().min(0),
    silver: z.number().int().min(0),
    gold: z.number().int().min(0),
    amethyst: z.number().int().min(0),
    pearl: z.number().int().min(0),
    prism: z.number().int().min(0),
    mythic: z.number().int().min(0),
  })
  .strict();

export const friendsLeaderboardEntrySchema = z
  .object({
    userId: uuidSchema,
    displayName: z.string().min(1).max(100),
    avatarPreset: z.string().min(1).max(100).nullable(),
    isViewer: z.boolean(),
    rank: z.number().int().min(1),
    primaryValue: z.number().int().min(0),
    secondaryValue: z.number().int().min(0).nullable(),
    percent: z.number().min(0).max(100).nullable(),
    highestTier: pinTierSchema.nullable(),
    tierCounts: pinTierCountsSchema.nullable(),
  })
  .strict();

export const friendsLeaderboardResponseSchema = z
  .object({
    metric: friendsLeaderboardMetricSchema,
    scope: leaderboardScopeSchema,
    scopeTotal: z.number().int().min(0).nullable(),
    friendCount: z.number().int().min(0),
    viewerRank: z.number().int().min(1),
    viewerCompletionCount: z.number().int().min(0),
    viewerPercentile: z.number().min(0).max(100),
    entries: z.array(friendsLeaderboardEntrySchema).min(1),
  })
  .strict();

export const communityExperienceEntrySchema = z
  .object({
    rank: z.number().int().min(1),
    experienceId: uuidSchema,
    name: z.string().min(1).max(200),
    park: parkSchema.nullable(),
    land: z.string().min(1).max(200).nullable(),
    category: experienceCategorySchema,
    value: z.number().min(1).max(10),
    count: z.number().int().min(COMMUNITY_LEADERBOARD_MIN_RATINGS),
  })
  .strict();

export const communityExperiencesResponseSchema = z
  .object({
    scope: leaderboardScopeSchema,
    category: communityExperienceCategoryFilterSchema,
    entries: z.array(communityExperienceEntrySchema).max(COMMUNITY_LEADERBOARD_MAX_LIMIT),
  })
  .strict();

export const communityDishEntrySchema = z
  .object({
    rank: z.number().int().min(1),
    foodItemId: uuidSchema,
    dishName: z.string().min(1).max(200),
    experienceId: uuidSchema,
    restaurantName: z.string().min(1).max(200),
    park: parkSchema.nullable(),
    land: z.string().min(1).max(200).nullable(),
    value: z.number().min(1).max(10),
    raterCount: z.number().int().min(COMMUNITY_DISH_MIN_RATERS),
  })
  .strict();

export const communityDishesResponseSchema = z
  .object({
    scope: leaderboardScopeSchema,
    entries: z.array(communityDishEntrySchema).max(COMMUNITY_LEADERBOARD_MAX_LIMIT),
  })
  .strict();
