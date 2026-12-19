# Requirements Document

## Introduction

The ParkHQ backend (`apps/api`) has accumulated a wide surface of operationally
important state that is currently visible only through `psql`, `redis-cli`, log scraping, or
re-running CLI scripts by hand: Disney catalog sync outcomes, the Disney egress rate-limiter's
live budget usage, the ThemeParks.wiki entity directory's cache state, the intelligence/
prediction system's forecast accuracy and model internals, the sampling cron's pass-by-pass
health, login lockouts, push notification delivery outcomes, Neon/Upstash free-tier budget
consumption, and basic growth counts. None of this is surfaced anywhere a human can look at it
without SSHing in or writing ad hoc SQL.

This feature adds an **Admin_Panel**: a server-rendered, HTTP-Basic-authenticated set of pages
and actions inside the existing `apps/api` Fastify process, under the `/admin` path prefix. It
is an internal operator tool, not a user-facing feature — there is exactly one operator (the
maintainer) and no multi-tenant admin concept is introduced. The panel is entirely **read-only
visibility** except for a small, explicitly enumerated set of **trigger actions** (manual catalog
sync, manual Pin reconciliation, account unlock, forecast recompute-and-diff) that reuse
existing service entry points rather than introducing new business logic.

Per the repo's hosting constraints (`docs/hosting.md`), the Admin_Panel introduces no new hosted
service, no new always-on process, and no new scheduled background work: it rides along inside
the existing Render web service and only does work in response to an operator's browser request.

## Glossary

- **Admin_Panel**: The server-rendered set of routes under `/admin` introduced by this feature,
  authenticated by HTTP Basic Auth against a single operator credential pair.
- **Operator**: The single trusted individual (the maintainer) who authenticates to the
  Admin_Panel. The Admin_Panel has no concept of multiple distinct admin identities, roles, or
  permissions in v1.
- **Admin_Credentials**: The HTTP Basic username/password pair, read from
  `ADMIN_PANEL_USERNAME` / `ADMIN_PANEL_PASSWORD`, that gates every `/admin` route.
- **Admin_Section**: One top-level page of the Admin_Panel (e.g. "Catalog & Sync",
  "Intelligence & Predictions"). Each Admin_Section is independently listed in this document as
  its own Requirement.
- **Trigger_Action**: A `POST` endpoint under `/admin` that performs a side-effecting operation
  (e.g. "run a sync now") by invoking an existing service function; distinguished from the
  read-only `GET` pages that make up the rest of the Admin_Panel.
- **Catalog_Sync**, **Sync_Run_History**, **Disney_Transport**, **Rate_Limiter**,
  **Request_Budget**, **WAF_Block**, **Auth_Failure**: As defined in the
  `disney-source-resilience` spec; the Admin_Panel surfaces their existing state and outcomes
  without changing their behavior.
- **ThemeParks_Directory**: The existing cached `Enterprise_Id → ThemeParks entity id` map
  (`themeParksDirectory.ts`) built from ThemeParks.wiki and refreshed on a 12-hour TTL.
- **Sampling_Pass**: One execution of `SamplingService.runSamplingPass()`, which polls
  ThemeParks.wiki live/schedule data on a roughly 10-minute cadence (driven by the existing
  external keep-alive cron hitting `POST/HEAD /internal/sampling/run`) and updates the
  intelligence model's rolling state.
- **Sampling_Run_History**: A new persisted record of each Sampling_Pass's outcome, introduced
  by this feature (mirroring the existing `catalog_sync_runs` pattern) because no such record
  exists today — pass outcomes are currently visible only in process logs.
- **Forecast_Accuracy**: The existing recency-weighted mean-absolute-error (MAE) and bias
  tracked per Experience/lead-days bucket (`wait_forecast_accuracies`) and per park/lead-days
  bucket (`forecast_accuracies`), including the shadow Challenger_Model's parallel MAE/bias
  where tracked.
- **Challenger_Model**: The existing shadow wait-time model whose predictions
  (`challenger_wait_minutes`, `challenger_error`) are computed and logged alongside the live
  model's but never served to the App.
- **Derived_Stat_Run**: The existing per-"leg" record (`derived_stat_runs`) of the last successful
  and last failed run of a specific derived-statistics computation (weather sensitivity, ride
  cascades, showtime patterns, etc.), including `consecutive_failures`.
- **Ride_Baseline**: The existing slow-moving (~500-sample memory) expected wait
  (`ride_shapes.baseline_wait_minutes`) that denominates the Crowd_Index for a given
  Experience/day-of-week/hour bucket; `null` until established.
- **Push_Delivery_Log**: A new persisted record of each Expo push send attempt's outcome
  (`ok` / `device_unregistered` / `error`), introduced by this feature because no such record
  exists today — the Notification_Service already classifies every delivery internally but
  only ever logs it.
- **Account_Lockout**: The existing Redis-backed login lockout state (`lockout:{userId}`,
  `locked:{userId}`) described in `auth/lockout.ts`.
- **Database_Size_Snapshot** / **Redis_Command_Budget**: Point-in-time measurements of
  PostgreSQL storage consumption and Upstash Redis daily command usage, read live at request
  time (no new persisted history).
