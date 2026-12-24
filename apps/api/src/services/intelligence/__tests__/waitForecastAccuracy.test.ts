/**
 * Feature: crowd-calendar, Property 18 — R18 wait prediction accuracy logging.
 *
 * Until these legs existed, wait-model accuracy was unmeasurable: the only way to
 * learn the error was to reconstruct a holdout by hand from raw samples, which
 * could only ever be retrospective. These tests pin the three behaviors that make
 * the measurement trustworthy rather than merely present:
 *
 *  1. A captured prediction is FROZEN — a later run cannot overwrite it, or
 *     accuracy would be scored against a number nobody was ever shown.
 *  2. Observed values come from `wait_archive`, so scoring survives the 30-day
 *     raw prune.
 *  3. A challenger's error is tallied SEPARATELY and never touches the served
 *     model's summary.
 */
import { describe, expect, it, vi } from 'vitest';
import { createDerivedStatsService } from '../derivedStatsService.js';
import type { PredictionService } from '../predictionService.js';
import { RECENT_AVG_APPLY_EVENT_LIFT } from '../recentAverageChallenger.js';
import { seasonalEventKey } from '../seasonalPrior.js';

const NOW = new Date('2026-08-26T12:00:00Z');
const PARK = 'Magic Kingdom';
const EXP_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const EXP_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

/** Hours the capture leg samples, per the design constants. */
const HOURS = [10, 13, 16, 19];
const LEADS = [7, 3, 1];

interface RepoState {
  waitForecastLogs: any[];
  waitForecastAccuracies: any[];
  reconciliationUpdates: any[];
  archiveHours: any[];
  pendingLogs: any[];
  topExperiences: any[];
  prunedBefore: Date | null;
  /** R23: wait_archive rows `{ experience_id, date: 'YYYY-MM-DD', hour, avg_wait_minutes }`. */
  recentArchive: any[];
  /** R23: park_crowd_index rows `{ park, date: Date, crowd_index, source }`. */
  crowdIndices: any[];
}

function makeRepo(overrides: Partial<RepoState> = {}) {
  const state: RepoState = {
    waitForecastLogs: [],
    waitForecastAccuracies: [],
    reconciliationUpdates: [],
    archiveHours: [],
    pendingLogs: [],
    topExperiences: [{ experience_id: EXP_A, park: PARK, peak_baseline: 60 }],
    prunedBefore: null,
    recentArchive: [],
    crowdIndices: [],
    ...overrides,
  };

  const repo = {
    // Legs unrelated to R18 are all no-ops so the run stays focused.
    getParkCrowdIndices: async () => [],
    getForecastLogsToReconcile: async () => [],
    getForecastAccuracies: async () => [],
    upsertForecastAccuracies: async () => {},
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

    // R18 surface.
    getTopExperiencesByBaseline: vi.fn(async () => state.topExperiences),
    upsertWaitForecastLogs: vi.fn(async (rows: any[]) => {
      state.waitForecastLogs.push(...rows.map((r) => ({ ...r })));
    }),
    getWaitForecastLogsToReconcile: vi.fn(async () => state.pendingLogs),
    getWaitArchiveHours: vi.fn(async () => state.archiveHours),
    updateWaitForecastReconciliation: vi.fn(async (rows: any[]) => {
      state.reconciliationUpdates.push(...rows.map((r) => ({ ...r })));
    }),
    getWaitForecastAccuracies: vi.fn(async () => state.waitForecastAccuracies),
    upsertWaitForecastAccuracies: vi.fn(async (rows: any[]) => {
      state.waitForecastAccuracies = rows.map((r) => ({ ...r }));
    }),
    pruneWaitForecastLog: vi.fn(async (before: Date) => {
      state.prunedBefore = before;
    }),

    // R23 surface: filters exactly as the real SQL does (ids, inclusive date keys, hours / parks).
    getRecentWaitArchive: vi.fn(
      async (ids: string[], fromKey: string, throughKey: string, hours: readonly number[]) =>
        state.recentArchive.filter(
          (r) => ids.includes(r.experience_id) && r.date >= fromKey && r.date <= throughKey && hours.includes(r.hour),
        ),
    ),
    getParkCrowdIndicesForParksAndMonths: vi.fn(async (parks: string[]) =>
      state.crowdIndices.filter((r) => parks.includes(r.park)),
    ),
  } as any;

  return { repo, state };
}

/** A prediction service returning a fixed wait for every hour. */
function makePrediction(waitByExperience: Record<string, number>) {
  return {
    getRawForecast: async () => 1.0,
    getCalibratedForecast: async () => 1.0,
    getDaySnapshot: vi.fn(async (experienceIds: string[]) => {
      const out: Record<string, any> = {};
      for (const id of experienceIds) {
        out[id] = {
          experienceId: id,
          isVirtualQueue: false,
          waits: Array.from({ length: 24 }, (_, hour) => ({
            hour,
            predictedWaitMinutes: waitByExperience[id] ?? 0,
          })),
        };
      }
      return out;
    }),
    getCrowdMultiplier: vi.fn(),
    getCrowdCalendarDay: vi.fn(),
    getWaitInsights: vi.fn(),
  } as unknown as PredictionService;
}

function makeService(repo: any, prediction: PredictionService) {
  return createDerivedStatsService({
    repo,
    predictionService: prediction,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    now: () => NOW,
  });
}

describe('Feature: crowd-calendar — captureWaitForecasts freezes predictions (R18.1, R18.2)', () => {
  it('captures every tracked experience at each lead time and hour', async () => {
    const { repo, state } = makeRepo({
      topExperiences: [
        { experience_id: EXP_A, park: PARK, peak_baseline: 70 },
        { experience_id: EXP_B, park: PARK, peak_baseline: 55 },
      ],
    });
    await makeService(repo, makePrediction({ [EXP_A]: 52, [EXP_B]: 31 })).runDailyRecompute();

    // 2 experiences x 3 leads x 4 hours
    expect(state.waitForecastLogs).toHaveLength(24);
    expect(new Set(state.waitForecastLogs.map((r) => r.hour))).toEqual(new Set(HOURS));
    expect(new Set(state.waitForecastLogs.map((r) => r.lead_days))).toEqual(new Set(LEADS));

    const a = state.waitForecastLogs.filter((r) => r.experience_id === EXP_A);
    expect(a).toHaveLength(12);
    expect(a.every((r) => r.predicted_wait_minutes === 52)).toBe(true);
    // Every row records when it was issued and starts unscored.
    expect(a.every((r) => r.forecasted_at === NOW)).toBe(true);
    expect(a.every((r) => r.observed_wait_minutes === null && r.error === null)).toBe(true);
  });

  it('dates each row by its lead time relative to the WDW calendar day', async () => {
    const { repo, state } = makeRepo();
    await makeService(repo, makePrediction({ [EXP_A]: 40 })).runDailyRecompute();

    const dates = new Set(
      state.waitForecastLogs.map((r) => new Date(r.date).toISOString().split('T')[0]),
    );
    // NOW is 2026-08-26 ET, so leads 7/3/1 target Sep 2, Aug 29, Aug 27.
    expect(dates).toEqual(new Set(['2026-09-02', '2026-08-29', '2026-08-27']));
  });

  it('calls getDaySnapshot once per (park, lead), not once per experience', async () => {
    const { repo } = makeRepo({
      topExperiences: [
        { experience_id: EXP_A, park: PARK, peak_baseline: 70 },
        { experience_id: EXP_B, park: PARK, peak_baseline: 55 },
      ],
    });
    const prediction = makePrediction({ [EXP_A]: 52, [EXP_B]: 31 });
    await makeService(repo, prediction).runDailyRecompute();

    // One park, three leads — batching, so adding rides costs nothing extra.
    expect((prediction.getDaySnapshot as any).mock.calls).toHaveLength(3);
    expect((prediction.getDaySnapshot as any).mock.calls[0]![0]).toEqual([EXP_A, EXP_B]);
  });

  it('leaves the challenger column null when no shadow model is configured (R18.5)', async () => {
    const { repo, state } = makeRepo();
    await makeService(repo, makePrediction({ [EXP_A]: 40 })).runDailyRecompute();

    expect(state.waitForecastLogs.every((r) => r.challenger_wait_minutes === null)).toBe(true);
    expect(state.waitForecastLogs.every((r) => r.challenger_error === null)).toBe(true);
  });

  it('captures nothing when no experience has an established baseline yet', async () => {
    const { repo, state } = makeRepo({ topExperiences: [] });
    await makeService(repo, makePrediction({})).runDailyRecompute();

    expect(state.waitForecastLogs).toHaveLength(0);
    expect(repo.upsertWaitForecastLogs).not.toHaveBeenCalled();
  });

  it('keeps the other parks and leads when one snapshot call fails', async () => {
    const { repo, state } = makeRepo({
      topExperiences: [
        { experience_id: EXP_A, park: PARK, peak_baseline: 70 },
        { experience_id: EXP_B, park: 'EPCOT', peak_baseline: 55 },
      ],
    });
    const prediction = makePrediction({ [EXP_A]: 52, [EXP_B]: 31 });
    let calls = 0;
    (prediction.getDaySnapshot as any).mockImplementation(async (ids: string[]) => {
      calls++;
      if (calls === 1) throw new Error('upstream timeout');
      const out: Record<string, any> = {};
      for (const id of ids) {
        out[id] = {
          experienceId: id,
          waits: Array.from({ length: 24 }, (_, hour) => ({ hour, predictedWaitMinutes: 44 })),
        };
      }
      return out;
    });

    await makeService(repo, prediction).runDailyRecompute();

    // 2 parks x 3 leads = 6 calls, one failed -> 5 x 4 hours = 20 rows.
    expect(state.waitForecastLogs).toHaveLength(20);
  });
});

