# Requirements Document

## Introduction

ParkHQ currently exposes only a single top-10 `"Highest-Rated Experiences"` preview card at the bottom of `HomeScreen` (`GET /home/highest-rated`), whose `"See All"` link routes to the generic `Explore › CatalogList` screen rather than a real leaderboard. There is no dedicated Leaderboards view, no friend-group competition over rides, pins, food, or Hidden Mickeys, and no filterable community ranking by park, category, or dish.

This spec adds a unified **`Leaderboards` Hub** (`LeaderboardsScreen`, Option 1) reachable from Home's `"See All"`, a new Crew Leaderboards card in `You & Crew`, and `HomeSearchBar`. It serves two clear, complementary surfaces:

1. **Friends** — All-Time rankings across your accepted crew (`{viewer} ∪ acceptedFriends`) over five metrics already backed by existing tables (`Coverage`, `Pins`, `Visits`, `Food`, `Mickeys`), paired with an anonymous **Global Standing Percentile** pill powered by the existing `computePercentileRank` logic.
2. **Community** — Anonymous, 5-minute Redis-cached app-wide Top-25 rankings across **Experiences** (filterable by Park/Scope and Category, preserving `GET /home/highest-rated` unchanged) and **Dishes** (filterable by Park/Scope, using per-user mean aggregation and a `>= 3` distinct-rater gate so one person cannot skew dish rankings).

**Design stance (agreed with the owner):**

- **Unified Root-Stack Hub (`Leaderboards`) with two segments (`Friends` | `Community`).** Keeps the 4-tab + `MagicFab` bar untouched while giving users one obvious destination from Home, `You & Crew`, and search.
- **All-Time only on Friends in v1.** Historical onboarding quick-completions (`POST /me/onboarding/quick-completions`) and undated check-ins are stamped with the date tapped, which would distort a "This Year" filter. Using All-Time avoids backfill date quirks and keeps the UX honest.
- **All 5 Friends metrics, defaulting to `Coverage`.** `Coverage` (with Park/Scope filter), `Pins`, `Visits`, `Food`, and `Mickeys` let every kind of park fan shine without inventing arbitrary point formulas.
- **Anonymous global standing instead of public user boards.** Named global user leaderboards require opt-in public profiles, display-name moderation, and anti-cheat checks against bulk check-ins, and favor Orlando locals. Surfacing your live anonymous percentile (`"Top X% of ParkHQ trackers"`) gives global context safely.
- **Zero new database migrations.** Every leaderboard query reads existing tables and visibility views (`active_friendships`, `profile_identity`, `user_blocks`, `completions`, `experiences`, `user_pins`, `experience_logs`, `food_item_logs`, `food_items`, `mickey_progress`, `hidden_mickeys`, `aggregate_ratings`).

**Explicitly deferred (not built by this spec):**

- Named global user leaderboards or opt-in public profiles.
- Time-windowed ("This Year" / "This Month" / seasonal) Friends leaderboards.
- Per-trip mini-leaderboards inside `TripDetailScreen`.
- Pin awards for reaching `#1` on a leaderboard.
- New database migrations or background leaderboard workers.

## Glossary

- **App**: The mobile client (`apps/mobile`).
- **User**: An authenticated user of the App.
- **Leaderboards_Service**: The backend service (`apps/api/src/services/leaderboards/`) owning `GET /leaderboards/friends`, `GET /leaderboards/community/experiences`, and `GET /leaderboards/community/dishes`.
- **Friends_Leaderboard**: The authenticated ranking of `{viewer} ∪ acceptedFriends` for a chosen `Friends_Metric` and optional `Leaderboard_Scope`.
- **Friends_Metric**: One of five closed values: `coverage`, `pins`, `visits`, `food`, or `mickeys`.
- **Leaderboard_Scope**: The park/area filter applied to `coverage`, Community Experiences, and Community Dishes: `'all'` (all Walt Disney World), any `Park` member of `PARKS`, or `'Resorts'` (experiences with `area_type = 'Resort'`; Friends `coverage` additionally excludes resort-representing hotel rows, while the Community boards include them; see Requirements 3.2, 5.2 and 6.4).
- **Community_Experiences_Leaderboard**: The cached, anonymous Top-N ranking of active catalog Experiences with at least 3 Ratings.
- **Community_Dishes_Leaderboard**: The cached, anonymous Top-N ranking of `menu_sync` `food_items` attached to active catalog Restaurants/Experiences with at least 3 distinct active raters.
- **Competition_Rank**: Standard competition ranking (`1, 2, 2, 4`): entries with equal displayed primary score share the same rank, and the next distinct lower score receives `1 + count_of_entries_strictly_ahead`.
- **Global_Percentile_Pill**: The banner on the Friends tab showing the viewer's live anonymous completion standing among active ParkHQ trackers (`computePercentileRank`).
- **Active_Catalog_Experience**: An `experiences` row with `active = TRUE`.

