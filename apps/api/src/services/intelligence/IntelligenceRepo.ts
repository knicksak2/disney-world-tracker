import type { Pool } from 'pg';
import { mergeShowtimeEntries } from './showtimePatterns.js';
import { CROWD_FORECAST_MODEL_VERSION } from './crowdFactorInputs.js';

/**
 * Collapses a batch to one row per conflict key, last write winning.
 *
 * Required before any `INSERT ... ON CONFLICT DO UPDATE`: Postgres refuses to
 * update the same row twice within one command and raises `21000`
 * ("ON CONFLICT DO UPDATE command cannot affect row a second time"). A
 * sampling pass can legitimately produce two entries for the same bucket, so
 * this is a correctness requirement, not a micro-optimization.
 */
function dedupeByKey<T>(rows: readonly T[], keyOf: (row: T) => string): T[] {
  const map = new Map<string, T>();
  for (const row of rows) {
    map.set(keyOf(row), row);
  }
  return Array.from(map.values());
}

/**
 * Renders a value destined for a `DATE` column as `YYYY-MM-DD`.
 *
 * Sending a `Date` straight through would serialize a full timestamp, and a
 * late-evening Eastern instant carries the FOLLOWING UTC date — so a forecast
 * captured for Tuesday would silently land on Wednesday's row. Callers pass ET
 * mid-day instants, so taking the ISO date component is correct and explicit.
 */
function toDateKey(value: Date | string): string {
  if (typeof value === 'string') return value.split('T')[0]!;
  return value.toISOString().split('T')[0]!;
}

export interface WaitForecastLogRow {
  experience_id: string;
  date: Date;
  hour: number;
  lead_days: number;
  predicted_wait_minutes: number;
  forecasted_at: Date;
  /** R18.5: a shadow model's prediction on identical inputs. Never served. */
  challenger_wait_minutes: number | null;
  observed_wait_minutes: number | null;
  error: number | null;
  challenger_error: number | null;
  /**
   * R20.4: the uncorrected model output, frozen with `predicted_wait_minutes`.
   * Equals it at parks not served the wait bias correction. NULL on rows
   * captured before migration 0082.
   */
  raw_predicted_wait_minutes: number | null;
  /** R20.5: `raw_predicted_wait_minutes - observed` (falls back to predicted when raw is NULL). */
  raw_error: number | null;
  /**
   * R21.6: crowd forecast model version the prediction came from, frozen with it
   * (1 = before R21). Omitted on write: the running version. Missing on read
   * (fakes): counts as current.
   */
  model_version?: number;
  /**
   * R23.5: the recent-average event-adjusted shadow challenger, frozen at
   * insert. Separate from `challenger_wait_minutes` (Step 3A / Step 4). Never
   * served. NULL/omitted: no value.
   */
  recent_avg_wait_minutes?: number | null;
  /** R23.6: `recent_avg_wait_minutes - observed`; NULL when there was no value. */
  recent_avg_error?: number | null;
}

export interface WaitForecastAccuracyRow {
  experience_id: string;
  lead_days: number;
  /** Served model tally, scored from `error` (R18.4). */
  mae: number;
  bias: number;
  sample_count: number;
  challenger_mae: number | null;
  challenger_bias: number | null;
  challenger_sample_count: number;
  /**
   * R20.5/R20.6: the uncorrected model's tally, scored from `raw_error`.
   * `raw_bias` (gated on `raw_sample_count >= 30`) is the ONLY input to the
   * served and shadow wait bias correction, so the correction cannot cancel
   * itself by shrinking the error it is measured on.
   */
  raw_mae: number | null;
  raw_bias: number | null;
  raw_sample_count: number;
  /**
   * R21.6/R21.7: crowd forecast model version the raw tally was measured on. A
   * stale tally is never applied; reconcile restarts it on the first
   * current-version sample. Missing (fakes): counts as current.
   */
  raw_model_version?: number;
  /**
   * R23.6: the recent-average challenger's own tally, scored from
   * `recent_avg_error`. Not model-version gated. Missing (fakes): null/0.
   */
  recent_avg_mae?: number | null;
  recent_avg_bias?: number | null;
  recent_avg_sample_count?: number;
}

export interface RideShapeRow {
  experience_id: string;
  day_of_week: number;
  hour: number;
  avg_wait_minutes: number;
  sample_count: number;
  sr_avg_wait_minutes: number | null;
  sr_sample_count: number | null;
  stddev_wait: number;
  p50_wait: number;
  p90_wait: number;
  down_rate: number;
  /**
   * R14: slow-moving (~500-sample memory) expected wait that denominates the
   * Crowd_Index. `null` = not yet established. NEVER read by the wait
   * prediction tiers — those use the fast `avg_wait_minutes`.
   */
  baseline_wait_minutes: number | null;
  /** R14: sample count backing `baseline_wait_minutes`; gates basket eligibility. */
  baseline_sample_count: number;
}

export interface SeasonHourRow {
  experience_id: string;
  season: number;
  day_of_week: number;
  hour: number;
  avg_wait_minutes: number;
  sample_count: number;
  /**
   * R15: recency-weighted mean observed Crowd_Index of the samples that formed
   * this bucket. `null` = unknown, in which case the season tier falls back to
   * the unscaled direct average rather than asserting a level.
   */
  avg_crowd_index: number | null;
}

export interface ParkCrowdIndexRow {
  park: string;
  date: Date;
  crowd_index: number;
  daily_avg_wait: number;
  sample_count: number;
  source?: 'observed' | 'seed';
}

export interface ScheduleSignalRow {
  park: string;
  date: Date;
  open_time: Date | null;
  close_time: Date | null;
  early_entry: boolean;
  extended_evening: boolean;
  ticketed_event: boolean;
  ll_multipass_price_cents: number | null;
  ll_multipass_available?: boolean | null;
  ll_premier_price_cents?: number | null;
  ll_premier_available?: boolean | null;
  ll_prices_captured_at?: Date | null;
}

export interface LlSinglePriceRow {
  park: string;
  date: string;
  purchaseId: string;
  attractionName: string;
  priceCents: number;
  available: boolean | null;
}

export interface ForecastLogRow {
  park: string;
  date: Date;
  lead_days: number;
  forecast_index: number;
  forecasted_at: Date;
  observed_index: number | null;
  error: number | null;
  /** R21.6: crowd forecast model version the forecast came from (1 = before R21). Missing: current. */
  model_version?: number;
}

export interface ForecastAccuracyRow {
  park: string;
  lead_days: number;
  mae: number;
  bias: number;
  sample_count: number;
  /** R21.6/R21.7: model version the tally was measured on. A stale tally is never applied. Missing: current. */
  model_version?: number;
}

export interface ExperienceSignalRow {
  experience_id: string;
  has_single_rider: boolean;
  uses_virtual_queue: boolean;
  downtime_rate: number;
  ll_sellout_median_hour: number | null;
  sample_count: number;
}

export interface DailySignalRow {
  experience_id: string;
  date: Date;
  ll_price_cents: number | null;
  ll_available: boolean | null;
  used_virtual_queue: boolean | null;
  showtimes: any | null;
}

export interface ExperienceWeatherSensitivityRow {
  experience_id: string;
  condition: string;
  wait_multiplier: number;
  sample_count: number;
}

export interface ExperienceEventImpactRow {
  experience_id: string;
  event_type: string;
  wait_multiplier: number;
  sample_count: number;
}

export interface RideCascadeRow {
  down_experience_id: string;
  affected_experience_id: string;
  wait_delta: number;
  wait_pct_delta: number;
  baseline_wait: number;
  sample_count: number;
}

export interface WaitSampleRow {
  experience_id: string;
  observed_at: Date;
  wait_minutes: number;
  status: string;
}

export interface ShowTimePatternRow {
  experience_id: string;
  day_of_week: number;
  start_minutes: number;
  frequency: number;
  sample_count: number;
}

export interface DerivedStatRunRow {
  leg: string;
  last_success_at: Date | null;
  last_error_at: Date | null;
  last_error: string | null;
  consecutive_failures: number;
}

export interface SamplingRunRow {
  id: string;
  started_at: Date;
  completed_at: Date;
  outcome: 'success' | 'failed';
  error_message: string | null;
  parks_sampled_count: number;
  experiences_mapped_count: number;
  wait_samples_recorded_count: number;
  unmapped_with_wait_count: number;
  unmapped_sample: Array<{ name: string; id: string }> | null;
}

export interface RecordSamplingRunInput {
  started_at: Date;
  completed_at: Date;
  outcome: 'success' | 'failed';
  error_message?: string | null;
  parks_sampled_count?: number;
  experiences_mapped_count?: number;
  wait_samples_recorded_count?: number;
  unmapped_with_wait_count?: number;
  unmapped_sample?: Array<{ name: string; id: string }> | null;
}