describe('Feature: crowd-calendar — challenger shadow correction (R18.5 extended, Step 3A)', () => {
  it('challenger equals predicted - bias (clamped/floored) when a scored bias exists at sample_count >= 30', async () => {
    const { repo, state } = makeRepo({
      topExperiences: [{ experience_id: EXP_A, park: PARK, peak_baseline: 70 }],
      waitForecastAccuracies: [
        {
          experience_id: EXP_A,
          lead_days: 1,
          mae: 10,
          bias: 6,
          sample_count: 30,
          challenger_mae: null,
          challenger_bias: null,
          challenger_sample_count: 0,
          raw_mae: 10,
          raw_bias: 6,
          raw_sample_count: 30,
        },
      ],
    });
    await makeService(repo, makePrediction({ [EXP_A]: 50 })).runDailyRecompute();

    const lead1Rows = state.waitForecastLogs.filter(
      (r) => r.experience_id === EXP_A && r.lead_days === 1,
    );
    expect(lead1Rows.length).toBeGreaterThan(0);
    // predicted 50 - clamp(6, +/-15) = 44.
    expect(lead1Rows.every((r) => r.challenger_wait_minutes === 44)).toBe(true);
  });

  it('challenger is null when sample_count is below the 30 threshold', async () => {
    const { repo, state } = makeRepo({
      topExperiences: [{ experience_id: EXP_A, park: PARK, peak_baseline: 70 }],
      waitForecastAccuracies: [
        {
          experience_id: EXP_A,
          lead_days: 1,
          mae: 10,
          bias: 6,
          sample_count: 29,
          challenger_mae: null,
          challenger_bias: null,
          challenger_sample_count: 0,
          raw_mae: 10,
          raw_bias: 6,
          raw_sample_count: 29,
        },
      ],
    });
    await makeService(repo, makePrediction({ [EXP_A]: 50 })).runDailyRecompute();

    const lead1Rows = state.waitForecastLogs.filter(
      (r) => r.experience_id === EXP_A && r.lead_days === 1,
    );
    expect(lead1Rows.length).toBeGreaterThan(0);
    expect(lead1Rows.every((r) => r.challenger_wait_minutes === null)).toBe(true);
  });

  it('challenger is null when no accuracy row exists at all for that key', async () => {
    const { repo, state } = makeRepo({
      topExperiences: [{ experience_id: EXP_A, park: PARK, peak_baseline: 70 }],
      waitForecastAccuracies: [],
    });
    await makeService(repo, makePrediction({ [EXP_A]: 50 })).runDailyRecompute();

    expect(state.waitForecastLogs.length).toBeGreaterThan(0);
    expect(state.waitForecastLogs.every((r) => r.challenger_wait_minutes === null)).toBe(true);
  });

  it('floors the challenger at 0 when the bias exceeds the predicted wait', async () => {
    const { repo, state } = makeRepo({
      topExperiences: [{ experience_id: EXP_A, park: PARK, peak_baseline: 70 }],
      waitForecastAccuracies: [
        {
          experience_id: EXP_A,
          lead_days: 1,
          mae: 10,
          bias: 10,
          sample_count: 30,
          challenger_mae: null,
          challenger_bias: null,
          challenger_sample_count: 0,
          raw_mae: 10,
          raw_bias: 10,
          raw_sample_count: 30,
        },
      ],
    });
    // predicted 5 - clamp(10, +/-15) = -5 -> floored to 0.
    await makeService(repo, makePrediction({ [EXP_A]: 5 })).runDailyRecompute();

    const lead1Rows = state.waitForecastLogs.filter(
      (r) => r.experience_id === EXP_A && r.lead_days === 1,
    );
    expect(lead1Rows.length).toBeGreaterThan(0);
    expect(lead1Rows.every((r) => r.challenger_wait_minutes === 0)).toBe(true);
  });

  it('clamps the challenger correction to the +/-15 min bound', async () => {
    const { repo, state } = makeRepo({
      topExperiences: [{ experience_id: EXP_A, park: PARK, peak_baseline: 70 }],
      waitForecastAccuracies: [
        {
          experience_id: EXP_A,
          lead_days: 1,
          mae: 50,
          bias: 50,
          sample_count: 30,
          challenger_mae: null,
          challenger_bias: null,
          challenger_sample_count: 0,
          raw_mae: 50,
          raw_bias: 50,
          raw_sample_count: 30,
        },
      ],
    });
    // predicted 60 - clamp(50, +/-15) = 60 - 15 = 45, NOT 10.
    await makeService(repo, makePrediction({ [EXP_A]: 60 })).runDailyRecompute();

    const lead1Rows = state.waitForecastLogs.filter(
      (r) => r.experience_id === EXP_A && r.lead_days === 1,
    );
    expect(lead1Rows.length).toBeGreaterThan(0);
    expect(lead1Rows.every((r) => r.challenger_wait_minutes === 45)).toBe(true);
  });

  it('capture logs the served value verbatim; it never applies a correction itself', async () => {
    const withChallenger = makeRepo({
      topExperiences: [{ experience_id: EXP_A, park: PARK, peak_baseline: 70 }],
      waitForecastAccuracies: [
        {
          experience_id: EXP_A,
          lead_days: 1,
          mae: 10,
          bias: 6,
          sample_count: 30,
          challenger_mae: null,
          challenger_bias: null,
          challenger_sample_count: 0,
          raw_mae: 10,
          raw_bias: 6,
          raw_sample_count: 30,
        },
      ],
    });
    await makeService(withChallenger.repo, makePrediction({ [EXP_A]: 50 })).runDailyRecompute();

    const withoutChallenger = makeRepo({
      topExperiences: [{ experience_id: EXP_A, park: PARK, peak_baseline: 70 }],
      waitForecastAccuracies: [],
    });
    await makeService(withoutChallenger.repo, makePrediction({ [EXP_A]: 50 })).runDailyRecompute();

    const servedWith = withChallenger.state.waitForecastLogs
      .filter((r) => r.lead_days === 1)
      .map((r) => r.predicted_wait_minutes);
    const servedWithout = withoutChallenger.state.waitForecastLogs
      .filter((r) => r.lead_days === 1)
      .map((r) => r.predicted_wait_minutes);

    // Same predicted wait regardless of whether a challenger was computed —
    // the prediction service's served predictedWaitMinutes feeds this column
    // directly; capture never applies the bias correction itself (R20: only
    // predictionService does, at promoted parks).
    expect(servedWith).toEqual(servedWithout);
    expect(servedWith.every((v) => v === 50)).toBe(true);
  });

  it('non-vacuity: challenger differs from the served prediction when a real bias exists', async () => {
    const { repo, state } = makeRepo({
      topExperiences: [{ experience_id: EXP_A, park: PARK, peak_baseline: 70 }],
      waitForecastAccuracies: [
        {
          experience_id: EXP_A,
          lead_days: 1,
          mae: 10,
          bias: 6,
          sample_count: 30,
          challenger_mae: null,
          challenger_bias: null,
          challenger_sample_count: 0,
          raw_mae: 10,
          raw_bias: 6,
          raw_sample_count: 30,
        },
      ],
    });
    await makeService(repo, makePrediction({ [EXP_A]: 50 })).runDailyRecompute();

    const lead1Row = state.waitForecastLogs.find(
      (r) => r.experience_id === EXP_A && r.lead_days === 1,
    );
    expect(lead1Row).toBeDefined();
    expect(lead1Row!.challenger_wait_minutes).not.toBeNull();
    expect(lead1Row!.challenger_wait_minutes).not.toBe(lead1Row!.predicted_wait_minutes);
  });
});

