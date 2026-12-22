# Report: fix the inflated crowd factor (crowd-calendar R21)

## Backtest

Evidence of record for FEAT-001 (plan item 4). Code under test: commit `d6c3190` on `fix/crowd-factor-inputs` (shipped `crowdFactorInputs.ts`, `seasonalPrior.ts`, `crowdForecast.ts` imported by absolute `file:///` URL). Old model: `forecastIndex` with `trailingMedianPrice: 25`, `typicalOpenHours: 12`, `openHours` = target hours ?? 12, and the seasonal prior from `476b841` (`backtest/seasonalPrior.base.ts`, September 0.8).

Script: `c:\Users\knick\dev\disney-app\.agents\tasks\fix-crowd-factor-inputs\backtest\backtest.mts`, run from the worktree root as `cmd /c "npx tsx ...\backtest\backtest.mts > ...\backtest\out.txt 2>&1"`. Exit code 0. Output: `backtest\out.txt` (pasted below without the pg sslmode warning). Run 2026-12-21 against Neon.

Connection: `new Client({ connectionString, statement_timeout: 60000, query_timeout: 65000, connectionTimeoutMillis: 20000 })`, then `SET statement_timeout = '60s'` and `SET default_transaction_read_only = on`; the script reads back `SHOW default_transaction_read_only` and printed `on`. Nothing was written.

### Gate verdicts (shipped variant)

| gate | MK | EPCOT | HS | AK | verdict |
|---|---|---|---|---|---|
| G1a Sep-Dec raw/obs in [0.90, 1.12] (lead 3) | 1.387 -> 1.007 | 1.070 -> 1.046 | 1.204 -> 1.078 | 0.881 -> 1.093 | PASS |
| G1b Nov15-Dec18 abs(raw/obs - 1) <= max(0.10, old/2) | 0.588 -> 0.012 (<= 0.294) | 0.310 -> 0.054 (<= 0.155) | 0.467 -> 0.150 (<= 0.234) | 0.075 -> 0.067 (<= 0.100) | PASS |
| G2 September wait MAE new <= old | 8.07 -> 7.95 | 14.81 -> 10.76 | 10.42 -> 9.94 | 13.80 -> 9.82 | PASS |
| G3 Sep-Dec wait MAE new <= old | 13.21 -> 8.92 | 15.81 -> 12.35 | 13.22 -> 10.75 | 11.79 -> 11.42 | PASS |

September wait bias (reported, not gated): MK +0.70 -> -2.53, EPCOT -12.89 -> -0.95, HS -6.35 -> -2.95, AK -11.61 -> -1.69 minutes. Sep-Dec wait bias: MK +9.05 -> -0.42, EPCOT +1.92 -> +3.16, HS +3.82 -> +0.35, AK -4.51 -> +3.21.

All three gates pass at all four parks. FEAT-002 may proceed.

### Queries (verbatim), `$1 = ['Magic Kingdom','EPCOT','Hollywood Studios','Animal Kingdom']`

- Q1 `SELECT park, to_char(date,'YYYY-MM-DD') AS d, open_time, close_time, extended_evening, ll_multipass_price_cents FROM park_schedule_signals WHERE park = ANY($1) AND date BETWEEN '2026-07-01' AND '2026-12-18'` (548 rows)
- Q2 `SELECT park, to_char(date,'YYYY-MM-DD') AS d, crowd_index, source, sample_count FROM park_crowd_index WHERE park = ANY($1)` (4,290 rows)
- Q3 `SELECT e.park, l.experience_id, to_char(l.date,'YYYY-MM-DD') AS d, l.hour, l.lead_days, l.predicted_wait_minutes, l.observed_wait_minutes FROM wait_forecast_log l JOIN experiences e ON e.id = l.experience_id WHERE l.date BETWEEN '2026-09-01' AND '2026-12-18' AND l.error IS NOT NULL AND e.park = ANY($1)` (34,278 rows)
- Q4 `SELECT park, to_char(date,'YYYY-MM-DD') AS d, lead_days, forecast_index FROM crowd_forecast_log WHERE date BETWEEN '2026-09-01' AND '2026-12-18' AND park = ANY($1)` (2,144 rows)

### Replay rule

For each park, date D (Sep 1 - Dec 18 2026) and lead L:

- Capture day C = D - L. Comparables are the Q2 rows (seed or observed, non-null index) with date < C and month within +/-1 of D's month, passed through the shipped `selectComparableIndices(new Date(`${D}T12:00:00-04:00`), rows)`; history estimate = their mean, sample count = their count.
- Old raw = `forecastIndex` with the old inputs above. New raw = `forecastIndex(buildForecastFeatures({ targetDateKey: D, scheduleRows: <park's Q1 rows>, seasonalPriorValue, historyEstimate, comparableSampleCount, biasCorrection: 0 }))`.
- Variants: `old`; `inputs` (per-park trailing medians and fallbacks, decisions 1-5, base prior, no damping); `inputsR25` (inputs plus prior^0.5 on priced days, base prior); `shipped` (inputs, damping and the September prior 1.0).
- Crowd: raw compared with the Q2 `observed` index for D (days without an observed row are skipped: AK has 103 days, the others 109). Tables use lead 3; leads 1 and 7 are in the appendix.
- Waits: every Q3 row. Old = logged `predicted_wait_minutes`. New = `max(0, round(logged * newRaw / oldRaw))` with both raws at the row's own lead.

Approximations:

1. The exact-index shortcut is skipped (D was in the future at C; seed rows end 2026-07-30).
2. The R4.3 same-day term is omitted from both models, so at lead 1 it is assumed to cancel in the ratio.
3. Schedule rows are as stored today. A price or hours revision after capture day is not modelled.
4. The wait rescale assumes the `crowdMultiplier` clamp [0.4, 2.0] does not bind and the tier selection does not change. The logged predictions were served raw: no 3A correction was served before Dec 18, because 476b841 was never deployed.
5. Crowd figures are the raw forecast (the value the wait path consumes, R7.7). The R7.4 calibration is excluded.

### Sanity check and its result

The pre-registered check was median(oldRaw - logged `forecast_index`) per park and month at lead 3, inside [-0.05, 0.35]. MK and HS are inside the bound in every month. EPCOT Sep (-0.088), EPCOT Oct (-0.063), AK Sep (-0.112) and AK Oct (-0.144) fall below it.

I investigated before trusting the tables (`backtest\sanity-probe.mts`, output `backtest\sanity-out.txt`). The logged value is the calibrated forecast, which is the raw forecast minus the R7.4 bias measured at capture. The bound assumed that bias was positive. In Sep-Oct the old model under-predicted EPCOT and AK (old raw - observed: EPCOT Sep -0.251, AK Sep -0.322, AK Oct -0.131), so their measured bias was negative and the logged value sat above the raw value. The bias implied by the data, mean(oldRaw - obs) - mean(logged - obs), is EPCOT Sep -0.083, Oct -0.064, AK Sep -0.120, Oct -0.141. That matches the medians (-0.088, -0.063, -0.112, -0.144) to within 0.01. The per-month spread is tight (EPCOT Sep p10..p90 = -0.170..-0.010; AK Oct -0.197..-0.070), so a small number of mis-reconstructed days cannot explain it.

Conclusion: the reconstruction of the old raw is consistent with what production logged. The four out-of-bound cells come from the sign of the R7.4 bias, not from a replay error. The wait replay does not read `crowd_forecast_log` at all. The script reports the bound verdict and exits non-zero only when a gate fails.

### Notes for later steps

- AK is the one park that gets worse in some months. Oct wait MAE goes 10.41 -> 12.68 and Nov 12.10 -> 12.99; Oct crowd raw/obs goes 0.86 -> 1.18. The cause is out-of-scope finding (b): AK's trailing median lags a steadily rising price. AK Sep-Dec still improves (11.79 -> 11.42).
- HS Nov15-Dec18 raw/obs is 1.15, which passes G1b (bound 0.234) but is the largest remaining over-forecast. EPCOT Nov wait bias is still +6.65 min.
- R2.5 damping is the main improvement at EPCOT and HS in Nov (EPCOT Nov wait MAE: inputs 16.93 -> inputsR25 13.78). The September prior change is what keeps G2 passing at MK: MK Sep wait MAE is 9.00 with inputs only, 8.40 with inputsR25 and 7.95 shipped, against 8.07 for the old model.

### Script output (literal, `backtest\out.txt` without the pg sslmode warning)

See https://www.postgresql.org/docs/current/libpq-ssl.html for libpq SSL mode definitions.
(Use `node --trace-warnings ...` to show where the warning was created)
connection default_transaction_read_only=on; rows Q1=548 Q2=4290 Q3=34278 Q4=2144

### Sanity: median(oldRaw - logged crowd_forecast_log.forecast_index), lead 3 (pre-registered bound [-0.05, 0.35])
| park | month | n | median | in range | mean(logged - obs) | mean(oldRaw - obs) |
|---|---|---|---|---|---|---|
| Magic Kingdom | Sep | 30 | +0.095 | yes | -0.045 | +0.057 |
| Magic Kingdom | Oct | 31 | +0.086 | yes | +0.323 | +0.417 |
| Magic Kingdom | Nov | 30 | +0.191 | yes | +0.364 | +0.571 |
| Magic Kingdom | Dec1-18 | 18 | +0.237 | yes | +0.194 | +0.462 |
| EPCOT | Sep | 30 | -0.088 | NO | -0.168 | -0.251 |
| EPCOT | Oct | 31 | -0.063 | NO | +0.158 | +0.094 |
| EPCOT | Nov | 30 | +0.063 | yes | +0.253 | +0.315 |
| EPCOT | Dec1-18 | 18 | +0.142 | yes | +0.029 | +0.170 |
| Hollywood Studios | Sep | 30 | +0.022 | yes | -0.073 | -0.063 |
| Hollywood Studios | Oct | 31 | +0.019 | yes | +0.186 | +0.203 |
| Hollywood Studios | Nov | 30 | +0.089 | yes | +0.253 | +0.347 |
| Hollywood Studios | Dec1-18 | 18 | +0.183 | yes | +0.137 | +0.316 |
| Animal Kingdom | Sep | 30 | -0.112 | NO | -0.202 | -0.322 |
| Animal Kingdom | Oct | 31 | -0.144 | NO | +0.010 | -0.131 |
| Animal Kingdom | Nov | 30 | -0.030 | yes | +0.150 | +0.114 |
| Animal Kingdom | Dec1-18 | 18 | +0.018 | yes | -0.070 | -0.050 |

