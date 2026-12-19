/**
 * Tests for Admin Panel User Directory & Enriched User Detail (Requirement 22, Property 13).
 * Exercises pure helpers (fast-check), real SQL against pg-mem + ioredis-mock, and server.inject routes.
 */
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import fc from 'fast-check';
import RedisMock from 'ioredis-mock';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  BOB,
  CAROL,
  DAVE,
  SUBJECT,
  claimSubject,
  createWorld,
  makePending,
  type World,
} from '../../accountDeletion/__tests__/visibility.harness.js';
import { createBasicAuthHook } from '../basicAuth.js';
import { createAdminRepo, type AdminRepo } from '../repo.js';
import { adminRoutes } from '../routes.js';
import {
  USER_DIRECTORY_FILTERS,
  USER_DIRECTORY_MAX_PAGE,
  USER_DIRECTORY_MAX_PAGE_SIZE,
  USER_DIRECTORY_MAX_SEARCH_LENGTH,
  USER_DIRECTORY_SORTS,
  buildDirectoryHref,
  computePagination,
  deriveOnboardingStatus,
  escapeLikePattern,
  parseUserDirectoryQuery,
} from '../userDirectory.js';
import { adminPoolShim, registerToChar } from './pgMemAdmin.js';

const AUTH_HEADER = `Basic ${Buffer.from('admin:supersecretpassword').toString('base64')}`;