describe('Feature: crowd-calendar — R7.8 second challenger variant (Step 4, MK/AK only, mutually exclusive with 3A)', () => {
  it('populates the crowd-bias challenger for MK when no 3A challenger was set and a scored crowd bias exists', async () => {
    const { repo, state } = makeRepo({
      topExperiences: [{ experience_id: EXP_A, park: PARK /* Magic Kingdom */, peak_baseline: 70 }],
      waitForecastAccuracies: [],
    });
    repo.getForecastAccuracies = vi.fn(async (park: string) =>
      park === PARK
        ? [{ park: PARK, lead_days: 1, mae: 0.2, bias: 0.1, sample_count: 50 }]
        : [],
    );
    await makeService(repo, makePrediction({ [EXP_A]: 50 })).runDailyRecompute();

    const lead1Rows = state.waitForecastLogs.filter(
      (r) => r.experience_id === EXP_A && r.lead_days === 1,
    );
    expect(lead1Rows.length).toBeGreaterThan(0);
    // 50 * clamp(1 - 0.1) = 50 * 0.9 = 45.
    expect(lead1Rows.every((r) => r.challenger_wait_minutes === 45)).toBe(true);
  });

  it('never populates the crowd-bias challenger for EPCOT or Hollywood Studios', async () => {
    const { repo, state } = makeRepo({
      topExperiences: [
        { experience_id: EXP_A, park: 'EPCOT', peak_baseline: 70 },
        { experience_id: EXP_B, park: 'Hollywood Studios', peak_baseline: 55 },
      ],
      waitForecastAccuracies: [],
    });
    repo.getForecastAccuracies = vi.fn(async () => [
      { park: 'EPCOT', lead_days: 1, mae: 0.2, bias: 0.1, sample_count: 50 },
      { park: 'Hollywood Studios', lead_days: 1, mae: 0.2, bias: 0.1, sample_count: 50 },
    ]);
    await makeService(repo, makePrediction({ [EXP_A]: 50, [EXP_B]: 40 })).runDailyRecompute();

    expect(state.waitForecastLogs.every((r) => r.challenger_wait_minutes === null)).toBe(true);
  });

  it('never overwrites an existing 3A challenger value with the crowd-bias variant', async () => {
    const { repo, state } = makeRepo({
      topExperiences: [{ experience_id: EXP_A, park: PARK /* Magic Kingdom */, peak_baseline: 70 }],
      waitForecastAccuracies: [
        {
          experience_id: EXP_A,
          lead_days: 1,
          mae: 10,
          bias: 6,
          sample_count: 30,
          challenger_mae: null,
          challenger_bias: null,
          challenger_sample_count: 0,
          raw_mae: 10,
          raw_bias: 6,
          raw_sample_count: 30,
        },
      ],
    });
    repo.getForecastAccuracies = vi.fn(async () => [
      { park: PARK, lead_days: 1, mae: 0.2, bias: 0.1, sample_count: 50 },
    ]);
    await makeService(repo, makePrediction({ [EXP_A]: 50 })).runDailyRecompute();

    const lead1Rows = state.waitForecastLogs.filter(
      (r) => r.experience_id === EXP_A && r.lead_days === 1,
    );
    expect(lead1Rows.length).toBeGreaterThan(0);
    // 3A's value (50 - 6 = 44), NOT the crowd-bias variant (45).
    expect(lead1Rows.every((r) => r.challenger_wait_minutes === 44)).toBe(true);
  });
});

/** An accuracy row with independent served and raw tallies (R20). */
function accRow(overrides: Record<string, unknown> = {}) {
  return {
    experience_id: EXP_A,
    lead_days: 1,
    mae: 10,
    bias: 2,
    sample_count: 40,
    challenger_mae: null,
    challenger_bias: null,
    challenger_sample_count: 0,
    raw_mae: 10,
    raw_bias: 6,
    raw_sample_count: 30,
    ...overrides,
  };
}

/**
 * A prediction service exposing `getDaySnapshotWithRaw`, as the real one does:
 * `served` is what users see, `raw` the uncorrected model, `corrected` the
 * experiences whose served value had the R20 correction applied.
 */
function makePredictionWithRaw(
  served: Record<string, number>,
  raw: Record<string, number>,
  corrected: string[],
) {
  const snapshots = (ids: string[]) => {
    const out: Record<string, any> = {};
    for (const id of ids) {
      out[id] = {
        experienceId: id,
        isVirtualQueue: false,
        waits: Array.from({ length: 24 }, (_, hour) => ({ hour, predictedWaitMinutes: served[id] ?? 0 })),
      };
    }
    return out;
  };
  return {
    getRawForecast: async () => 1.0,
    getCalibratedForecast: async () => 1.0,
    getDaySnapshot: vi.fn(async (ids: string[]) => snapshots(ids)),
    getDaySnapshotWithRaw: vi.fn(async (ids: string[]) => {
      const rawWaits: Record<string, Record<number, number>> = {};
      for (const id of ids) {
        rawWaits[id] = Object.fromEntries(Array.from({ length: 24 }, (_, h) => [h, raw[id] ?? 0]));
      }
      return {
        snapshots: snapshots(ids),
        rawWaits,
        correctedExperienceIds: new Set(corrected.filter((id) => ids.includes(id))),
      };
    }),
    getCrowdMultiplier: vi.fn(),
    getCrowdCalendarDay: vi.fn(),
    getWaitInsights: vi.fn(),
  } as unknown as PredictionService;
}

