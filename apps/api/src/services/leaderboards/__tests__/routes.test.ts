import Fastify, { type FastifyInstance, type preHandlerHookHandler } from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import {
  type CommunityDishesResponseDTO,
  type CommunityExperiencesResponseDTO,
  type FriendsLeaderboardResponseDTO,
} from '@dwt/shared';

import { AppError } from '../../../errors/AppError.js';
import { registerErrorHandler } from '../../../errors/handler.js';
import { leaderboardsRoutes } from '../routes.js';
import type { LeaderboardsService } from '../service.js';

const USER_1 = '11111111-1111-4111-8111-111111111111';
const EXP_1 = '22222222-2222-4222-8222-222222222222';
const FOOD_1 = '33333333-3333-4333-8333-333333333333';

const SAMPLE_FRIENDS: FriendsLeaderboardResponseDTO = {
  metric: 'coverage',
  scope: 'all',
  scopeTotal: 120,
  friendCount: 1,
  viewerRank: 1,
  viewerCompletionCount: 20,
  viewerPercentile: 50,
  entries: [
    {
      userId: USER_1,
      displayName: 'Viewer',
      avatarPreset: null,
      isViewer: true,
      rank: 1,
      primaryValue: 20,
      secondaryValue: null,
      percent: 16.7,
      highestTier: null,
      tierCounts: null,
    },
  ],
};

const SAMPLE_EXPERIENCES: CommunityExperiencesResponseDTO = {
  scope: 'all',
  category: 'all',
  entries: [
    {
      rank: 1,
      experienceId: EXP_1,
      name: 'Cosmic Rewind',
      park: 'EPCOT',
      land: 'World Discovery',
      category: 'Ride',
      value: 9.7,
      count: 15,
    },
  ],
};

const SAMPLE_DISHES: CommunityDishesResponseDTO = {
  scope: 'all',
  entries: [
    {
      rank: 1,
      foodItemId: FOOD_1,
      dishName: 'Bread Service',
      experienceId: EXP_1,
      restaurantName: 'Sanaa',
      park: null,
      land: 'Kidani Village',
      value: 9.5,
      raterCount: 6,
    },
  ],
};

function makeFakeSession(userId: string | null): preHandlerHookHandler {
  return async (request) => {
    if (userId === null) {
      throw new AppError('unauthorized', 'Authentication is required.');
    }
    (request as { userId?: string }).userId = userId;
  };
}

function makeFakeService(): LeaderboardsService {
  return {
    getFriendsLeaderboard: vi.fn(async () => SAMPLE_FRIENDS),
    getCommunityExperiences: vi.fn(async () => SAMPLE_EXPERIENCES),
    getCommunityDishes: vi.fn(async () => SAMPLE_DISHES),
  };
}

async function buildTestApp(
  service: LeaderboardsService,
  requireSession: preHandlerHookHandler,
): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  registerErrorHandler(app);
  await app.register(leaderboardsRoutes({ service, requireSession }));
  return app;
}

describe('leaderboards routes (server.inject)', () => {
  it('returns 401 unauthorized on GET /leaderboards/friends without a session', async () => {
    const service = makeFakeService();
    const app = await buildTestApp(service, makeFakeSession(null));

    const res = await app.inject({
      method: 'GET',
      url: '/leaderboards/friends',
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('unauthorized');
    expect(service.getFriendsLeaderboard).not.toHaveBeenCalled();
    await app.close();
  });

  it('returns 200 with defaults and forwards validated query params on all 3 endpoints', async () => {
    const service = makeFakeService();
    const app = await buildTestApp(service, makeFakeSession(USER_1));

    const friendsRes = await app.inject({
      method: 'GET',
      url: '/leaderboards/friends?metric=pins&scope=EPCOT',
    });
    expect(friendsRes.statusCode).toBe(200);
    expect(friendsRes.json()).toEqual(SAMPLE_FRIENDS);
    expect(service.getFriendsLeaderboard).toHaveBeenCalledWith(USER_1, {
      metric: 'pins',
      scope: 'EPCOT',
    });

    const expRes = await app.inject({
      method: 'GET',
      url: '/leaderboards/community/experiences?scope=Magic%20Kingdom&category=Character_Meet&limit=10',
    });
    expect(expRes.statusCode).toBe(200);
    expect(expRes.json()).toEqual(SAMPLE_EXPERIENCES);
    expect(service.getCommunityExperiences).toHaveBeenCalledWith({
      scope: 'Magic Kingdom',
      category: 'Character_Meet',
      limit: 10,
    });

    const dishRes = await app.inject({
      method: 'GET',
      url: '/leaderboards/community/dishes',
    });
    expect(dishRes.statusCode).toBe(200);
    expect(dishRes.json()).toEqual(SAMPLE_DISHES);
    expect(service.getCommunityDishes).toHaveBeenCalledWith({
      scope: 'all',
      limit: 25,
    });

    await app.close();
  });

  it('returns 400 validation_failed on invalid or unknown query params across all 3 routes', async () => {
    const service = makeFakeService();
    const app = await buildTestApp(service, makeFakeSession(USER_1));

    const badFriends = await app.inject({
      method: 'GET',
      url: '/leaderboards/friends?metric=invalid',
    });
    expect(badFriends.statusCode).toBe(400);
    expect(badFriends.json().error.code).toBe('validation_failed');
    expect(badFriends.json().error.field).toBe('metric');

    const badExpLimit = await app.inject({
      method: 'GET',
      url: '/leaderboards/community/experiences?limit=51',
    });
    expect(badExpLimit.statusCode).toBe(400);
    expect(badExpLimit.json().error.code).toBe('validation_failed');
    expect(badExpLimit.json().error.field).toBe('limit');

    const badDishUnknown = await app.inject({
      method: 'GET',
      url: '/leaderboards/community/dishes?unknown=1',
    });
    expect(badDishUnknown.statusCode).toBe(400);
    expect(badDishUnknown.json().error.code).toBe('validation_failed');

    expect(service.getFriendsLeaderboard).not.toHaveBeenCalled();
    expect(service.getCommunityExperiences).not.toHaveBeenCalled();
    expect(service.getCommunityDishes).not.toHaveBeenCalled();
    await app.close();
  });

  it('maps 503 leaderboards_timeout / leaderboards_unavailable and propagates 500 internal_error', async () => {
    const service = makeFakeService();
    (service.getFriendsLeaderboard as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new AppError('leaderboards_timeout', 'timeout'))
      .mockRejectedValueOnce(
        new AppError('leaderboards_unavailable', 'unavailable'),
      );
    (
      service.getCommunityExperiences as ReturnType<typeof vi.fn>
    ).mockRejectedValueOnce(new Error('redis_down'));

    const app = await buildTestApp(service, makeFakeSession(USER_1));

    const timeoutRes = await app.inject({
      method: 'GET',
      url: '/leaderboards/friends',
    });
    expect(timeoutRes.statusCode).toBe(503);
    expect(timeoutRes.json().error.code).toBe('leaderboards_timeout');

    const unavailRes = await app.inject({
      method: 'GET',
      url: '/leaderboards/friends',
    });
    expect(unavailRes.statusCode).toBe(503);
    expect(unavailRes.json().error.code).toBe('leaderboards_unavailable');

    const redisRes = await app.inject({
      method: 'GET',
      url: '/leaderboards/community/experiences',
    });
    expect(redisRes.statusCode).toBe(500);
    expect(redisRes.json().error.code).toBe('internal_error');

    await app.close();
  });
});
