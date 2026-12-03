# Design Document

## Overview

The **Leaderboards** feature builds a unified `LeaderboardsScreen` hub (`Option 1`) backed by a dedicated `apps/api/src/services/leaderboards/` service and shared contracts in `@dwt/shared`.

The design preserves five core invariants of ParkHQ:

1. **Zero new database migrations.** Every Friends metric and Community board is derived directly from existing tables (`completions`, `experiences`, `user_pins`, `experience_logs`, `food_item_logs`, `food_items`, `mickey_progress`, `hidden_mickeys`, `aggregate_ratings`) and existing visibility primitives (`active_friendships`, `profile_identity`, `user_blocks`, `ACTIVE_USER_SQL`).
2. **Strict live-vs-cached boundary.**
   - **Friends** (`GET /leaderboards/friends`) is always computed live inside a single `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY` snapshot transaction with a transaction-local `statement_timeout` (mirroring `apps/api/src/services/stats/repo.ts`), and is **never** cached in Redis. This guarantees instant consistency after logging a ride, claiming a pin, or unfriending/blocking someone.
   - **Community** (`GET /leaderboards/community/experiences` and `GET /leaderboards/community/dishes`) is anonymous aggregate data cached in Redis for **300 seconds (5 minutes)** per filter tuple, mirroring `apps/api/src/services/aggregate/leaderboard.ts`. `GET /home/highest-rated` (`highest-rated:v1`) remains untouched.
3. **Privacy and deletion hygiene via existing choke points.** Cohort queries join `active_friendships` and `profile_identity` (`is_visible = TRUE`), exclude bidirectional `user_blocks` rows, and apply `ACTIVE_USER_SQL` on global percentile and dish-rater scans.
4. **Pure domain modules for every non-trivial calculation.** Competition ranking, tiebreaking, coverage percentage calculation (`computePercent`), pin tier rarity histograms, and per-user dish mean validation live in pure functions covered by `fast-check` property tests (`>= 100` runs).
5. **Reuses existing navigation destinations.** Tapping a friend opens `YouAndCrew › FriendProfile` on its Compare view (`initialSection: 'comparison'`); tapping "Find Friends" opens `YouAndCrew › FriendsSearch`; tapping a Community Experience opens `ExperienceDetail`; tapping a Community Dish opens `Menu` focused on `focusFoodItemId`.

## Architecture

### Backend (`apps/api/src/services/leaderboards/`)

```
GET /leaderboards/friends?metric=...&scope=...   (requireSession -> 401 if unauth)
  └─► Zod friendsLeaderboardQuerySchema (.strict())
  └─► LeaderboardsRepo.getFriendsSnapshot(viewerId, metric, scope, timeoutMs)
        (single REPEATABLE READ READ ONLY tx + local statement_timeout)
        ├─► Cohort: {viewer} ∪ active_friendships ∩ profile_identity(is_visible) \ user_blocks
        ├─► Metric rows (one branch per metric: coverage | pins | visits | food | mickeys)
        └─► Live global percentile material (ACTIVE_USER_SQL, >= 1 active completion)
  └─► domain/friendsRanking.ts::rankFriendsEntries()
  └─► stats/percentile.ts::computePercentileRank()
  └─► FriendsLeaderboardResponseDTO

GET /leaderboards/community/experiences?scope=...&category=...&limit=...
  └─► Zod communityExperiencesQuerySchema (.strict())
  └─► cache.ts::getCachedOrLoad("community-experiences:v1:<scope>:<category>:<limit>", 300s)
        └─► on miss/invalid payload: LeaderboardsRepo.getCommunityExperiences(scope, category, limit)
              (aggregate_ratings JOIN experiences WHERE active = TRUE AND count_ratings >= 3)
  └─► domain/communityRanking.ts::rankCommunityExperiences()
  └─► CommunityExperiencesResponseDTO

GET /leaderboards/community/dishes?scope=...&limit=...
  └─► Zod communityDishesQuerySchema (.strict())
  └─► cache.ts::getCachedOrLoad("community-dishes:v1:<scope>:<limit>", 300s)
        └─► on miss/invalid payload: LeaderboardsRepo.getCommunityDishes(scope, limit)
              (food_items [source='menu_sync'] JOIN experiences [active=TRUE]
               JOIN per-(food_item_id, user_id) mean of rated food_item_logs [ACTIVE_USER_SQL]
               kept only when >= 3 distinct raters, filtered in an outer WHERE)
  └─► domain/communityRanking.ts::rankCommunityDishes()
  └─► CommunityDishesResponseDTO
```

