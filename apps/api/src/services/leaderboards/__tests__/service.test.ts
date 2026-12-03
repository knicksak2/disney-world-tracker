import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../../errors/AppError.js';
import type { LeaderboardsRepo } from '../repo.js';
import { createLeaderboardsService } from '../service.js';

const USER_1 = '11111111-1111-4111-8111-111111111111';

describe('leaderboards service error cause & logger', () => {
  it('logs and preserves original DB error cause on timeout and unavailable errors', async () => {
    const timeoutErr = Object.assign(new Error('canceling statement due to statement timeout'), {
      code: '57014',
    });
    const dbDownErr = new Error('connection terminated unexpectedly');
    const logger = vi.fn();

    const repo: LeaderboardsRepo = {
      getFriendsSnapshot: vi
        .fn()
        .mockRejectedValueOnce(timeoutErr)
        .mockRejectedValueOnce(dbDownErr),
      getCommunityExperiences: vi.fn(async () => []),
      getCommunityDishes: vi.fn(async () => []),
    };

    const service = createLeaderboardsService({
      repo,
      redis: { get: async () => null, set: async () => 'OK' },
      logger,
    });

    try {
      await service.getFriendsLeaderboard(USER_1, { metric: 'coverage', scope: 'all' });
      expect.unreachable('expected leaderboards_timeout');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe('leaderboards_timeout');
      expect((err as AppError).cause).toBe(timeoutErr);
    }

    try {
      await service.getFriendsLeaderboard(USER_1, { metric: 'pins', scope: 'EPCOT' });
      expect.unreachable('expected leaderboards_unavailable');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe('leaderboards_unavailable');
      expect((err as AppError).cause).toBe(dbDownErr);
    }

    expect(logger).toHaveBeenNthCalledWith(1, {
      kind: 'leaderboards_friends_query_failure',
      code: 'leaderboards_timeout',
      viewerId: USER_1,
      metric: 'coverage',
      scope: 'all',
      error: timeoutErr,
    });
    expect(logger).toHaveBeenNthCalledWith(2, {
      kind: 'leaderboards_friends_query_failure',
      code: 'leaderboards_unavailable',
      viewerId: USER_1,
      metric: 'pins',
      scope: 'all',
      error: dbDownErr,
    });
  });

  it('forwards redis.set cache write failures to the service logger while returning fresh entries', async () => {
    const repo: LeaderboardsRepo = {
      getFriendsSnapshot: vi.fn(),
      getCommunityExperiences: vi.fn(async () => []),
      getCommunityDishes: vi.fn(async () => []),
    };
    const setErr = new Error('redis_readonly');
    const logger = vi.fn();

    const service = createLeaderboardsService({
      repo,
      redis: {
        get: async () => null,
        set: async () => {
          throw setErr;
        },
      },
      logger,
    });

    const res = await service.getCommunityExperiences({
      scope: 'all',
      category: 'all',
      limit: 25,
    });
    expect(res.entries).toEqual([]);
    expect(logger).toHaveBeenCalledTimes(1);
    expect(logger).toHaveBeenCalledWith({
      kind: 'leaderboards_cache_write_failure',
      key: 'community-experiences:v1:all:all:25',
      error: setErr,
    });
  });
});
