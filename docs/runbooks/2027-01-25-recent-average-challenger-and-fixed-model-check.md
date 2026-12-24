# 2027-01-25 — Sampler recovery, fixed crowd model, and recent-average challenger check

**Read-only.** About 30–45 minutes to run and record. It decides whether to serve the recent-average challenger; serving it is a separate, deliberate code change (R18.6, R23.9).

## Context

What changed between 2026-12-19 and 2026-12-23 (details in `.kiro/specs/crowd-calendar/`, R20–R23):

- **R20 (476b841):** the Step 3A wait-bias correction is served at the parks in `WAIT_BIAS_SERVED_PARKS` (default MK, HS). Raw (uncorrected) predictions are kept in `raw_predicted_wait_minutes` / `raw_error`.
- **R21 (d6c3190, 60f0043):** the crowd factor used a hard-coded $25 Lightning Lane price and 12 open hours, which made served waits about 40% too high. It now uses per-park 28-day medians. Bias tallies are stamped with a model version and restart after a model change.
- **R22 (866a425, f07bb6f, Gemini):** crowd calendar display scale, rule-based holiday priors, per-park seed normalization (Neon seed rows re-seeded 2026-12-22). `CROWD_FORECAST_MODEL_VERSION = 3` from the 2026-12-23 capture.
- **Sampler fix (2aa273b):** wait sampling lost up to 12 h a day from 2026-11-06, because each pass waited on a weather call that Open-Meteo refused (429) until 00:00 UTC. 866a425 capped the weather client's waits; 2aa273b limits the weather step to 10 s per pass.
- **R23 (150a909, a11a53d, 350f980):** a new shadow challenger, never served. It predicts each ride's mean `wait_archive` wait for the same hour and ISO weekday over the previous 56 days, times a per-park holiday/event lift learned from `park_crowd_index` history. Stored in `wait_forecast_log.recent_avg_wait_minutes` / `recent_avg_error`.

Backtest numbers to compare against (Sep 1–Dec 18 2026, leads pooled, MAE in minutes; source `.agents/tasks/recent-avg-holiday-challenger/report.md`):

| Park | Recent average + lift | Plain recent average | Served model at R22 |
|---|---|---|---|
| Magic Kingdom | 8.13 | 8.33 | 9.42 |
| Hollywood Studios | 9.77 | 10.12 | 11.48 |
| EPCOT | 10.53 | 11.06 | 12.71 |
| Animal Kingdom | 9.43 | 9.90 | 11.79 |

Known weak spots: Veterans Day was worse with the lift (11.89 vs 10.29 plain, 2 days). The seed-to-observed scale factor (kappa) moved a lot between cutoffs (HS 0.68 to 0.98), because the seed series ends 2026-07-31 and observed data starts 2026-08-11.

## Fill in before running

```
R23_DEPLOY = 2026-12-23T07:33:00Z  (push time of 350f980's batch; the first R23 capture is the
             ~12:00 UTC run after Render finished deploying. Rows with recent_avg_wait_minutes
             IS NULL before that are expected.)
V3_FROM    = rows with model_version = 3 (first v3 capture ~2026-12-23 12:00 UTC)
DECISION_FROM = 2027-01-05  (first target date after winter break; the decision uses these dates)
```

Run against the hosted Neon DB (`apps/api/.env.dev`) with the pattern in `docs/runbooks/README.md`. Use a read-only session: `SET default_transaction_read_only = on; SET statement_timeout = '60s';`.

## Step 0 — Did the sampler recover?

```sql
-- 0a: sampler health per ET day (sampling_runs is pruned to 30 days)
SELECT (started_at AT TIME ZONE 'America/New_York')::date::text AS d, count(*) AS passes,
       count(DISTINCT extract(hour FROM started_at AT TIME ZONE 'America/New_York')) AS hours,
       round(max(extract(epoch FROM completed_at - started_at))::numeric, 1) AS max_pass_s,
       count(*) FILTER (WHERE outcome <> 'success') AS failed
FROM sampling_runs GROUP BY 1 ORDER BY 1;

-- 0b: archive coverage at the forecast hours for tracked rides
WITH t AS (SELECT DISTINCT experience_id FROM wait_forecast_log)
SELECT a.date::text AS d, count(*) AS rows_10_13_16_19, count(DISTINCT a.hour) AS hrs
FROM wait_archive a JOIN t USING (experience_id)
WHERE a.hour IN (10, 13, 16, 19) AND a.date >= DATE '2026-12-24'
GROUP BY a.date ORDER BY a.date;

-- 0c: scoring coverage per target date
SELECT date::text AS d, count(*) AS logged,
       count(*) FILTER (WHERE error IS NOT NULL) AS scored,
       round(100.0 * count(*) FILTER (WHERE error IS NOT NULL) / count(*)) AS pct
FROM wait_forecast_log WHERE date BETWEEN DATE '2026-12-24' AND current_date - 2
GROUP BY date ORDER BY date;
```