### Mobile Navigation & Entry Points (`apps/mobile`)

```
RootStackParamList
 ├── MainTabs
 │    ├── HomeScreen
 │    │    ├── HomeSearchBar ("Leaderboards" tool shortcut -> Leaderboards { initialTab: 'friends' })
 │    │    └── "Highest-Rated Experiences" -> "See All" -> Leaderboards { initialTab: 'community', initialCommunityKind: 'experiences' }
 │    └── ...
 ├── YouAndCrew -> YouAndCrewContent
 │    └── Crew Leaderboards Card -> Leaderboards { initialTab: 'friends' }
 └── Leaderboards (LeaderboardsScreen)
      ├── Segment: Friends (FriendsLeaderboardTab)
      │    ├── GlobalPercentilePill
      │    ├── Metric chips: Coverage | Pins | Visits | Food | Mickeys
      │    ├── Scope strip (when metric === 'coverage')
      │    ├── LeaderboardPodium (top 3 when >= 3 entries) + Ranked Rows
      │    │    └── Tap friend -> YouAndCrew › FriendProfile { initialSection: 'comparison' }
      │    └── 0-friends CTA ("Find Friends") -> YouAndCrew › FriendsSearch
      └── Segment: Community (CommunityLeaderboardTab)
           ├── Sub-toggle: Experiences | Dishes
           ├── Scope strip + (for Experiences) Category strip
           └── Ranked Rows (Top 25)
                ├── Tap Experience -> ExperienceDetail
                └── Tap Dish -> Menu { experienceId, focusFoodItemId }
```

## Components and Interfaces

### 1. Shared Contracts (`packages/shared`)

- **`packages/shared/src/constants/leaderboards.ts`**:
  - `FRIENDS_LEADERBOARD_METRICS = ['coverage', 'pins', 'visits', 'food', 'mickeys'] as const`
  - `LEADERBOARD_SCOPES = ['all', ...PARKS, 'Resorts'] as const`
  - `COMMUNITY_LEADERBOARD_KINDS = ['experiences', 'dishes'] as const`
  - `COMMUNITY_LEADERBOARD_DEFAULT_LIMIT = 25`
  - `COMMUNITY_LEADERBOARD_MAX_LIMIT = 50`
  - `COMMUNITY_LEADERBOARD_MIN_RATINGS = 3`
  - `COMMUNITY_DISH_MIN_RATERS = 3`
- **`packages/shared/src/dto/Leaderboards.ts`**:
  ```ts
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
  ```
- **`packages/shared/src/schemas/Leaderboards.ts`**:
  - `friendsLeaderboardMetricSchema`, `leaderboardScopeSchema`, `communityLeaderboardKindSchema`
  - `friendsLeaderboardQuerySchema = z.object({ metric: friendsLeaderboardMetricSchema.default('coverage'), scope: leaderboardScopeSchema.default('all') }).strict()`
  - `communityExperiencesQuerySchema = z.object({ scope: leaderboardScopeSchema.default('all'), category: z.union([z.literal('all'), experienceCategorySchema]).default('all'), limit: z.coerce.number().int().min(1).max(COMMUNITY_LEADERBOARD_MAX_LIMIT).default(COMMUNITY_LEADERBOARD_DEFAULT_LIMIT) }).strict()`
  - `communityDishesQuerySchema = z.object({ scope: leaderboardScopeSchema.default('all'), limit: z.coerce.number().int().min(1).max(COMMUNITY_LEADERBOARD_MAX_LIMIT).default(COMMUNITY_LEADERBOARD_DEFAULT_LIMIT) }).strict()`
  - Response/entry Zod schemas for runtime cache/test validation (`communityExperiencesResponseSchema`, `communityDishesResponseSchema`, etc.).
