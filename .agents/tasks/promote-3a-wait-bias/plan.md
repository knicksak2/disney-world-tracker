# Implementation Plan: promote Step 3A wait-bias correction to served (MK + HS)

Worktree: `c:\Users\knick\dev\disney-app\.worktrees\promote-3a-wait-bias` (branch `promote-3a-wait-bias`, base `d1830df`).
Use absolute paths, or set `cwd` to the worktree on every command. Relative paths land in the user's main checkout, which has an uncommitted runbook you must not touch.
Never push. Pushing `develop` deploys production.

## Decisions (open points resolved)

1. **Env var: `WAIT_BIAS_SERVED_PARKS`.** Comma-separated canonical theme-park names, e.g. `Magic Kingdom,Hollywood Studios`.
   - Each entry is trimmed and matched case-insensitively against the 4 theme parks (`Magic Kingdom`, `EPCOT`, `Hollywood Studios`, `Animal Kingdom`), then normalized to the canonical spelling. Duplicates collapse.
   - Unset: defaults to `['Magic Kingdom', 'Hollywood Studios']`.
   - Empty or whitespace-only: `[]`, which turns the correction off everywhere and returns every park to shadow. This is the rollback lever.
   - Any other value, including a water park or a typo, is a `ConfigError` at startup that names the valid values. This matches the loader's fail-fast convention. On Render a failed build or boot keeps the previous instance live.
   - Changing the value needs only a Render env edit and a restart, not a code deploy.
2. **Raw columns.**
   - `wait_forecast_log` gets `raw_predicted_wait_minutes REAL` and `raw_error REAL`. Both are nullable because pre-migration rows have none.
   - `wait_forecast_accuracy` gets `raw_mae REAL`, `raw_bias REAL` and `raw_sample_count INTEGER NOT NULL DEFAULT 0 CHECK (raw_sample_count >= 0)`.
   - Capture writes `raw_predicted_wait_minutes` on every new row at every park. At non-promoted parks it equals `predicted_wait_minutes`, so one uniform rule holds everywhere.
   - Reconcile writes `raw_error = raw_predicted − observed`, falling back to `predicted` when raw is NULL on legacy rows. It keeps a raw EMA tally beside the unchanged served tally (`mae`/`bias`/`sample_count` stay "served model, from `error`").
   - Both the served correction and the shadow 3A read `raw_bias` gated on `raw_sample_count >= 30`, and never `bias`. This is what prevents self-cancelling.
   - Migration `0082` backfills `raw_mae/raw_bias/raw_sample_count = mae/bias/sample_count` where `raw_mae IS NULL`. That is true today because nothing has been served corrected, and it avoids a 30-sample warm-up that would pause the EPCOT/AK shadow and wake Step 4. Log rows are not backfilled; the NULL fallback covers them.
3. **Challenger column at promoted parks.** Where 3A is served, the 3A shadow write stops, because it would equal the served value and the raw columns now hold the counterfactual. Step 4's firing condition is restated as "3A is not eligible for this `(experience_id, lead_days)`" (no `raw_sample_count >= 30` row), not "challenger is null". Step 4 therefore fires on exactly the rows it fires on today and stays dormant. At MK/HS the column carries only Step 4 values on ineligible rides. MK/HS `challenger_*` tallies in `wait_forecast_accuracy` freeze at their pre-promotion 3A-shadow values plus any Step 4 rows. EPCOT/AK are numerically unchanged.
4. **Served path scope.** The correction lives in `predictionService.getDaySnapshot`, the value R18 scores and the planner/optimizer consume.
   - Bias row: `(experience_id, nearestTrackedLeadDays(lead))`. Lead is in WDW calendar days, floored at 0. `nearestTrackedLeadDays` picks the nearest of `[7,3,1]`, with ties going to the shorter lead: 0→1, 2→1, 5→3, 6+→7. At capture leads 1/3/7 this is the exact key, so served eligibility equals capture's 3A eligibility.
   - Formula: `servedWaitWithBiasCorrection(raw, raw_bias)` = `raw` when `raw <= 0`, else `max(0, round(applyWaitBiasCorrection(raw, raw_bias)))`. A closed hour or an hour with no data stays 0, and served values stay integers. The ±15 clamp is unchanged.
   - Order: applied before the R4.5 current-hour live substitution, so a live reading is never corrected. Single-rider waits are not corrected.
   - Non-promoted parks make no extra query and produce byte-identical output.
   - `getWaitInsights` is a different model (shape × multiplier) that R18 does not score, so it is unchanged. This is a known gap to report.
5. **DTO/mobile: no change.** `WaitSnapshot` and `@dwt/shared` are untouched. Capture gets raw values through a new internal `PredictionService.getDaySnapshotWithRaw` method, not through the wire DTO. The mobile app is unchanged. `trips/routes.ts`'s structural `predictionService` type is unchanged.
6. **Docs.**
   - `README.md`: no change, because the var is not required at startup (steering rule). State this in the report.
   - `apps/api/.env.example`: add the documented key.
   - `render.yaml`: add a comment block only, with no `- key:` entry. The code default applies, and a blueprint `value:` could overwrite a dashboard edit on blueprint sync.
   - `docs/features.md`: update the "Wait forecasting" row and the snapshot line.
   - No Home search entry is needed (no screen).

