# Review: promote Step 3A wait-bias correction to served (MK + HS)

Diff reviewed: `d1830df...476b841` (one commit, 20 files) in `.worktrees/promote-3a-wait-bias`. Suites were not re-run. I relied on the recorded evidence below.

## Evidence against the brief

- **Promoted parks serve corrected values.** `predictionService.getDaySnapshotWithRaw` (lines ~284-364, 474-484) reads `getWaitForecastAccuracies` only when `waitBiasServedParks.has(park)`. It picks the row at `nearestTrackedLeadDays(lead)` with `raw_sample_count >= 30` and a finite `raw_bias`, records the raw value, then applies `servedWaitWithBiasCorrection`. All of this runs before the R4.5 live substitution. `getDaySnapshot` returns `.snapshots` from that call. Callers pass canonical `Park` names: `trips/routes.ts:1619` uses `item.park` typed as `Park`, and capture uses `experiences.park`. That means `has(park)` matches `'Magic Kingdom'`/`'Hollywood Studios'`.
- **Non-promoted parks are unchanged.** EPCOT/AK make no extra read, and the hour loop is otherwise untouched. Shadow 3A there now reads `raw_bias`/`raw_sample_count`. These equal `bias`/`sample_count` for three reasons: the 0082 backfill copies them, `raw = predicted` at those parks so `raw_error = error`, and both tallies use the same EMA weight form from equal counts. The challenger values and the Step 4 firing set (`!threeAEligible`, previously `challenger === null`) are therefore unchanged.
- **Raw persistence and bias from raw error.**
  - `upsertWaitForecastLogs` inserts `raw_predicted_wait_minutes` but leaves it out of `DO UPDATE SET`, so it is frozen with `predicted`. The pairing `WHERE` is untouched.
  - Reconcile writes `raw_error = (raw ?? predicted) − observed` and keeps a separate raw EMA. The `?? predicted` fallback is correct for rows captured before deploy, which held raw values.
  - `getWaitForecastAccuracies` is `SELECT *`, so it returns the new columns.
  - Self-cancel guards: `waitForecastAccuracy.test.ts` (error 6 / raw_error 12, expecting `raw_bias ≈ 12`) and the Property 27 loop test in `predictionWaitBiasPromotion.test.ts`. The recorded mutation check (raw tally fed from `error`) fails 3 tests, and `raw_bias→bias` fails 7.
- **Config.** `WAIT_BIAS_SERVED_PARKS` is parsed by the pure `waitBiasConfig.ts` and validated in `superRefine` (an unknown name raises `ConfigError`). Unset gives MK,HS and empty gives `[]`. `config.waitBias.test.ts` covers the default, normalization, empty and invalid values, and has a structural guard on the `composeServices.ts` wiring.
- **±15 clamp and Step 4.** `applyWaitBiasCorrection`'s body is unchanged and `crowdMultiplierVariant` is untouched.
- **Migration.** `0082` is additive and idempotent (`IF NOT EXISTS`, and the backfill only touches rows where `raw_mae IS NULL`). It uses none of HAVING, OVER or substr. `migration0082.test.ts` covers the backfill, a reapply that does not clobber, the CHECK, and NULL log columns. The pg-mem all-migrations helper suite (accountDeletion) passes.
- **Spec.** R20 (20.1–20.9), Properties 26–27, task 24 and graph waves 34–36 were added. The R7.8 and R18.10 edits are verified pure appends with the prefix preserved. Nothing was renumbered.
- **Docs.** `.env.example`, `render.yaml` (comment only, reason stated), and the `docs/features.md` row and snapshot line are updated. A README change is not needed because the var is optional. No HomeSearchBar entry applies.
- **Verification evidence.** The report pastes the literal `npm run verify` tail: api 717/5833, mobile 402/3404, shared 68/976, all typechecks run, `VERIFY_EXIT 0`, with no `error TS` and no threshold failures. The livedb file ran against `dwt-postgres` with 36 passed and none skipped.
- **Final report contents.** The report states the env var name and format, the raw column names, and the January served-vs-raw queries, as the brief requires.

## Notes (not blockers)

- The rebase onto develop's tip and the `merge --ff-only` into the user's checkout have not happened yet ("Not pushed, not merged"). This review treats them as the post-approval step.
- The `docs/features.md` snapshot line names the base commit `d1830df` rather than the feature commit. This is disclosed and harmless.

## Verdict

APPROVED. No blockers found.