- **`packages/shared/src/errors.ts`**:
  - Add `'leaderboards_unavailable'` and `'leaderboards_timeout'` to `ERROR_CODES` and map both to `503` in `errorCodeToHttpStatus`.

### 2. Backend Service (`apps/api/src/services/leaderboards/`)

```
apps/api/src/services/leaderboards/
  domain/
    friendsRanking.ts       // pure: rankFriendsEntries, buildPinTierCounts, comparePinRarities
    communityRanking.ts     // pure: rankCommunityExperiences, rankCommunityDishes, validateCachedPayload
  cache.ts                  // Redis get/set wrapper (300s TTL, key builders, read failure propagation)
  repo.ts                   // LeaderboardsRepo: snapshot tx for friends + percentile, community queries
  service.ts                // LeaderboardsService composing repo + cache + domain + computePercentileRank
  routes.ts                 // Fastify plugin: GET /leaderboards/friends, /community/experiences, /community/dishes
```

- **Wiring**: Constructed in `apps/api/src/composeServices.ts` using `(pool, redis, logger, statementTimeoutMs)` and registered in `apps/api/src/server.ts`.
- **Pin tier lookup**: `buildPinTierCounts(pinIds)` maps awarded `pin_id` strings to tiers through a `Map<string, PinTier>` built once from `PIN_CATALOG` (`packages/shared/src/pins/catalog.ts`). Pin ids not in `PIN_CATALOG` (unknown or retired) are dropped. Only catalog pins count toward `primaryValue` and `tierCounts`, so `primaryValue === sum(tierCounts)` always holds (Requirement 3.2). `claimed_at` is not read.
- **pg-mem-safe SQL**: every repo query must run correctly on pg-mem as well as Postgres, because the repo tests are the only evidence the SQL works. pg-mem (with `noAstCoverageCheck`) silently ignores `HAVING` inside a CTE or subquery and handles correlated subqueries poorly. So: no `HAVING` (compute the count in a derived table and filter it in an outer `WHERE`), no correlated `EXISTS` / `NOT EXISTS` (use `UNION` id sets and a `LEFT JOIN … WHERE x IS NULL` anti-join), no window functions, no `substr`. If pg-mem rejects a construct, split it into separate queries inside the same snapshot transaction and combine the rows in the pure domain layer.
- **Resorts land fallback**: For `land` on Community Experiences and Community Dishes, mirror `mickeys/repo.ts` / `HomeScreen`: `COALESCE(e.land, CASE WHEN r.name <> e.name THEN r.name ELSE NULL END) AS land` via `LEFT JOIN resorts r ON r.id = e.resort_id`.

### 3. Mobile UI (`apps/mobile/src/screens/leaderboards/`)

```
apps/mobile/src/screens/leaderboards/
  leaderboardsApi.ts              // queryKeys + useFriendsLeaderboard, useCommunityExperiences, useCommunityDishes
  LeaderboardsScreen.tsx          // Root screen: twilight gradient header with flush Friends | Experiences | Dishes tabs
  LeaderboardsScreen.palette.ts   // definePalette({ light, dark }) for medals, header tabs, modal backdrop & gold standing pill
  LeaderboardFilterSheet.tsx      // Modal bottom-sheet picker for Park/Resort scope and Experience Type filters
  leaderboardsFormat.ts           // pure: formatGlobalStanding(viewerCompletionCount, viewerPercentile), shouldShowYourRankBar(entries, friendCount)
  FriendsLeaderboardTab.tsx       // 5-icon game switcher, scope sheet trigger + standing pill, podium, deduplicated #4+ list, pinned "Your rank" bar, 0-friends CTA
  CommunityLeaderboardTab.tsx     // Slim scope/category filter bar + sheets, #1 gold Hero Spotlight card, silver/bronze/park-accented Hall-of-Fame cards
  LeaderboardPodium.tsx           // Stepped 3-column podium (#2 | #1 | #3) with medal pills, avatar rings & Compare affordance
```