## Tasks

- [ ] 0. Prerequisite: build shared dist (gitignored; already built once during planning, rebuild if missing).
      Files: none
      Verify: from the worktree root, run `npm run build:shared`, which should exit 0. Then from `apps/api`, run `npx vitest run src/services/intelligence/__tests__/waitForecastAccuracy.test.ts --coverage.enabled=false`, which should pass (baseline 122/122 across the 6 files in the Digest).

- [ ] 1. Amend the crowd-calendar spec additively before code. Never renumber or delete.
      - `requirements.md`: add **Requirement 20: Served Per-Ride Wait Bias Correction at Promoted Parks**, placed after R19, with EARS criteria 20.1–20.9 matching Decisions 1–5:
        - 20.1: served formula, lead mapping, 0 stays 0, before R4.5, SR untouched.
        - 20.2: non-promoted parks unchanged, no extra read.
        - 20.3: `WAIT_BIAS_SERVED_PARKS` format, default, empty, invalid.
        - 20.4: capture freezes served `predicted_wait_minutes` and `raw_predicted_wait_minutes`.
        - 20.5: reconcile writes `raw_error` and the raw tally; the served tally is unchanged.
        - 20.6: the correction input is `raw_bias`/`raw_sample_count >= 30`, never the served bias (self-cancel rationale).
        - 20.7: 3A shadow not written where 3A is served; Step 4 condition = 3A ineligible, unchanged firing.
        - 20.8: migration backfill rationale.
        - 20.9: this is R18.6's deliberate promotion; `WaitSnapshot` DTO, mobile and `getWaitInsights` unchanged.
        Append (do not rewrite) a one-sentence "Amended by R20" note to R18.10 (bias read is `raw_bias`/`raw_sample_count`; not written where served) and to R7.8 ("already active" means 3A-eligible, whether served or shadow).
      - `design.md`: add `### Property 26: Served wait bias correction is bounded, park-scoped, and leaves non-promoted parks identical` (**Validates:** 20.1, 20.2, 20.3) and `### Property 27: The correction's bias is scored on the raw model error, so it cannot cancel itself` (**Validates:** 20.4, 20.5, 20.6, 20.7).
        - Property 26 statement: for raw ≥ 0, `served = raw` when raw = 0, else `max(0, round(raw − clamp(bias, ±15)))`, so `|served − raw| ≤ 15`. Non-promoted parks are byte-identical.
        - Append R20 notes to Property 22 (bias = `raw_bias`; non-promoted rows only) and Property 23 (eligibility-based exclusivity).
        - Add `WAIT_BIAS_SERVED_PARKS` to Configuration & Constants → Env vars.
        - Add a `### Migration 0082_wait_forecast_raw_prediction.sql` bullet under Data Models (next to the 0033 section).
      - `tasks.md`: add `- [ ] 24. Serve the Step 3A wait bias correction at promoted parks (R20, Properties 26–27)` with sub-tasks 24.1–24.6 mirroring plan items 2–7 (`_Requirements:_` lines citing 20.x). Add waves `{ "id": 34, "tasks": ["24.1","24.2","24.3"] }`, `{ "id": 35, "tasks": ["24.4","24.5"] }`, `{ "id": 36, "tasks": ["24.6"] }` to the dependency graph. Checkboxes must be `- [ ]`/`- [x]` only. Tick 24.x only after its code and tests pass.
      Files: `.kiro/specs/crowd-calendar/requirements.md`, `.kiro/specs/crowd-calendar/design.md`, `.kiro/specs/crowd-calendar/tasks.md`
      Verify: open each file and check that R1–R19, Properties 1–25 and tasks 1–23 are unchanged (`git diff --stat` shows only additions plus the appended notes). The graph JSON must still parse: `node -e "const s=require('fs').readFileSync('.kiro/specs/crowd-calendar/tasks.md','utf8');JSON.parse(s.split('```json')[1].split('```')[0]);console.log('ok')"` should print `ok`.

