import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  EVENT_LIFT_MAX,
  EVENT_LIFT_MIN,
  KAPPA_MAX,
  KAPPA_MIN,
  fitEventLifts,
  recentAverageChallengerWait,
  type CrowdIndexRow,
} from '../recentAverageChallenger.js';

const DAY_MS = 86_400_000;
const BASE_DAY = Date.parse('2025-06-01T00:00:00Z') / DAY_MS;

function keyOfDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** Target day offset (from 2025-06-01) and lead. */
const targetArb = fc.record({ offset: fc.integer({ min: 0, max: 700 }), lead: fc.integer({ min: 0, max: 14 }) });

/** History points as (days before the target, wait minutes); covers in-window and out-of-window days. */
const historyArb = fc.array(
  fc.record({ back: fc.integer({ min: -10, max: 90 }), wait: fc.double({ min: 0, max: 150, noNaN: true }) }),
  { maxLength: 40 },
);

/** A deterministic, non-trivial lift function over date keys (values in [0.7, 1.6]). */
function hashedLift(seed: number): (dateKey: string) => number {
  return (dateKey) => {
    let h = seed;
    for (let i = 0; i < dateKey.length; i++) h = (h * 31 + dateKey.charCodeAt(i)) % 1_000_003;
    return 0.7 + (h % 901) / 1000;
  };
}

function toHistory(targetDay: number, pts: Array<{ back: number; wait: number }>) {
  return pts.map((p) => ({ dateKey: keyOfDay(targetDay - p.back), avgWaitMinutes: p.wait }));
}

/**
 * Reference implementation of the brief's plain-baseline SQL: mean of the same-isodow
 * archive values with w.date >= D - 56 AND w.date < D - lead (NULL under 3 rows).
 */
function sqlBaseline(targetKey: string, lead: number, history: Array<{ dateKey: string; avgWaitMinutes: number }>) {
  const target = new Date(`${targetKey}T00:00:00Z`);
  const lo = new Date(target.getTime() - 56 * DAY_MS).toISOString().slice(0, 10);
  const hiExclusive = new Date(target.getTime() - lead * DAY_MS).toISOString().slice(0, 10);
  const vals = history
    .filter((h) => {
      const isodowEqual = new Date(`${h.dateKey}T00:00:00Z`).getUTCDay() === target.getUTCDay();
      return isodowEqual && h.dateKey >= lo && h.dateKey < hiExclusive;
    })
    .map((h) => h.avgWaitMinutes);
  if (vals.length < 3) return null;
  return vals.reduce((s, x) => s + x, 0) / vals.length;
}

const crowdRowsArb = fc.array(
  fc.record({
    offset: fc.integer({ min: 0, max: 500 }),
    ci: fc.double({ min: 0.3, max: 3, noNaN: true }),
    seed: fc.boolean(),
  }),
  { maxLength: 250 },
);

function toCrowdRows(rows: Array<{ offset: number; ci: number; seed: boolean }>): CrowdIndexRow[] {
  return rows.map((r) => ({
    dateKey: keyOfDay(BASE_DAY + r.offset),
    crowdIndex: r.ci,
    source: r.seed ? ('seed' as const) : ('observed' as const),
  }));
}