- **Data_Quality_Check**: One named, read-only aggregate query over the catalog or intelligence
  tables that counts rows matching a specific incompleteness or inconsistency condition (e.g.
  active Experiences with no `image_url`).

## Requirements

### Requirement 1: Admin_Panel Authentication

**User Story:** As the Operator, I want every admin page and action gated by a single credential
pair, so that the operational data and trigger actions in the panel are not reachable by anyone
else.

#### Acceptance Criteria

1. WHEN a request targets any path under `/admin`, THE Admin_Panel SHALL require HTTP Basic
   Authentication before executing the route handler or rendering any page content.
2. IF a request to a path under `/admin` carries no `Authorization` header, or an
   `Authorization` header whose scheme is not `Basic`, THEN THE Admin_Panel SHALL respond
   `401` with a `WWW-Authenticate: Basic` header and SHALL NOT execute the route handler.
3. IF a request's decoded Basic Auth username and password do not both exactly match
   `ADMIN_PANEL_USERNAME` and `ADMIN_PANEL_PASSWORD` respectively, THEN THE Admin_Panel SHALL
   respond `401` with a `WWW-Authenticate: Basic` header and SHALL NOT execute the route handler,
   using the same response as Criterion 2 so a wrong-credential attempt and a missing-credential
   request are indistinguishable.
4. THE Admin_Panel SHALL compare the supplied password to `ADMIN_PANEL_PASSWORD` using a
   constant-time comparison so response timing does not reveal how many leading characters
   matched.
5. WHEN `ADMIN_PANEL_USERNAME` or `ADMIN_PANEL_PASSWORD` is missing or empty at startup, THE API
   SHALL fail to start with a configuration error naming the missing variable, consistent with
   every other required secret in `config.ts`.
6. THE Admin_Panel SHALL NOT consult the `sessions` table, the mobile app's session token
   scheme, or any Trip/User role for its own authentication; Admin_Panel access is governed
   solely by Admin_Credentials.
7. THE Admin_Panel's authentication gate SHALL apply uniformly to every `/admin` route, including
   Trigger_Action `POST` routes, so no admin route is reachable without the credential.

### Requirement 2: Admin_Panel Shell and Navigation

**User Story:** As the Operator, I want a single entry point that links to every Admin_Section,
so that I can navigate the panel without memorizing URLs.

#### Acceptance Criteria

1. WHEN an authenticated request targets `GET /admin`, THE Admin_Panel SHALL render an HTML page
   listing a navigation link to every Admin_Section defined by Requirements 3 through 12.
2. THE Admin_Panel SHALL render every page as server-generated HTML with no client-side build
   step, consistent with this feature introducing no new frontend application or JavaScript
   framework dependency.
3. WHEN any Admin_Panel page encounters an unhandled error while rendering, THE Admin_Panel SHALL
   render a generic error page identifying which Admin_Section failed, without leaking a raw
   stack trace or database error detail into the HTML response.
4. THE Admin_Panel SHALL set the HTTP response header `X-Robots-Tag: noindex, nofollow` on every
   `/admin` response so no admin page is ever indexed by a search crawler.

### Requirement 3: Catalog & Disney Sync Visibility

**User Story:** As the Operator, I want to see the catalog's sync history and current cache
staleness, so that I know whether Disney data is current without querying Postgres directly.

#### Acceptance Criteria

1. WHEN an authenticated request targets `GET /admin/catalog`, THE Admin_Panel SHALL display the
   catalog's current cache age (via the existing `CatalogRepo.getCacheAge`) and the 20 most
   recent `catalog_sync_runs` rows ordered by `started_at` descending, including each run's
   `status`, `outcome`, `started_at`, `completed_at`, `error_message`, and `entities_processed`.
2. WHEN the 20 most recent sync runs include at least one `waf_block` or `auth_failure` outcome,
   THE Admin_Panel SHALL visually distinguish that run from a `success` run on the same page.
3. THE Admin_Panel SHALL display the active `AppConfig` values governing Disney sync behavior
   (`CATALOG_SYNC_INTERVAL_MS`, `MENU_FRESHNESS_MS`, the `Request_Budget`, and the
   `Backoff_Policy` parameters) as currently resolved, without exposing the Disney credential
   values themselves.
4. THE Admin_Panel SHALL display the Data_Quality_Check counts: active Experiences with
   `image_url IS NULL`, active Experiences with `latitude IS NULL OR longitude IS NULL`, and
   active Experiences whose `Enterprise_Id` the ThemeParks_Directory cannot resolve to a live
   entity id.
5. WHEN an authenticated request submits `POST /admin/catalog/sync`, THE Admin_Panel SHALL
   invoke the existing `runSync` orchestration exactly as `npm run sync` does, respond
   immediately without waiting for the sync to complete, and the subsequent `catalog_sync_runs`
   history SHALL reflect the triggered run once it starts.
6. IF a `Catalog_Sync` is already in progress (the existing Redis NX coordination lock is held)
   when `POST /admin/catalog/sync` is submitted, THEN THE Admin_Panel SHALL inform the Operator
   that a sync is already running and SHALL NOT start a second concurrent sync.

### Requirement 4: Disney Transport & Rate-Limiter Visibility

**User Story:** As the Operator, I want to see how close the Disney egress is to its rate/
concurrency budget and the ThemeParks_Directory's cache state, so that I can tell whether a
sync problem is Disney-side throttling versus something else.

