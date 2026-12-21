# 2026-12-15 — Holiday check: promoted 3A (MK/HS) and shadow 3A (AK/EPCOT)

**Read-only.** About 20–30 minutes to run and record. Does not promote or roll back anything by itself; any change it suggests is a separate, deliberate follow-up.

## Context

The 2026-11-10 check (`2026-11-10-shadow-challenger-promotion-check.md`, run 2026-11-12) found:

- Step 3A (`applyWaitBiasCorrection`) clearly beat the served prediction at **Magic Kingdom** (about 6 min lower MAE, 15/15 rides) and **Hollywood Studios** (about 2 min).
- At **EPCOT** it made no real difference (−1.05 / −0.06 / +0.88 min at leads 1/3/7 on clean rows). At **Animal Kingdom** it was worse at every lead (about +2 to +4 min).
- About 26% of forecast batches were **unpaired**: `upsertWaitForecastLogs`'s `ON CONFLICT` updated only `challenger_wait_minutes`. When the daily job ran twice in one day, the stored challenger came from a different run than the stored served value.
- Step 4 (crowd-bias variant) barely ran, because it only fills rows 3A left null. It is dormant; this check does not judge it.

Decisions taken after that check:

1. Fix the pairing bug.
2. Promote 3A for MK and HS only. Score bias against the **uncorrected** model output, so the correction does not cancel itself out. Keep the promoted park list changeable without a code deploy.
3. Keep EPCOT and AK in shadow. Look at their post-fix data in mid-December as a **first look, not a decision**: December is holiday-crowd data and may not represent a normal month.

## Fill in before running

These depend on changes that had not shipped when this runbook was written. Fill them in from the commits that shipped them.

```
FIX_DATE          = 2026-11-13T06:00:00Z   (fix 4c25bbd pushed to develop ~05:20 UTC, Render
                    auto-deploys develop; the daily capture runs ~12:00 UTC, so the first fixed
                    capture is the 2026-11-13 run. Step 0 confirms the deploy actually took.)
PROMOTION_DATE    = ____   (first forecasted_at after 3A promotion deployed, UTC)
Promoted parks    = ____   (expected: Magic Kingdom, Hollywood Studios; env var name: ____)
RAW_COL / RAW_ERR = ____   (log columns holding the uncorrected prediction and its error after promotion)
```

Replace `:fix_date`, `:promotion_date`, `<RAW_COL>` and `<RAW_ERR>` in the queries below. Run against the hosted Neon DB (`apps/api/.env.dev`), using the pattern in `docs/runbooks/README.md`.

If the fix or the promotion has not shipped, do only the parts that apply and record which parts were skipped and why.

## Step 0 — Confirm the pairing fix works in production

Within one `(experience_id, lead_days, forecasted_at)` batch, 3A gives a constant `predicted − challenger` offset and Step 4 gives a constant `challenger / predicted` ratio. After the fix, there should be no batches that are neither.

```sql
WITH b AS (
  SELECT l.experience_id, l.lead_days, l.forecasted_at, e.park,
         stddev_pop(l.predicted_wait_minutes - l.challenger_wait_minutes) AS sd_diff,
         stddev_pop(CASE WHEN l.predicted_wait_minutes > 0
                         THEN l.challenger_wait_minutes / l.predicted_wait_minutes END) AS sd_ratio
  FROM wait_forecast_log l JOIN experiences e ON e.id = l.experience_id
  WHERE l.challenger_wait_minutes IS NOT NULL AND l.challenger_wait_minutes > 0
    AND l.forecasted_at >= :fix_date
    AND e.park IN ('EPCOT', 'Animal Kingdom')
  GROUP BY 1, 2, 3, 4 HAVING count(*) >= 3)
SELECT park,
  SUM(CASE WHEN sd_diff < 0.01 THEN 1 ELSE 0 END) AS batches_offset_3a,
  SUM(CASE WHEN sd_diff >= 0.01 AND sd_ratio < 0.001 THEN 1 ELSE 0 END) AS batches_ratio_step4,
  SUM(CASE WHEN sd_diff >= 0.01 AND (sd_ratio IS NULL OR sd_ratio >= 0.001) THEN 1 ELSE 0 END) AS batches_other
FROM b GROUP BY park ORDER BY park;
```

- Expected: `batches_other = 0`. (Before the fix it was 143 at EPCOT and 174 at AK.)
- If it is not 0, the fix is not working. Record the counts, skip Step 2, and treat fixing it as the priority.
- This query is scoped to the shadow parks. At promoted parks the meaning of the columns changes with promotion; Step 1 covers those.