describe('Feature: crowd-calendar — capture freezes the raw model beside the served value (R20.4, R20.6, R20.7)', () => {
  it('writes raw_predicted_wait_minutes equal to predicted on every row when nothing is corrected', async () => {
    const { repo, state } = makeRepo({
      topExperiences: [
        { experience_id: EXP_A, park: PARK, peak_baseline: 70 },
        { experience_id: EXP_B, park: 'EPCOT', peak_baseline: 55 },
      ],
    });
    await makeService(repo, makePrediction({ [EXP_A]: 52, [EXP_B]: 31 })).runDailyRecompute();

    expect(state.waitForecastLogs).toHaveLength(24);
    expect(
      state.waitForecastLogs.every((r) => r.raw_predicted_wait_minutes === r.predicted_wait_minutes),
    ).toBe(true);
    expect(state.waitForecastLogs.every((r) => r.raw_error === null)).toBe(true);
  });

  it('the shadow 3A challenger subtracts raw_bias, not the served bias', async () => {
    const { repo, state } = makeRepo({
      waitForecastAccuracies: [accRow({ bias: 2, raw_bias: 6, raw_sample_count: 30 })],
    });
    await makeService(repo, makePrediction({ [EXP_A]: 50 })).runDailyRecompute();

    const lead1 = state.waitForecastLogs.filter((r) => r.lead_days === 1);
    expect(lead1.length).toBe(4);
    // 50 - raw_bias 6 = 44. Reading `bias` (2) would give 48.
    expect(lead1.every((r) => r.challenger_wait_minutes === 44)).toBe(true);
  });

  it('gates 3A on raw_sample_count, not the served sample_count', async () => {
    const { repo, state } = makeRepo({
      waitForecastAccuracies: [accRow({ sample_count: 40, raw_sample_count: 29 })],
    });
    await makeService(repo, makePrediction({ [EXP_A]: 50 })).runDailyRecompute();

    const lead1 = state.waitForecastLogs.filter((r) => r.lead_days === 1);
    expect(lead1.length).toBe(4);
    expect(lead1.every((r) => r.challenger_wait_minutes === null)).toBe(true);
  });

  it('at a promoted park logs served and raw separately and writes no shadow 3A', async () => {
    const { repo, state } = makeRepo({
      waitForecastAccuracies: [accRow({ raw_bias: 6, raw_sample_count: 30 })],
    });
    await makeService(repo, makePredictionWithRaw({ [EXP_A]: 44 }, { [EXP_A]: 50 }, [EXP_A]))
      .runDailyRecompute();

    expect(state.waitForecastLogs).toHaveLength(12);
    expect(state.waitForecastLogs.every((r) => r.predicted_wait_minutes === 44)).toBe(true);
    expect(state.waitForecastLogs.every((r) => r.raw_predicted_wait_minutes === 50)).toBe(true);
    const lead1 = state.waitForecastLogs.filter((r) => r.lead_days === 1);
    expect(lead1.every((r) => r.challenger_wait_minutes === null)).toBe(true);
  });

  it('does not fire Step 4 where 3A is eligible, even though 3A is served and its shadow is absent', async () => {
    const { repo, state } = makeRepo({
      waitForecastAccuracies: [accRow({ lead_days: 1, raw_bias: 6, raw_sample_count: 30 })],
    });
    repo.getForecastAccuracies = vi.fn(async (park: string) =>
      park === PARK ? [{ park: PARK, lead_days: 1, mae: 0.2, bias: 0.1, sample_count: 50 }] : [],
    );
    await makeService(repo, makePredictionWithRaw({ [EXP_A]: 44 }, { [EXP_A]: 50 }, [EXP_A]))
      .runDailyRecompute();

    const lead1 = state.waitForecastLogs.filter((r) => r.lead_days === 1);
    expect(lead1.length).toBe(4);
    // Neither the 3A shadow (served instead) nor Step 4 (3A is eligible), so
    // Step 4 cannot wake up on promoted rows. Step 4 still fires on rows with
    // no 3A row; the MK Step 4 test above pins that.
    expect(lead1.every((r) => r.challenger_wait_minutes === null)).toBe(true);
  });

  it('keeps the shadow 3A, from raw_bias, at a non-promoted park in the same run', async () => {
    const { repo, state } = makeRepo({
      topExperiences: [
        { experience_id: EXP_A, park: PARK, peak_baseline: 70 },
        { experience_id: EXP_B, park: 'EPCOT', peak_baseline: 55 },
      ],
      waitForecastAccuracies: [
        accRow({ experience_id: EXP_A, raw_bias: 6, raw_sample_count: 30 }),
        accRow({ experience_id: EXP_B, bias: 1, raw_bias: 5, raw_sample_count: 30 }),
      ],
    });
    await makeService(
      repo,
      makePredictionWithRaw({ [EXP_A]: 44, [EXP_B]: 40 }, { [EXP_A]: 50, [EXP_B]: 40 }, [EXP_A]),
    ).runDailyRecompute();

    const epcotLead1 = state.waitForecastLogs.filter((r) => r.experience_id === EXP_B && r.lead_days === 1);
    expect(epcotLead1.length).toBe(4);
    expect(epcotLead1.every((r) => r.predicted_wait_minutes === 40)).toBe(true);
    expect(epcotLead1.every((r) => r.raw_predicted_wait_minutes === 40)).toBe(true);
    // 40 - raw_bias 5 = 35.
    expect(epcotLead1.every((r) => r.challenger_wait_minutes === 35)).toBe(true);
    const mkLead1 = state.waitForecastLogs.filter((r) => r.experience_id === EXP_A && r.lead_days === 1);
    expect(mkLead1.every((r) => r.challenger_wait_minutes === null)).toBe(true);
  });
});

