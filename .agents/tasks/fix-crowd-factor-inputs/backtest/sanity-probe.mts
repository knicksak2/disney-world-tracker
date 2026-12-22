// Read-only: investigate the backtest sanity check. Prints the dispersion of
// (oldRaw - logged forecast_index) at lead 3 per park x month, and the current
// crowd_forecast_accuracy rows. Run from the worktree root: npx tsx <this file>
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const WT = 'c:/Users/knick/dev/disney-app/.worktrees/fix-crowd-factor-inputs';
const BT = 'c:/Users/knick/dev/disney-app/.agents/tasks/fix-crowd-factor-inputs/backtest';
const require = createRequire(`${WT}/package.json`);
const { Client } = require('pg');
const cf = await import(`file:///${WT}/apps/api/src/services/intelligence/crowdForecast.ts`);
const cfi = await import(`file:///${WT}/apps/api/src/services/intelligence/crowdFactorInputs.ts`);
const spOld = await import(`file:///${BT}/seasonalPrior.base.ts`);
const PARKS = ['Magic Kingdom', 'EPCOT', 'Hollywood Studios', 'Animal Kingdom'];
const cs = readFileSync('c:/Users/knick/dev/disney-app/apps/api/.env.dev', 'utf8').split(/\r?\n/).find((l) => l.startsWith('DATABASE_URL='))!.slice(13).replace(/^"|"$/g, '');
const c = new Client({ connectionString: cs, statement_timeout: 60000, query_timeout: 65000, connectionTimeoutMillis: 20000 });
await c.connect();
await c.query("SET statement_timeout = '60s'");
await c.query('SET default_transaction_read_only = on');
const sched = (await c.query(`SELECT park, to_char(date,'YYYY-MM-DD') AS d, open_time, close_time, extended_evening, ll_multipass_price_cents FROM park_schedule_signals WHERE park = ANY($1) AND date BETWEEN '2026-07-01' AND '2026-12-18'`, [PARKS])).rows;
const pci = (await c.query(`SELECT park, to_char(date,'YYYY-MM-DD') AS d, crowd_index, source, sample_count FROM park_crowd_index WHERE park = ANY($1)`, [PARKS])).rows;
const cfl = (await c.query(`SELECT park, to_char(date,'YYYY-MM-DD') AS d, lead_days, forecast_index, observed_index FROM crowd_forecast_log WHERE date BETWEEN '2026-09-01' AND '2026-12-18' AND park = ANY($1)`, [PARKS])).rows;
const acc = (await c.query(`SELECT park, lead_days, mae, bias, sample_count FROM crowd_forecast_accuracy WHERE park = ANY($1) ORDER BY park, lead_days`, [PARKS])).rows;
await c.end();
const day = (s: string) => Date.parse(`${s}T00:00:00Z`);
const schedBy = new Map<string, any>();
for (const r of sched) schedBy.set(`${r.park}|${r.d}`, { open_time: r.open_time ? new Date(r.open_time) : null, close_time: r.close_time ? new Date(r.close_time) : null, ll_multipass_price_cents: r.ll_multipass_price_cents == null ? null : Number(r.ll_multipass_price_cents), extended_evening: !!r.extended_evening });
function oldRaw(park: string, D: string, lead: number) {
  const capture = day(D) - lead * 86400000; const target = new Date(`${D}T12:00:00-04:00`);
  const tm = Number(D.slice(5, 7)); const lo = tm === 1 ? 12 : tm - 1; const hi = tm === 12 ? 1 : tm + 1;
  const rows = pci.filter((r: any) => r.park === park && r.crowd_index != null && day(r.d) < capture && [lo, tm, hi].includes(Number(r.d.slice(5, 7)))).map((r: any) => ({ date: new Date(`${r.d}T00:00:00Z`), crowd_index: Number(r.crowd_index) }));
  const comps: number[] = cf.selectComparableIndices(target, rows);
  const s = schedBy.get(`${park}|${D}`); const hours = s ? cfi.openHoursOf(s) : null;
  return cf.forecastIndex({ typicalContinuous: 1, llMultipassPrice: s?.ll_multipass_price_cents ? s.ll_multipass_price_cents / 100 : null, trailingMedianPrice: 25, openHours: hours ?? 12, typicalOpenHours: 12, extendedEvening: s?.extended_evening ?? false, seasonalPriorValue: spOld.seasonalPrior(D), historyEstimate: comps.length ? comps.reduce((a, b) => a + b, 0) / comps.length : null, comparableSampleCount: comps.length, biasCorrection: 0 });
}
const q = (xs: number[], p: number) => { const a = [...xs].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(p * (a.length - 1)))]!; };
console.log('| park | month | n | p10 | p25 | median | p75 | p90 | logged - observed (mean) | oldRaw - observed (mean) |');
console.log('|---|---|---|---|---|---|---|---|---|---|');
for (const park of PARKS) for (const m of ['09', '10', '11', '12']) {
  const rows = cfl.filter((r: any) => r.park === park && Number(r.lead_days) === 3 && r.d.slice(5, 7) === m && schedBy.has(`${park}|${r.d}`));
  const diffs = rows.map((r: any) => oldRaw(park, r.d, 3) - Number(r.forecast_index));
  const withObs = rows.filter((r: any) => r.observed_index != null);
  const lo = withObs.reduce((a: number, r: any) => a + Number(r.forecast_index) - Number(r.observed_index), 0) / Math.max(1, withObs.length);
  const ro = withObs.reduce((a: number, r: any) => a + oldRaw(park, r.d, 3) - Number(r.observed_index), 0) / Math.max(1, withObs.length);
  console.log(`| ${park} | ${m} | ${diffs.length} | ${[0.1, 0.25, 0.5, 0.75, 0.9].map((p) => q(diffs, p).toFixed(3)).join(' | ')} | ${lo.toFixed(3)} | ${ro.toFixed(3)} |`);
}
console.log('\ncrowd_forecast_accuracy today:');
console.log('| park | lead | mae | bias | n |'); console.log('|---|---|---|---|---|');
for (const a of acc) console.log(`| ${a.park} | ${a.lead_days} | ${Number(a.mae).toFixed(3)} | ${Number(a.bias).toFixed(3)} | ${a.sample_count} |`);
