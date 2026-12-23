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
