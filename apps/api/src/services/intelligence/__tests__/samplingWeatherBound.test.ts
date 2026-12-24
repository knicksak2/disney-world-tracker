import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSamplingService, WEATHER_STEP_TIMEOUT_MS } from '../samplingService.js';
import type { ThemeParksClient } from '../../catalog/themeparks.js';
import type { ThemeParksLiveClient } from '../../live/themeParksLiveClient.js';
import type { WaitSampleRow } from '../IntelligenceRepo.js';
import type { WeatherObservation, WeatherResult } from '../weatherClient.js';

/**
 * Regression for the wait-sampler coverage loss (R3.11), measured on Neon
 * Nov 6-Dec 22 2026: on most days one sampling pass sat in the weather step
 * from 07:00 ET until Open-Meteo's daily reset at 00:00 UTC (19:00 ET). The
 * overlap guard then skipped every 10-minute cron tick behind it, so those
 * days kept 5-8 sampled hours instead of 17-19.
 *
 * Each test here fails against the pre-fix pass, which awaited
 * `getWDWWeather()` with no time limit before sampling any park.
 */

// 2026-12-15 15:00Z = 10:00 ET, a forecast hour.
const T0 = new Date('2026-12-15T15:00:00Z').getTime();
const CRON_INTERVAL_MS = 10 * 60 * 1000;

const OBSERVATION: WeatherObservation = {
  observed_at: new Date('2026-12-15T15:00:00Z'),
  temp_f: 71,
  precip: 0,
  condition: 'clear',
};

function makeHarness(opts: {
  getWDWWeather: () => Promise<WeatherResult>;
  getDestinations?: () => Promise<unknown>;
}) {
  let nowMs = T0;
  const insertedWaitSamples: WaitSampleRow[][] = [];
  const weatherUpserts: WeatherObservation[][] = [];
  const samplingRuns: Array<Record<string, unknown>> = [];

  const liveClient = {
    async getEntityLive(id: string) {
      return {
        id,
        name: 'Magic Kingdom',
        entityType: 'PARK',
        timezone: 'America/New_York',
        liveData: [
          {
            id: 'space-tp',
            name: 'Space Mountain',
            status: 'OPERATING',
            queue: { STANDBY: { waitTime: 45 } },
          },
        ],
      };
    },
    async getEntitySchedule() {
      return { schedule: [] };
    },
  } as unknown as ThemeParksLiveClient;

  const catalogClient = {
    getDestinations:
      opts.getDestinations ??
      (async () => ({
        destinations: [
          {
            id: 'wdw',
            name: 'Walt Disney World Resort',
            parks: [{ id: 'mk-park', name: 'Magic Kingdom' }],
          },
        ],
      })),
  } as unknown as ThemeParksClient;

  const repo = {
    getExperiencesWithUpstreamIds: async () => [
      { id: 'space-db', upstream_entity_id: 'space-tp', park: 'Magic Kingdom' },
    ],
    upsertWeatherObservations: async (rows: WeatherObservation[]) => {
      weatherUpserts.push(rows);
    },
    upsertParkScheduleSignals: async () => {},
    insertWaitSamples: async (rows: WaitSampleRow[]) => {
      insertedWaitSamples.push(rows);
    },
    upsertExperienceDailySignals: async () => {},
    upsertRideShapes: async () => {},
    upsertSeasonHours: async () => {},
    upsertExperienceSignals: async () => {},
    getParkCrowdIndices: async () => [],
    upsertParkCrowdIndices: async () => {},
    pruneWaitSamples: async () => {},
    getRideShapesForBucket: async () => [],
    getSeasonHoursForBucket: async () => [],
    getExperienceSignals: async () => [],
    recordSamplingRun: async (row: Record<string, unknown>) => {
      samplingRuns.push(row);
    },
  } as any;

  const directory = { resolveEntityId: async (id: string) => id, prime: async () => {} } as any;
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  const service = createSamplingService({
    repo,
    liveClient,
    catalogClient,
    directory,
    weatherClient: { getWDWWeather: opts.getWDWWeather },
    logger,
    now: () => new Date(nowMs),
  });

  /** Start a pass and report whether it has finished, without awaiting it. */
  function startPass() {
    const state = { done: false };
    void service.runSamplingPass().then(() => {
      state.done = true;
    });
    return state;
  }

  return {
    service,
    startPass,
    logger,
    insertedWaitSamples,
    weatherUpserts,
    samplingRuns,
    setNow: (ms: number) => {
      nowMs = ms;
    },
  };
}

/** A weather call that never settles: what the pre-866a425 client did on a long 429 Retry-After. */
const hungWeather = () => new Promise<WeatherResult>(() => {});