export class IntelligenceRepo {
  constructor(private pool: Pool) {}

  async getRideShapes(experienceIds: string[]): Promise<RideShapeRow[]> {
    if (experienceIds.length === 0) return [];
    const res = await this.pool.query(
      `SELECT * FROM ride_shapes WHERE experience_id = ANY($1::uuid[])`,
      [experienceIds]
    );
    return res.rows;
  }

  /**
   * Same rows as `getRideShapes`, narrowed to the one `(day_of_week, hour)`
   * bucket a sampling pass actually reads. `ride_shapes` has up to 168 rows
   * per Experience (7 days x 24 hours); a pass only ever looks at today's
   * single bucket via a post-fetch `.find()`, so fetching every bucket over
   * the network on every ~10-minute pass was pure egress waste that also
   * grows unbounded as buckets densify. Use `getRideShapes` instead when the
   * caller genuinely needs every bucket (e.g. `recomputePercentiles`).
   */
  async getRideShapesForBucket(
    experienceIds: string[],
    dayOfWeek: number,
    hour: number,
  ): Promise<RideShapeRow[]> {
    if (experienceIds.length === 0) return [];
    const res = await this.pool.query(
      `SELECT * FROM ride_shapes WHERE experience_id = ANY($1::uuid[]) AND day_of_week = $2 AND hour = $3`,
      [experienceIds, dayOfWeek, hour]
    );
    return res.rows;
  }

  async upsertRideShapes(shapes: RideShapeRow[]): Promise<void> {
    if (shapes.length === 0) return;
    
    // Using unnest for bulk upsert
    const query = `
      INSERT INTO ride_shapes (
        experience_id, day_of_week, hour, avg_wait_minutes, sample_count,
        sr_avg_wait_minutes, sr_sample_count, stddev_wait, p50_wait, p90_wait, down_rate,
        baseline_wait_minutes, baseline_sample_count
      )
      SELECT * FROM unnest(
        $1::uuid[], $2::int[], $3::int[], $4::real[], $5::int[],
        $6::real[], $7::int[], $8::real[], $9::real[], $10::real[], $11::real[],
        $12::real[], $13::int[]
      ) AS t(
        experience_id, day_of_week, hour, avg_wait_minutes, sample_count,
        sr_avg_wait_minutes, sr_sample_count, stddev_wait, p50_wait, p90_wait, down_rate,
        baseline_wait_minutes, baseline_sample_count
      )
      ON CONFLICT (experience_id, day_of_week, hour) DO UPDATE SET
        avg_wait_minutes = EXCLUDED.avg_wait_minutes,
        sample_count = EXCLUDED.sample_count,
        sr_avg_wait_minutes = EXCLUDED.sr_avg_wait_minutes,
        sr_sample_count = EXCLUDED.sr_sample_count,
        stddev_wait = EXCLUDED.stddev_wait,
        p50_wait = EXCLUDED.p50_wait,
        p90_wait = EXCLUDED.p90_wait,
        down_rate = EXCLUDED.down_rate,
        baseline_wait_minutes = EXCLUDED.baseline_wait_minutes,
        baseline_sample_count = EXCLUDED.baseline_sample_count
    `;

    // Postgres refuses to update the same row twice in one command (21000), so
    // the batch must be deduped by its conflict key first. Last write wins.
    const deduped = dedupeByKey(shapes, s => `${s.experience_id}|${s.day_of_week}|${s.hour}`);

    const e = deduped.map(s => s.experience_id);
    const d = deduped.map(s => s.day_of_week);
    const h = deduped.map(s => s.hour);
    const a = deduped.map(s => s.avg_wait_minutes);
    const c = deduped.map(s => s.sample_count);
    const sra = deduped.map(s => s.sr_avg_wait_minutes);
    const src = deduped.map(s => s.sr_sample_count);
    const std = deduped.map(s => s.stddev_wait);
    const p50 = deduped.map(s => s.p50_wait);
    const p90 = deduped.map(s => s.p90_wait);
    const dr = deduped.map(s => s.down_rate);
    const bw = deduped.map(s => s.baseline_wait_minutes ?? null);
    const bc = deduped.map(s => s.baseline_sample_count ?? 0);

    await this.pool.query(query, [e, d, h, a, c, sra, src, std, p50, p90, dr, bw, bc]);
  }

  // Same pattern for season hours...
  async getSeasonHours(experienceIds: string[]): Promise<SeasonHourRow[]> {
    if (experienceIds.length === 0) return [];
    const res = await this.pool.query(
      `SELECT * FROM experience_season_hour WHERE experience_id = ANY($1::uuid[])`,
      [experienceIds]
    );
    return res.rows;
  }

  /**
   * Same rows as `getSeasonHours`, narrowed to the one `(season, day_of_week,
   * hour)` bucket a sampling pass actually reads. See
   * `getRideShapesForBucket` for why this exists — `experience_season_hour`
   * has up to 672 rows per Experience (4 seasons x 7 days x 24 hours) and a
   * pass only ever touches one of them via a post-fetch `.find()`.
   */
  async getSeasonHoursForBucket(
    experienceIds: string[],
    season: number,
    dayOfWeek: number,
    hour: number,
  ): Promise<SeasonHourRow[]> {
    if (experienceIds.length === 0) return [];
    const res = await this.pool.query(
      `SELECT * FROM experience_season_hour
       WHERE experience_id = ANY($1::uuid[]) AND season = $2 AND day_of_week = $3 AND hour = $4`,
      [experienceIds, season, dayOfWeek, hour]
    );
    return res.rows;
  }

  async upsertSeasonHours(hours: SeasonHourRow[]): Promise<void> {
    if (hours.length === 0) return;
    const query = `
      INSERT INTO experience_season_hour (
        experience_id, season, day_of_week, hour, avg_wait_minutes, sample_count, avg_crowd_index
      )
      SELECT * FROM unnest(
        $1::uuid[], $2::int[], $3::int[], $4::int[], $5::real[], $6::int[], $7::real[]
      ) AS t(experience_id, season, day_of_week, hour, avg_wait_minutes, sample_count, avg_crowd_index)
      ON CONFLICT (experience_id, season, day_of_week, hour) DO UPDATE SET
        avg_wait_minutes = EXCLUDED.avg_wait_minutes,
        sample_count = EXCLUDED.sample_count,
        avg_crowd_index = EXCLUDED.avg_crowd_index
    `;
    // Dedupe by conflict key before the query (Postgres 21000).
    const deduped = dedupeByKey(
      hours,
      h => `${h.experience_id}|${h.season}|${h.day_of_week}|${h.hour}`,
    );
    await this.pool.query(query, [
      deduped.map(h => h.experience_id),
      deduped.map(h => h.season),
      deduped.map(h => h.day_of_week),
      deduped.map(h => h.hour),
      deduped.map(h => h.avg_wait_minutes),
      deduped.map(h => h.sample_count),
      deduped.map(h => h.avg_crowd_index ?? null),
    ]);
  }

  async getParkCrowdIndices(park: string, dates: Date[]): Promise<ParkCrowdIndexRow[]> {
    if (dates.length === 0) return [];
    const dateStrings = dates.map(d => d.toISOString().split('T')[0]!);
    const res = await this.pool.query(
      `SELECT * FROM park_crowd_index WHERE park = $1 AND date = ANY($2::date[])`,
      [park, dateStrings]
    );
    return res.rows;
  }

  async getComparableCrowdIndices(park: string, targetDate: Date, _windowDays: number = 7): Promise<{ date: Date; crowd_index: number }[]> {
    // Fetch all park_crowd_index rows for this park, then let the caller's
    // pure selectComparableIndices do the day-of-year windowing.
    // SQL pre-filters to rows whose month is within plausible range of the target
    // (±1 month to cover the window at month boundaries), keeping the scan bounded.
    const targetMonth = targetDate.getMonth() + 1; // 1-12
    const monthLow = targetMonth === 1 ? 12 : targetMonth - 1;
    const monthHigh = targetMonth === 12 ? 1 : targetMonth + 1;

    let monthFilter: string;
    if (monthLow > monthHigh) {
      // Wraps around Dec/Jan: month IN (12, 1, 2) for a Jan target, etc.
      monthFilter = `EXTRACT(MONTH FROM date) IN (${monthLow}, ${targetMonth}, ${monthHigh})`;
    } else {
      monthFilter = `EXTRACT(MONTH FROM date) BETWEEN ${monthLow} AND ${monthHigh}`;
    }

    const res = await this.pool.query(
      `SELECT date, crowd_index FROM park_crowd_index
       WHERE park = $1
       AND ${monthFilter}`,
      [park]
    );
    return res.rows.map((r: any) => ({ date: new Date(r.date), crowd_index: r.crowd_index }));
  }

