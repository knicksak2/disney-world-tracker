import type {
  ForecastAccuracyRow,
  IntelligenceRepo,
  ParkCrowdIndexRow,
  ScheduleSignalRow,
  ShowTimePatternRow,
  WaitForecastAccuracyRow,
} from './IntelligenceRepo.js';
import type { WeatherClient, WeatherResult } from './weatherClient.js';
import { createLogger } from '../../logger.js';
import { wdwToday, wdwMinutesFromMidnight } from '../trips/wdwClock.js';
import {
  selectTier,
  crowdMultiplier,
  weatherAdjustment,
  displayLevel,
  DISPLAY_LEVEL_SLOPE,
  nearestTrackedLeadDays,
  servedWaitWithBiasCorrection,
  WAIT_FORECAST_ACCURACY_MIN_SAMPLES_FOR_CHALLENGER,
} from './waitMath.js';
import { forecastIndex, selectComparableIndices } from './crowdForecast.js';
import { applyBiasCorrection } from './calibration.js';
import { seasonalPrior } from './seasonalPrior.js';
import {
  buildForecastFeatures,
  effectiveSeasonalPrior,
  isCurrentCrowdModelVersion,
  scheduleDateKey,
  TYPICAL_INPUT_WINDOW_DAYS,
} from './crowdFactorInputs.js';
import { getETDayOfWeek, minutesFromMidnightETToISO, normalizeShowtimeEntries } from './showtimePatterns.js';
import type { WaitSnapshot, CrowdCalendarDayDTO, ParkCrowdSummary, WaitInsightsDTO } from '@dwt/shared';
import type { Park } from '@dwt/shared';
import type { ThemeParksLiveService } from '../live/themeParksLiveService.js';

export interface PredictionServiceDeps {
  repo: IntelligenceRepo;
  weatherClient: WeatherClient;
  now?: () => Date;
  logger?: any;
  /**
   * Same-day current-hour live wait substitution (R4.5). Optional so existing
   * callers/tests that construct `PredictionService` without a Live_Service
   * keep working unchanged — `getDaySnapshot` simply skips the substitution
   * (falls back to the model) when omitted, exactly like a Live_Service
   * failure (R4.4's existing best-effort/fallback convention).
   */
  liveService?: ThemeParksLiveService;
  /**
   * crowd-calendar R20.3: parks whose SERVED waits get the Step 3A per-ride
   * bias correction (`config.intelligence.waitBiasServedParks`). Defaults to
   * none, so a service built without it serves the raw model everywhere.
   */
  waitBiasServedParks?: readonly string[];
}

/**
 * R20.4: a day snapshot plus the uncorrected model value behind every served
 * hour, so capture can freeze both. Internal; never on the wire.
 */
export interface DaySnapshotWithRaw {
  /** Exactly what `getDaySnapshot` returns (the served values). */
  snapshots: Record<string, WaitSnapshot>;
  /** Uncorrected model wait per experience and hour, before R4.5 live substitution. */
  rawWaits: Record<string, Record<number, number>>;
  /** Experiences whose served waits had the R20 bias correction applied. */
  correctedExperienceIds: ReadonlySet<string>;
}

export interface PredictionService {
  getDaySnapshot(experienceIds: string[], park: string, date: Date): Promise<Record<string, WaitSnapshot>>;
  /**
   * R20.4: `getDaySnapshot` plus the raw model values and which experiences
   * were corrected. Optional on the interface so structural fakes stay valid;
   * the real service always provides it.
   */
  getDaySnapshotWithRaw?(experienceIds: string[], park: string, date: Date): Promise<DaySnapshotWithRaw>;
  getCrowdMultiplier(park: string, date: Date): Promise<number>;
  getCrowdCalendarDay(park: string, date: Date): Promise<CrowdCalendarDayDTO>;
  /**
   * Batched range read for `GET /crowd-calendar`. Optional on the interface so
   * structural fakes stay valid; the real service always provides it.
   */
  getCrowdCalendarRange?(
    park: string,
    fromDate: Date,
    toDate: Date,
    options?: { includeRideSignals?: boolean },
  ): Promise<CrowdCalendarDayDTO[]>;
  /**
   * The UNCALIBRATED continuous forecast ratio (1.0 = typical, clamped to
   * [0.4, 3.0]) — the model's own output, with no measured bias applied.
   * This is what the wait path consumes (R7.7).
   */
  getRawForecast(park: string, date: Date): Promise<number>;

  /**
   * The forecast as PUBLISHED and SCORED: `getRawForecast` with the measured
   * systematic bias of R7.4 subtracted, bounded to the ratio band.
   *
   * Consumed by the Crowd Calendar's displayed index and by `captureForecasts`
   * — and by nothing on the wait path, so a crowd-level correction can never
   * move a wait prediction (R7.7).
   */
  getCalibratedForecast(park: string, date: Date): Promise<number>;
  getWaitInsights(experienceId: string, date: Date): Promise<WaitInsightsDTO | null>;
}

const PARK_TYPICAL_STANDBY_MINUTES: Record<string, number> = {
  'Magic Kingdom': 32,
  'EPCOT': 28,
  'Hollywood Studios': 38,
  'Animal Kingdom': 26,
};

const WDW_THEME_PARKS: readonly Park[] = [
  'Magic Kingdom',
  'EPCOT',
  'Hollywood Studios',
  'Animal Kingdom',
];

function defaultParkHoursISO(park: string, dateStr: string): { openTime: string; closeTime: string } {
  let defaultOpenHour = 9;
  let defaultCloseHour = 21;
  if (park === 'Magic Kingdom') {
    defaultOpenHour = 9;
    defaultCloseHour = 22;
  } else if (park === 'Animal Kingdom') {
    defaultOpenHour = 8;
    defaultCloseHour = 18;
  }
  return {
    openTime: new Date(`${dateStr}T${String(defaultOpenHour).padStart(2, '0')}:00:00-04:00`).toISOString(),
    closeTime: new Date(`${dateStr}T${String(defaultCloseHour).padStart(2, '0')}:00:00-04:00`).toISOString(),
  };
}

function tagFestival(park: string, dateStr: string, ticketedEvent: boolean): string | undefined {
  const [, monthStr, dayNumStr] = dateStr.split('-');
  const monthNum = parseInt(monthStr ?? '0', 10);
  const dayNum = parseInt(dayNumStr ?? '0', 10);
  if (park === 'EPCOT') {
    if ((monthNum === 8 && dayNum >= 25) || monthNum === 9 || monthNum === 10 || (monthNum === 11 && dayNum <= 22)) {
      return 'Food & Wine Festival';
    } else if ((monthNum === 11 && dayNum >= 25) || monthNum === 12) {
      return 'Festival of the Holidays';
    } else if ((monthNum === 1 && dayNum >= 15) || (monthNum === 2 && dayNum <= 22)) {
      return 'Festival of the Arts';
    } else if (monthNum >= 3 && monthNum <= 6) {
      return 'Flower & Garden Festival';
    }
  } else if (park === 'Magic Kingdom' && ticketedEvent) {
    if (monthNum >= 8 && monthNum <= 10) {
      return "Mickey's Not-So-Scary Halloween Party";
    } else if (monthNum >= 11 && monthNum <= 12) {
      return "Mickey's Very Merry Christmas Party";
    }
  }
  return undefined;
}

function pickMeasuredBias(
  accuracies: readonly ForecastAccuracyRow[],
  date: Date,
  clockMs: number,
): number | null {
  // R21.7: a tally measured on an earlier crowd model is never applied.
  const scored = accuracies.filter(
    (a) => a.sample_count > 0 && Number.isFinite(a.bias) && isCurrentCrowdModelVersion(a.model_version),
  );
  if (scored.length === 0) return null;

  const leadDays = Math.max(0, Math.round((date.getTime() - clockMs) / 86400000));
  let best = scored[0]!;
  for (const candidate of scored) {
    if (Math.abs(candidate.lead_days - leadDays) < Math.abs(best.lead_days - leadDays)) {
      best = candidate;
    }
  }
  return best.bias;
}