describe('userDirectory pure helpers (Property 13)', () => {
  // Feature: admin-panel, Property 13: User directory query normalization, onboarding classification, pagination bounds, and tombstone exclusion
  it('Property 13: normalizes arbitrary queries, classifies onboarding deterministically, and preserves pagination/href invariants', () => {
    const anyValArb = fc.oneof(
      fc.string({ maxLength: 300 }),
      fc.integer(),
      fc.constant(undefined),
      fc.constant(null),
      fc.boolean(),
    );

    fc.assert(
      fc.property(
        anyValArb,
        anyValArb,
        anyValArb,
        anyValArb,
        anyValArb,
        (q, status, sort, page, pageSize) => {
          const parsed = parseUserDirectoryQuery({ q, status, sort, page, pageSize });
          expect(USER_DIRECTORY_FILTERS).toContain(parsed.filter);
          expect(USER_DIRECTORY_SORTS).toContain(parsed.sort);
          expect(parsed.search.length).toBeLessThanOrEqual(USER_DIRECTORY_MAX_SEARCH_LENGTH);
          expect(parsed.search).toBe(parsed.search.trim());
          expect(parsed.page).toBeGreaterThanOrEqual(1);
          expect(parsed.page).toBeLessThanOrEqual(USER_DIRECTORY_MAX_PAGE);
          expect(parsed.pageSize).toBeGreaterThanOrEqual(1);
          expect(parsed.pageSize).toBeLessThanOrEqual(USER_DIRECTORY_MAX_PAGE_SIZE);

          const href = buildDirectoryHref(parsed, parsed.page);
          expect(href.startsWith('/admin/users')).toBe(true);
          expect(href).not.toMatch(/purge/i);

          // Round-trip URL query params through parseUserDirectoryQuery
          const url = new URL(`http://localhost${href}`);
          const reparsed = parseUserDirectoryQuery({
            q: url.searchParams.get('q') ?? undefined,
            status: url.searchParams.get('status') ?? undefined,
            sort: url.searchParams.get('sort') ?? undefined,
            page: url.searchParams.get('page') ?? undefined,
          });
          expect(reparsed.search).toBe(parsed.search);
          expect(reparsed.filter).toBe(parsed.filter);
          expect(reparsed.sort).toBe(parsed.sort);
          expect(reparsed.page).toBe(parsed.page);
        },
      ),
      { numRuns: 100 },
    );

    const tsArb = fc.option(fc.constant('2026-06-01T12:00:00.000Z'), { nil: null });
    fc.assert(
      fc.property(tsArb, tsArb, tsArb, (completedAt, skippedAt, grandfatheredAt) => {
        const status = deriveOnboardingStatus({ completedAt, skippedAt, grandfatheredAt });
        if (completedAt !== null) expect(status).toBe('completed');
        else if (skippedAt !== null) expect(status).toBe('skipped');
        else if (grandfatheredAt !== null) expect(status).toBe('grandfathered');
        else expect(status).toBe('incomplete');
      }),
      { numRuns: 100 },
    );

    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: 1, max: 500 }),
        fc.integer({ min: 1, max: USER_DIRECTORY_MAX_PAGE_SIZE }),
        (total, page, pageSize) => {
          const p = computePagination(total, page, pageSize);
          expect(p.totalPages).toBeGreaterThanOrEqual(1);
          expect(p.offset).toBe((p.page - 1) * p.pageSize);
          expect(p.hasPrev).toBe(p.page > 1);
          expect(p.hasNext).toBe(p.page < p.totalPages);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('escapeLikePattern escapes SQL wildcards and backslashes literally', () => {
    expect(escapeLikePattern('100%_test\\name')).toBe('100\\%\\_test\\\\name');
  });
});

describe('AdminRepo user directory & enriched detail (pg-mem + ioredis-mock)', () => {
  let w: World;
  let redis: InstanceType<typeof RedisMock>;
  let repo: AdminRepo;

  beforeEach(async () => {
    w = await createWorld();
    registerToChar(w.db);
    redis = new RedisMock();
    await redis.flushall();
    repo = createAdminRepo(adminPoolShim(w.pool), redis as never);
  });

  it('listUsers excludes tombstones, aggregates activity/onboarding/moderation, deduplicates trips, and supports search/filter/sort/pagination', async () => {
    // Distinct created_at timestamps for deterministic "newest" sorting
    await w.pool.query(`UPDATE users SET created_at = '2026-01-01T00:00:00Z' WHERE id = $1`, [BOB.id]);
    await w.pool.query(`UPDATE users SET created_at = '2026-01-02T00:00:00Z' WHERE id = $1`, [CAROL.id]);
    await w.pool.query(`UPDATE users SET created_at = '2026-01-03T00:00:00Z' WHERE id = $1`, [DAVE.id]);
    await w.pool.query(`UPDATE users SET created_at = '2026-01-04T00:00:00Z' WHERE id = $1`, [SUBJECT.id]);

    // Turn SUBJECT into a tombstone (creates tombstone row + puts SUBJECT in purging; tombstone must NEVER appear)
    const claimed = await claimSubject(w);
    const tombstoneId = await w.repo.ensureTombstone(claimed);
    const tombstoneRow = await w.pool.query<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [tombstoneId]);
    const tombstoneEmail = String(tombstoneRow.rows[0]!.email);

    // Put CAROL in pending_deletion with a failing purge attempt
    await makePending(w, CAROL.id);
    await w.pool.query(`UPDATE users SET purge_attempts = 2 WHERE id = $1`, [CAROL.id]);

    // Seed onboarding for BOB (completed) and DAVE (skipped)
    await w.pool.query(
      `INSERT INTO user_onboarding (user_id, completed_at, initial_intent, selected_park) VALUES ($1, $2, 'plan', 'Magic Kingdom')`,
      [BOB.id, '2026-02-01T10:00:00Z'],
    );
    await w.pool.query(
      `INSERT INTO user_onboarding (user_id, skipped_at) VALUES ($1, $2)`,
      [DAVE.id, '2026-02-02T10:00:00Z'],
    );

    // Seed sessions: BOB active more recently than DAVE; CAROL has none
    await w.seeder.insertRow('sessions', {
      user_id: BOB.id,
      token_hash: 'tok-bob-1',
      last_seen_at: new Date('2026-06-10T15:00:00Z'),
      absolute_expires_at: new Date('2027-01-01T00:00:00Z'),
    });
    await w.seeder.insertRow('sessions', {
      user_id: DAVE.id,
      token_hash: 'tok-dave-1',
      last_seen_at: new Date('2026-06-05T15:00:00Z'),
      absolute_expires_at: new Date('2027-01-01T00:00:00Z'),
    });

    // Seed completions, food logs, and a shared trip where BOB is BOTH creator AND member (deduped to 1)
    const exp = await w.seeder.insertRow('experiences');
    await w.seeder.insertRow('completions', { user_id: BOB.id, experience_id: exp.id });
    const exp2 = await w.seeder.insertRow('experiences');
    await w.seeder.insertRow('completions', { user_id: BOB.id, experience_id: exp2.id });

    const foodItem = await w.seeder.insertRow('food_items', { experience_id: exp.id });
    await w.seeder.insertRow('food_item_logs', { user_id: BOB.id, food_item_id: foodItem.id });

    const trip = await w.seeder.insertRow('trips', { creator_id: BOB.id });
    await w.seeder.insertRow('trip_memberships', { trip_id: trip.id, user_id: BOB.id, role: 'organizer' });

    // Seed moderation flags on DAVE (strikes + photo ban)
    await w.pool.query(
      `INSERT INTO photo_upload_strikes (user_id, upheld_count, last_upheld_at) VALUES ($1, 2, '2026-06-01T00:00:00Z')`,
      [DAVE.id],
    );
    await w.pool.query(
      `INSERT INTO photo_upload_bans (user_id, reason) VALUES ($1, 'Repeated off-topic uploads')`,
      [DAVE.id],
    );

    // 1. Default browse: 4 non-tombstone users (SUBJECT is purging, tombstone row is excluded), newest first
    const all = await repo.listUsers();
    expect(all.total).toBe(4);
    expect(all.rows.map((r) => r.id)).toEqual([SUBJECT.id, DAVE.id, CAROL.id, BOB.id]);
    expect(all.rows.some((r) => r.id === tombstoneId)).toBe(false);
    const bobRow = all.rows.find((r) => r.id === BOB.id)!;
    expect(bobRow.tripCount).toBe(1); // creator + member of same trip deduplicated to 1
    expect(bobRow.completionCount).toBe(2);
    expect(bobRow.foodLogCount).toBe(1);
    expect(bobRow.onboardingStatus).toBe('completed');
    expect(bobRow.onboardingIntent).toBe('plan');
    expect(bobRow.lastActiveAt).toBe('2026-06-10T15:00:00.000Z');

    const daveRow = all.rows.find((r) => r.id === DAVE.id)!;
    expect(daveRow.onboardingStatus).toBe('skipped');
    expect(daveRow.photoUploadStrikes).toBe(2);
    expect(daveRow.isPhotoBanned).toBe(true);

    // 2. Partial search matches display name & email, excludes tombstones, escapes %
    const byName = await repo.listUsers({ search: 'carol' });
    expect(byName.rows.map((r) => r.id)).toEqual([CAROL.id]);
    const tombstoneSearch = await repo.listUsers({ search: tombstoneEmail });
    expect(tombstoneSearch.total).toBe(0);
    const wildcardSearch = await repo.listUsers({ search: '%' });
    expect(wildcardSearch.total).toBe(0);

    // 3. Filters
    expect((await repo.listUsers({ filter: 'active' })).rows.map((r) => r.id)).toEqual([DAVE.id, BOB.id]);
    expect((await repo.listUsers({ filter: 'deleting' })).rows.map((r) => r.id)).toEqual([SUBJECT.id, CAROL.id]);
    expect((await repo.listUsers({ filter: 'flagged' })).rows.map((r) => r.id)).toEqual([DAVE.id, CAROL.id]);
    expect((await repo.listUsers({ filter: 'dormant' })).rows.map((r) => r.id)).toEqual([SUBJECT.id, DAVE.id, CAROL.id]);

    // 4. Sorts
    expect((await repo.listUsers({ sort: 'last_active' })).rows.map((r) => r.id)).toEqual([BOB.id, DAVE.id, SUBJECT.id, CAROL.id]);
    expect((await repo.listUsers({ sort: 'completions' })).rows.map((r) => r.id)).toEqual([BOB.id, SUBJECT.id, DAVE.id, CAROL.id]);

    // 5. Pagination
    const page1 = await repo.listUsers({ page: 1, pageSize: 2 });
    const page2 = await repo.listUsers({ page: 2, pageSize: 2 });
    expect(page1.total).toBe(4);
    expect(page1.totalPages).toBe(2);
    expect(page1.rows.map((r) => r.id)).toEqual([SUBJECT.id, DAVE.id]);
    expect(page2.rows.map((r) => r.id)).toEqual([CAROL.id, BOB.id]);
  });

  it('findUserById and getUserLockout return enriched user details, exclude tombstones/invalid UUIDs, and read Redis lockouts', async () => {
    const exp = await w.seeder.insertRow('experiences');
    await w.seeder.insertRow('completions', { user_id: BOB.id, experience_id: exp.id });
    await w.seeder.insertRow('ratings', { user_id: BOB.id, experience_id: exp.id, value: 9 });
    await w.seeder.insertRow('notes', { user_id: BOB.id, experience_id: exp.id, body: 'Great ride' });
    const foodItem = await w.seeder.insertRow('food_items', { experience_id: exp.id });
    await w.seeder.insertRow('food_item_logs', { user_id: BOB.id, food_item_id: foodItem.id });
    await w.pool.query(
      `INSERT INTO user_pins (user_id, pin_id, awarded_at, claimed_at) VALUES ($1, 'pin_1', now(), now()), ($1, 'pin_2', now(), NULL)`,
      [BOB.id],
    );
    await w.pool.query(
      `INSERT INTO photos (owner_id, target_kind, target_id, scope_id, status, object_key, thumb_key, byte_size, thumb_byte_size, width, height)
       VALUES ($1, 'food_log', $2, $2, 'pending', 'u/1/full.jpg', 'u/1/thumb.jpg', 100, 50, 100, 100),
              ($1, 'food_log', $2, $2, 'deleted', 'u/2/full.jpg', 'u/2/thumb.jpg', 100, 50, 100, 100)`,
      [BOB.id, foodItem.id],
    );
    const hm = await w.seeder.insertRow('hidden_mickeys', { experience_id: exp.id, submitter_id: BOB.id, source: 'user', official: false });
    await w.pool.query(
      `INSERT INTO mickey_progress (user_id, mickey_id, found_at, found_on) VALUES ($1, $2, now(), '2026-06-01')`,
      [BOB.id, hm.id],
    );
    await w.seeder.insertRow('food_lists', { owner_id: BOB.id });
    await w.seeder.insertRow('experience_lists', { owner_id: BOB.id });
    await w.pool.query(`INSERT INTO experience_favorites (user_id, experience_id) VALUES ($1, $2)`, [BOB.id, exp.id]);
    await w.pool.query(`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)`, [BOB.id, CAROL.id]);
    await w.pool.query(`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)`, [DAVE.id, BOB.id]);
    await w.pool.query(
      `INSERT INTO mickey_submission_bans (user_id, reason) VALUES ($1, 'Spam clues')`,
      [BOB.id],
    );
    await w.pool.query(
      `INSERT INTO user_onboarding (user_id, grandfathered_at, initial_intent, selected_park) VALUES ($1, '2026-03-01T00:00:00Z', 'in_park', 'EPCOT')`,
      [BOB.id],
    );

    const detail = await repo.findUserById(BOB.id);
    expect(detail).not.toBeNull();
    expect(detail).toMatchObject({
      id: BOB.id,
      email: BOB.email,
      displayName: BOB.displayName,
      completionCount: 1,
      ratingCount: 1,
      noteCount: 1,
      foodLogCount: 1,
      pinsUnlockedCount: 2,
      pinsClaimedCount: 1,
      photoCount: 1, // deleted photo excluded
      mickeysFoundCount: 1,
      mickeysSubmittedCount: 1,
      customListCount: 2, // 1 food_list + 1 experience_list
      favoriteCount: 1,
      onboarding: {
        status: 'grandfathered',
        initialIntent: 'in_park',
        selectedPark: 'EPCOT',
      },
      moderation: {
        isMickeyBanned: true,
        mickeyBanReason: 'Spam clues',
        blockingCount: 1,
        blockedByCount: 1,
      },
    });

    // Invalid / unknown / tombstone ids return null safely
    expect(await repo.findUserById('not-a-uuid')).toBeNull();
    expect(await repo.findUserById(randomUUID())).toBeNull();
    const claimed = await claimSubject(w);
    const tombstoneId = await w.repo.ensureTombstone(claimed);
    expect(await repo.findUserById(tombstoneId)).toBeNull();

    // Redis lockout check
    expect(await repo.getUserLockout(BOB.id)).toBeNull();
    await redis.set(`locked:${BOB.id}`, '1', 'EX', 300);
    await redis.zadd(`lockout:${BOB.id}`, 1, 'attempt-1', 2, 'attempt-2');
    const lockout = await repo.getUserLockout(BOB.id);
    expect(lockout).not.toBeNull();
    expect(lockout?.failedAttempts).toBe(2);
    expect(lockout?.lockedUntilMs).toBeGreaterThan(Date.now());
  });
});