### Gates (shipped vs old)
| gate | park | old | shipped | bound | pass |
|---|---|---|---|---|---|
| G1 Sep-Dec raw/obs | Magic Kingdom | 1.387 | 1.007 | [0.90, 1.12] | PASS |
| G1 Nov15-Dec18 abs(raw/obs-1) | Magic Kingdom | 0.588 | 0.012 | <= 0.294 | PASS |
| G2 Sep wait MAE | Magic Kingdom | 8.07 (bias +0.70) | 7.95 (bias -2.53) | new <= old | PASS |
| G3 Sep-Dec wait MAE | Magic Kingdom | 13.21 | 8.92 | new <= old | PASS |
| G1 Sep-Dec raw/obs | EPCOT | 1.070 | 1.046 | [0.90, 1.12] | PASS |
| G1 Nov15-Dec18 abs(raw/obs-1) | EPCOT | 0.310 | 0.054 | <= 0.155 | PASS |
| G2 Sep wait MAE | EPCOT | 14.81 (bias -12.89) | 10.76 (bias -0.95) | new <= old | PASS |
| G3 Sep-Dec wait MAE | EPCOT | 15.81 | 12.35 | new <= old | PASS |
| G1 Sep-Dec raw/obs | Hollywood Studios | 1.204 | 1.078 | [0.90, 1.12] | PASS |
| G1 Nov15-Dec18 abs(raw/obs-1) | Hollywood Studios | 0.467 | 0.150 | <= 0.234 | PASS |
| G2 Sep wait MAE | Hollywood Studios | 10.42 (bias -6.35) | 9.94 (bias -2.95) | new <= old | PASS |
| G3 Sep-Dec wait MAE | Hollywood Studios | 13.22 | 10.75 | new <= old | PASS |
| G1 Sep-Dec raw/obs | Animal Kingdom | 0.881 | 1.093 | [0.90, 1.12] | PASS |
| G1 Nov15-Dec18 abs(raw/obs-1) | Animal Kingdom | 0.075 | 0.067 | <= 0.100 | PASS |
| G2 Sep wait MAE | Animal Kingdom | 13.80 (bias -11.61) | 9.82 (bias -1.69) | new <= old | PASS |
| G3 Sep-Dec wait MAE | Animal Kingdom | 11.79 | 11.42 | new <= old | PASS |

SANITY (pre-registered bound) OUT OF BOUND: EPCOT Sep, EPCOT Oct, Animal Kingdom Sep, Animal Kingdom Oct; GATES ALL PASS

### Crowd, lead 3: avg raw (raw/obs, ratio of means)
| park | bucket | n days | avg obs | old | inputs | inputsR25 | shipped |
|---|---|---|---|---|---|---|---|
| Magic Kingdom | Sep | 30 | 0.912 | 0.969 (1.06) | 0.763 (0.84) | 0.801 (0.88) | 0.864 (0.95) |
| Magic Kingdom | Oct | 31 | 0.933 | 1.350 (1.45) | 1.020 (1.09) | 1.020 (1.09) | 1.020 (1.09) |
| Magic Kingdom | Nov | 30 | 1.002 | 1.573 (1.57) | 1.081 (1.08) | 1.020 (1.02) | 1.020 (1.02) |
| Magic Kingdom | Dec1-18 | 18 | 0.949 | 1.411 (1.49) | 0.890 (0.94) | 0.890 (0.94) | 0.890 (0.94) |
| Magic Kingdom | Sep-Dec | 109 | 0.949 | 1.316 (1.39) | 0.945 (1.00) | 0.938 (0.99) | 0.955 (1.01) |
| Magic Kingdom | Nov15-Dec18 | 34 | 0.986 | 1.566 (1.59) | 1.029 (1.04) | 0.975 (0.99) | 0.975 (0.99) |
| EPCOT | Sep | 30 | 1.067 | 0.816 (0.76) | 0.934 (0.88) | 0.976 (0.91) | 1.047 (0.98) |
| EPCOT | Oct | 31 | 1.028 | 1.121 (1.09) | 1.155 (1.12) | 1.155 (1.12) | 1.155 (1.12) |
| EPCOT | Nov | 30 | 1.032 | 1.347 (1.31) | 1.194 (1.16) | 1.129 (1.09) | 1.129 (1.09) |
| EPCOT | Dec1-18 | 18 | 1.030 | 1.201 (1.17) | 0.971 (0.94) | 0.971 (0.94) | 0.971 (0.94) |
| EPCOT | Sep-Dec | 109 | 1.040 | 1.112 (1.07) | 1.075 (1.03) | 1.068 (1.03) | 1.088 (1.05) |
| EPCOT | Nov15-Dec18 | 34 | 1.024 | 1.341 (1.31) | 1.136 (1.11) | 1.079 (1.05) | 1.079 (1.05) |
| Hollywood Studios | Sep | 30 | 0.889 | 0.826 (0.93) | 0.794 (0.89) | 0.835 (0.94) | 0.902 (1.01) |
| Hollywood Studios | Oct | 31 | 0.940 | 1.143 (1.22) | 1.054 (1.12) | 1.054 (1.12) | 1.054 (1.12) |
| Hollywood Studios | Nov | 30 | 0.999 | 1.345 (1.35) | 1.151 (1.15) | 1.081 (1.08) | 1.081 (1.08) |
| Hollywood Studios | Dec1-18 | 18 | 0.832 | 1.148 (1.38) | 0.910 (1.09) | 0.910 (1.09) | 0.910 (1.09) |
| Hollywood Studios | Sep-Dec | 109 | 0.924 | 1.112 (1.20) | 0.985 (1.07) | 0.978 (1.06) | 0.996 (1.08) |
| Hollywood Studios | Nov15-Dec18 | 34 | 0.904 | 1.327 (1.47) | 1.102 (1.22) | 1.040 (1.15) | 1.040 (1.15) |
| Animal Kingdom | Sep | 30 | 0.951 | 0.629 (0.66) | 0.834 (0.88) | 0.874 (0.92) | 0.939 (0.99) |
| Animal Kingdom | Oct | 31 | 0.932 | 0.801 (0.86) | 1.099 (1.18) | 1.099 (1.18) | 1.099 (1.18) |
| Animal Kingdom | Nov | 26 | 0.939 | 1.053 (1.12) | 1.189 (1.27) | 1.116 (1.19) | 1.116 (1.19) |
| Animal Kingdom | Dec1-18 | 16 | 0.979 | 0.929 (0.95) | 0.961 (0.98) | 0.961 (0.98) | 0.961 (0.98) |
| Animal Kingdom | Sep-Dec | 103 | 0.947 | 0.834 (0.88) | 1.023 (1.08) | 1.016 (1.07) | 1.035 (1.09) |
| Animal Kingdom | Nov15-Dec18 | 28 | 0.985 | 1.059 (1.08) | 1.119 (1.14) | 1.051 (1.07) | 1.051 (1.07) |

### Crowd, lead 3: MAE / bias (raw - observed)
| park | bucket | n days | old | inputs | inputsR25 | shipped |
|---|---|---|---|---|---|---|
| Magic Kingdom | Sep | 30 | 0.152 / +0.057 | 0.193 / -0.149 | 0.150 / -0.111 | 0.123 / -0.048 |
| Magic Kingdom | Oct | 31 | 0.427 / +0.417 | 0.210 / +0.087 | 0.210 / +0.087 | 0.210 / +0.087 |
| Magic Kingdom | Nov | 30 | 0.574 / +0.571 | 0.224 / +0.079 | 0.195 / +0.017 | 0.195 / +0.017 |
| Magic Kingdom | Dec1-18 | 18 | 0.462 / +0.462 | 0.176 / -0.059 | 0.176 / -0.059 | 0.176 / -0.059 |
| Magic Kingdom | Sep-Dec | 109 | 0.397 / +0.368 | 0.203 / -0.004 | 0.184 / -0.011 | 0.176 / +0.007 |
| Magic Kingdom | Nov15-Dec18 | 34 | 0.580 / +0.580 | 0.220 / +0.043 | 0.195 / -0.011 | 0.195 / -0.011 |
| EPCOT | Sep | 30 | 0.261 / -0.251 | 0.167 / -0.133 | 0.126 / -0.091 | 0.110 / -0.021 |
| EPCOT | Oct | 31 | 0.150 / +0.094 | 0.156 / +0.127 | 0.156 / +0.127 | 0.156 / +0.127 |
| EPCOT | Nov | 30 | 0.325 / +0.315 | 0.213 / +0.163 | 0.148 / +0.098 | 0.148 / +0.098 |
| EPCOT | Dec1-18 | 18 | 0.197 / +0.170 | 0.142 / -0.059 | 0.142 / -0.059 | 0.142 / -0.059 |
| EPCOT | Sep-Dec | 109 | 0.236 / +0.072 | 0.172 / +0.034 | 0.143 / +0.028 | 0.139 / +0.048 |
| EPCOT | Nov15-Dec18 | 34 | 0.332 / +0.318 | 0.222 / +0.112 | 0.165 / +0.055 | 0.165 / +0.055 |
| Hollywood Studios | Sep | 30 | 0.134 / -0.063 | 0.139 / -0.095 | 0.113 / -0.054 | 0.116 / +0.013 |
| Hollywood Studios | Oct | 31 | 0.216 / +0.203 | 0.148 / +0.114 | 0.148 / +0.114 | 0.148 / +0.114 |
| Hollywood Studios | Nov | 30 | 0.390 / +0.347 | 0.299 / +0.153 | 0.256 / +0.083 | 0.256 / +0.083 |
| Hollywood Studios | Dec1-18 | 18 | 0.332 / +0.316 | 0.177 / +0.078 | 0.177 / +0.078 | 0.177 / +0.078 |
| Hollywood Studios | Sep-Dec | 109 | 0.261 / +0.188 | 0.192 / +0.061 | 0.173 / +0.053 | 0.174 / +0.072 |
| Hollywood Studios | Nov15-Dec18 | 34 | 0.431 / +0.423 | 0.258 / +0.197 | 0.220 / +0.136 | 0.220 / +0.136 |
| Animal Kingdom | Sep | 30 | 0.323 / -0.322 | 0.170 / -0.117 | 0.159 / -0.077 | 0.160 / -0.012 |
| Animal Kingdom | Oct | 31 | 0.175 / -0.131 | 0.201 / +0.166 | 0.201 / +0.166 | 0.201 / +0.166 |
| Animal Kingdom | Nov | 26 | 0.218 / +0.114 | 0.292 / +0.249 | 0.242 / +0.177 | 0.242 / +0.177 |
| Animal Kingdom | Dec1-18 | 16 | 0.181 / -0.050 | 0.178 / -0.018 | 0.178 / -0.018 | 0.178 / -0.018 |
| Animal Kingdom | Sep-Dec | 103 | 0.230 / -0.112 | 0.211 / +0.076 | 0.196 / +0.069 | 0.196 / +0.088 |
| Animal Kingdom | Nov15-Dec18 | 28 | 0.260 / +0.074 | 0.285 / +0.134 | 0.240 / +0.066 | 0.240 / +0.066 |