Expected on each whole day: 0a 108–114 passes, 17–19 hours, `max_pass_s` under 60, 0 failed; 0b 130–146 rows with `hrs = 4`; 0c about 78–84% scored. (Before the fix, hung days scored 12–18%.)

- If most days are healthy, continue.
- If many days show `max_pass_s` in the thousands or fewer than 15 hours, sampling is blocked again. Record it, search Render logs for "Sampling pass already running" (it logs `inFlightPassStartedAt`), and treat fixing it as the priority. Steps 1–2 still run, but read them as thin data.

## Step 1 — Is the fixed served model working on post-deploy data?

Version 3 rows only. Bias is `predicted − observed`, so positive means too high.

```sql
SELECT e.park, to_char(l.date, 'YYYY-MM') AS month, count(*) AS n,
       round(avg(abs(l.error))::numeric, 2)     AS served_mae,
       round(avg(l.error)::numeric, 2)          AS served_bias,
       round(avg(abs(l.raw_error))::numeric, 2) AS raw_mae,
       sum(CASE WHEN l.raw_predicted_wait_minutes <> l.predicted_wait_minutes THEN 1 ELSE 0 END) AS rows_corrected
FROM wait_forecast_log l JOIN experiences e ON e.id = l.experience_id
WHERE l.model_version = 3 AND l.error IS NOT NULL
GROUP BY 1, 2 ORDER BY 1, 2;
```

- Expect served MAE roughly in line with the backtest's served column (MK about 9–10, HS 11–12, EPCOT 12–13, AK 11–12) and bias within about ±4 min. Holiday weeks will be noisier.
- A served bias above +8 min at a park means the over-prediction is back. Record it before anything else.
- `rows_corrected` at MK/HS shows whether the R20 correction has re-engaged (each ride and lead needs 30 version-3 raw samples). Where it has, `served_mae` should be below `raw_mae`. EPCOT/AK should show 0.

## Step 2 — Recent-average challenger vs plain average vs served

The decision uses target dates from 2027-01-05. The plain recent average is not stored, so it is computed here from `wait_archive` with the same rule as the challenger (56 days, same ISO weekday, only dates known at capture).