describe('Admin user directory & detail routes (server.inject)', () => {
  let w: World;
  let redis: InstanceType<typeof RedisMock>;
  let revokeCalls: number;

  beforeEach(async () => {
    w = await createWorld();
    registerToChar(w.db);
    redis = new RedisMock();
    await redis.flushall();
    revokeCalls = 0;
  });

  function buildApp() {
    const server = Fastify();
    const realRepo = createAdminRepo(adminPoolShim(w.pool), redis as never);
    const repo: AdminRepo = {
      ...realRepo,
      revokeAllSessions: async (userId) => {
        revokeCalls += 1;
        return realRepo.revokeAllSessions(userId);
      },
    };
    void server.register(
      adminRoutes({
        repo,
        basicAuth: createBasicAuthHook({ username: 'admin', password: 'supersecretpassword' }),
      }),
    );
    return server;
  }

  it('requires Basic Auth and sets Cache-Control: private, no-store and X-Robots-Tag on /admin/users*', async () => {
    const app = buildApp();
    expect((await app.inject({ method: 'GET', url: '/admin/users' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: `/admin/users/${BOB.id}` })).statusCode).toBe(401);

    const listRes = await app.inject({ method: 'GET', url: '/admin/users', headers: { authorization: AUTH_HEADER } });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.headers['cache-control']).toBe('private, no-store');
    expect(listRes.headers['x-robots-tag']).toBe('noindex, nofollow');

    const detailRes = await app.inject({ method: 'GET', url: `/admin/users/${BOB.id}`, headers: { authorization: AUTH_HEADER } });
    expect(detailRes.statusCode).toBe(200);
    expect(detailRes.headers['cache-control']).toBe('private, no-store');
    expect(detailRes.headers['x-robots-tag']).toBe('noindex, nofollow');
  });

  it('renders directory badges, XSS-safe display names, localTime instants, and omits CSV/deletion controls', async () => {
    await w.pool.query(`UPDATE profiles SET display_name = '<script>alert(1)</script>' WHERE user_id = $1`, [BOB.id]);
    await w.pool.query(`INSERT INTO photo_upload_bans (user_id, reason) VALUES ($1, 'bad')`, [BOB.id]);
    await redis.set(`locked:${BOB.id}`, '1', 'EX', 600);
    await redis.zadd(`lockout:${BOB.id}`, 1, 'a1');

    const app = buildApp();
    const res = await app.inject({
      method: 'GET',
      url: '/admin/users?q=%3Cscript%3E',
      headers: { authorization: AUTH_HEADER },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain('<script>alert(1)</script>');
    expect(res.body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(res.body).toContain('Photo Banned');
    expect(res.body).toContain('Locked');
    expect(res.body).toContain('data-local-time');
    expect(res.body).not.toMatch(/Export CSV|Download CSV/i);
    expect(res.body).not.toMatch(/Delete account|Cancel deletion|Purge now/i);
    expect(res.body).toContain('Needs attention');
    expect(res.body).toContain('No activity');
    expect(res.body).not.toContain('Moderation Flags');
    expect(res.body).not.toContain('Never Logged');
    expect(res.body).not.toContain('Grandfathered');
    expect(res.body).not.toContain('Newer / Prev');
    expect(res.body).not.toContain('Older / Next');
  });

  it('renders plain-words Existing account badge and Previous/Next pagination labels on multi-page directory', async () => {
    await w.pool.query(
      `INSERT INTO user_onboarding (user_id, grandfathered_at) VALUES ($1, '2026-03-01T00:00:00Z')`,
      [BOB.id],
    );

    const server = Fastify();
    const realRepo = createAdminRepo(adminPoolShim(w.pool), redis as never);
    const repo: AdminRepo = {
      ...realRepo,
      listUsers: (q) => realRepo.listUsers({ ...q, pageSize: 2 }),
    };
    void server.register(
      adminRoutes({
        repo,
        basicAuth: createBasicAuthHook({ username: 'admin', password: 'supersecretpassword' }),
      }),
    );

    const page1 = await server.inject({ method: 'GET', url: '/admin/users?page=1', headers: { authorization: AUTH_HEADER } });
    expect(page1.statusCode).toBe(200);
    expect(page1.body).toContain('Next &rarr;');
    expect(page1.body).not.toContain('Older / Next');

    const page2 = await server.inject({ method: 'GET', url: '/admin/users?page=2', headers: { authorization: AUTH_HEADER } });
    expect(page2.statusCode).toBe(200);
    expect(page2.body).toContain('&larr; Previous');
    expect(page2.body).not.toContain('Newer / Prev');

    const detail = await server.inject({ method: 'GET', url: `/admin/users/${BOB.id}`, headers: { authorization: AUTH_HEADER } });
    expect(detail.statusCode).toBe(200);
    expect(detail.body).toContain('Existing account');
    expect(detail.body).not.toContain('Grandfathered');
  });

  it('GET /admin/users/:userId renders enriched sections and 404s with admin_user_not_found on miss/tombstone', async () => {
    await redis.set(`locked:${BOB.id}`, '1', 'EX', 600);
    await redis.zadd(`lockout:${BOB.id}`, 1, 'a1', 2, 'a2');

    const app = buildApp();
    const hit = await app.inject({
      method: 'GET',
      url: `/admin/users/${BOB.id}`,
      headers: { authorization: AUTH_HEADER },
    });
    expect(hit.statusCode).toBe(200);
    expect(hit.body).toContain(BOB.email);
    expect(hit.body).toContain('Onboarding');
    expect(hit.body).toContain('Moderation & Safety');
    expect(hit.body).toContain('Food Logs');
    expect(hit.body).toContain('Hidden Mickeys');
    expect(hit.body).toContain('2 failed attempt(s)');

    const miss = await app.inject({
      method: 'GET',
      url: `/admin/users/${randomUUID()}`,
      headers: { authorization: AUTH_HEADER },
    });
    expect(miss.statusCode).toBe(404);
    expect(miss.body).toContain('admin_user_not_found');

    const claimed = await claimSubject(w);
    const tombstoneId = await w.repo.ensureTombstone(claimed);
    const tombRes = await app.inject({
      method: 'GET',
      url: `/admin/users/${tombstoneId}`,
      headers: { authorization: AUTH_HEADER },
    });
    expect(tombRes.statusCode).toBe(404);
    expect(tombRes.body).toContain('admin_user_not_found');
  });

  it('POST /admin/users/:userId/revoke-sessions enforces same-origin (403 on cross-origin without mutating)', async () => {
    const app = buildApp();
    const cross = await app.inject({
      method: 'POST',
      url: `/admin/users/${BOB.id}/revoke-sessions`,
      headers: {
        authorization: AUTH_HEADER,
        'sec-fetch-site': 'cross-site',
      },
    });
    expect(cross.statusCode).toBe(403);
    expect(cross.headers['cache-control']).toBe('private, no-store');
    expect(revokeCalls).toBe(0);

    const same = await app.inject({
      method: 'POST',
      url: `/admin/users/${BOB.id}/revoke-sessions`,
      headers: {
        authorization: AUTH_HEADER,
        'sec-fetch-site': 'same-origin',
      },
    });
    expect(same.statusCode).toBe(200);
    expect(revokeCalls).toBe(1);
  });
});