## Data Models

**No new database migrations are required.** All queries operate on existing schema objects:

1. **Friends Cohort CTE** (inside `REPEATABLE READ READ ONLY`):
   ```sql
   WITH member_ids AS (
     SELECT $1::uuid AS user_id
     UNION
     SELECT af.user_hi_id FROM active_friendships af WHERE af.user_lo_id = $1
     UNION
     SELECT af.user_lo_id FROM active_friendships af WHERE af.user_hi_id = $1
   ),
   blocked_ids AS (
     SELECT ub.blocked_id AS user_id FROM user_blocks ub WHERE ub.blocker_id = $1
     UNION
     SELECT ub.blocker_id AS user_id FROM user_blocks ub WHERE ub.blocked_id = $1
   ),
   cohort AS (
     SELECT pi.user_id, pi.display_name, pi.avatar_preset, (pi.user_id = $1) AS is_viewer
       FROM member_ids m
       JOIN profile_identity pi ON pi.user_id = m.user_id AND pi.is_visible = TRUE
       LEFT JOIN blocked_ids b ON b.user_id = m.user_id
      WHERE b.user_id IS NULL
   )
   ```
   - No correlated subqueries (see "pg-mem-safe SQL"). `profile_identity.is_visible` is `users.deletion_state = 'active'` (migration 0064), so this also drops soft-deleted and pending-deletion friends.
   - `friendCount` is `(cohort rows count) - 1` (minimum 0).
2. **Friends Metric Queries**:
   - `coverage`: joins `cohort` to `completions` and `experiences` filtered by `e.active = TRUE` plus `scope` predicate (`'all'` → none; `Park` → `e.park = $2`; `'Resorts'` → `e.area_type = 'Resort' AND e.represents_resort_id IS NULL`), and computes `scopeTotal` in the same snapshot tx from `experiences` with the identical predicate.
   - `pins`: reads `(up.user_id, up.pin_id)` from `user_pins up JOIN cohort c ON c.user_id = up.user_id` with no `claimed_at` filter (awarded pins count whether or not claimed), aggregated into `tierCounts` in `friendsRanking.ts` via `PIN_CATALOG`.
   - `visits`: `COUNT(el.id)` and `COUNT(DISTINCT el.experience_id)` from `cohort` `LEFT JOIN experience_logs el` `JOIN experiences e ON e.id = el.experience_id AND e.active = TRUE`.
   - `food`: `COUNT(DISTINCT fil.food_item_id)` and `COUNT(fil.id)` from `cohort` `LEFT JOIN food_item_logs fil`. No `food_items.source` filter: user-created dishes count (Requirement 3.2).
   - `mickeys`: Official finds only, counted in a derived table and joined to the cohort so users with no finds get `0`:
     ```sql
     SELECT c.user_id, COALESCE(f.found, 0)::int AS found
       FROM cohort c
       LEFT JOIN (
         SELECT mp.user_id, COUNT(DISTINCT mp.mickey_id)::int AS found
           FROM mickey_progress mp
           JOIN hidden_mickeys hm ON hm.id = mp.mickey_id
          WHERE mp.found_at IS NOT NULL
            AND hm.status = 'approved'
            AND hm.official = TRUE
          GROUP BY mp.user_id
       ) f ON f.user_id = c.user_id
     ```
     The `hidden_mickeys` filter is an inner join in the derived table, so pending, rejected, retired, hidden and Community Mickeys never count. `experiences` is not joined.
