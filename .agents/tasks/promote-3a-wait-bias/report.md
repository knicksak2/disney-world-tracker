# Report: serve the Step 3A wait bias correction at MK/HS (crowd-calendar R20)

Branch `promote-3a-wait-bias`, commit `476b841` on top of `d1830df`. Not pushed, not merged.

## What changed

- **Served path.** `predictionService.getDaySnapshot` now serves `servedWaitWithBiasCorrection(raw, raw_bias)` at the parks in `WAIT_BIAS_SERVED_PARKS`:
  - A raw value of 0 stays 0. Otherwise the result is `max(0, round(raw − clamp(raw_bias, ±15)))`.
  - The bias row is `(experience_id, nearestTrackedLeadDays(lead))`, gated on `raw_sample_count >= 30`.
  - The correction is applied before the R4.5 live substitution, so a live reading is never corrected. Single-rider waits are not corrected.
  - If the accuracy read fails, the raw value is served.
  - EPCOT and Animal Kingdom make no extra read and return byte-identical output.
- **Capture** logs the served value as `predicted_wait_minutes` and the uncorrected value as `raw_predicted_wait_minutes`, using the new internal `getDaySnapshotWithRaw`.
  - The shadow 3A challenger is now `applyWaitBiasCorrection(raw, raw_bias)`. It is not written where 3A is served.
  - Step 4 now fires only when 3A is ineligible. That is the same set of rows it fired on before, so it stays dormant.
- **Reconcile** writes `raw_error`. It keeps a separate raw EMA tally (`raw_mae`, `raw_bias`, `raw_sample_count`) fed only by `raw_error`. The served tally and the challenger tally are unchanged.
- **Migration** `0082_wait_forecast_raw_prediction.sql` adds the raw columns. It backfills the raw tally from the served tally where `raw_mae IS NULL`. That is valid because nothing was served corrected before this change, and it means MK/HS start corrected right after deploy, with no 30-sample warm-up.
- **Unchanged:** the ±15 clamp, Step 4, the `WaitSnapshot` DTO, `@dwt/shared`, the mobile app, and `getWaitInsights`.

## Env var

- **Name:** `WAIT_BIAS_SERVED_PARKS`
- **Format:** comma-separated theme-park names from `Magic Kingdom`, `EPCOT`, `Hollywood Studios`, `Animal Kingdom`. Entries are trimmed, matched case-insensitively, normalized to the canonical spelling and de-duplicated.
- **Unset:** `Magic Kingdom,Hollywood Studios`.
- **Empty or whitespace-only:** no park is corrected, and every park returns to shadow. This is the rollback lever.
- **Anything else** (a water park, a typo such as `Epcot Center`): startup fails with a `ConfigError` that names the variable and lists the valid values.
- **To change it,** edit it in the Render dashboard and restart. No code deploy is needed. `render.yaml` has a comment block only, with no `- key:` entry, so a blueprint sync cannot overwrite a dashboard value. `apps/api/.env.example` documents it.

## Raw column names

- `wait_forecast_log.raw_predicted_wait_minutes REAL`: the uncorrected model value, frozen with `predicted_wait_minutes`. It equals `predicted_wait_minutes` at non-promoted parks and is NULL on rows captured before 0082.
- `wait_forecast_log.raw_error REAL`: `raw_predicted_wait_minutes − observed`. When the raw value is NULL, it uses `predicted_wait_minutes` instead.
- `wait_forecast_accuracy.raw_mae REAL`
- `wait_forecast_accuracy.raw_bias REAL`: the only input to the served and shadow correction.
- `wait_forecast_accuracy.raw_sample_count INTEGER NOT NULL DEFAULT 0 CHECK (raw_sample_count >= 0)`

For the 2026-12-15 runbook placeholders: `RAW_COL = raw_predicted_wait_minutes`, `RAW_ERR = raw_error`. `PROMOTION_DATE` comes from the first query below.

## January follow-up queries (served-corrected vs raw at MK/HS)

