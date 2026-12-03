# Implementation Plan

## Overview

This plan implements the `leaderboards` spec in four ordered phases. Read `requirements.md` and `design.md` in this folder before starting any task.

1. **Shared Contracts (Task 1):** constants, DTOs, strict Zod schemas, error codes, and schema unit tests in `packages/shared`.
2. **Backend Leaderboards Service (Task 2):** pure ranking/domain modules, Redis cache helper, `pg-mem`-tested `LeaderboardsRepo`, Fastify routes, and `composeServices` / `server.ts` wiring.
3. **Mobile Leaderboards Hub & Entry Points (Task 3):** `LeaderboardsScreen` (`Friends` and `Community` segments), `RootNavigator` route registration, entry points in `HomeScreen`, `YouAndCrewContent`, and `HomeSearchBar`, plus full interaction tests.
4. **Docs & Final Verification (Task 4):** update `docs/features.md` and run the full monorepo `npm run verify` gate.

Each task lists the requirements it satisfies. Work in Task Dependency Graph order and stop at each checkpoint task.

## Tasks

- [x] 1. Shared Contracts and Error Codes (`packages/shared`)
  - [x] 1.1 Create `packages/shared/src/constants/leaderboards.ts` (`FRIENDS_LEADERBOARD_METRICS`, `LEADERBOARD_SCOPES`, `COMMUNITY_LEADERBOARD_KINDS`, `COMMUNITY_LEADERBOARD_DEFAULT_LIMIT = 25`, `COMMUNITY_LEADERBOARD_MAX_LIMIT = 50`, `COMMUNITY_LEADERBOARD_MIN_RATINGS = 3`, `COMMUNITY_DISH_MIN_RATERS = 3`)
    - _Requirements: 1.1, 5.1, 5.2, 6.1, 6.3_
  - [x] 1.2 Create `packages/shared/src/dto/Leaderboards.ts` (`FriendsLeaderboardMetric`, `LeaderboardScope`, `CommunityLeaderboardKind`, `CommunityExperienceCategoryFilter`, `FriendsLeaderboardEntryDTO`, `FriendsLeaderboardResponseDTO`, `CommunityExperienceEntryDTO`, `CommunityExperiencesResponseDTO`, `CommunityDishEntryDTO`, `CommunityDishesResponseDTO`) and re-export from `packages/shared/src/dto/index.ts` and `packages/shared/src/index.ts`
    - _Requirements: 1.2, 3.2, 4.1, 5.3, 6.4_
  - [x] 1.3 Create `packages/shared/src/schemas/Leaderboards.ts` (`friendsLeaderboardQuerySchema`, `communityExperiencesQuerySchema`, `communityDishesQuerySchema`, plus entry/response schemas, all `.strict()`), add `leaderboards_unavailable` and `leaderboards_timeout` (`503`) to `packages/shared/src/errors.ts`, and re-export from `packages/shared/src/schemas/index.ts` and `packages/shared/src/index.ts`
    - _Requirements: 1.2, 1.3, 1.4_
  - [x] 1.4 Write `packages/shared/src/schemas/__tests__/Leaderboards.test.ts` covering valid defaults, valid filters, invalid metric/scope/category, `limit` out of bounds (`0`, `51`, non-integer), unknown key rejection, and `ERROR_CODES` / `errorCodeToHttpStatus` assertions
    - _Requirements: 1.1, 1.2, 1.3, 1.4_
  - [x] 1.5 Checkpoint — run `npm run build:shared`, `npm run verify:shared`, and `npm run typecheck`

