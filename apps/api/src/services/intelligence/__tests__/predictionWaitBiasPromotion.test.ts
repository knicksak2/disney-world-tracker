/**
 * Feature: crowd-calendar — R20: the Step 3A per-ride wait bias correction is
 * SERVED at the parks in WAIT_BIAS_SERVED_PARKS, scored on the raw model.
 *
 * Exercises the real `createPredictionService` (fake repo/clock only, the
 * pattern of predictionLiveSubstitution.test.ts) and, for the self-cancel
 * guard, the real `createDerivedStatsService` on top of it.
 *
 * Validates: Requirements 20.1-20.7 (Correctness Properties 26, 27)
 */
import { describe, expect, it, vi } from 'vitest';
import { createPredictionService } from '../predictionService.js';
import { createDerivedStatsService } from '../derivedStatsService.js';
import type { IntelligenceRepo } from '../IntelligenceRepo.js';
import type { WeatherClient } from '../weatherClient.js';
import type { ThemeParksLiveService } from '../../live/themeParksLiveService.js';

// 2026-09-19 (Saturday) 16:00Z = 12:00 ET. WDW "today" is 2026-09-19.
const NOW = new Date('2026-09-19T16:00:00.000Z');
const EXP = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MK = 'Magic Kingdom';
const SERVED = ['Magic Kingdom', 'Hollywood Studios'];

/** ET-noon instant for a WDW calendar date, as capture builds target dates. */
const day = (iso: string) => new Date(`${iso}T12:00:00-04:00`);
const TODAY = day('2026-09-19');
const TOMORROW = day('2026-09-20');
const PLUS_5 = day('2026-09-24');
const PLUS_14 = day('2026-10-03');

/** Hours with a nonzero shape; hour 3 is a zero-wait tier-1 bucket. */
const SHAPE_HOURS: Record<number, number> = { 10: 60, 12: 65, 13: 70, 16: 50, 19: 55 };
const ZERO_HOUR = 3;

const weatherClient: WeatherClient = {
  getWDWWeather: vi.fn().mockResolvedValue({ current: null, forecast: [] }),
};

function shapeRows() {
  const rows = [];
  for (let d = 0; d < 7; d++) {
    for (const [hour, avg] of Object.entries(SHAPE_HOURS)) {
      rows.push({
        experience_id: EXP,
        day_of_week: d,
        hour: Number(hour),
        avg_wait_minutes: avg,
        sample_count: 40,
        sr_avg_wait_minutes: null,
        sr_sample_count: null,
        stddev_wait: 4,
        p50_wait: avg,
        p90_wait: avg + 10,
        down_rate: 0,
        baseline_wait_minutes: avg,
        baseline_sample_count: 40,
      });
    }
  }
  return rows;
}

function seasonRows() {
  // A mature (tier-1) bucket measured at 0 minutes: the raw model serves 0.
  return Array.from({ length: 7 }, (_, d) => ({
    experience_id: EXP,
    season: 3,
    day_of_week: d,
    hour: ZERO_HOUR,
    avg_wait_minutes: 0,
    sample_count: 40,
    avg_crowd_index: null,
  }));
}

function accRow(overrides: Record<string, unknown> = {}) {
  return {
    experience_id: EXP,
    lead_days: 1,
    mae: 10,
    bias: 2,
    sample_count: 40,
    challenger_mae: null,
    challenger_bias: null,
    challenger_sample_count: 0,
    raw_mae: 10,
    raw_bias: 10,
    raw_sample_count: 40,
    ...overrides,
  };
}

/** The prediction-path reads, plus the accuracy read R20 adds. */
function predictionReads(accuracies: () => Promise<unknown[]>) {
  return {
    getParkCrowdIndices: vi.fn().mockResolvedValue([]),
    getParkScheduleSignals: vi.fn().mockResolvedValue([]),
    getComparableCrowdIndices: vi.fn().mockResolvedValue([]),
    getForecastAccuracies: vi.fn().mockResolvedValue([]),
    getRideShapes: vi.fn().mockResolvedValue(shapeRows()),
    getSeasonHours: vi.fn().mockResolvedValue(seasonRows()),
    getExperienceSignals: vi.fn().mockResolvedValue([]),
    getWeatherSensitivities: vi.fn().mockResolvedValue([]),
    getExperienceDailySignals: vi.fn().mockResolvedValue([]),
    getShowTimePatterns: vi.fn().mockResolvedValue([]),
    getWaitForecastAccuracies: vi.fn(accuracies),
  };
}