```sql
-- PROMOTION_DATE: first capture whose served value differs from the raw model at MK/HS.
SELECT min(l.forecasted_at) AS promotion_date
FROM wait_forecast_log l JOIN experiences e ON e.id = l.experience_id
WHERE e.park IN ('Magic Kingdom', 'Hollywood Studios')
  AND l.raw_predicted_wait_minutes IS NOT NULL
  AND l.raw_predicted_wait_minutes <> l.predicted_wait_minutes;

-- Served-corrected vs raw MAE/bias on the same rows, by park and lead.
SELECT e.park, l.lead_days, COUNT(*) AS n, COUNT(DISTINCT l.experience_id) AS rides,
       ROUND(AVG(ABS(l.error))::numeric, 2)     AS served_corrected_mae,
       ROUND(AVG(ABS(l.raw_error))::numeric, 2) AS raw_mae,
       ROUND(AVG(l.error)::numeric, 2)          AS served_corrected_bias,
       ROUND(AVG(l.raw_error)::numeric, 2)      AS raw_bias
FROM wait_forecast_log l JOIN experiences e ON e.id = l.experience_id
WHERE l.forecasted_at >= :promotion_date
  AND e.park IN ('Magic Kingdom', 'Hollywood Studios')
  AND l.error IS NOT NULL AND l.raw_error IS NOT NULL
GROUP BY 1, 2 ORDER BY 1, 2;

-- Same, by week (non-holiday read: add AND l.date >= '2027-01-05').
SELECT e.park, date_trunc('week', l.date)::date AS week, COUNT(*) AS n,
       ROUND(AVG(ABS(l.error))::numeric, 2)     AS served_corrected_mae,
       ROUND(AVG(ABS(l.raw_error))::numeric, 2) AS raw_mae
FROM wait_forecast_log l JOIN experiences e ON e.id = l.experience_id
WHERE l.forecasted_at >= :promotion_date
  AND e.park IN ('Magic Kingdom', 'Hollywood Studios')
  AND l.error IS NOT NULL AND l.raw_error IS NOT NULL
GROUP BY 1, 2 ORDER BY 1, 2;

-- Per-ride consistency: rides where the served correction beat the raw model.
WITH r AS (
  SELECT l.experience_id, e.park, l.lead_days, COUNT(*) AS n,
         AVG(ABS(l.error)) AS s, AVG(ABS(l.raw_error)) AS raw
  FROM wait_forecast_log l JOIN experiences e ON e.id = l.experience_id
  WHERE l.forecasted_at >= :promotion_date
    AND e.park IN ('Magic Kingdom', 'Hollywood Studios')
    AND l.error IS NOT NULL AND l.raw_error IS NOT NULL
  GROUP BY 1, 2, 3)
SELECT park, lead_days, COUNT(*) AS rides,
       SUM(CASE WHEN s < raw THEN 1 ELSE 0 END) AS corrected_better,
       SUM(CASE WHEN s > raw THEN 1 ELSE 0 END) AS corrected_worse,
       MIN(n) AS min_rows_per_ride
FROM r GROUP BY 1, 2 ORDER BY 1, 2;

-- Self-cancel check: the correction's input (raw_bias) must stay near the raw model's
-- real bias while the served bias moves toward 0. If raw_bias also decays toward 0, stop.
SELECT e.park, a.lead_days, COUNT(*) AS rides,
       ROUND(AVG(a.bias)::numeric, 2)     AS served_bias_tally,
       ROUND(AVG(a.raw_bias)::numeric, 2) AS raw_bias_tally_correction_input,
       MIN(a.raw_sample_count) AS min_raw_samples
FROM wait_forecast_accuracy a JOIN experiences e ON e.id = a.experience_id
WHERE e.park IN ('Magic Kingdom', 'Hollywood Studios')
GROUP BY 1, 2 ORDER BY 1, 2;

-- Non-promoted parks unchanged: expect 0 rows where raw differs from served.
SELECT e.park, COUNT(*) AS rows_total,
       SUM(CASE WHEN l.raw_predicted_wait_minutes <> l.predicted_wait_minutes THEN 1 ELSE 0 END) AS raw_differs
FROM wait_forecast_log l JOIN experiences e ON e.id = l.experience_id
WHERE l.forecasted_at >= :promotion_date AND e.park IN ('EPCOT', 'Animal Kingdom')
GROUP BY 1 ORDER BY 1;
```

Notes for reading these:
- The by-park/lead query includes rides that are not corrected (fewer than 30 raw samples at that lead). On those rows raw equals served, which pulls the two MAEs together. To score only the corrected rows, add `AND l.raw_predicted_wait_minutes <> l.predicted_wait_minutes`. That filter also drops rows where the correction rounded to 0.
- The existing runbook Step 0/Step 2 queries stay valid for EPCOT/AK. At MK/HS after promotion, `challenger_*` holds only Step 4 rows (expected near zero), so do not read 3A from it there.

## Behavior → test map