- [ ] 2. Add migration `apps/api/migrations/0082_wait_forecast_raw_prediction.sql` and its pg-mem test.
      SQL inside `BEGIN; … COMMIT;`, exactly this shape (probed under pg-mem with and without `noAstCoverageCheck`: applies twice cleanly and the CHECK rejects −1):
      ```sql
      ALTER TABLE wait_forecast_log ADD COLUMN IF NOT EXISTS raw_predicted_wait_minutes REAL;
      ALTER TABLE wait_forecast_log ADD COLUMN IF NOT EXISTS raw_error REAL;
      ALTER TABLE wait_forecast_accuracy ADD COLUMN IF NOT EXISTS raw_mae REAL;
      ALTER TABLE wait_forecast_accuracy ADD COLUMN IF NOT EXISTS raw_bias REAL;
      ALTER TABLE wait_forecast_accuracy ADD COLUMN IF NOT EXISTS raw_sample_count INTEGER NOT NULL DEFAULT 0 CHECK (raw_sample_count >= 0);
      UPDATE wait_forecast_accuracy SET raw_mae = mae, raw_bias = bias, raw_sample_count = sample_count WHERE raw_mae IS NULL;
      COMMENT ON COLUMN wait_forecast_log.raw_predicted_wait_minutes IS '...uncorrected model output (R20)...';
      COMMENT ON COLUMN wait_forecast_accuracy.raw_bias IS '...bias of the uncorrected model; the only input to the served/shadow correction (R20.6)...';
      ```
      Add a header comment explaining the self-cancel reason and why the backfill is valid. Do not use HAVING, window functions, `substr`, partial indexes, or `NULLS LAST` (pg-mem build helper `accountDeletion/__tests__/helpers.ts` applies every migration).
      Test `apps/api/src/db/__tests__/migration0082.test.ts`: copy `migration0081.test.ts`'s `buildPgMemDatabase`/`applyMigration` and its base list (0001, 0015, 0020, 0033). Assertions:
      - Before 0082, insert an `experiences` row and a `wait_forecast_accuracy` row (`mae 10, bias 6, sample_count 40`). After applying 0082, the row has `raw_mae 10, raw_bias 6, raw_sample_count 40`.
      - Update `raw_bias` to 3, reapply 0082: no error, and `raw_bias` is still 3 (idempotent, no clobber).
      - Inserting `raw_sample_count = -1` throws.
      - A `wait_forecast_log` insert without the raw columns succeeds, with both raw columns NULL.
      - Structural guard: the SQL text contains no `HAVING`, `OVER (` or `substr(`.
      Files: `apps/api/migrations/0082_wait_forecast_raw_prediction.sql`, `apps/api/src/db/__tests__/migration0082.test.ts`
      Verify: from `apps/api`, run `npx vitest run src/db/__tests__/migration0082.test.ts src/services/accountDeletion --coverage.enabled=false`. All should pass, which proves the all-migrations pg-mem helper still builds.

- [ ] 3. Pure helpers in `waitMath.ts`, plus unit and property tests.
      - Move `WAIT_FORECAST_LEAD_DAYS = [7, 3, 1] as const` and `WAIT_FORECAST_ACCURACY_MIN_SAMPLES_FOR_CHALLENGER = 30` (keep the name the design cites) from `derivedStatsService.ts` into `waitMath.ts` as exports, and import them back into `derivedStatsService.ts` (no value change).
      - Add `nearestTrackedLeadDays(leadDays: number): number`: nearest of `WAIT_FORECAST_LEAD_DAYS`, ties to the smaller lead, input floored at 0.
      - Add `servedWaitWithBiasCorrection(rawWaitMinutes: number, biasMinutes: number): number`: returns raw when `!(raw > 0)`, else `Math.max(0, Math.round(applyWaitBiasCorrection(raw, biasMinutes)))`.
      - Update `applyWaitBiasCorrection`'s doc comment: it is now also used on the served path at promoted parks (R20). Leave its body untouched.
      - Tests in `intelligenceMath.prop.test.ts`:
        - Unit cases: 0→1, 1→1, 2→1, 3→3, 4→3, 5→3, 6→7, 7→7, 30→7, −2→1. `servedWait(0, −10) = 0`, `servedWait(50, 6) = 44`, `servedWait(60, 50) = 45`, `servedWait(5, 10) = 0`, `servedWait(40, 2.4) = 38`.
        - fast-check property tagged `// Feature: crowd-calendar, Property 26: …`, `numRuns: 200`, over integer raw 0..300 and finite bias −100..100. Assert: the result is an integer; 0 maps to 0; otherwise result ≥ 0 and `|result − raw| ≤ 15`; and the result equals `max(0, round(raw − clamp(bias)))`.
      Files: `apps/api/src/services/intelligence/waitMath.ts`, `apps/api/src/services/intelligence/derivedStatsService.ts` (imports only), `apps/api/src/services/intelligence/__tests__/intelligenceMath.prop.test.ts`
      Verify: from `apps/api`, run `npx vitest run src/services/intelligence/__tests__/intelligenceMath.prop.test.ts src/services/intelligence/__tests__/waitForecastAccuracy.test.ts --coverage.enabled=false`, which should pass. Then from the root, `npm run typecheck` should exit 0.