- [x] 2. Backend Leaderboards Service (`apps/api/src/services/leaderboards/`)
  - [x] 2.1 Implement pure domain modules `apps/api/src/services/leaderboards/domain/friendsRanking.ts` (`buildPinTierCounts`, `comparePinRarities`, `rankFriendsEntries` implementing competition rank `1, 2, 2, 4` on `primaryValue` + deterministic metric tiebreakers and `computePercent`) and `domain/communityRanking.ts` (`rankCommunityExperiences`, `rankCommunityDishes`, `validateCommunityExperiencesPayload`, `validateCommunityDishesPayload`)
    - _Requirements: 3.2, 3.3, 3.4, 5.3, 6.4_
  - [x] 2.2 Write `fast-check` property tests (`>= 100` runs) in `domain/__tests__/friendsRanking.prop.test.ts` (Property 1: permutation-invariant order & competition ranking; Property 3: coverage bounds & `computePercent` invariant; Property 4: pins rarity tie-break monotonicity) and `domain/__tests__/communityRanking.prop.test.ts` (Property 5: qualification/filter/order closure; Property 6: per-user averaging & distinct-rater gate)
    - _Requirements: 3.2, 3.3, 3.4, 5.2, 5.3, 6.2, 6.3, 6.4_
  - [x] 2.3 Implement Redis cache helper `apps/api/src/services/leaderboards/cache.ts` (`COMMUNITY_LEADERBOARD_TTL_SECONDS = 300`, key builders `community-experiences:v1:<scope>:<category>:<limit>` and `community-dishes:v1:<scope>:<limit>`, `readOrLoad` propagating `redis.get` errors, logging & returning fresh data on `redis.set` errors, and treating invalid JSON/schema payloads as cache misses); write `cache.prop.test.ts` (`>= 100` runs, Property 7)
    - _Requirements: 5.4, 6.5_
  - [x] 2.4 Implement `apps/api/src/services/leaderboards/repo.ts` (`getFriendsSnapshot` inside one `REPEATABLE READ READ ONLY` transaction with `set_config('statement_timeout', ..., true)` querying cohort via `active_friendships` + `profile_identity` + `user_blocks`, all 5 All-Time metrics, and live `ACTIVE_USER_SQL` percentile material; `getCommunityExperiences` and `getCommunityDishes` with per-user rating mean CTE and `COUNT(DISTINCT user_id) >= 3`)
    - Follow design "pg-mem-safe SQL": no `HAVING`, no correlated `EXISTS` / `NOT EXISTS`, no window functions. Mickeys counts only `status = 'approved' AND official = TRUE` finds; pins ignore `claimed_at`; food has no `source` filter
    - _Requirements: 2.2, 2.3, 2.4, 3.1, 3.2, 4.1, 4.2, 5.2, 5.3, 6.2, 6.3, 6.4_
  - [x] 2.5 Write `pg-mem` integration tests (`apps/api/src/services/leaderboards/__tests__/repo.test.ts`) verifying real SQL against `active_friendships`, `profile_identity`, `user_blocks`, pending requests, soft-deleted users (Property 2), all 5 metrics + Friends Coverage `Resorts` exclusion of `represents_resort_id IS NOT NULL` (Property 3) while Community `Resorts` includes hotel stand-ins, per-user dish mean aggregation + `menu_sync`-only filter (Property 6), live percentile inputs (Property 8), and Official-only Mickeys (Property 9), including every "Required case" listed in design Testing Strategy (2-rater dish absent, blocks in both directions, mixed Mickeys = 1, unclaimed pin counts, non-coverage scope echo)
    - _Requirements: 2.2, 2.3, 2.4, 3.1, 3.2, 4.1, 5.2, 6.2, 6.3_
  - [x] 2.6 Implement `apps/api/src/services/leaderboards/service.ts` (composing repo, cache, domain rankers, and `computePercentileRank`) and `routes.ts` (`GET /leaderboards/friends` with `requireSession`, `GET /leaderboards/community/experiences`, `GET /leaderboards/community/dishes`, mapping `57014` → `leaderboards_timeout` and transaction failures → `leaderboards_unavailable`); wire into `apps/api/src/composeServices.ts` and `apps/api/src/server.ts` (leaving `GET /home/highest-rated` untouched)
    - _Requirements: 1.3, 2.1, 3.1, 4.1, 5.1, 5.5, 6.1_
  - [x] 2.7 Write `server.inject` route integration tests (`apps/api/src/services/leaderboards/__tests__/routes.test.ts`) covering `401` on `/leaderboards/friends`, `400 validation_failed` on invalid query params across all 3 routes, `200` happy paths, `503 leaderboards_timeout` / `leaderboards_unavailable`, and `500` propagation on `redis.get` failure
    - _Requirements: 1.3, 1.4, 2.1, 3.1, 5.1, 5.4, 6.1, 6.5_
  - [x] 2.8 Checkpoint — run `npm run verify:api`

