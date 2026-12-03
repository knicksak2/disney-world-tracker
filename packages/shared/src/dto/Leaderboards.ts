/**
 * Leaderboards DTOs (`.kiro/specs/leaderboards`).
 */

import type { ExperienceCategory, Park, PinTier } from '../enums.js';
import type {
  COMMUNITY_LEADERBOARD_KINDS,
  FRIENDS_LEADERBOARD_METRICS,
  LEADERBOARD_SCOPES,
} from '../constants/leaderboards.js';

export type FriendsLeaderboardMetric = (typeof FRIENDS_LEADERBOARD_METRICS)[number];
export type LeaderboardScope = (typeof LEADERBOARD_SCOPES)[number];
export type CommunityLeaderboardKind = (typeof COMMUNITY_LEADERBOARD_KINDS)[number];
export type CommunityExperienceCategoryFilter = 'all' | ExperienceCategory;

export interface FriendsLeaderboardEntryDTO {
  readonly userId: string;
  readonly displayName: string;
  readonly avatarPreset: string | null;
  readonly isViewer: boolean;
  readonly rank: number;
  readonly primaryValue: number;
  readonly secondaryValue: number | null;
  readonly percent: number | null;
  readonly highestTier: PinTier | null;
  readonly tierCounts: Readonly<Record<PinTier, number>> | null;
}

export interface FriendsLeaderboardResponseDTO {
  readonly metric: FriendsLeaderboardMetric;
  readonly scope: LeaderboardScope;
  readonly scopeTotal: number | null;
  readonly friendCount: number;
  readonly viewerRank: number;
  readonly viewerCompletionCount: number;
  readonly viewerPercentile: number;
  readonly entries: readonly FriendsLeaderboardEntryDTO[];
}

export interface CommunityExperienceEntryDTO {
  readonly rank: number;
  readonly experienceId: string;
  readonly name: string;
  readonly park: Park | null;
  readonly land: string | null;
  readonly category: ExperienceCategory;
  readonly value: number;
  readonly count: number;
}

export interface CommunityExperiencesResponseDTO {
  readonly scope: LeaderboardScope;
  readonly category: CommunityExperienceCategoryFilter;
  readonly entries: readonly CommunityExperienceEntryDTO[];
}

export interface CommunityDishEntryDTO {
  readonly rank: number;
  readonly foodItemId: string;
  readonly dishName: string;
  readonly experienceId: string;
  readonly restaurantName: string;
  readonly park: Park | null;
  readonly land: string | null;
  readonly value: number;
  readonly raterCount: number;
}

export interface CommunityDishesResponseDTO {
  readonly scope: LeaderboardScope;
  readonly entries: readonly CommunityDishEntryDTO[];
}