- [ ] 4. Config: `WAIT_BIAS_SERVED_PARKS`, with a tested default.
      - New pure module `apps/api/src/services/intelligence/waitBiasConfig.ts`, following the `tripBooking/reminderConfig.ts` pattern:
        - `WAIT_BIAS_ELIGIBLE_PARKS: readonly Park[]` (the 4 theme parks, `import type { Park } from '@dwt/shared'`).
        - `DEFAULT_WAIT_BIAS_SERVED_PARKS: readonly Park[] = ['Magic Kingdom', 'Hollywood Studios']`.
        - `parseWaitBiasServedParks(raw: string | undefined): { ok: true; parks: Park[] } | { ok: false; invalid: string[] }`, implementing the Decision 1 rules.
      - `config.ts`:
        - Add `WAIT_BIAS_SERVED_PARKS: z.string().optional()` to the env schema, near `CROWD_SEED_DIR`.
        - In the existing `.superRefine`, call the parser and add an issue at path `['WAIT_BIAS_SERVED_PARKS']` with message `WAIT_BIAS_SERVED_PARKS has unknown park(s) "<list>"; use a comma-separated list of: Magic Kingdom, EPCOT, Hollywood Studios, Animal Kingdom (empty = none)`.
        - Add `readonly waitBiasServedParks?: readonly Park[]` to `AppConfig.intelligence`. It is optional so the ~11 test files that hand-build `intelligence: { samplingCronSecret, crowdSeedDir }` still typecheck.
        - Set `waitBiasServedParks` in `loadConfig`'s `intelligence` block from the parser.
      - `apps/api/.env.example`: add after the LL block a commented `# Wait forecasting (crowd-calendar R20)` section with `WAIT_BIAS_SERVED_PARKS="Magic Kingdom,Hollywood Studios"`, and comments covering unset/empty/rollback behavior.
      - `render.yaml`: inside `envVars`, add a comment block only (no `- key:`) explaining that `WAIT_BIAS_SERVED_PARKS` is optional, the code default is MK+HS, it is set in the dashboard to change, empty turns it off, and why it is not a blueprint value.
      - Test `apps/api/src/__tests__/config.waitBias.test.ts`, copying `validBaseEnv()` from `config.lightningLane.test.ts`. Cases:
        - unset → `['Magic Kingdom','Hollywood Studios']`
        - `'Magic Kingdom'` → `['Magic Kingdom']`
        - `' epcot , Animal Kingdom,EPCOT '` → `['EPCOT','Animal Kingdom']`
        - `''` → `[]`; `'  '` → `[]`
        - `'Typhoon Lagoon'` → throws `ConfigError` whose message contains `WAIT_BIAS_SERVED_PARKS`
        - `'Magic Kingdom,Epcot Center'` → throws
      Files: `apps/api/src/services/intelligence/waitBiasConfig.ts`, `apps/api/src/config.ts`, `apps/api/src/__tests__/config.waitBias.test.ts`, `apps/api/.env.example`, `render.yaml`
      Verify: from `apps/api`, run `npx vitest run src/__tests__/config.waitBias.test.ts src/__tests__/config.lightningLane.test.ts src/__tests__/config.prop.test.ts --coverage.enabled=false`, which should pass. Then `npm run typecheck` should exit 0.