  async getParkCrowdIndicesForParksAndMonths(
    parks: string[],
    months: number[],
  ): Promise<ParkCrowdIndexRow[]> {
    if (parks.length === 0) return [];
    const uniqueMonths = Array.from(
      new Set(months.filter((m) => Number.isInteger(m) && m >= 1 && m <= 12)),
    ).sort((a, b) => a - b);

    const res =
      uniqueMonths.length === 0 || uniqueMonths.length >= 12
        ? await this.pool.query(
            `SELECT * FROM park_crowd_index WHERE park = ANY($1::text[])`,
            [parks],
          )
        : await this.pool.query(
            `SELECT * FROM park_crowd_index
             WHERE park = ANY($1::text[])
               AND EXTRACT(MONTH FROM date) IN (${uniqueMonths.join(', ')})`,
            [parks],
          );
    return res.rows;
  }


  async upsertParkCrowdIndices(indices: ParkCrowdIndexRow[]): Promise<void> {
    if (indices.length === 0) return;
    const query = `
      INSERT INTO park_crowd_index (
        park, date, crowd_index, daily_avg_wait, sample_count, source
      )
      SELECT * FROM unnest(
        $1::text[], $2::date[], $3::real[], $4::real[], $5::int[], $6::text[]
      ) AS t(park, date, crowd_index, daily_avg_wait, sample_count, source)
      ON CONFLICT (park, date) DO UPDATE SET
        crowd_index = CASE WHEN park_crowd_index.source = 'observed' AND EXCLUDED.source = 'seed' THEN park_crowd_index.crowd_index ELSE EXCLUDED.crowd_index END,
        daily_avg_wait = CASE WHEN park_crowd_index.source = 'observed' AND EXCLUDED.source = 'seed' THEN park_crowd_index.daily_avg_wait ELSE EXCLUDED.daily_avg_wait END,
        sample_count = CASE WHEN park_crowd_index.source = 'observed' AND EXCLUDED.source = 'seed' THEN park_crowd_index.sample_count ELSE EXCLUDED.sample_count END,
        source = CASE WHEN park_crowd_index.source = 'observed' AND EXCLUDED.source = 'seed' THEN park_crowd_index.source ELSE EXCLUDED.source END
    `;
    const deduped = dedupeByKey(indices, i => `${i.park}|${toDateKey(i.date)}`);
    await this.pool.query(query, [
      deduped.map(i => i.park),
      deduped.map(i => toDateKey(i.date)),
      deduped.map(i => i.crowd_index),
      deduped.map(i => i.daily_avg_wait),
      deduped.map(i => i.sample_count),
      deduped.map(i => i.source || 'observed'),
    ]);
  }

  async upsertParkScheduleSignals(signals: ScheduleSignalRow[]): Promise<void> {
    if (signals.length === 0) return;
    const query = `
      INSERT INTO park_schedule_signals (
        park, date, open_time, close_time, early_entry, extended_evening, ticketed_event,
        ll_multipass_price_cents, ll_multipass_available, ll_premier_price_cents, ll_premier_available,
        ll_prices_captured_at, ll_multipass_captured_at, ll_premier_captured_at
      )
      SELECT
        t.park, t.date, t.open_time, t.close_time, t.early_entry, t.extended_evening, t.ticketed_event,
        t.ll_multipass_price_cents, t.ll_multipass_available, t.ll_premier_price_cents, t.ll_premier_available,
        t.ll_prices_captured_at,
        CASE WHEN t.ll_multipass_price_cents IS NOT NULL THEN t.ll_prices_captured_at ELSE NULL END,
        CASE WHEN t.ll_premier_price_cents IS NOT NULL THEN t.ll_prices_captured_at ELSE NULL END
      FROM unnest(
        $1::text[], $2::date[], $3::timestamptz[], $4::timestamptz[], $5::boolean[], $6::boolean[], $7::boolean[],
        $8::int[], $9::boolean[], $10::int[], $11::boolean[], $12::timestamptz[]
      ) AS t(park, date, open_time, close_time, early_entry, extended_evening, ticketed_event,
        ll_multipass_price_cents, ll_multipass_available, ll_premier_price_cents, ll_premier_available, ll_prices_captured_at)
      ON CONFLICT (park, date) DO UPDATE SET
        open_time = EXCLUDED.open_time,
        close_time = EXCLUDED.close_time,
        early_entry = EXCLUDED.early_entry,
        extended_evening = EXCLUDED.extended_evening,
        ticketed_event = EXCLUDED.ticketed_event,
        ll_multipass_price_cents = COALESCE(EXCLUDED.ll_multipass_price_cents, park_schedule_signals.ll_multipass_price_cents),
        ll_multipass_available = COALESCE(EXCLUDED.ll_multipass_available, park_schedule_signals.ll_multipass_available),
        ll_premier_price_cents = COALESCE(EXCLUDED.ll_premier_price_cents, park_schedule_signals.ll_premier_price_cents),
        ll_premier_available = COALESCE(EXCLUDED.ll_premier_available, park_schedule_signals.ll_premier_available),
        ll_multipass_captured_at = CASE WHEN EXCLUDED.ll_multipass_price_cents IS NOT NULL THEN EXCLUDED.ll_prices_captured_at ELSE park_schedule_signals.ll_multipass_captured_at END,
        ll_premier_captured_at = CASE WHEN EXCLUDED.ll_premier_price_cents IS NOT NULL THEN EXCLUDED.ll_prices_captured_at ELSE park_schedule_signals.ll_premier_captured_at END,
        ll_prices_captured_at = CASE WHEN EXCLUDED.ll_multipass_price_cents IS NOT NULL OR EXCLUDED.ll_premier_price_cents IS NOT NULL THEN EXCLUDED.ll_prices_captured_at ELSE park_schedule_signals.ll_prices_captured_at END
    `;
    await this.pool.query(query, [
      signals.map(s => s.park),
      signals.map(s => s.date instanceof Date ? s.date.toISOString().slice(0, 10) : s.date),
      signals.map(s => s.open_time),
      signals.map(s => s.close_time),
      signals.map(s => s.early_entry),
      signals.map(s => s.extended_evening),
      signals.map(s => s.ticketed_event),
      signals.map(s => s.ll_multipass_price_cents),
      signals.map(s => s.ll_multipass_available ?? null),
      signals.map(s => s.ll_premier_price_cents ?? null),
      signals.map(s => s.ll_premier_available ?? null),
      signals.map(s => s.ll_prices_captured_at ?? null),
    ]);
  }

  async upsertLightningLaneSinglePrices(rows: readonly LlSinglePriceRow[]): Promise<void> {
    if (rows.length === 0) return;

    // Dedupe by park|date|purchase_id in a Map (round 5 M5)
    const deduped = new Map<string, LlSinglePriceRow>();
    for (const r of rows) {
      deduped.set(`${r.park}|${r.date}|${r.purchaseId}`, r);
    }
    const list = Array.from(deduped.values());

    const numericIds = list.map((r) => {
      const match = r.purchaseId.match(/_(\d+)$/);
      return match ? match[1]! : null;
    });

    const query = `
      INSERT INTO lightning_lane_single_prices (
        park, date, purchase_id, experience_id, attraction_name, price_cents, available
      )
      SELECT v.park, v.date, v.purchase_id, e.id, v.attraction_name, v.price_cents, v.available
      FROM unnest(
        $1::text[], $2::date[], $3::text[], $4::text[], $5::text[], $6::int[], $7::boolean[]
      ) AS v(park, date, purchase_id, numeric_id, attraction_name, price_cents, available)
      LEFT JOIN experiences e ON e.upstream_entity_id = v.numeric_id || ';entityType=Attraction'
      ON CONFLICT (park, date, purchase_id) DO UPDATE SET
        price_cents = EXCLUDED.price_cents,
        available = EXCLUDED.available,
        attraction_name = EXCLUDED.attraction_name,
        experience_id = EXCLUDED.experience_id,
        captured_at = now()
    `;

    await this.pool.query(query, [
      list.map((r) => r.park),
      list.map((r) => r.date),
      list.map((r) => r.purchaseId),
      numericIds,
      list.map((r) => r.attractionName),
      list.map((r) => r.priceCents),
      list.map((r) => r.available ?? null),
    ]);
  }

  async pruneLightningLaneSinglePrices(olderThanDate: string): Promise<number> {
    const res = await this.pool.query(
      `DELETE FROM lightning_lane_single_prices WHERE date < $1::date`,
      [olderThanDate],
    );
    return res.rowCount ?? 0;
  }

  async getLlSinglePricesLastCapturedAt(): Promise<Date | null> {
    const res = await this.pool.query(
      `SELECT max(captured_at) AS last_captured_at FROM lightning_lane_single_prices`,
    );
    const val = res.rows[0]?.last_captured_at;
    return val ? new Date(val) : null;
  }

