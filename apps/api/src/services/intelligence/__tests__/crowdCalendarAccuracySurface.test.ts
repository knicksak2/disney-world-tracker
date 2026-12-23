/**
 * Feature: crowd-calendar — R7.5, task 20.2.
 *
 * `CrowdCalendarDayDTO.observedIndex` existed in the contract and the mobile
 * screen rendered a comparison behind it, but `getCrowdCalendarDay` never
 * populated it — so that branch was unreachable for the entire life of the
 * feature. These tests assert the DTO now carries predicted-versus-actual, and
 * that it does so HONESTLY:
 *
 * the "we predicted" figure must come from the frozen `crowd_forecast_log`, not
 * from recomputing the forecast now. For a past date `computeRawForecast` returns
 * the observed index verbatim, so a recomputed value would always match the
 * actual exactly and the display would be meaningless.
 */
import { describe, expect, it, vi } from 'vitest';
import { createPredictionService } from '../predictionService.js';
import type { IntelligenceRepo } from '../IntelligenceRepo.js';
import type { WeatherClient } from '../weatherClient.js';

const NOW = new Date('2026-08-26T15:00:00Z');
const PAST = new Date('2026-08-20T12:00:00Z');
const FUTURE = new Date('2026-09-02T12:00:00Z');
const PARK = 'Magic Kingdom';

const weatherClient: WeatherClient = {
  getWDWWeather: vi.fn().mockResolvedValue({
    current: { condition: 'Clear', tempF: 82, precip: 0 },
    forecast: [],
  }),
};

interface Options {
  /** Observed crowd index rows keyed by nothing — returned for any date asked. */
  observed?: { crowd_index: number; sample_count: number; source: string; daily_avg_wait?: number } | null;
  captured?: { forecast_index: number; lead_days: number; forecasted_at: Date } | null;
  accuracies?: Array<{ park: string; lead_days: number; mae: number; bias: number; sample_count: number }>;
  omitCapturedMethod?: boolean;
}

function makeService(opts: Options = {}) {
  const repo: Record<string, unknown> = {
    getParkCrowdIndices: vi.fn(async (park: string, dates: Date[]) =>
      opts.observed
        ? [
            {
              park,
              date: dates[0],
              crowd_index: opts.observed.crowd_index,
              daily_avg_wait: opts.observed.daily_avg_wait ?? 20,
              sample_count: opts.observed.sample_count,
              source: opts.observed.source,
            },
          ]
        : [],
    ),
    getParkScheduleSignals: vi.fn().mockResolvedValue([]),
    getComparableCrowdIndices: vi.fn().mockResolvedValue([]),
    getForecastAccuracies: vi.fn(async () => opts.accuracies ?? []),
    getRideShapes: vi.fn().mockResolvedValue([]),
    getSeasonHours: vi.fn().mockResolvedValue([]),
    getExperienceSignals: vi.fn().mockResolvedValue([]),
    getWeatherSensitivities: vi.fn().mockResolvedValue([]),
    getExperienceDailySignals: vi.fn().mockResolvedValue([]),
    getShowTimePatterns: vi.fn().mockResolvedValue([]),
  };

  if (!opts.omitCapturedMethod) {
    repo.getCapturedForecast = vi.fn(async () => opts.captured ?? null);
  }

  return createPredictionService({
    repo: repo as unknown as IntelligenceRepo,
    weatherClient,
    now: () => NOW,
  });
}