- [ ] 5. Repo and derived stats: persist raw values, score the raw tally, and move 3A/Step 4 gating to raw eligibility. Depends on 2 and 3. Served values do not change yet.
      `IntelligenceRepo.ts`:
      - Add required `raw_predicted_wait_minutes: number | null` and `raw_error: number | null` to `WaitForecastLogRow`.
      - Add required `raw_mae: number | null`, `raw_bias: number | null` and `raw_sample_count: number` to `WaitForecastAccuracyRow`. Required means tsc finds every constructor, and an omitted field can never clobber the raw tally.
      - `upsertWaitForecastLogs`: insert `raw_predicted_wait_minutes` as `$8::real[]` (`?? null`). Do NOT add it to `DO UPDATE SET`: it is frozen with `predicted`. The pairing `WHERE` stays as is.
      - `getWaitForecastLogsToReconcile`: add `raw_predicted_wait_minutes, raw_error` to the SELECT.
      - `updateWaitForecastReconciliation`: add `raw_error` to the row type, `SET raw_error = t.raw_error`, and `$8::real[]`.
      - `upsertWaitForecastAccuracies`: add `raw_mae $9::real[]`, `raw_bias $10::real[]`, `raw_sample_count $11::int[]` to the INSERT/unnest and to `DO UPDATE SET`.
      - Update the doc comments on the freeze invariant (raw is frozen with predicted).
      `derivedStatsService.ts`:
      - **Reconcile:**
        - `rawPredicted = log.raw_predicted_wait_minutes ?? log.predicted_wait_minutes`, and `rawError = rawPredicted − observedWait`. Push `raw_error`.
        - The default `acc` adds `raw_mae: null, raw_bias: null, raw_sample_count: 0`.
        - After the served tally, update a raw tally with the same weight form `2 / (min(raw_sample_count, 100) + 2)` via `updateAccuracy({ mae: raw_mae ?? 0, bias: raw_bias ?? 0, sampleCount: raw_sample_count }, rawError, w)`.
        - The served tally from `error` and the challenger tally are unchanged.
      - **Capture**, still calling `getDaySnapshot`, which is changed in item 6:
        - Set `const raw = entry.predictedWaitMinutes`.
        - Set `threeAEligible = !!acc && acc.raw_sample_count >= WAIT_FORECAST_ACCURACY_MIN_SAMPLES_FOR_CHALLENGER && acc.raw_bias != null && Number.isFinite(acc.raw_bias)`.
        - `challenger = threeAEligible ? applyWaitBiasCorrection(raw, acc.raw_bias) : null`.
        - Step 4 runs only when `!threeAEligible` (same body).
        - Push `raw_predicted_wait_minutes: raw`.
        - Update the Step 3A doc comment.
      Tests:
      - `waitForecastAccuracy.test.ts`:
        - Every accuracy fixture that sets `sample_count`/`bias` for a 3A case also gets `raw_mae`, `raw_bias` (same as `bias`) and `raw_sample_count` (same as `sample_count`). This is a deliberate fixture change: eligibility now reads the raw tally. Keep every existing assertion's value.
        - Add: capture writes `raw_predicted_wait_minutes === predicted_wait_minutes` on every row (fake prediction service).
        - Add: shadow 3A uses `raw_bias`, not `bias`. Fixture `bias 2, raw_bias 6, raw_sample_count 30`, predicted 50 → challenger 44. This fails if the code reads `bias`.
        - Add: Step 4 does not fire when 3A is eligible, even if the 3A value were absent.
        - Add: reconcile writes `raw_error` (pending `{predicted 44, raw_predicted 50}`, observed 38 → `error` 6, `raw_error` 12). The accuracy row then has `bias` ≈ 6 and `raw_bias` ≈ 12, each seeded at `sample_count`/`raw_sample_count` 1. This test fails if the raw tally were fed the served error.
        - Add: a legacy pending row with `raw_predicted_wait_minutes: null` gives `raw_error === error`.
      - `waitArchive.livedb.test.ts`, in the `wait_forecast_log SQL guarantees` describe: add `raw_predicted_wait_minutes: 52, raw_error: null` to `log()` and select the raw columns in `rows()`. Add:
        - the raw value is stored and NOT overwritten by a repeat capture with a different raw;
        - reconciliation writes `raw_error` and leaves `raw_predicted_wait_minutes` unchanged;
        - `getWaitForecastLogsToReconcile` returns `raw_predicted_wait_minutes`;
        - the accuracy round-trip includes `raw_mae/raw_bias/raw_sample_count`, updated on conflict.
        These need the `dwt-postgres` Docker container. It was up during planning; the tests skip without it, so confirm they ran rather than skipped.
      Files: `apps/api/src/services/intelligence/IntelligenceRepo.ts`, `apps/api/src/services/intelligence/derivedStatsService.ts`, `apps/api/src/services/intelligence/__tests__/waitForecastAccuracy.test.ts`, `apps/api/src/services/intelligence/__tests__/waitArchive.livedb.test.ts`
      Verify: from `apps/api`, run `npx vitest run src/services/intelligence/__tests__/waitForecastAccuracy.test.ts src/services/intelligence/__tests__/waitArchive.livedb.test.ts src/services/intelligence/__tests__/derivedStatsService.runs.test.ts --coverage.enabled=false`. All should pass with no skips in the livedb file. Then `npm run typecheck` should exit 0 and fix any other row constructors it flags.

