-- crowd-calendar R20: serve the Step 3A per-ride wait bias correction at the
-- parks listed in WAIT_BIAS_SERVED_PARKS, and keep scoring the UNCORRECTED
-- model so the correction cannot cancel itself.
--
-- Why raw columns are needed: the correction subtracts a measured per-ride
-- bias. If that bias were measured against the served (already corrected)
-- prediction, the served error would shrink, the measured bias would drift
-- toward 0, and the correction would switch itself off. So every captured row
-- also freezes the raw model output (raw_predicted_wait_minutes), reconcile
-- scores it (raw_error), and wait_forecast_accuracy keeps a separate raw tally
-- (raw_mae/raw_bias/raw_sample_count). The correction reads only raw_bias.
--
-- Why the backfill is valid: before this migration no park was served a
-- corrected value, so the existing served tally (mae/bias/sample_count) IS the
-- raw model's tally. Copying it avoids a 30-sample warm-up that would pause
-- the EPCOT/Animal Kingdom shadow challenger. Log rows are not backfilled;
-- reconcile falls back to predicted_wait_minutes when the raw value is NULL.
--
-- Additive and idempotent (IF NOT EXISTS; the backfill only touches rows whose
-- raw_mae is still NULL), so re-applying never clobbers a live raw tally.
BEGIN;

ALTER TABLE wait_forecast_log ADD COLUMN IF NOT EXISTS raw_predicted_wait_minutes REAL;
ALTER TABLE wait_forecast_log ADD COLUMN IF NOT EXISTS raw_error REAL;

ALTER TABLE wait_forecast_accuracy ADD COLUMN IF NOT EXISTS raw_mae REAL;
ALTER TABLE wait_forecast_accuracy ADD COLUMN IF NOT EXISTS raw_bias REAL;
ALTER TABLE wait_forecast_accuracy ADD COLUMN IF NOT EXISTS raw_sample_count INTEGER NOT NULL DEFAULT 0 CHECK (raw_sample_count >= 0);

UPDATE wait_forecast_accuracy
   SET raw_mae = mae, raw_bias = bias, raw_sample_count = sample_count
 WHERE raw_mae IS NULL;

COMMENT ON COLUMN wait_forecast_log.raw_predicted_wait_minutes IS
  'Uncorrected model output frozen with predicted_wait_minutes (R20). Equals predicted_wait_minutes at parks not in WAIT_BIAS_SERVED_PARKS; NULL on rows captured before migration 0082.';
COMMENT ON COLUMN wait_forecast_log.raw_error IS
  'raw_predicted_wait_minutes - observed, in minutes (R20); falls back to predicted_wait_minutes when the raw value is NULL.';
COMMENT ON COLUMN wait_forecast_accuracy.raw_bias IS
  'Recency-weighted bias of the uncorrected model, in minutes. The only input to the served and shadow wait bias correction (R20.6).';

COMMIT;