## Requirements

### Requirement 1: Shared Leaderboard Contracts and Query Validation

**User Story:** As a developer working across API and mobile, I want a single shared contract for leaderboard metrics, scopes, query parameters, and response DTOs so wire shapes and validation cannot drift.

#### Acceptance Criteria

1. THE `@dwt/shared` package SHALL export closed enum tuples and types for `FRIENDS_LEADERBOARD_METRICS` (`['coverage', 'pins', 'visits', 'food', 'mickeys']`), `LEADERBOARD_SCOPES` (`['all', ...PARKS, 'Resorts']`), and `COMMUNITY_LEADERBOARD_KINDS` (`['experiences', 'dishes']`).
2. THE `@dwt/shared` package SHALL export strict Zod schemas (`friendsLeaderboardQuerySchema`, `communityExperiencesQuerySchema`, `communityDishesQuerySchema`) and response/entry DTOs (`FriendsLeaderboardEntryDTO`, `FriendsLeaderboardResponseDTO`, `CommunityExperienceEntryDTO`, `CommunityExperiencesResponseDTO`, `CommunityDishEntryDTO`, `CommunityDishesResponseDTO`).
3. WHEN a caller supplies an invalid `metric`, `scope`, `category`, `limit` (outside integer `1..50`), or unknown query parameter to any `/leaderboards/*` endpoint, THE Leaderboards_Service SHALL reject the request with HTTP 400 (`validation_failed`) before querying Postgres or Redis.
4. THE `@dwt/shared` package SHALL define `leaderboards_unavailable` and `leaderboards_timeout` in `ERROR_CODES` mapped to HTTP `503` in `errorCodeToHttpStatus`.

### Requirement 2: Friends Leaderboard Cohort and Visibility Boundary

**User Story:** As a User, I want my Friends leaderboard to include only me and my accepted active friends—never strangers, pending requests, blocked users, or deleted accounts—so my social rankings respect ParkHQ's privacy rules.

#### Acceptance Criteria

1. IF a request to `GET /leaderboards/friends` has no valid authenticated session, THEN THE Leaderboards_Service SHALL reject it with HTTP 401 (`unauthorized`) before any database work.
2. THE Leaderboards_Service SHALL construct the Friends_Leaderboard cohort strictly as the viewer plus every User connected to the viewer in `active_friendships` whose identity resolves in `profile_identity` with `is_visible = TRUE`, excluding any User with a bidirectional row in `user_blocks` (`(blocker_id = viewer AND blocked_id = other)` OR `(blocker_id = other AND blocked_id = viewer)`).
3. Pending `friend_requests` (incoming or outgoing), unfriended users, blocked users, and soft-deleted or pending-deletion accounts SHALL NOT appear in `entries` and SHALL NOT influence `viewerRank` or any friend's `rank`.
4. WHEN the viewer has zero qualifying friends, THE Leaderboards_Service SHALL return a valid `FriendsLeaderboardResponseDTO` containing only the viewer's own entry at `rank: 1`, `friendCount: 0`, and the viewer's `viewerPercentile`.

### Requirement 3: Friends Leaderboard Metrics, Denominators, and Deterministic Ranking

**User Story:** As a User, I want to compare my All-Time progress with my crew across Coverage %, Pins, Total Visits, Dishes, and Hidden Mickeys with fair, predictable rankings and tiebreakers.

#### Acceptance Criteria

