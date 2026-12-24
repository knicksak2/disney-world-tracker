/**
 * Pure math for seasonal priors.
 * Rule-computed per year so it never goes stale.
 */

function getEaster(year: number): Date {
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

function getNthWeekday(year: number, month: number, weekday: number, n: number): Date {
  const date = new Date(Date.UTC(year, month, 1));
  let count = 0;
  while (date.getUTCMonth() === month) {
    if (date.getUTCDay() === weekday) {
      count++;
      if (count === n) return new Date(date);
    }
    date.setUTCDate(date.getUTCDate() + 1);
  }
  // Fallback to last occurrence if n is very large
  date.setUTCDate(date.getUTCDate() - 1);
  while (date.getUTCDay() !== weekday) {
    date.setUTCDate(date.getUTCDate() - 1);
  }
  return date;
}

const DAY_MS = 86_400_000;

/**
 * The R22 rule that sets a date's seasonal prior (crowd-calendar R23.3). `jan_offpeak`
 * is the January-after-the-break fallback; ordinary dates have no key (null).
 */
export type SeasonalEventKey =
  | 'winter_break'
  | 'thanksgiving'
  | 'easter_spring_break'
  | 'independence_day'
  | 'summer'
  | 'memorial_day'
  | 'labor_day'
  | 'presidents_day'
  | 'columbus_day'
  | 'mid_march'
  | 'mlk'
  | 'mardi_gras'
  | 'veterans_day'
  | 'jan_offpeak';

interface SeasonalRuleMatch {
  key: SeasonalEventKey;
  multiplier: number;
}

function isJanuaryOffPeak(dateStr: string): boolean {
  const date = new Date(`${dateStr}T00:00:00Z`);
  return date.getUTCMonth() === 0 && date.getUTCDate() > 5;
}

/** Every R22 holiday/break window the date falls in, in source (tie-break) order. */
function matchSeasonalRules(dateStr: string): SeasonalRuleMatch[] {
  const date = new Date(`${dateStr}T00:00:00Z`);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const time = date.getTime();

  const matches: SeasonalRuleMatch[] = [];

  // Winter break (~Dec 20 to Jan 5)
  if ((month === 11 && day >= 20) || (month === 0 && day <= 5)) {
    matches.push({ key: 'winter_break', multiplier: 1.6 });
  }

  // Thanksgiving window (4th Thursday in Nov): [Thu - 4d, Thu + 3d]
  const thanksgiving = getNthWeekday(year, 10, 4, 4).getTime();
  if (time >= thanksgiving - 4 * DAY_MS && time <= thanksgiving + 3 * DAY_MS) {
    matches.push({ key: 'thanksgiving', multiplier: 1.5 });
  }

  // Easter-anchored Spring Break: [Easter - 14d, Easter + 7d]
  const easter = getEaster(year).getTime();
  if (time >= easter - 14 * DAY_MS && time <= easter + 7 * DAY_MS) {
    matches.push({ key: 'easter_spring_break', multiplier: 1.4 });
  }

  // Independence Day peak (Jul 3-5)
  if (month === 6 && day >= 3 && day <= 5) {
    matches.push({ key: 'independence_day', multiplier: 1.4 });
  }

  // Summer break (~June 15 to Aug 15)
  if ((month === 5 && day >= 15) || month === 6 || (month === 7 && day <= 15)) {
    matches.push({ key: 'summer', multiplier: 1.3 });
  }

  // Memorial Day (last Monday in May): |d - Memorial| < 3d
  const memorialDay = getNthWeekday(year, 4, 1, 5).getTime();
  if (Math.abs(time - memorialDay) < 3 * DAY_MS) {
    matches.push({ key: 'memorial_day', multiplier: 1.3 });
  }

  // Labor Day (1st Monday in Sep): |d - Labor| < 3d
  const laborDay = getNthWeekday(year, 8, 1, 1).getTime();
  if (Math.abs(time - laborDay) < 3 * DAY_MS) {
    matches.push({ key: 'labor_day', multiplier: 1.3 });
  }

  // Presidents' Day / Northeast Winter Break (3rd Monday in Feb): [Mon - 3d, Mon + 6d]
  const presidentsDay = getNthWeekday(year, 1, 1, 3).getTime();
  if (time >= presidentsDay - 3 * DAY_MS && time <= presidentsDay + 6 * DAY_MS) {
    matches.push({ key: 'presidents_day', multiplier: 1.25 });
  }

  // Columbus / Indigenous Peoples' Day (2nd Monday in Oct): [Mon - 3d, Mon + 1d]
  const columbusDay = getNthWeekday(year, 9, 1, 2).getTime();
  if (time >= columbusDay - 3 * DAY_MS && time <= columbusDay + 1 * DAY_MS) {
    matches.push({ key: 'columbus_day', multiplier: 1.25 });
  }

  // Mid-March Spring Break floor (Mar 10-25) for years when Easter falls late
  if (month === 2 && day >= 10 && day <= 25) {
    matches.push({ key: 'mid_march', multiplier: 1.2 });
  }

  // MLK Weekend (3rd Monday in Jan): [Mon - 3d, Mon] (overrides Jan 0.8 off-peak)
  const mlkDay = getNthWeekday(year, 0, 1, 3).getTime();
  if (time >= mlkDay - 3 * DAY_MS && time <= mlkDay) {
    matches.push({ key: 'mlk', multiplier: 1.2 });
  }

  // Mardi Gras (Shrove Tuesday = Easter - 47d): [Tue - 3d, Tue]
  const mardiGras = easter - 47 * DAY_MS;
  if (time >= mardiGras - 3 * DAY_MS && time <= mardiGras) {
    matches.push({ key: 'mardi_gras', multiplier: 1.15 });
  }

  // Veterans Day (Nov 10-11)
  if (month === 10 && (day === 10 || day === 11)) {
    matches.push({ key: 'veterans_day', multiplier: 1.1 });
  }

  return matches;
}

/**
 * Returns a rule-computed seasonal prior multiplier (~[0.8, 1.6]) for a given date (R22.2).
 * All floating holidays and break windows are computed algorithmically per year.
 * Overlapping holiday windows take the maximum multiplier before falling back to
 * off-peak January (0.8) or neutral (1.0).
 */
export function seasonalPrior(dateStr: string): number {
  const matches = matchSeasonalRules(dateStr);
  if (matches.length > 0) {
    return Math.max(...matches.map((m) => m.multiplier));
  }

  // Off-peak (January after the break). September is ordinary (1.0) per
  // crowd-calendar R21.5: observed September crowds ran 0.97-1.05x the
  // ordinary Oct-Dec days at all four parks in 2026.
  if (isJanuaryOffPeak(dateStr)) return 0.8;

  return 1.0;
}

/**
 * The key of the rule that sets `seasonalPrior(dateStr)` (R23.3): the first match (source
 * order) carrying the maximum multiplier, else `'jan_offpeak'` for Jan 6-31, else null
 * (an ordinary date with the neutral 1.0 prior).
 */
export function seasonalEventKey(dateStr: string): SeasonalEventKey | null {
  let best: SeasonalRuleMatch | null = null;
  for (const m of matchSeasonalRules(dateStr)) {
    if (best === null || m.multiplier > best.multiplier) best = m;
  }
  if (best !== null) return best.key;
  if (isJanuaryOffPeak(dateStr)) return 'jan_offpeak';
  return null;
}