### Waits, lead pooled: avg pred / MAE / bias (minutes)
| park | bucket | n | avg obs | old | inputs | inputsR25 | shipped |
|---|---|---|---|---|---|---|---|
| Magic Kingdom | Sep | 5466 | 30.00 | 30.70 / 8.07 / +0.70 | 24.09 / 9.00 / -5.90 | 25.40 / 8.40 / -4.60 | 27.47 / 7.95 / -2.53 |
| Magic Kingdom | Oct | 5642 | 30.37 | 44.33 / 15.96 / +13.96 | 33.38 / 9.36 / +3.01 | 33.38 / 9.36 / +3.01 | 33.38 / 9.36 / +3.01 |
| Magic Kingdom | Nov | 2502 | 32.45 | 46.96 / 17.49 / +14.51 | 32.08 / 9.88 / -0.36 | 30.28 / 10.16 / -2.16 | 30.28 / 10.16 / -2.16 |
| Magic Kingdom | Dec1-18 | 1060 | 31.58 | 44.67 / 14.98 / +13.09 | 27.85 / 8.55 / -3.74 | 27.85 / 8.55 / -3.74 | 27.85 / 8.55 / -3.74 |
| Magic Kingdom | Sep-Dec | 14670 | 30.67 | 39.73 / 13.21 / +9.05 | 29.30 / 9.26 / -1.37 | 29.48 / 9.08 / -1.19 | 30.25 / 8.92 / -0.42 |
| Magic Kingdom | Nov15-Dec18 | 2122 | 33.99 | 47.89 / 16.82 / +13.90 | 31.47 / 9.82 / -2.51 | 29.35 / 10.15 / -4.64 | 29.35 / 10.15 / -4.64 |
| EPCOT | Sep | 1952 | 53.01 | 40.12 / 14.81 / -12.89 | 46.15 / 11.56 / -6.86 | 48.44 / 10.82 / -4.58 | 52.07 / 10.76 / -0.95 |
| EPCOT | Oct | 2061 | 53.44 | 58.61 / 13.45 / +5.16 | 60.27 / 13.27 / +6.83 | 60.27 / 13.27 / +6.83 | 60.27 / 13.27 / +6.83 |
| EPCOT | Nov | 1152 | 53.59 | 72.61 / 22.50 / +19.02 | 64.28 / 16.93 / +10.70 | 60.23 / 13.78 / +6.65 | 60.23 / 13.78 / +6.65 |
| EPCOT | Dec1-18 | 504 | 52.56 | 59.52 / 14.07 / +6.96 | 48.60 / 11.54 / -3.95 | 48.60 / 11.54 / -3.95 | 48.60 / 11.54 / -3.95 |
| EPCOT | Sep-Dec | 5669 | 53.25 | 55.17 / 15.81 / +1.92 | 55.19 / 13.27 / +1.94 | 55.15 / 12.37 / +1.91 | 56.40 / 12.35 / +3.16 |
| EPCOT | Nov15-Dec18 | 1017 | 53.70 | 73.83 / 23.83 / +20.13 | 62.99 / 17.48 / +9.29 | 58.40 / 13.91 / +4.70 | 58.40 / 13.91 / +4.70 |
| Hollywood Studios | Sep | 3112 | 38.86 | 32.52 / 10.42 / -6.35 | 31.24 / 10.83 / -7.63 | 33.10 / 10.24 / -5.76 | 35.92 / 9.94 / -2.95 |
| Hollywood Studios | Oct | 3282 | 41.18 | 47.56 / 12.80 / +6.38 | 43.70 / 10.79 / +2.52 | 43.70 / 10.79 / +2.52 | 43.70 / 10.79 / +2.52 |
| Hollywood Studios | Nov | 1860 | 40.98 | 54.51 / 17.82 / +13.53 | 46.18 / 13.35 / +5.20 | 43.07 / 12.00 / +2.08 | 43.07 / 12.00 / +2.08 |
| Hollywood Studios | Dec1-18 | 828 | 35.64 | 45.68 / 15.04 / +10.03 | 35.89 / 10.79 / +0.25 | 35.89 / 10.79 / +0.25 | 35.89 / 10.79 / +0.25 |
| Hollywood Studios | Sep-Dec | 9082 | 39.84 | 43.66 / 13.22 / +3.82 | 39.23 / 11.33 / -0.61 | 39.23 / 10.85 / -0.61 | 40.19 / 10.75 / +0.35 |
| Hollywood Studios | Nov15-Dec18 | 1662 | 39.59 | 54.71 / 19.38 / +15.12 | 45.32 / 13.99 / +5.73 | 41.83 / 12.49 / +2.24 | 41.83 / 12.49 / +2.24 |
| Animal Kingdom | Sep | 1743 | 30.48 | 18.87 / 13.80 / -11.61 | 25.41 / 10.38 / -5.06 | 26.72 / 9.97 / -3.76 | 28.78 / 9.82 / -1.69 |
| Animal Kingdom | Oct | 1827 | 29.58 | 26.43 / 10.41 / -3.15 | 36.23 / 12.68 / +6.65 | 36.23 / 12.68 / +6.65 | 36.23 / 12.68 / +6.65 |
| Animal Kingdom | Nov | 948 | 30.37 | 33.66 / 12.10 / +3.30 | 38.43 / 14.15 / +8.06 | 35.84 / 12.99 / +5.47 | 35.84 / 12.99 / +5.47 |
| Animal Kingdom | Dec1-18 | 339 | 22.21 | 25.00 / 8.06 / +2.80 | 25.75 / 8.43 / +3.54 | 25.75 / 8.43 / +3.54 | 25.75 / 8.43 / +3.54 |
| Animal Kingdom | Sep-Dec | 4857 | 29.54 | 25.03 / 11.79 / -4.51 | 32.05 / 11.84 / +2.51 | 32.01 / 11.47 / +2.47 | 32.75 / 11.42 / +3.21 |
| Animal Kingdom | Nov15-Dec18 | 729 | 29.35 | 34.01 / 12.41 / +4.65 | 36.04 / 13.35 / +6.68 | 32.67 / 11.84 / +3.32 | 32.67 / 11.84 / +3.32 |

### Backtest appendix (leads 1 and 7 crowd; waits per lead)

### Crowd, lead 1: avg raw (raw/obs, ratio of means)
| park | bucket | n days | avg obs | old | inputs | inputsR25 | shipped |
|---|---|---|---|---|---|---|---|
| Magic Kingdom | Sep | 30 | 0.912 | 0.969 (1.06) | 0.763 (0.84) | 0.801 (0.88) | 0.864 (0.95) |
| Magic Kingdom | Oct | 31 | 0.933 | 1.350 (1.45) | 1.020 (1.09) | 1.020 (1.09) | 1.020 (1.09) |
| Magic Kingdom | Nov | 30 | 1.002 | 1.573 (1.57) | 1.081 (1.08) | 1.020 (1.02) | 1.020 (1.02) |
| Magic Kingdom | Dec1-18 | 18 | 0.949 | 1.411 (1.49) | 0.890 (0.94) | 0.890 (0.94) | 0.890 (0.94) |
| Magic Kingdom | Sep-Dec | 109 | 0.949 | 1.316 (1.39) | 0.945 (1.00) | 0.938 (0.99) | 0.955 (1.01) |
| Magic Kingdom | Nov15-Dec18 | 34 | 0.986 | 1.566 (1.59) | 1.029 (1.04) | 0.975 (0.99) | 0.975 (0.99) |
| EPCOT | Sep | 30 | 1.067 | 0.816 (0.76) | 0.934 (0.88) | 0.976 (0.91) | 1.047 (0.98) |
| EPCOT | Oct | 31 | 1.028 | 1.121 (1.09) | 1.155 (1.12) | 1.155 (1.12) | 1.155 (1.12) |
| EPCOT | Nov | 30 | 1.032 | 1.347 (1.31) | 1.194 (1.16) | 1.129 (1.09) | 1.129 (1.09) |
| EPCOT | Dec1-18 | 18 | 1.030 | 1.201 (1.17) | 0.971 (0.94) | 0.971 (0.94) | 0.971 (0.94) |
| EPCOT | Sep-Dec | 109 | 1.040 | 1.112 (1.07) | 1.075 (1.03) | 1.068 (1.03) | 1.088 (1.05) |
| EPCOT | Nov15-Dec18 | 34 | 1.024 | 1.341 (1.31) | 1.136 (1.11) | 1.079 (1.05) | 1.079 (1.05) |
| Hollywood Studios | Sep | 30 | 0.889 | 0.826 (0.93) | 0.794 (0.89) | 0.835 (0.94) | 0.902 (1.01) |
| Hollywood Studios | Oct | 31 | 0.940 | 1.143 (1.22) | 1.054 (1.12) | 1.054 (1.12) | 1.054 (1.12) |
| Hollywood Studios | Nov | 30 | 0.999 | 1.345 (1.35) | 1.151 (1.15) | 1.081 (1.08) | 1.081 (1.08) |
| Hollywood Studios | Dec1-18 | 18 | 0.832 | 1.148 (1.38) | 0.910 (1.09) | 0.910 (1.09) | 0.910 (1.09) |
| Hollywood Studios | Sep-Dec | 109 | 0.924 | 1.112 (1.20) | 0.985 (1.07) | 0.978 (1.06) | 0.996 (1.08) |
| Hollywood Studios | Nov15-Dec18 | 34 | 0.904 | 1.327 (1.47) | 1.102 (1.22) | 1.040 (1.15) | 1.040 (1.15) |
| Animal Kingdom | Sep | 30 | 0.951 | 0.629 (0.66) | 0.834 (0.88) | 0.874 (0.92) | 0.939 (0.99) |
| Animal Kingdom | Oct | 31 | 0.932 | 0.801 (0.86) | 1.099 (1.18) | 1.099 (1.18) | 1.099 (1.18) |
| Animal Kingdom | Nov | 26 | 0.939 | 1.053 (1.12) | 1.189 (1.27) | 1.116 (1.19) | 1.116 (1.19) |
| Animal Kingdom | Dec1-18 | 16 | 0.979 | 0.929 (0.95) | 0.961 (0.98) | 0.961 (0.98) | 0.961 (0.98) |
| Animal Kingdom | Sep-Dec | 103 | 0.947 | 0.834 (0.88) | 1.023 (1.08) | 1.016 (1.07) | 1.035 (1.09) |
| Animal Kingdom | Nov15-Dec18 | 28 | 0.985 | 1.059 (1.08) | 1.119 (1.14) | 1.051 (1.07) | 1.051 (1.07) |