| Behavior | Test file | Assertion |
|---|---|---|
| Served value = raw − **raw_bias** at a promoted park (not raw − bias) | `predictionWaitBiasPromotion.test.ts` (a) | every nonzero hour `served === raw − 10` and `!== raw − 2`, and `correctedExperienceIds.has(EXP)` |
| Zero raw hour stays 0 | same (b) | hour 3 raw 0 serves 0 with raw_bias −8; hour 13 serves raw + 8 |
| Non-promoted park byte-identical, no extra read | same (c) | EPCOT output `toEqual` a service with no list; `getWaitForecastAccuracies` not called |
| Default with no park list serves raw | same ("default none") | hour 13 served === raw; no accuracy read |
| Gate on `raw_sample_count >= 30` (served path) | same (d) | raw_sample_count 29 with sample_count 40: every hour served === raw |
| Lead mapping 0→1, 5→3, 14→7 | same (e) | served = raw − {4, 4, 8, 12} for today/tomorrow/+5/+14 |
| ±15 clamp unchanged | same (f) and `intelligenceMath.prop.test.ts` | raw_bias 50 serves raw − 15; unit `servedWait(60,50)=45` |
| Live reading never corrected | same (g) | current hour 12 = live 55; hour 13 = raw − 10 |
| Failed accuracy read serves raw | same (h) | rejecting repo: served === raw, nothing corrected, no throw |
| `getDaySnapshot` equals `getDaySnapshotWithRaw().snapshots` | same (i) | `toEqual`, and the value is corrected |
| `nearestTrackedLeadDays` | `intelligenceMath.prop.test.ts` | 10 unit cases (0→1, 2→1, 5→3, 6→7, 30→7, −2→1, …) |
| `servedWaitWithBiasCorrection` formula | `intelligenceMath.prop.test.ts` Property 26 (fast-check, 200 runs) | integer; 0→0; `|r − raw| ≤ 15`; equals `max(0, round(raw − clamp(bias)))`; plus 5 unit cases |
| **Self-cancel guard**: served from raw_bias, raw tally moves toward raw error | `predictionWaitBiasPromotion.test.ts` Property 27 (real derived-stats + real prediction service) | logged `predicted === raw − 10`, `challenger === null`; after reconcile `raw_error 12`, `raw_bias = 10 + w·(12−10) > 10`, `bias = 2` |
| Raw tally fed from raw_error, not error | `waitForecastAccuracy.test.ts` "writes raw_error and feeds the raw tally…" | error 6, raw_error 12; `bias ≈ 6`, `raw_bias ≈ 12` |
| Raw tally EMAs with its own count | same, "EMAs the raw tally…" | raw_bias = 8 + (2/12)(12−8), raw_sample_count 11; served uses 2/42 and count 41 |
| Legacy row (raw NULL) | same, "falls back to the served prediction…" | `raw_error === error === 12` |
| Capture writes raw = served when nothing is corrected | same, "writes raw_predicted_wait_minutes equal…" | all 24 rows `raw === predicted`, `raw_error === null` |
| Shadow 3A uses raw_bias | same, "the shadow 3A challenger subtracts raw_bias…" | bias 2 / raw_bias 6 → challenger 44 (48 if `bias` were read) |
| Shadow 3A gated on raw_sample_count | same, "gates 3A on raw_sample_count…" | raw_sample_count 29 → challenger null |
| Promoted capture logs served + raw, no shadow 3A | same, "at a promoted park logs served and raw…" | predicted 44, raw 50, challenger null |
| Step 4 does not fire where 3A is eligible but served | same, "does not fire Step 4 where 3A is eligible…" | scored crowd bias present, lead-1 challenger null |
| Step 4 still fires where 3A is ineligible | existing `waitForecastAccuracy.test.ts` "populates the crowd-bias challenger for MK…" | challenger 45 |
| Shadow 3A from raw_bias at EPCOT in the same run | same, "keeps the shadow 3A, from raw_bias, at a non-promoted park…" | EPCOT challenger 35 (40 − 5); MK null |
| Existing 3A shadow behaviors unchanged | existing tests with fixtures now carrying the raw tally | values 44 / null / 0 / 45 unchanged |
| SQL: raw value stored and frozen on repeat capture | `waitArchive.livedb.test.ts` (live Postgres, ran, not skipped) | raw stays 50 after a re-capture carrying 61 |
| SQL: reconcile writes raw_error, raw unchanged | same | raw 50, error 6, raw_error 12 |
| SQL: reconcile read returns raw | same | `pending[0].raw_predicted_wait_minutes ≈ 50` |
| SQL: accuracy raw tally round-trip + on-conflict update | same | raw_mae/raw_bias/raw_sample_count read back, then 11/7.5/41 after upsert; served bias/count unchanged |
| Migration columns, backfill, idempotence, CHECK | `migration0082.test.ts` | backfill 10/6/40; reapply keeps raw_bias 3; −1 throws; default 0; NULL log raw cols; no HAVING/OVER/substr |
| All-migrations pg-mem build still works | `src/services/accountDeletion` suite | 34 files / 553 tests pass |
| Env var default, normalization, empty, invalid | `config.waitBias.test.ts` | unset → MK,HS; `' epcot , Animal Kingdom,EPCOT '` → EPCOT,AK; `''`/`'  '` → []; `Typhoon Lagoon`, `Magic Kingdom,Epcot Center` → ConfigError naming the var |
| Wiring config → prediction service | `config.waitBias.test.ts` structural guard | `composeServices.ts` contains `waitBiasServedParks: config.intelligence.waitBiasServedParks` |