  async getParkScheduleSignals(park: string, fromDate: Date, toDate: Date): Promise<ScheduleSignalRow[]> {
    const fromStr = fromDate.toISOString().split('T')[0]!;
    const toStr = toDate.toISOString().split('T')[0]!;
    const res = await this.pool.query(
      `SELECT * FROM park_schedule_signals WHERE park = $1 AND date >= $2 AND date <= $3`,
      [park, fromStr, toStr]
    );
    return res.rows;
  }

  async getParkScheduleSignalsForParks(
    parks: string[],
    fromDate: Date,
    toDate: Date,
  ): Promise<ScheduleSignalRow[]> {
    if (parks.length === 0) return [];
    const res = await this.pool.query(
      `SELECT * FROM park_schedule_signals
       WHERE park = ANY($1::text[]) AND date >= $2 AND date <= $3`,
      [parks, toDateKey(fromDate), toDateKey(toDate)],
    );
    return res.rows;
  }

  async insertWaitSamples(samples: WaitSampleRow[]): Promise<void> {
    if (samples.length === 0) return;
    const query = `
      INSERT INTO wait_samples (
        experience_id, observed_at, wait_minutes, status
      )
      SELECT * FROM unnest(
        $1::uuid[], $2::timestamptz[], $3::real[], $4::text[]
      ) AS t(experience_id, observed_at, wait_minutes, status)
      ON CONFLICT (experience_id, observed_at) DO NOTHING
    `;
    await this.pool.query(query, [
      samples.map(s => s.experience_id),
      samples.map(s => s.observed_at),
      samples.map(s => s.wait_minutes),
      samples.map(s => s.status),
    ]);
  }

  async pruneWaitSamples(before: Date): Promise<void> {
    await this.pool.query(`DELETE FROM wait_samples WHERE observed_at < $1`, [before]);
  }

  /**
   * R17: fold raw `wait_samples` into the bounded `wait_archive` aggregate, one
   * row per `(experience_id, ET date, ET hour)`.
   *
   * Runs entirely server-side as a single statement — the whole point is to
   * avoid streaming ~176k rows into Node to average them. `GROUP BY` guarantees
   * one row per conflict key, so no client-side dedupe is needed here (unlike the
   * batch upserts, which can legitimately carry duplicates).
   *
   * Idempotent: re-running over the same window recomputes each aggregate from
   * the raw rows and overwrites, so a day can be archived repeatedly without
   * double-counting. Days whose raw samples have already been pruned simply
   * produce no rows and their existing archive entries are left untouched
   * (R17.6) — the `WHERE observed_at >= $1` window can only ever narrow what is
   * recomputed, never delete.
   *
   * Bucketing is by **Eastern** calendar date and hour, matching `ride_shapes`;
   * a UTC bucketing would split a park evening across two dates. This is why the
   * query needs `AT TIME ZONE`, and therefore why it cannot be covered by the
   * pg-mem suites.
   *
   * Returns the number of archive rows written.
   */
  async archiveWaitSamples(since: Date): Promise<number> {
    const res = await this.pool.query(
      `INSERT INTO wait_archive (
         experience_id, date, hour, avg_wait_minutes, sample_count, min_wait_minutes, max_wait_minutes
       )
       SELECT
         ws.experience_id,
         (ws.observed_at AT TIME ZONE 'America/New_York')::date            AS date,
         EXTRACT(HOUR FROM ws.observed_at AT TIME ZONE 'America/New_York')::int AS hour,
         AVG(ws.wait_minutes)::real                                        AS avg_wait_minutes,
         COUNT(*)::int                                                     AS sample_count,
         MIN(ws.wait_minutes)::real                                        AS min_wait_minutes,
         MAX(ws.wait_minutes)::real                                        AS max_wait_minutes
       FROM wait_samples ws
       WHERE ws.observed_at >= $1
         AND ws.status = 'OPERATING'
       GROUP BY ws.experience_id, 2, 3
       ON CONFLICT (experience_id, date, hour) DO UPDATE SET
         avg_wait_minutes = EXCLUDED.avg_wait_minutes,
         sample_count     = EXCLUDED.sample_count,
         min_wait_minutes = EXCLUDED.min_wait_minutes,
         max_wait_minutes = EXCLUDED.max_wait_minutes`,
      [since],
    );
    return res.rowCount ?? 0;
  }

  /** R17.4: bounded retention for the archive. */
  async pruneWaitArchive(before: Date): Promise<void> {
    await this.pool.query(`DELETE FROM wait_archive WHERE date < $1`, [before]);
  }

  // -------------------------------------------------------------------------
  // R18: wait prediction accuracy logging + shadow evaluation
  // -------------------------------------------------------------------------

  /**
   * R18.2: the Experiences whose wait accuracy is worth measuring, ranked by
   * their frozen Ride_Baseline.
   *
   * Ranked by baseline rather than by the fast shape deliberately: the fast
   * shape moves with recent conditions, so ranking on it would quietly change
   * *which* rides are tracked from week to week and make the accuracy series
   * incomparable over time. The baseline is frozen, so the tracked set is stable.
   */
  async getTopExperiencesByBaseline(
    limit: number,
  ): Promise<Array<{ experience_id: string; park: string; peak_baseline: number }>> {
    const res = await this.pool.query(
      `SELECT rs.experience_id, e.park, MAX(rs.baseline_wait_minutes)::real AS peak_baseline
       FROM ride_shapes rs
       JOIN experiences e ON e.id = rs.experience_id
       WHERE rs.baseline_wait_minutes IS NOT NULL
         AND e.park IS NOT NULL
       GROUP BY rs.experience_id, e.park
       ORDER BY peak_baseline DESC
       LIMIT $1`,
      [limit],
    );
    return res.rows;
  }

  /**
   * Freezes wait predictions (R18.1).
   *
   * `predicted_wait_minutes` and `forecasted_at` are deliberately absent from the
   * ON CONFLICT UPDATE clause: accuracy must be measured against the forecast as
   * issued, so a re-run on the same day must NOT overwrite an earlier capture
   * with a fresher number.
   *
   * The challenger is frozen WITH the served prediction it was derived from,
   * because R18.5 scores it "on identical inputs" (Property 22: it must equal a
   * function of the stored `predicted_wait_minutes`). So a repeat capture may
   * only fill a challenger that is still null, and only when its served
   * prediction is identical to the stored one. It never overwrites an existing
   * challenger, and never nulls one out. Previously a same-day re-run
   * overwrote the challenger with one derived from a different served value,
   * leaving ~26% of batches unpaired (2026-11-10 runbook, anomaly 1).
   *
   * R20.4: `raw_predicted_wait_minutes` is frozen WITH `predicted_wait_minutes`
   * (inserted once, absent from the UPDATE clause), so the raw model output a
   * served corrected value came from can never be rewritten by a later run.
   *
   * R23.5: `recent_avg_wait_minutes` is frozen the same way (INSERT-only).
   */
  async upsertWaitForecastLogs(rows: WaitForecastLogRow[]): Promise<void> {
    if (rows.length === 0) return;
    const deduped = dedupeByKey(
      rows,
      r => `${r.experience_id}|${toDateKey(r.date)}|${r.hour}|${r.lead_days}`,
    );
    await this.pool.query(
      `INSERT INTO wait_forecast_log (
         experience_id, date, hour, lead_days, predicted_wait_minutes, forecasted_at, challenger_wait_minutes,
         raw_predicted_wait_minutes, model_version, recent_avg_wait_minutes
       )
       SELECT * FROM unnest(
         $1::uuid[], $2::date[], $3::int[], $4::int[], $5::real[], $6::timestamptz[], $7::real[], $8::real[],
         $9::int[], $10::real[]
       ) AS t(experience_id, date, hour, lead_days, predicted_wait_minutes, forecasted_at, challenger_wait_minutes,
              raw_predicted_wait_minutes, model_version, recent_avg_wait_minutes)
       ON CONFLICT (experience_id, date, hour, lead_days) DO UPDATE SET
         challenger_wait_minutes = EXCLUDED.challenger_wait_minutes
       WHERE wait_forecast_log.challenger_wait_minutes IS NULL
         AND EXCLUDED.challenger_wait_minutes IS NOT NULL
         AND EXCLUDED.predicted_wait_minutes = wait_forecast_log.predicted_wait_minutes`,
      [
        deduped.map(r => r.experience_id),
        deduped.map(r => toDateKey(r.date)),
        deduped.map(r => r.hour),
        deduped.map(r => r.lead_days),
        deduped.map(r => r.predicted_wait_minutes),
        deduped.map(r => r.forecasted_at),
        deduped.map(r => r.challenger_wait_minutes ?? null),
        deduped.map(r => r.raw_predicted_wait_minutes ?? null),
        deduped.map(r => r.model_version ?? CROWD_FORECAST_MODEL_VERSION),
        deduped.map(r => r.recent_avg_wait_minutes ?? null),
      ],
    );
  }