3. **Global Percentile Query** (inside the same `REPEATABLE READ READ ONLY` tx):
   ```sql
   SELECT c.user_id, COUNT(*)::int AS total
     FROM completions c
     JOIN experiences e ON e.id = c.experience_id
     JOIN users u ON u.id = c.user_id
    WHERE e.active = TRUE
      AND ${ACTIVE_USER_SQL('u')}
    GROUP BY c.user_id
   ```
   - Extracts `viewerCompletionCount` for `$1` (default `0`) and passes `otherTotals` (all other users with `total >= 1`) to `computePercentileRank`.
   - This intentionally differs from the Stats screen's percentile query in `stats/repo.ts`, which has no `users` join and so still counts deleted and pending-deletion users. The Stats query is not changed by this spec (Requirement 4.1).
4. **Community Experiences Query**:
   ```sql
   SELECT e.id AS experience_id,
          e.name,
          e.park,
          COALESCE(e.land, CASE WHEN r.name <> e.name THEN r.name ELSE NULL END) AS land,
          e.category,
          (ar.mean_x10::float / 10) AS value,
          ar.mean_x10,
          ar.count_ratings AS count
     FROM aggregate_ratings ar
     JOIN experiences e ON e.id = ar.experience_id
     LEFT JOIN resorts r ON r.id = e.resort_id
    WHERE e.active = TRUE
      AND ar.count_ratings >= 3
      /* + scope & category filters; 'Resorts' → e.area_type = 'Resort' (hotel stand-ins included, Requirement 5.2) */
    ORDER BY ar.mean_x10 DESC, ar.count_ratings DESC, lower(e.name) ASC
    LIMIT $limit
   ```
5. **Community Dishes Query**:
   ```sql
   WITH per_user AS (
     SELECT fil.food_item_id,
            fil.user_id,
            AVG(fil.rating::numeric) AS user_mean
       FROM food_item_logs fil
       JOIN users u ON u.id = fil.user_id
      WHERE fil.rating IS NOT NULL
        AND ${ACTIVE_USER_SQL('u')}
      GROUP BY fil.food_item_id, fil.user_id
   ),
   dish_totals AS (
     SELECT pu.food_item_id,
            COUNT(*)::int AS rater_count,
            ROUND(AVG(pu.user_mean) * 10)::int AS mean_x10
       FROM per_user pu
      GROUP BY pu.food_item_id
   ),
   dish_agg AS (
     -- per_user has one row per (dish, user), so rater_count is the distinct-rater count.
     -- Filtered here instead of with HAVING, which pg-mem ignores inside a CTE.
     SELECT dt.food_item_id, dt.rater_count, dt.mean_x10
       FROM dish_totals dt
      WHERE dt.rater_count >= 3
   )
   SELECT fi.id AS food_item_id,
          fi.name AS dish_name,
          e.id AS experience_id,
          e.name AS restaurant_name,
          e.park,
          COALESCE(e.land, CASE WHEN r.name <> e.name THEN r.name ELSE NULL END) AS land,
          (da.mean_x10::float / 10) AS value,
          da.mean_x10,
          da.rater_count
     FROM dish_agg da
     JOIN food_items fi ON fi.id = da.food_item_id
     JOIN experiences e ON e.id = fi.experience_id
     LEFT JOIN resorts r ON r.id = e.resort_id
    WHERE fi.source = 'menu_sync'
      AND e.active = TRUE
      /* + scope filter on e; 'Resorts' → e.area_type = 'Resort' (Requirement 6.4) */
    ORDER BY da.mean_x10 DESC, da.rater_count DESC, lower(fi.name) ASC
    LIMIT $limit
   ```

## Configuration & Constants