- [ ] 6. Served correction in `predictionService`, `getDaySnapshotWithRaw`, wiring, and capture using it. Depends on 3, 4 and 5.
      `predictionService.ts`:
      - Add `waitBiasServedParks?: readonly string[]` to `PredictionServiceDeps`, defaulting to `[]` so existing tests and fakes are unchanged.
      - Export `interface DaySnapshotWithRaw { snapshots: Record<string, WaitSnapshot>; rawWaits: Record<string, Record<number, number>>; correctedExperienceIds: ReadonlySet<string> }`.
      - Add `getDaySnapshotWithRaw(experienceIds, park, date): Promise<DaySnapshotWithRaw>` to `PredictionService`.
      - Move the current `getDaySnapshot` body into an internal `computeDaySnapshot` that returns `DaySnapshotWithRaw`. `getDaySnapshot` returns `.snapshots`; `getDaySnapshotWithRaw` returns the whole object.
      - Inside `computeDaySnapshot`:
        - `promoted = servedParks.has(park) && typeof repo.getWaitForecastAccuracies === 'function'`.
        - When promoted, add `repo.getWaitForecastAccuracies(experienceIds)` to the existing `Promise.all`, with `.catch` logging a warning and resolving to `[]` (best effort: serve raw on failure). When not promoted, make no call.
        - `leadDays = Math.max(0, Math.round((Date.parse(`${targetDateStr}T00:00:00Z`) - Date.parse(`${snapshotClockDateStr}T00:00:00Z`)) / 86400000))`, and `bucket = nearestTrackedLeadDays(leadDays)`.
        - Per experience: `acc = byKey.get(`${id}|${bucket}`)`, and `eligible = acc && acc.raw_sample_count >= WAIT_FORECAST_ACCURACY_MIN_SAMPLES_FOR_CHALLENGER && Number.isFinite(acc.raw_bias)`.
        - In the hour loop, after `predictedWaitMinutes = Math.max(0, Math.round(adjustedWait))`, record `rawWaits[id][h]` = that value. If eligible, set `entry.predictedWaitMinutes = servedWaitWithBiasCorrection(raw, acc.raw_bias)` and add `id` to `correctedExperienceIds`.
        - The R4.5 live substitution block stays after this, unchanged. `singleRiderWaitMinutes` is unchanged.
      `composeServices.ts`: pass `waitBiasServedParks: config.intelligence.waitBiasServedParks ?? []` to `createPredictionService`.
      `derivedStatsService.ts` capture:
      - When `typeof deps.predictionService.getDaySnapshotWithRaw === 'function'`, call it. Otherwise fall back to `{ snapshots: await getDaySnapshot(...), rawWaits: {}, correctedExperienceIds: new Set() }`, mirroring the file's `typeof repo.x` style, so existing fakes keep the old path.
      - `predicted = entry.predictedWaitMinutes` (served), and `raw = rawWaits[id]?.[hour] ?? predicted`.
      - The 3A shadow challenger is `null` when `correctedExperienceIds.has(id)`; otherwise it is as in item 5, using `raw`.
      - The Step 4 gate stays `!threeAEligible`.
      - Log `predicted_wait_minutes: predicted, raw_predicted_wait_minutes: raw`.
      - Revise the doc comment and the "byte-identical" test's title/comment to "capture logs the served value verbatim; it never applies a correction itself", keeping its assertion.
      Tests:
      - New `apps/api/src/services/intelligence/__tests__/predictionWaitBiasPromotion.test.ts`. Use the fake-repo/clock pattern of `predictionLiveSubstitution.test.ts` (shapes for all 7 DOWs at several hours with nonzero avg and one hour at 0; add `getWaitForecastAccuracies: vi.fn()`). Cases (Property 26 tag):
        - (a) MK promoted, row `{lead_days: 1, bias: 2, raw_bias: 10, raw_sample_count: 40}`, target = tomorrow: every nonzero hour is `round(raw − 10)`, where raw comes from `getDaySnapshotWithRaw().rawWaits`, and not `raw − 2`. `correctedExperienceIds` has the id.
        - (b) A zero-raw hour stays 0 with a negative raw_bias (−8).
        - (c) EPCOT, not in the list: output `toEqual`s a service built without `waitBiasServedParks`, and `getWaitForecastAccuracies` is not called.
        - (d) `raw_sample_count: 29` gives output equal to raw.
        - (e) Lead mapping: today (lead 0) uses the lead-1 row; target +5 uses lead-3; target +14 uses lead-7. Give each row a different raw_bias.
        - (f) raw_bias 50 is clamped to 15.
        - (g) Today with a fresh Operating live wait: the current hour equals the live value, uncorrected, and other hours are corrected.
        - (h) `getWaitForecastAccuracies` rejecting gives raw output, with no throw.
        - (i) `getDaySnapshot(...)` `toEqual`s `getDaySnapshotWithRaw(...).snapshots`.
      - Self-cancel guard (Property 27 tag) in the same file, using a real `createDerivedStatsService` with the real prediction service from (a), sharing one `now`, and a repo object that has both prediction reads and the R18 surface from `waitForecastAccuracy.test.ts`'s `makeRepo`:
        - Run a recompute with an accuracy row `{bias: 2, sample_count: 40, raw_bias: 10, raw_sample_count: 40}` for leads 1/3/7.
        - Logged MK rows: `predicted === raw − 10` (rounded), `raw_predicted === raw`, `challenger_wait_minutes === null`.
        - Then a pending row `{predicted 40, raw 50}` reconciled against observed 38 moves `raw_bias` toward 12 and `bias` toward 2.
        - A version reading `bias`, or feeding the raw tally from `error`, fails both assertions.
      - `waitForecastAccuracy.test.ts`: add a fake with `getDaySnapshotWithRaw` returning served 44, raw 50 and `correctedExperienceIds = {EXP_A}` at MK:
        - the logged predicted is 44, raw 50, challenger null;
        - Step 4 is not written even with a scored crowd bias, provided 3A is eligible;
        - an EPCOT experience in the same run, not corrected, gets the 3A challenger from `raw_bias`.
      - Wiring guard in `config.waitBias.test.ts`: read `src/composeServices.ts` as text (drop `//` lines) and assert it contains `waitBiasServedParks: config.intelligence.waitBiasServedParks`. This is the `retirement.smoke.test.ts` structural pattern.
      Files: `apps/api/src/services/intelligence/predictionService.ts`, `apps/api/src/composeServices.ts`, `apps/api/src/services/intelligence/derivedStatsService.ts`, `apps/api/src/services/intelligence/__tests__/predictionWaitBiasPromotion.test.ts`, `apps/api/src/services/intelligence/__tests__/waitForecastAccuracy.test.ts`, `apps/api/src/__tests__/config.waitBias.test.ts`
      Verify: from `apps/api`, run `npx vitest run src/services/intelligence src/__tests__/config.waitBias.test.ts --coverage.enabled=false`. All should pass. Then `npm run typecheck` should exit 0. Also temporarily change `acc.raw_bias` to `acc.bias` in `computeDaySnapshot`, confirm (a) and the self-cancel test fail, then revert. Record this in the report.

