import { useQuery } from '@tanstack/react-query';
import {
  COMMUNITY_LEADERBOARD_DEFAULT_LIMIT,
  type CommunityDishesResponseDTO,
  type CommunityExperienceCategoryFilter,
  type CommunityExperiencesResponseDTO,
  type FriendsLeaderboardMetric,
  type FriendsLeaderboardResponseDTO,
  type LeaderboardScope,
} from '@dwt/shared';

import { apiRequest, type ApiError } from '../../api/client';

export const LEADERBOARD_QUERY_STALE_TIMES = {
  friends: 60 * 1000,
  community: 5 * 60 * 1000,
} as const;

export const leaderboardsKeys = {
  all: ['leaderboards'] as const,
  friends: (metric: FriendsLeaderboardMetric, scope: LeaderboardScope) =>
    ['leaderboards', 'friends', metric, scope] as const,
  communityExperiences: (
    scope: LeaderboardScope,
    category: CommunityExperienceCategoryFilter,
    limit: number,
  ) =>
    ['leaderboards', 'community', 'experiences', scope, category, limit] as const,
  communityDishes: (scope: LeaderboardScope, limit: number) =>
    ['leaderboards', 'community', 'dishes', scope, limit] as const,
};

export function useFriendsLeaderboard(
  metric: FriendsLeaderboardMetric,
  scope: LeaderboardScope,
  enabled = true,
) {
  const effectiveScope = metric === 'coverage' ? scope : 'all';
  const params = new URLSearchParams({
    metric,
    scope: effectiveScope,
  });

  return useQuery<FriendsLeaderboardResponseDTO, ApiError>({
    queryKey: leaderboardsKeys.friends(metric, effectiveScope),
    queryFn: () =>
      apiRequest<FriendsLeaderboardResponseDTO>(
        'GET',
        `/leaderboards/friends?${params.toString()}`,
      ),
    enabled,
    staleTime: LEADERBOARD_QUERY_STALE_TIMES.friends,
  });
}

export function useCommunityExperiences(
  scope: LeaderboardScope,
  category: CommunityExperienceCategoryFilter,
  limit = COMMUNITY_LEADERBOARD_DEFAULT_LIMIT,
  enabled = true,
) {
  const params = new URLSearchParams({
    scope,
    category,
    limit: String(limit),
  });

  return useQuery<CommunityExperiencesResponseDTO, ApiError>({
    queryKey: leaderboardsKeys.communityExperiences(scope, category, limit),
    queryFn: () =>
      apiRequest<CommunityExperiencesResponseDTO>(
        'GET',
        `/leaderboards/community/experiences?${params.toString()}`,
      ),
    enabled,
    staleTime: LEADERBOARD_QUERY_STALE_TIMES.community,
  });
}

export function useCommunityDishes(
  scope: LeaderboardScope,
  limit = COMMUNITY_LEADERBOARD_DEFAULT_LIMIT,
  enabled = true,
) {
  const params = new URLSearchParams({
    scope,
    limit: String(limit),
  });

  return useQuery<CommunityDishesResponseDTO, ApiError>({
    queryKey: leaderboardsKeys.communityDishes(scope, limit),
    queryFn: () =>
      apiRequest<CommunityDishesResponseDTO>(
        'GET',
        `/leaderboards/community/dishes?${params.toString()}`,
      ),
    enabled,
    staleTime: LEADERBOARD_QUERY_STALE_TIMES.community,
  });
}