  /** Unreconciled frozen predictions whose target day has fully elapsed. */
  async getWaitForecastLogsToReconcile(beforeDate: Date): Promise<WaitForecastLogRow[]> {
    const res = await this.pool.query(
      `SELECT experience_id, date, hour, lead_days, predicted_wait_minutes, forecasted_at,
              challenger_wait_minutes, observed_wait_minutes, error, challenger_error,
              raw_predicted_wait_minutes, raw_error, model_version,
              recent_avg_wait_minutes, recent_avg_error
       FROM wait_forecast_log
       WHERE observed_wait_minutes IS NULL AND date <= $1`,
      [toDateKey(beforeDate)],
    );
    return res.rows;
  }

  /**
   * Writes reconciliation results. Touches ONLY the observed/error columns, so a
   * frozen prediction can never be rewritten by scoring it (Property 18).
   */
  async updateWaitForecastReconciliation(
    rows: Array<{
      experience_id: string;
      date: Date;
      hour: number;
      lead_days: number;
      observed_wait_minutes: number;
      error: number;
      challenger_error: number | null;
      /** R20.5: error of the uncorrected model on the same observed value. */
      raw_error: number;
      /** R23.6: error of the recent-average challenger; omitted or null when it had no value. */
      recent_avg_error?: number | null;
    }>,
  ): Promise<void> {
    if (rows.length === 0) return;
    const deduped = dedupeByKey(
      rows,
      r => `${r.experience_id}|${toDateKey(r.date)}|${r.hour}|${r.lead_days}`,
    );
    await this.pool.query(
      `UPDATE wait_forecast_log AS w SET
         observed_wait_minutes = t.observed_wait_minutes,
         error = t.error,
         challenger_error = t.challenger_error,
         raw_error = t.raw_error,
         recent_avg_error = t.recent_avg_error
       FROM unnest(
         $1::uuid[], $2::date[], $3::int[], $4::int[], $5::real[], $6::real[], $7::real[], $8::real[], $9::real[]
       ) AS t(experience_id, date, hour, lead_days, observed_wait_minutes, error, challenger_error, raw_error,
              recent_avg_error)
       WHERE w.experience_id = t.experience_id
         AND w.date = t.date
         AND w.hour = t.hour
         AND w.lead_days = t.lead_days`,
      [
        deduped.map(r => r.experience_id),
        deduped.map(r => toDateKey(r.date)),
        deduped.map(r => r.hour),
        deduped.map(r => r.lead_days),
        deduped.map(r => r.observed_wait_minutes),
        deduped.map(r => r.error),
        deduped.map(r => r.challenger_error ?? null),
        deduped.map(r => r.raw_error),
        deduped.map(r => r.recent_avg_error ?? null),
      ],
    );
  }

  async getWaitForecastAccuracies(experienceIds: string[]): Promise<WaitForecastAccuracyRow[]> {
    if (experienceIds.length === 0) return [];
    const res = await this.pool.query(
      `SELECT * FROM wait_forecast_accuracy WHERE experience_id = ANY($1::uuid[])`,
      [experienceIds],
    );
    return res.rows;
  }

  async upsertWaitForecastAccuracies(rows: WaitForecastAccuracyRow[]): Promise<void> {
    if (rows.length === 0) return;
    const deduped = dedupeByKey(rows, r => `${r.experience_id}|${r.lead_days}`);
    await this.pool.query(
      `INSERT INTO wait_forecast_accuracy (
         experience_id, lead_days, mae, bias, sample_count,
         challenger_mae, challenger_bias, challenger_sample_count,
         raw_mae, raw_bias, raw_sample_count, raw_model_version,
         recent_avg_mae, recent_avg_bias, recent_avg_sample_count
       )
       SELECT * FROM unnest(
         $1::uuid[], $2::int[], $3::real[], $4::real[], $5::int[], $6::real[], $7::real[], $8::int[],
         $9::real[], $10::real[], $11::int[], $12::int[], $13::real[], $14::real[], $15::int[]
       ) AS t(experience_id, lead_days, mae, bias, sample_count,
              challenger_mae, challenger_bias, challenger_sample_count,
              raw_mae, raw_bias, raw_sample_count, raw_model_version,
              recent_avg_mae, recent_avg_bias, recent_avg_sample_count)
       ON CONFLICT (experience_id, lead_days) DO UPDATE SET
         mae = EXCLUDED.mae,
         bias = EXCLUDED.bias,
         sample_count = EXCLUDED.sample_count,
         challenger_mae = EXCLUDED.challenger_mae,
         challenger_bias = EXCLUDED.challenger_bias,
         challenger_sample_count = EXCLUDED.challenger_sample_count,
         raw_mae = EXCLUDED.raw_mae,
         raw_bias = EXCLUDED.raw_bias,
         raw_sample_count = EXCLUDED.raw_sample_count,
         raw_model_version = EXCLUDED.raw_model_version,
         recent_avg_mae = EXCLUDED.recent_avg_mae,
         recent_avg_bias = EXCLUDED.recent_avg_bias,
         recent_avg_sample_count = EXCLUDED.recent_avg_sample_count`,
      [
        deduped.map(r => r.experience_id),
        deduped.map(r => r.lead_days),
        deduped.map(r => r.mae),
        deduped.map(r => r.bias),
        deduped.map(r => r.sample_count),
        deduped.map(r => r.challenger_mae ?? null),
        deduped.map(r => r.challenger_bias ?? null),
        deduped.map(r => r.challenger_sample_count ?? 0),
        deduped.map(r => r.raw_mae ?? null),
        deduped.map(r => r.raw_bias ?? null),
        deduped.map(r => r.raw_sample_count ?? 0),
        deduped.map(r => r.raw_model_version ?? CROWD_FORECAST_MODEL_VERSION),
        deduped.map(r => r.recent_avg_mae ?? null),
        deduped.map(r => r.recent_avg_bias ?? null),
        deduped.map(r => r.recent_avg_sample_count ?? 0),
      ],
    );
  }

  /**
   * R7.5: the forecast as ORIGINALLY ISSUED for a park+date.
   *
   * Returns the **earliest-issued** surviving capture (largest `lead_days`),
   * because that is the strongest honest claim — "this is what we said a week
   * out" — and because the shortest lead is the one most contaminated by the
   * same-day live correction of R4.3.
   */
  async getCapturedForecast(
    park: string,
    date: Date,
  ): Promise<{ forecast_index: number; lead_days: number; forecasted_at: Date } | null> {
    const res = await this.pool.query(
      `SELECT forecast_index, lead_days, forecasted_at
       FROM crowd_forecast_log
       WHERE park = $1 AND date = $2
       ORDER BY lead_days DESC
       LIMIT 1`,
      [park, toDateKey(date)],
    );
    return res.rows.length > 0 ? res.rows[0] : null;
  }

  async getCapturedForecastsForRange(
    park: string,
    fromDate: Date,
    toDate: Date,
  ): Promise<Array<{ date: Date | string; forecast_index: number; lead_days: number; forecasted_at: Date }>> {
    const res = await this.pool.query(
      `SELECT date, forecast_index, lead_days, forecasted_at
       FROM crowd_forecast_log
       WHERE park = $1 AND date >= $2 AND date <= $3
       ORDER BY date ASC, lead_days DESC`,
      [park, toDateKey(fromDate), toDateKey(toDate)],
    );
    // Avoid `DISTINCT ON` for pg-mem compatibility: keep the earliest-issued
    // (largest `lead_days`) capture per calendar date.
    const byDate = new Map<string, { date: Date | string; forecast_index: number; lead_days: number; forecasted_at: Date }>();
    for (const row of res.rows) {
      const key = toDateKey(row.date);
      if (!byDate.has(key)) {
        byDate.set(key, row);
      }
    }
    return Array.from(byDate.values());
  }

  /** R7.6: bounded retention for the crowd forecast log; scored rows only. */
  async pruneCrowdForecastLog(before: Date): Promise<void> {
    await this.pool.query(
      `DELETE FROM crowd_forecast_log
       WHERE date < $1 AND observed_index IS NOT NULL`,
      [toDateKey(before)],
    );
  }

  /** R18.7: bounded retention, only for rows that have already been scored. */
  async pruneWaitForecastLog(before: Date): Promise<void> {
    await this.pool.query(
      `DELETE FROM wait_forecast_log
       WHERE date < $1 AND observed_wait_minutes IS NOT NULL`,
      [toDateKey(before)],
    );
  }