1. THE Leaderboards_Service SHALL compute all Friends_Leaderboard metrics All-Time inside a single `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY` transaction with a per-request `statement_timeout` (`LEADERBOARDS_STATEMENT_TIMEOUT_MS`, default `5000` ms), NEVER reading or caching per-user leaderboard metrics in Redis. IF the transaction times out (SQLSTATE `57014`), THEN THE Leaderboards_Service SHALL map the failure to HTTP 503 (`leaderboards_timeout`); IF the transaction fails to begin/commit/complete, THEN it SHALL map the failure to HTTP 503 (`leaderboards_unavailable`).
2. FOR each `Friends_Metric`, THE Leaderboards_Service SHALL compute `primaryValue` and deterministic display tiebreakers as follows:
   - `coverage` (default): `primaryValue` is the count of distinct `completions` rows joined to `experiences` (`active = TRUE`) matching `scope`, and `percent` is `computePercent(primaryValue, scopeTotal)` where:
     - `scope = 'all'`: all `experiences` where `active = TRUE` (matching `stats/coverage.ts` `overall`).
     - `scope ∈ PARKS`: all `experiences` where `active = TRUE AND park = scope`.
     - `scope = 'Resorts'`: all `experiences` where `active = TRUE AND area_type = 'Resort' AND represents_resort_id IS NULL` (matching `stats/coverage.ts` `byAreaType.Resort` and excluding resort-representing stand-ins).
     Tiebreaker display order: `primaryValue DESC, lower(displayName) ASC, userId ASC`. `scopeTotal` is returned in the response.
   - `pins`: `primaryValue` is the count of awarded rows in `user_pins` whose `pin_id` exists in `PIN_CATALOG`. A row counts whether or not it has been claimed (`claimed_at` is ignored, matching pin-collection Requirement 20.5). Display tiebreaker order: count of earned pins at each tier descending from rarest to most common in reverse `PIN_TIERS` order (`mythic` → `prism` → `pearl` → `amethyst` → `gold` → `silver` → `bronze`), then `lower(displayName) ASC, userId ASC`. Each entry SHALL include `highestTier` (`PinTier | null`) and `tierCounts` for UI display.
   - `visits`: `primaryValue` is the total count of `experience_logs` rows joined to `experiences` (`active = TRUE`). Display tiebreaker order: `uniqueExperiences DESC` (distinct active `experience_id`s in `experience_logs`), then `lower(displayName) ASC, userId ASC`. Each entry SHALL include `secondaryValue` equal to `uniqueExperiences`.
   - `food`: `primaryValue` is the count of distinct `food_item_id` values logged by the User in `food_item_logs`, including user-created (non-`menu_sync`) dishes. This is a deliberate choice for a friends-only board: custom dishes are real logs (festival booths, off-menu items), and the inflation risk is limited to the viewer's own crew. Display tiebreaker order: `totalLogs DESC` (total `food_item_logs` rows), then `lower(displayName) ASC, userId ASC`. Each entry SHALL include `secondaryValue` equal to `totalLogs`.
   - `mickeys`: `primaryValue` is the count of distinct `mickey_progress.mickey_id` values with `found_at IS NOT NULL` whose `hidden_mickeys` row has `status = 'approved' AND official = TRUE`. This is the same Official found total the User sees on the Hidden Mickeys hunt screen. Community finds are excluded because a submitter receives an automatic Find for each Community submission (up to 5 per day), which would let a User raise their score by submitting. Pending, rejected, retired and hidden Mickeys never count. `experiences.active` is ignored, matching the Hidden Mickeys feature. Display tiebreaker order: `lower(displayName) ASC, userId ASC`. (The per-trip Mickeys board in `mickeys/repo.ts` counts Official and Community finds together; that board is out of scope and unchanged.)
3. THE Leaderboards_Service SHALL assign `rank` using standard Competition_Rank (`1, 2, 2, 4`) on `primaryValue` alone (so friends with the exact same primary score share the same displayed `#rank`, while deterministic tiebreakers fix their row order).
4. EACH entry SHALL carry `isViewer: boolean`, with exactly one entry having `isViewer === true`, and the response SHALL include `viewerRank` equal to that entry's `rank`.
5. `GET /leaderboards/friends` SHALL accept `scope` for every metric (default `'all'`). WHEN `metric !== 'coverage'`, THE Leaderboards_Service SHALL ignore `scope` when computing the metric and SHALL return `response.scope = 'all'` and `response.scopeTotal = null`.

