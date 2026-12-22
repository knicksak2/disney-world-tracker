# Wait-model over-prediction investigation (read-only)

Status: F1-F6 written by the investigate workflow, which then stalled and was stopped (2026-12-20). F7-F8 were completed by the orchestrator session on 2026-12-20.

Scope: hosted Neon DB (apps/api/.env.dev), read-only; code read at HEAD 476b841 (local develop, not deployed).
Note: repo memory `wait-forecast-challenger-scoring-gotchas` does not exist in ~/.kiro/memories (22 memories, none match); only `query-dev-neon-db-from-powershell` was found and used.

## Findings log

### F1. Headline reproduced (confirmed 2026-12-19 query)
Post-fix scored rows (`forecasted_at >= 2026-11-13T06:00Z`, `error IS NOT NULL`), dates 2026-11-15..12-18:
| park | n | avg pred | avg obs | bias | MAE | % too high |
|---|---|---|---|---|---|---|
| AK | 720 | 34.2 | 29.4 | +4.83 | 12.40 | 64 |
| EPCOT | 978 | 74.3 | 53.9 | +20.33 | 24.12 | 86 |
| HS | 1597 | 55.1 | 40.0 | +15.14 | 19.51 | 80 |
| MK | 2050 | 48.0 | 34.3 | +13.70 | 16.72 | 84 |
Neon `wait_forecast_log` columns today: experience_id,date,hour,lead_days,predicted_wait_minutes,forecasted_at,challenger_wait_minutes,observed_wait_minutes,error,challenger_error (no raw_* columns). `wait_forecast_accuracy`: mae,bias,sample_count,challenger_* (no raw_*).

### F2. Slices (bias = avg error, min)
- Lead: flat. MK +13.6/+12.9/+14.7 (lead 1/3/7); HS +13.5/+14.7/+17.5; EPCOT +19.1/+19.0/+23.1; AK +4.4/+3.9/+6.2. Not a lead-time problem.
- Hour: MK +12.8/+9.7/+8.4/+17.3 (10/13/16/19); HS +20.6/+16.5/+6.1/+14.2; EPCOT +24.8/+26.9/+20.5/+15.5; AK +8.4/+6.7/-2.0/+1.3. Present at every hour at MK/HS/EPCOT.
- ISO weekday (1=Mon): MK +7.1 (Tue) .. +24.6 (Sat); HS +7.4 (Wed) .. +38.6 (Sat); EPCOT +9.5 (Thu) .. +39.7 (Mon); AK -2.3 (Tue) .. +22.7 (Sat). Positive on every weekday at MK/HS/EPCOT.
- Week (Mon start) MK/HS/EPCOT/AK: 11-16 +13.1/+18.2/+28.9/+10.2; 11-23 (Thanksgiving) +15.3/+24.6/+36.5/+6.3; 11-30 +12.0/+12.7/+16.3/+4.5; 12-07 +11.6/+5.3/+4.3/-0.4; 12-14 +19.1/+8.8/+2.9/+11.7.
  - EPCOT and HS: concentrated in the two Thanksgiving-window weeks; EPCOT falls to +3-4 in December.
  - MK: steady +12 to +19 every week, including December. Not a holiday-only effect.

### F3. Scoring coverage is low and uneven (selection effect)
Only ~1/3 of logged rows with an elapsed date are scored (unscored = no `wait_archive` row for that experience/date/hour; derivedStatsService.ts `reconcileWaitForecasts`, "unmatched").
- Scored / logged at hour 10: MK 532/1688, HS 375/850, EPCOT 249/564, AK 285/658. Hour 19 is better (MK 912/1688, HS 799/850).
- By week (all parks): 11-23 1743/3360, 11-30 1642/3360, 12-07 1020/3360, 12-14 459/2400.
- Scored rows carry higher predictions than unscored ones at EPCOT (hour 10: 76.7 vs 66.9; hour 13: 80.4 vs 66.2), HS (63.2 vs 54.0 at 10) and AK; at MK the two are equal.
- So the pooled post-fix number over-weights Thanksgiving week and high-prediction rows at EPCOT/HS. Cause of the gaps: see F4.

### F4. Sampling gaps explain the low scoring coverage
`wait_archive` rows at hours 10/13/16/19 for the 43 tracked rides, per date (max about 37 rides x 4 = 148): full days (130-142 rows) only on 11-23, 11-24, 11-27, 11-30, 12-01, 12-02, 12-09; most other days have 21-30 rows across only 5-8 distinct hours. Average samples per archived hour is 4-6 (10-minute cadence). So the scored set is dominated by the handful of days the sampler ran all day, and 4 of those 7 days are in the Thanksgiving window. Cause of the sparse days not traced (likely keep-alive/sampler gaps); it is a scoring-coverage problem, not the over-prediction itself (the bias is present on sparse and full weeks alike, F2).

