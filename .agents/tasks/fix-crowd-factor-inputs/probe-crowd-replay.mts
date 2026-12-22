// Read-only planning probe: replays computeRawForecast (no R4.3 term) for
// Sep 1..Dec 18 2026 with the old hard-coded inputs and candidate trailing windows.
// Run from the worktree root: npx tsx <this file>
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const WT = 'c:/Users/knick/dev/disney-app/.worktrees/fix-crowd-factor-inputs';
const require = createRequire(`${WT}/package.json`);
const { Client } = require('pg');
const cf = await import(`file:///${WT}/apps/api/src/services/intelligence/crowdForecast.ts`);
const sp = await import(`file:///${WT}/apps/api/src/services/intelligence/seasonalPrior.ts`);

const envLine = readFileSync('c:/Users/knick/dev/disney-app/apps/api/.env.dev', 'utf8')
  .split(/\r?\n/).find((l) => l.startsWith('DATABASE_URL='))!;
const cs = envLine.slice(13).replace(/^"|"$/g, '');
const c = new Client({ connectionString: cs, statement_timeout: 60000, query_timeout: 65000, connectionTimeoutMillis: 20000 });
await c.connect();
await c.query("SET statement_timeout = '60s'");
await c.query('SET default_transaction_read_only = on');
const PARKS = ['Magic Kingdom', 'EPCOT', 'Hollywood Studios', 'Animal Kingdom'];
const sched = (await c.query(`SELECT park, to_char(date,'YYYY-MM-DD') d, open_time, close_time, extended_evening, ll_multipass_price_cents FROM park_schedule_signals WHERE park = ANY($1)`, [PARKS])).rows;
const pci = (await c.query(`SELECT park, to_char(date,'YYYY-MM-DD') d, crowd_index, source FROM park_crowd_index WHERE park = ANY($1)`, [PARKS])).rows;
await c.end();

