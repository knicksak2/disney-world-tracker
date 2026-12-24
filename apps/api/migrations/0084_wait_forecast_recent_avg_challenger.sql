-- crowd-calendar R23: storage for the recent-average event-adjusted shadow
-- wait challenger.
--
-- Why separate columns: `challenger_wait_minutes` / `challenger_error` and the
-- `challenger_*` tally are already shared by Step 3A shadow (EPCOT/AK) and
-- Step 4 (MK/AK). Writing a third model into them would mix three error
-- series in one tally. The new challenger runs at all four parks, so it gets
-- its own frozen prediction, its own error, and its own EMA tally.
--
-- `recent_avg_wait_minutes` is frozen at insert (absent from the ON CONFLICT
-- UPDATE, like `raw_predicted_wait_minutes`). NULL = no value (fewer than 3
-- same-weekday archive days, or captured before 0084). Shadow only: nothing
-- on the serving path reads these columns (R23.9). Additive and idempotent
-- (ADD COLUMN IF NOT EXISTS); no data update.
BEGIN;
ALTER TABLE wait_forecast_log ADD COLUMN IF NOT EXISTS recent_avg_wait_minutes REAL;
ALTER TABLE wait_forecast_log ADD COLUMN IF NOT EXISTS recent_avg_error REAL;
ALTER TABLE wait_forecast_accuracy ADD COLUMN IF NOT EXISTS recent_avg_mae REAL;
ALTER TABLE wait_forecast_accuracy ADD COLUMN IF NOT EXISTS recent_avg_bias REAL;
ALTER TABLE wait_forecast_accuracy ADD COLUMN IF NOT EXISTS recent_avg_sample_count INTEGER NOT NULL DEFAULT 0 CHECK (recent_avg_sample_count >= 0);
COMMENT ON COLUMN wait_forecast_log.recent_avg_wait_minutes IS
  'R23 shadow challenger: 56-day same-weekday recent archive mean with learned event lift, frozen at capture. Never served. NULL = no value.';
COMMENT ON COLUMN wait_forecast_log.recent_avg_error IS
  'R23: recent_avg_wait_minutes - observed_wait_minutes. NULL when there was no challenger value.';
COMMENT ON COLUMN wait_forecast_accuracy.recent_avg_mae IS
  'R23: EMA mean absolute error of the recent-average challenger (own tally, not model-version gated).';
COMMENT ON COLUMN wait_forecast_accuracy.recent_avg_bias IS
  'R23: EMA mean signed error of the recent-average challenger (own tally, not model-version gated).';
COMMENT ON COLUMN wait_forecast_accuracy.recent_avg_sample_count IS
  'R23: number of scored recent-average challenger samples in the tally.';
COMMIT;