#### Acceptance Criteria

1. WHEN an authenticated request targets `GET /admin/disney-transport`, THE Admin_Panel SHALL
   display, for each `DisneyTarget` bucket (`sync_gateway`, `web`), the current in-window
   dispatch count against `DISNEY_MAX_RPS` and the current held-concurrency count against
   `DISNEY_MAX_CONCURRENCY`, read live from the Redis-backed Rate_Limiter's counters.
2. THE Admin_Panel SHALL display the ThemeParks_Directory's cache state: whether a map is
   currently built, the number of resolved `Enterprise_Id` entries, and the age of the cached
   map relative to its 12-hour TTL.
3. IF the Redis-backed rate-limiter counters are unreachable (a Redis error), THEN THE
   Admin_Panel SHALL render the page with an explicit "unavailable" indicator for the affected
   section rather than failing the whole page.

### Requirement 5: Intelligence & Crowd-Prediction Accuracy Visibility

**User Story:** As the Operator, I want to see how accurate the crowd/wait predictions actually
are, broken down by park and by lead time, so that I can tell whether the model is working
before a user complains.

#### Acceptance Criteria

1. WHEN an authenticated request targets `GET /admin/intelligence/accuracy`, THE Admin_Panel
   SHALL display the park-level `forecast_accuracies` rows (`park`, `lead_days`, `mae`, `bias`,
   `sample_count`) for every tracked park/lead-days combination.
2. THE Admin_Panel SHALL display the Experience-level `wait_forecast_accuracies` rows
   (`experience_id`, `lead_days`, `mae`, `bias`, `sample_count`), joined to the Experience's
   name, for at least the 50 Experiences with the highest `sample_count`.
3. WHEN a `wait_forecast_accuracies` row carries a non-null `challenger_mae`/`challenger_bias`,
   THE Admin_Panel SHALL display the Challenger_Model's `challenger_mae`, `challenger_bias`, and
   `challenger_sample_count` alongside the live model's values for the same row.
4. WHEN an authenticated request targets `GET /admin/intelligence/accuracy/:experienceId`, THE
   Admin_Panel SHALL display that Experience's forecast-vs-observed history from
   `wait_forecast_logs` (`date`, `hour`, `lead_days`, `predicted_wait_minutes`,
   `observed_wait_minutes`, `error`), ordered most-recent-first.
5. IF an `:experienceId` path parameter does not resolve to an existing Experience, THEN THE
   Admin_Panel SHALL respond `404` with a page stating the Experience was not found.

### Requirement 6: Intelligence Model Internals Visibility

**User Story:** As the Operator, I want to see the model's internal learned state — ride
baselines, crowd index history, weather sensitivities, ride cascades, and showtime patterns —
so that I can sanity-check the model is not learning something absurd.

#### Acceptance Criteria

1. WHEN an authenticated request targets `GET /admin/intelligence/model`, THE Admin_Panel SHALL
   display, per theme park, the current day's `park_crowd_index` row including its `source`
   (`observed` or `seed`) and `sample_count`, and the trailing 14 days of `park_crowd_index`
   history for that park.
2. THE Admin_Panel SHALL display Ride_Baseline coverage: the count of Experiences with an
   established (`non-null`) `baseline_wait_minutes` versus the count still cold-starting
   (`null`), and the bucket density (number of distinct `(day_of_week, hour)` buckets with
   `sample_count > 0`) for at least the 20 Experiences with the most buckets populated.
3. THE Admin_Panel SHALL display the learned `experience_weather_sensitivities` rows
   (`experience_id` joined to name, `condition`, `wait_multiplier`, `sample_count`) for at least
   the 50 rows with the highest `sample_count`.
4. THE Admin_Panel SHALL display the learned `ride_cascades` rows (`down_experience_id` and
   `affected_experience_id` both joined to their Experience names, `wait_delta`,
   `wait_pct_delta`, `baseline_wait`, `sample_count`) for at least the 50 rows with the highest
   `sample_count`.
5. THE Admin_Panel SHALL display the learned `show_time_patterns` rows (`experience_id` joined
   to name, `day_of_week`, `start_minutes` rendered as a clock time, `frequency`,
   `sample_count`).

### Requirement 7: Sampling Pass & Derived-Stats Job Health

**User Story:** As the Operator, I want to see whether the sampling cron and the daily
derived-stats recompute are actually succeeding, so that a silent failure doesn't let the model
go stale for days before I notice.

#### Acceptance Criteria

1. THE API SHALL persist a Sampling_Run_History row at the end of every `Sampling_Pass`
   recording `started_at`, `completed_at`, `outcome` (`success` or `failed`), `error_message`
   (when `failed`), `parks_sampled_count`, `experiences_mapped_count`,
   `wait_samples_recorded_count`, and `unmapped_with_wait_count`.
2. WHEN a `Sampling_Pass` is skipped by the existing debounce/overlap guard
   (`isRunning` already true, or the minimum-interval throttle), THE API SHALL NOT persist a
   Sampling_Run_History row for the skipped invocation, so the history reflects only passes
   that actually executed.