const day = (s: string) => Date.parse(`${s}T00:00:00Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const median = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); const n = a.length; return n === 0 ? null : n % 2 ? a[(n - 1) / 2]! : (a[n / 2 - 1]! + a[n / 2]!) / 2; };
const schedBy = new Map<string, any>(); for (const r of sched) schedBy.set(`${r.park}|${r.d}`, r);
const hoursOf = (r: any) => (r?.open_time && r?.close_time ? (new Date(r.close_time).getTime() - new Date(r.open_time).getTime()) / 3600000 : null);

type V = { name: string; priceW: number | null; hoursW: number | null; minFrac: number; alpha?: number };
const variants: V[] = (process.env.ONLY ? [] : []).concat([
  { name: 'old', priceW: null, hoursW: null, minFrac: 0 },
  { name: 'p14_h28', priceW: 14, hoursW: 28, minFrac: 0.5 },
  { name: 'p28_h28', priceW: 28, hoursW: 28, minFrac: 0.5 },
  { name: 'p28_h56', priceW: 28, hoursW: 56, minFrac: 0.5 },
  { name: 'p56_h56', priceW: 56, hoursW: 56, minFrac: 0.5 },
  { name: 'p28_h28_a50', priceW: 28, hoursW: 28, minFrac: 0.5, alpha: 0.5 },
  { name: 'p28_h28_a25', priceW: 28, hoursW: 28, minFrac: 0.5, alpha: 0.25 },
  { name: 'p28_h28_a0', priceW: 28, hoursW: 28, minFrac: 0.5, alpha: 0 },
  { name: 'p14_h28_a50', priceW: 14, hoursW: 28, minFrac: 0.5, alpha: 0.5 },
  { name: 'old_a50', priceW: null, hoursW: null, minFrac: 0, alpha: 0.5 },
]);
const LEAD = 3;
const out: any[] = [];
for (const park of PARKS) {
  for (let t = day('2026-09-01'); t <= day('2026-12-18'); t += 86400000) {
    const D = iso(t);
    const obs = pci.find((r: any) => r.park === park && r.d === D && r.source === 'observed');
    if (!obs) continue;
    const capture = t - LEAD * 86400000;
    const s = schedBy.get(`${park}|${D}`);
    const openHours = hoursOf(s) ?? 12;
    const season = sp.seasonalPrior(D);
    const target = new Date(`${D}T12:00:00-04:00`);
    const tm = target.getMonth() + 1; const lo = tm === 1 ? 12 : tm - 1; const hi = tm === 12 ? 1 : tm + 1;
    const hist = pci.filter((r: any) => r.park === park && day(r.d) < capture && r.crowd_index != null && [lo, tm, hi].includes(Number(r.d.slice(5, 7))))
      .map((r: any) => ({ date: new Date(`${r.d}T00:00:00Z`), crowd_index: Number(r.crowd_index) }));
    const comps = cf.selectComparableIndices(target, hist);
    const historyEstimate = comps.length ? comps.reduce((a: number, b: number) => a + b, 0) / comps.length : null;
    const price = s?.ll_multipass_price_cents ? s.ll_multipass_price_cents / 100 : null;
    for (const v of variants) {
      let tPrice: number | null = 25; let tHours = 12;
      if (v.priceW) {
        const ps: number[] = []; const hs: number[] = [];
        for (let k = 1; k <= v.priceW; k++) { const r = schedBy.get(`${park}|${iso(t - k * 86400000)}`); if (r?.ll_multipass_price_cents) ps.push(r.ll_multipass_price_cents / 100); }
        for (let k = 1; k <= v.hoursW!; k++) { const h = hoursOf(schedBy.get(`${park}|${iso(t - k * 86400000)}`)); if (h != null && h > 0) hs.push(h); }
        tPrice = ps.length >= v.priceW * v.minFrac ? median(ps) : null;
        const mh = hs.length >= v.hoursW! * v.minFrac ? median(hs) : null;
        tHours = mh ?? openHours; // missing history -> neutral (ratio 1)
      }
      const llM = price && tPrice ? Math.max(0.7, Math.min(1.4, price / tPrice)) : 1;
      const hM = Math.max(0.9, Math.min(1.2, openHours / tHours));
      const raw = cf.forecastIndex({ typicalContinuous: 1, llMultipassPrice: price, trailingMedianPrice: tPrice, openHours, typicalOpenHours: tHours, extendedEvening: s?.extended_evening ?? false, seasonalPriorValue: v.alpha !== undefined && price ? Math.pow(season, v.alpha) : season, historyEstimate, comparableSampleCount: comps.length, biasCorrection: 0 });
      out.push({ park, m: D.slice(0, 7), v: v.name, raw, obs: Number(obs.crowd_index), llM, hM, llCap: llM >= 1.4 || llM <= 0.7, hCap: hM >= 1.2 || hM <= 0.9 });
    }
  }
}
const groups = new Map<string, any[]>();
for (const r of out) { const k = `${r.park}|${r.m}|${r.v}`; (groups.get(k) ?? groups.set(k, []).get(k)!).push(r); }
const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const rows: string[] = ['park|month|variant|n|avgRaw|avgObs|raw/obs|MAE|bias|avgLL|avgH|llCap%|hCap%'];
for (const [k, rs] of groups) {
  const ar = avg(rs.map((r) => r.raw)); const ao = avg(rs.map((r) => r.obs));
  rows.push([k, rs.length, ar.toFixed(3), ao.toFixed(3), (ar / ao).toFixed(2), avg(rs.map((r) => Math.abs(r.raw - r.obs))).toFixed(3), avg(rs.map((r) => r.raw - r.obs)).toFixed(3), avg(rs.map((r) => r.llM)).toFixed(2), avg(rs.map((r) => r.hM)).toFixed(2), Math.round(100 * avg(rs.map((r) => (r.llCap ? 1 : 0)))), Math.round(100 * avg(rs.map((r) => (r.hCap ? 1 : 0))))].join('|'));
}
// whole-window per park/variant
const pv = new Map<string, any[]>();
for (const r of out) { const k = `${r.park}|ALL|${r.v}`; (pv.get(k) ?? pv.set(k, []).get(k)!).push(r); }
for (const [k, rs] of pv) { const ar = avg(rs.map((r) => r.raw)); const ao = avg(rs.map((r) => r.obs)); rows.push([k, rs.length, ar.toFixed(3), ao.toFixed(3), (ar / ao).toFixed(2), avg(rs.map((r) => Math.abs(r.raw - r.obs))).toFixed(3), avg(rs.map((r) => r.raw - r.obs)).toFixed(3), '', '', '', ''].join('|')); }
console.log(rows.join('\n'));

