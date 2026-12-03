// Feature: leaderboards, Property 7: Community Redis Cache Refresh Budget and Self-Healing

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { CommunityDishesResponseDTO } from '@dwt/shared';

import {
  COMMUNITY_LEADERBOARD_TTL_SECONDS,
  communityDishesCacheKey,
  getCachedOrLoad,
  type LeaderboardsRedis,
} from '../cache.js';
import { validateCommunityDishesPayload } from '../domain/communityRanking.js';

const TTL_MS = COMMUNITY_LEADERBOARD_TTL_SECONDS * 1000;

class FakeTimedRedis implements LeaderboardsRedis {
  private readonly store = new Map<
    string,
    { value: string; expiresAtMs: number }
  >();
  public nowMs = 1_000_000;
  public failNextGet = false;
  public failNextSet = false;

  async get(key: string): Promise<string | null> {
    if (this.failNextGet) {
      this.failNextGet = false;
      throw new Error('redis_get_down');
    }
    const entry = this.store.get(key);
    if (!entry) return null;
    if (this.nowMs >= entry.expiresAtMs) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  async set(
    key: string,
    value: string,
    ...args: Array<string | number>
  ): Promise<string> {
    if (this.failNextSet) {
      this.failNextSet = false;
      throw new Error('redis_set_down');
    }
    const exIdx = args.indexOf('EX');
    const ttlSec = exIdx >= 0 ? Number(args[exIdx + 1]) : COMMUNITY_LEADERBOARD_TTL_SECONDS;
    this.store.set(key, { value, expiresAtMs: this.nowMs + ttlSec * 1000 });
    return 'OK';
  }

  corruptRaw(key: string, raw: string): void {
    this.store.set(key, { value: raw, expiresAtMs: this.nowMs + TTL_MS });
  }
}

const SAMPLE_PAYLOAD: CommunityDishesResponseDTO = {
  scope: 'all',
  entries: [
    {
      rank: 1,
      foodItemId: '33333333-3333-4333-8333-333333333333',
      dishName: 'Bread Service',
      experienceId: '22222222-2222-4222-8222-222222222222',
      restaurantName: 'Sanaa',
      park: null,
      land: 'Kidani Village',
      value: 9.5,
      raterCount: 4,
    },
  ],
};

describe('leaderboards cache property tests', () => {
  it('Property 7: executes at most 1 load per 300s TTL window and self-heals invalid payloads', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 0, max: 120_000 }), {
          minLength: 2,
          maxLength: 20,
        }),
        async (deltasMs) => {
          const redis = new FakeTimedRedis();
          const key = communityDishesCacheKey('all', 25);
          const loadTimestamps: number[] = [];

          const load = async (): Promise<CommunityDishesResponseDTO> => {
            loadTimestamps.push(redis.nowMs);
            return SAMPLE_PAYLOAD;
          };

          for (const delta of deltasMs) {
            redis.nowMs += delta;
            const res = await getCachedOrLoad({
              redis,
              key,
              validate: validateCommunityDishesPayload,
              load,
            });
            expect(res).toEqual(SAMPLE_PAYLOAD);
          }

          // Every consecutive DB refresh must be separated by at least TTL_MS
          for (let i = 1; i < loadTimestamps.length; i += 1) {
            expect(loadTimestamps[i]! - loadTimestamps[i - 1]!).toBeGreaterThanOrEqual(
              TTL_MS,
            );
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('Property 7: reloads on malformed or schema-invalid cache, survives redis.set failure, and propagates redis.get failure', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(
          '{broken json',
          JSON.stringify({ wrong: true }),
          JSON.stringify({ scope: 'all', entries: [{ bad: 1 }] }),
        ),
        async (corruptValue) => {
          const redis = new FakeTimedRedis();
          const key = communityDishesCacheKey('EPCOT', 10);
          const expected: CommunityDishesResponseDTO = {
            ...SAMPLE_PAYLOAD,
            scope: 'EPCOT',
          };
          let loads = 0;
          const logged: unknown[] = [];

          redis.corruptRaw(key, corruptValue);

          const healed = await getCachedOrLoad({
            redis,
            key,
            validate: validateCommunityDishesPayload,
            load: async () => {
              loads += 1;
              return expected;
            },
          });
          expect(healed).toEqual(expected);
          expect(loads).toBe(1);

          // Overwritten valid cache serves next read without calling load()
          const cached = await getCachedOrLoad({
            redis,
            key,
            validate: validateCommunityDishesPayload,
            load: async () => {
              loads += 1;
              return expected;
            },
          });
          expect(cached).toEqual(expected);
          expect(loads).toBe(1);

          // redis.set failure logs and still returns fresh data
          redis.nowMs += TTL_MS + 1;
          redis.failNextSet = true;
          const resOnSetFail = await getCachedOrLoad({
            redis,
            key,
            validate: validateCommunityDishesPayload,
            load: async () => {
              loads += 1;
              return expected;
            },
            logger: (e) => logged.push(e),
          });
          expect(resOnSetFail).toEqual(expected);
          expect(loads).toBe(2);
          expect(logged).toHaveLength(1);

          // redis.get failure propagates
          redis.failNextGet = true;
          await expect(
            getCachedOrLoad({
              redis,
              key,
              validate: validateCommunityDishesPayload,
              load: async () => expected,
            }),
          ).rejects.toThrow('redis_get_down');
        },
      ),
      { numRuns: 100 },
    );
  });
});
