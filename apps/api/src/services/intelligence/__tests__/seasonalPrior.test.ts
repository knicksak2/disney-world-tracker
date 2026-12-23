import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { seasonalPrior } from '../seasonalPrior.js';

describe('seasonalPrior', () => {
  it.each([
    ['2026-09-15', 1.0], // ordinary September (R21.5; was 0.8)
    ['2026-09-08', 1.3], // Labor Day (Sep 7) window
    ['2027-01-12', 0.8], // January after the break stays off-peak
    ['2027-01-15', 1.2], // MLK weekend Fri (overrides Jan 0.8)
    ['2027-01-18', 1.2], // MLK Day (3rd Mon Jan 2027)
    ['2027-02-06', 1.15], // Mardi Gras weekend Sat (Easter 2027 = Mar 28, MG = Feb 9)
    ['2027-02-09', 1.15], // Mardi Gras 2027
    ['2027-02-12', 1.25], // Presidents' Day / Feb Winter Break start 2027
    ['2027-02-15', 1.25], // Presidents' Day 2027 (3rd Mon Feb)
    ['2027-02-21', 1.25], // Presidents' Day / Feb Winter Break end 2027
    ['2028-02-18', 1.25], // Presidents' Day / Feb Winter Break start 2028
    ['2028-02-27', 1.25], // Presidents' Day / Feb Winter Break end 2028
    ['2028-02-29', 1.15], // Mardi Gras 2028 (Easter 2028 = Apr 16)
    ['2028-03-15', 1.2], // Mid-March Spring Break floor when Easter is late
    ['2026-07-04', 1.4], // July 4th overrides Summer 1.3
    ['2026-07-10', 1.3], // ordinary Summer
    ['2026-10-09', 1.25], // Columbus Day 2026 Fri
    ['2026-10-12', 1.25], // Columbus Day 2026 (2nd Mon Oct)
    ['2026-10-13', 1.25], // Columbus Day 2026 Tue
    ['2026-10-14', 1.0], // ordinary October
    ['2026-11-10', 1.1], // Veterans Day eve
    ['2026-11-11', 1.1], // Veterans Day
    ['2026-11-26', 1.5], // Thanksgiving
    ['2026-12-25', 1.6], // winter break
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

  // Feature: crowd-calendar, Property 32: Rule-computed floating holiday priors hold across years
  it('Property 32: MLK, Presidents Day week, and Columbus Day stay elevated across 2024-2040', () => {
    function nthMonday(year: number, month: number, n: number): number {
      const d = new Date(Date.UTC(year, month, 1));
      let count = 0;
      while (d.getUTCMonth() === month) {
        if (d.getUTCDay() === 1) {
          count++;
          if (count === n) return d.getUTCDate();
        }
        d.setUTCDate(d.getUTCDate() + 1);
      }
      throw new Error('not found');
    }

    fc.assert(
      fc.property(fc.integer({ min: 2024, max: 2040 }), (year) => {
        const mlk = nthMonday(year, 0, 3);
        const pres = nthMonday(year, 1, 3);
        const col = nthMonday(year, 9, 2);

        const mlkKey = `${year}-01-${String(mlk).padStart(2, '0')}`;
        const presKey = `${year}-02-${String(pres).padStart(2, '0')}`;
        const colKey = `${year}-10-${String(col).padStart(2, '0')}`;

        // MLK overrides January off-peak 0.8
        expect(seasonalPrior(mlkKey)).toBeGreaterThanOrEqual(1.2);
        // Presidents' Day week
        expect(seasonalPrior(presKey)).toBeGreaterThanOrEqual(1.25);
        // Columbus Day
        expect(seasonalPrior(colKey)).toBeGreaterThanOrEqual(1.25);
      }),
      { numRuns: 100 },
    );
  });
});