## Step 1 — MK/HS: is the promoted correction still beating the raw model?

Compare the served (corrected) error with the raw model's error on the same rows, after promotion.

```sql
SELECT e.park, l.lead_days,
       COUNT(*) AS n,
       COUNT(DISTINCT l.experience_id) AS rides,
       ROUND(AVG(ABS(l.error))::numeric, 2)     AS served_corrected_mae,
       ROUND(AVG(ABS(l.<RAW_ERR>))::numeric, 2) AS raw_mae,
       ROUND(AVG(l.error)::numeric, 2)          AS served_corrected_bias,
       ROUND(AVG(l.<RAW_ERR>)::numeric, 2)      AS raw_bias
FROM wait_forecast_log l JOIN experiences e ON e.id = l.experience_id
WHERE l.forecasted_at >= :promotion_date
  AND e.park IN ('Magic Kingdom', 'Hollywood Studios')
  AND l.error IS NOT NULL AND l.<RAW_ERR> IS NOT NULL
GROUP BY 1, 2 ORDER BY 1, 2;
```

Also check by week, to see whether the gain holds through the holiday weeks (Thanksgiving week, early December party nights):

```sql
SELECT e.park, date_trunc('week', l.date)::date AS week,
       COUNT(*) AS n,
       ROUND(AVG(ABS(l.error))::numeric, 2)     AS served_corrected_mae,
       ROUND(AVG(ABS(l.<RAW_ERR>))::numeric, 2) AS raw_mae
FROM wait_forecast_log l JOIN experiences e ON e.id = l.experience_id
WHERE l.forecasted_at >= :promotion_date
  AND e.park IN ('Magic Kingdom', 'Hollywood Studios')
  AND l.error IS NOT NULL AND l.<RAW_ERR> IS NOT NULL
GROUP BY 1, 2 ORDER BY 1, 2;
```

How to read it:

| Result | Meaning |
|---|---|
| Corrected MAE clearly below raw at most leads and weeks | The correction holds through the holidays. Keep it. |
| Gap gone or reversed only in one sharp week | The correction is probably lagging a sudden crowd shift. Note it; the ±15-min clamp limits harm. Not a reason to roll back by itself. |
| Corrected worse than raw across most weeks | Consider rolling back that park via the park list. Record the evidence first. |
| `served_corrected_bias` shrinks toward 0 **and** `raw_bias` also shrinks | Check that bias is really being scored on the raw output. If the correction's input bias tracks the corrected error, the self-cancelling loop the promotion was designed to avoid is present. |

## Step 2 — EPCOT/AK: first look at clean shadow data (no decision)

Post-fix rows only. Do **not** use `wait_forecast_accuracy` for this; it still contains pre-fix unpaired rows.

```sql
SELECT e.park, l.lead_days,
       COUNT(*) AS n,
       COUNT(DISTINCT l.experience_id) AS rides,
       ROUND(AVG(ABS(l.error))::numeric, 2)            AS served_mae,
       ROUND(AVG(ABS(l.challenger_error))::numeric, 2) AS challenger_mae,
       ROUND(AVG(l.error)::numeric, 2)                 AS served_bias,
       ROUND(AVG(l.challenger_error)::numeric, 2)      AS challenger_bias
FROM wait_forecast_log l JOIN experiences e ON e.id = l.experience_id
WHERE l.forecasted_at >= :fix_date
  AND e.park IN ('EPCOT', 'Animal Kingdom')
  AND l.error IS NOT NULL AND l.challenger_error IS NOT NULL
GROUP BY 1, 2 ORDER BY 1, 2;
```

Per-ride consistency:

```sql
WITH r AS (
  SELECT l.experience_id, e.park, l.lead_days, COUNT(*) AS n,
         AVG(ABS(l.error)) AS s, AVG(ABS(l.challenger_error)) AS c
  FROM wait_forecast_log l JOIN experiences e ON e.id = l.experience_id
  WHERE l.forecasted_at >= :fix_date
    AND e.park IN ('EPCOT', 'Animal Kingdom')
    AND l.error IS NOT NULL AND l.challenger_error IS NOT NULL
  GROUP BY 1, 2, 3)
SELECT park, lead_days, COUNT(*) AS rides,
       SUM(CASE WHEN c < s THEN 1 ELSE 0 END) AS challenger_better,
       SUM(CASE WHEN c > s THEN 1 ELSE 0 END) AS challenger_worse,
       MIN(n) AS min_rows_per_ride
FROM r GROUP BY 1, 2 ORDER BY 1, 2;
```