| Constant / Env Var | Default | Where Defined | Purpose |
|---|---|---|---|
| `COMMUNITY_LEADERBOARD_DEFAULT_LIMIT` | `25` | `packages/shared/src/constants/leaderboards.ts` | Default rows returned on Community boards |
| `COMMUNITY_LEADERBOARD_MAX_LIMIT` | `50` | `packages/shared/src/constants/leaderboards.ts` | Maximum allowed `limit` query param |
| `COMMUNITY_LEADERBOARD_MIN_RATINGS` | `3` | `packages/shared/src/constants/leaderboards.ts` | Minimum `count_ratings` for Community Experiences |
| `COMMUNITY_DISH_MIN_RATERS` | `3` | `packages/shared/src/constants/leaderboards.ts` | Minimum distinct active raters for Community Dishes |
| `COMMUNITY_LEADERBOARD_TTL_SECONDS` | `300` | `apps/api/src/services/leaderboards/cache.ts` | 5-minute Redis TTL for Community caches |
| `COMMUNITY_EXPERIENCES_KEY_PREFIX` | `'community-experiences:v1'` | `apps/api/src/services/leaderboards/cache.ts` | Key: `community-experiences:v1:<scope>:<category>:<limit>` |
| `COMMUNITY_DISHES_KEY_PREFIX` | `'community-dishes:v1'` | `apps/api/src/services/leaderboards/cache.ts` | Key: `community-dishes:v1:<scope>:<limit>` |
| `LEADERBOARDS_STATEMENT_TIMEOUT_MS` | `5000` | `apps/api/src/config/env.ts` / `composeServices.ts` | Optional env override for Friends snapshot tx `statement_timeout` (ms) |
| Mobile Community `staleTime` | `300000` (5 min) | `apps/mobile/src/screens/leaderboards/leaderboardsApi.ts` | Matches Redis 5-minute TTL |
| Mobile Friends `staleTime` | `60000` (1 min) | `apps/mobile/src/screens/leaderboards/leaderboardsApi.ts` | Keeps crew scores fresh on return |

## Correctness Properties

### Property 1: Competition Ranking and Tie-Break Determinism
*For any* list of raw Friends cohort rows and any permutation of their input order, `rankFriendsEntries` SHALL produce the exact same ordered array, assign `rank` via standard competition ranking (`1, 2, 2, 4`) strictly on `primaryValue`, and set `viewerRank` equal to the unique entry with `isViewer === true`.
**Validates: Requirements 3.2, 3.3, 3.4**

### Property 2: Cohort Visibility, Block, and Deletion Exclusion
*For any* viewer, friendship graph, pending requests, `user_blocks` pairs, and soft-deleted/pending-deletion users, `LeaderboardsRepo` SHALL return only the viewer plus accepted active friends who have no bidirectional block with the viewer, and SHALL never leak pending, blocked, unfriended, or non-active users.
**Validates: Requirements 2.2, 2.3, 2.4**

### Property 3: Coverage Scope Denominator and Percentage Invariant
*For any* `LeaderboardScope` (`'all'`, any `Park`, or `'Resorts'`) and set of catalog experiences and completions, every entry's `primaryValue` satisfies `0 <= primaryValue <= scopeTotal`, `percent === computePercent(primaryValue, scopeTotal)`, and inactive or out-of-scope experiences (plus resort-representing rows under `'Resorts'`) contribute to neither `primaryValue` nor `scopeTotal`.
**Validates: Requirements 3.2**

### Property 4: Pins Rarity Tie-Break Monotonicity
*For any* two friends with equal total valid catalog pin counts, the friend with strictly more pins at the rarest differing tier in reverse `PIN_TIERS` order (`mythic` down to `bronze`) SHALL sort ahead in `entries` while sharing the exact same `rank`.
**Validates: Requirements 3.2, 3.3**

### Property 5: Community Experiences Qualification, Filtering, and Ordering
*For any* set of `experiences` and `aggregate_ratings` rows and any `(scope, category, limit)` query, every returned entry has `active === true`, `count >= 3`, matches `scope` and `category`, is ordered by `mean_x10 DESC, count DESC, lower(name) ASC`, has length `<= limit`, and has sequential `rank = 1..entries.length`.
**Validates: Requirements 5.1, 5.2, 5.3**