function extractWeatherForDate(
  wResult: WeatherResult | null,
  dateStr: string,
): { tempMaxF: number; tempMinF: number; condition: string; precipProbability?: number } | undefined {
  if (!wResult?.forecast) return undefined;
  const match = wResult.forecast.find((f) => f.date.toISOString().split('T')[0] === dateStr);
  if (!match) return undefined;
  return {
    tempMaxF: Math.round(match.temp_max_f),
    tempMinF: Math.round(match.temp_min_f),
    condition: match.condition,
    ...(match.precip != null ? { precipProbability: Math.min(100, Math.round(match.precip * 100)) } : {}),
  };
}

function inComparableMonthWindow(rowDate: Date, targetDateEastern: Date): boolean {
  const rowMonth = rowDate.getUTCMonth() + 1;
  const targetMonth = targetDateEastern.getMonth() + 1;
  const monthLow = targetMonth === 1 ? 12 : targetMonth - 1;
  const monthHigh = targetMonth === 12 ? 1 : targetMonth + 1;
  if (monthLow > monthHigh) {
    return rowMonth === monthLow || rowMonth === targetMonth || rowMonth === monthHigh;
  }
  return rowMonth >= monthLow && rowMonth <= monthHigh;
}

function computeRawForecastFromPrefetched(params: {
  date: Date;
  clockNow: Date;
  clockDateStr: string;
  exactIndex: ParkCrowdIndexRow | undefined;
  todayIndex: ParkCrowdIndexRow | undefined;
  parkScheduleRows: readonly ScheduleSignalRow[];
  parkCrowdRows: readonly ParkCrowdIndexRow[];
}): number {
  const { date, clockNow, clockDateStr, exactIndex, todayIndex, parkScheduleRows, parkCrowdRows } = params;
  const dateStr = date.toISOString().split('T')[0]!;

  if (
    exactIndex &&
    exactIndex.crowd_index != null &&
    (exactIndex.source === 'seed' || exactIndex.sample_count > 5 || dateStr <= clockDateStr)
  ) {
    return exactIndex.crowd_index;
  }

  const windowStartKey = scheduleDateKey(new Date(date.getTime() - TYPICAL_INPUT_WINDOW_DAYS * 86400000));
  const schedRows = parkScheduleRows.filter((r) => {
    const key = scheduleDateKey(r.date);
    return key >= windowStartKey && key <= dateStr;
  });

  const seasonVal = seasonalPrior(dateStr);
  const targetDateEastern = new Date(`${dateStr}T12:00:00-04:00`);
  const comparableRows = parkCrowdRows
    .map((r) => ({ date: new Date(r.date), crowd_index: r.crowd_index }))
    .filter((r) => inComparableMonthWindow(r.date, targetDateEastern));
  const comparables = selectComparableIndices(targetDateEastern, comparableRows);
  let historyEstimate: number | null = null;
  if (comparables.length > 0) {
    historyEstimate = comparables.reduce((a, b) => a + b, 0) / comparables.length;
  }

  // Live correction for today/tomorrow (R4.3)
  let biasCorrection = 0;
  const diffHours = (date.getTime() - clockNow.getTime()) / 3600000;
  if (diffHours >= -24 && diffHours <= 48 && todayIndex && todayIndex.sample_count > 5) {
    const observedToday = todayIndex.crowd_index;
    const todaySeasonVal = seasonalPrior(clockDateStr);
    const todayRow = schedRows.find((r) => scheduleDateKey(r.date) === clockDateStr);
    const todayHasLlPrice = (todayRow?.ll_multipass_price_cents ?? 0) > 0;
    const todayForecast = forecastIndex({
      typicalContinuous: 1.0,
      openHours: 12,
      typicalOpenHours: 12,
      extendedEvening: false,
      seasonalPriorValue: effectiveSeasonalPrior(todaySeasonVal, todayHasLlPrice),
      comparableSampleCount: 0,
      biasCorrection: 0,
    });
    biasCorrection = todayForecast - observedToday;
  }

  return forecastIndex(
    buildForecastFeatures({
      targetDateKey: dateStr,
      scheduleRows: schedRows,
      seasonalPriorValue: seasonVal,
      historyEstimate,
      comparableSampleCount: comparables.length,
      biasCorrection,
    }),
  );
}

