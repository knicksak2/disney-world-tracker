import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  effectiveSeasonalPrior,
  trailingTypicalInputs,
  TYPICAL_INPUT_MIN_DAYS,
  TYPICAL_INPUT_WINDOW_DAYS,
  type ScheduleDayInput,
} from '../crowdFactorInputs.js';

const DAY_MS = 86_400_000;
const BASE = Date.parse('2026-01-01T00:00:00Z');

function keyOf(dayOffset: number): string {
  return new Date(BASE + dayOffset * DAY_MS).toISOString().split('T')[0]!;
}

function row(dayOffset: number, cents: number | null, hours: number | null): ScheduleDayInput {
  const open = hours == null ? null : new Date(BASE + dayOffset * DAY_MS + 13 * 3_600_000);
  return {
    date: new Date(BASE + dayOffset * DAY_MS),
    open_time: open,
    close_time: open == null ? null : new Date(open.getTime() + hours! * 3_600_000),
    ll_multipass_price_cents: cents,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function sortedMiddle(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** A target day plus 14-28 distinct in-window days, each with a price and hours. */
const windowArb = fc.record({
  target: fc.integer({ min: 40, max: 1000 }),
  backs: fc.uniqueArray(fc.integer({ min: 1, max: TYPICAL_INPUT_WINDOW_DAYS }), {
    minLength: TYPICAL_INPUT_MIN_DAYS, maxLength: TYPICAL_INPUT_WINDOW_DAYS,
  }),
}).chain(({ target, backs }) => fc.record({
  target: fc.constant(target),
  days: fc.tuple(...backs.map((back) => fc.record({
    back: fc.constant(back),
    cents: fc.integer({ min: 1500, max: 9900 }),
    hours: fc.integer({ min: 16, max: 68 }).map((q) => q / 4),
  }))),
}));

describe('crowdFactorInputs properties', () => {
  // Feature: crowd-calendar, Property 28: the typical inputs are the medians of the in-window values
  it('Property 28: medians equal the sorted middle of the in-window prices and hours', () => {
    fc.assert(fc.property(windowArb, ({ target, days }) => {
      const rows = days.map((d) => row(target - d.back, d.cents, d.hours));
      const t = trailingTypicalInputs(keyOf(target), rows);
      expect(t.trailingMedianPrice).toBeCloseTo(sortedMiddle(days.map((d) => d.cents / 100)), 9);
      expect(t.typicalOpenHours).toBeCloseTo(sortedMiddle(days.map((d) => d.hours)), 9);
    }), { numRuns: 200 });
  });

  // Feature: crowd-calendar, Property 28: rows outside [D-28, D-1] never change the typical inputs
  it('Property 28: out-of-window rows never matter', () => {
    const outsideArb = fc.array(fc.record({
      back: fc.oneof(fc.integer({ min: -30, max: 0 }), fc.integer({ min: TYPICAL_INPUT_WINDOW_DAYS + 1, max: 120 })),
      cents: fc.option(fc.integer({ min: 0, max: 50000 })),
      hours: fc.option(fc.integer({ min: 1, max: 96 }).map((q) => q / 4)),
    }), { maxLength: 40 });
    fc.assert(fc.property(windowArb, outsideArb, ({ target, days }, outside) => {
      const inRows = days.map((d) => row(target - d.back, d.cents, d.hours));
      const outRows = outside.map((o) => row(target - o.back, o.cents, o.hours));
      expect(trailingTypicalInputs(keyOf(target), [...inRows, ...outRows]))
        .toEqual(trailingTypicalInputs(keyOf(target), inRows));
    }), { numRuns: 200 });
  });

  // Feature: crowd-calendar, Property 28: the typical inputs do not depend on row order
  it('Property 28: order invariance', () => {
    fc.assert(fc.property(windowArb, fc.integer(), ({ target, days }, seed) => {
      const rows = days.map((d) => row(target - d.back, d.cents, d.hours));
      const shuffled = [...rows];
      let s = seed >>> 0;
      for (let i = shuffled.length - 1; i > 0; i--) {
        s = (s * 1664525 + 1013904223) >>> 0;
        const j = s % (i + 1);
        [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
      }
      expect(trailingTypicalInputs(keyOf(target), shuffled)).toEqual(trailingTypicalInputs(keyOf(target), rows));
    }), { numRuns: 200 });
  });

  // Feature: crowd-calendar, Property 28: prices rising uniformly while crowds stay flat leaves the LL multiplier unchanged
  it('Property 28: scaling every price by k > 0 leaves clamp(price / median, 0.7, 1.4) unchanged', () => {
    fc.assert(fc.property(
      windowArb,
      fc.integer({ min: 1500, max: 9900 }),
      fc.double({ min: 0.5, max: 3, noNaN: true }),
      ({ target, days }, targetCents, k) => {
        const llMult = (scale: number) => {
          const rows = days.map((d) => row(target - d.back, d.cents * scale, d.hours));
          const median = trailingTypicalInputs(keyOf(target), rows).trailingMedianPrice!;
          return clamp((targetCents * scale) / 100 / median, 0.7, 1.4);
        };
        expect(llMult(k)).toBeCloseTo(llMult(1), 9);
      },
    ), { numRuns: 200 });
  });

  // Feature: crowd-calendar, Property 29: the effective seasonal prior is never farther from 1.0 than the prior, and equals it without a price
  it('Property 29: effectiveSeasonalPrior damps toward 1.0 only when priced', () => {
    fc.assert(fc.property(fc.double({ min: 0.4, max: 3.0, noNaN: true }), (prior) => {
      const damped = effectiveSeasonalPrior(prior, true);
      expect(Math.abs(damped - 1)).toBeLessThanOrEqual(Math.abs(prior - 1) + 1e-12);
      expect(Math.sign(damped - 1)).toBe(Math.sign(prior - 1));
      expect(effectiveSeasonalPrior(prior, false)).toBe(prior);
    }), { numRuns: 200 });
  });
});