### Property 6: Community Dishes Per-User Averaging and Distinct-Rater Gate
*For any* dish and set of rated `food_item_logs` across multiple users, if a single user logs that dish `k >= 1` times, they contribute exactly `1` to `raterCount` and their personal arithmetic mean contributes with weight `1` to the dish average; dishes with `< 3` distinct active raters, `source !== 'menu_sync'`, or inactive restaurants never qualify.
**Validates: Requirements 6.2, 6.3, 6.4**

### Property 7: Community Redis Cache Refresh Budget and Self-Healing
*For any* sequence of reads for a fixed `(kind, scope, category, limit)` key over a 300-second TTL window, the DB query executes at most once; malformed or schema-invalid cached strings trigger a DB refresh and cache overwrite; a `redis.set` error still returns the fresh DB entries; and a `redis.get` error propagates.
**Validates: Requirements 5.4, 6.5**

### Property 8: Global Percentile Live Consistency
*For any* snapshot of active users' active-experience completions, `viewerPercentile` equals `computePercentileRank` over all other active users with `>= 1` active completion, and is never read from or written to Redis.
**Validates: Requirements 4.1, 4.2**

### Property 9: Mickeys Metric Counts Only Official Approved Finds
*For any* set of `hidden_mickeys` rows (any `status`, any `official` value) and `mickey_progress` rows (found or not) for the cohort, each entry's `primaryValue` for `metric = 'mickeys'` SHALL equal the number of distinct Mickeys that User has found (`found_at IS NOT NULL`) with `status = 'approved' AND official = TRUE`. Adding a found row for a Community, pending, rejected, retired or hidden Mickey SHALL NOT change any `primaryValue`.
**Validates: Requirements 3.2**

### Property 10: Global Standing Copy
*For any* `viewerCompletionCount >= 0` and `viewerPercentile` in `[0.0, 100.0]`, `formatGlobalStanding` SHALL return the starter message when `viewerCompletionCount === 0`, `"You're just getting started"` when `viewerCompletionCount >= 1` and `viewerPercentile === 0.0`, and otherwise `"Ahead of X% of ParkHQ trackers"` with `X = Math.floor(viewerPercentile)` (or `"<1"` when that floors to `0`). The displayed `X` SHALL satisfy `X <= viewerPercentile`, so `"100"` appears only when `viewerPercentile === 100.0`. The output SHALL never contain `"Top"`.
**Validates: Requirements 4.3**

## Error Handling

- **Unauthenticated `GET /leaderboards/friends`**: `requireSession` throws `unauthorized` (`401`).
- **Invalid query params**: Zod schema parse failure maps to `validation_failed` (`400`) with `field` populated.
- **Postgres statement timeout (`SQLSTATE 57014`) on Friends snapshot**: rolls back transaction cleanly and throws `AppError('leaderboards_timeout', ...)` (`503`).
- **Postgres transaction failure on Friends snapshot**: rolls back and throws `AppError('leaderboards_unavailable', ...)` (`503`) with no partial response.
- **Redis read failure on Community endpoints**: propagates to Fastify error hook (`500 internal_error`), never silently shifting sustained load to Postgres.
- **Redis write failure on Community endpoints**: logged via Fastify/service logger; HTTP `200` still returns fresh DB entries.
- **Mobile UI**: Each tab (`FriendsLeaderboardTab`, `CommunityLeaderboardTab`) renders an `EmptyState` with a `"Try Again"` button on query error and keeps previous cached data visible during pull-to-refresh.

## Testing Strategy

1. **Shared (`packages/shared`, Vitest)**:
   - Schema tests (`packages/shared/src/schemas/__tests__/Leaderboards.test.ts`): valid and invalid inputs for all 3 query schemas (defaults, unknown keys rejected by `.strict()`, `limit` bounds `0` / `51`, invalid metric/scope/category), plus `ERROR_CODES` / `errorCodeToHttpStatus` assertions for `leaderboards_unavailable` and `leaderboards_timeout`.
