// Read-only planning probe 3: wait-side replay. For every scored wait_forecast_log
// row (Sep 1..Dec 18 2026) rescales the logged prediction by newRaw/oldRaw, where
// both raws are reconstructed computeRawForecast values (no R4.3 term) at the row's
// lead. Run from the worktree root: npx tsx <this file>
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const WT = 'c:/Users/knick/dev/disney-app/.worktrees/fix-crowd-factor-inputs';
const require = createRequire(`${WT}/package.json`);
const { Client } = require('pg');
const cf = await import(`file:///${WT}/apps/api/src/services/intelligence/crowdForecast.ts`);
const sp = await import(`file:///${WT}/apps/api/src/services/intelligence/seasonalPrior.ts`);
const cs = readFileSync('c:/Users/knick/dev/disney-app/apps/api/.env.dev', 'utf8').split(/\r?\n/).find((l) => l.startsWith('DATABASE_URL='))!.slice(13).replace(/^"|"$/g, '');
const c = new Client({ connectionString: cs, statement_timeout: 60000, query_timeout: 65000, connectionTimeoutMillis: 20000 });
await c.connect();
await c.query("SET statement_timeout = '60s'");
await c.query('SET default_transaction_read_only = on');
const PARKS = ['Magic Kingdom', 'EPCOT', 'Hollywood Studios', 'Animal Kingdom'];
const sched = (await c.query(`SELECT park, to_char(date,'YYYY-MM-DD') d, open_time, close_time, extended_evening, ll_multipass_price_cents FROM park_schedule_signals WHERE park = ANY($1)`, [PARKS])).rows;
const pci = (await c.query(`SELECT park, to_char(date,'YYYY-MM-DD') d, crowd_index, source FROM park_crowd_index WHERE park = ANY($1)`, [PARKS])).rows;
const wl = (await c.query(`SELECT e.park, to_char(l.date,'YYYY-MM-DD') d, l.lead_days, l.predicted_wait_minutes p, l.observed_wait_minutes o FROM wait_forecast_log l JOIN experiences e ON e.id = l.experience_id WHERE l.date BETWEEN '2026-09-01' AND '2026-12-18' AND l.error IS NOT NULL AND e.park = ANY($1)`, [PARKS])).rows;
await c.end();
const day = (s: string) => Date.parse(`${s}T00:00:00Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const median = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); const n = a.length; return n === 0 ? null : n % 2 ? a[(n - 1) / 2]! : (a[n / 2 - 1]! + a[n / 2]!) / 2; };
const schedBy = new Map<string, any>(); for (const r of sched) schedBy.set(`${r.park}|${r.d}`, r);
const hoursOf = (r: any) => (r?.open_time && r?.close_time ? (new Date(r.close_time).getTime() - new Date(r.open_time).getTime()) / 3600000 : null);
type V = { name: string; W: number | null; alpha: number; sep1?: boolean };
const variants: V[] = [{ name: 'old', W: null, alpha: 1 }, { name: 'w28_a1', W: 28, alpha: 1 }, { name: 'w14_a1', W: 14, alpha: 1 }, { name: 'w28_sep1', W: 28, alpha: 1, sep1: true }, { name: 'w14_sep1', W: 14, alpha: 1, sep1: true }];
const rawCache = new Map<string, number>();
function raw(park: string, D: string, lead: number, v: V): number {
  const key = `${park}|${D}|${lead}|${v.name}`; const hit = rawCache.get(key); if (hit !== undefined) return hit;
  const t = day(D); const capture = t - lead * 86400000; const s = schedBy.get(`${park}|${D}`);
  const openHours = hoursOf(s) ?? 12; const season0 = sp.seasonalPrior(D); const season = v.sep1 && D.slice(5, 7) === '09' && season0 === 0.8 ? 1.0 : season0;
  const target = new Date(`${D}T12:00:00-04:00`);
  const tm = target.getMonth() + 1; const lo = tm === 1 ? 12 : tm - 1; const hi = tm === 12 ? 1 : tm + 1;
  const hist = pci.filter((r: any) => r.park === park && day(r.d) < capture && r.crowd_index != null && [lo, tm, hi].includes(Number(r.d.slice(5, 7)))).map((r: any) => ({ date: new Date(`${r.d}T00:00:00Z`), crowd_index: Number(r.crowd_index) }));
  const comps = cf.selectComparableIndices(target, hist);
  const historyEstimate = comps.length ? comps.reduce((a: number, b: number) => a + b, 0) / comps.length : null;
  const price = s?.ll_multipass_price_cents ? s.ll_multipass_price_cents / 100 : null;
  let tPrice: number | null = 25; let tHours = 12;
  if (v.W) {
    const ps: number[] = []; const hs: number[] = [];
    for (let k = 1; k <= v.W; k++) { const r = schedBy.get(`${park}|${iso(t - k * 86400000)}`); if (r?.ll_multipass_price_cents) ps.push(r.ll_multipass_price_cents / 100); const h = hoursOf(r); if (h != null && h > 0) hs.push(h); }
    tPrice = ps.length >= v.W / 2 ? median(ps) : null; tHours = (hs.length >= v.W / 2 ? median(hs) : null) ?? openHours;
  }
  const seasonal = price ? Math.pow(season, v.alpha) : season;
  const r = cf.forecastIndex({ typicalContinuous: 1, llMultipassPrice: price, trailingMedianPrice: tPrice, openHours, typicalOpenHours: tHours, extendedEvening: s?.extended_evening ?? false, seasonalPriorValue: seasonal, historyEstimate, comparableSampleCount: comps.length, biasCorrection: 0 });
  rawCache.set(key, r); return r;
}
const g = new Map<string, { n: number; r: number; o: number; ae: number }>();
for (const park of PARKS) for (let t = day('2026-09-01'); t <= day('2026-12-18'); t += 86400000) {
  const D = iso(t); const obs = pci.find((r: any) => r.park === park && r.d === D && r.source === 'observed'); if (!obs) continue;
  for (const v of variants) for (const lead of [1, 3, 7]) {
    const rr = raw(park, D, lead, v); const o = Number(obs.crowd_index);
    const buckets = [D.slice(0, 7), 'ALL']; if (D >= '2026-11-15') buckets.push('F5');
    for (const b of buckets) { const k = `${park}|${b}|L${lead}|${v.name}`; const a = g.get(k) ?? { n: 0, r: 0, o: 0, ae: 0 }; a.n++; a.r += rr; a.o += o; a.ae += Math.abs(rr - o); g.set(k, a); }
  }
}
const lines = ['park|bucket|lead|variant|n|raw/obs|crowdMAE'];
for (const [k, a] of [...g].sort()) if (k.includes('|L3|') || k.includes('|F5|') || k.includes('|ALL|')) lines.push([k, a.n, (a.r / a.o).toFixed(2), (a.ae / a.n).toFixed(3)].join('|'));
console.log(lines.join('\n'));
