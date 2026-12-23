import { describe, expect, it, vi } from 'vitest';
import { createPredictionService } from '../predictionService.js';
import type {
  DailySignalRow,
  ForecastAccuracyRow,
  IntelligenceRepo,
  ParkCrowdIndexRow,
  ScheduleSignalRow,
  ShowTimePatternRow,
} from '../IntelligenceRepo.js';
import type { WeatherClient } from '../weatherClient.js';
import { scheduleDateKey } from '../crowdFactorInputs.js';

const NOW = new Date('2026-12-22T15:00:00Z');
const FROM = new Date('2026-12-20T00:00:00Z');
const TO = new Date('2026-12-25T00:00:00Z');
const PARK = 'Magic Kingdom';

function makeFixtureRepo() {
  const crowdRows: ParkCrowdIndexRow[] = [
    // Historical comparables (Dec 2025)
    { park: 'Magic Kingdom', date: new Date('2025-12-22T00:00:00Z'), crowd_index: 1.4, daily_avg_wait: 44, sample_count: 100, source: 'seed' },
    { park: 'Magic Kingdom', date: new Date('2025-12-23T00:00:00Z'), crowd_index: 1.5, daily_avg_wait: 48, sample_count: 100, source: 'seed' },
    { park: 'EPCOT', date: new Date('2025-12-22T00:00:00Z'), crowd_index: 1.2, daily_avg_wait: 35, sample_count: 100, source: 'seed' },
    // Observed past day
    { park: 'Magic Kingdom', date: new Date('2026-12-20T00:00:00Z'), crowd_index: 1.12, daily_avg_wait: 37.6, sample_count: 90, source: 'observed' },
    // Observed today (drives live tracking + R4.3 bias correction)
    { park: 'Magic Kingdom', date: new Date('2026-12-22T00:00:00Z'), crowd_index: 1.3, daily_avg_wait: 41.2, sample_count: 30, source: 'observed' },
    { park: 'EPCOT', date: new Date('2026-12-22T00:00:00Z'), crowd_index: 0.9, daily_avg_wait: 24, sample_count: 25, source: 'observed' },
  ];

  // Build 30 days of schedule signals ending Dec 25 so R21 trailing medians engage (>= 14 days).
  const scheduleRows: ScheduleSignalRow[] = [];
  for (let dayOffset = -30; dayOffset <= 3; dayOffset++) {
    const d = new Date(Date.UTC(2026, 11, 22 + dayOffset));
    const ds = d.toISOString().split('T')[0]!;
    for (const p of ['Magic Kingdom', 'EPCOT', 'Hollywood Studios', 'Animal Kingdom']) {
      scheduleRows.push({
        park: p,
        date: d,
        open_time: new Date(`${ds}T14:00:00Z`),
        close_time: new Date(`${ds}T03:00:00Z`),
        early_entry: true,
        extended_evening: ds === '2026-12-23',
        ticketed_event: p === 'Magic Kingdom' && ds === '2026-12-21',
        ll_multipass_price_cents: 2900 + ((dayOffset + 30) % 5) * 200,
      });
    }
  }

  const accuracies: ForecastAccuracyRow[] = [
    { park: 'Magic Kingdom', lead_days: 7, mae: 0.2, bias: 0.1, sample_count: 20, model_version: 3 },
    { park: 'Magic Kingdom', lead_days: 1, mae: 0.15, bias: 0.05, sample_count: 15, model_version: 3 },
    // Stale v1 tally must be ignored by bias correction
    { park: 'EPCOT', lead_days: 1, mae: 0.3, bias: 0.25, sample_count: 40, model_version: 1 },
  ];

  const captures = [
    { date: new Date('2026-12-20T00:00:00Z'), forecast_index: 1.25, lead_days: 7, forecasted_at: new Date('2026-12-13T12:00:00Z') },
    { date: new Date('2026-12-22T00:00:00Z'), forecast_index: 1.1, lead_days: 1, forecasted_at: new Date('2026-12-21T12:00:00Z') },
  ];

  const exps = [
    { id: 'exp-1', name: 'Test Show', category: 'Entertainment' },
    { id: 'exp-2', name: 'Test Ride', category: 'Ride' },
  ];
  const expSignals = [
    { experience_id: 'exp-1', has_single_rider: false, uses_virtual_queue: false, downtime_rate: 0.1, ll_sellout_median_hour: null, sample_count: 10 },
    { experience_id: 'exp-2', has_single_rider: true, uses_virtual_queue: false, downtime_rate: 0.05, ll_sellout_median_hour: 13.5, sample_count: 50 },
  ];
  const dailySignals: DailySignalRow[] = [
    { experience_id: 'exp-1', date: new Date('2026-12-22T00:00:00Z'), ll_price_cents: null, ll_available: null, used_virtual_queue: null, showtimes: ['2026-12-22T18:00:00Z'] },
  ];
  const showPatterns: ShowTimePatternRow[] = [
    { experience_id: 'exp-1', day_of_week: 3, start_minutes: 900, frequency: 0.9, sample_count: 10 },
  ];

  const repo = {
    getParkCrowdIndices: vi.fn(async (park: string, dates: Date[]) => {
      const keys = new Set(dates.map(scheduleDateKey));
      return crowdRows.filter((r) => r.park === park && keys.has(scheduleDateKey(r.date)));
    }),
    getComparableCrowdIndices: vi.fn(async (park: string, targetDate: Date) => {
      const targetMonth = targetDate.getMonth() + 1;
      const monthLow = targetMonth === 1 ? 12 : targetMonth - 1;
      const monthHigh = targetMonth === 12 ? 1 : targetMonth + 1;
      return crowdRows
        .filter((r) => {
          if (r.park !== park) return false;
          const m = new Date(r.date).getUTCMonth() + 1;
          return monthLow > monthHigh ? m === monthLow || m === targetMonth || m === monthHigh : m >= monthLow && m <= monthHigh;
        })
        .map((r) => ({ date: new Date(r.date), crowd_index: r.crowd_index }));
    }),
    getParkScheduleSignals: vi.fn(async (park: string, fromDate: Date, toDate: Date) => {
      const f = scheduleDateKey(fromDate);
      const t = scheduleDateKey(toDate);
      return scheduleRows.filter((r) => {
        const k = scheduleDateKey(r.date);
        return r.park === park && k >= f && k <= t;
      });
    }),
    getForecastAccuracies: vi.fn(async (park: string) => accuracies.filter((a) => a.park === park)),
    getCapturedForecast: vi.fn(async (park: string, date: Date) => {
      if (park !== PARK) return null;
      const k = scheduleDateKey(date);
      return captures.find((c) => scheduleDateKey(c.date) === k) ?? null;
    }),
    getParkCrowdIndicesForParksAndMonths: vi.fn(async (parks: string[], months: number[]) => {
      const pSet = new Set(parks);
      const mSet = new Set(months);
      return crowdRows.filter((r) => pSet.has(r.park) && mSet.has(new Date(r.date).getUTCMonth() + 1));
    }),
    getParkScheduleSignalsForParks: vi.fn(async (parks: string[], fromDate: Date, toDate: Date) => {
      const pSet = new Set(parks);
      const f = scheduleDateKey(fromDate);
      const t = scheduleDateKey(toDate);
      return scheduleRows.filter((r) => {
        const k = scheduleDateKey(r.date);
        return pSet.has(r.park) && k >= f && k <= t;
      });
    }),
    getForecastAccuraciesForParks: vi.fn(async (parks: string[]) => {
      const pSet = new Set(parks);
      return accuracies.filter((a) => pSet.has(a.park));
    }),
    getCapturedForecastsForRange: vi.fn(async (park: string, fromDate: Date, toDate: Date) => {
      if (park !== PARK) return [];
      const f = scheduleDateKey(fromDate);
      const t = scheduleDateKey(toDate);
      return captures.filter((c) => {
        const k = scheduleDateKey(c.date);
        return k >= f && k <= t;
      });
    }),
    getExperiencesByPark: vi.fn(async () => exps),
    getExperienceSignals: vi.fn(async () => expSignals),
    getExperienceDailySignals: vi.fn(async (_ids: string[], date: Date) => {
      const k = scheduleDateKey(date);
      return dailySignals.filter((d) => scheduleDateKey(d.date) === k);
    }),
    getShowTimePatterns: vi.fn(async (_ids: string[], dow: number) => showPatterns.filter((p) => p.day_of_week === dow)),
  };

  return repo;
}