2. **Backend (`apps/api`, Vitest)**:
   - Pure domain property tests (`fast-check`, `>= 100` runs): `friendsRanking.prop.test.ts` (Properties 1, 3, 4) and `communityRanking.prop.test.ts` (Properties 5, 6).
   - Cache property tests (`cache.prop.test.ts`, `>= 100` runs): Property 7 (TTL refresh bound, malformed JSON self-healing, `redis.set` resilience, `redis.get` propagation).
   - `pg-mem` repo tests (`repo.test.ts`): real SQL exercising `active_friendships`, `profile_identity`, `user_blocks`, `ACTIVE_USER_SQL`, all 5 metrics, `scope = 'Resorts'` representing exclusion, per-user dish mean averaging, `count >= 3` / `rater_count >= 3` gates, and global percentile (Properties 2, 3, 6, 8, 9). Required cases:
     - The rater gate: a dish with exactly 2 distinct raters (one of whom logged it 3 times) is absent, and a dish with 3 distinct raters is present. This case would fail if the gate were written with `HAVING` inside a CTE, which pg-mem ignores.
     - Blocks in both directions: a friend the viewer blocked and a friend who blocked the viewer are both absent.
     - Mickeys: one user with found rows for an Official approved Mickey, a Community approved Mickey, a retired Official Mickey and an unfound Official Mickey has `primaryValue = 1`.
     - Pins: an awarded pin with `claimed_at IS NULL` counts.
     - Non-coverage metric with `scope = 'EPCOT'` returns `scope = 'all'` and `scopeTotal = null`.
     - Resorts scope differs by board: with a rated hotel stand-in row (`category = 'Resort'`, `area_type = 'Resort'`, `represents_resort_id` set) and a rated resort restaurant, Community Experiences `scope = 'Resorts'` returns both, `scope = 'Resorts', category = 'Resort'` returns the hotel, and Friends `coverage` with `scope = 'Resorts'` leaves the hotel out of both `primaryValue` and `scopeTotal`.
   - Route integration tests (`routes.test.ts` via `server.inject`): 401 on `/leaderboards/friends`, 400 validation errors, 200 happy paths for all 3 routes, `503 leaderboards_timeout` / `leaderboards_unavailable`, and `500` on `redis.get` failure.
3. **Mobile (`apps/mobile`, Jest `jest-expo` + `@testing-library/react-native`)**:
   - `leaderboardsFormat.prop.test.ts` (`fast-check`, `>= 100` runs): Property 10, plus unit cases for `shouldShowYourRankBar` (viewer at array index 4 → hidden, index 5 → shown, `friendCount === 0` → hidden).
   - `LeaderboardsScreen.test.tsx`: the `"Your rank"` bar renders when the viewer is 6th of 8 and is absent when the viewer is 2nd; category chips show `"Character Meet"` and tapping it requests `category=Character_Meet`; friend-row tap asserts `navigate('YouAndCrew', { screen: 'FriendProfile', params: { friendId, displayName, initialSection: 'comparison' } })`, and tapping the viewer's own row asserts no `navigate` call; segment switching (`Friends` ↔ `Community`), metric chip switching (`Coverage` / `Pins` / `Visits` / `Food` / `Mickeys`), scope & category filter refetches, tapping friend row → `YouAndCrew › FriendProfile`, 0-friends `"Find Friends"` CTA → `YouAndCrew › FriendsSearch`, Community `Experiences` ↔ `Dishes` toggle, tapping Experience → `ExperienceDetail`, tapping Dish → `Menu` with `{ experienceId, focusFoodItemId }`, loading/empty/error retry states.
   - `HomeScreen.render.test.tsx`, `YouAndCrewScreen.test.tsx`, `HomeSearchBar.test.tsx`: verify all three entry points navigate to `Leaderboards` with expected initial params.
   - `themeRetrofit.guard.test.ts`: confirms zero raw color literals or static theme leaks across all new mobile files.