### Requirement 4: Global Standing Percentile Pill

**User Story:** As a User, I want to see how my overall ParkHQ exploration compares anonymously against all trackers on the app without exposing anyone's identity publicly.

#### Acceptance Criteria

1. ON every `GET /leaderboards/friends` response, THE Leaderboards_Service SHALL compute `viewerPercentile` live inside the same `REPEATABLE READ READ ONLY` transaction using `computePercentileRank` (`apps/api/src/services/stats/percentile.ts`) over active users (`ACTIVE_USER_SQL`) with at least 1 active completion (`completions` joined to `experiences.active = TRUE`), alongside `viewerCompletionCount`. Known difference: the Stats screen's percentile query (`stats/repo.ts`) does not currently exclude deleted or pending-deletion users, so the two screens can show slightly different values for the same User. This spec does not change the Stats query; aligning it is a separate follow-up.
2. THE `viewerPercentile` value SHALL never be persisted to the database or cached in Redis.
3. WHEN `viewerCompletionCount === 0`, THE App SHALL display an encouraging starter message on the Global_Percentile_Pill (e.g., `"Log your first experience to unlock your global standing"`) rather than `"Top 100%"`. WHEN `viewerCompletionCount >= 1` and `viewerPercentile > 0`, THE App SHALL display `"Ahead of X% of ParkHQ trackers"`, where `X` is `Math.floor(viewerPercentile)` (rounded down, so the text never overstates the standing: `99.6` displays `99%`, and `100%` appears only when `viewerPercentile === 100.0`). A value with `0 < viewerPercentile < 1` floors to `0` and displays as `"Ahead of <1% of ParkHQ trackers"`. WHEN `viewerCompletionCount >= 1` and `viewerPercentile === 0.0`, THE App SHALL display `"You're just getting started"`. THE App SHALL NOT display a `"Top Y%"` form: `viewerPercentile` counts only trackers strictly behind the viewer with ties kept in the denominator, so `100 - X` overstates the viewer's rank when there are ties.

### Requirement 5: Community Experiences Leaderboard

**User Story:** As a User, I want to browse the Top 25 highest-rated Experiences across all of Walt Disney World or filtered by a specific park, Resorts, or category so I can discover community favorites beyond the Home Top 10.

#### Acceptance Criteria

1. THE Leaderboards_Service SHALL expose `GET /leaderboards/community/experiences` (readable without requiring user-specific auth, matching `GET /home/highest-rated`), accepting optional `scope` (`'all' | Park | 'Resorts'`, default `'all'`), `category` (`'all' | ExperienceCategory`, default `'all'`), and `limit` (integer `1..50`, default `25`).
2. THE query SHALL read `aggregate_ratings` joined with `experiences` where `experiences.active = TRUE` and `aggregate_ratings.count_ratings >= 3`, filtered by `scope` (`'all'` → all; `Park` → `e.park = scope`; `'Resorts'` → `e.area_type = 'Resort'`, which includes the resort-representing hotel rows so rated hotels rank alongside resort restaurants and activities, and so `scope = 'Resorts'` with `category = 'Resort'` lists hotels instead of being always empty; this deliberately differs from Friends `coverage`, which keeps `represents_resort_id IS NULL` to match `stats/coverage.ts`) and `category` (`'all'` → all; otherwise `e.category = category`).
3. THE results SHALL be ordered by `mean_x10 DESC, count_ratings DESC, lower(e.name) ASC`, capped at `limit`, with positional `rank` (`1..N`), `experienceId`, `name`, `park`, `land` (nullable), `category`, `value` (`mean_x10 / 10` in `[1.0, 10.0]`), and `count`.
4. THE Leaderboards_Service SHALL cache each `(scope, category, limit)` result in Redis under `community-experiences:v1:<scope>:<category>:<limit>` with a `300`-second TTL. A `redis.get` failure SHALL propagate (`internal_error`); a `redis.set` failure SHALL be logged and still return the fresh DB results; malformed cached JSON SHALL fall through to a fresh DB read and overwrite the cache.
5. THE existing `GET /home/highest-rated` endpoint and `highest-rated:v1` Redis cache SHALL remain unchanged for `HomeScreen`.

