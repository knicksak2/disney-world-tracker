import { describe, expect, it } from 'vitest';
import {
  buildForecastFeatures,
  CROWD_FORECAST_MODEL_VERSION,
  effectiveSeasonalPrior,
  isCurrentCrowdModelVersion,
  medianOf,
  openHoursOf,
  scheduleDateKey,
  trailingTypicalInputs,
  TYPICAL_INPUT_MIN_DAYS,
  TYPICAL_INPUT_WINDOW_DAYS,
  type ScheduleDayInput,
} from '../crowdFactorInputs.js';
import { forecastIndex } from '../crowdForecast.js';

const DAY_MS = 86_400_000;

function addDays(key: string, n: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + n * DAY_MS).toISOString().split('T')[0]!;
}

/**
 * A park_schedule_signals row as the repo returns it: DATE at UTC midnight,
 * TIMESTAMPTZ open/close. Magic Kingdom in November 2026 opened 8 AM EST
 * (13:00Z) and was priced 3900 cents for Multi Pass.
 */
function row(key: string, cents: number | null, hours: number | null, extendedEvening = false): ScheduleDayInput {
  const open = hours == null ? null : new Date(`${key}T13:00:00Z`);
  return {
    date: new Date(`${key}T00:00:00Z`),
    open_time: open,
    close_time: open == null ? null : new Date(open.getTime() + hours! * 3_600_000),
    ll_multipass_price_cents: cents,
    extended_evening: extendedEvening,
  };
}

const TARGET = '2026-11-18';
/** 28 trailing MK days at $39 / 15.5 h: [D-28, D-1]. */
const mkWindow = Array.from({ length: 28 }, (_, i) => row(addDays(TARGET, -(i + 1)), 3900, 15.5));

function multipliersOnly(f: ReturnType<typeof buildForecastFeatures>): number {
  return forecastIndex({ ...f, seasonalPriorValue: 1, historyEstimate: null, comparableSampleCount: 0, biasCorrection: 0, extendedEvening: false });
}