  /**
   * Reads archived hourly means for reconciling frozen wait predictions (R18.3).
   * Sourced from the archive rather than `wait_samples` so reconciliation still
   * works after the 30-day raw prune.
   */
  async getWaitArchiveHours(
    experienceIds: string[],
    from: Date,
    to: Date,
  ): Promise<Array<{ experience_id: string; date: Date; hour: number; avg_wait_minutes: number; sample_count: number }>> {
    if (experienceIds.length === 0) return [];
    const res = await this.pool.query(
      `SELECT experience_id, date, hour, avg_wait_minutes, sample_count
       FROM wait_archive
       WHERE experience_id = ANY($1::uuid[]) AND date >= $2 AND date <= $3`,
      [experienceIds, from, to],
    );
    return res.rows;
  }

  /**
   * R23.1: archived hourly means feeding the recent-average shadow challenger,
   * for an inclusive ET date-key range and a set of hours. Dates come back as
   * 'YYYY-MM-DD' strings (formatted server-side), so no JS timezone shift.
   */
  async getRecentWaitArchive(
    experienceIds: string[],
    fromDateKey: string,
    throughDateKey: string,
    hours: readonly number[],
  ): Promise<Array<{ experience_id: string; date: string; hour: number; avg_wait_minutes: number }>> {
    if (experienceIds.length === 0) return [];
    const res = await this.pool.query(
      `SELECT experience_id, to_char(date, 'YYYY-MM-DD') AS date, hour, avg_wait_minutes
       FROM wait_archive
       WHERE experience_id = ANY($1::uuid[])
         AND date >= $2::date AND date <= $3::date
         AND hour = ANY($4::int[])`,
      [experienceIds, fromDateKey, throughDateKey, [...hours]],
    );
    return res.rows;
  }

  async pruneWeatherObservations(before: Date): Promise<void> {
    await this.pool.query(`DELETE FROM weather_observations WHERE observed_at < $1`, [before]);
  }

  /**
   * Per-(Experience, weather condition) average observed standby wait, computed
   * by joining retained `wait_samples` to `weather_observations` in the same
   * clock hour. Only operating, positive-wait samples count. Drives the learned
   * `experience_weather_sensitivity` in the daily recompute (Task 4.5).
   */
  async getWaitWeatherAggregates(
    since: Date,
  ): Promise<{ experience_id: string; condition: string; avg_wait: number; sample_count: number }[]> {
    const res = await this.pool.query(
      `SELECT ws.experience_id AS experience_id,
              wo.condition       AS condition,
              AVG(ws.wait_minutes)::real AS avg_wait,
              COUNT(*)::int              AS sample_count
         FROM wait_samples ws
         JOIN weather_observations wo
           ON date_trunc('hour', ws.observed_at) = date_trunc('hour', wo.observed_at)
        WHERE ws.observed_at >= $1
          AND ws.status = 'OPERATING'
          AND ws.wait_minutes > 0
        GROUP BY ws.experience_id, wo.condition`,
      [since],
    );
    return res.rows.map((r) => ({
      experience_id: r.experience_id,
      condition: r.condition,
      avg_wait: typeof r.avg_wait === 'number' ? r.avg_wait : parseFloat(r.avg_wait),
      sample_count: typeof r.sample_count === 'number' ? r.sample_count : parseInt(r.sample_count, 10),
    }));
  }

  // A simplified fetch for recent wait samples for percentiles recompute
  async getRecentWaitSamples(experienceId: string, since: Date): Promise<WaitSampleRow[]> {
    const res = await this.pool.query(
      `SELECT * FROM wait_samples WHERE experience_id = $1 AND observed_at >= $2`,
      [experienceId, since]
    );
    return res.rows;
  }

  async getRecentPercentiles(since: Date): Promise<{ experience_id: string, day_of_week: number, hour: number, p50_wait: number, p90_wait: number }[]> {
    const res = await this.pool.query(
      `SELECT 
        experience_id, 
        EXTRACT(DOW FROM observed_at AT TIME ZONE 'America/New_York')::int as day_of_week, 
        EXTRACT(HOUR FROM observed_at AT TIME ZONE 'America/New_York')::int as hour,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY wait_minutes) as p50_wait,
        percentile_cont(0.9) WITHIN GROUP (ORDER BY wait_minutes) as p90_wait
      FROM wait_samples
      WHERE observed_at >= $1
      GROUP BY 1, 2, 3`
      , [since]
    );
    return res.rows;
  }

  async getExperienceSignals(experienceIds: string[]): Promise<ExperienceSignalRow[]> {
    if (experienceIds.length === 0) return [];
    const res = await this.pool.query(
      `SELECT * FROM experience_signals WHERE experience_id = ANY($1::uuid[])`,
      [experienceIds]
    );
    return res.rows;
  }

  async upsertExperienceSignals(signals: ExperienceSignalRow[]): Promise<void> {
    if (signals.length === 0) return;
    const query = `
      INSERT INTO experience_signals (
        experience_id, has_single_rider, uses_virtual_queue, downtime_rate, ll_sellout_median_hour, sample_count
      )
      SELECT * FROM unnest(
        $1::uuid[], $2::boolean[], $3::boolean[], $4::real[], $5::real[], $6::int[]
      ) AS t(experience_id, has_single_rider, uses_virtual_queue, downtime_rate, ll_sellout_median_hour, sample_count)
      ON CONFLICT (experience_id) DO UPDATE SET
        has_single_rider = EXCLUDED.has_single_rider,
        uses_virtual_queue = EXCLUDED.uses_virtual_queue,
        downtime_rate = EXCLUDED.downtime_rate,
        ll_sellout_median_hour = EXCLUDED.ll_sellout_median_hour,
        sample_count = EXCLUDED.sample_count
    `;
    await this.pool.query(query, [
      signals.map(s => s.experience_id),
      signals.map(s => s.has_single_rider),
      signals.map(s => s.uses_virtual_queue),
      signals.map(s => s.downtime_rate),
      signals.map(s => s.ll_sellout_median_hour),
      signals.map(s => s.sample_count),
    ]);
  }

  async getExperienceDailySignals(experienceIds: string[], date: Date): Promise<DailySignalRow[]> {
    if (experienceIds.length === 0) return [];
    const res = await this.pool.query(
      `SELECT * FROM experience_daily_signals WHERE date = $2 AND experience_id = ANY($1::uuid[])`,
      [experienceIds, date]
    );
    return res.rows;
  }

  async upsertExperienceDailySignals(signals: DailySignalRow[]): Promise<void> {
    if (signals.length === 0) return;

    // Deduplicate and merge within batch first to avoid Postgres error 21000
    const dedupedMap = new Map<string, DailySignalRow>();
    for (const sig of signals) {
      const dateStr = sig.date instanceof Date ? sig.date.toISOString().split('T')[0]! : String(sig.date).split('T')[0]!;
      const key = `${sig.experience_id}:${dateStr}`;
      const existingInBatch = dedupedMap.get(key);
      if (existingInBatch) {
        dedupedMap.set(key, {
          experience_id: sig.experience_id,
          date: sig.date,
          ll_price_cents: sig.ll_price_cents !== undefined ? sig.ll_price_cents : existingInBatch.ll_price_cents,
          ll_available: sig.ll_available !== undefined ? sig.ll_available : existingInBatch.ll_available,
          used_virtual_queue: sig.used_virtual_queue !== undefined ? sig.used_virtual_queue : existingInBatch.used_virtual_queue,
          showtimes: mergeShowtimeEntries(existingInBatch.showtimes, sig.showtimes),
        });
      } else {
        dedupedMap.set(key, { ...sig });
      }
    }
    const batch = Array.from(dedupedMap.values());

    // Query existing rows to union showtimes across passes
    const expIds = batch.map(s => s.experience_id);
    const dates = batch.map(s => s.date instanceof Date ? s.date.toISOString().split('T')[0]! : String(s.date).split('T')[0]!);

    const existingRes = await this.pool.query(
      `SELECT experience_id, date, showtimes FROM experience_daily_signals
       WHERE experience_id = ANY($1::uuid[]) AND date = ANY($2::date[])`,
      [expIds, dates],
    );

    const existingMap = new Map<string, any>();
    for (const row of existingRes.rows) {
      const dateStr = row.date instanceof Date ? row.date.toISOString().split('T')[0]! : String(row.date).split('T')[0]!;
      existingMap.set(`${row.experience_id}:${dateStr}`, row.showtimes);
    }

    const finalSignals = batch.map(s => {
      const dateStr = s.date instanceof Date ? s.date.toISOString().split('T')[0]! : String(s.date).split('T')[0]!;
      const existingShowtimes = existingMap.get(`${s.experience_id}:${dateStr}`);
      const mergedShowtimes = mergeShowtimeEntries(existingShowtimes, s.showtimes);
      return {
        ...s,
        showtimes: mergedShowtimes,
      };
    });

    const valuePlaceholders: string[] = [];
    const params: unknown[] = [];
    for (let i = 0; i < finalSignals.length; i++) {
      const s = finalSignals[i]!;
      const offset = i * 6;
      valuePlaceholders.push(`($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6})`);
      params.push(
        s.experience_id,
        s.date,
        s.ll_price_cents,
        s.ll_available,
        s.used_virtual_queue,
        s.showtimes ? JSON.stringify(s.showtimes) : null,
      );
    }

    const query = `
      INSERT INTO experience_daily_signals (
        experience_id, date, ll_price_cents, ll_available, used_virtual_queue, showtimes
      )
      VALUES ${valuePlaceholders.join(', ')}
      ON CONFLICT (experience_id, date) DO UPDATE SET
        ll_price_cents = EXCLUDED.ll_price_cents,
        ll_available = EXCLUDED.ll_available,
        used_virtual_queue = EXCLUDED.used_virtual_queue,
        showtimes = EXCLUDED.showtimes
    `;
    await this.pool.query(query, params);
  }