describe('Feature: crowd-calendar — reconcileWaitForecasts scores against the archive (R18.3, R18.4)', () => {
  function pendingLog(overrides: Record<string, unknown> = {}) {
    return {
      experience_id: EXP_A,
      date: new Date('2026-08-25T12:00:00-04:00'),
      hour: 13,
      lead_days: 1,
      predicted_wait_minutes: 50,
      forecasted_at: new Date('2026-08-24T12:00:00Z'),
      challenger_wait_minutes: null,
      observed_wait_minutes: null,
      error: null,
      challenger_error: null,
      ...overrides,
    };
  }

  function archiveHour(avg: number, overrides: Record<string, unknown> = {}) {
    return {
      experience_id: EXP_A,
      date: new Date('2026-08-25'),
      hour: 13,
      avg_wait_minutes: avg,
      sample_count: 5,
      ...overrides,
    };
  }

  it('records signed error as predicted minus observed', async () => {
    const { repo, state } = makeRepo({
      pendingLogs: [pendingLog({ predicted_wait_minutes: 50 })],
      archiveHours: [archiveHour(38)],
    });
    await makeService(repo, makePrediction({ [EXP_A]: 40 })).runDailyRecompute();

    expect(state.reconciliationUpdates).toHaveLength(1);
    expect(state.reconciliationUpdates[0]!.observed_wait_minutes).toBe(38);
    // Over-predicted by 12 minutes.
    expect(state.reconciliationUpdates[0]!.error).toBeCloseTo(12, 6);
  });

  it('records a negative error when the model under-predicted', async () => {
    const { repo, state } = makeRepo({
      pendingLogs: [pendingLog({ predicted_wait_minutes: 30 })],
      archiveHours: [archiveHour(45)],
    });
    await makeService(repo, makePrediction({ [EXP_A]: 40 })).runDailyRecompute();

    expect(state.reconciliationUpdates[0]!.error).toBeCloseTo(-15, 6);
  });

  it('seeds the accuracy summary from the first scored prediction', async () => {
    const { repo, state } = makeRepo({
      pendingLogs: [pendingLog({ predicted_wait_minutes: 50 })],
      archiveHours: [archiveHour(38)],
    });
    await makeService(repo, makePrediction({ [EXP_A]: 40 })).runDailyRecompute();

    const acc = state.waitForecastAccuracies.find(
      (a) => a.experience_id === EXP_A && a.lead_days === 1,
    );
    expect(acc).toBeDefined();
    expect(acc.mae).toBeCloseTo(12, 6);
    expect(acc.bias).toBeCloseTo(12, 6);
    expect(acc.sample_count).toBe(1);
  });

  it('EMAs an existing accuracy summary rather than replacing it', async () => {
    const { repo, state } = makeRepo({
      pendingLogs: [pendingLog({ predicted_wait_minutes: 50 })],
      archiveHours: [archiveHour(38)],
      waitForecastAccuracies: [
        {
          experience_id: EXP_A,
          lead_days: 1,
          mae: 4,
          bias: 0,
          sample_count: 10,
          challenger_mae: null,
          challenger_bias: null,
          challenger_sample_count: 0,
          raw_mae: 4,
          raw_bias: 0,
          raw_sample_count: 10,
        },
      ],
    });
    await makeService(repo, makePrediction({ [EXP_A]: 40 })).runDailyRecompute();

    const acc = state.waitForecastAccuracies.find((a) => a.lead_days === 1);
    const weight = 2 / (10 + 2);
    expect(acc.mae).toBeCloseTo(4 + weight * (12 - 4), 6);
    expect(acc.bias).toBeCloseTo(0 + weight * (12 - 0), 6);
    expect(acc.sample_count).toBe(11);
  });

  it('leaves a prediction unreconciled when the ride has no observed hour', async () => {
    // A closed ride is not a 0-minute wait; scoring it as one would bias the
    // summary downward.
    const { repo, state } = makeRepo({
      pendingLogs: [pendingLog()],
      archiveHours: [],
    });
    await makeService(repo, makePrediction({ [EXP_A]: 40 })).runDailyRecompute();

    expect(state.reconciliationUpdates).toHaveLength(0);
    expect(repo.updateWaitForecastReconciliation).toHaveBeenCalledWith([]);
  });

  it('matches on experience, date AND hour, not just the experience', async () => {
    const { repo, state } = makeRepo({
      pendingLogs: [pendingLog({ hour: 13, predicted_wait_minutes: 50 })],
      archiveHours: [
        archiveHour(10, { hour: 10 }),
        archiveHour(38, { hour: 13 }),
        archiveHour(90, { hour: 16 }),
      ],
    });
    await makeService(repo, makePrediction({ [EXP_A]: 40 })).runDailyRecompute();

    expect(state.reconciliationUpdates).toHaveLength(1);
    expect(state.reconciliationUpdates[0]!.observed_wait_minutes).toBe(38);
  });

  it('only asks for whole elapsed days', async () => {
    const { repo } = makeRepo({ pendingLogs: [], archiveHours: [] });
    await makeService(repo, makePrediction({ [EXP_A]: 40 })).runDailyRecompute();

    const askedFor = repo.getWaitForecastLogsToReconcile.mock.calls[0]![0] as Date;
    // NOW is 2026-08-26 ET, so the last fully elapsed day is the 25th.
    expect(askedFor.toISOString().split('T')[0]).toBe('2026-08-25');
  });

  describe('challenger isolation (R18.5, R18.6)', () => {
    it('tallies challenger error separately from the served model', async () => {
      const { repo, state } = makeRepo({
        pendingLogs: [
          pendingLog({ predicted_wait_minutes: 50, challenger_wait_minutes: 40 }),
        ],
        archiveHours: [archiveHour(38)],
      });
      await makeService(repo, makePrediction({ [EXP_A]: 40 })).runDailyRecompute();

      const update = state.reconciliationUpdates[0]!;
      expect(update.error).toBeCloseTo(12, 6);       // served: 50 - 38
      expect(update.challenger_error).toBeCloseTo(2, 6); // challenger: 40 - 38

      const acc = state.waitForecastAccuracies.find((a) => a.lead_days === 1);
      // The served summary is untouched by the challenger's better score.
      expect(acc.mae).toBeCloseTo(12, 6);
      expect(acc.sample_count).toBe(1);
      // The challenger's own tally records its own error.
      expect(acc.challenger_mae).toBeCloseTo(2, 6);
      expect(acc.challenger_bias).toBeCloseTo(2, 6);
      expect(acc.challenger_sample_count).toBe(1);
    });

    it('leaves the challenger tally empty when no challenger prediction exists', async () => {
      const { repo, state } = makeRepo({
        pendingLogs: [pendingLog({ predicted_wait_minutes: 50 })],
        archiveHours: [archiveHour(38)],
      });
      await makeService(repo, makePrediction({ [EXP_A]: 40 })).runDailyRecompute();

      const acc = state.waitForecastAccuracies.find((a) => a.lead_days === 1);
      expect(acc.challenger_mae).toBeNull();
      expect(acc.challenger_bias).toBeNull();
      expect(acc.challenger_sample_count).toBe(0);
      expect(state.reconciliationUpdates[0]!.challenger_error).toBeNull();
    });
  });

  describe('raw model scoring (R20.5, R20.6)', () => {
    it('writes raw_error and feeds the raw tally from it, not from the served error', async () => {
      const { repo, state } = makeRepo({
        pendingLogs: [pendingLog({ predicted_wait_minutes: 44, raw_predicted_wait_minutes: 50 })],
        archiveHours: [archiveHour(38)],
      });
      await makeService(repo, makePrediction({ [EXP_A]: 40 })).runDailyRecompute();

      const update = state.reconciliationUpdates[0]!;
      expect(update.error).toBeCloseTo(6, 6);      // served 44 - 38
      expect(update.raw_error).toBeCloseTo(12, 6); // raw 50 - 38

      const acc = state.waitForecastAccuracies.find((a) => a.lead_days === 1);
      expect(acc.bias).toBeCloseTo(6, 6);
      expect(acc.sample_count).toBe(1);
      // Fed the served error, this would be 6 and the correction would decay.
      expect(acc.raw_bias).toBeCloseTo(12, 6);
      expect(acc.raw_mae).toBeCloseTo(12, 6);
      expect(acc.raw_sample_count).toBe(1);
    });

    it('EMAs the raw tally with its own sample count', async () => {
      const { repo, state } = makeRepo({
        pendingLogs: [pendingLog({ predicted_wait_minutes: 44, raw_predicted_wait_minutes: 50 })],
        archiveHours: [archiveHour(38)],
        waitForecastAccuracies: [accRow({ mae: 3, bias: 1, sample_count: 40, raw_mae: 8, raw_bias: 8, raw_sample_count: 10 })],
      });
      await makeService(repo, makePrediction({ [EXP_A]: 40 })).runDailyRecompute();

      const acc = state.waitForecastAccuracies.find((a) => a.lead_days === 1);
      const served = 2 / (40 + 2);
      const raw = 2 / (10 + 2);
      expect(acc.bias).toBeCloseTo(1 + served * (6 - 1), 6);
      expect(acc.sample_count).toBe(41);
      expect(acc.raw_bias).toBeCloseTo(8 + raw * (12 - 8), 6);
      expect(acc.raw_sample_count).toBe(11);
    });

    it('falls back to the served prediction for a legacy row with no raw value', async () => {
      const { repo, state } = makeRepo({
        pendingLogs: [pendingLog({ predicted_wait_minutes: 50, raw_predicted_wait_minutes: null })],
        archiveHours: [archiveHour(38)],
      });
      await makeService(repo, makePrediction({ [EXP_A]: 40 })).runDailyRecompute();

      const update = state.reconciliationUpdates[0]!;
      expect(update.raw_error).toBeCloseTo(12, 6);
      expect(update.raw_error).toBe(update.error);
    });
  });
});

