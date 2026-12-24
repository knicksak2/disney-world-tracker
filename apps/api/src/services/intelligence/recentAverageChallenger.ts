/**
 * Recent-average event-adjusted wait challenger (crowd-calendar R23). Pure: no I/O.
 *
 * For ride r, target date D, hour h and capture day C = D - lead:
 *   W       = same-ISO-weekday archive days d with D - 56 <= d <= C - 1
 *   base    = mean over W of avg_wait(d) / lift(d)     (past event days divided out)
 *   predict = max(0, base * lift(D))                   (the target's event multiplied in)
 * With every lift at 1 this is exactly the plain recent-average baseline. The only date
 * term is the learned lift: no Lightning Lane price and no seasonalPrior multiplier is an
 * input, so a holiday cannot be counted twice (R23.8).
 */
import { seasonalEventKey, type SeasonalEventKey } from './seasonalPrior.js';

/** Look-back window in days (same ISO weekday as the target). */
export const RECENT_AVG_WINDOW_DAYS = 56;
/** Fewer same-weekday archive days than this gives no challenger value (NULL). */
export const RECENT_AVG_MIN_SAME_WEEKDAY_DAYS = 3;
/** Reference days for a lift ratio: same-source ordinary rows at e +/- 7j, j = 1..8. */
export const EVENT_LIFT_REFERENCE_WEEKS = 8;
/** An event row needs at least this many ordinary reference days to yield a ratio. */
export const EVENT_LIFT_MIN_REFERENCE_DAYS = 3;
export const EVENT_LIFT_MIN = 0.7;
export const EVENT_LIFT_MAX = 1.6;
/** Observed rows needed before the seed dispersion rescale (kappa) is estimated. */
export const KAPPA_MIN_OBSERVED_DAYS = 28;
export const KAPPA_MIN = 0.5;
export const KAPPA_MAX = 2.0;
/**
 * Whether capture applies the learned event lift. Set by the pre-registered backtest rule
 * (R23.11): true only if the lifted challenger's pooled MAE beat the plain baseline's.
 * Backtest (Neon, scored rows 2026-09-01..12-18, 4 parks, leads 1/3/7, n = 33,799 paired):
 * challenger 9.15 min vs plain 9.48 min, so the lift is on.
 */
export const RECENT_AVG_APPLY_EVENT_LIFT = true;

const DAY_MS = 86_400_000;

export interface CrowdIndexRow {
  dateKey: string;
  crowdIndex: number;
  source: 'seed' | 'observed';
}

export interface EventLiftTable {
  /** Seed-to-observed dispersion ratio applied to seed ratios: 1 + kappa * (ratio - 1). */
  kappa: number;
  /** Learned lift per event key; a key with no ratios is absent (lift 1). */
  lifts: ReadonlyMap<SeasonalEventKey, number>;
}

export interface WaitHistoryPoint {
  dateKey: string;
  avgWaitMinutes: number;
}