### Requirement 6: Community Dishes Leaderboard

**User Story:** As a User, I want to see the highest-rated menu dishes across Disney restaurants or inside a specific park so I can find must-try snacks and entrées rated by multiple guests.

#### Acceptance Criteria

1. THE Leaderboards_Service SHALL expose `GET /leaderboards/community/dishes` (readable without requiring user-specific auth, the same as `GET /leaderboards/community/experiences`) accepting optional `scope` (`'all' | Park | 'Resorts'`, default `'all'`) and `limit` (integer `1..50`, default `25`).
2. THE query SHALL include only `food_items` with `source = 'menu_sync'` linked to an active catalog Experience (`food_items.experience_id IS NOT NULL AND experiences.active = TRUE`), and rated `food_item_logs` (`rating IS NOT NULL`) authored by active users (`ACTIVE_USER_SQL`).
3. TO prevent one User who logs a dish repeatedly from inflating the score or rater threshold, THE query SHALL compute each User's mean rating per `food_item_id` first (`AVG(rating)` per `(food_item_id, user_id)`), include only dishes with `COUNT(DISTINCT user_id) >= 3`, and compute `mean_x10 = ROUND(AVG(user_mean) * 10)::int` (`value = mean_x10 / 10` in `[1.0, 10.0]`).
4. THE results SHALL filter by `scope` on the linked `experiences` row (`'all'` → all; `Park` → `e.park = scope`; `'Resorts'` → `e.area_type = 'Resort'`, the same Community rule as Requirement 5.2), order by `mean_x10 DESC, rater_count DESC, lower(fi.name) ASC`, cap at `limit`, and return `rank` (`1..N`), `foodItemId`, `dishName`, `experienceId`, `restaurantName`, `park`, `land` (nullable), `value`, and `raterCount`.
5. THE Leaderboards_Service SHALL cache each `(scope, limit)` result in Redis under `community-dishes:v1:<scope>:<limit>` with a `300`-second TTL, using the same Redis failure and invalid-payload fallback semantics as Requirement 5.4.

### Requirement 7: Mobile `LeaderboardsScreen` UI and Interactions

**User Story:** As a User, I want a clean, fast, themed Leaderboards hub where I can switch between Friends and Community boards, filter by metric/park/category, and jump straight to a friend's profile, an experience, or a dish on a restaurant menu.

#### Acceptance Criteria

1. THE App SHALL register `Leaderboards` on `RootStackParamList` in `RootNavigator.tsx` accepting optional params `{ initialTab?: 'friends' | 'community' | 'experiences' | 'dishes'; initialMetric?: FriendsLeaderboardMetric; initialCommunityKind?: 'experiences' | 'dishes'; initialScope?: LeaderboardScope }`.
2. THE `LeaderboardsScreen` SHALL display a twilight gradient header with back navigation and a flush three-tab strip (**Friends** | **Experiences** | **Dishes**) with a gold active underline, honoring `initialTab` and `initialCommunityKind` (`'community'` maps to `initialCommunityKind ?? 'experiences'`; default `'friends'`).
3. ON the **Friends** tab, `LeaderboardsScreen` SHALL render:
   - A full-width 5-icon game switcher (`Coverage`, `Pins`, `Visits`, `Food`, `Mickeys`), defaulting to `initialMetric ?? 'coverage'`.
   - A compact utility bar pairing the **Park/Resort** bottom-sheet filter trigger (`All WDW`, `Magic Kingdom`, `EPCOT`, `Hollywood Studios`, `Animal Kingdom`, `Typhoon Lagoon`, `Blizzard Beach`, `Disney Springs`, `Resorts`, shown on `Coverage`) or metric hint with the live `Global_Percentile_Pill`.
   - A stepped Top-3 podium (`LeaderboardPodium`) when `entries.length >= 3` (with `#2`/`#3` friend podium cards directly tappable to open comparison), plus the remaining ranked crew starting at `#4` underneath (`#1–#3` are not duplicated in the list below when the podium renders; viewer entries are highlighted and labelled `"You"`).
   - WHEN `friendCount >= 1` AND the viewer's entry is not among the first 5 entries of `entries` (by array position, not by `rank`), a fixed `"Your rank"` bar SHALL be pinned to the bottom of the Friends tab showing the viewer's `rank`, display name and `primaryValue` (respecting safe-area bottom insets). Otherwise the bar SHALL NOT render.
   - Tapping a friend's podium card or row SHALL call `navigation.navigate('YouAndCrew', { screen: 'FriendProfile', params: { friendId: entry.userId, displayName: entry.displayName, initialSection: 'comparison' } })`, opening the Compare view. Tapping the viewer's own podium card or row SHALL NOT navigate.
   - When `friendCount === 0`, THE App SHALL display the viewer's own card, the `Global_Percentile_Pill`, and an empty-crew prompt with a `"Find Friends"` button navigating to `YouAndCrew` › `FriendsSearch`.
   - Loading, error (with retry), and pull-to-refresh states.