- [x] 3. Mobile Leaderboards Hub and Entry Points (`apps/mobile`)
  - [x] 3.1 Create `apps/mobile/src/screens/leaderboards/leaderboardsApi.ts` (`leaderboardsKeys`, `useFriendsLeaderboard`, `useCommunityExperiences`, `useCommunityDishes`, `LEADERBOARD_QUERY_STALE_TIMES`) and the pure `leaderboardsFormat.ts` (`formatGlobalStanding`, `shouldShowYourRankBar`)
    - _Requirements: 3.1, 4.3, 5.1, 6.1, 7.3_
  - [x] 3.2 Create `apps/mobile/src/screens/leaderboards/LeaderboardsScreen.palette.ts` (`definePalette({ light, dark })`), `LeaderboardPodium.tsx`, `FriendsLeaderboardTab.tsx` (Global_Percentile_Pill including `viewerCompletionCount === 0` starter copy, 5 metric chips, Coverage scope filter strip, Top-3 podium when `>= 3` entries, highlighted viewer row + pinned `"Your rank"` bar when the viewer is not in the first 5 entries, tap friend → `navigate('YouAndCrew', { screen: 'FriendProfile', params: { friendId, displayName, initialSection: 'comparison' } })` so it opens on the Compare view (no `avatarPreset`; `FriendProfileParams` has no such field), 0-friends `"Find Friends"` CTA → `YouAndCrew › FriendsSearch`, loading/error/refresh), `CommunityLeaderboardTab.tsx` (`Experiences | Dishes` sub-toggle, scope strip, Experiences category strip labelled from `categoryMeta[category].label`, Top-25 rows, tap experience → `ExperienceDetail`, tap dish → `Menu { experienceId, focusFoodItemId }`, empty/loading/error/refresh), and `LeaderboardsScreen.tsx`; register `Leaderboards` on `RootStackParamList` in `apps/mobile/src/navigation/RootNavigator.tsx`
    - _Requirements: 4.3, 7.1, 7.2, 7.3, 7.4, 7.5_
  - [x] 3.3 Wire entry points: update `HomeScreen.tsx` (`home-leaderboard-see-all` navigating to `Leaderboards` `{ initialTab: 'community', initialCommunityKind: 'experiences' }`), add Crew Leaderboards card to `YouAndCrewContent.tsx` navigating to `Leaderboards` `{ initialTab: 'friends' }`, and add `tool-leaderboards` shortcut to `HomeSearchBar.tsx` navigating to `Leaderboards` `{ initialTab: 'friends' }`
    - _Requirements: 8.1, 8.2, 8.3_
  - [x] 3.4 Write `apps/mobile/src/screens/leaderboards/__tests__/leaderboardsFormat.prop.test.ts` (Property 10, `>= 100` runs, plus `shouldShowYourRankBar` index 4/5 and `friendCount === 0` cases) and `apps/mobile/src/screens/leaderboards/__tests__/LeaderboardsScreen.test.tsx` exercising the `"Your rank"` bar shown/hidden, plain category labels (`"Character Meet"` chip sends `category=Character_Meet`), segment switching, all 5 Friends metric chips, Coverage scope filter, 0-friends `"Find Friends"` navigation, friend-row tap to `FriendProfile` with `initialSection: 'comparison'` (and no navigation on the viewer's own row), Community `Experiences | Dishes` toggle, scope/category filters, Experience tap → `ExperienceDetail`, Dish tap → `Menu`, and error retry; update `HomeScreen.render.test.tsx`, `YouAndCrewScreen.test.tsx`, and `HomeSearchBar.test.tsx` to assert each entry point's navigation call; confirm `themeRetrofit.guard.test.ts` passes
    - _Requirements: 4.3, 7.1, 7.2, 7.3, 7.4, 7.5, 8.1, 8.2, 8.3_
  - [x] 3.5 Checkpoint — run `npm run verify:mobile`

- [x] 4. Documentation and Final Verification
  - [x] 4.1 Update `docs/features.md` to mark `Leaderboards` as `Shipped` with its component/service paths and bump the snapshot line; add a cross-reference note in `.kiro/specs/navigation-redesign/` if needed for the updated Home `"See All"` target
    - _Requirements: 8.1, 8.4_
  - [x] 4.2 Final Checkpoint — run full `npm run verify` across `packages/shared`, `apps/api`, and `apps/mobile` (must exit 0)

## Notes

- **Cross-spec impacts:**
  - `navigation-redesign` R2.1 previously routed Home's `"See All"` link on `"Highest-Rated Experiences"` to `Explore › CatalogList`; Requirement 8.1 of this spec updates that target to `Leaderboards` (`{ initialTab: 'community', initialCommunityKind: 'experiences' }`). Update any existing Home `"See All"` navigation test in `HomeScreen.render.test.tsx` alongside Task 3.3/3.4.
  - `expanded-stats` R7.7 requires `computePercentileRank` to stay live-computed and never cached in Redis; Requirement 4.2 preserves that invariant.
  - `account-deletion` R5.1 requires all user-identifying queries to use `profile_identity`, `active_friendships`, and `ACTIVE_USER_SQL`; Requirements 2.2 and 6.2 enforce this.
- **Decisions made during the spec review (if the owner overturns one, change it here and in requirements.md):**
  - Mickeys ranks Official finds only (Requirement 3.2), the same number as the hunt screen. Community finds are excluded because submitters get an automatic Find. The per-trip Mickeys board in `mickeys/repo.ts` counts both and is not changed.
  - Food counts user-created dishes too (Requirement 3.2).
  - The leaderboard percentile excludes deleted users via `ACTIVE_USER_SQL`; the Stats screen's percentile does not. Stats is left as is; aligning it is a follow-up (Requirement 4.1).
  - The standing pill only uses `"Ahead of X% of ParkHQ trackers"`, never `"Top Y%"` (Requirement 4.3).
- **Privacy policy:** no change needed. The feature stores no new personal data, and `docs/privacy-policy.md` does not list what friends can see.
- **Theming guard:** All new mobile components must use `makeStyles((t) => ...)` and `definePalette({ light, dark })` so `themeRetrofit.guard.test.ts` stays green.

## Task Dependency Graph

```
1.1–1.3 (Shared constants/DTOs/schemas/errors) ──► 1.4 (Shared tests)
                                                     │
                                               [1.5 Checkpoint]
                                                     │
       ┌─────────────────────────────────────────────┴──────────────────┐
       ▼                                                                ▼
2.1 (Pure ranking) ──► 2.2 (Prop tests)                     3.1 (Mobile API hooks)
2.3 (Redis cache + prop test)                               3.2 (LeaderboardsScreen + RootNavigator)
2.4 (LeaderboardsRepo) ──► 2.5 (pg-mem repo tests)          3.3 (Home, You&Crew, HomeSearchBar entries)
       │                                                                │
       ▼                                                                ▼
2.6 (Service + Routes + Wiring) ──► 2.7 (Route tests)       3.4 (Mobile interaction tests)
       │                                                                │
 [2.8 Checkpoint]                                                 [3.5 Checkpoint]
       │                                                                │
       └──────────────────────────────┬─────────────────────────────────┘
                                      ▼
                        4.1 (docs/features.md) ──► [4.2 Final Checkpoint: npm run verify]
```