describe('PredictionService.getCrowdCalendarRange', () => {
  it('matches getCrowdCalendarDay day-for-day when includeRideSignals is true', async () => {
    const repo = makeFixtureRepo();
    const weatherClient: WeatherClient = {
      getWDWWeather: vi.fn().mockResolvedValue({
        current: null,
        forecast: [
          {
            date: new Date('2026-12-23T00:00:00Z'),
            condition: 'rain',
            temp_max_f: 77.4,
            temp_min_f: 61.2,
            precip: 0.4,
          },
        ],
      }),
    };

    const service = createPredictionService({
      repo: repo as unknown as IntelligenceRepo,
      weatherClient,
      now: () => NOW,
    });

    const expected = [];
    const cur = new Date(FROM);
    while (cur <= TO) {
      expected.push(await service.getCrowdCalendarDay(PARK, new Date(cur)));
      cur.setUTCDate(cur.getUTCDate() + 1);
    }

    const batched = await service.getCrowdCalendarRange!(PARK, FROM, TO, { includeRideSignals: true });

    expect(batched).toEqual(expected);
    for (const day of batched) {
      expect(day.resortForecastIndex).toBeGreaterThanOrEqual(1);
      expect(day.resortForecastIndex).toBeLessThanOrEqual(10);
      expect(day.resortExpectedAvgWaitMinutes).toBeGreaterThan(0);
    }
  });

  it('fetches each batch source once and skips all ride-signal queries when includeRideSignals is false', async () => {
    const repo = makeFixtureRepo();
    const weatherClient: WeatherClient = {
      getWDWWeather: vi.fn().mockResolvedValue({ current: null, forecast: [] }),
    };

    const service = createPredictionService({
      repo: repo as unknown as IntelligenceRepo,
      weatherClient,
      now: () => NOW,
    });

    const days = await service.getCrowdCalendarRange!(PARK, FROM, TO, { includeRideSignals: false });

    expect(days).toHaveLength(6);
    for (const day of days) {
      expect(day.rideSignals).toBeUndefined();
    }

    expect(repo.getParkCrowdIndicesForParksAndMonths).toHaveBeenCalledTimes(1);
    expect(repo.getParkScheduleSignalsForParks).toHaveBeenCalledTimes(1);
    expect(repo.getForecastAccuraciesForParks).toHaveBeenCalledTimes(1);
    expect(repo.getCapturedForecastsForRange).toHaveBeenCalledTimes(1);
    expect(weatherClient.getWDWWeather).toHaveBeenCalledTimes(1);

    // Per-day legacy reads and ride-signal queries are never hit.
    expect(repo.getParkCrowdIndices).not.toHaveBeenCalled();
    expect(repo.getParkScheduleSignals).not.toHaveBeenCalled();
    expect(repo.getComparableCrowdIndices).not.toHaveBeenCalled();
    expect(repo.getForecastAccuracies).not.toHaveBeenCalled();
    expect(repo.getCapturedForecast).not.toHaveBeenCalled();
    expect(repo.getExperiencesByPark).not.toHaveBeenCalled();
    expect(repo.getExperienceSignals).not.toHaveBeenCalled();
    expect(repo.getExperienceDailySignals).not.toHaveBeenCalled();
    expect(repo.getShowTimePatterns).not.toHaveBeenCalled();
  });
});
