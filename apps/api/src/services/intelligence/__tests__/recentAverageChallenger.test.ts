import { describe, expect, it } from 'vitest';
import {
  EVENT_LIFT_MAX,
  KAPPA_MIN_OBSERVED_DAYS,
  eventLiftFor,
  fitEventLifts,
  recentAverageChallengerWait,
  type CrowdIndexRow,
  type EventLiftTable,
} from '../recentAverageChallenger.js';
import { seasonalEventKey } from '../seasonalPrior.js';

const DAY_MS = 86_400_000;

function addDays(key: string, n: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

function daysBetween(fromKey: string, toKey: string): string[] {
  const out: string[] = [];
  for (let k = fromKey; k <= toKey; k = addDays(k, 1)) out.push(k);
  return out;
}

function populationSd(xs: number[]): number {
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length);
}

// An MK ride at hour 13: the 8 Thursdays in [2026-10-01, 2026-11-19], 40-60 min, mean 50.
const MK_THURSDAYS: Array<{ dateKey: string; avgWaitMinutes: number }> = [
  { dateKey: '2026-10-01', avgWaitMinutes: 42 },
  { dateKey: '2026-10-08', avgWaitMinutes: 48 },
  { dateKey: '2026-10-15', avgWaitMinutes: 55 },
  { dateKey: '2026-10-22', avgWaitMinutes: 51 },
  { dateKey: '2026-10-29', avgWaitMinutes: 60 },
  { dateKey: '2026-11-05', avgWaitMinutes: 46 },
  { dateKey: '2026-11-12', avgWaitMinutes: 53 },
  { dateKey: '2026-11-19', avgWaitMinutes: 45 },
];

// Seed series 2024-2025: ordinary and other-event days at 1.0, Thanksgiving-window days 1.2x.
const SEED_ROWS: CrowdIndexRow[] = daysBetween('2024-01-01', '2025-12-31').map((dateKey) => ({
  dateKey,
  crowdIndex: seasonalEventKey(dateKey) === 'thanksgiving' ? 1.2 : 1.0,
  source: 'seed' as const,
}));

const THANKSGIVING_TABLE: EventLiftTable = { kappa: 1, lifts: new Map([['thanksgiving', 1.2]]) };

describe('fitEventLifts (R23.4)', () => {
  it('learns the seed Thanksgiving ratio (1.2) with kappa 1 while observed rows < 28', () => {
    const observed: CrowdIndexRow[] = daysBetween('2026-08-11', addDays('2026-08-11', KAPPA_MIN_OBSERVED_DAYS - 2)).map(
      (dateKey, i) => ({ dateKey, crowdIndex: i % 2 === 0 ? 0.7 : 1.3, source: 'observed' as const }),
    );
    expect(observed.length).toBe(27);
    const table = fitEventLifts({ rows: [...SEED_ROWS, ...observed], cutoffDateKey: '2026-11-22' });
    expect(table.kappa).toBe(1);
    expect(table.lifts.get('thanksgiving')).toBeCloseTo(1.2, 10);
  });

  it('sets kappa to sd(observed)/sd(seed) with >= 28 observed rows and rescales seed ratios by it', () => {
    const seedSd = populationSd(SEED_ROWS.map((r) => r.crowdIndex));
    const s = 1.5 * seedSd;
    // 40 observed days (Aug 11 - Sep 19 2026) alternating 1 - s / 1 + s: population SD exactly s.
    const observed: CrowdIndexRow[] = daysBetween('2026-08-11', '2026-09-19').map((dateKey, i) => ({
      dateKey,
      crowdIndex: i % 2 === 0 ? 1 - s : 1 + s,
      source: 'observed' as const,
    }));
    expect(observed.length).toBe(40);
    // Observed rows after the cutoff are ignored, so they cannot move kappa.
    const late: CrowdIndexRow[] = daysBetween('2026-10-02', '2026-10-30').map((dateKey) => ({
      dateKey,
      crowdIndex: 5,
      source: 'observed' as const,
    }));
    const table = fitEventLifts({ rows: [...SEED_ROWS, ...observed, ...late], cutoffDateKey: '2026-10-01' });
    expect(table.kappa).toBeCloseTo(1.5, 10);
    // No observed Thanksgiving row before the cutoff: lift = 1 + kappa * (1.2 - 1).
    expect(table.lifts.get('thanksgiving')).toBeCloseTo(1 + 1.5 * 0.2, 10);
  });

  it('ignores non-finite and non-positive crowd indices', () => {
    const junk: CrowdIndexRow[] = [
      { dateKey: '2026-11-21', crowdIndex: 0, source: 'observed' },
      { dateKey: '2026-11-22', crowdIndex: Number.NaN, source: 'observed' },
    ];
    const table = fitEventLifts({ rows: [...SEED_ROWS, ...junk], cutoffDateKey: '2026-11-22' });
    expect(table.lifts.get('thanksgiving')).toBeCloseTo(1.2, 10);
  });

  it('clamps a lift to EVENT_LIFT_MAX', () => {
    const extreme = SEED_ROWS.map((r) => ({ ...r, crowdIndex: r.crowdIndex === 1.2 ? 3 : 1 }));
    const table = fitEventLifts({ rows: extreme, cutoffDateKey: '2025-12-31' });
    expect(table.lifts.get('thanksgiving')).toBe(EVENT_LIFT_MAX);
  });
});

