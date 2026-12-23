/**
 * Feature: crowd-calendar — R21.6-R21.8: the deploy-time transition from the
 * pre-R21 crowd model (constant $25 / 12 h inputs) to the fixed one.
 *
 * At deploy, production holds bias tallies fitted to the inflated model: MK
 * rides carry a raw wait bias of about +14 minutes over ~300 samples, and the
 * MK crowd tally a bias of about +0.25 over ~130 samples. Both loops are slow
 * EMAs. Subtracting them from the fixed model would under-predict MK/HS waits
 * and the published calendar for weeks. This pins the mechanism that prevents
 * it, end to end through the real prediction and derived-stats services:
 *
 *  1. At deploy, the fixed model is served and published uncorrected.
 *  2. Old-model rows still pending at deploy never feed either tally.
 *  3. The correction resumes from fresh, current-version samples only, behind
 *     the unchanged 30-sample gate.
 *
 * Both halves fail if the predictionService raw_model_version check or the
 * reconcile version check is removed.
 */
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { createPredictionService } from '../predictionService.js';
import { createDerivedStatsService } from '../derivedStatsService.js';
import type { ForecastAccuracyRow, IntelligenceRepo, WaitForecastAccuracyRow } from '../IntelligenceRepo.js';
import type { PredictionService } from '../predictionService.js';
import type { WeatherClient } from '../weatherClient.js';

const NOW = new Date('2026-12-22T16:00:00Z'); // 11:00 ET, WDW today 2026-12-22
const EXP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const MK = 'Magic Kingdom';
const SERVED_PARKS = ['Magic Kingdom', 'Hollywood Studios'];
const TOMORROW = new Date('2026-12-23T12:00:00-04:00');
const YESTERDAY = new Date('2026-12-21T12:00:00-04:00');
const OBSERVED_WAIT = 50;
const OBSERVED_INDEX = 1.1;

/** The state production has at deploy. */
function deployWaitTally(): WaitForecastAccuracyRow {
  return {
    experience_id: EXP,
    lead_days: 1,
    mae: 16,
    bias: 14,
    sample_count: 300,
    challenger_mae: null,
    challenger_bias: null,
    challenger_sample_count: 0,
    raw_mae: 16,
    raw_bias: 14,
    raw_sample_count: 300,
    raw_model_version: 1,
  };
}
function deployCrowdTally(): ForecastAccuracyRow {
  return { park: MK, lead_days: 3, mae: 0.3, bias: 0.25, sample_count: 130, model_version: 1 };
}

const weatherClient: WeatherClient = {
  getWDWWeather: vi.fn().mockResolvedValue({ current: null, forecast: [] }),
};
const silent = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });

/** A tier-2 ride shape (~60-70 min at midday) so served and raw waits are real numbers. */
function shapeRows() {
  const rows = [];
  for (let d = 0; d < 7; d++) {
    for (let hour = 9; hour <= 21; hour++) {
      const avg = hour >= 11 && hour <= 16 ? 70 : 55;
      rows.push({
        experience_id: EXP,
        day_of_week: d,
        hour,
        avg_wait_minutes: avg,
        sample_count: 40,
        sr_avg_wait_minutes: null,
        sr_sample_count: null,
        stddev_wait: 6,
        p50_wait: avg,
        p90_wait: avg + 12,
        down_rate: 0,
        baseline_wait_minutes: avg,
        baseline_sample_count: 40,
      });
    }
  }
  return rows;
}

interface State {
  waitAcc: WaitForecastAccuracyRow[];
  crowdAcc: ForecastAccuracyRow[];
}

/** The real prediction service over the shared tallies, MK/HS promoted (R20.1). */
function predictionOver(state: State) {
  const repo = {
    getParkCrowdIndices: vi.fn().mockResolvedValue([]),
    getParkScheduleSignals: vi.fn().mockResolvedValue([]),
    getComparableCrowdIndices: vi.fn().mockResolvedValue([]),
    getForecastAccuracies: vi.fn(async (park: string) => state.crowdAcc.filter((a) => a.park === park)),
    getRideShapes: vi.fn().mockResolvedValue(shapeRows()),
    getSeasonHours: vi.fn().mockResolvedValue([]),
    getExperienceSignals: vi.fn().mockResolvedValue([]),
    getWeatherSensitivities: vi.fn().mockResolvedValue([]),
    getExperienceDailySignals: vi.fn().mockResolvedValue([]),
    getShowTimePatterns: vi.fn().mockResolvedValue([]),
    getWaitForecastAccuracies: vi.fn(async () => state.waitAcc),
  } as unknown as IntelligenceRepo;
  return createPredictionService({
    repo,
    weatherClient,
    now: () => NOW,
    logger: silent(),
    waitBiasServedParks: SERVED_PARKS,
  });
}