describe('Feature: crowd-calendar — getCrowdCalendarDay surfaces predicted vs actual (R7.5)', () => {
  it('populates observedIndex as a display level for a finalized past date', async () => {
    // 1.06 ratio -> displayLevel round(5 + 10 * 0.06) = 6
    const service = makeService({
      observed: { crowd_index: 1.06, sample_count: 80, source: 'observed' },
    });

    const day = await service.getCrowdCalendarDay(PARK, PAST);
    expect(day.observedIndex).toBe(6);
  });

  it('does NOT set observedIndex for a future date', async () => {
    const service = makeService({
      observed: { crowd_index: 1.06, sample_count: 80, source: 'observed' },
    });

    const day = await service.getCrowdCalendarDay(PARK, FUTURE);
    expect(day.observedIndex).toBeUndefined();
  });

  it('ignores a seeded index — only the app\'s own observation counts as "actual"', async () => {
    const service = makeService({
      observed: { crowd_index: 1.4, sample_count: 0, source: 'seed' },
    });

    const day = await service.getCrowdCalendarDay(PARK, PAST);
    expect(day.observedIndex).toBeUndefined();
  });

  it('ignores an observed row with no samples behind it', async () => {
    const service = makeService({
      observed: { crowd_index: 1.4, sample_count: 0, source: 'observed' },
    });

    const day = await service.getCrowdCalendarDay(PARK, PAST);
    expect(day.observedIndex).toBeUndefined();
  });

  it('reports the FROZEN captured forecast, not the recomputed one', async () => {
    // The observed index for a past date is what computeRawForecast returns, so
    // `forecastIndex` echoes the actual. The captured value is deliberately
    // different, which is the whole point of reading the log.
    const service = makeService({
      observed: { crowd_index: 1.0, sample_count: 80, source: 'observed' },
      captured: {
        forecast_index: 1.28,
        lead_days: 7,
        forecasted_at: new Date('2026-08-13T11:10:00Z'),
      },
    });

    const day = await service.getCrowdCalendarDay(PARK, PAST);

    expect(day.observedIndex).toBe(5); // round(5 + 10 * 0)
    expect(day.capturedForecast).toEqual({
      index: 8, // round(5 + 10 * 0.28) = 8
      leadDays: 7,
      capturedAt: '2026-08-13T11:10:00.000Z',
    });
    // The recomputed forecast agrees with the actual, which is exactly why it
    // must not be presented as the prediction.
    expect(day.forecastIndex).toBe(5);
    expect(day.capturedForecast!.index).not.toBe(day.forecastIndex);
  });

  it('attaches measured accuracy at the SAME lead time as the capture', async () => {
    const service = makeService({
      observed: { crowd_index: 1.0, sample_count: 80, source: 'observed' },
      captured: {
        forecast_index: 1.28,
        lead_days: 7,
        forecasted_at: new Date('2026-08-13T11:10:00Z'),
      },
      accuracies: [
        { park: PARK, lead_days: 1, mae: 0.5, bias: 0.4, sample_count: 14 },
        { park: PARK, lead_days: 7, mae: 0.238, bias: 0.236, sample_count: 8 },
      ],
    });

    const day = await service.getCrowdCalendarDay(PARK, PAST);
    expect(day.forecastAccuracy).toEqual({
      // 0.238 ratio units x DISPLAY_LEVEL_SLOPE (10) = 2.38, rounded to 1 decimal.
      meanAbsoluteErrorLevels: 2.4,
      leadDays: 7,
      sampleCount: 8,
    });
  });

  it('omits accuracy when nothing has been scored at that lead time', async () => {
    const service = makeService({
      observed: { crowd_index: 1.0, sample_count: 80, source: 'observed' },
      captured: {
        forecast_index: 1.28,
        lead_days: 7,
        forecasted_at: new Date('2026-08-13T11:10:00Z'),
      },
      accuracies: [{ park: PARK, lead_days: 7, mae: 0, bias: 0, sample_count: 0 }],
    });

    const day = await service.getCrowdCalendarDay(PARK, PAST);
    expect(day.capturedForecast).toBeDefined();
    expect(day.forecastAccuracy).toBeUndefined();
  });

  it('omits capturedForecast when no capture survives for that date', async () => {
    const service = makeService({
      observed: { crowd_index: 1.0, sample_count: 80, source: 'observed' },
      captured: null,
    });

    const day = await service.getCrowdCalendarDay(PARK, PAST);
    expect(day.observedIndex).toBe(5);
    expect(day.capturedForecast).toBeUndefined();
    // No capture means no lead time to attach accuracy to.
    expect(day.forecastAccuracy).toBeUndefined();
  });

  it('still returns a usable day when the repo has no captured-forecast support', async () => {
    // Older repo shapes (and test fakes) must not break the calendar read.
    const service = makeService({
      observed: { crowd_index: 1.0, sample_count: 80, source: 'observed' },
      omitCapturedMethod: true,
    });

    const day = await service.getCrowdCalendarDay(PARK, PAST);
    expect(day.forecastIndex).toBe(5);
    expect(day.observedIndex).toBe(5);
    expect(day.capturedForecast).toBeUndefined();
  });

  // Feature: crowd-calendar, Property 21: Day detail contains allParks, expectedAvgWaitMinutes, weather
  it('populates allParks comparison, resort rollup from continuous mean, and expectedAvgWaitMinutes', async () => {
    const service = makeService({
      observed: { crowd_index: 1.0, daily_avg_wait: 33.5, sample_count: 80, source: 'observed' },
    });

    const day = await service.getCrowdCalendarDay('Magic Kingdom', PAST);
    expect(day.expectedAvgWaitMinutes).toBe(34);
    expect(day.allParks).toBeDefined();
    expect(day.allParks).toHaveLength(4);
    const mk = day.allParks?.find((p) => p.park === 'Magic Kingdom');
    expect(mk?.forecastIndex).toBe(5);
    expect(mk?.expectedAvgWaitMinutes).toBe(34);
    expect(day.resortForecastIndex).toBe(5);
    expect(day.resortExpectedAvgWaitMinutes).toBe(32);
  });

  it('computes resortForecastIndex from the continuous 4-park mean rather than averaging rounded display levels (R22.3)', async () => {
    // MK = 1.04 (displays 5), other 3 parks = 1.04 each (displays 5).
    // If rounded levels were averaged: (5+5+5+5)/4 = 5.
    // Wait — better asymmetry: MK = 1.04 (5), others = 1.14 (6) -> mean continuous = 1.115 -> display 6.
    // Better still: MK = 1.24 (7), others = 1.04 (5) -> rounded mean = (7+5+5+5)/4 = 5.5 -> 6,
    //   whereas continuous mean = (1.24 + 1.04*3)/4 = 1.09 -> display 6.
    // Use MK = 1.34 (8), others = 1.04 (5): rounded avg = 5.75 -> 6; continuous = 1.115 -> 6.
    // Use MK = 0.74 (2), others = 1.04 (5): continuous = (0.74 + 3.12)/4 = 0.965 -> 5;
    //   rounded avg = (2 + 5 + 5 + 5)/4 = 4.25 -> 4. Clear distinction!
    const perParkContinuous: Record<string, number> = {
      'Magic Kingdom': 0.74, // displayLevel = 2
      'EPCOT': 1.04,         // displayLevel = 5
      'Hollywood Studios': 1.04, // displayLevel = 5
      'Animal Kingdom': 1.04,    // displayLevel = 5
    };
    const repo = {
      getParkCrowdIndices: vi.fn(async (park: string, dates: Date[]) => [
        {
          park,
          date: dates[0],
          crowd_index: perParkContinuous[park] ?? 1.0,
          daily_avg_wait: 0,
          sample_count: 0,
          source: 'seed',
        },
      ]),
      getParkScheduleSignals: vi.fn().mockResolvedValue([]),
      getComparableCrowdIndices: vi.fn().mockResolvedValue([]),
      getForecastAccuracies: vi.fn().mockResolvedValue([]),
    } as unknown as IntelligenceRepo;

    const service = createPredictionService({ repo, weatherClient, now: () => NOW });
    const day = await service.getCrowdCalendarDay('Magic Kingdom', FUTURE);
    expect(day.forecastIndex).toBe(2);
    // Continuous mean = (0.74 + 1.04 + 1.04 + 1.04) / 4 = 0.965 -> displayLevel(0.965) = 5 (NOT 4).
    expect(day.resortForecastIndex).toBe(5);
    expect(day.resortExpectedAvgWaitMinutes).toBeGreaterThan(0);
  });
});