describe('crowdFactorInputs (crowd-calendar R21)', () => {
  it('defaults match the spec', () => {
    expect(TYPICAL_INPUT_WINDOW_DAYS).toBe(28);
    expect(TYPICAL_INPUT_MIN_DAYS).toBe(14);
  });

  it('MK November: per-park medians make the LL and hours multipliers 1.0 where $25 / 12 h gave 1.4 x 1.2', () => {
    const features = buildForecastFeatures({
      targetDateKey: TARGET,
      scheduleRows: [...mkWindow, row(TARGET, 3900, 15.5)],
      seasonalPriorValue: 1.0,
      historyEstimate: null,
      comparableSampleCount: 0,
      biasCorrection: 0,
    });
    expect(features.llMultipassPrice).toBe(39);
    expect(features.trailingMedianPrice).toBe(39);
    expect(features.openHours).toBe(15.5);
    expect(features.typicalOpenHours).toBe(15.5);
    expect(multipliersOnly(features)).toBeCloseTo(1.0, 10);

    const old = forecastIndex({
      typicalContinuous: 1.0, llMultipassPrice: 39, trailingMedianPrice: 25,
      openHours: 15.5, typicalOpenHours: 12, extendedEvening: false,
      seasonalPriorValue: 1.0, historyEstimate: null, comparableSampleCount: 0, biasCorrection: 0,
    });
    expect(old).toBeCloseTo(1.4 * 1.2, 10);
  });

  it('the window is [D-28, D-1]: the target day and D-29 never count', () => {
    const rows = [
      ...Array.from({ length: 28 }, (_, i) => row(addDays(TARGET, -(i + 1)), 3000, 14)),
      row(TARGET, 9000, 20),
      row(addDays(TARGET, -29), 9000, 20),
      row(addDays(TARGET, 1), 9000, 20),
    ];
    const t = trailingTypicalInputs(TARGET, rows);
    expect(t.trailingMedianPrice).toBe(30);
    expect(t.typicalOpenHours).toBe(14);
    expect(t.priceDays).toBe(28);
    expect(t.hoursDays).toBe(28);
  });

  it('13 priced days give a null median (LL term neutral); 14 give a value', () => {
    const thirteen = Array.from({ length: 13 }, (_, i) => row(addDays(TARGET, -(i + 1)), 3900, 15.5));
    expect(trailingTypicalInputs(TARGET, thirteen).trailingMedianPrice).toBeNull();
    expect(trailingTypicalInputs(TARGET, thirteen).typicalOpenHours).toBeNull();
    const fourteen = [...thirteen, row(addDays(TARGET, -14), 3900, 15.5)];
    expect(trailingTypicalInputs(TARGET, fourteen).trailingMedianPrice).toBe(39);

    const f = buildForecastFeatures({
      targetDateKey: TARGET, scheduleRows: [...thirteen, row(TARGET, 5500, 15.5)],
      seasonalPriorValue: 1.0, historyEstimate: null, comparableSampleCount: 0, biasCorrection: 0,
    });
    // No median: hours fall back to the target's own hours (neutral), LL is neutral.
    expect(f.trailingMedianPrice).toBeNull();
    expect(f.typicalOpenHours).toBe(15.5);
    expect(multipliersOnly(f)).toBe(1.0);
  });

  it('unpriced and zero-priced window days do not count toward the price median', () => {
    const rows = [
      ...Array.from({ length: 14 }, (_, i) => row(addDays(TARGET, -(i + 1)), 2600, 12)),
      ...Array.from({ length: 14 }, (_, i) => row(addDays(TARGET, -(i + 15)), i % 2 === 0 ? 0 : null, 12)),
    ];
    const t = trailingTypicalInputs(TARGET, rows);
    expect(t.priceDays).toBe(14);
    expect(t.trailingMedianPrice).toBe(26);
  });

  it('a target day without hours leaves the hours term neutral', () => {
    const f = buildForecastFeatures({
      targetDateKey: TARGET, scheduleRows: [...mkWindow, row(TARGET, 3900, null)],
      seasonalPriorValue: 1.0, historyEstimate: null, comparableSampleCount: 0, biasCorrection: 0,
    });
    expect(f.openHours).toBe(12);
    expect(f.typicalOpenHours).toBe(12);
    expect(multipliersOnly(f)).toBe(1.0);
  });

  it('no target row: no LL price and the full seasonal prior', () => {
    const f = buildForecastFeatures({
      targetDateKey: TARGET, scheduleRows: mkWindow,
      seasonalPriorValue: 1.5, historyEstimate: 1.2, comparableSampleCount: 4, biasCorrection: 0.1,
    });
    expect(f.llMultipassPrice).toBeNull();
    expect(f.seasonalPriorValue).toBe(1.5);
    expect(f.openHours).toBe(12);
    expect(f.typicalOpenHours).toBe(12);
    expect(f.extendedEvening).toBe(false);
    expect(f.historyEstimate).toBe(1.2);
    expect(f.comparableSampleCount).toBe(4);
    expect(f.biasCorrection).toBe(0.1);
  });

  it('a priced target damps the prior to prior^0.5 and passes the extended-evening flag', () => {
    const f = buildForecastFeatures({
      targetDateKey: TARGET, scheduleRows: [...mkWindow, row(TARGET, 3900, 15.5, true)],
      seasonalPriorValue: 1.5, historyEstimate: null, comparableSampleCount: 0, biasCorrection: 0,
    });
    expect(f.seasonalPriorValue).toBeCloseTo(Math.sqrt(1.5), 12);
    expect(f.extendedEvening).toBe(true);
  });

  it('a busier-than-typical target still moves the multipliers, within the unchanged caps', () => {
    const f = buildForecastFeatures({
      targetDateKey: TARGET, scheduleRows: [...mkWindow, row(TARGET, 4500, 17)],
      seasonalPriorValue: 1.0, historyEstimate: null, comparableSampleCount: 0, biasCorrection: 0,
    });
    expect(multipliersOnly(f)).toBeCloseTo((45 / 39) * (17 / 15.5), 10);
    const capped = buildForecastFeatures({
      targetDateKey: TARGET, scheduleRows: [...mkWindow, row(TARGET, 9900, 24)],
      seasonalPriorValue: 1.0, historyEstimate: null, comparableSampleCount: 0, biasCorrection: 0,
    });
    expect(multipliersOnly(capped)).toBeCloseTo(1.4 * 1.2, 10);
  });

  it('helpers: date keys, open hours, median, effective prior', () => {
    expect(scheduleDateKey('2026-11-18')).toBe('2026-11-18');
    expect(scheduleDateKey('2026-11-18T00:00:00.000Z')).toBe('2026-11-18');
    expect(scheduleDateKey(new Date('2026-11-18T00:00:00Z'))).toBe('2026-11-18');
    expect(openHoursOf(row(TARGET, null, 15.5))).toBe(15.5);
    expect(openHoursOf({ open_time: new Date('2026-11-18T13:00:00Z'), close_time: null })).toBeNull();
    expect(openHoursOf({ open_time: new Date('2026-11-18T13:00:00Z'), close_time: new Date('2026-11-18T13:00:00Z') })).toBeNull();
    expect(medianOf([])).toBeNull();
    expect(medianOf([3, 1, 2])).toBe(2);
    expect(medianOf([4, 1, 3, 2])).toBe(2.5);
    expect(effectiveSeasonalPrior(1.6, true)).toBeCloseTo(Math.sqrt(1.6), 12);
    expect(effectiveSeasonalPrior(1.6, false)).toBe(1.6);
    expect(effectiveSeasonalPrior(0.8, true, 1)).toBe(0.8);
  });

  it('model version: the running model is 3; only 3 or a missing value counts as current (R21.6, R21.7, R22.5)', () => {
    expect(CROWD_FORECAST_MODEL_VERSION).toBe(3);
    expect(isCurrentCrowdModelVersion(3)).toBe(true);
    expect(isCurrentCrowdModelVersion(undefined)).toBe(true);
    expect(isCurrentCrowdModelVersion(null)).toBe(true);
    expect(isCurrentCrowdModelVersion(1)).toBe(false);
    expect(isCurrentCrowdModelVersion(2)).toBe(false);
    expect(isCurrentCrowdModelVersion(4)).toBe(false);
    expect(isCurrentCrowdModelVersion(0)).toBe(false);
  });
});