### Crowd, lead 1: MAE / bias (raw - observed)
| park | bucket | n days | old | inputs | inputsR25 | shipped |
|---|---|---|---|---|---|---|
| Magic Kingdom | Sep | 30 | 0.152 / +0.057 | 0.193 / -0.149 | 0.150 / -0.111 | 0.123 / -0.048 |
| Magic Kingdom | Oct | 31 | 0.427 / +0.417 | 0.210 / +0.087 | 0.210 / +0.087 | 0.210 / +0.087 |
| Magic Kingdom | Nov | 30 | 0.574 / +0.571 | 0.224 / +0.079 | 0.195 / +0.017 | 0.195 / +0.017 |
| Magic Kingdom | Dec1-18 | 18 | 0.462 / +0.462 | 0.176 / -0.059 | 0.176 / -0.059 | 0.176 / -0.059 |
| Magic Kingdom | Sep-Dec | 109 | 0.397 / +0.368 | 0.203 / -0.004 | 0.184 / -0.011 | 0.176 / +0.007 |
| Magic Kingdom | Nov15-Dec18 | 34 | 0.580 / +0.580 | 0.220 / +0.043 | 0.195 / -0.011 | 0.195 / -0.011 |
| EPCOT | Sep | 30 | 0.261 / -0.251 | 0.167 / -0.133 | 0.126 / -0.091 | 0.110 / -0.021 |
| EPCOT | Oct | 31 | 0.150 / +0.094 | 0.156 / +0.127 | 0.156 / +0.127 | 0.156 / +0.127 |
| EPCOT | Nov | 30 | 0.325 / +0.315 | 0.213 / +0.163 | 0.148 / +0.098 | 0.148 / +0.098 |
| EPCOT | Dec1-18 | 18 | 0.197 / +0.170 | 0.142 / -0.059 | 0.142 / -0.059 | 0.142 / -0.059 |
| EPCOT | Sep-Dec | 109 | 0.236 / +0.072 | 0.172 / +0.034 | 0.143 / +0.028 | 0.139 / +0.048 |
| EPCOT | Nov15-Dec18 | 34 | 0.332 / +0.318 | 0.222 / +0.112 | 0.165 / +0.055 | 0.165 / +0.055 |
| Hollywood Studios | Sep | 30 | 0.134 / -0.063 | 0.139 / -0.095 | 0.113 / -0.054 | 0.116 / +0.013 |
| Hollywood Studios | Oct | 31 | 0.216 / +0.203 | 0.148 / +0.114 | 0.148 / +0.114 | 0.148 / +0.114 |
| Hollywood Studios | Nov | 30 | 0.390 / +0.347 | 0.299 / +0.153 | 0.256 / +0.083 | 0.256 / +0.083 |
| Hollywood Studios | Dec1-18 | 18 | 0.332 / +0.316 | 0.177 / +0.078 | 0.177 / +0.078 | 0.177 / +0.078 |
| Hollywood Studios | Sep-Dec | 109 | 0.261 / +0.188 | 0.192 / +0.061 | 0.173 / +0.053 | 0.174 / +0.072 |
| Hollywood Studios | Nov15-Dec18 | 34 | 0.431 / +0.423 | 0.258 / +0.197 | 0.220 / +0.136 | 0.220 / +0.136 |
| Animal Kingdom | Sep | 30 | 0.323 / -0.322 | 0.170 / -0.117 | 0.159 / -0.077 | 0.160 / -0.012 |
| Animal Kingdom | Oct | 31 | 0.175 / -0.131 | 0.201 / +0.166 | 0.201 / +0.166 | 0.201 / +0.166 |
| Animal Kingdom | Nov | 26 | 0.218 / +0.114 | 0.292 / +0.249 | 0.242 / +0.177 | 0.242 / +0.177 |
| Animal Kingdom | Dec1-18 | 16 | 0.181 / -0.050 | 0.178 / -0.018 | 0.178 / -0.018 | 0.178 / -0.018 |
| Animal Kingdom | Sep-Dec | 103 | 0.230 / -0.112 | 0.211 / +0.076 | 0.196 / +0.069 | 0.196 / +0.088 |
| Animal Kingdom | Nov15-Dec18 | 28 | 0.260 / +0.074 | 0.285 / +0.134 | 0.240 / +0.066 | 0.240 / +0.066 |

### Crowd, lead 7: avg raw (raw/obs, ratio of means)
| park | bucket | n days | avg obs | old | inputs | inputsR25 | shipped |
|---|---|---|---|---|---|---|---|
| Magic Kingdom | Sep | 30 | 0.912 | 0.980 (1.07) | 0.761 (0.83) | 0.801 (0.88) | 0.868 (0.95) |
| Magic Kingdom | Oct | 31 | 0.933 | 1.380 (1.48) | 1.029 (1.10) | 1.029 (1.10) | 1.029 (1.10) |
| Magic Kingdom | Nov | 30 | 1.002 | 1.618 (1.61) | 1.094 (1.09) | 1.028 (1.03) | 1.028 (1.03) |
| Magic Kingdom | Dec1-18 | 18 | 0.949 | 1.445 (1.52) | 0.889 (0.94) | 0.889 (0.94) | 0.889 (0.94) |
| Magic Kingdom | Sep-Dec | 109 | 0.949 | 1.346 (1.42) | 0.950 (1.00) | 0.943 (0.99) | 0.961 (1.01) |
| Magic Kingdom | Nov15-Dec18 | 34 | 0.986 | 1.609 (1.63) | 1.036 (1.05) | 0.978 (0.99) | 0.978 (0.99) |
| EPCOT | Sep | 30 | 1.067 | 0.804 (0.75) | 0.930 (0.87) | 0.975 (0.91) | 1.050 (0.98) |
| EPCOT | Oct | 31 | 1.028 | 1.125 (1.09) | 1.161 (1.13) | 1.161 (1.13) | 1.161 (1.13) |
| EPCOT | Nov | 30 | 1.032 | 1.371 (1.33) | 1.208 (1.17) | 1.139 (1.10) | 1.139 (1.10) |
| EPCOT | Dec1-18 | 18 | 1.030 | 1.212 (1.18) | 0.967 (0.94) | 0.967 (0.94) | 0.967 (0.94) |
| EPCOT | Sep-Dec | 109 | 1.040 | 1.119 (1.08) | 1.078 (1.04) | 1.071 (1.03) | 1.092 (1.05) |
| EPCOT | Nov15-Dec18 | 34 | 1.024 | 1.362 (1.33) | 1.143 (1.12) | 1.082 (1.06) | 1.082 (1.06) |
| Hollywood Studios | Sep | 30 | 0.889 | 0.830 (0.93) | 0.795 (0.89) | 0.839 (0.94) | 0.911 (1.02) |
| Hollywood Studios | Oct | 31 | 0.940 | 1.160 (1.23) | 1.065 (1.13) | 1.065 (1.13) | 1.065 (1.13) |
| Hollywood Studios | Nov | 30 | 0.999 | 1.374 (1.38) | 1.167 (1.17) | 1.093 (1.09) | 1.093 (1.09) |
| Hollywood Studios | Dec1-18 | 18 | 0.832 | 1.172 (1.41) | 0.918 (1.10) | 0.918 (1.10) | 0.918 (1.10) |
| Hollywood Studios | Sep-Dec | 109 | 0.924 | 1.130 (1.22) | 0.994 (1.08) | 0.986 (1.07) | 1.006 (1.09) |
| Hollywood Studios | Nov15-Dec18 | 34 | 0.904 | 1.357 (1.50) | 1.117 (1.24) | 1.051 (1.16) | 1.051 (1.16) |
| Animal Kingdom | Sep | 30 | 0.951 | 0.613 (0.64) | 0.832 (0.87) | 0.874 (0.92) | 0.944 (0.99) |
| Animal Kingdom | Oct | 31 | 0.932 | 0.792 (0.85) | 1.110 (1.19) | 1.110 (1.19) | 1.110 (1.19) |
| Animal Kingdom | Nov | 26 | 0.939 | 1.059 (1.13) | 1.202 (1.28) | 1.127 (1.20) | 1.127 (1.20) |
| Animal Kingdom | Dec1-18 | 16 | 0.979 | 0.933 (0.95) | 0.966 (0.99) | 0.966 (0.99) | 0.966 (0.99) |
| Animal Kingdom | Sep-Dec | 103 | 0.947 | 0.829 (0.88) | 1.030 (1.09) | 1.023 (1.08) | 1.043 (1.10) |
| Animal Kingdom | Nov15-Dec18 | 28 | 0.985 | 1.063 (1.08) | 1.125 (1.14) | 1.055 (1.07) | 1.055 (1.07) |