function makeRepo(accuracies: unknown[] = [accRow()]) {
  return predictionReads(async () => accuracies) as unknown as IntelligenceRepo & {
    getWaitForecastAccuracies: ReturnType<typeof vi.fn>;
  };
}

function makeService(
  repo: IntelligenceRepo,
  opts: { servedParks?: string[]; liveService?: ThemeParksLiveService } = {},
) {
  return createPredictionService({
    repo,
    weatherClient,
    now: () => NOW,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    ...(opts.servedParks ? { waitBiasServedParks: opts.servedParks } : {}),
    ...(opts.liveService ? { liveService: opts.liveService } : {}),
  });
}

function servedByHour(snap: Awaited<ReturnType<ReturnType<typeof makeService>['getDaySnapshot']>>) {
  return Object.fromEntries(snap[EXP]!.waits.map((w) => [w.hour, w.predictedWaitMinutes]));
}

// Feature: crowd-calendar, Property 26: Served wait bias correction is bounded, park-scoped, and leaves non-promoted parks identical
describe('Property 26: served wait bias correction at promoted parks (R20.1-R20.3)', () => {
  it('(a) serves raw - raw_bias (not raw - bias) at a promoted park, and reports the ride as corrected', async () => {
    const repo = makeRepo([accRow({ lead_days: 1, bias: 2, raw_bias: 10, raw_sample_count: 40 })]);
    const out = await makeService(repo, { servedParks: SERVED }).getDaySnapshotWithRaw!([EXP], MK, TOMORROW);

    const served = servedByHour(out.snapshots);
    const raw = out.rawWaits[EXP]!;
    let checked = 0;
    for (let h = 0; h < 24; h++) {
      if (raw[h]! > 0) {
        expect(raw[h]!).toBeGreaterThan(15); // non-vacuous: no floor at 0 in play
        expect(served[h]).toBe(raw[h]! - 10);
        expect(served[h]).not.toBe(raw[h]! - 2);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
    expect(out.correctedExperienceIds.has(EXP)).toBe(true);
    expect(repo.getWaitForecastAccuracies).toHaveBeenCalledWith([EXP]);
  });

  it('(b) keeps a zero-raw hour at 0 even with a negative raw_bias', async () => {
    const repo = makeRepo([accRow({ lead_days: 1, raw_bias: -8 })]);
    const out = await makeService(repo, { servedParks: SERVED }).getDaySnapshotWithRaw!([EXP], MK, TOMORROW);

    expect(out.rawWaits[EXP]![ZERO_HOUR]).toBe(0);
    expect(servedByHour(out.snapshots)[ZERO_HOUR]).toBe(0);
    // A nonzero hour moves up by 8.
    expect(servedByHour(out.snapshots)[13]).toBe(out.rawWaits[EXP]![13]! + 8);
  });

  it('(c) leaves a non-promoted park byte-identical and makes no accuracy read', async () => {
    const promotedRepo = makeRepo();
    const baselineRepo = makeRepo();
    const withList = await makeService(promotedRepo, { servedParks: SERVED }).getDaySnapshot([EXP], 'EPCOT', TOMORROW);
    const without = await makeService(baselineRepo).getDaySnapshot([EXP], 'EPCOT', TOMORROW);

    expect(withList).toEqual(without);
    expect(promotedRepo.getWaitForecastAccuracies).not.toHaveBeenCalled();
    const raw = await makeService(makeRepo(), { servedParks: SERVED }).getDaySnapshotWithRaw!([EXP], 'EPCOT', TOMORROW);
    expect(raw.correctedExperienceIds.size).toBe(0);
  });

  it('serves the raw model at a promoted park when built without a park list (default none)', async () => {
    const repo = makeRepo();
    const out = await makeService(repo).getDaySnapshotWithRaw!([EXP], MK, TOMORROW);
    expect(servedByHour(out.snapshots)[13]).toBe(out.rawWaits[EXP]![13]);
    expect(repo.getWaitForecastAccuracies).not.toHaveBeenCalled();
  });

  it('(d) serves raw when raw_sample_count is below 30, even if the served sample_count is not', async () => {
    const repo = makeRepo([accRow({ lead_days: 1, sample_count: 40, raw_sample_count: 29 })]);
    const out = await makeService(repo, { servedParks: SERVED }).getDaySnapshotWithRaw!([EXP], MK, TOMORROW);

    for (let h = 0; h < 24; h++) {
      expect(servedByHour(out.snapshots)[h]).toBe(out.rawWaits[EXP]![h]);
    }
    expect(out.correctedExperienceIds.has(EXP)).toBe(false);
  });

  it('(e) picks the bias row by the nearest tracked lead (0->1, 5->3, 14->7)', async () => {
    const repo = makeRepo([
      accRow({ lead_days: 1, raw_bias: 4 }),
      accRow({ lead_days: 3, raw_bias: 8 }),
      accRow({ lead_days: 7, raw_bias: 12 }),
    ]);
    const service = makeService(repo, { servedParks: SERVED });

    for (const [date, bias] of [[TODAY, 4], [TOMORROW, 4], [PLUS_5, 8], [PLUS_14, 12]] as const) {
      const out = await service.getDaySnapshotWithRaw!([EXP], MK, date);
      expect(servedByHour(out.snapshots)[13]).toBe(out.rawWaits[EXP]![13]! - bias);
    }
  });

  it('(f) clamps a raw_bias of 50 to 15', async () => {
    const repo = makeRepo([accRow({ lead_days: 1, raw_bias: 50 })]);
    const out = await makeService(repo, { servedParks: SERVED }).getDaySnapshotWithRaw!([EXP], MK, TOMORROW);
    expect(servedByHour(out.snapshots)[13]).toBe(out.rawWaits[EXP]![13]! - 15);
  });

  it('(g) never corrects a same-day live reading; other hours stay corrected', async () => {
    const liveService = {
      getLiveDetail: vi.fn().mockResolvedValue({
        liveDetail: { status: 'Operating', waitMinutes: 55, showtimes: [], operatingHours: [], diningAvailability: [] },
        retrievedAt: NOW.toISOString(),
        stale: false,
      }),
    } as unknown as ThemeParksLiveService;
    const repo = makeRepo([accRow({ lead_days: 1, raw_bias: 10 })]);
    const out = await makeService(repo, { servedParks: SERVED, liveService }).getDaySnapshotWithRaw!([EXP], MK, TODAY);

    const served = servedByHour(out.snapshots);
    expect(served[12]).toBe(55); // current ET hour: the live value, not 45
    expect(served[13]).toBe(out.rawWaits[EXP]![13]! - 10);
  });

  it('(h) serves raw, without throwing, when the accuracy read fails', async () => {
    const repo = predictionReads(async () => {
      throw new Error('db down');
    }) as unknown as IntelligenceRepo;
    const out = await makeService(repo, { servedParks: SERVED }).getDaySnapshotWithRaw!([EXP], MK, TOMORROW);

    expect(servedByHour(out.snapshots)[13]).toBe(out.rawWaits[EXP]![13]);
    expect(out.correctedExperienceIds.size).toBe(0);
  });

  // R21.7: a raw tally measured on the pre-R21 crowd model is never served.
  it('(j) serves raw when the raw tally is from an earlier crowd model, and raw - raw_bias once it is current', async () => {
    const stale = await makeService(
      makeRepo([accRow({ lead_days: 1, raw_bias: 14, raw_sample_count: 300, raw_model_version: 1 })]),
      { servedParks: SERVED },
    ).getDaySnapshotWithRaw!([EXP], MK, TOMORROW);
    for (let h = 0; h < 24; h++) {
      expect(servedByHour(stale.snapshots)[h]).toBe(stale.rawWaits[EXP]![h]);
    }
    expect(stale.correctedExperienceIds.size).toBe(0);

    const current = await makeService(
      makeRepo([accRow({ lead_days: 1, raw_bias: 14, raw_sample_count: 300, raw_model_version: 3 })]),
      { servedParks: SERVED },
    ).getDaySnapshotWithRaw!([EXP], MK, TOMORROW);
    expect(current.rawWaits[EXP]![13]).toBeGreaterThan(15);
    expect(servedByHour(current.snapshots)[13]).toBe(current.rawWaits[EXP]![13]! - 14);
    expect(current.correctedExperienceIds.has(EXP)).toBe(true);
  });

  it('(i) getDaySnapshot returns exactly getDaySnapshotWithRaw().snapshots', async () => {
    const service = makeService(makeRepo(), { servedParks: SERVED });
    const plain = await service.getDaySnapshot([EXP], MK, TOMORROW);
    const withRaw = await service.getDaySnapshotWithRaw!([EXP], MK, TOMORROW);
    expect(plain).toEqual(withRaw.snapshots);
    expect(servedByHour(plain)[13]).toBe(withRaw.rawWaits[EXP]![13]! - 10);
  });
});

// Feature: crowd-calendar, Property 27: The correction's bias is scored on the raw model error, so it cannot cancel itself
describe('Property 27: the served correction is measured on the raw model (R20.4-R20.7)', () => {
  function makeLoopRepo(initialAccuracies: any[]) {
    const state = {
      logs: [] as any[],
      updates: [] as any[],
      accuracies: initialAccuracies.map((a) => ({ ...a })),
      pending: [] as any[],
      archive: [] as any[],
    };
    const repo = {
      ...predictionReads(async () => state.accuracies),
      // Legs unrelated to R18/R20 are no-ops.
      getForecastLogsToReconcile: async () => [],
      upsertForecastAccuracies: async () => {},
      upsertForecastLogs: async () => {},
      getRecentPercentiles: async () => [],
      getExperiencesWithUpstreamIds: async () => [],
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
      // R18 surface.
      getTopExperiencesByBaseline: async () => [{ experience_id: EXP, park: MK, peak_baseline: 70 }],
      upsertWaitForecastLogs: async (rows: any[]) => {
        state.logs.push(...rows.map((r) => ({ ...r })));
      },
      getWaitForecastLogsToReconcile: async () => state.pending,
      getWaitArchiveHours: async () => state.archive,
      updateWaitForecastReconciliation: async (rows: any[]) => {
        state.updates.push(...rows.map((r) => ({ ...r })));
      },
      upsertWaitForecastAccuracies: async (rows: any[]) => {
        state.accuracies = rows.map((r) => ({ ...r }));
      },
    } as any;
    return { repo, state };
  }

  function loop(repo: any) {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const predictionService = createPredictionService({
      repo,
      weatherClient,
      now: () => NOW,
      logger,
      waitBiasServedParks: SERVED,
    });
    return createDerivedStatsService({ repo, predictionService, logger, now: () => NOW });
  }

  it('serves raw - raw_bias, logs both, writes no shadow 3A, and moves only raw_bias toward the raw error', async () => {
    const { repo, state } = makeLoopRepo([
      accRow({ lead_days: 1 }),
      accRow({ lead_days: 3 }),
      accRow({ lead_days: 7 }),
    ]);

    // Run 1: capture at MK (promoted), served bias 2, raw bias 10.
    await loop(repo).runDailyRecompute();
    expect(state.logs).toHaveLength(12); // 3 leads x 4 hours
    for (const r of state.logs) {
      expect(r.raw_predicted_wait_minutes).toBeGreaterThan(15);
      expect(r.predicted_wait_minutes).toBe(r.raw_predicted_wait_minutes - 10);
      expect(r.challenger_wait_minutes).toBeNull();
    }

    // Run 2: score a served 40 / raw 50 row against an observed 38.
    state.pending = [{
      experience_id: EXP,
      date: day('2026-09-18'),
      hour: 13,
      lead_days: 1,
      predicted_wait_minutes: 40,
      raw_predicted_wait_minutes: 50,
      forecasted_at: new Date('2026-09-17T16:00:00Z'),
      challenger_wait_minutes: null,
      observed_wait_minutes: null,
      error: null,
      challenger_error: null,
      raw_error: null,
    }];
    state.archive = [{ experience_id: EXP, date: new Date('2026-09-18'), hour: 13, avg_wait_minutes: 38, sample_count: 5 }];
    await loop(repo).runDailyRecompute();

    expect(state.updates).toHaveLength(1);
    expect(state.updates[0].error).toBeCloseTo(2, 6);
    expect(state.updates[0].raw_error).toBeCloseTo(12, 6);

    const acc = state.accuracies.find((a: any) => a.lead_days === 1);
    const w = 2 / (40 + 2);
    // raw_bias moves from 10 toward the raw error 12; fed the served error (2)
    // it would fall toward 0 and the correction would cancel itself.
    expect(acc.raw_bias).toBeCloseTo(10 + w * (12 - 10), 6);
    expect(acc.raw_bias).toBeGreaterThan(10);
    expect(acc.bias).toBeCloseTo(2 + w * (2 - 2), 6);
    expect(acc.raw_sample_count).toBe(41);
  });
});