interface Sample {
  version: 1 | 3;
  waitError: number;
  crowdError: number;
}

/**
 * The real derived-stats service reconciling one wait row and one crowd row per
 * daily run against the shared tallies. Capture is a no-op (no tracked rides).
 */
async function reconcileSequence(state: State, samples: readonly Sample[]) {
  let pendingWait: unknown[] = [];
  let pendingCrowd: unknown[] = [];
  const repo = {
    getParkCrowdIndices: async (park: string) =>
      park === MK ? [{ park: MK, date: YESTERDAY, crowd_index: OBSERVED_INDEX }] : [],
    getForecastLogsToReconcile: async (park: string) => (park === MK ? pendingCrowd : []),
    getForecastAccuracies: async (park: string) => state.crowdAcc.filter((a) => a.park === park).map((a) => ({ ...a })),
    upsertForecastAccuracies: async (rows: ForecastAccuracyRow[]) => {
      for (const r of rows) {
        state.crowdAcc = [...state.crowdAcc.filter((a) => !(a.park === r.park && a.lead_days === r.lead_days)), { ...r }];
      }
    },
    upsertForecastLogs: async () => {},
    getRecentPercentiles: async () => [],
    getExperiencesWithUpstreamIds: async () => [],
    getRideShapes: async () => [],
    upsertRideShapes: async () => {},
    getWaitWeatherAggregates: async () => [],
    upsertWeatherSensitivities: async () => {},
    getTrailingShowtimeSignals: async () => [],
    upsertShowTimePatterns: async () => {},
    pruneStaleShowTimePatterns: async () => {},
    pruneWeatherObservations: async () => {},
    recordDerivedStatRun: async () => {},
    archiveWaitSamples: async () => 0,
    pruneWaitArchive: async () => {},
    pruneCrowdForecastLog: async () => {},
    pruneWaitForecastLog: async () => {},
    getTopExperiencesByBaseline: async () => [],
    upsertWaitForecastLogs: async () => {},
    getWaitForecastLogsToReconcile: async () => pendingWait,
    getWaitArchiveHours: async () => [
      { experience_id: EXP, date: YESTERDAY, hour: 13, avg_wait_minutes: OBSERVED_WAIT, sample_count: 6 },
    ],
    updateWaitForecastReconciliation: async () => {},
    getWaitForecastAccuracies: async () => state.waitAcc.map((a) => ({ ...a })),
    upsertWaitForecastAccuracies: async (rows: WaitForecastAccuracyRow[]) => {
      state.waitAcc = rows.map((r) => ({ ...r }));
    },
  } as any;
  const stubPrediction = {
    getRawForecast: async () => 1.1,
    getCalibratedForecast: async () => 1.1,
    getDaySnapshot: vi.fn(),
    getCrowdMultiplier: vi.fn(),
    getCrowdCalendarDay: vi.fn(),
    getWaitInsights: vi.fn(),
  } as unknown as PredictionService;
  const service = createDerivedStatsService({ repo, predictionService: stubPrediction, logger: silent(), now: () => NOW });

  for (const s of samples) {
    const raw = OBSERVED_WAIT + s.waitError;
    pendingWait = [{
      experience_id: EXP,
      date: YESTERDAY,
      hour: 13,
      lead_days: 1,
      predicted_wait_minutes: raw,
      raw_predicted_wait_minutes: raw,
      forecasted_at: new Date('2026-12-20T16:00:00Z'),
      challenger_wait_minutes: null,
      observed_wait_minutes: null,
      error: null,
      challenger_error: null,
      raw_error: null,
      model_version: s.version,
    }];
    pendingCrowd = [{
      park: MK,
      date: YESTERDAY,
      lead_days: 3,
      forecast_index: OBSERVED_INDEX + s.crowdError,
      forecasted_at: new Date('2026-12-18T16:00:00Z'),
      observed_index: null,
      error: null,
      model_version: s.version,
    }];
    await service.runDailyRecompute();
  }
}