### Crowd, lead 7: MAE / bias (raw - observed)
| park | bucket | n days | old | inputs | inputsR25 | shipped |
|---|---|---|---|---|---|---|
| Magic Kingdom | Sep | 30 | 0.159 / +0.068 | 0.199 / -0.151 | 0.153 / -0.110 | 0.124 / -0.044 |
| Magic Kingdom | Oct | 31 | 0.453 / +0.448 | 0.215 / +0.096 | 0.215 / +0.096 | 0.215 / +0.096 |
| Magic Kingdom | Nov | 30 | 0.616 / +0.616 | 0.229 / +0.091 | 0.198 / +0.026 | 0.198 / +0.026 |
| Magic Kingdom | Dec1-18 | 18 | 0.495 / +0.495 | 0.180 / -0.061 | 0.180 / -0.061 | 0.180 / -0.061 |
| Magic Kingdom | Sep-Dec | 109 | 0.424 / +0.397 | 0.209 / +0.001 | 0.187 / -0.006 | 0.180 / +0.012 |
| Magic Kingdom | Nov15-Dec18 | 34 | 0.623 / +0.623 | 0.227 / +0.050 | 0.199 / -0.008 | 0.199 / -0.008 |
| EPCOT | Sep | 30 | 0.275 / -0.264 | 0.177 / -0.137 | 0.130 / -0.092 | 0.113 / -0.017 |
| EPCOT | Oct | 31 | 0.156 / +0.098 | 0.162 / +0.133 | 0.162 / +0.133 | 0.162 / +0.133 |
| EPCOT | Nov | 30 | 0.347 / +0.339 | 0.225 / +0.176 | 0.156 / +0.107 | 0.156 / +0.107 |
| EPCOT | Dec1-18 | 18 | 0.208 / +0.181 | 0.151 / -0.063 | 0.151 / -0.063 | 0.151 / -0.063 |
| EPCOT | Sep-Dec | 109 | 0.250 / +0.078 | 0.181 / +0.038 | 0.149 / +0.031 | 0.145 / +0.052 |
| EPCOT | Nov15-Dec18 | 34 | 0.352 / +0.338 | 0.237 / +0.120 | 0.175 / +0.058 | 0.175 / +0.058 |
| Hollywood Studios | Sep | 30 | 0.137 / -0.060 | 0.143 / -0.095 | 0.117 / -0.050 | 0.119 / +0.021 |
| Hollywood Studios | Oct | 31 | 0.230 / +0.220 | 0.153 / +0.125 | 0.153 / +0.125 | 0.153 / +0.125 |
| Hollywood Studios | Nov | 30 | 0.413 / +0.376 | 0.310 / +0.169 | 0.259 / +0.094 | 0.259 / +0.094 |
| Hollywood Studios | Dec1-18 | 18 | 0.353 / +0.340 | 0.183 / +0.086 | 0.183 / +0.086 | 0.183 / +0.086 |
| Hollywood Studios | Sep-Dec | 109 | 0.275 / +0.206 | 0.198 / +0.070 | 0.177 / +0.062 | 0.178 / +0.082 |
| Hollywood Studios | Nov15-Dec18 | 34 | 0.460 / +0.453 | 0.271 / +0.213 | 0.226 / +0.147 | 0.226 / +0.147 |
| Animal Kingdom | Sep | 30 | 0.338 / -0.338 | 0.176 / -0.119 | 0.160 / -0.077 | 0.160 / -0.008 |
| Animal Kingdom | Oct | 31 | 0.182 / -0.140 | 0.211 / +0.177 | 0.211 / +0.177 | 0.211 / +0.177 |
| Animal Kingdom | Nov | 26 | 0.216 / +0.120 | 0.305 / +0.263 | 0.249 / +0.188 | 0.249 / +0.188 |
| Animal Kingdom | Dec1-18 | 16 | 0.178 / -0.046 | 0.174 / -0.013 | 0.174 / -0.013 | 0.174 / -0.013 |
| Animal Kingdom | Sep-Dec | 103 | 0.236 / -0.118 | 0.219 / +0.083 | 0.200 / +0.076 | 0.200 / +0.097 |
| Animal Kingdom | Nov15-Dec18 | 28 | 0.256 / +0.078 | 0.286 / +0.140 | 0.234 / +0.071 | 0.234 / +0.071 |

### Waits, lead 1: avg pred / MAE / bias (minutes)
| park | bucket | n | avg obs | old | inputs | inputsR25 | shipped |
|---|---|---|---|---|---|---|---|
| Magic Kingdom | Sep | 1842 | 29.85 | 30.66 / 7.59 / +0.81 | 24.17 / 8.65 / -5.69 | 25.48 / 8.07 / -4.37 | 27.52 / 7.61 / -2.33 |
| Magic Kingdom | Oct | 1871 | 30.40 | 44.04 / 15.62 / +13.63 | 33.30 / 9.29 / +2.90 | 33.30 / 9.29 / +2.90 | 33.30 / 9.29 / +2.90 |
| Magic Kingdom | Nov | 834 | 32.45 | 46.38 / 17.21 / +13.93 | 31.87 / 9.92 / -0.57 | 30.12 / 10.20 / -2.33 | 30.12 / 10.20 / -2.33 |
| Magic Kingdom | Dec1-18 | 354 | 31.96 | 45.36 / 15.01 / +13.40 | 28.51 / 8.03 / -3.45 | 28.51 / 8.03 / -3.45 | 28.51 / 8.03 / -3.45 |
| Magic Kingdom | Sep-Dec | 4901 | 30.66 | 39.50 / 12.83 / +8.85 | 29.28 / 9.07 / -1.38 | 29.48 / 8.90 / -1.18 | 30.24 / 8.72 / -0.41 |
| Magic Kingdom | Nov15-Dec18 | 708 | 34.17 | 47.73 / 16.58 / +13.56 | 31.55 / 9.56 / -2.63 | 29.48 / 9.89 / -4.69 | 29.48 / 9.89 / -4.69 |
| EPCOT | Sep | 658 | 52.78 | 40.38 / 14.38 / -12.40 | 46.29 / 11.34 / -6.49 | 48.56 / 10.77 / -4.22 | 52.13 / 10.82 / -0.65 |
| EPCOT | Oct | 687 | 53.44 | 58.79 / 13.41 / +5.35 | 60.43 / 13.29 / +6.99 | 60.43 / 13.29 / +6.99 | 60.43 / 13.29 / +6.99 |
| EPCOT | Nov | 384 | 53.59 | 71.65 / 21.63 / +18.07 | 63.57 / 16.34 / +9.99 | 59.64 / 13.42 / +6.05 | 59.64 / 13.42 / +6.05 |
| EPCOT | Dec1-18 | 168 | 52.56 | 59.18 / 13.90 / +6.63 | 48.57 / 11.57 / -3.99 | 48.57 / 11.57 / -3.99 | 48.57 / 11.57 / -3.99 |
| EPCOT | Sep-Dec | 1897 | 53.16 | 55.04 / 15.45 / +1.88 | 55.11 / 13.08 / +1.95 | 55.10 / 12.29 / +1.94 | 56.34 / 12.31 / +3.18 |
| EPCOT | Nov15-Dec18 | 339 | 53.70 | 72.78 / 22.83 / +19.08 | 62.28 / 16.78 / +8.57 | 57.82 / 13.47 / +4.12 | 57.82 / 13.47 / +4.12 |
| Hollywood Studios | Sep | 1048 | 38.68 | 32.65 / 10.27 / -6.03 | 31.36 / 10.65 / -7.32 | 33.21 / 10.15 / -5.48 | 35.98 / 9.92 / -2.70 |
| Hollywood Studios | Oct | 1094 | 41.18 | 47.45 / 12.80 / +6.27 | 43.66 / 10.83 / +2.49 | 43.66 / 10.83 / +2.49 | 43.66 / 10.83 / +2.49 |
| Hollywood Studios | Nov | 620 | 40.98 | 52.83 / 16.20 / +11.85 | 44.96 / 12.54 / +3.98 | 42.02 / 11.67 / +1.04 | 42.02 / 11.67 / +1.04 |
| Hollywood Studios | Dec1-18 | 276 | 35.64 | 45.50 / 15.02 / +9.86 | 35.92 / 10.97 / +0.28 | 35.92 / 10.97 / +0.28 | 35.92 / 10.97 / +0.28 |
| Hollywood Studios | Sep-Dec | 3038 | 39.77 | 43.26 / 12.82 / +3.49 | 38.98 / 11.13 / -0.79 | 39.02 / 10.78 / -0.76 | 39.98 / 10.70 / +0.20 |
| Hollywood Studios | Nov15-Dec18 | 554 | 39.59 | 53.05 / 17.86 / +13.45 | 44.16 / 13.33 / +4.56 | 40.87 / 12.36 / +1.27 | 40.87 / 12.36 / +1.27 |
| Animal Kingdom | Sep | 587 | 30.27 | 18.91 / 13.59 / -11.36 | 25.26 / 10.18 / -5.01 | 26.58 / 9.91 / -3.70 | 28.61 / 9.86 / -1.66 |
| Animal Kingdom | Oct | 617 | 29.49 | 26.27 / 10.17 / -3.22 | 35.79 / 12.40 / +6.31 | 35.79 / 12.40 / +6.31 | 35.79 / 12.40 / +6.31 |
| Animal Kingdom | Nov | 316 | 30.37 | 33.18 / 11.91 / +2.81 | 37.82 / 13.74 / +7.45 | 35.30 / 12.81 / +4.93 | 35.30 / 12.81 / +4.93 |
| Animal Kingdom | Dec1-18 | 113 | 22.21 | 25.66 / 8.30 / +3.46 | 26.41 / 8.74 / +4.20 | 26.41 / 8.74 / +4.20 | 26.41 / 8.74 / +4.20 |
| Animal Kingdom | Sep-Dec | 1633 | 29.44 | 24.92 / 11.61 / -4.52 | 31.75 / 11.61 / +2.31 | 31.74 / 11.33 / +2.30 | 32.47 / 11.31 / +3.03 |
| Animal Kingdom | Nov15-Dec18 | 243 | 29.35 | 33.77 / 12.27 / +4.42 | 35.75 / 13.09 / +6.40 | 32.47 / 11.88 / +3.12 | 32.47 / 11.88 / +3.12 |