3. WHEN an authenticated request targets `GET /admin/intelligence/sampling`, THE Admin_Panel
   SHALL display the 20 most recent Sampling_Run_History rows ordered by `started_at`
   descending, and the time elapsed since the most recent `success` row.
4. WHEN the most recent Sampling_Run_History row's `outcome` is `failed`, or no `success` row
   exists within the trailing 30 minutes, THE Admin_Panel SHALL visually flag the sampling
   health as degraded on the same page.
5. THE Admin_Panel SHALL display, from the most recent Sampling_Run_History row with a non-empty
   unmapped-entity list, the sample of unmapped ThemeParks.wiki live entities the sampling pass
   detected (name and ThemeParks.wiki id), reusing the data the existing warn-log already
   collects.
6. WHEN an authenticated request targets `GET /admin/intelligence/derived-stats`, THE
   Admin_Panel SHALL display every `derived_stat_runs` row (`leg`, `last_success_at`,
   `last_error_at`, `last_error`, `consecutive_failures`).
7. WHEN a `derived_stat_runs` row's `consecutive_failures` is greater than zero, THE Admin_Panel
   SHALL visually flag that leg as degraded on the same page.

### Requirement 8: Infrastructure Budget Visibility

**User Story:** As the Operator, I want to see how close the app is to Neon's storage cap and
Upstash's daily command cap, so that I have lead time before either hard limit is hit.

#### Acceptance Criteria

1. WHEN an authenticated request targets `GET /admin/infra`, THE Admin_Panel SHALL display the
   current total database size (via `pg_database_size`) and the 10 largest tables by size (via
   `pg_total_relation_size`), each rendered as a human-readable byte size.
2. THE Admin_Panel SHALL display the total database size as a percentage of Neon's free-tier
   0.5 GB cap.
3. THE Admin_Panel SHALL display the Upstash Redis daily command count for the current calendar
   day in UTC, read via Redis `INFO commandstats` (or an equivalent available command-count
   signal), as a percentage of the documented 10,000-commands/day free-tier cap.
4. IF the Redis command-count signal is unavailable from the connected Redis server (e.g. the
   `INFO` command subset is restricted), THEN THE Admin_Panel SHALL render the page with an
   explicit "unavailable" indicator for that section rather than failing the whole page.

### Requirement 9: Authentication & Abuse Visibility

**User Story:** As the Operator, I want to see currently locked-out accounts and be able to
unlock one, so that I can help a legitimately locked-out user without waiting 15 minutes and can
notice an unusual clustering of lockouts.

#### Acceptance Criteria

1. WHEN an authenticated request targets `GET /admin/accounts/lockouts`, THE Admin_Panel SHALL
   display every currently-locked account (every Redis key matching `locked:*`), each joined to
   the owning User's email, along with the key's remaining TTL.
2. WHEN an authenticated request submits `POST /admin/accounts/:userId/unlock`, THE Admin_Panel
   SHALL delete that User's `locked:{userId}` and `lockout:{userId}` Redis keys (mirroring the
   existing `clearOnSuccess` behavior) and SHALL confirm the unlock on the response page.
3. IF `POST /admin/accounts/:userId/unlock` targets a `userId` with no current lockout, THEN THE
   Admin_Panel SHALL respond with a page stating no lockout was found for that account, taking
   no destructive action.

### Requirement 10: Push Notification Delivery Visibility

**User Story:** As the Operator, I want to see recent push delivery outcomes, so that I can
catch an Expo-side delivery problem before users report missing notifications.

#### Acceptance Criteria

1. THE API SHALL persist a Push_Delivery_Log row for every per-token delivery outcome the
   Notification_Service's `sendWithRetry` resolves (`ok`, `device_unregistered`, or `error`),
   recording `occurred_at`, `user_id` (the recipient), `status`, and `notification_kind` (e.g.
   `share_delivered`, `friend_request_received`, `trip_invite_created`).
2. WHEN an authenticated request targets `GET /admin/notifications`, THE Admin_Panel SHALL
   display the 100 most recent Push_Delivery_Log rows ordered by `occurred_at` descending, and
   the count of each `status` value within the trailing 24 hours.
3. WHEN the trailing-24-hour `error` count exceeds the trailing-24-hour `ok` count, THE
   Admin_Panel SHALL visually flag push delivery health as degraded on the same page.
4. Persisting a Push_Delivery_Log row SHALL NOT alter `sendWithRetry`'s existing delivery, retry,
   or token-invalidation behavior; the log write is additive and best-effort — a failure to
   write a Push_Delivery_Log row SHALL NOT prevent or delay the underlying push send.

### Requirement 11: User & Support Lookup

**User Story:** As the Operator, I want to look up a user by email and see a summary of their
account, so that I can answer a support question without writing a one-off SQL query.

#### Acceptance Criteria

1. WHEN an authenticated request targets `GET /admin/users?email=<value>`, THE Admin_Panel SHALL
   look up the User whose `email` case-insensitively equals the submitted value and, when found,
   display their user id, display name, account created-at date, counts of completions, ratings,
   notes, friendships, and Trips (as creator or member), and their active session count.
2. IF no User matches the submitted email, THEN THE Admin_Panel SHALL render a page stating no
   matching account was found, without revealing whether a differently-cased or similar email
   exists.