### F5. Main cause: the crowd factor fed to the wait path is inflated, the ride buckets are not
Code path: `predictionService.getDaySnapshotWithRaw` -> `selectTier({ seasonBucket, ..., forecastIndex: rawForecast })` (waitMath.ts `selectTier`). Tier 1 (season bucket with >= 30 samples) returns `bucket.wait * clamp(rawForecast / bucket.avgCrowdIndex, 0.4, 2.0)`. 88-100% of scored rows use tier 1 (season 3 = Oct-Dec).

Scored rows joined to their tier-1 bucket (`experience_season_hour`, season 3, same weekday/hour):
| park | n | predicted / bucket wait | observed / bucket wait | bucket avg_crowd_index | % tier 1 |
|---|---|---|---|---|---|
| MK | 2050 | 1.62 | 1.09 | 1.05 | 96 |
| HS | 1597 | 1.52 | 1.05 | 0.92 | 100 |
| EPCOT | 978 | 1.43 | 1.01 | 1.02 | 99 |
| AK | 720 | 1.45 | 1.11 | 0.90 | 88 |
The bucket itself is close to reality (observed runs 1-11% ABOVE the bucket). The model multiplies it by about 1.4-1.6, while reality needed about 1.0-1.1. The excess is the crowd factor.

`computeRawForecast` (predictionService.ts) reconstructed for 2026-11-15..12-18 from `park_schedule_signals` + `park_crowd_index` + `seasonalPrior`, averaged over days (lead 1; leads 3/7 nearly identical):
| park | LL mult | hours mult | seasonal | feature model | history est (w) | raw forecast | observed crowd index | raw / observed |
|---|---|---|---|---|---|---|---|---|
| MK | 1.39 | 1.20 | 1.12 | 1.87 | 0.67 (0.25) | 1.57 | 0.99 | 1.67 |
| HS | 1.26 | 1.09 | 1.12 | 1.55 | 0.66 (0.25) | 1.33 | 0.90 | 1.52 |
| EPCOT | 1.20 | 1.06 | 1.12 | 1.46 | 0.98 (0.25) | 1.34 | 1.02 | 1.32 |
| AK | 0.98 | 0.98 | 1.12 | 1.10 | 0.73 (0.24) | 1.01 | 0.98 | 1.15 |
(Reconstruction ignores the R4.3 same-day live term for lead 1; it reproduces the logged calibrated crowd forecast after subtracting the measured crowd bias, e.g. MK 1.57 - 0.254 = 1.32 vs logged 1.32.)

