import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { seasonalEventKey, seasonalPrior } from '../seasonalPrior.js';

// Frozen copy of seasonalPrior (and its private helpers) as it stood before the R23
// rule-table refactor. The refactored function must match it on every day.
function getEasterFrozen(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31) - 1;
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month, day));
}

function getNthWeekdayFrozen(year: number, month: number, weekday: number, n: number): Date {
  const date = new Date(Date.UTC(year, month, 1));
  let count = 0;
  while (date.getUTCMonth() === month) {
    if (date.getUTCDay() === weekday) {
      count++;
      if (count === n) return new Date(date);
    }
    date.setUTCDate(date.getUTCDate() + 1);
  }
  date.setUTCDate(date.getUTCDate() - 1);
  while (date.getUTCDay() !== weekday) {
    date.setUTCDate(date.getUTCDate() - 1);
  }
  return date;
}

function seasonalPriorFrozen(dateStr: string): number {
  const DAY_MS = 86_400_000;
  const getEaster = getEasterFrozen;
  const getNthWeekday = getNthWeekdayFrozen;
  const date = new Date(`${dateStr}T00:00:00Z`);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const time = date.getTime();

  const matches: number[] = [];

  // Winter break (~Dec 20 to Jan 5)
  if ((month === 11 && day >= 20) || (month === 0 && day <= 5)) {
    matches.push(1.6);
  }

  // Thanksgiving window (4th Thursday in Nov): [Thu - 4d, Thu + 3d]
  const thanksgiving = getNthWeekday(year, 10, 4, 4).getTime();
  if (time >= thanksgiving - 4 * DAY_MS && time <= thanksgiving + 3 * DAY_MS) {
    matches.push(1.5);
  }

  // Easter-anchored Spring Break: [Easter - 14d, Easter + 7d]
  const easter = getEaster(year).getTime();
  if (time >= easter - 14 * DAY_MS && time <= easter + 7 * DAY_MS) {
    matches.push(1.4);
  }

  // Independence Day peak (Jul 3-5)
  if (month === 6 && day >= 3 && day <= 5) {
    matches.push(1.4);
  }

  // Summer break (~June 15 to Aug 15)
  if ((month === 5 && day >= 15) || month === 6 || (month === 7 && day <= 15)) {
    matches.push(1.3);
  }

  // Memorial Day (last Monday in May): |d - Memorial| < 3d
  const memorialDay = getNthWeekday(year, 4, 1, 5).getTime();
  if (Math.abs(time - memorialDay) < 3 * DAY_MS) {
    matches.push(1.3);
  }

  // Labor Day (1st Monday in Sep): |d - Labor| < 3d
  const laborDay = getNthWeekday(year, 8, 1, 1).getTime();
  if (Math.abs(time - laborDay) < 3 * DAY_MS) {
    matches.push(1.3);
  }

  // Presidents' Day / Northeast Winter Break (3rd Monday in Feb): [Mon - 3d, Mon + 6d]
  const presidentsDay = getNthWeekday(year, 1, 1, 3).getTime();
  if (time >= presidentsDay - 3 * DAY_MS && time <= presidentsDay + 6 * DAY_MS) {
    matches.push(1.25);
  }

  // Columbus / Indigenous Peoples' Day (2nd Monday in Oct): [Mon - 3d, Mon + 1d]
  const columbusDay = getNthWeekday(year, 9, 1, 2).getTime();
  if (time >= columbusDay - 3 * DAY_MS && time <= columbusDay + 1 * DAY_MS) {
    matches.push(1.25);
  }

  // Mid-March Spring Break floor (Mar 10-25) for years when Easter falls late
  if (month === 2 && day >= 10 && day <= 25) {
    matches.push(1.2);
  }

  // MLK Weekend (3rd Monday in Jan): [Mon - 3d, Mon] (overrides Jan 0.8 off-peak)
  const mlkDay = getNthWeekday(year, 0, 1, 3).getTime();
  if (time >= mlkDay - 3 * DAY_MS && time <= mlkDay) {
    matches.push(1.2);
  }

  // Mardi Gras (Shrove Tuesday = Easter - 47d): [Tue - 3d, Tue]
  const mardiGras = easter - 47 * DAY_MS;
  if (time >= mardiGras - 3 * DAY_MS && time <= mardiGras) {
    matches.push(1.15);
  }

  // Veterans Day (Nov 10-11)
  if (month === 10 && (day === 10 || day === 11)) {
    matches.push(1.1);
  }

  if (matches.length > 0) {
    return Math.max(...matches);
  }

  if (month === 0 && day > 5) return 0.8;

  return 1.0;
}

function everyDayKey(fromKey: string, toKey: string): string[] {
  const out: string[] = [];
  const end = Date.parse(`${toKey}T00:00:00Z`);
  for (let t = Date.parse(`${fromKey}T00:00:00Z`); t <= end; t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

const ALL_DAYS_2020_2035 = everyDayKey('2020-01-01', '2035-12-31');

describe('seasonalPrior rule-table refactor (R23.3)', () => {
  it('matches the frozen pre-refactor implementation on every day 2020-01-01..2035-12-31', () => {
    expect(ALL_DAYS_2020_2035.length).toBe(5844);
    const mismatches = ALL_DAYS_2020_2035.filter((d) => seasonalPrior(d) !== seasonalPriorFrozen(d));
    expect(mismatches).toEqual([]);
  });
});

describe('seasonalEventKey (R23.3)', () => {
  it.each([
    ['2026-11-26', 'thanksgiving'],
    ['2026-10-12', 'columbus_day'],
    ['2026-11-11', 'veterans_day'],
    ['2026-07-04', 'independence_day'], // beats summer (1.4 > 1.3)
    ['2027-01-10', 'jan_offpeak'],
    ['2026-09-15', null],
  ])('%s -> %s', (date, expected) => {
    expect(seasonalEventKey(date)).toBe(expected);
  });

  it('is null exactly when seasonalPrior is the neutral 1.0, for every day 2020-2035', () => {
    const disagreements = ALL_DAYS_2020_2035.filter(
      (d) => (seasonalEventKey(d) === null) !== (seasonalPrior(d) === 1.0),
    );
    expect(disagreements).toEqual([]);
  });
});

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