describe('recentAverageChallenger properties', () => {
  // Feature: crowd-calendar, Property 35: The recent-average challenger is leak-free, bounded, and reduces to the plain baseline when lifts are neutral
  it('Property 35 (i): history outside [D - 56, C - 1] never changes the output', () => {
    fc.assert(
      fc.property(targetArb, historyArb, historyArb, fc.integer({ min: 1, max: 1000 }), (t, inPts, outPts, seed) => {
        const targetDay = BASE_DAY + t.offset;
        const inside = inPts.filter((p) => p.back >= t.lead + 1 && p.back <= 56);
        const outside = outPts.filter((p) => p.back < t.lead + 1 || p.back > 56);
        const args = {
          targetDateKey: keyOfDay(targetDay),
          captureDateKey: keyOfDay(targetDay - t.lead),
          liftFor: hashedLift(seed),
        };
        const clean = recentAverageChallengerWait({ ...args, history: toHistory(targetDay, inside) });
        const polluted = recentAverageChallengerWait({ ...args, history: toHistory(targetDay, [...inside, ...outside]) });
        expect(polluted).toBe(clean);
      }),
      { numRuns: 200 },
    );
  });

  // Feature: crowd-calendar, Property 35: The recent-average challenger is leak-free, bounded, and reduces to the plain baseline when lifts are neutral
  it('Property 35 (i): crowd rows after the cutoff never change the fitted lifts or kappa', () => {
    fc.assert(
      fc.property(crowdRowsArb, crowdRowsArb, fc.integer({ min: 0, max: 500 }), (before, after, cutoffOffset) => {
        const cutoffDay = BASE_DAY + cutoffOffset;
        const kept = toCrowdRows(before).filter((r) => r.dateKey <= keyOfDay(cutoffDay));
        const late = toCrowdRows(after.map((r) => ({ ...r, offset: cutoffOffset + 1 + (r.offset % 120) })));
        const cutoffDateKey = keyOfDay(cutoffDay);
        const clean = fitEventLifts({ rows: kept, cutoffDateKey });
        const polluted = fitEventLifts({ rows: [...kept, ...late], cutoffDateKey });
        expect(polluted.kappa).toBe(clean.kappa);
        expect(polluted.lifts).toEqual(clean.lifts);
      }),
      { numRuns: 100 },
    );
  });

  // Feature: crowd-calendar, Property 35: The recent-average challenger is leak-free, bounded, and reduces to the plain baseline when lifts are neutral
  it('Property 35 (ii): with liftFor = 1 it equals the brief SQL plain baseline', () => {
    fc.assert(
      fc.property(targetArb, historyArb, (t, pts) => {
        const targetDay = BASE_DAY + t.offset;
        const history = toHistory(targetDay, pts);
        const got = recentAverageChallengerWait({
          targetDateKey: keyOfDay(targetDay),
          captureDateKey: keyOfDay(targetDay - t.lead),
          history,
          liftFor: () => 1,
        });
        const want = sqlBaseline(keyOfDay(targetDay), t.lead, history);
        if (want === null) expect(got).toBeNull();
        else expect(got).toBeCloseTo(want, 9);
      }),
      { numRuns: 200 },
    );
  });

  // Feature: crowd-calendar, Property 35: The recent-average challenger is leak-free, bounded, and reduces to the plain baseline when lifts are neutral
  it('Property 35 (iii): a uniform lift on every day leaves the plain mean unchanged', () => {
    fc.assert(
      fc.property(targetArb, historyArb, fc.double({ min: 0.7, max: 1.6, noNaN: true }), (t, pts, c) => {
        const targetDay = BASE_DAY + t.offset;
        const args = {
          targetDateKey: keyOfDay(targetDay),
          captureDateKey: keyOfDay(targetDay - t.lead),
          history: toHistory(targetDay, pts),
        };
        const plain = recentAverageChallengerWait({ ...args, liftFor: () => 1 });
        const uniform = recentAverageChallengerWait({ ...args, liftFor: () => c });
        if (plain === null) expect(uniform).toBeNull();
        else expect(uniform).toBeCloseTo(plain, 9);
      }),
      { numRuns: 200 },
    );
  });

  // Feature: crowd-calendar, Property 35: The recent-average challenger is leak-free, bounded, and reduces to the plain baseline when lifts are neutral
  it('Property 35 (iv): scaling every history value by c > 0 scales the output by c, and the output is >= 0', () => {
    fc.assert(
      fc.property(
        targetArb,
        historyArb,
        fc.double({ min: 0.1, max: 10, noNaN: true }),
        fc.integer({ min: 1, max: 1000 }),
        (t, pts, c, seed) => {
          const targetDay = BASE_DAY + t.offset;
          const args = {
            targetDateKey: keyOfDay(targetDay),
            captureDateKey: keyOfDay(targetDay - t.lead),
            liftFor: hashedLift(seed),
          };
          const history = toHistory(targetDay, pts);
          const base = recentAverageChallengerWait({ ...args, history });
          const scaled = recentAverageChallengerWait({
            ...args,
            history: history.map((h) => ({ ...h, avgWaitMinutes: h.avgWaitMinutes * c })),
          });
          if (base === null) {
            expect(scaled).toBeNull();
          } else {
            expect(base).toBeGreaterThanOrEqual(0);
            expect(scaled).toBeCloseTo(base * c, 6);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  // Feature: crowd-calendar, Property 35: The recent-average challenger is leak-free, bounded, and reduces to the plain baseline when lifts are neutral
  it('Property 35 (v): every fitted lift is within [0.7, 1.6] and kappa within [0.5, 2.0]', () => {
    fc.assert(
      fc.property(crowdRowsArb, fc.integer({ min: 0, max: 500 }), (rows, cutoffOffset) => {
        const table = fitEventLifts({ rows: toCrowdRows(rows), cutoffDateKey: keyOfDay(BASE_DAY + cutoffOffset) });
        expect(table.kappa).toBeGreaterThanOrEqual(KAPPA_MIN);
        expect(table.kappa).toBeLessThanOrEqual(KAPPA_MAX);
        for (const lift of table.lifts.values()) {
          expect(lift).toBeGreaterThanOrEqual(EVENT_LIFT_MIN);
          expect(lift).toBeLessThanOrEqual(EVENT_LIFT_MAX);
        }
      }),
      { numRuns: 100 },
    );
  });
});
