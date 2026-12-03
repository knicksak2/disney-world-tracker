/**
 * Redis cache helper for Community Experiences and Community Dishes leaderboards.
 *
 * Mirrors the 5-minute TTL and failure semantics of
 * `services/aggregate/leaderboard.ts`:
 *   - `redis.get` errors propagate (surfaces degraded Redis as 500 `internal_error`).
 *   - Malformed JSON or schema-invalid cached payloads fall through to DB and
 *     overwrite the cache.
 *   - `redis.set` failures are logged and never discard fresh DB results.
 *
 * Validates: Requirements 5.4, 6.5.
 */

import type {
  CommunityExperienceCategoryFilter,
  LeaderboardScope,
} from '@dwt/shared';

export const COMMUNITY_LEADERBOARD_TTL_SECONDS = 5 * 60;
export const COMMUNITY_EXPERIENCES_KEY_PREFIX = 'community-experiences:v1';
export const COMMUNITY_DISHES_KEY_PREFIX = 'community-dishes:v1';

export function communityExperiencesCacheKey(
  scope: LeaderboardScope,
  category: CommunityExperienceCategoryFilter,
  limit: number,
): string {
  return `${COMMUNITY_EXPERIENCES_KEY_PREFIX}:${scope}:${category}:${limit}`;
}

export function communityDishesCacheKey(
  scope: LeaderboardScope,
  limit: number,
): string {
  return `${COMMUNITY_DISHES_KEY_PREFIX}:${scope}:${limit}`;
}

export interface LeaderboardsRedis {
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    ...args: Array<string | number>
  ): Promise<unknown>;
}

export interface CacheWriteFailureEvent {
  readonly kind: 'leaderboards_cache_write_failure';
  readonly key: string;
  readonly error: unknown;
}

export type CacheWriteLogger = (event: CacheWriteFailureEvent) => void;

const noopLogger: CacheWriteLogger = () => {};

export interface GetCachedOrLoadOptions<T> {
  readonly redis: LeaderboardsRedis;
  readonly key: string;
  readonly ttlSeconds?: number;
  readonly validate: (candidate: unknown) => T | null;
  readonly load: () => Promise<T>;
  readonly logger?: CacheWriteLogger;
}

export async function getCachedOrLoad<T>(
  options: GetCachedOrLoadOptions<T>,
): Promise<T> {
  const {
    redis,
    key,
    ttlSeconds = COMMUNITY_LEADERBOARD_TTL_SECONDS,
    validate,
    load,
    logger = noopLogger,
  } = options;

  const raw = await redis.get(key);
  if (raw !== null) {
    try {
      const parsed: unknown = JSON.parse(raw);
      const valid = validate(parsed);
      if (valid !== null) {
        return valid;
      }
    } catch {
      // Malformed JSON is treated as a cache miss so DB refreshes and overwrites it.
    }
  }

  const fresh = await load();

  try {
    await redis.set(key, JSON.stringify(fresh), 'EX', ttlSeconds);
  } catch (error) {
    logger({
      kind: 'leaderboards_cache_write_failure',
      key,
      error,
    });
  }

  return fresh;
}