export function createPredictionService(deps: PredictionServiceDeps): PredictionService {
  const { repo } = deps;
  const logger = deps.logger ?? createLogger();
  const clock = deps.now ?? (() => new Date());
  const waitBiasServedParks = new Set(deps.waitBiasServedParks ?? []);

  /**
   * Computes the raw continuous forecast ratio for a park+date.
   * Returns a value on the ratio scale (1.0 = typical) clamped to [0.4, 3.0].
   * If today has enough live samples, returns the observed crowd_index directly.
   */
  async function computeRawForecast(park: string, date: Date): Promise<number> {
    const clockDateStr = wdwToday(clock());
    const dateStr = date.toISOString().split('T')[0]!;

    // Check if there is an exact observed or seeded index for this date
    const indices = await repo.getParkCrowdIndices(park, [date]);
    if (indices.length > 0) {
      const idx = indices[0]!;
      if (idx.crowd_index != null && (idx.source === 'seed' || idx.sample_count > 5 || dateStr <= clockDateStr)) {
        return idx.crowd_index;
      }
    }

    // Otherwise use forecast based on schedule and seasonal features. One read
    // covers the target day and its trailing window (R21.1, R21.2).
    const schedRows = await repo.getParkScheduleSignals(
      park,
      new Date(date.getTime() - TYPICAL_INPUT_WINDOW_DAYS * 86400000),
      date,
    );
    
    const seasonVal = seasonalPrior(date.toISOString().split('T')[0]!);
    
    const targetDateEastern = new Date(`${date.toISOString().split('T')[0]!}T12:00:00-04:00`);
    
    const comparableRows = await repo.getComparableCrowdIndices(park, targetDateEastern);
    const comparables = selectComparableIndices(targetDateEastern, comparableRows);
    let historyEstimate: number | null = null;
    if (comparables.length > 0) {
      historyEstimate = comparables.reduce((a, b) => a + b, 0) / comparables.length;
    }
    
    // Live correction for today/tomorrow (R4.3)
    let biasCorrection = 0;
    const targetTime = date.getTime();
    const nowTime = clock().getTime();
    const diffHours = (targetTime - nowTime) / 3600000;
    if (diffHours >= -24 && diffHours <= 48) {
      const todayDate = new Date(`${clockDateStr}T00:00:00Z`);
      const indices = await repo.getParkCrowdIndices(park, [todayDate]);
      if (indices.length > 0 && indices[0]!.sample_count > 5) {
        const observedToday = indices[0]!.crowd_index;
        const todaySeasonVal = seasonalPrior(clockDateStr);
        const todayRow = schedRows.find((r) => scheduleDateKey(r.date) === clockDateStr);
        const todayHasLlPrice = (todayRow?.ll_multipass_price_cents ?? 0) > 0;
        // Approximation of today's baseline forecast: neutral LL and hours
        // terms, with the same prior treatment as the target (R21.3, R21.4).
        const todayForecast = forecastIndex({
          typicalContinuous: 1.0,
          openHours: 12, typicalOpenHours: 12, extendedEvening: false,
          seasonalPriorValue: effectiveSeasonalPrior(todaySeasonVal, todayHasLlPrice),
          comparableSampleCount: 0, biasCorrection: 0
        });
        biasCorrection = todayForecast - observedToday;
      }
    }
    
    // Use forecastIndex pure math with per-park typical inputs (R21)
    const raw = forecastIndex(buildForecastFeatures({
      targetDateKey: dateStr,
      scheduleRows: schedRows,
      seasonalPriorValue: seasonVal,
      historyEstimate,
      comparableSampleCount: comparables.length,
      biasCorrection,
    }));

    return raw;
  }

  /**
   * The forecast as PUBLISHED and SCORED: `computeRawForecast` with the measured
   * systematic bias of R7.4 subtracted.
   *
   * `reconcileForecasts` had been measuring per-(park, lead_days) bias since the
   * forecast log shipped and nothing consumed it. The bias is overwhelmingly
   * systematic rather than noise — Magic Kingdom ran MAE 0.266 against bias
   * +0.236 (~89% of its error), Animal Kingdom MAE 0.220 against -0.203 (~92%)
   * — so subtracting it is the largest crowd-accuracy gain available.
   *
   * Exactly two consumers use this, and they MUST agree: `getCrowdCalendarDay`'s
   * displayed index and `getCalibratedForecast` (which `captureForecasts`
   * freezes). If they diverged, published accuracy would describe a forecast no
   * user was ever shown, and the loop would not converge.
   *
   * Deliberately NOT used by the wait path — see R7.7 and the note on
   * `getCrowdMultiplier`.
   *
   * Distinct from the `biasCorrection` term inside `computeRawForecast`, which
   * is the R4.3 same-day live correction and carries no cross-date memory.
   */
  async function computeCalibratedForecast(park: string, date: Date): Promise<number> {
    const raw = await computeRawForecast(park, date);
    const measuredBias = await measuredBiasFor(park, date);
    if (measuredBias === null) return raw;
    return applyBiasCorrection(raw, measuredBias);
  }

  /**
   * Looks up the recency-weighted measured bias for a park at the lead time
   * closest to this target date's actual lead. Returns `null` when nothing has
   * been reconciled yet for that park, so an uncalibrated park is left alone
   * rather than corrected by a fabricated zero.
   */
  async function measuredBiasFor(park: string, date: Date): Promise<number | null> {
    try {
      const accuracies = await repo.getForecastAccuracies(park);
      return pickMeasuredBias(accuracies, date, clock().getTime());
    } catch (err) {
      // Calibration is an improvement, never a dependency: an unavailable
      // accuracy store must degrade to the uncorrected forecast.
      logger.warn?.({ err, park }, 'Could not read forecast accuracy for bias correction');
      return null;
    }
  }

  const service: PredictionService &
    Required<Pick<PredictionService, 'getDaySnapshotWithRaw' | 'getCrowdCalendarRange'>> = {
    async getRawForecast(park: string, date: Date): Promise<number> {
      return computeRawForecast(park, date);
    },

    async getCalibratedForecast(park: string, date: Date): Promise<number> {
      return computeCalibratedForecast(park, date);
    },

    /**
     * The crowd factor consumed by the WAIT path (Day Planning's optimizer,
     * `getWaitInsights`). Intentionally built from the UNCALIBRATED forecast per
     * R7.7.
     *
     * The R7.4 bias is measured against the observed Crowd_Index, a park-level
     * ratio. Magic Kingdom's +0.236 would shift every MK wait prediction by
     * ~24% — about 11 minutes on a 45-minute headliner, which exceeds that
     * model's own measured MAE of ~10 minutes on those rides. No evidence says
     * a crowd-derived correction improves waits, and a holdout test pointed the
     * other way: de-meaning the index raised wait MAE from 5.87 to 6.52 min.
     *
     * Revisit once R18's wait-forecast log can score both variants. Do NOT
     * "tidy" this onto the calibrated path before then.
     */
    async getCrowdMultiplier(park: string, date: Date): Promise<number> {
      const raw = await computeRawForecast(park, date);
      return crowdMultiplier(raw, 1.0);
    },

    async getDaySnapshot(experienceIds: string[], park: string, date: Date): Promise<Record<string, WaitSnapshot>> {
      return (await service.getDaySnapshotWithRaw(experienceIds, park, date)).snapshots;
    },

    async getDaySnapshotWithRaw(experienceIds: string[], park: string, date: Date): Promise<DaySnapshotWithRaw> {
      const rawWaits: Record<string, Record<number, number>> = {};
      const correctedExperienceIds = new Set<string>();
      if (experienceIds.length === 0) return { snapshots: {}, rawWaits, correctedExperienceIds };
      
      const targetDateStr = date.toISOString().split('T')[0]!;
      const targetDateEastern = new Date(`${targetDateStr}T12:00:00-04:00`);
      const dow = targetDateEastern.getDay();

      // R15: tier 1 divides the forecast by the season bucket's own embedded
      // crowd level, so `selectTier` needs the RAW (unclamped) ratio — clamping
      // first would distort that quotient. `multiplier` is still derived here
      // for the single-rider projection, which scales a shape directly.
      // Run independent DB & weather reads concurrently.
      const snapshotClock = clock();
      const snapshotClockDateStr = wdwToday(snapshotClock);
      const isTodayWithLive = Boolean(deps.liveService && targetDateStr === snapshotClockDateStr);

      // R20.2: a park not in WAIT_BIAS_SERVED_PARKS makes no extra read and
      // serves exactly what it served before R20.
      const biasPromoted =
        waitBiasServedParks.has(park) && typeof repo.getWaitForecastAccuracies === 'function';

      const [
        rawForecast,
        shapes,
        seasons,
        signals,
        weatherResult,
        dailyRows,
        patternRows,
        liveResults,
        waitAccuracies,
      ] = await Promise.all([
        computeRawForecast(park, date),
        repo.getRideShapes(experienceIds),
        repo.getSeasonHours(experienceIds),
        repo.getExperienceSignals(experienceIds),
        Promise.resolve()
          .then(() => deps.weatherClient.getWDWWeather())
          .catch(() => null),
        Promise.resolve()
          .then(() => repo.getExperienceDailySignals(experienceIds, new Date(targetDateStr)))
          .catch(() => []),
        Promise.resolve()
          .then(() => repo.getShowTimePatterns(experienceIds, dow))
          .catch(() => []),
        isTodayWithLive && deps.liveService
          ? (async () => {
              const MAX_LIVE_CONCURRENCY = 4;
              const results: Array<readonly [string, Awaited<ReturnType<ThemeParksLiveService['getLiveDetail']>> | null]> = [];
              let cursor = 0;
              async function worker(): Promise<void> {
                while (cursor < experienceIds.length) {
                  const id = experienceIds[cursor++]!;
                  try {
                    const live = await deps.liveService!.getLiveDetail(id, snapshotClock);
                    results.push([id, live] as const);
                  } catch {
                    results.push([id, null] as const);
                  }
                }
              }
              const workerCount = Math.min(MAX_LIVE_CONCURRENCY, experienceIds.length);
              await Promise.all(Array.from({ length: workerCount }, () => worker()));
              return results;
            })()
          : Promise.resolve([] as ReadonlyArray<readonly [string, null]>),
        // R20.1: best effort. A failed read serves the raw model, never an error.
        biasPromoted
          ? Promise.resolve()
              .then(() => repo.getWaitForecastAccuracies(experienceIds))
              .catch((err: unknown) => {
                logger.warn?.({ err, park }, 'Could not read wait forecast accuracy for the served bias correction (R20)');
                return [] as WaitForecastAccuracyRow[];
              })
          : Promise.resolve([] as WaitForecastAccuracyRow[]),
      ]);

      // R20.1: the bias row is keyed by the nearest tracked lead, in WDW
      // calendar days (so served eligibility equals capture's at leads 1/3/7).
      const biasLeadDays = nearestTrackedLeadDays(
        Math.max(
          0,
          Math.round(
            (Date.parse(`${targetDateStr}T00:00:00Z`) - Date.parse(`${snapshotClockDateStr}T00:00:00Z`)) / 86400000,
          ),
        ),
      );
      const rawBiasByExp = new Map<string, number>();
      for (const a of waitAccuracies) {
        if (
          a.lead_days === biasLeadDays &&
          a.raw_sample_count >= WAIT_FORECAST_ACCURACY_MIN_SAMPLES_FOR_CHALLENGER &&
          typeof a.raw_bias === 'number' &&
          Number.isFinite(a.raw_bias) &&
          // R21.7: a tally measured on an earlier crowd model is never applied.
          isCurrentCrowdModelVersion(a.raw_model_version)
        ) {
          rawBiasByExp.set(a.experience_id, a.raw_bias);
        }
      }

      const multiplier = crowdMultiplier(rawForecast, 1.0);

      // Forecast weather condition for the target date
      const forecastCondition = weatherResult?.forecast.find(
        (f) => f.date.toISOString().split('T')[0] === targetDateStr,
      )?.condition;

      // Batch-fetch weather sensitivities for the forecast condition
      const weatherSensMap = new Map<string, number>();
      if (forecastCondition) {
        const sensRows = await repo.getWeatherSensitivities(experienceIds, forecastCondition);
        for (const row of sensRows) {
          weatherSensMap.set(row.experience_id, row.wait_multiplier);
        }
      }

      // Per-date signals (showtimes, Lightning Lane) — populated for near-term/past dates;
      // empty for far-future dates (shows then fall back to typical showtimes).
      const dailyByExp = new Map<string, { showtimes: unknown; ll_price_cents: number | null; ll_available: boolean | null }>();
      for (const d of dailyRows) dailyByExp.set(d.experience_id, d);

      // Pattern fallback for typical showtimes when per-date showtimes are absent
      const patternsByExp = new Map<string, ShowTimePatternRow[]>();
      for (const p of patternRows) {
        const list = patternsByExp.get(p.experience_id) ?? [];
        list.push(p);
        patternsByExp.set(p.experience_id, list);
      }

      const liveByExp = new Map(liveResults);

      const result: Record<string, WaitSnapshot> = {};
      
      for (const id of experienceIds) {
        const shapeRows = shapes.filter(s => s.experience_id === id && s.day_of_week === dow);
        const seasonRows = seasons.filter(s => s.experience_id === id && s.day_of_week === dow);
        const signal = signals.find(s => s.experience_id === id);
        
        // Fallback typical wait for this experience's tier selection
        let expTypicalWait = 30;
        if (shapeRows.length > 0) {
          const totalWait = shapeRows.reduce((sum, r) => sum + r.avg_wait_minutes, 0);
          expTypicalWait = totalWait / shapeRows.length;
        }

        // R16: the day-of-week-POOLED mean per hour — averaged across all seven
        // weekdays for this experience — is the shrinkage target for this
        // weekday's (typically thin) bucket. Distinct from `expTypicalWait`,
        // which averages one weekday across all hours. Built from the rows
        // already fetched above, so this costs no extra query.
        const pooledByHour = new Map<number, number>();
        {
          const sums = new Map<number, { total: number; count: number }>();
          for (const s of shapes) {
            if (s.experience_id !== id) continue;
            if (!(s.avg_wait_minutes > 0)) continue;
            const acc = sums.get(s.hour) ?? { total: 0, count: 0 };
            acc.total += s.avg_wait_minutes;
            acc.count += 1;
            sums.set(s.hour, acc);
          }
          for (const [hour, acc] of sums) {
            pooledByHour.set(hour, acc.total / acc.count);
          }
        }

        // Look up per-experience weather sensitivity from the real table
        const sensitivity = weatherSensMap.get(id) ?? null;
        const rawBias = rawBiasByExp.get(id);

        const waits: { hour: number, predictedWaitMinutes: number, singleRiderWaitMinutes?: number }[] = [];
        for (let h = 0; h < 24; h++) {
          const shapeH = shapeRows.find(s => s.hour === h);
          const seasonH = seasonRows.find(s => s.hour === h);
          
          let sBuck = null;
          if (seasonH) {
            sBuck = {
              wait: seasonH.avg_wait_minutes,
              sampleCount: seasonH.sample_count,
              // R15: null here means "level unknown" and selectTier falls back
              // to the raw average rather than asserting 1.0.
              avgCrowdIndex: seasonH.avg_crowd_index,
            };
          }

          let shBuck = null;
          if (shapeH) shBuck = { wait: shapeH.avg_wait_minutes, sampleCount: shapeH.sample_count };

          const wAdj = weatherAdjustment(sensitivity, forecastCondition ?? null);
          const rawWait = selectTier({
            seasonBucket: sBuck,
            shapeBucket: shBuck,
            pooledWait: pooledByHour.get(h) ?? null,
            parkTypical: expTypicalWait,
            forecastIndex: rawForecast,
          });
          const adjustedWait = rawWait * wAdj;
          
          const entry: { hour: number, predictedWaitMinutes: number, singleRiderWaitMinutes?: number } = {
            hour: h,
            predictedWaitMinutes: Math.max(0, Math.round(adjustedWait)),
          };
          // Single-rider wait from the ride's single-rider shape (available for any date).
          if (shapeH && shapeH.sr_avg_wait_minutes != null) {
            entry.singleRiderWaitMinutes = Math.max(0, Math.round(shapeH.sr_avg_wait_minutes * multiplier * wAdj));
          }
          // R20.1: record the raw model value, then serve the Step 3A
          // correction where this ride's raw bias is trusted. Single-rider
          // waits are not corrected. Runs before R4.5, so a live reading
          // substituted below is never corrected.
          (rawWaits[id] ??= {})[h] = entry.predictedWaitMinutes;
          if (rawBias !== undefined) {
            entry.predictedWaitMinutes = servedWaitWithBiasCorrection(entry.predictedWaitMinutes, rawBias);
          }
          waits.push(entry);
        }
        if (rawBias !== undefined) correctedExperienceIds.add(id);

        // R4.5: same-day current-hour live wait substitution. The park-wide
        // R4.3 correction above can move in the OPPOSITE direction from one
        // specific ride's own live wait (e.g. the park average is normal-to-
        // low while a single headliner is running hot) — this fixes that by
        // substituting THIS Experience's own current live standby wait for
        // the CURRENT hour bucket only, when the request is for today and a
        // fresh (non-stale), currently-operating, numeric live wait exists.
        // Every other hour bucket (later today, or any other date) stays
        // model-driven, since a live reading says nothing about the future.
        // Best-effort: any Live_Service failure/miss silently falls back to
        // the model value already computed above (mirrors R4.4).
        const live = liveByExp.get(id);
        if (
          live &&
          !live.stale &&
          live.liveDetail.status === 'Operating' &&
          typeof live.liveDetail.waitMinutes === 'number'
        ) {
          const nowMinutes = wdwMinutesFromMidnight(snapshotClockDateStr, snapshotClock.toISOString());
          const currentHour = Math.floor(nowMinutes / 60);
          const currentEntry = waits.find((w) => w.hour === currentHour);
          if (currentEntry) {
            currentEntry.predictedWaitMinutes = Math.max(0, Math.round(live.liveDetail.waitMinutes));
          }
        }

        const daily = dailyByExp.get(id);
        const { instants: perDateInstants, skipped: perDateSkipped } = normalizeShowtimeEntries(daily?.showtimes);
        if (perDateSkipped > 0 && logger?.warn) {
          logger.warn(
            { experienceId: id, date: targetDateStr, skipped: perDateSkipped },
            `getDaySnapshot skipped ${perDateSkipped} unparseable showtime entries for experience ${id}`,
          );
        }
        const hasPerDateShowtimes = perDateInstants.length > 0;

        let showtimes: readonly string[] | undefined;
        let showtimesAreTypical: boolean | undefined;

        if (hasPerDateShowtimes) {
          showtimes = perDateInstants;
        } else {
          const expPatterns = patternsByExp.get(id);
          if (expPatterns && expPatterns.length > 0) {
            expPatterns.sort((a, b) => a.start_minutes - b.start_minutes);
            showtimes = expPatterns.map((p) => minutesFromMidnightETToISO(targetDateStr, p.start_minutes));
            showtimesAreTypical = true;
          }
        }
        
        result[id] = {
          experienceId: id,
          isVirtualQueue: signal?.uses_virtual_queue ?? false,
          waits,
          ...(showtimes && showtimes.length > 0 ? { showtimes } : {}),
          ...(showtimesAreTypical ? { showtimesAreTypical: true } : {}),
          ...(daily ? {
            lightningLane: {
              available: daily.ll_available ?? false,
              ...(daily.ll_price_cents != null ? { priceCents: daily.ll_price_cents } : {}),
            },
          } : {}),
        };
      }
      
      return { snapshots: result, rawWaits, correctedExperienceIds };
    },

    async getCrowdCalendarDay(park: string, date: Date): Promise<CrowdCalendarDayDTO> {
      const schedule = await repo.getParkScheduleSignals(park, date, date);
      const s = schedule.length > 0 ? schedule[0] : null;

      // PUBLISHED value — calibrated (R7.4). `captureForecasts` freezes this
      // same number via `getCalibratedForecast`, so the accuracy we later report
      // describes the forecast the user actually saw (R7.1 / Property 19.1).
      const rawForecast = await computeCalibratedForecast(park, date);
      
      const dateStr = date.toISOString().split('T')[0]!;
      const defaults = defaultParkHoursISO(park, dateStr);
      const openTime = s?.open_time ? s.open_time.toISOString() : defaults.openTime;
      const closeTime = s?.close_time ? s.close_time.toISOString() : defaults.closeTime;

      // R7.5 — predicted-versus-actual, honestly.
      //
      // `observedIndex` is only set once the day has closed and its index is
      // finalized; before that there is no "actual" to compare against.
      // `capturedForecast` comes from the FROZEN log, not from recomputing the
      // forecast now: today's forecast for a past date can see the observed
      // index and return it verbatim, so a recomputed value would make the
      // model look perfect. `forecastAccuracy` attaches the measured error at
      // the same lead time so the claim carries its own error bar.
      let observedIndex: number | undefined;
      let isLiveTracking: boolean | undefined;
      let expectedAvgWaitMinutes: number | undefined;
      let capturedForecast:
        | { index: number; leadDays: number; capturedAt: string }
        | undefined;
      let forecastAccuracy:
        | { meanAbsoluteErrorLevels: number; leadDays: number; sampleCount: number }
        | undefined;

      const clockDateStr = wdwToday(clock());
      const isPastOrToday = dateStr <= clockDateStr;
      const isToday = dateStr === clockDateStr;

      if (isPastOrToday) {
        try {
          const observedRows = await repo.getParkCrowdIndices(park, [date]);
          const observedRow = observedRows.find(
            (r) => r.source === 'observed' && r.crowd_index != null && r.sample_count > 0,
          );
          if (observedRow) {
            observedIndex = displayLevel(observedRow.crowd_index);
            if (isToday) {
              isLiveTracking = true;
            }
            if (observedRow.daily_avg_wait && observedRow.daily_avg_wait > 0) {
              expectedAvgWaitMinutes = Math.round(observedRow.daily_avg_wait);
            }
          }
        } catch (_err) {
          // Predicted-vs-actual is a transparency extra, never a hard dependency.
        }

        if (typeof repo.getCapturedForecast === 'function') {
          try {
            const captured = await repo.getCapturedForecast(park, date);
            if (captured && Number.isFinite(captured.forecast_index)) {
              capturedForecast = {
                index: displayLevel(captured.forecast_index),
                leadDays: captured.lead_days,
                capturedAt: new Date(captured.forecasted_at).toISOString(),
              };

              if (typeof repo.getForecastAccuracies === 'function') {
                const accuracies = await repo.getForecastAccuracies(park);
                const match = accuracies.find(
                  (a) => a.lead_days === captured.lead_days && a.sample_count > 0,
                );
                if (match) {
                  forecastAccuracy = {
                    // A ratio-scale MAE times DISPLAY_LEVEL_SLOPE is the same
                    // error in display levels (R22.1).
                    meanAbsoluteErrorLevels: Math.round(match.mae * DISPLAY_LEVEL_SLOPE * 10) / 10,
                    leadDays: match.lead_days,
                    sampleCount: match.sample_count,
                  };
                }
              }
            }
          } catch (_err) {
            // Same: absence of the log must not fail the calendar read.
          }
        }
      }

      if (expectedAvgWaitMinutes == null) {
        const baseMins = PARK_TYPICAL_STANDBY_MINUTES[park] ?? 30;
        expectedAvgWaitMinutes = Math.round(baseMins * crowdMultiplier(rawForecast, 1.0));
      }

      // R6.2 / R22.3: per-park comparison across all 4 theme parks on this
      // date, plus resort-wide rollup computed from continuous ratios.
      const parkEntries: Array<{ summary: ParkCrowdSummary; continuous: number; wait: number }> =
        await Promise.all(
          WDW_THEME_PARKS.map(async (p) => {
            if (p === park) {
              return {
                summary: {
                  park: p,
                  forecastIndex: displayLevel(rawForecast),
                  expectedAvgWaitMinutes,
                },
                continuous: rawForecast,
                wait: expectedAvgWaitMinutes,
              };
            }
            try {
              const pForecast = await computeCalibratedForecast(p, date);
              const pBase = PARK_TYPICAL_STANDBY_MINUTES[p] ?? 30;
              const pWait = Math.round(pBase * crowdMultiplier(pForecast, 1.0));
              return {
                summary: {
                  park: p,
                  forecastIndex: displayLevel(pForecast),
                  expectedAvgWaitMinutes: pWait,
                },
                continuous: pForecast,
                wait: pWait,
              };
            } catch (_err) {
              const fallbackWait = PARK_TYPICAL_STANDBY_MINUTES[p] ?? 30;
              return {
                summary: {
                  park: p,
                  forecastIndex: 5,
                  expectedAvgWaitMinutes: fallbackWait,
                },
                continuous: 1.0,
                wait: fallbackWait,
              };
            }
          }),
        );
      const allParks: ParkCrowdSummary[] = parkEntries.map((e) => e.summary);
      const resortContinuous =
        parkEntries.length > 0
          ? parkEntries.reduce((sum, e) => sum + e.continuous, 0) / parkEntries.length
          : rawForecast;
      const resortForecastIndex = displayLevel(resortContinuous);
      const resortExpectedAvgWaitMinutes =
        parkEntries.length > 0
          ? Math.round(parkEntries.reduce((sum, e) => sum + e.wait, 0) / parkEntries.length)
          : expectedAvgWaitMinutes;

      // R10.5: forecast weather for dates within the near-term horizon (~14 days)
      let weather: { tempMaxF: number; tempMinF: number; condition: string; precipProbability?: number } | undefined;
      if (deps.weatherClient && typeof deps.weatherClient.getWDWWeather === 'function') {
        try {
          const wResult = await deps.weatherClient.getWDWWeather();
          weather = extractWeatherForDate(wResult, dateStr);
        } catch (_err) {
          // Weather fetch is best effort
        }
      }

      // Known festival and event window tagging
      const festival = tagFestival(park, dateStr, s?.ticketed_event ?? false);

      // Populate rideSignals for experiences in this park
      let rideSignals: Array<{
        experienceId: string;
        reliability: number;
        llSelloutMedianHour?: number;
        showtimes?: readonly string[];
      }> | undefined;

      if (typeof repo.getExperiencesByPark === 'function') {
        const exps = await repo.getExperiencesByPark(park);
        const expIds = exps.map((e) => e.id);

        if (expIds.length > 0) {
          const signals = typeof repo.getExperienceSignals === 'function' ? await repo.getExperienceSignals(expIds) : [];
          const signalsMap = new Map(signals.map((sig) => [sig.experience_id, sig]));

          const dailyRows = typeof repo.getExperienceDailySignals === 'function' ? await repo.getExperienceDailySignals(expIds, new Date(dateStr)) : [];
          const dailyMap = new Map(dailyRows.map((d) => [d.experience_id, d]));

          const dow = getETDayOfWeek(dateStr);
          const patternRows = typeof repo.getShowTimePatterns === 'function' ? await repo.getShowTimePatterns(expIds, dow) : [];
          const patternMap = new Map<string, ShowTimePatternRow[]>();
          for (const p of patternRows) {
            const list = patternMap.get(p.experience_id) ?? [];
            list.push(p);
            patternMap.set(p.experience_id, list);
          }

          rideSignals = exps.map((e) => {
            const sig = signalsMap.get(e.id);
            const daily = dailyMap.get(e.id);
            const reliability = 1 - (sig?.downtime_rate ?? 0);

            const { instants: perDateInstants, skipped: perDateSkipped } = normalizeShowtimeEntries(daily?.showtimes);
            if (perDateSkipped > 0 && logger?.warn) {
              logger.warn(
                { experienceId: e.id, date: dateStr, skipped: perDateSkipped },
                `getCrowdCalendarDay skipped ${perDateSkipped} unparseable showtime entries for experience ${e.id}`,
              );
            }
            const hasPerDateShowtimes = perDateInstants.length > 0;

            let showtimes: readonly string[] | undefined;
            if (hasPerDateShowtimes) {
              showtimes = perDateInstants;
            } else {
              const expPatterns = patternMap.get(e.id);
              if (expPatterns && expPatterns.length > 0) {
                expPatterns.sort((a, b) => a.start_minutes - b.start_minutes);
                showtimes = expPatterns.map((p) => minutesFromMidnightETToISO(dateStr, p.start_minutes));
              }
            }


            return {
              experienceId: e.id,
              reliability,
              ...(sig?.ll_sellout_median_hour != null ? { llSelloutMedianHour: sig.ll_sellout_median_hour } : {}),
              ...(showtimes && showtimes.length > 0 ? { showtimes } : {}),
            };
          });
        }
      }

      return {
        date: dateStr,
        park: park as Park,
        forecastIndex: displayLevel(rawForecast),
        resortForecastIndex,
        resortExpectedAvgWaitMinutes,
        ...(observedIndex != null ? { observedIndex } : {}),
        ...(isLiveTracking ? { isLiveTracking } : {}),
        ...(expectedAvgWaitMinutes != null ? { expectedAvgWaitMinutes } : {}),
        ...(weather ? { weather } : {}),
        ...(allParks.length > 0 ? { allParks } : {}),
        ...(capturedForecast ? { capturedForecast } : {}),
        ...(forecastAccuracy ? { forecastAccuracy } : {}),
        parkHours: {
          openTime,
          closeTime,
        },
        earlyEntry: s?.early_entry ?? false,
        extendedEvening: s?.extended_evening ?? false,
        ticketedEvent: s?.ticketed_event ?? false,
        ...(s?.ll_multipass_price_cents != null ? { llMultipassPriceCents: s.ll_multipass_price_cents } : {}),
        ...(festival ? { festival } : {}),
        ...(rideSignals && rideSignals.length > 0 ? { rideSignals } : {}),
      };
    },

    async getCrowdCalendarRange(
      park: string,
      fromDate: Date,
      toDate: Date,
      options?: { includeRideSignals?: boolean },
    ): Promise<CrowdCalendarDayDTO[]> {
      const includeRideSignals = options?.includeRideSignals ?? true;
      if (fromDate > toDate) return [];

      const dates: Date[] = [];
      const cursor = new Date(fromDate);
      while (cursor <= toDate) {
        dates.push(new Date(cursor));
        cursor.setUTCDate(cursor.getUTCDate() + 1);
      }

      const canBatch =
        typeof repo.getParkCrowdIndicesForParksAndMonths === 'function' &&
        typeof repo.getParkScheduleSignalsForParks === 'function' &&
        typeof repo.getForecastAccuraciesForParks === 'function';

      if (!canBatch) {
        const results: CrowdCalendarDayDTO[] = [];
        for (const d of dates) {
          const day = await service.getCrowdCalendarDay(park, d);
          if (!includeRideSignals && 'rideSignals' in day) {
            const { rideSignals: _omitted, ...rest } = day;
            results.push(rest);
          } else {
            results.push(day);
          }
        }
        return results;
      }

      const parksToFetch = Array.from(new Set([park, ...WDW_THEME_PARKS]));
      const clockNow = clock();
      const clockMs = clockNow.getTime();
      const clockDateStr = wdwToday(clockNow);
      const todayDate = new Date(`${clockDateStr}T00:00:00Z`);

      const monthSet = new Set<number>();
      for (const d of dates) {
        const m = d.getUTCMonth() + 1;
        monthSet.add(m === 1 ? 12 : m - 1);
        monthSet.add(m);
        monthSet.add(m === 12 ? 1 : m + 1);
      }
      monthSet.add(todayDate.getUTCMonth() + 1);

      const schedFrom = new Date(
        Math.min(fromDate.getTime() - TYPICAL_INPUT_WINDOW_DAYS * 86400000, todayDate.getTime()),
      );
      const schedTo = new Date(Math.max(toDate.getTime(), todayDate.getTime()));

      const fromDateStr = fromDate.toISOString().split('T')[0]!;
      const toDateStr = toDate.toISOString().split('T')[0]!;
      const pastEnd = toDateStr <= clockDateStr ? toDate : todayDate;

      const [crowdIndices, scheduleRows, accuracyRows, capturedRows, weatherResult] =
        await Promise.all([
          repo.getParkCrowdIndicesForParksAndMonths(parksToFetch, Array.from(monthSet)),
          repo.getParkScheduleSignalsForParks(parksToFetch, schedFrom, schedTo),
          Promise.resolve()
            .then(() => repo.getForecastAccuraciesForParks(parksToFetch))
            .catch((err: unknown) => {
              logger.warn?.({ err, park }, 'Could not read forecast accuracies for calendar range');
              return [] as ForecastAccuracyRow[];
            }),
          fromDateStr <= clockDateStr && typeof repo.getCapturedForecastsForRange === 'function'
            ? Promise.resolve()
                .then(() => repo.getCapturedForecastsForRange(park, fromDate, pastEnd))
                .catch(() => [] as Array<{ date: Date | string; forecast_index: number; lead_days: number; forecasted_at: Date }>)
            : Promise.resolve([] as Array<{ date: Date | string; forecast_index: number; lead_days: number; forecasted_at: Date }>),
          deps.weatherClient && typeof deps.weatherClient.getWDWWeather === 'function'
            ? Promise.resolve()
                .then(() => deps.weatherClient.getWDWWeather())
                .catch(() => null)
            : Promise.resolve(null),
        ]);

      const crowdByPark = new Map<string, ParkCrowdIndexRow[]>();
      const crowdByParkDate = new Map<string, ParkCrowdIndexRow>();
      for (const row of crowdIndices) {
        const list = crowdByPark.get(row.park) ?? [];
        list.push(row);
        crowdByPark.set(row.park, list);
        crowdByParkDate.set(`${row.park}|${scheduleDateKey(row.date)}`, row);
      }

      const schedByPark = new Map<string, ScheduleSignalRow[]>();
      const schedByParkDate = new Map<string, ScheduleSignalRow>();
      for (const row of scheduleRows) {
        const list = schedByPark.get(row.park) ?? [];
        list.push(row);
        schedByPark.set(row.park, list);
        schedByParkDate.set(`${row.park}|${scheduleDateKey(row.date)}`, row);
      }

      const accuraciesByPark = new Map<string, ForecastAccuracyRow[]>();
      for (const row of accuracyRows) {
        const list = accuraciesByPark.get(row.park) ?? [];
        list.push(row);
        accuraciesByPark.set(row.park, list);
      }

      const capturedByDate = new Map<
        string,
        { date: Date | string; forecast_index: number; lead_days: number; forecasted_at: Date }
      >();
      for (const row of capturedRows) {
        const key = scheduleDateKey(row.date);
        if (!capturedByDate.has(key)) {
          capturedByDate.set(key, row);
        }
      }

      // Prefetch ride signals once only when requested (single-day / explicit opt-in).
      let exps: Array<{ id: string; name: string; category: string }> = [];
      let signalsMap = new Map<string, { downtime_rate: number; ll_sellout_median_hour: number | null }>();
      let patternByDow = new Map<number, Map<string, ShowTimePatternRow[]>>();
      let dailyByDate = new Map<string, Map<string, { showtimes: unknown }>>();
      if (includeRideSignals && typeof repo.getExperiencesByPark === 'function') {
        exps = await repo.getExperiencesByPark(park);
        const expIds = exps.map((e) => e.id);
        if (expIds.length > 0) {
          const uniqueDows = Array.from(new Set(dates.map((d) => getETDayOfWeek(d.toISOString().split('T')[0]!))));
          const [signals, patternEntries, dailyEntries] = await Promise.all([
            typeof repo.getExperienceSignals === 'function'
              ? repo.getExperienceSignals(expIds)
              : Promise.resolve([]),
            typeof repo.getShowTimePatterns === 'function'
              ? Promise.all(
                  uniqueDows.map(async (dow) => [dow, await repo.getShowTimePatterns(expIds, dow)] as const),
                )
              : Promise.resolve([] as Array<readonly [number, ShowTimePatternRow[]]>),
            typeof repo.getExperienceDailySignals === 'function'
              ? Promise.all(
                  dates.map(async (d) => {
                    const ds = d.toISOString().split('T')[0]!;
                    return [ds, await repo.getExperienceDailySignals(expIds, new Date(ds))] as const;
                  }),
                )
              : Promise.resolve([]),
          ]);
          signalsMap = new Map(signals.map((sig) => [sig.experience_id, sig]));
          for (const [dow, rows] of patternEntries) {
            const pMap = new Map<string, ShowTimePatternRow[]>();
            for (const p of rows) {
              const list = pMap.get(p.experience_id) ?? [];
              list.push(p);
              pMap.set(p.experience_id, list);
            }
            patternByDow.set(dow, pMap);
          }
          for (const [ds, rows] of dailyEntries) {
            dailyByDate.set(ds, new Map(rows.map((r) => [r.experience_id, r])));
          }
        }
      }

      const forecastForParkDate = (p: string, d: Date): number => {
        const ds = d.toISOString().split('T')[0]!;
        const raw = computeRawForecastFromPrefetched({
          date: d,
          clockNow,
          clockDateStr,
          exactIndex: crowdByParkDate.get(`${p}|${ds}`),
          todayIndex: crowdByParkDate.get(`${p}|${clockDateStr}`),
          parkScheduleRows: schedByPark.get(p) ?? [],
          parkCrowdRows: crowdByPark.get(p) ?? [],
        });
        const bias = pickMeasuredBias(accuraciesByPark.get(p) ?? [], d, clockMs);
        return bias === null ? raw : applyBiasCorrection(raw, bias);
      };

      return dates.map((date): CrowdCalendarDayDTO => {
        const dateStr = date.toISOString().split('T')[0]!;
        const s = schedByParkDate.get(`${park}|${dateStr}`) ?? null;
        const rawForecast = forecastForParkDate(park, date);

        const defaults = defaultParkHoursISO(park, dateStr);
        const openTime = s?.open_time ? s.open_time.toISOString() : defaults.openTime;
        const closeTime = s?.close_time ? s.close_time.toISOString() : defaults.closeTime;

        let observedIndex: number | undefined;
        let isLiveTracking: boolean | undefined;
        let expectedAvgWaitMinutes: number | undefined;
        let capturedForecast:
          | { index: number; leadDays: number; capturedAt: string }
          | undefined;
        let forecastAccuracy:
          | { meanAbsoluteErrorLevels: number; leadDays: number; sampleCount: number }
          | undefined;

        const isPastOrToday = dateStr <= clockDateStr;
        const isToday = dateStr === clockDateStr;
        if (isPastOrToday) {
          const observedRow = crowdByParkDate.get(`${park}|${dateStr}`);
          if (observedRow && observedRow.source === 'observed' && observedRow.crowd_index != null && observedRow.sample_count > 0) {
            observedIndex = displayLevel(observedRow.crowd_index);
            if (isToday) isLiveTracking = true;
            if (observedRow.daily_avg_wait && observedRow.daily_avg_wait > 0) {
              expectedAvgWaitMinutes = Math.round(observedRow.daily_avg_wait);
            }
          }

          const captured = capturedByDate.get(dateStr);
          if (captured && Number.isFinite(captured.forecast_index)) {
            capturedForecast = {
              index: displayLevel(captured.forecast_index),
              leadDays: captured.lead_days,
              capturedAt: new Date(captured.forecasted_at).toISOString(),
            };
            const match = (accuraciesByPark.get(park) ?? []).find(
              (a) => a.lead_days === captured.lead_days && a.sample_count > 0,
            );
            if (match) {
              forecastAccuracy = {
                meanAbsoluteErrorLevels: Math.round(match.mae * DISPLAY_LEVEL_SLOPE * 10) / 10,
                leadDays: match.lead_days,
                sampleCount: match.sample_count,
              };
            }
          }
        }

        if (expectedAvgWaitMinutes == null) {
          const baseMins = PARK_TYPICAL_STANDBY_MINUTES[park] ?? 30;
          expectedAvgWaitMinutes = Math.round(baseMins * crowdMultiplier(rawForecast, 1.0));
        }

        const parkEntries: Array<{ summary: ParkCrowdSummary; continuous: number; wait: number }> =
          WDW_THEME_PARKS.map((p) => {
            if (p === park) {
              return {
                summary: {
                  park: p,
                  forecastIndex: displayLevel(rawForecast),
                  expectedAvgWaitMinutes,
                },
                continuous: rawForecast,
                wait: expectedAvgWaitMinutes,
              };
            }
            try {
              const pForecast = forecastForParkDate(p, date);
              const pBase = PARK_TYPICAL_STANDBY_MINUTES[p] ?? 30;
              const pWait = Math.round(pBase * crowdMultiplier(pForecast, 1.0));
              return {
                summary: {
                  park: p,
                  forecastIndex: displayLevel(pForecast),
                  expectedAvgWaitMinutes: pWait,
                },
                continuous: pForecast,
                wait: pWait,
              };
            } catch (_err) {
              const fallbackWait = PARK_TYPICAL_STANDBY_MINUTES[p] ?? 30;
              return {
                summary: {
                  park: p,
                  forecastIndex: 5,
                  expectedAvgWaitMinutes: fallbackWait,
                },
                continuous: 1.0,
                wait: fallbackWait,
              };
            }
          });
        const allParks: ParkCrowdSummary[] = parkEntries.map((e) => e.summary);
        const resortContinuous =
          parkEntries.length > 0
            ? parkEntries.reduce((sum, e) => sum + e.continuous, 0) / parkEntries.length
            : rawForecast;
        const resortForecastIndex = displayLevel(resortContinuous);
        const resortExpectedAvgWaitMinutes =
          parkEntries.length > 0
            ? Math.round(parkEntries.reduce((sum, e) => sum + e.wait, 0) / parkEntries.length)
            : expectedAvgWaitMinutes;

        const weather = extractWeatherForDate(weatherResult, dateStr);
        const festival = tagFestival(park, dateStr, s?.ticketed_event ?? false);

        let rideSignals:
          | Array<{
              experienceId: string;
              reliability: number;
              llSelloutMedianHour?: number;
              showtimes?: readonly string[];
            }>
          | undefined;

        if (includeRideSignals && exps.length > 0) {
          const dailyMap = dailyByDate.get(dateStr) ?? new Map<string, { showtimes: unknown }>();
          const dow = getETDayOfWeek(dateStr);
          const patternMap = patternByDow.get(dow) ?? new Map<string, ShowTimePatternRow[]>();

          rideSignals = exps.map((e) => {
            const sig = signalsMap.get(e.id);
            const daily = dailyMap.get(e.id);
            const reliability = 1 - (sig?.downtime_rate ?? 0);

            const { instants: perDateInstants, skipped: perDateSkipped } = normalizeShowtimeEntries(daily?.showtimes);
            if (perDateSkipped > 0 && logger?.warn) {
              logger.warn(
                { experienceId: e.id, date: dateStr, skipped: perDateSkipped },
                `getCrowdCalendarRange skipped ${perDateSkipped} unparseable showtime entries for experience ${e.id}`,
              );
            }

            let showtimes: readonly string[] | undefined;
            if (perDateInstants.length > 0) {
              showtimes = perDateInstants;
            } else {
              const expPatterns = patternMap.get(e.id);
              if (expPatterns && expPatterns.length > 0) {
                const sorted = [...expPatterns].sort((a, b) => a.start_minutes - b.start_minutes);
                showtimes = sorted.map((p) => minutesFromMidnightETToISO(dateStr, p.start_minutes));
              }
            }

            return {
              experienceId: e.id,
              reliability,
              ...(sig?.ll_sellout_median_hour != null ? { llSelloutMedianHour: sig.ll_sellout_median_hour } : {}),
              ...(showtimes && showtimes.length > 0 ? { showtimes } : {}),
            };
          });
        }

        return {
          date: dateStr,
          park: park as Park,
          forecastIndex: displayLevel(rawForecast),
          resortForecastIndex,
          resortExpectedAvgWaitMinutes,
          ...(observedIndex != null ? { observedIndex } : {}),
          ...(isLiveTracking ? { isLiveTracking } : {}),
          ...(expectedAvgWaitMinutes != null ? { expectedAvgWaitMinutes } : {}),
          ...(weather ? { weather } : {}),
          ...(allParks.length > 0 ? { allParks } : {}),
          ...(capturedForecast ? { capturedForecast } : {}),
          ...(forecastAccuracy ? { forecastAccuracy } : {}),
          parkHours: {
            openTime,
            closeTime,
          },
          earlyEntry: s?.early_entry ?? false,
          extendedEvening: s?.extended_evening ?? false,
          ticketedEvent: s?.ticketed_event ?? false,
          ...(s?.ll_multipass_price_cents != null ? { llMultipassPriceCents: s.ll_multipass_price_cents } : {}),
          ...(festival ? { festival } : {}),
          ...(rideSignals && rideSignals.length > 0 ? { rideSignals } : {}),
        };
      });
    },

    async getWaitInsights(experienceId: string, date: Date): Promise<WaitInsightsDTO | null> {
      const shapes = await repo.getRideShapes([experienceId]);
      const targetDateEastern = new Date(`${date.toISOString().split('T')[0]!}T12:00:00-04:00`);
      const dow = targetDateEastern.getDay();
      const shape = shapes.filter(s => s.day_of_week === dow).sort((a, b) => a.hour - b.hour);

      const signals = await repo.getExperienceSignals([experienceId]);
      const signal = signals.length > 0 ? signals[0] : null;

      // Resolve the ride's park from experiences.park (never a hardcoded default).
      const park = await repo.getExperiencePark(experienceId);
      if (!park) return null;

      // Compute crowd multiplier for this date
      const multiplier = await this.getCrowdMultiplier(park, targetDateEastern);

      // LL price for the decision helper from the park's schedule signal for this date.
      const scheduleSignals = await repo.getParkScheduleSignals(park, targetDateEastern, targetDateEastern);
      const scheduleSignal = scheduleSignals.length > 0 ? scheduleSignals[0] : null;

      const hourlyWaits = shape.map(s => ({
        hour: s.hour,
        predictedWaitMinutes: Math.round(s.avg_wait_minutes * multiplier),
      }));

      const best = hourlyWaits.length > 0 ? hourlyWaits.reduce((prev, curr) => curr.predictedWaitMinutes < prev.predictedWaitMinutes ? curr : prev) : undefined;
      const worst = hourlyWaits.length > 0 ? hourlyWaits.reduce((prev, curr) => curr.predictedWaitMinutes > prev.predictedWaitMinutes ? curr : prev) : undefined;
      const escalation = hourlyWaits.length >= 2 ? hourlyWaits[1]!.predictedWaitMinutes - hourlyWaits[0]!.predictedWaitMinutes : undefined;

      // Day-representative percentiles over the day's operating-hour buckets (not a single hour).
      const sortedWaits = hourlyWaits.map(h => h.predictedWaitMinutes).sort((a, b) => a - b);
      const p50WaitMinutes = sortedWaits.length > 0 ? sortedWaits[Math.floor(sortedWaits.length / 2)]! : 0;
      const p90WaitMinutes = sortedWaits.length > 0 ? sortedWaits[Math.floor(sortedWaits.length * 0.9)]! : 0;

      // Confidence signals aggregated across the day's buckets (drive the UI verdict tone, R11.11) —
      // NOT read from a single arbitrary hour bucket.
      const totalSamples = shape.reduce((sum, s) => sum + s.sample_count, 0);
      let cvWeightedSum = 0;
      let cvWeight = 0;
      for (const s of shape) {
        if (s.avg_wait_minutes > 0 && s.sample_count > 0) {
          cvWeightedSum += (s.stddev_wait / s.avg_wait_minutes) * s.sample_count;
          cvWeight += s.sample_count;
        }
      }
      const cv = cvWeight > 0 ? cvWeightedSum / cvWeight : 0;

      // Ride-level reliability: prefer the rolling experience signal, else the mean bucket down rate.
      let downRate: number;
      if (signal?.downtime_rate != null) {
        downRate = signal.downtime_rate;
      } else if (shape.length > 0) {
        downRate = shape.reduce((sum, s) => sum + s.down_rate, 0) / shape.length;
      } else {
        downRate = 0;
      }

      // Single-rider estimate: median of the single-rider hourly means (scaled to the date) where offered.
      const srWaits = shape
        .filter(s => s.sr_avg_wait_minutes != null && (s.sr_sample_count ?? 0) > 0)
        .map(s => Math.round(s.sr_avg_wait_minutes! * multiplier))
        .sort((a, b) => a - b);
      const singleRiderP50 = srWaits.length > 0 ? srWaits[Math.floor(srWaits.length / 2)]! : undefined;

      // Note: event/cascade highlights are skipped for now per Task 4 status
      return {
        experienceId,
        p50WaitMinutes,
        p90WaitMinutes,
        cv,
        downRate,
        ...(best != null ? { bestHour: best.hour } : {}),
        ...(worst != null ? { worstHour: worst.hour } : {}),
        ...(escalation != null ? { escalationRate: escalation } : {}),
        ...(signal?.ll_sellout_median_hour != null ? { llSelloutMedianHour: signal.ll_sellout_median_hour } : {}),
        waits: hourlyWaits,
        sampleCount: totalSamples,
        hasSingleRider: signal?.has_single_rider ?? (srWaits.length > 0),
        ...(singleRiderP50 != null ? { singleRiderP50WaitMinutes: singleRiderP50 } : {}),
        ...(scheduleSignal?.ll_multipass_price_cents != null ? { llMultipassPriceCents: scheduleSignal.ll_multipass_price_cents } : {}),
      };
    }
  };
  return service;
}