**Mutation checks** (each change made temporarily, then reverted):
- Changing `raw_bias` to `bias` in `predictionService` fails 7 tests in `predictionWaitBiasPromotion.test.ts`, including (a) and the Property 27 guard.
- Feeding the raw tally from `error` fails 3 tests: the Property 27 guard and 2 reconcile tests.

## docs/features.md, README.md, HomeSearchBar

- **`docs/features.md`:**
  - The "Wait forecasting" row now says the per-ride bias correction is served at the parks in `WAIT_BIAS_SERVED_PARKS` (default MK and HS), that both the served and the raw model are scored, and that shadow challengers run at the other parks.
  - The snapshot line is bumped to `d1830df (2026-12-19). 52 specs, 82 API migrations.` It names the base commit; this feature commit didn't exist when the line was written.
- **`README.md`:** no change. `WAIT_BIAS_SERVED_PARKS` is optional with a code default, so it isn't required at startup. The README only lists startup-blocking keys. No npm scripts, `/admin` sections, cron endpoints or setup steps changed.
- **HomeSearchBar:** no entry. No screen, Trip hub section or settings page was added.

## Deviations from the plan, assumptions and known gaps

- **Deviation:** the plan asked for an internal `computeDaySnapshot` function. Instead, the existing method body became `getDaySnapshotWithRaw`, and `getDaySnapshot` returns `(await service.getDaySnapshotWithRaw(...)).snapshots`, where `service` is the object the factory now returns. The behavior is the same, and it avoids re-indenting about 230 lines. `getDaySnapshotWithRaw` is optional on the `PredictionService` interface, so structural fakes still typecheck. Capture falls back to `getDaySnapshot` with raw = served when the method is missing.
- **Assumption:** the bias is measured at the 4 capture hours (10/13/16/19) but applied to every nonzero hour of the day. This is the plan's design, not something measured.
- **Coverage:** only the up to 40 tracked rides have accuracy rows, so only they are corrected. Other MK/HS rides are served raw.
- **Who sees the corrected values:** the trip planner and optimizer read `getDaySnapshot` through `trips/routes.ts`, so users at MK/HS will see corrected waits there once this is deployed.
- **Known gap:** `getWaitInsights` (the shape × multiplier wait insights) is not corrected. R18 doesn't score that model.
- **Known gap:** the admin accuracy page shows no raw columns. Its MK/HS challenger tallies freeze at their pre-promotion 3A-shadow values plus any Step 4 rows.
- **Deploy:** migration 0082 runs in the Render build. Right after deploy, MK/HS rides whose backfilled `raw_sample_count >= 30` are served corrected. To deploy without serving the correction, set `WAIT_BIAS_SERVED_PARKS` to empty first.

## Verification

Commands run on the committed tree, from the worktree root:
- `cmd /c "npm run build:shared > %TEMP%\b-3a.txt 2>&1"` exited 0.
- `cmd /c "npm run verify > %TEMP%\verify-3a.txt 2>&1"` exited 0.

Literal tail lines from the verify output:

```
> disney-world-tracker@0.0.0 verify
> disney-world-tracker@0.0.0 typecheck
> @dwt/api@0.0.0 typecheck
> tsc -p tsconfig.json --noEmit
> @dwt/mobile@0.0.0 typecheck
> tsc -p tsconfig.json --noEmit
> @dwt/shared@0.0.0 typecheck
> tsc -p tsconfig.json --noEmit
> disney-world-tracker@0.0.0 test
> @dwt/api@0.0.0 test
> vitest --run --coverage
 Test Files  717 passed (717)
      Tests  5833 passed (5833)
   Start at  23:20:30
   Duration  169.35s (transform 82.09s, setup 0ms, import 1276.93s, tests 2679.57s, environment 229ms)
> @dwt/mobile@0.0.0 test
> jest
Test Suites: 402 passed, 402 total
Tests:       3404 passed, 3404 total
Snapshots:   2 passed, 2 total
Time:        162.221 s
Ran all test suites.
> @dwt/shared@0.0.0 test
> vitest --run
 Test Files  68 passed (68)
      Tests  976 passed (976)
   Start at  23:26:07
   Duration  4.49s (transform 17.62s, setup 0ms, import 62.12s, tests 6.52s, environment 16ms)
VERIFY_EXIT 0
```

The output has no `error TS` and no `does not meet threshold` lines. The `waitArchive.livedb.test.ts` file ran against `dwt-postgres`: 36 passed, none skipped. A green gate means nothing is broken. The behavior → test map above is the evidence that the new behavior is covered.