describe('Feature: crowd-calendar — bias tallies are gated on the crowd model version (R21.6-R21.8)', () => {
  /** The MK tally production has at deploy: measured on the inflated pre-R21 model. */
  const STALE_RAW = { raw_mae: 16, raw_bias: 14, raw_sample_count: 300, raw_model_version: 1 };

  function v1Log(overrides: Record<string, unknown> = {}) {
    return {
      experience_id: EXP_A,
      date: new Date('2026-08-25T12:00:00-04:00'),
      hour: 13,
      lead_days: 1,
      predicted_wait_minutes: 66,
      raw_predicted_wait_minutes: 66,
      forecasted_at: new Date('2026-08-24T12:00:00Z'),
      challenger_wait_minutes: null,
      observed_wait_minutes: null,
      error: null,
      challenger_error: null,
      raw_error: null,
      model_version: 1,
      ...overrides,
    };
  }
  const archive = (avg: number, hour = 13) => ({
    experience_id: EXP_A,
    date: new Date('2026-08-25'),
    hour,
    avg_wait_minutes: avg,
    sample_count: 5,
  });

  it('stamps every captured wait row with the running model version', async () => {
    const { repo, state } = makeRepo();
    await makeService(repo, makePrediction({ [EXP_A]: 50 })).runDailyRecompute();

    expect(state.waitForecastLogs).toHaveLength(12);
    expect(state.waitForecastLogs.every((r) => r.model_version === 3)).toBe(true);
  });

  it('a stale raw tally writes no shadow 3A and is 3A-ineligible, so Step 4 may fire', async () => {
    const { repo, state } = makeRepo({
      waitForecastAccuracies: [accRow({ lead_days: 1, ...STALE_RAW })],
    });
    repo.getForecastAccuracies = vi.fn(async (park: string) =>
      park === PARK ? [{ park: PARK, lead_days: 1, mae: 0.2, bias: 0.1, sample_count: 50, model_version: 3 }] : [],
    );
    await makeService(repo, makePrediction({ [EXP_A]: 50 })).runDailyRecompute();

    const lead1 = state.waitForecastLogs.filter((r) => r.lead_days === 1);
    expect(lead1).toHaveLength(4);
    // Step 4 (50 * 0.9 = 45), not the stale shadow 3A (50 - 14 = 36).
    expect(lead1.every((r) => r.challenger_wait_minutes === 45)).toBe(true);
  });

  it('the same tally at the running version still drives the shadow 3A', async () => {
    const { repo, state } = makeRepo({
      waitForecastAccuracies: [accRow({ lead_days: 1, ...STALE_RAW, raw_model_version: 3 })],
    });
    await makeService(repo, makePrediction({ [EXP_A]: 50 })).runDailyRecompute();

    const lead1 = state.waitForecastLogs.filter((r) => r.lead_days === 1);
    expect(lead1.every((r) => r.challenger_wait_minutes === 36)).toBe(true);
  });

  it('Step 4 ignores a crowd tally measured on an earlier model', async () => {
    const { repo, state } = makeRepo({ waitForecastAccuracies: [] });
    repo.getForecastAccuracies = vi.fn(async (park: string) =>
      park === PARK ? [{ park: PARK, lead_days: 1, mae: 0.3, bias: 0.25, sample_count: 130, model_version: 1 }] : [],
    );
    await makeService(repo, makePrediction({ [EXP_A]: 50 })).runDailyRecompute();

    expect(state.waitForecastLogs).toHaveLength(12);
    expect(state.waitForecastLogs.every((r) => r.challenger_wait_minutes === null)).toBe(true);
  });

  it('reconcile scores an old-version row into the served tally but never into the raw tally', async () => {
    const { repo, state } = makeRepo({
      pendingLogs: [v1Log({ predicted_wait_minutes: 66, raw_predicted_wait_minutes: 66 })],
      archiveHours: [archive(52)],
      waitForecastAccuracies: [accRow({ lead_days: 1, mae: 3, bias: 1, sample_count: 40, ...STALE_RAW })],
    });
    await makeService(repo, makePrediction({ [EXP_A]: 40 })).runDailyRecompute();

    expect(state.reconciliationUpdates).toHaveLength(1);
    expect(state.reconciliationUpdates[0]!.error).toBeCloseTo(14, 6);
    expect(state.reconciliationUpdates[0]!.raw_error).toBeCloseTo(14, 6);

    const acc = state.waitForecastAccuracies.find((a) => a.lead_days === 1);
    const w = 2 / (40 + 2);
    expect(acc.bias).toBeCloseTo(1 + w * (14 - 1), 6);
    expect(acc.sample_count).toBe(41);
    expect(acc.raw_bias).toBe(14);
    expect(acc.raw_mae).toBe(16);
    expect(acc.raw_sample_count).toBe(300);
    expect(acc.raw_model_version).toBe(1);
  });

  it('the first current-version row restarts a stale raw tally from zero', async () => {
    const { repo, state } = makeRepo({
      pendingLogs: [v1Log({ predicted_wait_minutes: 53, raw_predicted_wait_minutes: 53, model_version: 3 })],
      archiveHours: [archive(52)],
      waitForecastAccuracies: [accRow({ lead_days: 1, ...STALE_RAW })],
    });
    await makeService(repo, makePrediction({ [EXP_A]: 40 })).runDailyRecompute();

    const acc = state.waitForecastAccuracies.find((a) => a.lead_days === 1);
    expect(acc.raw_sample_count).toBe(1);
    expect(acc.raw_bias).toBeCloseTo(1, 6); // 53 - 52, not an EMA step from 14
    expect(acc.raw_mae).toBeCloseTo(1, 6);
    expect(acc.raw_model_version).toBe(3);
  });

  it('a brand-new accuracy row starts at the running version', async () => {
    const { repo, state } = makeRepo({
      pendingLogs: [v1Log({ model_version: 3 })],
      archiveHours: [archive(52)],
    });
    await makeService(repo, makePrediction({ [EXP_A]: 40 })).runDailyRecompute();

    const acc = state.waitForecastAccuracies.find((a) => a.lead_days === 1);
    expect(acc.raw_model_version).toBe(3);
    expect(acc.raw_sample_count).toBe(1);
  });
});

describe('Feature: crowd-calendar — pruneWaitForecastLog keeps the log bounded (R18.7)', () => {
  it('prunes at the documented retention window', async () => {
    const { repo, state } = makeRepo();
    await makeService(repo, makePrediction({ [EXP_A]: 40 })).runDailyRecompute();

    expect(state.prunedBefore).not.toBeNull();
    const expected = new Date(NOW.getTime() - 180 * 86400000);
    expect(state.prunedBefore!.getTime()).toBe(expected.getTime());
  });
});

// ---------------------------------------------------------------------------
// R23: recent-average event-adjusted shadow challenger.
// Feature: crowd-calendar, Property 36: the recent-average challenger is frozen,
// scored in its own tally, and never changes served values or existing challengers.
// ---------------------------------------------------------------------------

/** Monday 2026-11-23, noon ET: leads 1/3/7 target Tue Nov 24, Thu Nov 26 (Thanksgiving), Mon Nov 30. */
const NOW_R23 = new Date('2026-11-23T17:00:00Z');
const EXP_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const EXP_D = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const FOUR_PARKS = [
  { experience_id: EXP_A, park: 'Magic Kingdom', peak_baseline: 80 },
  { experience_id: EXP_B, park: 'EPCOT', peak_baseline: 70 },
  { experience_id: EXP_C, park: 'Hollywood Studios', peak_baseline: 65 },
  { experience_id: EXP_D, park: 'Animal Kingdom', peak_baseline: 60 },
];
const BASE_BY_EXP: Record<string, number> = { [EXP_A]: 30, [EXP_B]: 40, [EXP_C]: 50, [EXP_D]: 60 };

const DAY = 86_400_000;
const keyOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const msOf = (key: string) => Date.parse(`${key}T00:00:00Z`);
const weekday = (key: string) => new Date(msOf(key)).getUTCDay();

/**
 * Every day 2026-09-01..2026-11-23 (inclusive of today, which the read must exclude),
 * every sampled hour: value = base(ride) + hour + 2 * weekday. Same-weekday means are
 * therefore exactly base + hour + 2 * weekday(target), so a value proves the row read
 * its own ride, its own hour, and the target's weekday.
 */
function weekdayArchive(): any[] {
  const out: any[] = [];
  for (let ms = msOf('2026-09-01'); ms <= msOf('2026-11-23'); ms += DAY) {
    const date = keyOf(ms);
    for (const exp of Object.keys(BASE_BY_EXP)) {
      for (const hour of HOURS) {
        out.push({ experience_id: exp, date, hour, avg_wait_minutes: BASE_BY_EXP[exp]! + hour + 2 * weekday(date) });
      }
    }
  }
  return out;
}

/** Seed `park_crowd_index` rows where every Thanksgiving-window day sits at 1.2x its ordinary neighbours (1.0). */
function thanksgivingSeed(park: string): any[] {
  const out: any[] = [];
  for (let ms = msOf('2024-09-01'); ms <= msOf('2025-12-31'); ms += DAY) {
    const date = keyOf(ms);
    out.push({
      park,
      date: new Date(`${date}T00:00:00Z`),
      crowd_index: seasonalEventKey(date) === 'thanksgiving' ? 1.2 : 1.0,
      daily_avg_wait: 30,
      sample_count: 100,
      source: 'seed',
    });
  }
  return out;
}

function makeR23Service(repo: any, prediction: PredictionService) {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const service = createDerivedStatsService({ repo, predictionService: prediction, logger, now: () => NOW_R23 });
  return { service, logger };
}

const targetKey = (row: any) => new Date(row.date).toISOString().split('T')[0]!;