### Waits, lead 3: avg pred / MAE / bias (minutes)
| park | bucket | n | avg obs | old | inputs | inputsR25 | shipped |
|---|---|---|---|---|---|---|---|
| Magic Kingdom | Sep | 1842 | 29.85 | 30.42 / 7.79 / +0.57 | 24.01 / 8.91 / -5.85 | 25.36 / 8.40 / -4.50 | 27.41 / 8.02 / -2.44 |
| Magic Kingdom | Oct | 1879 | 30.39 | 43.76 / 15.55 / +13.37 | 33.10 / 9.18 / +2.71 | 33.10 / 9.18 / +2.71 | 33.10 / 9.18 / +2.71 |
| Magic Kingdom | Nov | 834 | 32.45 | 46.78 / 17.27 / +14.33 | 32.15 / 9.92 / -0.30 | 30.34 / 10.16 / -2.11 | 30.34 / 10.16 / -2.11 |
| Magic Kingdom | Dec1-18 | 353 | 31.51 | 42.39 / 13.55 / +10.88 | 26.66 / 9.66 / -4.85 | 26.66 / 9.66 / -4.85 | 26.66 / 9.66 / -4.85 |
| Magic Kingdom | Sep-Dec | 4908 | 30.62 | 39.17 / 12.79 / +8.55 | 29.06 / 9.24 / -1.56 | 29.26 / 9.09 / -1.36 | 30.03 / 8.95 / -0.59 |
| Magic Kingdom | Nov15-Dec18 | 707 | 33.95 | 46.95 / 16.11 / +13.00 | 31.10 / 10.34 / -2.85 | 28.97 / 10.63 / -4.98 | 28.97 / 10.63 / -4.98 |
| EPCOT | Sep | 658 | 52.78 | 39.73 / 14.80 / -13.04 | 45.53 / 11.57 / -7.25 | 47.86 / 11.03 / -4.91 | 51.43 / 11.03 / -1.35 |
| EPCOT | Oct | 687 | 53.44 | 58.65 / 13.29 / +5.21 | 60.31 / 13.21 / +6.86 | 60.31 / 13.21 / +6.86 | 60.31 / 13.21 / +6.86 |
| EPCOT | Nov | 384 | 53.59 | 72.05 / 22.13 / +18.47 | 63.92 / 16.66 / +10.34 | 59.98 / 13.62 / +6.40 | 59.98 / 13.62 / +6.40 |
| EPCOT | Dec1-18 | 168 | 52.56 | 58.03 / 13.54 / +5.47 | 47.57 / 11.75 / -4.98 | 47.57 / 11.75 / -4.98 | 47.57 / 11.75 / -4.98 |
| EPCOT | Sep-Dec | 1897 | 53.16 | 54.75 / 15.62 / +1.58 | 54.79 / 13.21 / +1.62 | 54.80 / 12.41 / +1.63 | 56.03 / 12.41 / +2.87 |
| EPCOT | Nov15-Dec18 | 339 | 53.70 | 72.48 / 23.01 / +18.78 | 62.01 / 17.15 / +8.31 | 57.55 / 13.70 / +3.85 | 57.55 / 13.70 / +3.85 |
| Hollywood Studios | Sep | 1048 | 38.68 | 32.44 / 10.20 / -6.25 | 31.25 / 10.74 / -7.43 | 33.24 / 10.39 / -5.44 | 36.08 / 10.32 / -2.61 |
| Hollywood Studios | Oct | 1094 | 41.18 | 47.23 / 12.59 / +6.05 | 43.46 / 10.67 / +2.28 | 43.46 / 10.67 / +2.28 | 43.46 / 10.67 / +2.28 |
| Hollywood Studios | Nov | 620 | 40.98 | 54.55 / 18.18 / +13.57 | 46.31 / 13.73 / +5.33 | 43.18 / 12.23 / +2.19 | 43.18 / 12.23 / +2.19 |
| Hollywood Studios | Dec1-18 | 276 | 35.64 | 43.93 / 14.20 / +8.28 | 34.66 / 10.90 / -0.99 | 34.66 / 10.90 / -0.99 | 34.66 / 10.90 / -0.99 |
| Hollywood Studios | Sep-Dec | 3038 | 39.77 | 43.32 / 13.05 / +3.55 | 39.03 / 11.34 / -0.75 | 39.08 / 10.91 / -0.70 | 40.05 / 10.89 / +0.28 |
| Hollywood Studios | Nov15-Dec18 | 554 | 39.59 | 54.24 / 19.45 / +14.65 | 45.07 / 14.33 / +5.47 | 41.56 / 12.65 / +1.97 | 41.56 / 12.65 / +1.97 |
| Animal Kingdom | Sep | 587 | 30.27 | 18.75 / 13.75 / -11.52 | 25.02 / 10.18 / -5.25 | 26.46 / 10.01 / -3.81 | 28.52 / 9.99 / -1.75 |
| Animal Kingdom | Oct | 611 | 29.58 | 26.43 / 10.44 / -3.15 | 35.94 / 12.31 / +6.36 | 35.94 / 12.31 / +6.36 | 35.94 / 12.31 / +6.36 |
| Animal Kingdom | Nov | 316 | 30.37 | 33.50 / 12.01 / +3.13 | 38.15 / 13.94 / +7.78 | 35.59 / 12.78 / +5.22 | 35.59 / 12.78 / +5.22 |
| Animal Kingdom | Dec1-18 | 113 | 22.21 | 23.01 / 7.74 / +0.80 | 23.65 / 7.92 / +1.44 | 23.65 / 7.92 / +1.44 | 23.65 / 7.92 / +1.44 |
| Animal Kingdom | Sep-Dec | 1627 | 29.47 | 24.80 / 11.75 / -4.67 | 31.58 / 11.55 / +2.10 | 31.60 / 11.27 / +2.13 | 32.34 / 11.26 / +2.87 |
| Animal Kingdom | Nov15-Dec18 | 243 | 29.35 | 32.98 / 12.11 / +3.63 | 34.94 / 12.94 / +5.59 | 31.61 / 11.44 / +2.26 | 31.61 / 11.44 / +2.26 |

### Waits, lead 7: avg pred / MAE / bias (minutes)
| park | bucket | n | avg obs | old | inputs | inputsR25 | shipped |
|---|---|---|---|---|---|---|---|
| Magic Kingdom | Sep | 1782 | 30.29 | 31.04 / 8.85 / +0.74 | 24.11 / 9.46 / -6.19 | 25.36 / 8.73 / -4.93 | 27.47 / 8.24 / -2.82 |
| Magic Kingdom | Oct | 1892 | 30.31 | 45.19 / 16.71 / +14.88 | 33.73 / 9.62 / +3.42 | 33.73 / 9.62 / +3.42 | 33.73 / 9.62 / +3.42 |
| Magic Kingdom | Nov | 834 | 32.45 | 47.71 / 17.98 / +15.26 | 32.23 / 9.82 / -0.22 | 30.39 / 10.12 / -2.06 | 30.39 / 10.12 / -2.06 |
| Magic Kingdom | Dec1-18 | 353 | 31.28 | 46.26 / 16.39 / +14.98 | 28.38 / 7.97 / -2.90 | 28.38 / 7.97 / -2.90 | 28.38 / 7.97 / -2.90 |
| Magic Kingdom | Sep-Dec | 4861 | 30.74 | 40.51 / 14.02 / +9.77 | 29.56 / 9.48 / -1.19 | 29.70 / 9.26 / -1.04 | 30.47 / 9.08 / -0.27 |
| Magic Kingdom | Nov15-Dec18 | 707 | 33.84 | 48.98 / 17.77 / +15.15 | 31.77 / 9.57 / -2.07 | 29.59 / 9.94 / -4.25 | 29.59 / 9.94 / -4.25 |
| EPCOT | Sep | 636 | 53.50 | 40.27 / 15.27 / -13.23 | 46.65 / 11.79 / -6.85 | 48.90 / 10.64 / -4.60 | 52.67 / 10.42 / -0.83 |
| EPCOT | Oct | 687 | 53.44 | 58.38 / 13.66 / +4.93 | 60.08 / 13.30 / +6.64 | 60.08 / 13.30 / +6.64 | 60.08 / 13.30 / +6.64 |
| EPCOT | Nov | 384 | 53.59 | 74.11 / 23.75 / +20.52 | 65.35 / 17.77 / +11.77 | 61.07 / 14.29 / +7.49 | 61.07 / 14.29 / +7.49 |
| EPCOT | Dec1-18 | 168 | 52.56 | 61.35 / 14.76 / +8.79 | 49.67 / 11.30 / -2.88 | 49.67 / 11.30 / -2.88 | 49.67 / 11.30 / -2.88 |
| EPCOT | Sep-Dec | 1875 | 53.41 | 55.72 / 16.37 / +2.31 | 55.67 / 13.52 / +2.26 | 55.56 / 12.42 / +2.15 | 56.84 / 12.34 / +3.42 |
| EPCOT | Nov15-Dec18 | 339 | 53.70 | 76.22 / 25.65 / +22.52 | 64.68 / 18.50 / +10.97 | 59.83 / 14.56 / +6.13 | 59.83 / 14.56 / +6.13 |
| Hollywood Studios | Sep | 1016 | 39.23 | 32.46 / 10.81 / -6.77 | 31.09 / 11.11 / -8.14 | 32.86 / 10.17 / -6.38 | 35.68 / 9.57 / -3.55 |
| Hollywood Studios | Oct | 1094 | 41.18 | 48.00 / 13.03 / +6.82 | 43.98 / 10.86 / +2.80 | 43.98 / 10.86 / +2.80 | 43.98 / 10.86 / +2.80 |
| Hollywood Studios | Nov | 620 | 40.98 | 56.16 / 19.07 / +15.18 | 47.28 / 13.78 / +6.30 | 44.00 / 12.11 / +3.02 | 44.00 / 12.11 / +3.02 |
| Hollywood Studios | Dec1-18 | 276 | 35.64 | 47.60 / 15.90 / +11.96 | 37.09 / 10.52 / +1.45 | 37.09 / 10.52 / +1.45 | 37.09 / 10.52 / +1.45 |
| Hollywood Studios | Sep-Dec | 3006 | 39.97 | 44.39 / 13.79 / +4.42 | 39.67 / 11.52 / -0.30 | 39.59 / 10.85 / -0.38 | 40.55 / 10.65 / +0.58 |
| Hollywood Studios | Nov15-Dec18 | 554 | 39.59 | 56.85 / 20.84 / +17.26 | 46.74 / 14.32 / +7.15 | 43.07 / 12.45 / +3.48 | 43.07 / 12.45 / +3.48 |
| Animal Kingdom | Sep | 569 | 30.89 | 18.94 / 14.07 / -11.95 | 25.96 / 10.78 / -4.92 | 27.12 / 9.99 / -3.77 | 29.23 / 9.59 / -1.66 |
| Animal Kingdom | Oct | 599 | 29.67 | 26.60 / 10.63 / -3.07 | 36.99 / 13.35 / +7.31 | 36.99 / 13.35 / +7.31 | 36.99 / 13.35 / +7.31 |
| Animal Kingdom | Nov | 316 | 30.37 | 34.31 / 12.37 / +3.94 | 39.31 / 14.78 / +8.94 | 36.62 / 13.39 / +6.25 | 36.62 / 13.39 / +6.25 |
| Animal Kingdom | Dec1-18 | 113 | 22.21 | 26.34 / 8.14 / +4.13 | 27.19 / 8.63 / +4.99 | 27.19 / 8.63 / +4.99 | 27.19 / 8.63 / +4.99 |
| Animal Kingdom | Sep-Dec | 1597 | 29.72 | 25.38 / 12.02 / -4.34 | 32.83 / 12.38 / +3.11 | 32.71 / 11.82 / +2.99 | 33.46 / 11.68 / +3.74 |
| Animal Kingdom | Nov15-Dec18 | 243 | 29.35 | 35.26 / 12.84 / +5.91 | 37.42 / 14.01 / +8.07 | 33.92 / 12.20 / +4.57 | 33.92 / 12.20 / +4.57 |

