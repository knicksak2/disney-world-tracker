import { describe, expect, it, vi } from 'vitest';
import { createPredictionService } from '../predictionService.js';
import { forecastIndex } from '../crowdForecast.js';
import type { ScheduleSignalRow } from '../IntelligenceRepo.js';

/**
 * crowd-calendar R21: computeRawForecast derives the LL-price and open-hours
 * baselines from the park's own trailing 28 days instead of $25 / 12 h.
 * These tests would fail on the old constants.
 */
const DAY_MS = 86_400_000;
const PARK = 'Magic Kingdom';

function addDays(key: string, n: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + n * DAY_MS).toISOString().split('T')[0]!;
}

/** A park_schedule_signals row: MK Nov 2026, 8 AM EST open, 15.5 h, $39 Multi Pass. */
function schedRow(key: string, cents: number | null = 3900, hours = 15.5): ScheduleSignalRow {
  const open = new Date(`${key}T13:00:00Z`);
  return {
    park: PARK,
    date: new Date(`${key}T00:00:00Z`),
    open_time: open,
    close_time: new Date(open.getTime() + hours * 3_600_000),
    early_entry: true,
    extended_evening: false,
    ticketed_event: false,
    ll_multipass_price_cents: cents,
  };
}

/** The window [target-28, target] the repo would return for the range read. */
function windowRows(targetKey: string, overrides: Record<string, ScheduleSignalRow> = {}): ScheduleSignalRow[] {
  const rows: ScheduleSignalRow[] = [];
  for (let back = 28; back >= 0; back--) {
    const key = addDays(targetKey, -back);
    rows.push(overrides[key] ?? schedRow(key));
  }
  return rows;
}

function makeService(opts: {
  now: string;
  schedule: ScheduleSignalRow[];
  observedToday?: { key: string; crowd_index: number };
}) {
  const getParkScheduleSignals = vi.fn().mockResolvedValue(opts.schedule);
  const repo = {
    getParkCrowdIndices: vi.fn(async (park: string, dates: Date[]) => {
      const key = dates[0]!.toISOString().split('T')[0];
      if (opts.observedToday && key === opts.observedToday.key) {
        return [{ park, date: dates[0], crowd_index: opts.observedToday.crowd_index, daily_avg_wait: 30, sample_count: 40, source: 'observed' }];
      }
      return [];
    }),
    getParkScheduleSignals,
    getComparableCrowdIndices: vi.fn().mockResolvedValue([]),
  } as any;
  const service = createPredictionService({
    repo,
    weatherClient: { getWDWWeather: async () => ({ current: null, forecast: [] }) } as any,
    now: () => new Date(opts.now),
  });
  return { service, getParkScheduleSignals };
}

/** What the pre-R21 code computed for a $39 / 15.5 h day with no history or bias. */
function oldConstantsForecast(prior: number): number {
  return forecastIndex({
    typicalContinuous: 1.0, llMultipassPrice: 39, trailingMedianPrice: 25,
    openHours: 15.5, typicalOpenHours: 12, extendedEvening: false,
    seasonalPriorValue: prior, historyEstimate: null, comparableSampleCount: 0, biasCorrection: 0,
  });
}

describe('computeRawForecast crowd-factor inputs (crowd-calendar R21)', () => {
  it('(a) MK at its usual $39 / 15.5 h forecasts typical, 1.4 x 1.2 below the old constants', async () => {
    const target = '2026-11-18'; // prior 1.0
    const { service } = makeService({ now: '2026-11-01T12:00:00Z', schedule: windowRows(target) });
    const raw = await service.getRawForecast(PARK, new Date(`${target}T00:00:00Z`));
    expect(raw).toBeCloseTo(1.0, 10);
    expect(oldConstantsForecast(1.0) / raw).toBeCloseTo(1.4 * 1.2, 10);
  });

  it('(a) a priced target inside a holiday window uses the damped prior (R2.5)', async () => {
    const target = '2026-11-24'; // Thanksgiving window, prior 1.5
    const { service } = makeService({ now: '2026-11-01T12:00:00Z', schedule: windowRows(target) });
    const raw = await service.getRawForecast(PARK, new Date(`${target}T00:00:00Z`));
    expect(raw).toBeCloseTo(Math.sqrt(1.5), 10);
    expect(oldConstantsForecast(1.5)).toBeCloseTo(2.52, 10);
  });

  it('(b) one schedule read covers [target - 28 d, target]', async () => {
    const target = '2026-11-18';
    const { service, getParkScheduleSignals } = makeService({ now: '2026-11-01T12:00:00Z', schedule: windowRows(target) });
    await service.getRawForecast(PARK, new Date(`${target}T00:00:00Z`));
    expect(getParkScheduleSignals).toHaveBeenCalledTimes(1);
    const [park, from, to] = getParkScheduleSignals.mock.calls[0]!;
    expect(park).toBe(PARK);
    expect((from as Date).toISOString().split('T')[0]).toBe('2026-10-21');
    expect((to as Date).toISOString().split('T')[0]).toBe(target);
  });

  it('(c) a far-future date with no schedule rows keeps the old value: no LL, neutral hours, full prior', async () => {
    const target = '2027-01-12'; // off-peak January, prior 0.8
    const { service } = makeService({ now: '2026-11-01T12:00:00Z', schedule: [] });
    const raw = await service.getRawForecast(PARK, new Date(`${target}T00:00:00Z`));
    const oldNoRows = forecastIndex({
      typicalContinuous: 1.0, llMultipassPrice: null, trailingMedianPrice: 25,
      openHours: 12, typicalOpenHours: 12, extendedEvening: false,
      seasonalPriorValue: 0.8, historyEstimate: null, comparableSampleCount: 0, biasCorrection: 0,
    });
    expect(raw).toBeCloseTo(0.8, 10);
    expect(raw).toBeCloseTo(oldNoRows, 10);
  });

  it('(d) R4.3: a priced today-row damps the prior in the same-day baseline', async () => {
    // Today Nov 23 (Thanksgiving window, prior 1.5) observed at 1.1; target Nov 24.
    // baseline = 1.5^0.5; bias = 1.5^0.5 - 1.1; target = 1.5^0.5 - bias = 1.1.
    const target = '2026-11-24';
    const { service } = makeService({
      now: '2026-11-23T15:00:00Z',
      schedule: windowRows(target),
      observedToday: { key: '2026-11-23', crowd_index: 1.1 },
    });
    const raw = await service.getRawForecast(PARK, new Date(`${target}T00:00:00Z`));
    expect(raw).toBeCloseTo(1.1, 10);
  });

  it('(d) R4.3: an unpriced today-row keeps the full prior in the baseline', async () => {
    // baseline = 1.5; bias = 0.4; target (priced) = 1.5^0.5 - 0.4.
    const target = '2026-11-24';
    const { service } = makeService({
      now: '2026-11-23T15:00:00Z',
      schedule: windowRows(target, { '2026-11-23': schedRow('2026-11-23', null) }),
      observedToday: { key: '2026-11-23', crowd_index: 1.1 },
    });
    const raw = await service.getRawForecast(PARK, new Date(`${target}T00:00:00Z`));
    expect(raw).toBeCloseTo(Math.sqrt(1.5) - 0.4, 10);
  });
});