4. ON the **Experiences** and **Dishes** tabs, `LeaderboardsScreen` SHALL render:
   - A single slim filter bar pairing the **Park/Resort** bottom-sheet filter trigger, the **Experience Type** bottom-sheet filter trigger (on Experiences: `All types` first, then each `EXPERIENCE_CATEGORIES` member labelled via `categoryMeta[category].label` so enum values like `Character_Meet` are never shown raw), and a conditional `Reset ×` button when any filter is active.
   - Up to 25 ranked cards featuring a warm-gold **`#1 Top Rated` Hero Spotlight** card for rank `#1`, silver/bronze medal badges for `#2`/`#3`, per-park accent stripes (`parkAccent`), clean inline category/restaurant metadata (no nested badge pills), and gold star ratings with rating/rater counts.
   - Tapping an Experience card SHALL navigate to `ExperienceDetail` (`{ experienceId }`). Tapping a Dish card SHALL navigate to `Menu` (`{ experienceId, focusFoodItemId }`).
   - Loading, empty (`"No rated experiences/dishes match this filter yet"` with quick reset), error (with retry), and pull-to-refresh states.
5. ALL new mobile components SHALL use `makeStyles((t) => ...)` and co-located `*.palette.ts` via `definePalette({ light, dark })` with full accessibility labels and zero raw color literals, passing `themeRetrofit.guard.test.ts`.

### Requirement 8: Navigation Entry Points and Discoverability

**User Story:** As a User, I want clear entry points to Leaderboards from Home, You & Crew, and Search so I can find both my crew standings and community rankings effortlessly.

#### Acceptance Criteria

1. ON `HomeScreen`, tapping `"See All"` (`testID="home-leaderboard-see-all"`) on `"🏆 Highest-Rated Experiences"` SHALL navigate to `Leaderboards` with `{ initialTab: 'community', initialCommunityKind: 'experiences' }` (instead of `Explore › CatalogList`). The Home card itself SHALL continue rendering the Top 10 from `GET /home/highest-rated`.
2. ON `YouAndCrewContent`, a **Crew Leaderboards** card/row SHALL appear in the Crew section and navigate to `Leaderboards` (`{ initialTab: 'friends' }`).
3. ON `HomeSearchBar`, a `tool-leaderboards` shortcut (`title: 'Leaderboards'`, `subtitle: 'Crew rankings & top-rated experiences'`, `breadcrumb: 'Home › Leaderboards'`, `keywords: 'leaderboard leaderboards rankings standings top rated friends crew dishes'`) SHALL navigate to `Leaderboards` (`{ initialTab: 'friends' }`).
4. ON `StatsScreen` (`stats-leaderboards-card`) and **You › Park Stats** on `CollectionScreen` (`collection-stats-leaderboards-button`), **Leaderboards** entry shortcuts SHALL navigate to `Leaderboards` (`{ initialTab: 'friends' }`).
5. WHEN implemented, `docs/features.md` SHALL reflect the shipped `Leaderboards` feature.