3. THE Admin_Panel SHALL display, on the same page, a link to that User's current
   `locked:{userId}` status (per Requirement 9) and their most recent 5 `push_registrations`
   rows' `status` values, when any exist.
4. WHEN an authenticated request submits `POST /admin/users/:userId/revoke-sessions`, THE
   Admin_Panel SHALL set `revoked_at = now()` on every one of that User's `sessions` rows where
   `revoked_at IS NULL`, and SHALL confirm the count of sessions revoked on the response page.

### Requirement 12: Pin Collection Diagnostic

**User Story:** As the Operator, I want to see a given user's awarded Pins against the full
catalog, so that I can debug a "why didn't I get this Pin" report without manually joining
tables.

#### Acceptance Criteria

1. WHEN an authenticated request targets `GET /admin/users/:userId/pins`, THE Admin_Panel SHALL
   display, for every Pin in the Series 1 catalog, whether that User has it unlocked
   (`awardedAt`) and claimed (`claimedAt`), reusing the existing `PinRepo.getBoard` projection.
2. WHEN an authenticated request submits `POST /admin/users/:userId/pins/reconcile`, THE
   Admin_Panel SHALL invoke the existing `PinRepo.reconcileAll` (or an equivalent single-user
   reconciliation path) and display the resulting awarded-count on the response page.
3. IF `:userId` does not resolve to an existing User, THEN THE Admin_Panel SHALL respond `404`
   with a page stating the account was not found.
4. WHEN rendering the per-user pin table on `GET /admin/users/:userId/pins`, THE Admin_Panel
   SHALL also display each Pin's description and current progress toward unlock
   (`currentValue / targetValue (percentComplete%)` or a `Complete` indicator when satisfied),
   together with a link to the top-level `/admin/pins` console.

### Requirement 13: Growth & Engagement Counts

**User Story:** As the Operator, I want a basic glance at how many users, trips, and completions
exist and how that has trended, so that I have a sense of the app's growth without a dashboard
tool.

#### Acceptance Criteria

1. WHEN an authenticated request targets `GET /admin/growth`, THE Admin_Panel SHALL display the
   current total counts of `users`, `trips`, `completions`, `ratings`, and `friendships`.
2. THE Admin_Panel SHALL display the count of `users` created and `completions` logged within
   each of the trailing 7 calendar days (UTC), as a simple per-day table.

### Requirement 14: Configuration Visibility

**User Story:** As the Operator, I want to confirm what configuration the running process
actually resolved, so that I can debug a local-vs-cloud environment mismatch without reading
`.env` files by hand.

#### Acceptance Criteria

1. WHEN an authenticated request targets `GET /admin/config`, THE Admin_Panel SHALL display the
   resolved non-secret fields of `AppConfig`: `env`, `server.host`, `server.port`,
   `server.logLevel`, `themeparks.baseUrl`, `disney.syncGateway.baseUrl`,
   `disney.diningMenuBaseUrl`, `disney.requestBudget`, `disney.backoff`,
   `disney.menuFreshnessMs`, `disney.syncIntervalMs`, and `intelligence.crowdSeedDir`.
2. THE Admin_Panel SHALL NOT display `database.url`, `redis.url`, `session.secret`,
   `disney.credentials`, `intelligence.samplingCronSecret`, `pins.reconcileCronSecret`, or the
   Admin_Credentials themselves, on this or any other Admin_Panel page.

### Requirement 15: Photo review queue

**User Story:** As the operator, I want to review reported, hidden, and stuck photos and take moderation actions, so that the app complies with user-generated content policies and app-store rules.

#### Acceptance Criteria

