# Requirements Document

## Introduction

The Crowd Calendar and Wait-Time Intelligence feature is the shared data foundation that predicts how busy each Walt Disney World park will be on any date and how long any attraction's line will be at any hour. It is both a **user-facing feature** (a browsable crowd calendar with per-park busyness, best-day-to-visit guidance, park hours, and events) and the **prediction service** that the Day Planning feature consumes to optimize a touring plan.

Accuracy is bounded by data, so the design makes the most of free sources. It **factors** a wait into a per-ride intra-day **shape** (a stable `day-of-week × hour` curve) and a per-date **crowd multiplier** (a park's busy/quiet dial). The shape learns fast; the crowd multiplier carries the season/holiday/event effect and is the high-value thing accumulated over time. The crowd forecast for future dates leans on strong free forward signals — most notably Disney's own **Lightning Lane Multi Pass price** (a money-backed demand forecast published months ahead) and **published park hours and event flags** — plus calendar features. The model is optionally seeded once from a free public source and refined continuously by a cron-triggered sampling pass, with recent observations weighted more heavily.

This feature owns data collection, the wait-time model, the crowd index and forecast, the wait-prediction service, and the crowd calendar UI. The Day Planning feature depends on it and consumes `getDaySnapshot()` / `crowdMultiplier()`; it does not reimplement any of this.

## Glossary

- **Wait_Time_Model**: The factored predictor `predicted_wait = ride_shape × crowd_multiplier`, selected from the most specific reliable tier.
- **Ride_Shape**: A per-Experience expected posted standby wait by `(day_of_week, hour)`; the stable, fast-learning factor.
- **Crowd_Index**: A per-Park, per-date busyness value derived from that day's posted waits, stored and used as a **continuous** real number. The 1–10 scale is a **display-only** rounding of it, never the value fed back into any calculation.
- **Crowd_Multiplier**: The continuous factor applied to a Ride_Shape to specialize it to a date, computed from continuous underlying values (the day's average-wait ratio), not from the display-rounded 1–10.
- **Crowd_Forecast**: The predicted Crowd_Index for a future date, from calendar features and Disney's published signals.
- **Schedule_Signal**: Disney's forward-looking per-date data from ThemeParks.wiki `/entity/{park}/schedule` — park hours, Early Entry / Extended Evening / Special Ticketed Event flags, and Lightning Lane Multi Pass price.
- **Sampling_Job**: The cron-triggered pass that records current posted waits and ingests Schedule_Signals into the model.
- **Model_Seed**: A one-time bootstrap of Ride_Shape (and optionally historical Crowd_Index) from a free public source, used only to avoid a cold start.
- **Prediction_Service**: The consumable API — `getDaySnapshot(experienceIds, date, park)` and `crowdMultiplier(park, date)` — used by the Day Planning feature and the Crowd Calendar UI.

## Requirements

### Requirement 1: Wait-Time Model

**User Story:** As a Trip_Member, I want the app to predict a ride's wait at any hour of a future date, so that plans and calendars are built on realistic waits rather than only the current wait.

#### Acceptance Criteria

1. THE System SHALL predict a standby wait for an Experience on a date and hour as its most specific reliable estimate, in posted minutes: (a) a season-resolved direct average `(experience, season, day_of_week, hour)` when its sample count meets a reliability threshold; else (b) `Ride_Shape(experience, day_of_week, hour) × Crowd_Multiplier(park, date)`; else (c) a Park-typical shape × Crowd_Multiplier.
2. THE Ride_Shape store SHALL hold, per Experience, an expected posted wait for each `(day_of_week, hour)` bucket.
3. THE System SHALL model all waits as **posted** waits (consistent with the Live_Service source) and SHALL NOT mix posted and actual waits in one store.
4. THE season-resolved store SHALL be accumulated from the System's own sampling from day one, so it can densify and take precedence over time, even though the Model_Seed provides only the `day_of_week × hour` Ride_Shape.
5. THE Wait_Time_Model SHALL be queryable for a full day of an Experience (all operating hours) with a single bounded lookup suitable for a 2-second optimization budget.

### Requirement 2: Crowd Index and Forecast

**User Story:** As a Trip_Member, I want an accurate per-park busyness level for any date, so that I can pick better days and get better wait predictions.

#### Acceptance Criteria

1. THE System SHALL compute an observed Crowd_Index per Park per date from that day's posted waits across the Park's **standby basket** during core hours (excluding downtime) — see R2.7 for the basket and R2.8 for the per-ride-relative method — retained as a **continuous ratio** where **1.0 = a typical day** for that Park and day-of-week. Values below 1.0 are quieter-than-typical and MUST remain representable. THE `typical` baseline SHALL be **each Park's own** rolling reference (derived from that Park's accumulated `daily_avg_wait`), NOT a single global constant shared across all parks — so the index reflects how busy a day is *for that park*; a shared default MAY be used only as a cold-start seed until a Park accrues its own baseline. THE 1–10 scale is a display-only rounding derived from this ratio (via `displayLevel`); the continuous ratio is what is stored and used in all downstream calculations.
2. THE System SHALL produce a Crowd_Forecast for a future date per Park from features: the Lightning Lane Multi Pass price (Schedule_Signal), park hours length and Extended Evening / Special Ticketed Event flags, month, week-of-year, day-of-week, proximity to US public holidays, a **rule-computed seasonal prior** (holidays and Easter derived by algorithm per year — never hardcoded dates — with Easter-anchored spring, summer, winter, and Thanksgiving windows), and — once accumulated — the recency-weighted observed Crowd_Index for prior comparable dates.
5. THE seasonal prior SHALL be a weak feature relative to the Schedule_Signal within Disney's publication window (where LL price and park hours already reflect real break-driven demand); it SHALL primarily serve dates beyond that window, alongside year-over-year observed history.
   Amended by R21: implemented by R21.4 (inside the window, i.e. when the target date has a Multi Pass price, the prior is applied as `prior ^ 0.5`).
3. THE Crowd_Forecast SHALL be usable with zero observed history (day one) from the Schedule_Signal and calendar features alone, and SHALL improve as observed Crowd_Index accumulates.
4. THE Crowd_Multiplier for a date SHALL be computed from **continuous** values — the ratio of the forecast day's expected level to the Park's typical level for that day-of-week (i.e., the underlying average-wait ratio), never the display-rounded 1–10 integer — and SHALL fall back to a neutral multiplier of 1.0 when neither forecast nor history is available.
5. THE predicted wait SHALL be a continuous minute value; the 1–10 Crowd_Index granularity SHALL never quantize a wait prediction, and increasing the display granularity SHALL NOT be treated as a way to improve prediction accuracy.
6. ALL internal crowd values — the observed Crowd_Index, the Crowd_Forecast, and the calibration bias correction — SHALL use the **same continuous ratio scale (1.0 = typical)**, NOT the 1–10 display scale. The Crowd_Forecast SHALL be clamped to a ratio band (default `[0.4, 3.0]`) and SHALL NOT be floored at 1.0, so quieter-than-typical days are forecastable. Conversion to 1–10 occurs only at display time via `displayLevel`; no calculation consumes `displayLevel`'s output.

7. THE observed Crowd_Index SHALL be computed only from Experiences that expose a posted **standby** queue in the Live_Service feed for the pass (the Park's **standby basket**). Experiences with no standby queue — shows (which use showtimes), table- and quick-service dining, parades, and walkthrough / meet experiences without a posted standby line — SHALL be excluded from the Crowd_Index so that structurally-zero, non-queue entries can neither dilute the index nor compress its dynamic range. A ride that is operating at a walk-on **0-minute** standby IS part of the basket (a genuine low-crowd signal); exclusion is by **absence of a standby queue**, NOT by a zero value.

8. THE observed Crowd_Index SHALL be a **per-ride-relative** aggregate: the (recency-weighted) mean across the standby basket of each ride's observed standby wait divided by that ride's **own expected wait** for the same `(day_of_week, hour)` (its Ride_Shape), so that neither the wide range of absolute waits between rides nor changes in *which* rides happen to be operating biases the index. On this scale **1.0 = every ride at its typical level for the time**; above 1.0 is busier-than-typical, below is quieter. A ride whose expected baseline is not yet established (Ride_Shape sample count below `CROWD_INDEX_MIN_SHAPE_SAMPLES`, default `5`, or an expected ≤ 0) SHALL be excluded from the ratio until it has one, so an unlearned ride cannot swing the index. THE per-Park `daily_avg_wait` MAY still be retained as an informational signal but SHALL NOT be the index numerator.

9. THE Crowd_Forecast's historical comparable feature SHALL select prior observed/seed dates by **calendar proximity to the target date** — dates falling within a bounded day-of-year window across the available years (default `COMPARABLE_DAY_WINDOW = ±7` days, wrapping across the year boundary), preferring the same day-of-week where enough samples exist — and SHALL NOT be a flat average over every date that merely shares the target's month and day-of-week. Month-and-day-of-week averaging collapses intra-month variation (holiday weeks, festival periods, specific busy weeks) into the monthly mean, so a genuinely busy date — e.g. Christmas week, which the seed correctly records at level 7–8 — gets diluted by that month's quiet early days and mispredicted as low (the observed "everything reads green" symptom). Calendar-proximity selection SHALL compare like-to-like (other years' Christmas week) so the elevated level surfaces in the Crowd_Forecast and, after `displayLevel`, on the calendar.

### Requirement 3: Data Collection and Schedule Ingestion

**User Story:** As an App Developer, I want the model to stay current on free infrastructure, so that accuracy improves over time without recurring cost or an always-on worker.

#### Acceptance Criteria

1. THE System SHALL expose a single authenticated Sampling_Job endpoint that, when invoked, (a) reads current posted waits for all catalog Experiences via the existing Live_Service and (b) ingests Schedule_Signals (park hours, event flags, Lightning Lane Multi Pass price) from ThemeParks.wiki `/entity/{park}/schedule` for the forward window.
2. THE Sampling_Job SHALL be triggerable by an external scheduler — reusing the deployment's existing keep-alive cron by pointing it at the Sampling_Job endpoint — and SHALL NOT require an always-on background worker process or a separate in-process timer.
3. THE data collection SHALL be independent of app usage: it is driven solely by the scheduled Sampling_Job and SHALL NOT depend on any user opening the app or on user-initiated reads.
4. THE Sampling_Job SHALL be invoked at a regular sub-hourly cadence across the parks' full operating window — from before Early Entry through after Extended Evening close — so that the intra-day Ride_Shape and the daily Crowd_Index are captured. The deployment's existing keep-alive runs every ~10 minutes, which comfortably exceeds the needed resolution; the System SHALL sample on each pass (multiple samples per hour simply strengthen that hour's bucket) while Schedule_Signal refresh MAY occur at most once per day (or when stale).
5. WHEN recording a sample, THE System SHALL update the affected Ride_Shape and season-resolved bucket for that `(day_of_week, hour)` via a per-pass recency-weighted (EMA / capped-count) update so recent observations dominate. THE **day's Crowd_Index is a per-day aggregate**, NOT a per-slice EMA: it SHALL be derived from that day's operating-hour samples (a running daily average over core hours, normalized to the ratio scale of R2.1), finalized once the day's samples exist. THE System SHALL record a wait sample for an Experience **if and only if** it is operating AND the Live_Service feed exposes a **standby queue** for it (a numeric standby wait is posted) — a walk-on **0-minute** standby counts and SHALL be recorded (it is real low-crowd signal). Experiences with **no standby queue** (shows, dining, parades, walkthrough / meet without a posted standby line) SHALL NOT produce a wait sample, and closed / down reads SHALL NOT be recorded as wait values (they MAY inform downtime metadata). This keeps structurally-zero, non-queue rows out of both the aggregates (R2.7) and the raw `wait_samples` store, which also bounds `wait_samples` growth (R3.6 / R8.3).
6. THE System's stored size SHALL be bounded: Ride_Shape, season-resolved, and Crowd_Index stores are fixed-shape aggregates; Schedule_Signals are keyed by park and date; any raw sample retention SHALL be pruned to a bounded recent window.
7. IF a per-park Live_Service or schedule fetch fails during a pass, THE System SHALL skip that park for the pass, log it, and still update the others.
8. IF individual passes or an entire day are missed, THE System SHALL degrade gracefully: existing aggregates are retained unchanged and only the missing time-slices are absent; no prior data is lost.
9. THE Sampling_Job endpoint SHALL be idempotent and self-throttling: it records a wait sample at most once per configured interval and refreshes Schedule_Signals at most once per day, so the existing keep-alive cron may invoke it at that cron's own (possibly higher) frequency without over-sampling or added cost.
10. THE Sampling_Job endpoint SHALL acknowledge the trigger promptly (return within a small fixed bound, e.g., `202 Accepted`) and execute the pass asynchronously within the same process, so a slow upstream never delays, times out, or fails the calling cron. A pass in progress SHALL prevent a concurrent pass (overlap guard), each pass SHALL be bounded by the Live_Service deadline, and errors SHALL be handled and logged internally rather than surfaced to the caller.
11. THE Sampling_Job SHALL NOT wait longer than `WEATHER_STEP_TIMEOUT_MS` (`10000` ms) for the R10.1 weather observation before sampling waits. IF the weather fetch has not settled by then, THEN THE pass SHALL log a warning, sample every park without that pass's observation, and record its outcome as if weather had failed (a weather problem alone SHALL NOT make the pass `failed`); a late result or rejection SHALL NOT affect the pass. A trigger skipped by the R3.10 overlap guard SHALL be logged at `warn` with the start time of the pass still running, because it writes no `sampling_runs` row. Background (measured on Neon, Nov 6-Dec 22 2026): one pass per day waited on Open-Meteo's 429 `Retry-After` from 07:00 ET until the 00:00 UTC quota reset, the overlap guard skipped every tick behind it, and most days kept 5-8 sampled hours instead of 17-19, so about a third of `wait_forecast_log` rows were scored.

### Requirement 4: Prediction Service (consumed by Day Planning)

**User Story:** As the Day Planning feature, I want a single service that returns a day's predicted waits and a date's crowd multiplier, so that the optimizer does not reimplement the model.

#### Acceptance Criteria

1. THE Prediction_Service SHALL expose `getDaySnapshot(experienceIds, date, park)` returning a per-Experience, per-hour predicted posted wait for the date's operating hours, selecting the tier per Requirement 1.
2. THE Prediction_Service SHALL expose `crowdMultiplier(park, date)` per Requirement 2.
3. WHEN the date is the current or next WDW calendar day, THE Prediction_Service SHALL correct the day's Crowd_Multiplier from observed-versus-expected live waits (via the Live_Service) and apply it to the remaining hours, rather than using only the instantaneous live value.
4. THE Prediction_Service SHALL treat Live_Service calls as best-effort within the Live_Service's existing deadline and SHALL fall back to the model and Standard Operating Hours (default 9 AM–9 PM local) on timeout or failure.
5. WHEN the requested date is the current WDW calendar day, THE Prediction_Service (`getDaySnapshot`) SHALL, for each Experience, additionally substitute a fresh (non-stale per the existing `Live_Cache` freshness budget), `Operating`, numeric live standby wait (from `Live_Service`) for `predictedWaitMinutes` in ONLY the `waits[]` bucket matching the current WDW hour, leaving every other hour's value exactly as R4.1–R4.4 would already produce. This exists because the R4.3 park-wide correction alone cannot reflect one specific ride running hot (or cold) while the park-wide average does not — a single ride's own live reading is strictly more specific than a park-wide multiplier for the hour that is actually happening right now. Absence of a live reading, a stale/non-operating/non-numeric result, or a Live_Service failure SHALL fall back to the model value for that hour (best-effort, same convention as R4.4); omitting the Live_Service dependency entirely SHALL reproduce the exact prior (pre-substitution) snapshot.

### Requirement 5: Model Seeding

**User Story:** As an App Developer, I want the model useful on day one, so that predictions are reasonable before the app has collected its own history.

#### Acceptance Criteria

1. THE System SHALL provide a one-time, developer-run Model_Seed that populates the Ride_Shape store per Experience from a free public source (RopeDrop `/api/analysis/ride`), mapping each Experience via the existing ThemeParks directory resolver (Enterprise_Id → ThemeParks entity GUID == the source's entity id).
2. THE Model_Seed MAY additionally seed historical Crowd_Index from a free date-resolved source when available.
3. THE Model_Seed SHALL be optional: WHEN no seed is available, THE System SHALL start from Park-typical shapes and a Schedule_Signal + calendar Crowd_Forecast, and refine from its own sampling.
4. THE Model_Seed SHALL identify the app via a User-Agent and record source attribution; it SHALL NOT be part of any request path.

### Requirement 6: Crowd Calendar UI

**User Story:** As a Trip_Member, I want to browse how busy each park is by date, so that I can choose the best days to visit.

#### Acceptance Criteria

1. THE App SHALL provide a Crowd Calendar screen showing a month view with each date's forecast Crowd_Index per Park (or a resort rollup), on a 1–10 scale.
2. THE Crowd Calendar SHALL provide a day-detail view showing per-Park Crowd_Index (comparing all 4 Walt Disney World theme parks for the selected date), expected average standby wait minutes, park hours, Early Entry / Extended Evening / Special Ticketed Event flags, the Lightning Lane Multi Pass price, and any known festival window.
3. THE Crowd Calendar SHALL recommend the least-busy Park for a given date and highlight the least-busy days within a date range.
4. WHERE an observed Crowd_Index exists for a past date, THE Crowd Calendar SHALL show predicted-versus-actual for transparency.
5. THE Crowd Calendar reads SHALL be served by an authenticated endpoint backed by the Prediction_Service and the Crowd_Index/Schedule_Signal stores.
6. WHEN the selected date is the current calendar day and live wait samples exist, THE Crowd Calendar day-detail SHALL surface in-progress tracking comparing the forecast against the current observed crowd index.

### Requirement 7: Forecast Accuracy and Calibration

**User Story:** As an App Developer, I want to measure how close our crowd forecasts were to reality and correct for systematic error, so that the forecast improves over time instead of only accumulating data.

#### Acceptance Criteria

1. THE System SHALL capture a frozen Crowd_Forecast snapshot for each upcoming date at defined lead times (e.g., 30/14/7/1 days out), stored with the timestamp it was made, so accuracy is measured against the forecast as it was actually issued — never a value recomputed with hindsight.
2. WHEN a date has closed and its observed Crowd_Index is finalized, THE System SHALL reconcile each captured forecast for that date against the observed index and record the signed error.
3. THE System SHALL maintain a recency-weighted accuracy summary per Park and lead time — at least mean absolute error and mean bias.
4. THE System SHALL apply the measured systematic bias as a correction to future Crowd_Forecasts, in continuous ratio-scale units and bounded so the corrected forecast stays within the ratio band (R2.6), closing the calibration loop.
   Amended by R21: only a tally measured on the running crowd model version is applied (R21.7); a tally from an earlier version restarts from its first current-version sample (R21.8).
5. THE Crowd Calendar SHALL surface forecast accuracy (e.g., recent mean absolute error) and, for a past date, the originally-captured forecast versus the actual — not a recomputed forecast.
6. THE forecast-log storage SHALL be bounded, pruned after reconciliation beyond a retention window.
7. THE measured bias correction of R7.4 SHALL apply to the **Crowd_Forecast as published and scored**, and SHALL NOT propagate into the wait-prediction tiers of R1.1, until wait-side accuracy is measurable per R18.

   **Scope, precisely.** The correction is applied by exactly two consumers, which MUST see the same number so that published accuracy describes the forecast a user was actually shown (R7.1): the Crowd Calendar's displayed `forecastIndex`, and the frozen capture of R7.1. The uncalibrated model output SHALL be what feeds `getDaySnapshot`, `getWaitInsights`, and the `Crowd_Multiplier` exposed to the Day Planning feature.

   **Why the asymmetry is deliberate and not an inconsistency.** The bias is measured against the observed Crowd_Index — a park-level ratio — and is large relative to its own metric: Magic Kingdom's `+0.236` and Animal Kingdom's `−0.203` account for roughly 90% of each park's crowd MAE, so correcting the calendar is a measured, high-confidence win. Propagating that same `0.236` through the Crowd_Multiplier, however, shifts every Magic Kingdom wait prediction by about 24% — on the order of 11 minutes for a 45-minute headliner, which **exceeds the wait model's own measured MAE of ~10 minutes on those rides**. No evidence exists that a crowd-index-derived correction improves wait predictions, and the available evidence points the other way: a holdout test found the day-to-day component of the index carried no usable wait signal at all (de-meaning it raised wait MAE from `5.87` to `6.52` minutes). Applying an unvalidated correction whose magnitude exceeds the target metric's error is not a calibration; it is a coin flip.

   THE asymmetry SHALL be revisited once R18's wait-forecast log can score both variants, and SHALL NOT be "tidied up" into a single path before then. A future change that unifies them without wait-side evidence reintroduces this risk silently, which is why the scope is stated as a requirement rather than left as a code comment.

8. WHERE R18's wait-forecast log can score both variants, THE System MAY compute a second, independent shadow challenger that applies the measured Crowd_Forecast bias (R7.4) to the wait-prediction path via `crowdMultiplier`, written to the SAME `challenger_wait_minutes` column. This second challenger is NOT permitted when a Step-3A (R18.10) challenger is already active for that `(experience_id, lead_days)` — the two challengers SHALL NOT be combined or allowed to overwrite one another silently. This challenger SHALL NOT be promoted without a logged MAE comparison per R18.6, and R7.7's prohibition on propagating crowd bias into the served wait path remains in force until such a promotion. Amended by R20: "a Step-3A challenger is already active" means Step 3A is eligible for that `(experience_id, lead_days)` under R20.6, whether it is served (R20.1) or written in shadow (R18.10).

### Requirement 8: Hosting and Cost Constraints

**User Story:** As an App Developer, I want this to run within the project's free-tier hosting, so that it adds no recurring cost.

#### Acceptance Criteria

1. THE feature SHALL NOT introduce an always-on background worker; all collection is driven by the existing external cron hitting the Sampling_Job endpoint.
2. THE feature SHALL keep Redis usage within the project's existing patterns and SHALL NOT rely on continuous queue polling.
3. THE stored data SHALL fit comfortably within the project's Postgres free-tier budget and SHALL be bounded over time per Requirement 3.6.

### Requirement 9: Additional Ride Signals

**User Story:** As a Trip_Member, I want the app to capture Lightning Lane, single-rider, virtual-queue, show, and reliability data, so that predictions and plans handle each ride type correctly rather than assuming every attraction has a standby line.

#### Acceptance Criteria

1. THE Sampling_Job SHALL capture, per Experience, from the Live_Service feed: single-rider wait (when present), Lightning Lane return time and availability, virtual-queue / boarding-group status, current operating status, and showtimes (for show-type experiences).
2. THE System SHALL maintain rolling per-Experience signals: `has_single_rider`, `uses_virtual_queue`, a downtime/reliability rate, and the typical Lightning Lane sell-out hour, updated recency-weighted.
3. THE Sampling_Job SHALL capture per-Experience, per-date signals from the schedule feed: the individual Lightning Lane price and availability, and (for shows) the day's showtimes.
4. THE Ride_Shape model SHALL additionally track a single-rider wait shape for Experiences that offer single-rider.
5. THE Prediction_Service snapshot SHALL expose these per-Experience signals (standby wait, single-rider wait, virtual-queue status, showtimes, Lightning Lane info) so consumers can model each experience type correctly.
6. THE Crowd Calendar day-detail SHALL surface per-ride reliability, typical Lightning Lane sell-out timing, and showtimes where available.
7. Weather signals SHALL be captured and applied to near-term predictions per Requirement 10.
8. All added stores SHALL remain bounded per Requirement 3.6 (fixed-shape aggregates and per-date rows pruned to a retention window).

### Requirement 10: Weather Integration

**User Story:** As a Trip_Member, I want near-term wait predictions to account for the weather, so that a rainy or scorching day's effect on lines is reflected in my plan and the crowd calendar.

#### Acceptance Criteria

1. THE Sampling_Job SHALL capture observed weather for the Walt Disney World location each pass from a free, keyless source (Open-Meteo): temperature, precipitation, and a coarse condition (e.g., clear / cloudy / rain), keyed by time. The fetch SHALL be one location per pass, not per Experience.
2. THE System SHALL maintain a per-Experience weather sensitivity — a relative wait adjustment by condition versus a clear-sky baseline — learned recency-weighted from observed weather-versus-wait, acknowledging that outdoor and indoor Experiences may react oppositely.
3. WHEN a date falls within the weather forecast horizon (~up to 14 days), THE Prediction_Service SHALL apply the per-Experience weather adjustment to predicted waits using the forecast; beyond the horizon, no weather adjustment SHALL be applied (weather cannot inform far-future planning).
4. THE weather forecast SHALL be refreshed at most once per day; the weather adjustment SHALL be bounded so a single condition cannot distort a prediction beyond a sane limit.
5. THE Crowd Calendar day-detail SHALL surface the forecast weather (temperature, condition, and precipitation) for near-term dates within the weather forecast horizon.
6. THE weather stores SHALL remain bounded per Requirement 3.6.

### Requirement 11: Derived Statistics and Cross-Ride Effects

**User Story:** As a Trip_Member, I want richer touring insights — how variable a ride's wait is, how fast it fills after open, when a park peaks, and how ride breakdowns or shows shift waits — so that I can time my day well and trust the app's guidance.

#### Acceptance Criteria

1. THE System SHALL maintain, per Experience and `(day_of_week, hour)` bucket, dispersion statistics beyond the mean: a standard deviation / coefficient of variation and representative percentiles (at least p50 and p90), plus a per-bucket downtime rate.
2. THE System SHALL derive read-time insights from the Ride_Shape without extra storage: each Experience's best and worst hours, its morning escalation (rope-drop value — how quickly the wait climbs after open), and each Park's peak window.
3. THE System SHALL learn an event-window wait impact: the relative change in an Experience's wait during nearby entertainment windows (fireworks, parades, shows) versus its baseline, derived from captured showtimes and waits.
4. THE System SHALL learn cascade effects: when an Experience is down, the average wait change on other Experiences in the same Park, with sample counts. Cascade and event-impact recomputation MAY run at a reduced cadence (e.g., once daily) given cost.
5. THE Prediction_Service and read API SHALL expose these statistics, and the app SHALL surface them (per-ride volatility, reliability, best-hour and rope-drop value; per-park peak windows; event and cascade insights).
6. WHERE sufficient data exists, the Prediction_Service MAY apply bounded event-window and cascade adjustments to same-day predictions.
7. All derived stores SHALL remain bounded per Requirement 3.6.
8. THE "When to ride" wait-insights surface SHALL be date-contextual — defaulting to the most relevant date (today when in-park, else the user's upcoming trip date, else the typical day-of-week pattern) and allowing the user to switch among them — and SHALL NOT default to an arbitrary fixed date.
9. THE wait-insights surface SHALL lead with an actionable best-time-to-ride recommendation, present decision helpers comparing standby versus Lightning Lane (estimated time saved vs. price) and single-rider (estimated time saved), and offer to add the Experience to a Trip's Schedule at its recommended time.
10. THE wait-insights surface MAY offer a wait-drop alert (notify when the predicted/live wait falls below a threshold), reusing the app's existing notification mechanism where available.
11. THE best-time-to-ride recommendation SHALL scale its certainty to the underlying data confidence (bucket sample count and wait volatility): a definitive, prescriptive verdict when confidence is high (e.g., "Ride after 8 PM"), graded hedging ("usually" / "typically") when moderate, and a soft, observational pattern statement when low (e.g., "Evenings are usually calmer"). It SHALL always give the best available guidance and SHALL hedge the confidence of the *claim* without disparaging the app — no doubt-inducing or apologetic copy (e.g., "still learning", "not enough data"); a low-confidence state MAY show a small neutral "early estimate" indicator. THE forecast chart SHALL remain visible as evidence at every confidence level, carrying any genuine uncertainty rather than the headline.

### Requirement 12: Historical Showtime Patterns and Typical Showtimes

**User Story:** As a Trip_Member planning far in advance, I want the app to predict typical showtimes for shows and parades when future schedule feeds are not yet published, so that touring plans can slot shows accurately rather than falling back to standby wait queues.

#### Acceptance Criteria

1. THE System SHALL maintain a `show_time_patterns` store containing derived typical showtimes by `(experience_id, day_of_week, start_minutes)` where `day_of_week` uses the 0–6 ET-derived convention (`0 = Sunday`, `6 = Saturday`), `start_minutes` is minutes from midnight ET, and records `frequency` (proportion of observed matching dates that ran this showtime) and `sample_count`.
2. THE `derivedStatsService.runDailyRecompute` process SHALL recompute `show_time_patterns` across a trailing 180-day window (`SHOWTIME_PATTERN_WINDOW_DAYS = 180`) from `experience_daily_signals.showtimes` (which stores raw upstream showtime objects), normalizing entries to canonical UTC ISO instants via `normalizeShowtimeEntries`, with a strict division of responsibility between two distinct gates:
   - **Group Gate:** An `(experience_id, day_of_week)` group SHALL be evaluated if and only if `totalObservedDates >= SHOWTIME_PATTERN_MIN_SAMPLES` (default 2), where `totalObservedDates` is the count of distinct observed calendar dates with non-empty showtimes for that experience on that day of week; groups with fewer observed dates SHALL emit no patterns.
   - **Slot Gate:** Within a qualifying group, a candidate 5-minute showtime bucket SHALL be emitted as a typical showtime slot if and only if `frequency >= SHOWTIME_PATTERN_MIN_FREQUENCY` (default 0.50), where `frequency = sample_count / totalObservedDates` and `sample_count` is the number of observed dates on which that showtime occurred.
   - **Explicit Gate Isolation:** THE System SHALL NOT apply `SHOWTIME_PATTERN_MIN_SAMPLES` per-slot, as doing so when `totalObservedDates === SHOWTIME_PATTERN_MIN_SAMPLES` forces frequency to 1.0 and discards legitimate performances that appeared with frequency >= 0.50. The emitted pattern record SHALL retain `sample_count` as descriptive evidence.
3. WHERE no per-date schedule signal showtimes exist for an Experience on a requested date (e.g. far-future dates), THE `Prediction_Service` (`getDaySnapshot` and `getCrowdCalendarDay`) SHALL populate `showtimes` from `show_time_patterns` and SHALL set `showtimesAreTypical: true` on the `WaitSnapshot`.
4. WHERE per-date schedule feed showtimes DO exist for an Experience on the requested date (stored as raw upstream objects in `experience_daily_signals.showtimes`), THE `Prediction_Service` (`getDaySnapshot` and `getCrowdCalendarDay`) SHALL normalize them to canonical UTC ISO instants via `normalizeShowtimeEntries` (never producing `"[object Object]"`), they SHALL take precedence over derived patterns, and `showtimesAreTypical` SHALL NOT be set (or set to `false`). Unparseable entries SHALL increment a skipped counter and log at `warn` severity.
5. All showtime pattern stores SHALL remain bounded per Requirement 3.6.
6. THE System SHALL accumulate per-date showtimes in `experience_daily_signals.showtimes` across sampling passes by merging each pass's observed showtimes with existing stored showtimes for that date (deduplicated by start time and sorted ascending), rather than overwriting the entire array, ensuring earlier performances do not erode as the upstream live feed drops elapsed performances throughout the park day.
7. All readers and consumers of `experience_daily_signals.showtimes` (including `predictionService.getDaySnapshot`, `predictionService.getCrowdCalendarDay`, and `derivedStatsService.recomputeShowtimePatterns` / `deriveShowTimePatterns`) SHALL normalize showtime entries to canonical UTC ISO instants through the shared `normalizeShowtimeEntries` helper, never emitting `"[object Object]"`, and SHALL log warnings at `warn` severity when unparseable entries are skipped.


### Requirement 13: Daily Recompute Leg Isolation and Outcome Recording

**User Story:** As an App Developer, I want each leg of the daily derived stats recompute to isolate failures, record its outcome in a bounded store, and accurately report whether any leg failed, so that recompute health is visible without relying only on aging logs.

#### Acceptance Criteria

1. THE `derivedStatsService.runDailyRecompute` process SHALL execute all daily recompute legs (`reconcileForecasts`, `captureForecasts`, `learnWeatherSensitivities`, `recomputePercentiles`, `recomputeShowtimePatterns`, `pruneWeatherObservations`, and — added by R17 and R18 — `archiveWaitSamples`, `pruneWaitArchive`, `pruneCrowdForecastLog`, `reconcileWaitForecasts`, `captureWaitForecasts`, `pruneWaitForecastLog`) with per-leg error isolation, so that a failure in one leg does NOT stop or abort the remaining legs. THE leg list is extensible: any leg added by a later requirement inherits the same isolation and outcome-recording obligations, and the store of R13.2 stays bounded at one row per leg regardless of how many legs exist.
2. THE System SHALL maintain a `derived_stat_runs` store bounded at one row per leg, storing `leg` (PK), `last_success_at`, `last_error_at`, `last_error` (truncated to 500 characters), and `consecutive_failures` (non-negative integer).
3. WHEN a leg completes successfully, THE System SHALL record `last_success_at = now()`, reset `consecutive_failures = 0`, clear `last_error = NULL`, and preserve any existing `last_error_at`.
4. WHEN a leg fails, THE System SHALL record `last_error_at = now()`, increment `consecutive_failures`, truncate the error message to at most 500 characters into `last_error`, and preserve any existing `last_success_at`.
5. IF recording a leg's outcome fails, THE System SHALL log the error and swallow it, ensuring outcome-recording errors never fail the recompute run itself.
6. THE `derivedStatsService.runDailyRecompute` SHALL log a structured summary naming which legs succeeded and which failed, logged at `warn` severity when one or more legs failed, and logged at `info` severity ONLY when all legs succeeded — it SHALL NOT report overall success when any leg failed.


### Requirement 14: Stable Crowd-Index Baseline

**User Story:** As an App Developer, I want the observed Crowd_Index measured against a stable per-ride baseline rather than the fast-moving Ride_Shape, so that the index means the same thing in December as it does in August and can therefore carry real seasonal signal into the Crowd_Forecast.

#### Acceptance Criteria

1. THE per-ride `expected` denominator of the observed Crowd_Index (R2.8) SHALL be a **Ride_Baseline** — a slow-moving per-`(experience_id, day_of_week, hour)` expected posted wait — and SHALL NOT be `ride_shapes.avg_wait_minutes`. The Ride_Shape is recency-weighted toward the same observations that form the index's numerator, so dividing by it makes the ratio self-referential: the index measures the decay of its own denominator rather than the day's busyness.
2. THE self-referential form SHALL be treated as a defect with measured evidence, not a tuning preference: over the two sampling windows Aug 11–18 → Aug 19–25 the observed index rose in **all four** parks (Magic Kingdom `0.819 → 0.909`, Hollywood Studios `0.855 → 0.933`, EPCOT `0.858 → 0.903`, Animal Kingdom `0.881 → 0.901`) while the raw mean posted wait across the same samples **fell** (`23.85 → 23.25` minutes). A correct index MUST NOT move opposite to the waits it summarizes.
3. THE Ride_Baseline SHALL be **established once and then frozen** until deliberately re-anchored (R14.9). It SHALL NOT be maintained as a recency-weighted average of incoming observations, however long its memory.

   A long-memory EMA was evaluated and **rejected on measured grounds**: with a 500-sample cap, a bucket sitting at count `100` and a persistently different observed level drifts `0.197` ratio units over `100` passes — only `1.27×` better than the fast shape it replaces over the same horizon, because both eventually converge on the observations. More fundamentally, *any* exponential memory over-weights the most recent season and so can never be season-neutral, which is the entire property the Crowd_Index needs in order to compare December with August. Slowing the EMA down does not fix a mechanism that is wrong in kind.
4. THE Ride_Baseline SHALL be established from the bucket's `ride_shapes.avg_wait_minutes` — which carries the Model_Seed's multi-year absolute level — and only once that fast shape has accumulated at least `BASELINE_ESTABLISH_MIN_SHAPE_SAMPLES` (default `20`, the point at which the shape's own capped alpha saturates) so that the frozen level rests on a settled estimate rather than on one pass's reading. Until then the bucket has no baseline and is simply excluded from the basket.
   `baseline_sample_count` SHALL record the evidence behind the frozen value at establishment time and SHALL NOT be incremented afterwards, since no later sample informs it.
5. A ride SHALL be eligible for the standby basket (R2.8) only once its Ride_Baseline is established — `baseline_sample_count >= CROWD_INDEX_MIN_SHAPE_SAMPLES` and `baseline_wait_minutes >= CROWD_INDEX_MIN_EXPECTED_MINUTES` — and this baseline gate SHALL replace the Ride_Shape sample-count gate for basket eligibility. The Ride_Shape gate remains unchanged everywhere else.
6. THE Crowd_Index SHALL remain on the continuous ratio scale of R2.1 / R2.6, where **1.0 = every basket ride sitting at its own baseline level** for that `(day_of_week, hour)`.
7. THE Ride_Baseline SHALL NOT be consumed by the wait-prediction tiers of R1.1, which continue to read the fast-learning Ride_Shape. The baseline exists to denominate the Crowd_Index, not to predict waits.
8. THE observed Crowd_Index SHALL NOT drift at all in the absence of a change in observed waits: holding a basket's observed waits fixed across an **arbitrary** number of sampling passes, the computed index SHALL be exactly unchanged, because an established Ride_Baseline is frozen (R14.3) and no sample moves it. This is an exact equality, not a tolerance.

   THE contrast is the behavior being removed: over the same run, a shape-denominated index converges to `1.0` regardless of the actual level, so a ride reliably running 25% above its baseline reads as a typical day within weeks.
9. THE frozen baseline SHALL be re-anchored deliberately rather than continuously, from a trailing 365-day window of the wait archive (R17), on a low cadence. A 365-day mean is **season-neutral by construction**, which is precisely why it is the correct re-anchoring source and an exponential average is not. Re-anchoring is how R14.3's genuine multi-season change (a ride's capacity or popularity changing for real) is absorbed; freezing alone would go stale.
   UNTIL the archive holds a full year, the re-anchor SHALL be a no-op and the seeded/established baseline SHALL stand. A stale-but-stable yardstick is strictly preferable to a self-referential one: the former misprices the level, the latter destroys the signal.

   **Status (docs-drift audit, MEDIUM-2): pending, gated on data accrual (see tasks.md 21.5).**
   This mechanism is correctly not yet built — `wait_archive` has not yet accumulated a year of
   data — and `tasks.md` task 21.5 is honestly left unchecked for this reason. This is not drift;
   this line exists only so a requirements.md-only reader doesn't mistake R14.9 for already-shipped
   behavior.

### Requirement 15: Season-Tier Crowd Responsiveness

**User Story:** As a Trip_Member, I want a mature seasonal wait estimate to still respond to how busy my specific date is, so that a packed Saturday and a dead Tuesday in the same season are not predicted identically.

#### Acceptance Criteria

1. WHEN the season-resolved tier (R1.1a) is selected, THE System SHALL scale that bucket's direct average by the date's Crowd_Multiplier **relative to the average crowd level already embedded in the bucket's own samples** — neither by the absolute multiplier (which double-counts the crowd level a direct average already contains) nor by `1.0` (which makes a mature bucket ignore the date entirely).
2. THE System SHALL maintain, per season-resolved bucket, the recency-weighted mean observed Crowd_Index of the samples that formed it (`avg_crowd_index`, on the continuous ratio scale of R2.6), updated by the same EMA weight as that bucket's wait so the two stay in step.
3. THE season-tier estimate SHALL therefore be `seasonBucket.avg_wait_minutes × clamp(forecastIndex / seasonBucket.avg_crowd_index, CROWD_MULTIPLIER_MIN, CROWD_MULTIPLIER_MAX)`, and SHALL fall back to the unscaled direct average WHEN `avg_crowd_index` is absent, non-finite, or `<= 0`.
4. THE tier transition SHALL be continuous in behavior: crossing the tier-1 reliability threshold SHALL NOT remove a prediction's sensitivity to the date's Crowd_Forecast. A ride whose bucket matures mid-season MUST NOT silently stop responding to whether the requested date is busy or quiet.
5. THE requirement SHALL be regression-tested by a case that drives the tier-1 branch specifically — a season bucket at or above the reliability threshold, evaluated at two different forecast indices, asserting the two predictions differ in the expected direction. A test suite in which every season bucket sits below the threshold does NOT cover this behavior.

### Requirement 16: Day-of-Week Shrinkage in Tier Selection

**User Story:** As a Trip_Member, I want weekday-specific wait predictions that lean on weekday history only once there is enough of it, so that a thin weekday bucket does not make my prediction worse than ignoring the weekday would have.

#### Acceptance Criteria

1. WHEN the shape tier (R1.1b) is selected, THE System SHALL use a **shrunk** shape estimate that blends the `(experience_id, day_of_week, hour)` bucket toward the day-of-week-pooled `(experience_id, hour)` mean, weighted by the bucket's own sample count:
   `shrunkWait = (bucket.wait × bucket.sampleCount + pooled.wait × DOW_SHRINKAGE_K) / (bucket.sampleCount + DOW_SHRINKAGE_K)`
2. `DOW_SHRINKAGE_K` SHALL default to `8`. This is holdout-measured, not guessed: on a train Aug 4–18 / test Aug 19–25 split, mean absolute error was `5.87` min with the raw weekday bucket (`k = 0`), `5.65` min at `k = 5` and `k = 10`, `5.72` at `k = 20`, and `6.04` when the weekday dimension was ignored entirely (`k = ∞`) — so the optimum is interior and the raw bucket is measurably worse than a shrunk one.
3. THE shrinkage SHALL be justified by data thinness rather than by weekday effects being absent: weekday effects are large and real (over the sampled window, Star Wars: Rise of the Resistance spans `63%` of its own mean between its busiest and quietest weekday, TRON Lightcycle / Run `43%`, Seven Dwarfs Mine Train `38%`), but a weekday bucket held only `9.18` samples on average with `56.7%` of buckets at `<= 10` samples, so the per-weekday estimate is dominated by noise at present.
4. WHEN the pooled mean is unavailable, THE System SHALL use the raw bucket value. WHEN the bucket is absent but a pooled mean exists, THE System SHALL use the pooled mean. WHEN both are absent, THE System SHALL fall through to the park-typical tier (R1.1c).
5. THE shrinkage SHALL be sample-count driven so that it converges to the raw weekday bucket as data accrues, with no threshold flip and no code change required as the model matures.
6. THE shrinkage SHALL apply only to the shape tier. It SHALL NOT alter the season-resolved tier (R15) or the park-typical tier.

### Requirement 17: Bounded Historical Wait Archive

**User Story:** As an App Developer, I want the day-to-day variation in observed waits retained beyond the raw-sample window, so that a future day-level model has a training set instead of only the most recent 30 days.

#### Acceptance Criteria

1. THE System SHALL maintain a bounded `wait_archive` store of per-`(experience_id, date, hour)` aggregates derived from `wait_samples`: at least the mean observed standby wait, the sample count, and the observed minimum and maximum for that hour.
2. THE archive SHALL be written by `derivedStatsService.runDailyRecompute` as an additional per-leg-isolated leg per R13.1, recorded in `derived_stat_runs` per R13.2, and SHALL be idempotent per `(experience_id, date, hour)` so re-running a day neither duplicates nor double-counts rows.
3. THE archive SHALL be written for dates still inside the `wait_samples` retention window, so that every day is captured before R3.6 pruning removes its raw rows. The archive leg SHALL therefore run before the prune for the same day, or cover a trailing window wide enough that no day can be pruned unarchived.
4. THE archive SHALL be retained far longer than `wait_samples` (`WAIT_ARCHIVE_RETENTION_DAYS`, default `1100` — about three years) while remaining within the Postgres free-tier budget per R8.3. At the observed collection rate (~81 rides posting standby waits across ~18 operating hours) this is on the order of `0.5M` rows per year.
5. THE archive SHALL NOT be read by any prediction path. Its presence, absence, or contents SHALL NOT change any value returned by the Prediction_Service — it exists for offline analysis, accuracy measurement, and future model training only.
6. WHEN a date's raw samples have already been pruned, THE System SHALL leave any existing archive rows for that date unchanged rather than deleting, zeroing, or recomputing them from the now-empty raw store.

### Requirement 18: Wait Prediction Accuracy Logging and Shadow Evaluation

**User Story:** As an App Developer, I want predicted waits frozen and later scored against what actually happened, so that wait-model accuracy is continuously measurable and a replacement model can be evaluated before it is ever served to a user.

#### Acceptance Criteria

1. THE System SHALL capture frozen wait predictions for a bounded set of Experiences at defined lead times (`WAIT_FORECAST_LEAD_DAYS`, default `[7, 3, 1]`) and hours (`WAIT_FORECAST_HOURS`, default `[10, 13, 16, 19]` ET), each stored with the timestamp it was issued — never a value recomputed with hindsight. This mirrors the crowd-forecast discipline of R7.1 and carries the same prohibition.
2. THE captured set SHALL be bounded to the Experiences whose accuracy matters most (`WAIT_FORECAST_MAX_EXPERIENCES`, default `40`, selected by descending Ride_Baseline wait) so the store stays comfortably within R8.3.
3. WHEN a logged target date and hour has passed and observed data exists for it, THE System SHALL reconcile each captured prediction against the observed mean standby wait for that `(experience_id, date, hour)` — sourced from `wait_archive` (R17) so reconciliation still works after raw samples are pruned — and record the signed error in minutes as `predicted − observed`.
4. THE System SHALL maintain a recency-weighted accuracy summary per Experience and lead time — at least mean absolute error and mean bias, both in minutes — using the same capped-alpha EMA form as R7.3.
5. THE log SHALL carry an optional **challenger** prediction alongside the served prediction, so an alternative model can be scored in shadow on identical inputs without being served to any user. WHERE a challenger value is absent, its error columns SHALL remain null and SHALL NOT contribute to any accuracy summary.
6. THE System SHALL NOT promote a challenger model automatically. Promotion SHALL be a deliberate developer action informed by the logged comparison; the serving path SHALL be unaffected by challenger values.
7. THE wait-forecast log SHALL be bounded, pruned after reconciliation beyond a retention window (`WAIT_FORECAST_RETENTION_DAYS`, default `180`), per R3.6 and R8.3.
8. Capture, reconcile, and prune SHALL each run as isolated daily-recompute legs per R13.1, so a failure in wait-accuracy bookkeeping cannot stop crowd reconciliation or any other leg.
9. THE accuracy summary SHALL be readable by the developer-facing surface without being required by any user-facing path, so that the absence of a UI never blocks the measurement from accruing.
10. WHERE a scored per-ride bias exists at `(experience_id, lead_days)` with `sample_count >= 30`, THE System SHALL compute a shadow challenger prediction as `applyWaitBiasCorrection(predicted_wait_minutes, bias)` — the served prediction minus the measured bias, clamped to `±WAIT_BIAS_CORRECTION_BOUND_MINUTES` (default `15`) and floored at `0` — and write it to `challenger_wait_minutes` per R18.5. Below that threshold, or with no scored row, the challenger SHALL remain `null`. This is the first concrete challenger model under R18.5's shadow mechanism; R18.6 (no automatic promotion) continues to apply unchanged. Amended by R20: the bias read is `raw_bias` gated on `raw_sample_count >= 30` and applied to the raw model value (R20.6), and the shadow value is not written where the correction is served (R20.7).

### Requirement 19: Lightning Lane price persistence (added by the `trip-budget` spec)

**User Story:** As a trip planner, I want Lightning Lane prices stored per park and date, so that the Trip Budget can show real prices for the next month and a labelled typical price beyond it. This requirement is additive to Requirement 3 and changes no Crowd_Index or forecast behavior.

#### Acceptance Criteria

1. WHEN the Sampling_Job processes a park in its existing per-park loop, THE Sampling_Job SHALL extract from the park schedule response it already fetched for that park (`getEntitySchedule(park.id)`; no additional request, and no WDW destination-level schedule call) the Multi Pass, Premier Pass and per-attraction Single Pass prices in integer cents (`price.amount` is cents) and their `available` flags, keyed by the `canonicalPark` that loop already computes, and persist them per canonical park and date; the park-level values ride the existing `park_schedule_signals` statement on every pass, and the per-attraction Single Pass rows are written (and pruned) at most once per `LL_PRICES_MIN_REFRESH_HOURS` (default `12`), judged from `max(captured_at)` of `lightning_lane_single_prices`.
2. THE Sampling_Job SHALL identify purchases by `type === 'PACKAGE'` with `id` prefix `lightninglanemultipass_` (Multi Pass) or `premierpass_` (Premier Pass), falling back to the exact package name only for those two, and by `type === 'ATTRACTION'` with `id` prefix `lightninglane_` (Single Pass), instead of matching only the exact string `'Lightning Lane Multi Pass'`.
3. THE persistence SHALL be additive: new columns `ll_multipass_available`, `ll_premier_price_cents`, `ll_premier_available`, `ll_prices_captured_at` and the per-pass timestamps `ll_multipass_captured_at` and `ll_premier_captured_at` (each advancing only with a non-null incoming price of its own kind, derived in the same statement from the one incoming capture time, so a stored Premier Pass price is aged by its own capture and not by a later Multi Pass capture; `trip-budget` round 4 L1) on `park_schedule_signals` and a new table `lightning_lane_single_prices` keyed `(park, date, purchase_id)`; the existing `ll_multipass_price_cents` column and every existing consumer of it SHALL be unchanged, and the existing `ScheduleSignalRow` and `upsertParkScheduleSignals` SHALL be the single writer of every park-level Lightning Lane column (one statement per park per pass; `ll_multipass_price_cents` is filled by the id-prefix classifier of criterion 2), so no second writer can overwrite it; every Lightning Lane column in that statement, including `ll_multipass_price_cents`, is assigned `COALESCE(EXCLUDED.col, park_schedule_signals.col)` so a pass whose Lightning Lane extraction failed or found no purchases for a date never erases a previously stored price or availability (a regression guard for `ll_multipass_price_cents`, which was previously overwritten with NULL in that case); `ll_prices_captured_at` is the time of the pass that produced the stored Lightning Lane values: it is assigned the new pass time only when the row carries a Multi Pass or Premier Pass price in that pass (`CASE WHEN EXCLUDED.ll_multipass_price_cents IS NOT NULL OR EXCLUDED.ll_premier_price_cents IS NOT NULL THEN EXCLUDED.ll_prices_captured_at ELSE park_schedule_signals.ll_prices_captured_at END`), keeps its stored value otherwise, and is NULL only when no Lightning Lane price was ever stored for that date.
4. THE persistence SHALL dedupe rows by their conflict key before each batch upsert, SHALL NOT use a new endpoint, cron, worker, timer, or Redis command, and SHALL leave the existing per-park live and schedule sampling unchanged.
5. IF extracting or persisting Lightning Lane prices fails for a park or for the single-pass batch, THEN THE Sampling_Job SHALL log it, skip only that step for this pass, and still complete every other part of the pass (consistent with Requirement 3.7).
6. THE `lightning_lane_single_prices` rows SHALL be pruned beyond `LL_PRICES_RETENTION_DAYS` (default `400`), and the retention of `park_schedule_signals` SHALL NOT be shortened by this requirement.
7. THE consumer of these prices (the Trip Budget) SHALL derive a labelled typical price from this history; that derivation is specified in `.kiro/specs/trip-budget` (Requirement 15) and adds no behavior to this spec.
8. NOTE on Requirement 3.9: the "refreshes Schedule_Signals at most once per day" throttle of Requirement 3.9 is NOT implemented in the current `samplingService.ts` loop, which upserts the schedule signals on every pass; criterion 1 above therefore states that the park-level Lightning Lane values ride that statement on every pass. `LL_PRICES_STALE_HOURS` (default `72`) tolerates either cadence, so the Trip Budget behaves the same if a once-per-day throttle is later implemented. This note changes no behavior.

### Requirement 20: Served Per-Ride Wait Bias Correction at Promoted Parks

**User Story:** As a park visitor at Magic Kingdom or Hollywood Studios, I want the wait predictions I am shown to have the ride's measured systematic error removed, so that my plan uses the more accurate number; and as an App Developer, I want the correction scored against the uncorrected model, so that it keeps measuring the real bias instead of cancelling itself.

#### Acceptance Criteria

1. WHERE an Experience's park is listed in `WAIT_BIAS_SERVED_PARKS`, THE Prediction_Service SHALL serve, in `getDaySnapshot`'s `predictedWaitMinutes`, the value `servedWaitWithBiasCorrection(raw, raw_bias)`: `raw` itself when the uncorrected model value `raw` is `0` (a closed hour or an hour with no data stays `0`), otherwise `max(0, round(applyWaitBiasCorrection(raw, raw_bias)))`, which keeps the existing `±WAIT_BIAS_CORRECTION_BOUND_MINUTES` (`15`) clamp unchanged. The bias row is the `wait_forecast_accuracy` row at `(experience_id, nearestTrackedLeadDays(lead))`, where `lead` is the whole WDW calendar days from today to the target date floored at `0`, and `nearestTrackedLeadDays` maps it to the nearest of `WAIT_FORECAST_LEAD_DAYS` (`[7, 3, 1]`), ties going to the shorter lead (`0→1`, `2→1`, `5→3`, `6+→7`). The correction SHALL be applied before the R4.5 current-hour live substitution, so a substituted live reading is never corrected, and SHALL NOT be applied to `singleRiderWaitMinutes`. A failed accuracy read SHALL serve the uncorrected value (best effort, as R4.4).
2. WHERE an Experience's park is NOT listed in `WAIT_BIAS_SERVED_PARKS`, THE Prediction_Service SHALL make no additional read and SHALL return exactly the values it returned before this requirement.
3. THE served park list SHALL be read from the environment variable `WAIT_BIAS_SERVED_PARKS`, a comma-separated list of theme-park names (`Magic Kingdom`, `EPCOT`, `Hollywood Studios`, `Animal Kingdom`), trimmed, matched case-insensitively, normalized to the canonical spelling and de-duplicated. WHEN it is unset, THE System SHALL default to `Magic Kingdom,Hollywood Studios`. WHEN it is empty or whitespace-only, THE System SHALL serve the correction at no park (every park returns to shadow mode; the rollback lever). IF it contains any other value, THEN THE config loader SHALL fail startup with a `ConfigError` naming `WAIT_BIAS_SERVED_PARKS` and the valid values. Changing it SHALL require only an environment edit and a restart, not a code deploy.
4. THE wait-forecast capture (R18.1) SHALL freeze the SERVED value in `predicted_wait_minutes` and the uncorrected model value in the new column `wait_forecast_log.raw_predicted_wait_minutes` on every new row at every park; at a park not served the correction the two are equal. `raw_predicted_wait_minutes` SHALL be frozen exactly like `predicted_wait_minutes` (never rewritten by a later capture). Capture SHALL NOT apply a correction itself.
5. WHEN a row is reconciled (R18.3), THE System SHALL record `raw_error = raw_predicted_wait_minutes − observed` in the new column `wait_forecast_log.raw_error` (using `predicted_wait_minutes` when `raw_predicted_wait_minutes` is NULL on a row captured before migration `0082`), and SHALL maintain a separate recency-weighted raw tally `raw_mae`, `raw_bias`, `raw_sample_count` on `wait_forecast_accuracy`, with the same capped-alpha EMA as R18.4, fed only by `raw_error`. The served tally (`mae`, `bias`, `sample_count`, from `error`) and the challenger tally SHALL be unchanged.
6. THE input to the wait bias correction, served (criterion 1) or shadow (R18.10), SHALL be `raw_bias`, gated on `raw_sample_count >= WAIT_FORECAST_ACCURACY_MIN_SAMPLES_FOR_CHALLENGER` (`30`) and a finite `raw_bias`, and SHALL NEVER be the served `bias`. Rationale: the served error at a promoted park is the error of the corrected value; measuring the correction's bias from it would shrink the bias toward `0` and cancel the correction.
   Amended by R21: the raw tally is also required to have `raw_model_version` equal to the running crowd model version (R21.7); otherwise it is ineligible and the uncorrected value is served.
7. WHERE the correction is served for an `(experience_id, lead_days)` row, THE capture SHALL NOT write a Step-3A shadow value to `challenger_wait_minutes` (it would equal the served value; the raw columns hold the counterfactual). THE Step-4 crowd-bias challenger (R7.8) SHALL fire only when Step 3A is not eligible for that `(experience_id, lead_days)` under criterion 6, so its firing set is unchanged by promotion and Step 4 stays dormant where it was dormant. At promoted parks `challenger_*` therefore holds only Step-4 values, and the promoted parks' `challenger_*` tallies stop accruing Step-3A data.
8. Migration `0082_wait_forecast_raw_prediction.sql` SHALL add the columns of criteria 4 and 5 additively and idempotently, and SHALL backfill `raw_mae`, `raw_bias`, `raw_sample_count` from `mae`, `bias`, `sample_count` where `raw_mae IS NULL`. The backfill is valid because no park was served a corrected value before this requirement, so the served tally was the raw model's tally; it avoids a 30-sample warm-up that would pause the EPCOT/Animal Kingdom shadow challenger. Log rows are not backfilled; criterion 5's NULL fallback covers them.
9. THIS requirement is the deliberate developer promotion R18.6 calls for, informed by the logged comparison of the 2026-11-10 and 2026-12-15 runbooks. It SHALL NOT change the `WaitSnapshot` DTO, the mobile app, or `getWaitInsights` (a different model that R18 does not score), and SHALL NOT change the Step-4 variant or the ±15-minute clamp.

### Requirement 21: Data-Derived Crowd-Factor Inputs and Model-Versioned Bias Tallies

**User Story:** As a park visitor, I want the crowd forecast behind my wait predictions and the crowd calendar to compare a day's Lightning Lane price and park hours with what is normal for that park lately, so that a park-wide price rise or a park that is always open long does not make every prediction too high; and as an App Developer, I want the bias corrections measured on the old model to stop applying when the model changes, so that the fixed model is not over-corrected for weeks.

**Background (measured 2026-12-20/21 on Neon).** `computeRawForecast` passed the constants `trailingMedianPrice: 25` and `typicalOpenHours: 12`. Multi Pass prices rose 30-50% from September 2026 (MK $26 to $39) while observed crowds barely moved, and Magic Kingdom is open about 15.5 h, so MK sat at both caps (1.4 × 1.2). Raw forecast / observed crowd index for Nov 15-Dec 18 was MK 1.59, HS 1.47, EPCOT 1.31 at lead 3, and served waits ran about 40% high at MK. The Sep 1-Dec 18 2026 backtest of this requirement (design, Testing Strategy) moves Sep-Dec raw/observed to MK 1.007, EPCOT 1.046, HS 1.078, AK 1.093 and lowers Sep-Dec wait MAE at all four parks (MK 13.21 to 8.92 min).

#### Acceptance Criteria

1. WHEN the Crowd_Forecast for a park and target date D is computed, THE Prediction_Service SHALL use as `trailingMedianPrice` the median, in dollars, of that park's positive `ll_multipass_price_cents` on the dates in `[D − TYPICAL_INPUT_WINDOW_DAYS, D − 1]` (`28` days; D itself never counts). IF fewer than `TYPICAL_INPUT_MIN_DAYS` (`14`) such dates exist, THEN `trailingMedianPrice` SHALL be null, so the Lightning Lane term is neutral (`1.0`). THE System SHALL NOT fall back to a constant price.
2. WHEN the Crowd_Forecast for D is computed, THE Prediction_Service SHALL use as `typicalOpenHours` the median of `(close_time − open_time)` hours over the dates in the same window that have a positive span. IF fewer than `14` such dates exist, or D has no published open and close time, THEN `typicalOpenHours` SHALL equal `openHours`, so the hours term is neutral (`1.0`). `openHours` SHALL be D's span, or `12` when D has none. THE System SHALL NOT fall back to a constant typical value of `12`.
3. THE caps SHALL stay `clamp(llMultipassPrice / trailingMedianPrice, 0.7, 1.4)` and `clamp(openHours / typicalOpenHours, 0.9, 1.2)`, and `forecastIndex` SHALL be unchanged. THE R4.3 same-day baseline SHALL keep `openHours = typicalOpenHours = 12` and no Lightning Lane price (a neutral baseline), and SHALL apply the seasonal prior by the rule of criterion 4 using today's schedule row from the same read. THE schedule rows for the window and the target SHALL come from one `getParkScheduleSignals(park, D − 28 days, D)` read, the same query count as before.
4. WHEN the target date has a positive Multi Pass price (it is inside Disney's publication window), THE Crowd_Forecast SHALL apply the seasonal prior as `seasonalPrior(D) ^ SEASONAL_PRIOR_IN_WINDOW_EXPONENT` (`0.5`). WHEN it has none, THE full prior SHALL apply. This implements R2.5.
5. THE seasonal prior SHALL return `1.0` for September dates outside the Labor Day ±3-day window (previously `0.8`). January after the 5th SHALL stay `0.8`, and the Labor Day window SHALL stay `1.3`. Rationale: the observed September index was 0.97-1.05× the ordinary Oct-Dec days at all four parks; the old 0.8 only fit because it cancelled the 1.2 hours cap.
6. THE System SHALL stamp every crowd forecast log row, wait forecast log row, crowd accuracy tally and wait raw tally with the crowd forecast model version it came from: `CROWD_FORECAST_MODEL_VERSION` (`2`) for rows written by this code, and `1` (the column default) for every row that existed before migration `0083` or that an older instance writes during the deploy switchover. A wait log row's version SHALL be frozen with its prediction; a crowd log row's version SHALL follow its `forecast_index` when a recapture overwrites it.
7. WHILE a tally's version is not the running `CROWD_FORECAST_MODEL_VERSION`, THE System SHALL NOT apply it: the served 3A correction (R20.1) and the shadow 3A challenger (R18.10) SHALL treat the raw tally as ineligible, the Step-4 challenger (R7.8) and the R7.4 calendar calibration SHALL ignore the crowd tally. A missing version (null or undefined) SHALL count as current.
8. WHEN reconciliation scores a row, THE System SHALL record its observed value and error as before and SHALL update the served and challenger wait tallies for every row. IF the row's version is not current, THEN it SHALL NOT feed the wait raw tally or the crowd accuracy tally. WHEN a current-version row meets a stale tally, THE System SHALL first restart the tally from zero (wait: `raw_mae` and `raw_bias` null, `raw_sample_count 0`; crowd: `mae 0`, `bias 0`, `sample_count 0`) at the current version, so the first sample sets the bias to its own error. THE 30-sample gate (R20.6) and the ±15-minute clamp SHALL be unchanged, so the served correction resumes only after 30 current-version samples per `(experience_id, lead_days)`.
9. Migration `0083_crowd_model_version.sql` SHALL add `model_version` to `wait_forecast_log` and `crowd_forecast_log`, `raw_model_version` to `wait_forecast_accuracy` and `model_version` to `crowd_forecast_accuracy`, each `INTEGER NOT NULL DEFAULT 1 CHECK (>= 1)`, additively and idempotently, with no data update. THIS requirement SHALL add no environment variable, SHALL NOT change any DTO, the mobile app, `WAIT_BIAS_SERVED_PARKS` or `getWaitInsights`, and SHALL need no operator action at deploy.

### Requirement 22: Calibrated Display Scale, Rule-Computed Holiday Priors, Resort Rollup, and Normalized Seed History

**User Story:** As a Trip_Member planning months ahead, I want the Crowd Calendar to show realistic 1–10 crowd differences across quiet weeks, floating holiday weeks, and all four parks combined, so that February winter break and other peak weeks do not flatten to green 5/10 while underlying wait predictions remain calibrated.

#### Acceptance Criteria

1. `displayLevel(continuousIndex)` SHALL map `1.0` (typical) to `5` with `DISPLAY_LEVEL_SLOPE = 10` (`clamp(round(5 + 10 × (x − 1.0)), 1, 10)`), strictly display-only (never fed back into any calculation). `forecastAccuracy.meanAbsoluteErrorLevels` SHALL scale ratio-scale MAE by `DISPLAY_LEVEL_SLOPE` (rounded to 1 decimal). On `CrowdCalendarScreen`, levels SHALL map to five equal 2-level bands: `1–2` Quiet, `3–4` Below Average, `5–6` Moderate, `7–8` High, `9–10` Peak.
2. `seasonalPrior(dateStr)` SHALL compute all holiday and break windows by per-year algorithm (never hardcoded dates), returning the maximum multiplier among all overlapping holiday windows before falling back to off-peak January (`0.8` for Jan 6–31) or neutral (`1.0`): Winter Break Dec 20–Jan 5 (`1.6`), Thanksgiving `[Thu−4d, Thu+3d]` (`1.5`), Easter Spring Break `[Easter−14d, Easter+7d]` (`1.4`), July 4th Jul 3–5 (`1.4`), Summer Jun 15–Aug 15 (`1.3`), Memorial Day `|d − Mem| < 3d` (`1.3`), Labor Day `|d − Lab| < 3d` (`1.3`), Presidents' Day / Feb Winter Break 3rd Mon Feb `[Mon−3d, Mon+6d]` (`1.25`), Columbus Day 2nd Mon Oct `[Mon−3d, Mon+1d]` (`1.25`), Mid-March Spring Break floor Mar 10–25 (`1.2`), MLK Weekend 3rd Mon Jan `[Mon−3d, Mon]` (`1.2`, overriding Jan `0.8`), Mardi Gras `Easter − 47d` `[Tue−3d, Tue]` (`1.15`), and Veterans Day Nov 10–11 (`1.1`). September dates outside the Labor Day window SHALL remain `1.0` (preserving R21.5).
3. `CrowdCalendarDayDTO` SHALL include optional `resortForecastIndex` (projected via `displayLevel` from the continuous mean of all 4 theme parks' calibrated forecasts — never by averaging rounded display levels) and `resortExpectedAvgWaitMinutes` (rounded mean of all 4 theme parks' expected standby wait minutes). WHEN `All` is selected on `CrowdCalendarScreen`, calendar cells, `bestDay`, the day-detail hero, and the expected standby wait row SHALL display `resortForecastIndex` / `resortExpectedAvgWaitMinutes`, the Best Day banner SHALL recommend the least-busy park from `allParks`, and Magic Kingdom SHALL NOT be highlighted as selected in the all-parks comparison card.
4. `IntelligenceRepo.upsertParkCrowdIndices` SHALL deduplicate rows by `(park, toDateKey(date))` before `unnest` and bind `DATE` values via `toDateKey(date)` so timezone conversion cannot shift seeded or observed dates by a day. `seedCrowdIndexLogic.ts` SHALL normalize WDW Passport 1–10 levels per park onto the continuous ratio scale `clamp(1.0 + (level − parkBaseline) / DISPLAY_LEVEL_SLOPE, 0.4, 3.0)`, where `parkBaseline` is the park's empirical mean across all loaded seed files when the park has at least `SEED_BASELINE_MIN_DAYS` (`30`) entries, else `5.0`.
5. `CROWD_FORECAST_MODEL_VERSION` SHALL be bumped from `2` to `3` so existing v1/v2 bias tallies are not applied to forecasts produced with the updated holiday priors and normalized seed history (per R21.6–R21.8).