Three inputs, all in `computeRawForecast` / `forecastIndex` (crowdForecast.ts), cause the inflation:
1. **LL price ratio against a hard-coded $25 median.** `trailingMedianPrice: 25, // Fallback typical price` is passed on every call; `llMultiplier = clamp(price / 25, 0.7, 1.4)`. Multi Pass prices (`park_schedule_signals`, monthly avg): MK $26.20 (Sep) -> $34.13 (Oct) -> $38.83 (Nov) -> $38.35 (Dec); HS $23.87 -> $30.29 -> $32.17 -> $32.90; EPCOT $20.00 -> $26.97 -> $29.43 -> $31.23; AK $15.77 -> $21.29 -> $24.30 -> $26.81. MK sits at the 1.4 clamp. Prices rose about 30-50% from September while the observed crowd index rose 0-10% (MK 0.91 -> 1.00 -> 0.96).
2. **Open hours against a hard-coded 12 h.** `typicalOpenHours: 12`; `hoursMultiplier = clamp(openHours / 12, 0.9, 1.2)`. MK is open 14.9-15.9 h on average, so it is at the 1.2 clamp on 77-100% of days in every month. This is a permanent +20% at MK that the seasonal buckets cannot absorb (tier 1 divides by the OBSERVED crowd level, not the forecast's own scale).
3. **Seasonal prior** (seasonalPrior.ts): 1.5 for Thanksgiving -4/+3 days (11-22..11-29), 1.0 otherwise until 12-20 (1.6). It explains the extra Thanksgiving-week bias at EPCOT/HS (F2) but not the steady MK bias.
The history term (comparable `park_crowd_index` days, mostly `seed` rows from 2024/2025 on a different scale, e.g. MK seed Nov-Dec 0.57-0.79 vs observed ~0.96-1.00) gets weight only `min(1, n/20)` = 0.20-0.25, so it pulls down but cannot offset factors 1 and 2.

Why AK is small: its LL price (~$24.5) is at the $25 median and its hours (11.7 h) are under 12, so its feature model is ~1.10 and raw forecast ~1.01, close to observed 0.98. AK's residual +4.8 comes from the factor plus noise, not from the price/hours terms.

### F6. The over-prediction appeared in October, when the factor inputs moved, not with holidays
All-time `wait_forecast_log` scored bias by month (pred/obs ratio): MK Sep +0.7 (1.02), Oct +14.0 (1.46), Nov +14.5 (1.45), Dec +13.1 (1.41); HS -6.3 (0.84), +6.4 (1.15), +13.5 (1.33), +10.0 (1.28); EPCOT -12.9 (0.76), +5.2 (1.10), +19.0 (1.35), +7.0 (1.13); AK -11.6 (0.62), -3.1 (0.89), +3.3 (1.11), +2.8 (1.13).
September had seasonalPrior 0.8 (off-peak) and low LL prices; from October the prior went to 1.0 and LL prices jumped. The logged crowd forecast (calibrated, lead 3) shows the same jump: MK Sep 0.87 -> Oct 1.26 -> Nov 1.37 vs observed 0.91 / 0.93 / 1.00.
Holiday answer to Q2a: Thanksgiving's 1.5 prior adds to EPCOT/HS bias that week, but MK was already +14 in October with no holiday prior. The holiday prior is a secondary contributor; the LL-price and open-hours terms are the primary one.

### F7. Animal Kingdom: the correction works per ride; AK's ride biases cancel out
Hypothesis tested: "the bias input is contaminated by pre-fix unpaired rows." Rejected. The pairing bug affected only the challenger column. The correction reads `wait_forecast_accuracy.bias`, the EMA of the served error, which the bug never touched.
Lead 1, stored bias / shift actually applied / real post-fix bias:
- AK: Flight of Passage +6.0 / +1.9 / +9.0; Kali +8.0 / +6.6 / +12.0; Na'vi +2.9 / +0.8 / +4.7; Everest +0.8 / +0.8 / +1.0; Pals meet +1.2 / +0.4 / +5.2; Bluey -0.8 / -3.3 / +4.5; Kilimanjaro Safaris -5.0 / -5.9 / -4.9.
- EPCOT: Frozen +15.9 / +13.2 / +22.9; Guardians +12.7 / +14.9 / +21.7; Remy +15.7 / +13.0 / +21.4; Test Track +14.6 / +13.1 / +19.7; Anna & Elsa +7.4 / +5.2 / +19.5; Soarin' +5.9 / +7.8 / +9.2.
At AK, Safaris is under-predicted and most other rides are over-predicted by small amounts, so the per-ride shifts average to about 0.1 min. That is correct per-ride behavior, not a defect.
Second effect, at every park: the stored EMA (250-370 samples) lags the real post-fix bias by about 3-12 min, so the correction under-corrects. This is a slow EMA, not a bug.

### F8. Ranked fixes
1. **Fix the crowd factor inputs (primary cause, F5/F6).** Verified in code at 476b841: `predictionService.ts:156` passes `trailingMedianPrice: 25, // Fallback typical price` and `:158` passes `typicalOpenHours: 12` on every call; `crowdForecast.ts:28/33` divide by them. Replace them with per-park trailing values (a real trailing median LL price, and typical open hours per park and season). Expected impact: the largest. MK's multiplier is about 1.62x the bucket where reality needed 1.09x, and the price and hours terms are both at their caps at MK.
   Verify: replay the F5 reconstruction for Sep-Dec with the new inputs. Raw forecast / observed crowd index should move from 1.15-1.67 to about 1.0 at all four parks, with no worse fit in September (when bias was near 0). Then score it forward before serving it.
   Also affects the published crowd calendar (the same `computeRawForecast`), which currently relies on the measured crowd bias to hide this.
2. **Re-baseline the 3A correction when fix 1 ships.** The correction's bias EMA reflects today's inflated model and moves slowly (F7). If raw predictions drop by about 13 min while MK/HS still subtract about 13 min, MK/HS will be under-predicted for weeks. Options: set `WAIT_BIAS_SERVED_PARKS` empty when fix 1 deploys and re-enable after the raw tally re-settles, or reset the raw tally at that deploy.
3. **Scoring coverage gaps (F3/F4).** Only about 1/3 of logged rows get scored, because `wait_archive` has full days on only 7 of about 34 dates. This skews every accuracy number toward the days the sampler ran all day (4 of 7 in Thanksgiving week). Cause not traced; repo memory `reminder-cron-render-cold-start` (Render cold starts / cron 503s) is the first lead.
4. **Seasonal prior** (Thanksgiving 1.5): secondary. Re-check after fix 1, since the other inflation stacked on it.
5. **EMA lag of the correction:** lowest priority. It shrinks once fix 1 removes most of the bias the EMA is chasing.

Effect on the MK/HS promotion (476b841, not deployed): it does not undercut it as a stopgap. Served MAE drops about 4-6 min at MK/HS today. But it treats the symptom of fix 1's cause and must be re-baselined when fix 1 lands (item 2).