1. WHEN an authenticated request targets `GET /admin/photos`, THE Admin_Panel SHALL list Photos with open reports, Photos in `hidden`, and Photos in `needs_review`, oldest first, accompanied by thumbnail and full-image presigned links, report counts and reasons, uploader display name, and stored vision fields (cross-referencing `photo-uploads` Requirement 18.1–18.3).
2. THE Admin_Panel SHALL display a 14-day history of daily photo usage rollups from `photo_usage_daily` on the same page (cross-referencing `photo-uploads` Requirement 18.8).
3. THE Admin_Panel SHALL expose mutating Trigger_Actions: `POST /admin/photos/:id/approve` (applies to `needs_review` photos), `POST /admin/photos/:id/restore` (applies to `hidden` photos), `POST /admin/photos/:id/remove` (deletes the photo, upholds open reports, increments the uploader's strike count, and renders a removal confirmation showing the strike count and a ban control), `POST /admin/photos/:id/dismiss-reports`, and `POST /admin/photos/:id/ban-uploader` (cross-referencing `photo-uploads` Requirements 18.4–18.6, 18.11).
4. THE Admin_Panel SHALL enforce same-origin on every `POST /admin/photos/*` route via `isSameOriginRequest` (cross-referencing `photo-uploads` Requirement 18.9), rejecting cross-origin requests with `403` and changing no state.
5. WHERE photo storage or photo service is disabled (`PHOTOS_ENABLED=false`), THE Admin_Panel SHALL list the queue without thumbnails, display "Photos are disabled; thumbnails unavailable", allow database writes (`restore`, `remove`, `dismiss-reports`, `ban-uploader`), and refuse `approve` (cross-referencing `photo-uploads` Requirements 18.10, 18.12).

### Requirement 16: Viewer-Local Timestamps

**User Story:** As the Operator, I want every timestamp in the Admin_Panel shown in my own browser's time zone, so that I can read sync, sampling, and delivery times without converting from UTC by hand, while still being able to recover the exact UTC instant.

#### Acceptance Criteria

1. WHEN the Admin_Panel renders an instant (a sync/sampling/derived-stat run time, a push delivery or registration time, an account or pin time, the catalog last-synced time, the directory built-at time, or a photo `Created` time), THE Admin_Panel SHALL emit a `<time>` element whose `datetime` and `title` attributes are the exact ISO-8601 UTC instant and whose visible fallback text is `YYYY-MM-DD HH:MM:SS UTC`.
2. WHEN a page loads in a browser with JavaScript enabled, THE Admin_Panel SHALL rewrite the visible text of every such `<time>` element to that instant in the viewer's browser time zone as `YYYY-MM-DD HH:MM:SS <zone abbreviation>`, using a single inline script from the shared page shell and leaving the `datetime` and `title` attributes unchanged.
3. IF an instant is null, undefined, or empty, THEN THE Admin_Panel SHALL render `-`; IF it is not a valid date, THEN THE Admin_Panel SHALL render the HTML-escaped raw value with no `<time>` element and SHALL NOT throw.
4. THE Admin_Panel SHALL NOT convert calendar-date aggregation buckets (the `Date (UTC)` column of Requirement 13.2 and the `Day (UTC)` column of Requirement 15.2), park-calendar dates, or minute-of-day show times; they SHALL retain their existing semantics and UTC labels.
5. THE Admin_Panel SHALL HTML-escape every value interpolated into the `<time>` element, and the inline script SHALL contain no interpolated data.
6. THE Admin_Panel SHALL display, in the shared page shell, a note that timestamps are shown in the viewer's browser time zone and that hovering reveals the UTC instant.

### Requirement 17: Account deletion visibility (added by the `account-deletion` spec)

**User Story:** As the Operator, I want to see which accounts are pending deletion and that purges are running, so that I can answer a support question and confirm the cron is working. This requirement is additive; the full behavior is in `.kiro/specs/account-deletion/requirements.md` (Requirements 5.7, 9.6, 15.5). Admin-initiated deletion is out of scope there and here.

#### Acceptance Criteria

1. WHEN an authenticated request targets the user lookup of Requirement 11, THE Admin_Panel SHALL show the account's deletion state (`active`, `pending_deletion`, or `purging`) and, for a pending account, the request time and `Scheduled_Purge_At`; the Admin_Panel SHALL continue to show a pending account, which other users cannot see.
2. WHEN an authenticated request targets `GET /admin/growth`, THE Admin_Panel SHALL additionally display the number of accounts currently `pending_deletion`, and the `users` total of Requirement 13.1 SHALL count only `active` accounts and SHALL NOT count the anonymization placeholder identity, if the design uses one.
3. WHEN an authenticated request targets `GET /admin/growth`, THE Admin_Panel SHALL display the count of purge ledger rows completed in each of the trailing 7 calendar days (UTC) and the most recent purge time, read from the non-identifying purge ledger; it SHALL display no user id, email, or name for a purged account.
4. THE Admin_Panel SHALL provide no control that requests, cancels, or accelerates an account deletion.

### Requirement 18: Ticket price diagnostics (added by the `trip-budget` spec)

**User Story:** As the operator, I want to see the health of the Disney ticket price cache and run a safe connectivity check, so that I can decide when to enable fetching without maintaining a price table.

#### Acceptance Criteria

1. WHEN an authenticated request targets `GET /admin/ticket-prices`, THE Admin_Panel SHALL display the `TICKET_PRICES_ENABLED` kill switch state, the `ticket_price_control` row (last attempt, last probe, `blocked_until`, in-progress claim, last status and error), each `ticket_price_sets` row (discount group, number of days, `as_of`, `horizon_date`, `row_count`, `last_error`), the total `ticket_prices` row count, the table size (`pg_total_relation_size('ticket_prices')`), the operator gate text while the kill switch is off, the recorded Terms-of-Use decision and revisit notice, and the resolved non-secret `TICKET_PRICES_*` configuration values.
2. THE page SHALL provide a "Refresh now" action (`POST /admin/ticket-prices/refresh`) that runs one refresh, bypassing only the attempt cooldown and not the kill switch and not `blocked_until`, and returns promptly while the work continues in-process.
3. THE page SHALL provide a "Diagnose" action (`POST /admin/ticket-prices/diagnose`) that makes two outbound calls, plus at most one start-date retry (the token endpoint and one `numDays=1` price call with `startDate=endDate=` today in WDW time), writes nothing to the price cache, works while the kill switch is off, refuses while `blocked_until` is in the future, and displays the HTTP status, bytes and elapsed milliseconds of each call, whether a WAF marker was found, the `startDate` actually sent (the one start-date retry of `trip-budget` Requirement 11.13 is reported as an extra row), the `maxPricingCalendarDate`, and the adult Magic Kingdom 1-day price in cents; THE Admin_Panel SHALL NEVER display, log or return the access token.
4. EVERY mutating action of this requirement SHALL enforce the same-origin check (`isSameOriginRequest`) and respond `403` with no state change on a cross-origin request.
5. THE Admin_Panel SHALL provide no control to type, edit, import or paste a ticket price, and SHALL NOT become a hand-maintained price table.
6. THE Admin_Panel navigation SHALL list the page under "Data Ingestion & External Sync".
7. *(Added at the second `trip-budget` design review; additive.)* THE page SHALL provide a "Block now" action (`POST /admin/ticket-prices/block`, same-origin enforced) that sets `ticket_price_control.blocked_until` immediately with reason `manual`, THE "Diagnose" action SHALL take the same in-progress claim as a refresh and refuse within 60 seconds of the previous diagnose or while a run is in flight, and every `last_error` and block reason SHALL be a closed-set code rendered HTML-escaped.
8. *(Added at the second `trip-budget` design review; additive.)* THE ticket-price routes SHALL be registered by `adminRoutes` only when it receives the optional `ticketPrices` port (`AdminTicketPricesPort`, defined type-only in `services/ticketPrices/adminPort.ts` by `trip-budget` task 8.3 and re-exported from `services/admin/routes.ts`, mirroring `photos?: AdminPhotoPort`), so every existing admin test is unaffected when it is absent.


### Requirement 19: Dining Plan section (added by the `dining-plan-calculator` spec)

**User Story:** As the operator, I want to maintain dining plan prices, restaurant credit rules and default assumptions in the Admin_Panel, so that the Dining Plan calculator stays accurate without a deploy. This requirement is additive; the full behavior is in `.kiro/specs/dining-plan-calculator/requirements.md` (Requirement 18, with Requirements 2.6 and 8.8 to 8.10).

#### Acceptance Criteria

1. THE Dining Plan routes SHALL be registered by `adminRoutes` only when it receives the optional `diningPlan` port (`AdminDiningPlanPort`, mirroring `ticketPrices?` and `photos?`); WHEN the port is supplied, THE Admin_Panel navigation SHALL list "Dining Plan Calculator" (`/admin/dining-plan`) under "Data Ingestion & External Sync", and WHEN it is absent the routes are not registered, the section is not listed, and every existing admin test is unaffected.
2. THE section SHALL provide, behind the existing Basic Auth, the plan price periods (add, edit, delete, with the overlap and range validation of dining-plan-calculator Requirement 2.6), the default assumptions (edit and reset, validated against `diningConfigSchema`), the location rules (search, "needs review" and "seeded and unverified" filters, create, edit including `credit_cost_by_period`, mark verified with a date and note, delete), the coverage counts, and the "Apply seed rules" action with its per-entry result page.
3. EVERY mutating action of this section SHALL be a `POST` that enforces the same-origin check (`isSameOriginRequest`) and responds `403` with no state change on a cross-origin request, SHALL escape every rendered value, SHALL redirect with a flash message on success, and SHALL render a validation or database error as an in-page message without a stack trace; every response SHALL carry `X-Robots-Tag: noindex, nofollow` and `Cache-Control: private, no-store`.
4. THE section's HTML forms SHALL be parsed in a child scope of the admin plugin that accepts `application/x-www-form-urlencoded` bodies, so no other admin route's body parsing changes.
5. A change made in this section SHALL take effect on the next calculation request without a restart, and the section SHALL NOT fetch anything from Disney or ThemeParks.wiki.

### Requirement 20: User feedback section (added by the `in-app-feedback` spec)

**User Story:** As the operator, I want to read, triage and close the bug reports and feedback users send from the app, so that I can act on them without a database client. This requirement is additive; the full behavior is in `.kiro/specs/in-app-feedback/requirements.md` (Requirement 5).

#### Acceptance Criteria

1. THE Feedback routes SHALL be registered by `adminRoutes` only when it receives the optional `feedback` port (`AdminFeedbackPort`, mirroring `diningPlan?`, `ticketPrices?` and `photos?`); WHEN the port is supplied, THE Admin_Panel dashboard section list (`ADMIN_SECTIONS`) SHALL list "User Feedback" (`/admin/feedback`) under "User Operations & Security", and WHEN it is absent the routes are not registered, the section is not listed, and every existing admin test is unaffected.
2. THE section SHALL list submissions newest first, 50 per page, filterable by status (default `new`) and kind, and SHALL provide a detail page with the full message, the optional device info, and the account email only when the user gave contact consent.
3. THE detail page SHALL provide actions to set the status to `new`, `triaged` or `resolved` and to delete a submission, each a `POST` that enforces the same-origin check (`isSameOriginRequest`) and responds `403` with no state change on a cross-origin request.
4. THE section SHALL escape every rendered value, SHALL carry `X-Robots-Tag: noindex, nofollow` and `Cache-Control: private, no-store` on every response, and SHALL parse its forms in a child scope that accepts `application/x-www-form-urlencoded` bodies so no other admin route's body parsing changes.

### Requirement 21: Pins & Achievements Console and Visual Catalogue

**User Story:** As an operator, I want a top-level Pins & Achievements section in the Admin Panel that surfaces catalog coverage, live DB award/claim/showcase metrics, per-pin set-resolution health, global reconciliation, and a read-only embed of the Series 1 visual pin catalogue, so that I can monitor and verify the achievement system end-to-end without editing catalogue artwork.

#### Acceptance Criteria

1. WHEN an authenticated request targets `GET /admin/pins`, THE Admin_Panel SHALL display summary cards for Series 1 catalog totals (by track and tier), active user count (`deletion_state = 'active'`), unlocked and claimed pin award counts, showcase placements, a Named Set Resolution Health table across `PIN_SETS` (`setId`, `kind`, `status` in `'ok' | 'partial' | 'empty'`, `matchedCount`, `expectedCount`, `missingIds`, `sampleNames`, `referencingPinIds`), and a per-pin table combining catalog metadata (`id`, `name`, `track`, `tier`, `criteria`, `description`) and live unlock/claim counts (`unlockedCount`, `claimedCount`), together with a prominent link to `/admin/pins/catalog`.
2. THE Admin_Panel dashboard (`ADMIN_SECTIONS`) AND the top navigation quick-jump menu SHALL list "Pins & Achievements" (`/admin/pins`) under User Operations.
3. WHEN an authenticated, same-origin request submits `POST /admin/pins/reconcile`, THE Admin_Panel SHALL invoke `PinRepo.reconcileAll` across all users (when `pinRepo` is configured) and display the processed user count and newly awarded pin count on the response page, AND WHEN the request is cross-origin it SHALL respond `403` without reconciling, AND WHEN `pinRepo` is absent it SHALL render a graceful disabled notice.
4. WHEN an authenticated request targets `GET /admin/pins/catalog`, THE Admin_Panel SHALL serve the Series 1 visual catalogue (`pin-catalog-mockup.html`) read-only with an injected top navigation bar back to `/admin/pins`, AND SHALL serve its three companion JavaScript assets (`motifs/motif-paths.js`, `pins-v2-transcription.js`, `pin-descriptions.js`) behind Basic Auth under both `/admin/pins/...` and `/admin/pins/catalog/...` with `X-Robots-Tag: noindex, nofollow` and `Cache-Control: private, no-store`, responding `404` gracefully when the catalogue directory or asset is unavailable on disk.

### Requirement 22: User Directory & Enriched User Detail

**User Story:** As the Operator, I want a paginated, searchable directory of all user accounts plus an enriched per-user detail page, so that I can browse recent signups, spot onboarding drop-offs or moderation flags, and support users even when I only know their display name.

#### Acceptance Criteria

1. WHEN an authenticated request targets `GET /admin/users` without a non-empty `email` query parameter, THE Admin_Panel SHALL render a paginated User Directory (50 users per page) listing all non-tombstone accounts (`deletion_state <> 'tombstone'`), supporting partial case-insensitive search (`q`) against `email` and `display_name`, status filtering (`status` in `'all' | 'active' | 'deleting' | 'flagged' | 'dormant'`), and sorting (`sort` in `'newest' | 'last_active' | 'completions'`). Each row SHALL display User (`display_name` and `email` linking to `/admin/users/:userId`), Status badges (lifecycle state, failing-purge flag when `purge_attempts > 0`, photo upload strikes/ban, mickey submission ban, and inline Redis lockout state), Signed Up (`localTime`), Last Active (`localTime` of `MAX(sessions.last_seen_at)`), Onboarding (`completed` | `skipped` | `grandfathered` | `incomplete`), and Activity pulse (completions, food logs, trips).
2. WHEN an authenticated request targets `GET /admin/users?email=<value>` with a non-empty `email` query parameter, THE Admin_Panel SHALL preserve Requirement 11.1 and 17.1 exact case-insensitive email lookup for backwards compatibility and clean tombstone misses, rendering the enriched User Detail card on hit and `"No matching account was found."` on miss without revealing tombstone rows.
3. WHEN an authenticated request targets `GET /admin/users/:userId`, THE Admin_Panel SHALL render the enriched User Detail page for that non-tombstone account (responding `404` with `admin_user_not_found` for unknown, non-UUID, or tombstone accounts), displaying: account metadata (`id`, `email`, `displayName`, `createdAt`, `lastActiveAt`); the read-only Deletion card when `deletionState !== 'active'` (Requirements 17.1, 17.4); Onboarding (`status`, `initialIntent`, `selectedPark`, timestamps); Engagement counts (completions, ratings, notes, food logs, friends, trips, pins unlocked/claimed, non-deleted photos, Hidden Mickeys found/submitted, custom lists across food and experience lists, favorites, active sessions); Moderation & Safety (inline Redis lockout status with attempts and expiry, photo upload strikes and last upheld timestamp, photo upload ban status/reason/timestamp, mickey submission ban status/reason/timestamp, and blocking/blocked-by counts only); up to 5 recent `push_registrations`; and operator actions (Pin Diagnostic link, Lockouts link, and Revoke All Sessions `POST` form).
4. EVERY `/admin/users*` response SHALL set `X-Robots-Tag: noindex, nofollow` and `Cache-Control: private, no-store`, `POST /admin/users/:userId/revoke-sessions` SHALL enforce `isSameOriginRequest` (responding `403` with no state change on cross-origin requests), all user-controlled text SHALL be HTML-escaped, all instants SHALL render via `localTime`, and THE Admin_Panel SHALL NEVER expose secrets, private user content (note text, trip expenses, comments, list contents, un-reported photos), tombstone rows, deletion controls, or bulk/CSV exports.