describe('Feature: crowd-calendar — R23 recent-average challenger capture (shadow, all four parks)', () => {
  it('(a) writes the hand-computed same-weekday mean on every row at all four parks', async () => {
    const { repo, state } = makeRepo({ topExperiences: FOUR_PARKS, recentArchive: weekdayArchive() });
    const prediction = makePrediction({ [EXP_A]: 50, [EXP_B]: 40, [EXP_C]: 45, [EXP_D]: 35 });
    await makeR23Service(repo, prediction).service.runDailyRecompute();

    // 4 rides x 3 leads x 4 hours.
    expect(state.waitForecastLogs).toHaveLength(48);
    expect(new Set(state.waitForecastLogs.map((r) => r.experience_id))).toEqual(new Set(Object.keys(BASE_BY_EXP)));
    for (const row of state.waitForecastLogs) {
      const expected = BASE_BY_EXP[row.experience_id]! + row.hour + 2 * weekday(targetKey(row));
      expect(row.recent_avg_wait_minutes).toBeCloseTo(expected, 6);
    }
    // Spot-check one by hand: EPCOT, Thu Nov 26, 13:00 -> 40 + 13 + 2*4 = 61.
    const epcot = state.waitForecastLogs.find(
      (r) => r.experience_id === EXP_B && r.lead_days === 3 && r.hour === 13,
    );
    expect(targetKey(epcot)).toBe('2026-11-26');
    expect(epcot.recent_avg_wait_minutes).toBeCloseTo(61, 6);
  });

  it('(b) served, raw, shared challenger and model_version are identical with and without the R23 inputs', async () => {
    const setup = () => {
      const made = makeRepo({
        topExperiences: FOUR_PARKS,
        recentArchive: weekdayArchive(),
        crowdIndices: [...thanksgivingSeed('Magic Kingdom'), ...thanksgivingSeed('Hollywood Studios')],
        waitForecastAccuracies: [
          // EPCOT: shadow 3A eligible (40 - raw_bias 5 = 35).
          accRow({ experience_id: EXP_B, lead_days: 1, raw_bias: 5, raw_sample_count: 30, raw_model_version: 3 }),
          // HS: 3A eligible AND served (corrected below), so no shadow 3A.
          accRow({ experience_id: EXP_C, lead_days: 1, raw_bias: 6, raw_sample_count: 30, raw_model_version: 3 }),
        ],
      });
      // MK: Step 4 fires (50 * 0.9 = 45) where 3A is not eligible.
      made.repo.getForecastAccuracies = vi.fn(async (park: string) =>
        park === 'Magic Kingdom'
          ? [{ park, lead_days: 1, mae: 0.2, bias: 0.1, sample_count: 50, model_version: 3 }]
          : [],
      );
      return made;
    };
    const prediction = () =>
      makePredictionWithRaw(
        { [EXP_A]: 50, [EXP_B]: 40, [EXP_C]: 44, [EXP_D]: 35 },
        { [EXP_A]: 50, [EXP_B]: 40, [EXP_C]: 50, [EXP_D]: 35 },
        [EXP_C],
      );

    const withR23 = setup();
    await makeR23Service(withR23.repo, prediction()).service.runDailyRecompute();
    const withoutR23 = setup();
    delete withoutR23.repo.getRecentWaitArchive;
    delete withoutR23.repo.getParkCrowdIndicesForParksAndMonths;
    await makeR23Service(withoutR23.repo, prediction()).service.runDailyRecompute();

    const project = (rows: any[]) =>
      rows.map((r) => ({
        experience_id: r.experience_id,
        date: targetKey(r),
        hour: r.hour,
        lead_days: r.lead_days,
        predicted_wait_minutes: r.predicted_wait_minutes,
        raw_predicted_wait_minutes: r.raw_predicted_wait_minutes,
        challenger_wait_minutes: r.challenger_wait_minutes,
        model_version: r.model_version,
      }));
    expect(withR23.state.waitForecastLogs).toHaveLength(48);
    expect(project(withR23.state.waitForecastLogs)).toEqual(project(withoutR23.state.waitForecastLogs));

    // Non-vacuity: the fixtures really exercise every existing branch and the new one.
    const lead1 = (exp: string) =>
      withR23.state.waitForecastLogs.filter((r) => r.experience_id === exp && r.lead_days === 1);
    expect(lead1(EXP_B).every((r) => r.challenger_wait_minutes === 35)).toBe(true); // 3A shadow
    expect(lead1(EXP_A).every((r) => r.challenger_wait_minutes === 45)).toBe(true); // Step 4
    expect(lead1(EXP_C).every((r) => r.predicted_wait_minutes === 44 && r.raw_predicted_wait_minutes === 50)).toBe(true);
    expect(lead1(EXP_C).every((r) => r.challenger_wait_minutes === null)).toBe(true); // 3A served
    expect(withR23.state.waitForecastLogs.every((r) => typeof r.recent_avg_wait_minutes === 'number')).toBe(true);
    expect(withoutR23.state.waitForecastLogs.every((r) => r.recent_avg_wait_minutes === null)).toBe(true);
  });

  it('(c) a failed archive read writes NULL challenger values, logs a warning, and changes nothing else', async () => {
    const ok = makeRepo({ topExperiences: FOUR_PARKS, recentArchive: weekdayArchive() });
    await makeR23Service(ok.repo, makePrediction({ [EXP_A]: 50, [EXP_B]: 40, [EXP_C]: 45, [EXP_D]: 35 }))
      .service.runDailyRecompute();

    const failing = makeRepo({ topExperiences: FOUR_PARKS, recentArchive: weekdayArchive() });
    failing.repo.getRecentWaitArchive = vi.fn(async () => {
      throw new Error('statement timeout');
    });
    const { service, logger } = makeR23Service(
      failing.repo,
      makePrediction({ [EXP_A]: 50, [EXP_B]: 40, [EXP_C]: 45, [EXP_D]: 35 }),
    );
    await service.runDailyRecompute();

    expect(failing.state.waitForecastLogs).toHaveLength(48);
    expect(failing.state.waitForecastLogs.every((r) => r.recent_avg_wait_minutes === null)).toBe(true);
    const strip = (rows: any[]) => rows.map(({ recent_avg_wait_minutes: _omit, ...rest }) => rest);
    expect(strip(failing.state.waitForecastLogs)).toEqual(strip(ok.state.waitForecastLogs));
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      expect.stringContaining('R23'),
    );
  });

  it('(c) a failed crowd-index read also writes NULL and keeps the capture', async () => {
    const { repo, state } = makeRepo({ topExperiences: FOUR_PARKS, recentArchive: weekdayArchive() });
    repo.getParkCrowdIndicesForParksAndMonths = vi.fn(async () => {
      throw new Error('connection reset');
    });
    const { service, logger } = makeR23Service(
      repo,
      makePrediction({ [EXP_A]: 50, [EXP_B]: 40, [EXP_C]: 45, [EXP_D]: 35 }),
    );
    await service.runDailyRecompute();

    expect(state.waitForecastLogs).toHaveLength(48);
    if (RECENT_AVG_APPLY_EVENT_LIFT) {
      expect(state.waitForecastLogs.every((r) => r.recent_avg_wait_minutes === null)).toBe(true);
      expect(logger.warn).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('R23'));
    } else {
      expect(repo.getParkCrowdIndicesForParksAndMonths).not.toHaveBeenCalled();
    }
  });

  it('(d) fewer than 3 same-weekday archive days gives NULL; exactly 3 gives the mean', async () => {
    // Tuesday target (lead 1, Nov 24). Hour 13 has 2 Tuesdays; hour 16 has 3.
    const recentArchive = [
      { experience_id: EXP_A, date: '2026-11-17', hour: 13, avg_wait_minutes: 50 },
      { experience_id: EXP_A, date: '2026-11-10', hour: 13, avg_wait_minutes: 40 },
      { experience_id: EXP_A, date: '2026-11-17', hour: 16, avg_wait_minutes: 50 },
      { experience_id: EXP_A, date: '2026-11-10', hour: 16, avg_wait_minutes: 40 },
      { experience_id: EXP_A, date: '2026-11-03', hour: 16, avg_wait_minutes: 33 },
    ];
    const { repo, state } = makeRepo({ recentArchive });
    await makeR23Service(repo, makePrediction({ [EXP_A]: 50 })).service.runDailyRecompute();

    const lead1 = (hour: number) => state.waitForecastLogs.find((r) => r.lead_days === 1 && r.hour === hour);
    expect(lead1(13).recent_avg_wait_minutes).toBeNull();
    expect(lead1(16).recent_avg_wait_minutes).toBeCloseTo((50 + 40 + 33) / 3, 6);
    // Hours with no history at all are NULL too; the served row is still written.
    expect(lead1(10).recent_avg_wait_minutes).toBeNull();
    expect(lead1(10).predicted_wait_minutes).toBe(50);
  });

  it('(e) applies the learned park lift on a Thanksgiving target (lift on), else the plain mean', async () => {
    // Eight Thursdays Oct 1..Nov 19 at 13:00 (all ordinary days): plain mean 392 / 8 = 49.
    const thursdays = ['2026-10-01', '2026-10-08', '2026-10-15', '2026-10-22', '2026-10-29', '2026-11-05', '2026-11-12', '2026-11-19'];
    const values = [40, 45, 50, 55, 60, 42, 48, 52];
    const recentArchive = thursdays.map((date, i) => ({
      experience_id: EXP_A,
      date,
      hour: 13,
      avg_wait_minutes: values[i],
    }));
    const { repo, state } = makeRepo({ recentArchive, crowdIndices: thanksgivingSeed('Magic Kingdom') });
    await makeR23Service(repo, makePrediction({ [EXP_A]: 50 })).service.runDailyRecompute();

    const row = state.waitForecastLogs.find((r) => r.lead_days === 3 && r.hour === 13);
    expect(targetKey(row)).toBe('2026-11-26');
    if (RECENT_AVG_APPLY_EVENT_LIFT) {
      // Seed lift for thanksgiving = 1.2 (kappa 1: no observed rows), so 49 * 1.2.
      expect(row.recent_avg_wait_minutes).toBeCloseTo(58.8, 6);
      expect(row.recent_avg_wait_minutes).toBeGreaterThan(49);
    } else {
      expect(row.recent_avg_wait_minutes).toBeCloseTo(49, 6);
    }
    // An ordinary target in the same run is not lifted: lead 7 is a Monday with no history -> NULL.
    expect(state.waitForecastLogs.find((r) => r.lead_days === 7 && r.hour === 13).recent_avg_wait_minutes).toBeNull();
  });

  it('(f) reads the archive once for today-55..today-1 at the four sampled hours', async () => {
    const { repo } = makeRepo({ topExperiences: FOUR_PARKS });
    await makeR23Service(repo, makePrediction({ [EXP_A]: 50 })).service.runDailyRecompute();

    expect(repo.getRecentWaitArchive).toHaveBeenCalledTimes(1);
    const [ids, fromKey, throughKey, hours] = repo.getRecentWaitArchive.mock.calls[0]!;
    expect(ids).toEqual(FOUR_PARKS.map((r) => r.experience_id));
    expect(fromKey).toBe('2026-09-29'); // 2026-11-23 minus 55 days
    expect(throughKey).toBe('2026-11-22'); // never today: nothing from the capture day leaks in
    expect([...hours]).toEqual([10, 13, 16, 19]);
    if (RECENT_AVG_APPLY_EVENT_LIFT) {
      expect(repo.getParkCrowdIndicesForParksAndMonths).toHaveBeenCalledTimes(1);
      expect(repo.getParkCrowdIndicesForParksAndMonths).toHaveBeenCalledWith(
        ['Magic Kingdom', 'EPCOT', 'Hollywood Studios', 'Animal Kingdom'],
        [],
      );
    }
  });
});

