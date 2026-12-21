/**
 * Feature: crowd-calendar — R21.8: the crowd calibration loop (R7.4) is
 * version-aware.
 *
 * A crowd forecast frozen by the pre-R21 model (constant $25 / 12 h inputs) is
 * still scored, so the calendar's accuracy surface keeps its observed/error
 * columns, but it never feeds `crowd_forecast_accuracy`, whose bias R7.4
 * subtracts from the running model. A tally measured on the old model restarts
 * from zero on its first current-version sample.
 *
 * Exercises the real `createDerivedStatsService` with a fake repo (the pattern
 * of derivedStatsService.runs.test.ts).
 */
import { describe, expect, it, vi } from 'vitest';
import { createDerivedStatsService } from '../derivedStatsService.js';
import type { ForecastAccuracyRow, ForecastLogRow } from '../IntelligenceRepo.js';
import type { PredictionService } from '../predictionService.js';

const NOW = new Date('2026-12-22T16:00:00Z'); // WDW today 2026-12-22; reconciles 12-21
const MK = 'Magic Kingdom';
const OBSERVED = 1.1;

function log(overrides: Partial<ForecastLogRow> = {}): ForecastLogRow {
  return {
    park: MK,
    date: new Date('2026-12-21T00:00:00Z'),
    lead_days: 3,
    forecast_index: 1.35,
    forecasted_at: new Date('2026-12-18T16:00:00Z'),
    observed_index: null,
    error: null,
    ...overrides,
  };
}

function run(pending: ForecastLogRow[], accuracies: ForecastAccuracyRow[]) {
  const accuracyUpserts: ForecastAccuracyRow[] = [];
  const logUpserts: ForecastLogRow[] = [];
  const repo = {
    getParkCrowdIndices: async (park: string) =>
      park === MK ? [{ park: MK, date: new Date('2026-12-21T00:00:00Z'), crowd_index: OBSERVED }] : [],
    getForecastLogsToReconcile: async (park: string) => (park === MK ? pending.map((l) => ({ ...l })) : []),
    getForecastAccuracies: async (park: string) => (park === MK ? accuracies.map((a) => ({ ...a })) : []),
    upsertForecastAccuracies: vi.fn(async (rows: ForecastAccuracyRow[]) => {
      accuracyUpserts.push(...rows.map((r) => ({ ...r })));
    }),
    upsertForecastLogs: vi.fn(async (rows: ForecastLogRow[]) => {
      logUpserts.push(...rows.map((r) => ({ ...r })));
    }),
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
  } as any;
  const prediction = {
    getRawForecast: async () => 1.2,
    getCalibratedForecast: async () => 1.2,
    getDaySnapshot: vi.fn(),
    getCrowdMultiplier: vi.fn(),
    getCrowdCalendarDay: vi.fn(),
    getWaitInsights: vi.fn(),
  } as unknown as PredictionService;
  const service = createDerivedStatsService({
    repo,
    predictionService: prediction,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    now: () => NOW,
  });
  return { service, accuracyUpserts, logUpserts };
}

/** MK's deploy-time tally, measured on the inflated pre-R21 model. */
const STALE: ForecastAccuracyRow = { park: MK, lead_days: 3, mae: 0.3, bias: 0.25, sample_count: 130, model_version: 1 };

describe('Feature: crowd-calendar — crowd reconcile is version-aware (R21.8)', () => {
  it('scores an old-version forecast but never feeds it into the accuracy tally', async () => {
    const { service, accuracyUpserts, logUpserts } = run([log({ model_version: 1 })], [STALE]);
    await service.runDailyRecompute();

    expect(accuracyUpserts).toHaveLength(0);
    const scored = logUpserts.filter((l) => l.observed_index != null);
    expect(scored).toHaveLength(1);
    expect(scored[0]!.observed_index).toBe(OBSERVED);
    expect(scored[0]!.error).toBeCloseTo(1.35 - OBSERVED, 6);
    // Re-upserted with its stored version, so it stays marked as the old model.
    expect(scored[0]!.model_version).toBe(1);
  });

  it('restarts a stale tally from zero on the first current-version forecast', async () => {
    const { service, accuracyUpserts } = run([log({ model_version: 2, forecast_index: 1.15 })], [STALE]);
    await service.runDailyRecompute();

    expect(accuracyUpserts).toHaveLength(1);
    const acc = accuracyUpserts[0]!;
    expect(acc.lead_days).toBe(3);
    expect(acc.sample_count).toBe(1);
    expect(acc.bias).toBeCloseTo(1.15 - OBSERVED, 6); // the new error, not an EMA step from 0.25
    expect(acc.mae).toBeCloseTo(1.15 - OBSERVED, 6);
    expect(acc.model_version).toBe(2);
  });

  it('EMAs a current-version tally as before', async () => {
    const current: ForecastAccuracyRow = { ...STALE, mae: 0.1, bias: 0.02, sample_count: 10, model_version: 2 };
    const { service, accuracyUpserts } = run([log({ model_version: 2, forecast_index: 1.15 })], [current]);
    await service.runDailyRecompute();

    const w = 2 / (10 + 2);
    expect(accuracyUpserts[0]!.bias).toBeCloseTo(0.02 + w * (0.05 - 0.02), 6);
    expect(accuracyUpserts[0]!.sample_count).toBe(11);
    expect(accuracyUpserts[0]!.model_version).toBe(2);
  });

  it('a brand-new tally starts at the running version', async () => {
    const { service, accuracyUpserts } = run([log({ model_version: 2, lead_days: 7, forecast_index: 1.0 })], []);
    await service.runDailyRecompute();

    expect(accuracyUpserts).toEqual([
      { park: MK, lead_days: 7, mae: expect.closeTo(0.1, 6), bias: expect.closeTo(-0.1, 6), sample_count: 1, model_version: 2 },
    ]);
  });

  it('captureForecasts stamps the running model version on every frozen forecast', async () => {
    const { service, logUpserts } = run([], []);
    await service.runDailyRecompute();

    const captured = logUpserts.filter((l) => l.observed_index == null);
    expect(captured.length).toBe(4 * 5); // 4 parks x leads 1/3/7/14/30
    expect(captured.every((l) => l.model_version === 2)).toBe(true);
  });
});