function dayNumber(key: string): number {
  return Math.round(Date.parse(`${key}T00:00:00Z`) / DAY_MS);
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

function mean(xs: readonly number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

function populationSd(xs: readonly number[]): number {
  const m = mean(xs);
  let s = 0;
  for (const x of xs) s += (x - m) * (x - m);
  return Math.sqrt(s / xs.length);
}

/**
 * Learns one park's event lifts from its `park_crowd_index` rows dated <= cutoff (R23.4).
 * Ratios are taken within one series (seed or observed) only, so the unverified level
 * match between the two never matters; seed ratios are rescaled by kappa, the observed/seed
 * standard-deviation ratio, to correct for the series' different spread.
 */
export function fitEventLifts(input: { rows: readonly CrowdIndexRow[]; cutoffDateKey: string }): EventLiftTable {
  const cutoff = dayNumber(input.cutoffDateKey);
  const bySource: Record<CrowdIndexRow['source'], Map<number, number>> = {
    seed: new Map(),
    observed: new Map(),
  };
  for (const row of input.rows) {
    if (!Number.isFinite(row.crowdIndex) || row.crowdIndex <= 0) continue;
    const d = dayNumber(row.dateKey);
    if (!Number.isFinite(d) || d > cutoff) continue;
    bySource[row.source].set(d, row.crowdIndex);
  }

  const observedValues = [...bySource.observed.values()];
  const seedValues = [...bySource.seed.values()];
  let kappa = 1;
  if (observedValues.length >= KAPPA_MIN_OBSERVED_DAYS && seedValues.length > 0) {
    const seedSd = populationSd(seedValues);
    if (seedSd > 0) kappa = clamp(populationSd(observedValues) / seedSd, KAPPA_MIN, KAPPA_MAX);
  }

  const keyCache = new Map<number, SeasonalEventKey | null>();
  const keyOf = (d: number): SeasonalEventKey | null => {
    let key = keyCache.get(d);
    if (key === undefined) {
      key = seasonalEventKey(new Date(d * DAY_MS).toISOString().slice(0, 10));
      keyCache.set(d, key);
    }
    return key;
  };

  const ratios = new Map<SeasonalEventKey, number[]>();
  for (const source of ['seed', 'observed'] as const) {
    const series = bySource[source];
    for (const [d, ci] of series) {
      const key = keyOf(d);
      if (key === null) continue;
      const refs: number[] = [];
      for (let j = 1; j <= EVENT_LIFT_REFERENCE_WEEKS; j++) {
        for (const r of [d - 7 * j, d + 7 * j]) {
          const v = series.get(r);
          if (v !== undefined && keyOf(r) === null) refs.push(v);
        }
      }
      if (refs.length < EVENT_LIFT_MIN_REFERENCE_DAYS) continue;
      const raw = ci / mean(refs);
      const ratio = source === 'seed' ? 1 + kappa * (raw - 1) : raw;
      const list = ratios.get(key);
      if (list) list.push(ratio);
      else ratios.set(key, [ratio]);
    }
  }

  const lifts = new Map<SeasonalEventKey, number>();
  for (const [key, list] of ratios) lifts.set(key, clamp(mean(list), EVENT_LIFT_MIN, EVENT_LIFT_MAX));
  return { kappa, lifts };
}

/** The learned lift for a date: 1 for a null table, an ordinary date, or an unfitted key. */
export function eventLiftFor(table: EventLiftTable | null, dateKey: string): number {
  if (!table) return 1;
  const key = seasonalEventKey(dateKey);
  if (key === null) return 1;
  return table.lifts.get(key) ?? 1;
}

/**
 * The challenger's continuous (unrounded) wait for one ride/hour, or null when fewer than
 * RECENT_AVG_MIN_SAME_WEEKDAY_DAYS same-weekday archive days fall in [D - 56, C - 1] (R23.1-2).
 * `history` is that ride/hour's daily archive means; days outside the window are ignored,
 * so nothing on or after the capture day can leak in.
 */
export function recentAverageChallengerWait(input: {
  targetDateKey: string;
  captureDateKey: string;
  history: readonly WaitHistoryPoint[];
  liftFor: (dateKey: string) => number;
}): number | null {
  const target = dayNumber(input.targetDateKey);
  const capture = dayNumber(input.captureDateKey);
  const from = target - RECENT_AVG_WINDOW_DAYS;
  const to = capture - 1;
  const adjusted: number[] = [];
  for (const point of input.history) {
    const d = dayNumber(point.dateKey);
    if (d < from || d > to || (target - d) % 7 !== 0) continue;
    if (!Number.isFinite(point.avgWaitMinutes) || point.avgWaitMinutes < 0) continue;
    adjusted.push(point.avgWaitMinutes / input.liftFor(point.dateKey));
  }
  if (adjusted.length < RECENT_AVG_MIN_SAME_WEEKDAY_DAYS) return null;
  return Math.max(0, mean(adjusted) * input.liftFor(input.targetDateKey));
}