Expect thin data: about 3–4 weeks of clean rows, fewest at lead 7. Many rides will be under the usual 30-sample bar. Record direction, not a verdict.

| Result | What to record |
|---|---|
| Challenger clearly better at most leads/rides | "Trending positive on holiday data." Re-check mid-to-late January on non-holiday data before considering promotion. |
| Flat or mixed | "No signal yet." Re-check in January. |
| Challenger worse at most leads/rides (as in November) | Two consistent negative reads. Reasonable to mark that park "do not promote"; a negative result on noisier data is still informative. |

## Record here

```
Date run: 2026-12-19 (4 days late), against hosted Neon (.env.dev), read-only.
FIX_DATE / PROMOTION_DATE / promoted parks / raw columns used:
  FIX_DATE = 2026-11-13T06:00:00Z. PROMOTION_DATE, promoted parks, raw columns: n/a.
  The MK/HS 3A promotion has NOT shipped (no commit after 4c25bbd); all four parks are
  still in shadow. Data health: last capture 2026-12-19 12:00 UTC, 31 capture days since
  FIX_DATE, 17,280 log rows post-fix, 5,345 scored, last scored date 2026-12-18.

Step 0 — unpaired batches after fix:  EPCOT 0  AK 0   (expected 0)
  Also 0 at MK (1,910 batches) and HS (972). Every post-fix batch at every park is a
  constant 3A offset (EPCOT 648, AK 748); no Step 4 batches. The pairing fix is live.

Step 1 — SKIPPED as written: promotion not shipped, so there is no corrected-vs-raw pair.
  Stand-in: Step 2's shadow queries run for MK/HS (served / challenger MAE, post-fix):
  MK  lead 1: 16.58 / 10.66   lead 3: 16.07 / 11.52   lead 7: 17.57 / 11.17   rides 14 better / 1 worse
  HS  lead 1: 17.86 / 13.95   lead 3: 19.59 / 16.07   lead 7: 21.24 / 16.31   rides 9 better / 0 worse
  Bias served / challenger: MK about +13 to +15 / +0.5 to +1.6; HS about +13 to +17 / +3 to +7.
  Weekly: challenger better every week at MK (Thanksgiving week 20.73 / 15.28). HS tied
  in the week of 2026-12-07 (13.83 / 13.83), better in every other week.
  Bias scored on raw output (no self-cancelling)?  n/a (not promoted)
  Decision: the November "promote 3A for MK and HS" decision is reconfirmed on holiday
  data. Still needs building.

Step 2 — EPCOT/AK, served vs challenger MAE by lead (post-fix only):
  EPCOT lead 1: 22.83 / 17.29   lead 3: 23.25 / 18.55   lead 7: 26.46 / 21.52   better/worse rides: 6/0 at every lead
  AK    lead 1: 12.27 / 11.89   lead 3: 12.05 / 11.85   lead 7: 12.88 / 12.57   better/worse rides: 4/3 at every lead
  Rows per ride: EPCOT min 30 (avg 52-57), AK min 29 (avg 34-35).
  Weekly EPCOT (served / challenger): 11-16 29.05/21.36, 11-23 36.80/28.30, 11-30 19.27/13.53,
    12-07 12.42/12.59, 12-14 16.01/16.57. The gain sits in the Thanksgiving weeks; the
    last two weeks are flat to slightly worse.
  Weekly AK: 11-23 17.65/18.01 (worse), 11-30 8.77/7.83, 12-07 8.04/7.79, 12-14 12.59/11.13.
  Direction: EPCOT positive on holiday data, but it fades in December. AK no signal (gain
    of about 0.2-0.4 min, 4 of 7 rides). Neither is a November-style negative read.

Action taken this run: none (observation only; no code or spec changed).
Next check-in date (January, non-holiday data): about 2027-01-20 to 2027-01-27, after the
  holiday weeks age out. Judge EPCOT/AK on rows dated 2027-01-05 onward.
Anything anomalous:
  1. Served bias is large and positive at every park (MK/HS +13 to +17, EPCOT +19 to +23,
     AK +4 to +6). Served MAE at EPCOT (about 23) is well above November's 14, so holiday
     crowds widened the base model's error at every park.
  2. November said AK was worse at every lead on clean 3A rows. Post-fix AK is roughly flat.
     November's clean-row read probably still carried noise from the pairing bug.
  3. Step 4 wrote no rows post-fix, as expected (3A owns the shared column).
```