- [ ] 7. Docs inventory.
      In `docs/features.md`, edit the "Wait forecasting" row (line ~45) to say: it serves a per-ride bias correction at the parks in `WAIT_BIAS_SERVED_PARKS` (default Magic Kingdom and Hollywood Studios), scores both the served and the raw model, and runs shadow challengers at the other parks. Bump the snapshot line to the current HEAD short sha, today's date and `82 API migrations`, with the spec count unchanged at 52. Tick tasks 24.1–24.6 in `tasks.md` only for items whose tests passed.
      Files: `docs/features.md`, `.kiro/specs/crowd-calendar/tasks.md`
      Verify: `git -C c:\Users\knick\dev\disney-app\.worktrees\promote-3a-wait-bias diff --stat` lists only the plan's files. No stray scripts exist and `git status` shows no `.js` artifacts.

- [ ] 8. Final gate, diff audit, commit, and report.
      - Run the full gate once, alone (no other vitest or node running). From the worktree root: `cmd /c "npm run build:shared > %TEMP%\b.txt 2>&1"`, then `cmd /c "npm run verify > %TEMP%\verify-3a.txt 2>&1"` and read `$LASTEXITCODE` in the same call. Then `Select-String` the file for `error TS`, `does not meet threshold`, `Test Files`, `Tests `, `Test Suites`, and the `@dwt/*@0.0.0 typecheck` lines. If `repoLandCounts.prop.test.ts` times out, re-run it alone, then re-run the gate once (memory: running-npm-verify-on-windows).
      - Audit `git diff` line by line against this plan.
      - Commit locally, staging explicit paths only (never `git add -A`), with a short lowercase subject, e.g. `serve 3a wait bias correction at mk/hs`. Do not push.
      - Report must include:
        - the literal verify tail and its exit code;
        - the behavior→test map;
        - env var `WAIT_BIAS_SERVED_PARKS` and its format;
        - the raw columns `wait_forecast_log.raw_predicted_wait_minutes`, `wait_forecast_log.raw_error`, `wait_forecast_accuracy.raw_mae`, `raw_bias`, `raw_sample_count`;
        - that README needed no change (the var is not startup-required);
        - the known gaps: `getWaitInsights` is uncorrected, and the admin accuracy page shows no raw columns and frozen MK/HS challenger tallies;
        - the January queries below, so the user can fill in the 2026-12-15 runbook's `PROMOTION_DATE`/`RAW_COL`/`RAW_ERR` (`RAW_COL = raw_predicted_wait_minutes`, `RAW_ERR = raw_error`).
      Files: none new
      Verify: `npm run verify` exit code 0, with every workspace's typecheck and tests green.

### January follow-up queries (paste into the final report)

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
The existing runbook Step 0/Step 2 queries stay valid for EPCOT/AK unchanged. At MK/HS after promotion, `challenger_*` holds only Step 4 rows (expected near zero), so do not read 3A from it there.

## Digest

Verified during planning:
- `npm run build:shared` exit 0. The worktree had no `packages/shared/dist` before, and API tests that import `@dwt/shared` failed to resolve.
- From `apps/api`, `npx vitest run src/services/intelligence/__tests__/waitForecastAccuracy.test.ts src/services/intelligence/__tests__/waitArchive.livedb.test.ts src/services/intelligence/__tests__/predictionLiveSubstitution.test.ts src/services/intelligence/__tests__/intelligenceMath.prop.test.ts src/__tests__/config.lightningLane.test.ts src/db/__tests__/migration0081.test.ts --coverage.enabled=false` → `Test Files 6 passed (6)`, `Tests 122 passed (122)`. Docker `dwt-postgres` was up, so the livedb file ran.
- A pg-mem probe of the exact migration SQL above passed (both `noAstCoverageCheck` settings, applied twice, CHECK enforced).
- Full gate: `npm run verify` (root: `npm run typecheck && npm run test`). On Windows, capture it via `cmd /c "… > file 2>&1"`.