  async upsertForecastLogs(logs: ForecastLogRow[]): Promise<void> {
    if (logs.length === 0) return;
    const query = `
      INSERT INTO crowd_forecast_log (
        park, date, lead_days, forecast_index, forecasted_at, observed_index, error, model_version
      )
      SELECT * FROM unnest(
        $1::text[], $2::date[], $3::int[], $4::real[], $5::timestamptz[], $6::real[], $7::real[], $8::int[]
      ) AS t(park, date, lead_days, forecast_index, forecasted_at, observed_index, error, model_version)
      ON CONFLICT (park, date, lead_days) DO UPDATE SET
        forecast_index = EXCLUDED.forecast_index,
        forecasted_at = EXCLUDED.forecasted_at,
        model_version = EXCLUDED.model_version,
        observed_index = COALESCE(EXCLUDED.observed_index, crowd_forecast_log.observed_index),
        error = COALESCE(EXCLUDED.error, crowd_forecast_log.error)
    `;
    await this.pool.query(query, [
      logs.map(l => l.park),
      logs.map(l => l.date),
      logs.map(l => l.lead_days),
      logs.map(l => l.forecast_index),
      logs.map(l => l.forecasted_at),
      logs.map(l => l.observed_index),
      logs.map(l => l.error),
      logs.map(l => l.model_version ?? CROWD_FORECAST_MODEL_VERSION),
    ]);
  }

  async getForecastLogsToReconcile(park: string, date: Date): Promise<ForecastLogRow[]> {
    const res = await this.pool.query(
      `SELECT * FROM crowd_forecast_log WHERE park = $1 AND date = $2 AND observed_index IS NULL`,
      [park, date]
    );
    return res.rows;
  }

  async getForecastAccuracies(park: string): Promise<ForecastAccuracyRow[]> {
    const res = await this.pool.query(
      `SELECT * FROM crowd_forecast_accuracy WHERE park = $1`,
      [park]
    );
    return res.rows;
  }

  async getForecastAccuraciesForParks(parks: string[]): Promise<ForecastAccuracyRow[]> {
    if (parks.length === 0) return [];
    const res = await this.pool.query(
      `SELECT * FROM crowd_forecast_accuracy WHERE park = ANY($1::text[])`,
      [parks],
    );
    return res.rows;
  }

  async upsertForecastAccuracies(accuracies: ForecastAccuracyRow[]): Promise<void> {
    if (accuracies.length === 0) return;
    const query = `
      INSERT INTO crowd_forecast_accuracy (
        park, lead_days, mae, bias, sample_count, model_version
      )
      SELECT * FROM unnest(
        $1::text[], $2::int[], $3::real[], $4::real[], $5::int[], $6::int[]
      ) AS t(park, lead_days, mae, bias, sample_count, model_version)
      ON CONFLICT (park, lead_days) DO UPDATE SET
        mae = EXCLUDED.mae,
        bias = EXCLUDED.bias,
        sample_count = EXCLUDED.sample_count,
        model_version = EXCLUDED.model_version
    `;
    await this.pool.query(query, [
      accuracies.map(a => a.park),
      accuracies.map(a => a.lead_days),
      accuracies.map(a => a.mae),
      accuracies.map(a => a.bias),
      accuracies.map(a => a.sample_count),
      accuracies.map(a => a.model_version ?? CROWD_FORECAST_MODEL_VERSION),
    ]);
  }

  async upsertWeatherObservations(obs: { observed_at: Date, temp_f: number, precip: number, condition: string }[]): Promise<void> {
    if (obs.length === 0) return;
    const query = `
      INSERT INTO weather_observations (observed_at, temp_f, precip, condition)
      SELECT * FROM unnest($1::timestamptz[], $2::real[], $3::real[], $4::text[]) AS t(observed_at, temp_f, precip, condition)
      ON CONFLICT (observed_at) DO NOTHING
    `;
    await this.pool.query(query, [
      obs.map(o => o.observed_at),
      obs.map(o => o.temp_f),
      obs.map(o => o.precip),
      obs.map(o => o.condition)
    ]);
  }

  async getWeatherSensitivities(experienceIds: string[], condition: string): Promise<ExperienceWeatherSensitivityRow[]> {
    if (experienceIds.length === 0 || !condition) return [];
    const res = await this.pool.query(
      `SELECT * FROM experience_weather_sensitivity WHERE experience_id = ANY($1::uuid[]) AND condition = $2`,
      [experienceIds, condition]
    );
    return res.rows;
  }




  async getExperiencesWithUpstreamIds(): Promise<{ id: string, upstream_entity_id: string, park: string }[]> {
    // Only ACTIVE experiences: inactive rows are no longer in the catalog and must
    // not be sampled, recomputed, or shape-seeded. This also excludes legacy rows
    // orphaned by the historical ThemeParks-GUID -> Enterprise_Id re-keying (whose
    // GUID upstream ids never resolve), so they don't churn every sampling pass or
    // inflate the pass's unresolved-experience count.
    const res = await this.pool.query(`SELECT id, upstream_entity_id, park FROM experiences WHERE upstream_entity_id IS NOT NULL AND active = true`);
    return res.rows;
  }

  async getExperiencePark(experienceId: string): Promise<string | null> {
    const res = await this.pool.query(
      `SELECT park FROM experiences WHERE id = $1`,
      [experienceId]
    );
    return res.rows.length > 0 ? res.rows[0].park : null;
  }

  async getExperiencesByPark(park: string): Promise<{ id: string; name: string; category: string }[]> {
    const res = await this.pool.query(
      `SELECT id, name, category FROM experiences WHERE park = $1 AND active = true`,
      [park]
    );
    return res.rows;
  }

  async upsertWeatherSensitivities(rows: ExperienceWeatherSensitivityRow[]): Promise<void> {
    if (rows.length === 0) return;
    const query = `
      INSERT INTO experience_weather_sensitivity (
        experience_id, condition, wait_multiplier, sample_count
      )
      SELECT * FROM unnest(
        $1::uuid[], $2::text[], $3::real[], $4::int[]
      ) AS t(experience_id, condition, wait_multiplier, sample_count)
      ON CONFLICT (experience_id, condition) DO UPDATE SET
        wait_multiplier = EXCLUDED.wait_multiplier,
        sample_count = EXCLUDED.sample_count
    `;
    await this.pool.query(query, [
      rows.map(r => r.experience_id),
      rows.map(r => r.condition),
      rows.map(r => r.wait_multiplier),
      rows.map(r => r.sample_count),
    ]);
  }

  async upsertEventImpacts(rows: ExperienceEventImpactRow[]): Promise<void> {
    if (rows.length === 0) return;
    const query = `
      INSERT INTO experience_event_impact (
        experience_id, event_type, wait_multiplier, sample_count
      )
      SELECT * FROM unnest(
        $1::uuid[], $2::text[], $3::real[], $4::int[]
      ) AS t(experience_id, event_type, wait_multiplier, sample_count)
      ON CONFLICT (experience_id, event_type) DO UPDATE SET
        wait_multiplier = EXCLUDED.wait_multiplier,
        sample_count = EXCLUDED.sample_count
    `;
    await this.pool.query(query, [
      rows.map(r => r.experience_id),
      rows.map(r => r.event_type),
      rows.map(r => r.wait_multiplier),
      rows.map(r => r.sample_count),
    ]);
  }

  async upsertRideCascades(rows: RideCascadeRow[]): Promise<void> {
    if (rows.length === 0) return;
    const query = `
      INSERT INTO ride_cascade (
        down_experience_id, affected_experience_id, wait_delta, wait_pct_delta, baseline_wait, sample_count
      )
      SELECT * FROM unnest(
        $1::uuid[], $2::uuid[], $3::real[], $4::real[], $5::real[], $6::int[]
      ) AS t(down_experience_id, affected_experience_id, wait_delta, wait_pct_delta, baseline_wait, sample_count)
      ON CONFLICT (down_experience_id, affected_experience_id) DO UPDATE SET
        wait_delta = EXCLUDED.wait_delta,
        wait_pct_delta = EXCLUDED.wait_pct_delta,
        baseline_wait = EXCLUDED.baseline_wait,
        sample_count = EXCLUDED.sample_count
    `;
    await this.pool.query(query, [
      rows.map(r => r.down_experience_id),
      rows.map(r => r.affected_experience_id),
      rows.map(r => r.wait_delta),
      rows.map(r => r.wait_pct_delta),
      rows.map(r => r.baseline_wait),
      rows.map(r => r.sample_count),
    ]);
  }

