/**
 * Pure derivation of the crowd forecast's "typical" inputs (crowd-calendar R21).
 *
 * `forecastIndex` scales the feature model by `llMultipassPrice / trailingMedianPrice`
 * and `openHours / typicalOpenHours`. Both denominators used to be constants
 * ($25 and 12 h). Multi Pass prices rose 30-50% from September 2026 while crowds
 * did not, and Magic Kingdom is open ~15.5 h, so MK sat at both caps (1.4 x 1.2)
 * and served waits ran ~40% high. Here the denominators are the park's own
 * trailing medians, so the multipliers measure "busier than this park lately",
 * which is what they were meant to measure.
 *
 * No I/O: the caller passes the park's schedule rows for [D-28, D].
 */
import type { ForecastFeatures } from './crowdForecast.js';

/** Trailing window, in days before the target date, for the typical inputs (R21.1, R21.2). */
export const TYPICAL_INPUT_WINDOW_DAYS = 28;

/** Fewer qualifying days than this in the window: the term is neutral (R21.1, R21.2). */
export const TYPICAL_INPUT_MIN_DAYS = 14;

/**
 * R2.5: inside Disney's publication window (the target date has a Multi Pass
 * price) the seasonal prior is a weak feature, applied as `prior ** 0.5` (R21.4).
 */
export const SEASONAL_PRIOR_IN_WINDOW_EXPONENT = 0.5;

/**
 * Version of the crowd forecast model every forecast row and bias tally is
 * stamped with (R21.6, R22.5). 1 = before R21 (constant $25 / 12 h inputs),
 * 2 = R21 data-derived inputs, 3 = R22 holiday priors & normalized seed history.
 * Bump it whenever a change moves the raw crowd forecast enough that a bias
 * measured on the previous model would be wrong for the new one; the tallies
 * then restart.
 */
export const CROWD_FORECAST_MODEL_VERSION = 3;

/**
 * Whether a row or tally came from the running model (R21.7). A missing value
 * (undefined/null: test fakes, schemas without migration 0083) counts as current.
 */
export function isCurrentCrowdModelVersion(v: number | null | undefined): boolean {
  return v == null || v === CROWD_FORECAST_MODEL_VERSION;
}

/** Open hours assumed when the target date has no published open/close time. */
const DEFAULT_OPEN_HOURS = 12;

const DAY_MS = 86_400_000;

/** The subset of a `park_schedule_signals` row this module reads. */
export interface ScheduleDayInput {
  date: Date | string;
  open_time: Date | null;
  close_time: Date | null;
  ll_multipass_price_cents: number | null;
  extended_evening?: boolean;
}

/** `YYYY-MM-DD` key of a schedule row's date (same rule as the repo's `toDateKey`). */
export function scheduleDateKey(d: Date | string): string {
  if (typeof d === 'string') return d.split('T')[0]!;
  return d.toISOString().split('T')[0]!;
}

/** Hours between open and close, or null unless both exist and the span is positive. */
export function openHoursOf(row: Pick<ScheduleDayInput, 'open_time' | 'close_time'>): number | null {
  if (!row.open_time || !row.close_time) return null;
  const hours = (row.close_time.getTime() - row.open_time.getTime()) / 3_600_000;
  return Number.isFinite(hours) && hours > 0 ? hours : null;
}

/** Median of the values (mean of the two middle values for an even count), or null when empty. */
export function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function dayNumber(key: string): number {
  return Math.round(Date.parse(`${key}T00:00:00Z`) / DAY_MS);
}

export interface TypicalInputs {
  /** Median Multi Pass price in dollars over the window, or null below `minDays` priced days. */
  trailingMedianPrice: number | null;
  /** Median open hours over the window, or null below `minDays` days with hours. */
  typicalOpenHours: number | null;
  /** Window days with a positive Multi Pass price. */
  priceDays: number;
  /** Window days with a positive open/close span. */
  hoursDays: number;
}

/**
 * Per-park typical Multi Pass price and open hours: medians over the rows whose
 * date falls in `[target - windowDays, target - 1]`. The target day itself never
 * counts toward its own baseline.
 */
export function trailingTypicalInputs(
  targetDateKey: string,
  rows: readonly ScheduleDayInput[],
  windowDays: number = TYPICAL_INPUT_WINDOW_DAYS,
  minDays: number = TYPICAL_INPUT_MIN_DAYS,
): TypicalInputs {
  const target = dayNumber(targetDateKey);
  const prices: number[] = [];
  const hours: number[] = [];
  for (const row of rows) {
    const back = target - dayNumber(scheduleDateKey(row.date));
    if (!(back >= 1 && back <= windowDays)) continue;
    const cents = row.ll_multipass_price_cents;
    if (cents != null && cents > 0) prices.push(cents / 100);
    const h = openHoursOf(row);
    if (h != null) hours.push(h);
  }
  return {
    trailingMedianPrice: prices.length >= minDays ? medianOf(prices) : null,
    typicalOpenHours: hours.length >= minDays ? medianOf(hours) : null,
    priceDays: prices.length,
    hoursDays: hours.length,
  };
}

/** R2.5 / R21.4: the seasonal prior actually applied, damped when the target date is priced. */
export function effectiveSeasonalPrior(
  prior: number,
  hasLlPrice: boolean,
  exponent: number = SEASONAL_PRIOR_IN_WINDOW_EXPONENT,
): number {
  return hasLlPrice ? prior ** exponent : prior;
}

export interface BuildForecastFeaturesInput {
  targetDateKey: string;
  /** The park's schedule rows covering [target - window, target]; extra rows are ignored. */
  scheduleRows: readonly ScheduleDayInput[];
  /** The undamped `seasonalPrior(targetDateKey)`. */
  seasonalPriorValue: number;
  historyEstimate: number | null;
  comparableSampleCount: number;
  biasCorrection: number;
}

/**
 * The `forecastIndex` features for a target date with data-derived typical
 * inputs. A missing trailing median leaves its term neutral (1.0); it never
 * falls back to a constant.
 */
export function buildForecastFeatures(input: BuildForecastFeaturesInput): ForecastFeatures {
  const target = input.scheduleRows.find((r) => scheduleDateKey(r.date) === input.targetDateKey) ?? null;
  const typical = trailingTypicalInputs(input.targetDateKey, input.scheduleRows);

  const cents = target?.ll_multipass_price_cents ?? null;
  const llMultipassPrice = cents != null && cents > 0 ? cents / 100 : null;

  const targetHours = target ? openHoursOf(target) : null;
  const openHours = targetHours ?? DEFAULT_OPEN_HOURS;
  const typicalOpenHours = targetHours != null && typical.typicalOpenHours != null
    ? typical.typicalOpenHours
    : openHours;

  return {
    typicalContinuous: 1.0,
    llMultipassPrice,
    trailingMedianPrice: typical.trailingMedianPrice,
    openHours,
    typicalOpenHours,
    extendedEvening: target?.extended_evening ?? false,
    seasonalPriorValue: effectiveSeasonalPrior(input.seasonalPriorValue, llMultipassPrice != null),
    historyEstimate: input.historyEstimate,
    comparableSampleCount: input.comparableSampleCount,
    biasCorrection: input.biasCorrection,
  };
}