Files and blocks:
- `apps/api/src/services/intelligence/derivedStatsService.ts`
  - Constants: `WAIT_FORECAST_LEAD_DAYS = [7,3,1]` at ~L57 and `WAIT_FORECAST_ACCURACY_MIN_SAMPLES_FOR_CHALLENGER = 30` at L86, both moving to `waitMath.ts`.
  - `captureWaitForecasts(now)` (L254–372): accuracy lookup `accuracyByKey` keyed `${id}|${lead}` (L281–286); Step 4 `crowdAccuracyByPark` for MK/AK (L290–300); loop calls `deps.predictionService.getDaySnapshot(experienceIds, park, targetDate)` (L310); 3A at L326–329 (`acc.sample_count >= 30 ? applyWaitBiasCorrection(entry.predictedWaitMinutes, acc.bias) : null`); Step 4 gated `if (challengerWaitMinutes === null)` (L335); `logs.push({...})` (L349–360).
  - `reconcileWaitForecasts(now)` (L374–508): `error = log.predicted_wait_minutes - observedWait` (L448); updates push (L452–460); default `acc` (L463–472); served EMA (L474–482); challenger EMA (L486–500).
  - Tests: `waitForecastAccuracy.test.ts`, `derivedStatsService.runs.test.ts`.
- `apps/api/src/services/intelligence/IntelligenceRepo.ts`
  - Interfaces `WaitForecastLogRow` (L30–42) and `WaitForecastAccuracyRow` (L43–52).
  - `upsertWaitForecastLogs` (L690–718): 7 unnest params, `ON CONFLICT … DO UPDATE SET challenger_wait_minutes … WHERE … EXCLUDED.predicted_wait_minutes = wait_forecast_log.predicted_wait_minutes`.
  - `getWaitForecastLogsToReconcile` (L721–730), with an explicit column list.
  - `updateWaitForecastReconciliation` (L736–774), 7 params.
  - `getWaitForecastAccuracies` (L776–783, `SELECT *`).
  - `upsertWaitForecastAccuracies` (L785–815), 8 params.
  - Tests: `waitArchive.livedb.test.ts` describe `wait_forecast_log SQL guarantees (live Postgres)` (L318–566: `log()` helper L353, `rows()` L374, accuracy round-trip L546).
- `apps/api/src/services/intelligence/predictionService.ts`
  - `PredictionServiceDeps` (L14–27) and `PredictionService` (L29–50).
  - `getDaySnapshot` (L228–451). It computes `snapshotClockDateStr = wdwToday(snapshotClock)` (L238) and a `Promise.all` of 8 reads (L241–285). The hour loop sets `predictedWaitMinutes: Math.max(0, Math.round(adjustedWait))` (L388–391). R4.5 live substitution follows (L404–423).
  - `getWaitInsights` (L703–) is unchanged.
  - Tests: `predictionLiveSubstitution.test.ts` (fake repo pattern L44–59, `makeService` L74–81), `predictionSnapshot.test.ts`, `waitArchive.livedb.test.ts` prediction-neutrality.
- `apps/api/src/services/intelligence/waitMath.ts`: `WAIT_BIAS_CORRECTION_BOUND_MINUTES = 15` and `applyWaitBiasCorrection(predicted, biasMinutes)` (~L37–53); `crowdMultiplierVariant` (~L74). Test: `intelligenceMath.prop.test.ts` (imports `applyWaitBiasCorrection` L21; `numRuns` 100/200 pattern).
- `apps/api/src/composeServices.ts`: `createPredictionService({ repo: intelligenceRepo, weatherClient, liveService })` at L742–746; `createDerivedStatsService` at L747.
- `apps/api/src/config.ts`: env schema `CROWD_SEED_DIR` (L222); `.superRefine((data, ctx) => …)` (L428); `AppConfig.intelligence { samplingCronSecret; crowdSeedDir }` (L808–811); `loadConfig` intelligence block (L1077–1080). Pattern test: `src/__tests__/config.lightningLane.test.ts` (`validBaseEnv()`).
- `apps/api/migrations/0033_stable_baseline_and_wait_archive.sql` (L87–123) defines both tables. Last migration is `0081_performance_indexes.sql`. Pattern test: `src/db/__tests__/migration0081.test.ts`.
- `apps/api/.env.example`: the LL block at L215–220 is the insertion point.
- `render.yaml`: `envVars` list, comment style as at L55–60.
- `docs/features.md`: snapshot line L3 (`8011d9f (2026-12-18). 52 specs, 81 API migrations.`); "Wait forecasting" row L45.
- `.kiro/specs/crowd-calendar/requirements.md`: R18 (L287–302), R18.10 (L302), R7.8 (L130), R19 last (L304–317).
- `.kiro/specs/crowd-calendar/design.md`: Properties 18/22/23 (L226–241); highest number is Property 25 (L260); Env vars (L304); R18 constants (L343–344); 0033 data model (L468–477).
- `.kiro/specs/crowd-calendar/tasks.md`: task 21.7/21.8 (L287–293); last task 23 (L327); graph waves end at id 33 (L332–371).