describe('Feature: crowd-calendar — R23 recent-average challenger reconcile (own tally, not version-gated)', () => {
  const DAY_KEY = '2026-11-22';
  function pending(overrides: Record<string, unknown> = {}) {
    return {
      experience_id: EXP_A,
      date: new Date(`${DAY_KEY}T12:00:00-04:00`),
      hour: 13,
      lead_days: 1,
      predicted_wait_minutes: 50,
      raw_predicted_wait_minutes: 56,
      forecasted_at: new Date('2026-11-21T17:00:00Z'),
      challenger_wait_minutes: 47,
      observed_wait_minutes: null,
      error: null,
      challenger_error: null,
      raw_error: null,
      model_version: 3,
      recent_avg_wait_minutes: 41,
      recent_avg_error: null,
      ...overrides,
    };
  }
  const observedAt = (avg: number) => ({
    experience_id: EXP_A,
    date: new Date(DAY_KEY),
    hour: 13,
    avg_wait_minutes: avg,
    sample_count: 6,
  });
  const servedTallies = (a: any) => ({
    mae: a.mae,
    bias: a.bias,
    sample_count: a.sample_count,
    challenger_mae: a.challenger_mae,
    challenger_bias: a.challenger_bias,
    challenger_sample_count: a.challenger_sample_count,
    raw_mae: a.raw_mae,
    raw_bias: a.raw_bias,
    raw_sample_count: a.raw_sample_count,
    raw_model_version: a.raw_model_version,
  });

  async function reconcile(logs: any[], accuracies: any[] = []) {
    const made = makeRepo({ pendingLogs: logs, archiveHours: [observedAt(44)], waitForecastAccuracies: accuracies });
    await makeR23Service(made.repo, makePrediction({ [EXP_A]: 40 })).service.runDailyRecompute();
    return made.state;
  }

  it('(g) writes recent_avg_error and seeds a separate tally from it', async () => {
    const state = await reconcile([pending()]);
    const update = state.reconciliationUpdates[0]!;
    expect(update.error).toBeCloseTo(6, 6); // 50 - 44
    expect(update.raw_error).toBeCloseTo(12, 6); // 56 - 44
    expect(update.challenger_error).toBeCloseTo(3, 6); // 47 - 44
    expect(update.recent_avg_error).toBeCloseTo(-3, 6); // 41 - 44

    const acc = state.waitForecastAccuracies.find((a) => a.lead_days === 1);
    expect(acc.recent_avg_mae).toBeCloseTo(3, 6);
    expect(acc.recent_avg_bias).toBeCloseTo(-3, 6);
    expect(acc.recent_avg_sample_count).toBe(1);
  });

  it('(g) leaves the served, raw and shared challenger tallies identical to a run without the recent value', async () => {
    const existing = accRow({
      lead_days: 1, mae: 5, bias: 2, sample_count: 40,
      challenger_mae: 4, challenger_bias: 1, challenger_sample_count: 35,
      raw_mae: 8, raw_bias: 6, raw_sample_count: 40, raw_model_version: 3,
      recent_avg_mae: 7, recent_avg_bias: -1, recent_avg_sample_count: 20,
    });
    const withRecent = await reconcile([pending()], [{ ...existing }]);
    const withoutRecent = await reconcile([pending({ recent_avg_wait_minutes: null })], [{ ...existing }]);

    const accWith = withRecent.waitForecastAccuracies.find((a) => a.lead_days === 1);
    const accWithout = withoutRecent.waitForecastAccuracies.find((a) => a.lead_days === 1);
    expect(servedTallies(accWith)).toEqual(servedTallies(accWithout));
    const strip = ({ recent_avg_error: _omit, ...rest }: any) => rest;
    expect(strip(withRecent.reconciliationUpdates[0])).toEqual(strip(withoutRecent.reconciliationUpdates[0]));

    // The recent tally EMAs with its OWN sample count (20), not the served one (40).
    const w = 2 / (20 + 2);
    expect(accWith.recent_avg_mae).toBeCloseTo(7 + w * (3 - 7), 6);
    expect(accWith.recent_avg_bias).toBeCloseTo(-1 + w * (-3 - -1), 6);
    expect(accWith.recent_avg_sample_count).toBe(21);
    // A NULL recent value leaves its tally untouched.
    expect(accWithout.recent_avg_mae).toBe(7);
    expect(accWithout.recent_avg_bias).toBe(-1);
    expect(accWithout.recent_avg_sample_count).toBe(20);
    expect(withoutRecent.reconciliationUpdates[0]!.recent_avg_error).toBeNull();
  });

  it('(g) a model_version 1 row still feeds the recent tally (the raw tally stays gated)', async () => {
    const stale = accRow({ lead_days: 1, raw_mae: 16, raw_bias: 14, raw_sample_count: 300, raw_model_version: 1 });
    const state = await reconcile([pending({ model_version: 1 })], [stale]);

    const acc = state.waitForecastAccuracies.find((a) => a.lead_days === 1);
    expect(acc.recent_avg_sample_count).toBe(1);
    expect(acc.recent_avg_bias).toBeCloseTo(-3, 6);
    // R21.8 still holds for the raw tally on the same row.
    expect(acc.raw_sample_count).toBe(300);
    expect(acc.raw_bias).toBe(14);
  });
});