  async getTrailingShowtimeSignals(sinceDate: Date): Promise<{ experience_id: string; date: Date | string; showtimes: any }[]> {
    const res = await this.pool.query(
      `SELECT experience_id, date, showtimes
       FROM experience_daily_signals
       WHERE date >= $1 AND showtimes IS NOT NULL`,
      [sinceDate]
    );
    return res.rows;
  }

  async getShowTimePatterns(experienceIds: string[], dayOfWeek: number): Promise<ShowTimePatternRow[]> {
    if (experienceIds.length === 0) return [];
    const res = await this.pool.query(
      `SELECT experience_id, day_of_week, start_minutes, frequency, sample_count
       FROM show_time_patterns
       WHERE experience_id = ANY($1::uuid[]) AND day_of_week = $2
       ORDER BY start_minutes ASC`,
      [experienceIds, dayOfWeek]
    );
    return res.rows;
  }

  async upsertShowTimePatterns(patterns: ShowTimePatternRow[]): Promise<void> {
    if (patterns.length === 0) return;
    
    // Deduplicate by conflict key (experience_id, day_of_week, start_minutes) to avoid Postgres error 21000
    const dedupedMap = new Map<string, ShowTimePatternRow>();
    for (const p of patterns) {
      const key = `${p.experience_id}:${p.day_of_week}:${p.start_minutes}`;
      dedupedMap.set(key, p);
    }
    const deduped = Array.from(dedupedMap.values());

    const valueClauses: string[] = [];
    const params: any[] = [];
    let idx = 1;

    for (const p of deduped) {
      valueClauses.push(`($${idx++}::uuid, $${idx++}::int, $${idx++}::int, $${idx++}::real, $${idx++}::int)`);
      params.push(p.experience_id, p.day_of_week, p.start_minutes, p.frequency, p.sample_count);
    }

    const query = `
      INSERT INTO show_time_patterns (
        experience_id, day_of_week, start_minutes, frequency, sample_count
      )
      VALUES ${valueClauses.join(', ')}
      ON CONFLICT (experience_id, day_of_week, start_minutes) DO UPDATE SET
        frequency = EXCLUDED.frequency,
        sample_count = EXCLUDED.sample_count
    `;
    await this.pool.query(query, params);
  }

  async pruneStaleShowTimePatterns(
    experienceIds: string[],
    validPatterns: readonly ShowTimePatternRow[]
  ): Promise<void> {
    if (experienceIds.length === 0) return;

    if (validPatterns.length === 0) {
      await this.pool.query(
        `DELETE FROM show_time_patterns WHERE experience_id = ANY($1::uuid[])`,
        [experienceIds]
      );
      return;
    }

    const conds: string[] = [];
    const params: any[] = [experienceIds];
    let idx = 2;

    for (const p of validPatterns) {
      conds.push(`(experience_id = $${idx++}::uuid AND day_of_week = $${idx++}::int AND start_minutes = $${idx++}::int)`);
      params.push(p.experience_id, p.day_of_week, p.start_minutes);
    }

    const query = `
      DELETE FROM show_time_patterns
      WHERE experience_id = ANY($1::uuid[])
        AND NOT (${conds.join(' OR ')})
    `;
    await this.pool.query(query, params);
  }

  async recordDerivedStatRun(
    leg: string,
    outcome: { ok: true } | { ok: false; error: unknown }
  ): Promise<void> {
    if (outcome.ok) {
      await this.pool.query(
        `INSERT INTO derived_stat_runs (leg, last_success_at, last_error_at, last_error, consecutive_failures)
         VALUES ($1, NOW(), NULL, NULL, 0)
         ON CONFLICT (leg) DO UPDATE SET
           last_success_at = EXCLUDED.last_success_at,
           consecutive_failures = 0,
           last_error = NULL`,
        [leg]
      );
    } else {
      const rawMessage =
        outcome.error instanceof Error
          ? outcome.error.message
          : typeof outcome.error === 'string'
            ? outcome.error
            : String(outcome.error ?? 'Unknown error');
      const truncated = rawMessage.slice(0, 500);

      await this.pool.query(
        `INSERT INTO derived_stat_runs (leg, last_success_at, last_error_at, last_error, consecutive_failures)
         VALUES ($1, NULL, NOW(), $2, 1)
         ON CONFLICT (leg) DO UPDATE SET
           last_error_at = EXCLUDED.last_error_at,
           last_error = EXCLUDED.last_error,
           consecutive_failures = derived_stat_runs.consecutive_failures + 1`,
        [leg, truncated]
      );
    }
  }

  async getDerivedStatRun(leg: string): Promise<DerivedStatRunRow | null> {
    const res = await this.pool.query(
      `SELECT leg, last_success_at, last_error_at, last_error, consecutive_failures
       FROM derived_stat_runs
       WHERE leg = $1`,
      [leg]
    );
    if (res.rows.length === 0) return null;
    const r = res.rows[0];
    return {
      leg: r.leg,
      last_success_at: r.last_success_at ? new Date(r.last_success_at) : null,
      last_error_at: r.last_error_at ? new Date(r.last_error_at) : null,
      last_error: r.last_error ?? null,
      consecutive_failures:
        typeof r.consecutive_failures === 'number'
          ? r.consecutive_failures
          : parseInt(r.consecutive_failures, 10),
    };
  }

  async getDerivedStatRuns(): Promise<DerivedStatRunRow[]> {
    const res = await this.pool.query(
      `SELECT leg, last_success_at, last_error_at, last_error, consecutive_failures
       FROM derived_stat_runs
       ORDER BY leg ASC`
    );
    return res.rows.map((r: any) => ({
      leg: r.leg,
      last_success_at: r.last_success_at ? new Date(r.last_success_at) : null,
      last_error_at: r.last_error_at ? new Date(r.last_error_at) : null,
      last_error: r.last_error ?? null,
      consecutive_failures:
        typeof r.consecutive_failures === 'number'
          ? r.consecutive_failures
          : parseInt(r.consecutive_failures, 10),
    }));
  }

  async recordSamplingRun(input: RecordSamplingRunInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO sampling_runs (
        started_at,
        completed_at,
        outcome,
        error_message,
        parks_sampled_count,
        experiences_mapped_count,
        wait_samples_recorded_count,
        unmapped_with_wait_count,
        unmapped_sample
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        input.started_at,
        input.completed_at,
        input.outcome,
        input.error_message ?? null,
        input.parks_sampled_count ?? 0,
        input.experiences_mapped_count ?? 0,
        input.wait_samples_recorded_count ?? 0,
        input.unmapped_with_wait_count ?? 0,
        input.unmapped_sample ? JSON.stringify(input.unmapped_sample) : null,
      ]
    );
  }

  async getRecentSamplingRuns(limit: number): Promise<SamplingRunRow[]> {
    const res = await this.pool.query(
      `SELECT * FROM sampling_runs ORDER BY started_at DESC LIMIT $1`,
      [limit]
    );
    return res.rows.map((row: any) => ({
      id: row.id,
      started_at: new Date(row.started_at),
      completed_at: new Date(row.completed_at),
      outcome: row.outcome,
      error_message: row.error_message ?? null,
      parks_sampled_count:
        typeof row.parks_sampled_count === 'number'
          ? row.parks_sampled_count
          : parseInt(row.parks_sampled_count, 10),
      experiences_mapped_count:
        typeof row.experiences_mapped_count === 'number'
          ? row.experiences_mapped_count
          : parseInt(row.experiences_mapped_count, 10),
      wait_samples_recorded_count:
        typeof row.wait_samples_recorded_count === 'number'
          ? row.wait_samples_recorded_count
          : parseInt(row.wait_samples_recorded_count, 10),
      unmapped_with_wait_count:
        typeof row.unmapped_with_wait_count === 'number'
          ? row.unmapped_with_wait_count
          : parseInt(row.unmapped_with_wait_count, 10),
      unmapped_sample:
        typeof row.unmapped_sample === 'string'
          ? JSON.parse(row.unmapped_sample)
          : row.unmapped_sample ?? null,
    }));
  }

  async pruneSamplingRuns(before: Date): Promise<void> {
    await this.pool.query(`DELETE FROM sampling_runs WHERE started_at < $1`, [before]);
  }
}

