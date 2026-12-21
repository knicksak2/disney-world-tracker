-- crowd-calendar R21: stamp every forecast row and bias tally with the crowd
-- forecast model version that produced it.
--
-- Why: R21 replaces the hard-coded "typical" crowd-factor inputs ($25 Multi
-- Pass price, 12 open hours) with per-park trailing medians. The served and
-- shadow wait bias corrections (R20, raw_bias) and the published calendar's
-- calibration (R7.4, crowd_forecast_accuracy.bias) are slow EMAs fitted to the
-- old, inflated model. Subtracting them from the fixed model would
-- under-predict MK/HS waits and the calendar for weeks. So a tally is applied
-- only when its version equals the running model's, and reconcile restarts a
-- stale tally from its first current-version sample.
--
-- DEFAULT 1 marks every existing row, and every row an old instance writes
-- during the deploy switchover, as the old model. New code writes 2. No data
-- update is needed. Additive and idempotent (ADD COLUMN IF NOT EXISTS), so
-- re-applying never changes a stored version.
BEGIN;
ALTER TABLE wait_forecast_log ADD COLUMN IF NOT EXISTS model_version INTEGER NOT NULL DEFAULT 1 CHECK (model_version >= 1);
ALTER TABLE crowd_forecast_log ADD COLUMN IF NOT EXISTS model_version INTEGER NOT NULL DEFAULT 1 CHECK (model_version >= 1);
ALTER TABLE wait_forecast_accuracy ADD COLUMN IF NOT EXISTS raw_model_version INTEGER NOT NULL DEFAULT 1 CHECK (raw_model_version >= 1);
ALTER TABLE crowd_forecast_accuracy ADD COLUMN IF NOT EXISTS model_version INTEGER NOT NULL DEFAULT 1 CHECK (model_version >= 1);
COMMENT ON COLUMN wait_forecast_log.model_version IS
  'Crowd forecast model version the frozen prediction came from (R21); 1 = before crowd-calendar R21. Only current-version rows feed the raw tally.';
COMMENT ON COLUMN crowd_forecast_log.model_version IS
  'Crowd forecast model version the frozen forecast came from (R21); 1 = before crowd-calendar R21. Only current-version rows feed crowd_forecast_accuracy.';
COMMENT ON COLUMN wait_forecast_accuracy.raw_model_version IS
  'Crowd forecast model version the raw tally (raw_mae/raw_bias/raw_sample_count) was measured on (R21); 1 = before crowd-calendar R21. A stale tally is never applied.';
COMMENT ON COLUMN crowd_forecast_accuracy.model_version IS
  'Crowd forecast model version the tally was measured on (R21); 1 = before crowd-calendar R21. A stale tally is never applied by R7.4.';
COMMIT;
