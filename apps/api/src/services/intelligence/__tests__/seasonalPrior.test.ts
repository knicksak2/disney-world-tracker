import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { seasonalPrior } from '../seasonalPrior.js';

describe('seasonalPrior', () => {
  it.each([
    ['2026-09-15', 1.0], // ordinary September (R21.5; was 0.8)
    ['2026-09-08', 1.3], // Labor Day (Sep 7) window
    ['2027-01-12', 0.8], // January after the break stays off-peak
    ['2026-11-26', 1.5], // Thanksgiving
    ['2026-12-25', 1.6], // winter break
    ['2026-10-14', 1.0], // ordinary October
  ])('%s -> %d', (date, expected) => {
    expect(seasonalPrior(date)).toBe(expected);
  });

  // Feature: crowd-calendar, Property 29: September outside the Labor Day window carries a neutral prior
  it('Property 29: every September date outside the Labor Day window returns 1.0', () => {
    fc.assert(fc.property(fc.integer({ min: 2024, max: 2040 }), fc.integer({ min: 1, max: 30 }), (year, day) => {
      let laborDay = 1;
      while (new Date(Date.UTC(year, 8, laborDay)).getUTCDay() !== 1) laborDay++;
      fc.pre(Math.abs(day - laborDay) >= 3);
      const key = `${year}-09-${String(day).padStart(2, '0')}`;
      expect(seasonalPrior(key)).toBe(1.0);
    }), { numRuns: 200 });
  });
});