```sql
-- 2a: per park, non-holiday decision window, paired rows
WITH r AS (
  SELECT e.park, l.experience_id, l.date, l.hour, l.lead_days, l.error, l.recent_avg_error,
         l.observed_wait_minutes AS obs,
         (SELECT avg(w.avg_wait_minutes) FROM wait_archive w
           WHERE w.experience_id = l.experience_id AND w.hour = l.hour
             AND extract(isodow FROM w.date) = extract(isodow FROM l.date)
             AND w.date >= l.date - 56 AND w.date < l.date - l.lead_days) AS plain
  FROM wait_forecast_log l JOIN experiences e ON e.id = l.experience_id
  WHERE l.date >= DATE '2027-01-05' AND l.model_version = 3
    AND l.error IS NOT NULL AND l.recent_avg_error IS NOT NULL)
SELECT COALESCE(park, 'ALL') AS park, count(*) AS n, count(DISTINCT experience_id) AS rides,
       round(avg(abs(error))::numeric, 2)            AS served_mae,
       round(avg(abs(recent_avg_error))::numeric, 2) AS recent_mae,
       round(avg(abs(plain - obs))::numeric, 2)      AS plain_mae,
       round(avg(error)::numeric, 2)                 AS served_bias,
       round(avg(recent_avg_error)::numeric, 2)      AS recent_bias,
       round(avg(plain - obs)::numeric, 2)           AS plain_bias
FROM r WHERE plain IS NOT NULL
GROUP BY ROLLUP (park) ORDER BY park NULLS LAST;

-- 2b: same, by park and lead (replace the final SELECT of 2a)
-- SELECT park, lead_days, count(*) AS n, round(avg(abs(error))::numeric,2) AS served_mae,
--        round(avg(abs(recent_avg_error))::numeric,2) AS recent_mae, round(avg(abs(plain-obs))::numeric,2) AS plain_mae
-- FROM r WHERE plain IS NOT NULL GROUP BY 1, 2 ORDER BY 1, 2;

-- 2c: holiday buckets, full post-deploy window (winter break, MLK weekend)
WITH r AS (
  SELECT e.park, l.date, l.error, l.recent_avg_error
  FROM wait_forecast_log l JOIN experiences e ON e.id = l.experience_id
  WHERE l.error IS NOT NULL AND l.recent_avg_error IS NOT NULL)
SELECT park,
       CASE WHEN date BETWEEN DATE '2026-12-20' AND DATE '2027-01-05' THEN 'winter_break'
            WHEN date BETWEEN DATE '2027-01-15' AND DATE '2027-01-18' THEN 'mlk_weekend'
            ELSE 'other' END AS bucket,
       count(*) AS n,
       round(avg(abs(error))::numeric, 2)            AS served_mae,
       round(avg(abs(recent_avg_error))::numeric, 2) AS recent_mae,
       round(avg(error)::numeric, 2)                 AS served_bias,
       round(avg(recent_avg_error)::numeric, 2)      AS recent_bias
FROM r GROUP BY 1, 2 ORDER BY 1, 2;

-- 2d: coverage (how often the challenger had a value)
SELECT e.park, count(*) AS captured, count(l.recent_avg_wait_minutes) AS with_recent,
       round(count(l.recent_avg_wait_minutes)::numeric / NULLIF(count(*), 0), 3) AS capture_coverage
FROM wait_forecast_log l JOIN experiences e ON e.id = l.experience_id
WHERE l.forecasted_at >= TIMESTAMPTZ '2026-12-24T00:00:00Z'
GROUP BY e.park ORDER BY e.park;
```

Do not use `wait_forecast_accuracy` for this decision: its served tally carries pre-deploy history, while the recent-average tally starts at deploy.

## Decision rules (set 2026-12-23, before seeing January data)

Apply per park, using 2a and 2b (target dates from 2027-01-05):

| Result | Decision |
|---|---|
| `recent_mae` at least 0.5 min below `served_mae`, not worse than served at any lead by more than 0.3 min, at least 300 paired rows and 5 rides | **Serve the recent-average challenger at that park.** |
| Recent-average better by less than 0.5 min, or fewer than 300 rows | **Hold.** Re-check in mid-February, after Presidents' Day week (2027-02-12 to 02-21). |
| Recent-average worse than served | **Do not serve** at that park. Record it. Two consecutive worse reads end the challenger there. |

Holiday lift (pooled `ALL` row of 2a, plus 2c):

- Keep the lift if `recent_mae ≤ plain_mae` pooled.
- If `plain_mae < recent_mae` pooled, the lift is hurting. Set `RECENT_AVG_APPLY_EVENT_LIFT = false` (in `recentAverageChallenger.ts`) as part of the serving change, or as its own change if nothing is served.
- 2c is context only: winter break and MLK are where the lift should help. A large miss there (|recent_bias| above 8 min) is worth recording even if the pooled rule passes.

Serving the challenger is a code change with its own spec amendment (R18.6). It must also settle what happens to the R20 correction at MK/HS: that correction was fitted to the old model, so it must not be applied on top of the recent average.

## Record here

```
Date run:
Step 0 — sampler: healthy days ___ of ___; days blocked: ___; scored % range: ___
Step 1 — served (v3), MAE / bias by park:
  MK ___ / ___   HS ___ / ___   EPCOT ___ / ___   AK ___ / ___
  R20 correction re-engaged at MK/HS? ___   corrected served < raw? ___
Step 2 — from 2027-01-05, served / recent / plain MAE, n, rides:
  MK    ___ / ___ / ___   n ___  rides ___
  HS    ___ / ___ / ___   n ___  rides ___
  EPCOT ___ / ___ / ___   n ___  rides ___
  AK    ___ / ___ / ___   n ___  rides ___
  ALL   ___ / ___ / ___
  Winter break / MLK (2c): ___
  Capture coverage (2d): ___
Decision per park (serve / hold / do not serve): MK ___  HS ___  EPCOT ___  AK ___
Holiday lift: keep / turn off
Action taken this run:
Next check-in date:
Anything anomalous:
```