## Bias-tally mechanism

Commit `60f0043` on `fix/crowd-factor-inputs` (local only, not pushed), on top of `d6c3190`.

**Design (plan decision 9).** `CROWD_FORECAST_MODEL_VERSION = 2` in `crowdFactorInputs.ts`, with `isCurrentCrowdModelVersion(v)` = `v == null || v === 2`. Migration `0083_crowd_model_version.sql` adds `model_version` to `wait_forecast_log` and `crowd_forecast_log`, `raw_model_version` to `wait_forecast_accuracy`, and `model_version` to `crowd_forecast_accuracy`, each `INTEGER NOT NULL DEFAULT 1 CHECK (>= 1)`. Every existing row, and any row an old instance writes during the deploy switchover, reads 1. New captures write 2.

- A stale tally is never applied. `predictionService` skips it for the served 3A correction (`rawBiasByExp`) and for the R7.4 calendar calibration (`measuredBiasFor`). `captureWaitForecasts` treats a stale raw tally as 3A-ineligible (no shadow 3A; Step 4 may fire) and Step 4 ignores a stale crowd tally.
- Reconcile still scores every row. `reconcileWaitForecasts` updates observed, error, raw_error, the served tally and the challenger tally for every row. It feeds the raw tally only from current-version rows, and on the first such row it restarts a stale tally (`raw_mae`/`raw_bias` null, `raw_sample_count` 0, version 2). `reconcileForecasts` writes observed_index/error on every log and re-upserts it, but updates `crowd_forecast_accuracy` only from current-version logs, restarting a stale tally to `{ mae 0, bias 0, sample_count 0, model_version 2 }` first.
- The repo stamps `?? CROWD_FORECAST_MODEL_VERSION` on write. The wait log version is frozen (absent from `DO UPDATE SET`). The crowd log version follows a recapture (`model_version = EXCLUDED.model_version`); reconcile re-upserts the row it read, so a stored 1 stays 1.
- Unchanged: `WAIT_BIAS_SERVED_PARKS`, the 30-sample gate, the ±15 clamp, the served and challenger wait tallies, the WaitSnapshot DTO, and the calendar's `forecastAccuracy` surface.

**Why not a reset migration or an empty park list.** Rows captured before deploy (up to 7 days of wait rows and 30 days of crowd rows) are reconciled after it, and a reset would let them refill the fresh tally with old-model errors. An empty `WAIT_BIAS_SERVED_PARKS` default would leave the crowd loop and the raw tally untouched and need a later operator action.

**The transition test.** `__tests__/crowdModelVersionTransition.test.ts` runs the real prediction and derived-stats services over fake repos. It seeds the deploy-time state: an MK ride with raw_bias +14, raw_sample_count 300 and raw_model_version 1, plus the MK crowd tally with bias +0.25, sample_count 130 and model_version 1.
- Case 1: served MK waits equal the raw fixed model at every hour (raw 13:00 = 99 min), `correctedExperienceIds` is empty, and `getCalibratedForecast === getRawForecast`.
- Case 2, Property 30 (fast-check, 100 runs): 30 version-2 samples (wait error in [-0.9, 0.9] min, crowd error in [-0.03, 0.03]) are interleaved at random positions with 10 version-1 rows (+14 min, +0.25). Afterwards the raw tally has sample_count 30, version 2 and |raw_bias| < 1; the served tally has 340 samples; the crowd tally has sample_count 30, version 2 and |bias| < 0.05. The served correction resumes as `round(raw - raw_bias)`, and the calibrated index equals raw minus the fresh crowd bias.

**Mutation checks** (each run once on `crowdModelVersionTransition.test.ts`, then reverted, and the reverts confirmed in the diff):
1. Removing `isCurrentCrowdModelVersion(a.raw_model_version)` from the predictionService `rawBiasByExp` loop fails case 1 with `expected 85 to be 99`: the old +14 bias was subtracted from the fixed model.
2. Replacing the reconcile check `if (isCurrentCrowdModelVersion(log.model_version))` with `if (true)` fails Property 30 after 1 run with `expected 40 to be 30` (raw_sample_count): the old rows fed the raw tally.

**Live-DB check: PASSED (not skipped).** Local Postgres `postgres://dwt:dwt@localhost:5432/dwt` was reachable. `waitArchive.livedb.test.ts` ran 40 tests, all passed, 0 skipped, including the 4 new real-SQL cases:
- the wait log `model_version` defaults to 2 and stays frozen on a repeat capture;
- `raw_model_version` round-trips and updates on conflict;
- `upsertForecastLogs` overwrites `model_version` on a recapture and keeps a stored 1 on the reconcile re-upsert;
- `getForecastAccuracies` returns `model_version`.

**Verification on this tree before commit `60f0043`:**
- `npx vitest run src/db/__tests__/migration0083.test.ts src/services/accountDeletion`: 34 files / 552 tests passed, exit 0.
- `npx vitest run src/services/intelligence`: 42 files / 343 tests passed, exit 0.
- Root `npm run typecheck` (api, mobile, shared): exit 0, 0 `error TS`.
- The full `npm run verify` was NOT run. It is plan item 9, run once later for the whole change.

## Behavior to test map