function servedAndRaw(out: Awaited<ReturnType<NonNullable<PredictionService['getDaySnapshotWithRaw']>>>) {
  const served = Object.fromEntries(out.snapshots[EXP]!.waits.map((w) => [w.hour, w.predictedWaitMinutes]));
  return { served, raw: out.rawWaits[EXP]! };
}

describe('Feature: crowd-calendar — deploy transition to the fixed crowd model (R21.6-R21.8)', () => {
  it('at deploy, serves MK waits and publishes the MK calendar from the uncorrected fixed model', async () => {
    const state: State = { waitAcc: [deployWaitTally()], crowdAcc: [deployCrowdTally()] };
    const prediction = predictionOver(state);

    const out = await prediction.getDaySnapshotWithRaw!([EXP], MK, TOMORROW);
    const { served, raw } = servedAndRaw(out);
    expect(raw[13]).toBeGreaterThan(30); // non-vacuous: a 14-minute subtraction would show
    for (let h = 0; h < 24; h++) expect(served[h]).toBe(raw[h]);
    expect(out.correctedExperienceIds.size).toBe(0);

    const rawIndex = await prediction.getRawForecast(MK, TOMORROW);
    expect(await prediction.getCalibratedForecast(MK, TOMORROW)).toBe(rawIndex);
  });

  // Feature: crowd-calendar, Property 30: A bias tally measured on an earlier crowd model is never applied, and restarts from the first current-version sample
  it('Property 30: old-model rows never feed either tally; the correction resumes from 30 fresh samples', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.double({ min: -0.9, max: 0.9, noNaN: true }), { minLength: 30, maxLength: 30 }),
        fc.array(fc.double({ min: -0.03, max: 0.03, noNaN: true }), { minLength: 30, maxLength: 30 }),
        fc.shuffledSubarray(Array.from({ length: 40 }, (_, i) => i), { minLength: 10, maxLength: 10 }),
        async (waitErrors, crowdErrors, oldPositions) => {
          // 30 current-version samples with raw error ~0, interleaved with 10
          // old-model rows still pending at deploy (error +14 min / +0.25).
          const old = new Set(oldPositions);
          const samples: Sample[] = [];
          let k = 0;
          for (let i = 0; i < 40; i++) {
            if (old.has(i)) samples.push({ version: 1, waitError: 14, crowdError: 0.25 });
            else {
              samples.push({ version: 3, waitError: waitErrors[k]!, crowdError: crowdErrors[k]! });
              k++;
            }
          }

          const state: State = { waitAcc: [deployWaitTally()], crowdAcc: [deployCrowdTally()] };
          await reconcileSequence(state, samples);

          const wait = state.waitAcc.find((a) => a.lead_days === 1)!;
          expect(wait.raw_sample_count).toBe(30);
          expect(wait.raw_model_version).toBe(3);
          expect(Math.abs(wait.raw_bias!)).toBeLessThan(1);
          // The served tally still scores every row.
          expect(wait.sample_count).toBe(340);

          const crowd = state.crowdAcc.find((a) => a.lead_days === 3)!;
          expect(crowd.sample_count).toBe(30);
          expect(crowd.model_version).toBe(3);
          expect(Math.abs(crowd.bias)).toBeLessThan(0.05);

          // The correction resumes on the fixed model's own (near-zero) bias.
          const prediction = predictionOver(state);
          const out = await prediction.getDaySnapshotWithRaw!([EXP], MK, TOMORROW);
          const { served, raw } = servedAndRaw(out);
          expect(out.correctedExperienceIds.has(EXP)).toBe(true);
          expect(served[13]).toBe(Math.max(0, Math.round(raw[13]! - wait.raw_bias!)));
          expect(Math.abs(served[13]! - raw[13]!)).toBeLessThanOrEqual(1);

          const rawIndex = await prediction.getRawForecast(MK, TOMORROW);
          const calibrated = await prediction.getCalibratedForecast(MK, TOMORROW);
          expect(calibrated).toBeCloseTo(rawIndex - crowd.bias, 6);
        },
      ),
      { numRuns: 100 },
    );
  }, 120_000);
});