describe('eventLiftFor', () => {
  it('returns 1 for a null table, an ordinary date, or an unfitted key; else the fitted lift', () => {
    expect(eventLiftFor(null, '2026-11-26')).toBe(1);
    expect(eventLiftFor(THANKSGIVING_TABLE, '2026-11-12')).toBe(1);
    expect(eventLiftFor(THANKSGIVING_TABLE, '2026-10-12')).toBe(1); // columbus_day not fitted
    expect(eventLiftFor(THANKSGIVING_TABLE, '2026-11-26')).toBe(1.2);
  });
});

describe('recentAverageChallengerWait (R23.1-R23.2)', () => {
  it('MK hour 13, Thanksgiving 2026-11-26 at lead 3: the plain mean 50 times the 1.2 lift', () => {
    const args = { targetDateKey: '2026-11-26', captureDateKey: '2026-11-23', history: MK_THURSDAYS };
    expect(recentAverageChallengerWait({ ...args, liftFor: () => 1 })).toBeCloseTo(50, 10);
    expect(
      recentAverageChallengerWait({ ...args, liftFor: (d) => eventLiftFor(THANKSGIVING_TABLE, d) }),
    ).toBeCloseTo(60, 10);
  });

  it('returns null with fewer than 3 same-weekday days in the window', () => {
    const history = MK_THURSDAYS.slice(0, 2);
    expect(
      recentAverageChallengerWait({ targetDateKey: '2026-11-26', captureDateKey: '2026-11-23', history, liftFor: () => 1 }),
    ).toBeNull();
    expect(
      recentAverageChallengerWait({
        targetDateKey: '2026-11-26',
        captureDateKey: '2026-11-23',
        history: MK_THURSDAYS.slice(0, 3),
        liftFor: () => 1,
      }),
    ).toBeCloseTo((42 + 48 + 55) / 3, 10);
  });

  it('ignores days on/after the capture day, before D - 56, and on other weekdays', () => {
    // Lead 7: C = 2026-11-19 (a Thursday), so the Nov 19 value is excluded; Oct 1 = D - 56 is kept.
    const noisy = [
      ...MK_THURSDAYS,
      { dateKey: '2026-11-26', avgWaitMinutes: 500 }, // the target itself
      { dateKey: '2026-09-24', avgWaitMinutes: 500 }, // D - 63
      { dateKey: '2026-11-18', avgWaitMinutes: 500 }, // a Wednesday inside the window
    ];
    const got = recentAverageChallengerWait({
      targetDateKey: '2026-11-26',
      captureDateKey: '2026-11-19',
      history: noisy,
      liftFor: () => 1,
    });
    const kept = MK_THURSDAYS.filter((p) => p.dateKey !== '2026-11-19').map((p) => p.avgWaitMinutes);
    expect(got).toBeCloseTo(kept.reduce((s, x) => s + x, 0) / kept.length, 10);
  });

  it('divides a past holiday in the window out of the base', () => {
    // Ordinary target Thu 2026-12-10 at lead 1; the window holds Thanksgiving (Nov 26) at 60 min.
    const history = ['2026-10-15', '2026-10-22', '2026-10-29', '2026-11-05', '2026-11-12', '2026-11-19', '2026-11-26', '2026-12-03'].map(
      (dateKey) => ({ dateKey, avgWaitMinutes: dateKey === '2026-11-26' ? 60 : 50 }),
    );
    const args = { targetDateKey: '2026-12-10', captureDateKey: '2026-12-09', history };
    expect(recentAverageChallengerWait({ ...args, liftFor: () => 1 })).toBeCloseTo((7 * 50 + 60) / 8, 10);
    expect(
      recentAverageChallengerWait({ ...args, liftFor: (d) => eventLiftFor(THANKSGIVING_TABLE, d) }),
    ).toBeCloseTo(50, 10);
  });
});