| Behavior (FEAT) | Test file | Assertion |
|---|---|---|
| Typical LL price = 28-day trailing median, null below 14 days (001) | `crowdFactorInputs.test.ts`, `crowdFactorInputs.prop.test.ts` | MK Nov fixture gives LL multiplier 1.0 where $25 gave 1.4; 13 priced days -> null; P28: median = sorted middle, out-of-window rows and order never matter |
| Uniform price rise does not move LL term (001) | `crowdFactorInputs.prop.test.ts` | P28: scaling all prices by k > 0 leaves clamp(price/median, 0.7, 1.4) unchanged |
| Typical open hours = trailing median, neutral without target hours (001) | `crowdFactorInputs.test.ts` | 15.5 h fixture gives hours multiplier 1.0 where 12 h gave 1.2; target without hours -> typical = open |
| Damped prior prior^0.5 when priced (001) | `crowdFactorInputs.prop.test.ts`, `crowdFactorInputs.test.ts` | P29: never farther from 1.0 than input, identity without price; 1.6 -> sqrt(1.6) |
| September prior 1.0 (001) | `seasonalPrior.test.ts` | 2026-09-15 -> 1.0, 09-08 -> 1.3, 2027-01-12 -> 0.8; P29 every non-Labor-Day September date -> 1.0 |
| computeRawForecast uses one range read and the new features (001) | `predictionCrowdInputs.test.ts` | getParkScheduleSignals called once with from = D-28, to = D; MK value below old by 1.4 x 1.2; far-future date equals old value |
| R4.3 baseline uses damped prior when today is priced (001) | `predictionCrowdInputs.test.ts` | exact forecast value with today's observed index and a priced today row |
| Blended forecast with new inputs (001, changed test) | `predictionBlending.test.ts` | exact waits 73 (rain 1.15) and 63 (no sensitivity) |
| Version constant and helper (002) | `crowdFactorInputs.test.ts` | version 2; 2/undefined/null current; 1, 3, 0 not |
| Migration 0083 columns, default, CHECK, idempotence (002) | `migration0083.test.ts` | pre-existing rows read 1 in all four tables; omitted column -> 1; 0 rejected x4; reapply leaves stored 2; no HAVING/NULLS LAST/jsonb_array_length/substr/UPDATE |
| All migrations still build under pg-mem (002) | `src/services/accountDeletion` suite | 552 tests pass with 0083 in the chain |
| Repo stamps/reads versions, wait log frozen, crowd log follows recapture (002) | `waitArchive.livedb.test.ts` | lead 7 reads 2 after a repeat capture with 1; lead 3 reads 1; raw_model_version 1 -> 2 on conflict, omitted -> 2; crowd log 1 -> 2 on recapture, stays 1 on reconcile re-upsert; accuracy model_version 1 -> 2, omitted -> 2 |
| Served 3A skips a stale raw tally (002) | `predictionWaitBiasPromotion.test.ts` (j) | raw_model_version 1: served == raw every hour, correctedExperienceIds empty; version 2: served 13:00 == raw - 14 |
| R7.4 calibration skips a stale crowd tally (002) | `forecastBiasCorrection.test.ts` | model_version 1: calibrated === raw; version 2: calibrated == raw - 0.25 |
| Capture stamps version 2 on wait rows (002) | `waitForecastAccuracy.test.ts` | 12 rows, all model_version 2 |
| Shadow 3A skips a stale raw tally; Step 4 may fire (002) | `waitForecastAccuracy.test.ts` | stale: lead-1 challenger 45 (Step 4), not 36; current: challenger 36 |
| Step 4 skips a stale crowd tally (002) | `waitForecastAccuracy.test.ts` | every challenger null with a version-1 crowd tally |
| Wait reconcile keeps old rows out of the raw tally (002) | `waitForecastAccuracy.test.ts` | served bias EMA'd, sample_count 41; raw_bias 14, raw_mae 16, raw_sample_count 300, version 1 untouched |
| Wait reconcile restarts a stale raw tally (002) | `waitForecastAccuracy.test.ts` | raw_sample_count 1, raw_bias 1 (= the row's error), version 2; new row -> version 2 |
| Crowd reconcile scores old logs but skips the tally (002) | `crowdForecastReconcileVersion.test.ts` | no accuracy upsert; log re-upserted with observed 1.1, error 0.25, model_version 1 |
| Crowd reconcile restarts a stale tally; EMA as before when current; new tally at version 2 (002) | `crowdForecastReconcileVersion.test.ts` | sample_count 1, bias 0.05 (= error), version 2; current: bias 0.02 + w(0.05-0.02), n 11; new: exact row with version 2 |
| captureForecasts stamps version 2 (002) | `crowdForecastReconcileVersion.test.ts` | 20 captured rows, all model_version 2 |
| Deploy transition end to end (002) | `crowdModelVersionTransition.test.ts` | Property 30 as above; both mutations fail it |

## Changed existing tests

- `predictionBlending.test.ts`, first case (FEAT-001). It asserted `h14 > 90` from a $25 / 12 h derivation. It now asserts exact waits: 73 with rain sensitivity 1.15 and 63 without.
- FEAT-002 changed no existing assertion. It added cases to `crowdFactorInputs.test.ts`, `predictionWaitBiasPromotion.test.ts` (case j), `forecastBiasCorrection.test.ts` (one case and the optional `model_version` field on its local `AccuracyRow` type), `waitForecastAccuracy.test.ts` (a new describe block) and `waitArchive.livedb.test.ts` (4 cases).

## Spec and docs

- `.kiro/specs/crowd-calendar/requirements.md`: new `### Requirement 21: Data-Derived Crowd-Factor Inputs and Model-Versioned Bias Tallies` (criteria 21.1-21.9). Added one-line `Amended by R21` notes under R2.5, R7.4 and R20.6. No existing text was edited and nothing was renumbered.
- `.kiro/specs/crowd-calendar/design.md` changes:
  - Properties 28, 29 and 30, each with a `**Validates:**` line;
  - a `### Migration 0083_crowd_model_version.sql` section after 0082 (columns, repo rules, why version stamping);
  - a Configuration & Constants bullet `Crowd-factor inputs (R21)` (28 / 14 days, caps unchanged, exponent 0.5, September 1.0, `CROWD_FORECAST_MODEL_VERSION = 2` and when to bump it);
  - a Forecast Model paragraph defining `trailingMedianPrice`, `typicalOpenHours` and the damped prior;
  - Testing Strategy entries for the crowd-factor inputs, the transition regression (with the mutation results) and the backtest (method, gates, headline numbers).
- `.kiro/specs/crowd-calendar/tasks.md`: task 25 with sub-tasks 25.1-25.8, all checked, each with a `_Requirements: 21.x_` line, plus waves 37-40 in the dependency graph.
- Validation:
  - only `- [ ]`/`- [x]` markers are used;
  - all 31 `### Property` headings have `**Validates:**`;
  - the graph JSON parses (41 waves);
  - R21 has 9 criteria.
  - The Kiro spec-format diagnostics tool was not available in this step.
- `docs/features.md`: the Crowd Calendar row (per-park trailing LL price and open hours, damped prior on priced dates, version-gated calibration that restarts after a model change) and the Wait forecasting row (per-park inputs, version-stamped tallies, the correction resumes after 30 fresh samples). The snapshot line now reads "commit `d6c3190` plus the crowd-calendar R21 bias-tally change (2026-12-20). 52 specs, 83 API migrations." A commit cannot contain its own sha, so the line names the parent commit plus this change.
- README, `apps/api/.env.example`, `render.yaml`: no change. No env var, npm script, `/internal/*` endpoint or `/admin` section was added.
- `HomeSearchBar.tsx`: no change, because no screen was added.

## Out of scope findings

- (a) The R7.4 crowd loop scores the CALIBRATED forecast and subtracts the result from the RAW one, so it converges to about half the raw bias (MK stored +0.25-0.29 against a raw-minus-observed of about 0.58). This is unchanged; the restarted tally inherits the same behavior.
- (b) AK's trailing median lags a steadily rising price, so the AK Oct/Nov replay gets slightly worse (wait MAE 10.41 -> 12.68 and 12.10 -> 12.99). AK Sep-Dec still improves (11.79 -> 11.42).
- (c) The restarted crowd tally applies from its first sample, as R7.4 already does for a new park. One noisy first day at lead 1 is applied in full, bounded by the ±0.5 clamp.
- (d) `getDaySnapshotWithRaw` picks a season row by `(day_of_week, hour)` without filtering on season.
- (e) Found in this step: the calendar's `forecastAccuracy` surface (the published MAE) still reads the stale version-1 tally until reconcile restarts it. The plan said to leave it unchanged. It is display only and self-heals on the first current-version crowd sample per lead.

## Deploy

- **No operator action and no env change.** Migration `0083` runs in the build step, before the new code serves.
- MK/HS serve the uncorrected fixed model until each `(ride, lead)` has 30 new current-version raw samples. That is roughly 1-3 weeks at current scoring coverage, since a ride and lead gets up to 4 scored hours per day when the ride operates. The EPCOT/AK shadow 3A pauses for the same reason.
- The calendar publishes the uncorrected fixed model until the first current-version crowd sample per lead. For lead 1 that is the day after the first capture by the new code.
- Rows captured by the old code before deploy are still scored, but never feed the raw wait or crowd tallies.
- The rollback lever for the served correction is unchanged: `WAIT_BIAS_SERVED_PARKS=` (empty) plus a restart.
- **Never push develop: pushing develop deploys production on Render.**

## Verification

Cross-FEAT integration gate, run once on HEAD `60f0043` (FEAT-001 `d6c3190` + FEAT-002 `60f0043`, base `476b841`) in `c:\Users\knick\dev\disney-app\.worktrees\fix-crowd-factor-inputs`, after `npm run build:shared` (exit 0):

```
cmd /c "npm run verify > c:\Users\knick\dev\disney-app\.agents\tasks\fix-crowd-factor-inputs\verify.txt 2>&1"
```

Exit code (written to `verify.exit.txt`): **0**. `Select-String` for `error TS`: 0 matches. `does not meet threshold`: 0 matches. No seam between the FEATs needed a fix, so there is no new commit in this step.

Typecheck section (literal):

```
> disney-world-tracker@0.0.0 verify
> npm run typecheck && npm run test
> disney-world-tracker@0.0.0 typecheck
> npm run typecheck --workspaces --if-present
> @dwt/api@0.0.0 typecheck
> tsc -p tsconfig.json --noEmit
> @dwt/mobile@0.0.0 typecheck
> tsc -p tsconfig.json --noEmit
> @dwt/shared@0.0.0 typecheck
> tsc -p tsconfig.json --noEmit
> disney-world-tracker@0.0.0 test
> npm test --workspaces --if-present
```

apps/api (Vitest, with the v8 coverage thresholds):

```
 Test Files  724 passed (724)
      Tests  5887 passed (5887)
   Start at  22:49:02
   Duration  244.67s (transform 130.17s, setup 0ms, import 1852.36s, tests 3705.60s, environment 379ms)
```

apps/mobile (Jest) and packages/shared (Vitest), literal tail of verify.txt:

```
A worker process has failed to exit gracefully and has been force exited. This is likely caused by tests leaking due to improper teardown. Try running with --detectOpenHandles to find leaks. Active timers can also cause this, ensure that .unref() was called on them.
Test Suites: 402 passed, 402 total
Tests:       3404 passed, 3404 total
Snapshots:   2 passed, 2 total
Time:        246.497 s
Ran all test suites.
Force exiting Jest: Have you considered using `--detectOpenHandles` to detect async operations that kept running after all tests finished?
> @dwt/shared@0.0.0 test
> vitest --run
 RUN  v4.1.10 C:/Users/knick/dev/disney-app/.worktrees/fix-crowd-factor-inputs/packages/shared
 Test Files  68 passed (68)
      Tests  976 passed (976)
   Start at  22:57:20
   Duration  6.06s (transform 25.83s, setup 0ms, import 81.10s, tests 9.98s, environment 22ms)
EXIT: 0
```

What this proves: all three workspaces typecheck and every test passes on the combined change, including the FEAT tests (crowdFactorInputs unit and property tests, seasonalPrior, predictionCrowdInputs, migration0083, crowdForecastReconcileVersion, crowdModelVersionTransition and the added cases). It does not re-prove the backtest numbers, which come from the FEAT-001 run against Neon (`## Backtest`). The Jest "worker failed to exit gracefully" warning is a mobile teardown message and does not fail the run. The `Failed to sample park` and `Connection terminated unexpectedly` log lines in the API section come from tests that exercise those error paths on purpose.