describe('Feature: crowd-calendar, R3.11: weather step cannot block wait sampling', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('samples waits and records success when the weather call never returns', async () => {
    const h = makeHarness({ getWDWWeather: hungWeather });

    const pass = h.startPass();
    await vi.advanceTimersByTimeAsync(WEATHER_STEP_TIMEOUT_MS);

    // Pre-fix: the pass is still awaiting weather, nothing sampled.
    expect(pass.done).toBe(true);
    expect(h.insertedWaitSamples).toHaveLength(1);
    expect(h.insertedWaitSamples[0]).toEqual([
      expect.objectContaining({ experience_id: 'space-db', wait_minutes: 45, status: 'OPERATING' }),
    ]);
    expect(h.samplingRuns).toEqual([
      expect.objectContaining({ outcome: 'success', wait_samples_recorded_count: 1 }),
    ]);
    expect(h.weatherUpserts).toHaveLength(0);
    expect(h.logger.warn).toHaveBeenCalledWith(
      { timeoutMs: WEATHER_STEP_TIMEOUT_MS },
      expect.stringContaining('Weather fetch exceeded'),
    );
  });

  it('does not wait for the weather call longer than the limit', async () => {
    const h = makeHarness({ getWDWWeather: hungWeather });

    const pass = h.startPass();
    await vi.advanceTimersByTimeAsync(WEATHER_STEP_TIMEOUT_MS - 1);
    expect(pass.done).toBe(false);
    expect(h.insertedWaitSamples).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(pass.done).toBe(true);
  });

  it('keeps sampling on the next cron tick while weather stays hung', async () => {
    const h = makeHarness({ getWDWWeather: hungWeather });

    h.startPass();
    await vi.advanceTimersByTimeAsync(WEATHER_STEP_TIMEOUT_MS);

    h.setNow(T0 + CRON_INTERVAL_MS);
    const second = h.startPass();
    await vi.advanceTimersByTimeAsync(WEATHER_STEP_TIMEOUT_MS);

    // Pre-fix: the second tick hit the overlap guard and wrote nothing.
    expect(second.done).toBe(true);
    expect(h.insertedWaitSamples).toHaveLength(2);
    expect(h.insertedWaitSamples[1]![0]!.observed_at).toEqual(new Date(T0 + CRON_INTERVAL_MS));
    expect(h.samplingRuns.map((r) => r.outcome)).toEqual(['success', 'success']);
  });

  it('still stores the weather observation when the call returns in time', async () => {
    const h = makeHarness({
      getWDWWeather: () =>
        new Promise<WeatherResult>((resolve) =>
          setTimeout(() => resolve({ current: OBSERVATION, forecast: [] }), 2_000),
        ),
    });

    const pass = h.startPass();
    await vi.advanceTimersByTimeAsync(2_000);

    expect(pass.done).toBe(true);
    expect(h.weatherUpserts).toEqual([[OBSERVATION]]);
    expect(h.insertedWaitSamples).toHaveLength(1);
    expect(h.logger.warn).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('Weather fetch exceeded'),
    );
  });

  it('swallows a weather rejection that arrives after the limit', async () => {
    const h = makeHarness({
      getWDWWeather: () =>
        new Promise<WeatherResult>((_resolve, reject) =>
          setTimeout(() => reject(new Error('Open-Meteo returned error 429')), 60_000),
        ),
    });

    const pass = h.startPass();
    await vi.advanceTimersByTimeAsync(WEATHER_STEP_TIMEOUT_MS);
    expect(pass.done).toBe(true);

    // The late rejection must not escape as an unhandled rejection (Vitest
    // fails the run on one) and must not change the recorded outcome.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.samplingRuns.map((r) => r.outcome)).toEqual(['success']);
    expect(h.weatherUpserts).toHaveLength(0);
  });

  it('logs a skipped overlapping tick at warn with the in-flight pass start time', async () => {
    // A different step hangs, so the overlap guard is what the second tick meets.
    const h = makeHarness({
      getWDWWeather: async () => ({ current: null, forecast: [] }),
      getDestinations: () => new Promise(() => {}),
    });

    h.startPass();
    await vi.advanceTimersByTimeAsync(0);

    h.setNow(T0 + CRON_INTERVAL_MS);
    await h.service.runSamplingPass();

    // Pre-fix this went to logger.debug, invisible in Render's info-level logs.
    expect(h.logger.warn).toHaveBeenCalledWith(
      { inFlightPassStartedAt: new Date(T0).toISOString() },
      'Sampling pass already running, skipping overlap',
    );
    expect(h.insertedWaitSamples).toHaveLength(0);
  });
});
