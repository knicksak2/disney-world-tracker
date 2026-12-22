// Backtest of record for crowd-calendar R21 (FEAT-001). Read-only against Neon.
// Replays the crowd forecast (raw, no R7.4 calibration, no R4.3 term) for every
// (park, observed day D in Sep 1..Dec 18 2026, lead 1/3/7) and rescales every
// scored wait_forecast_log row by newRaw/oldRaw at the row's lead.
// Run from the worktree root: npx tsx <this file>
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const WT = 'c:/Users/knick/dev/disney-app/.worktrees/fix-crowd-factor-inputs';
const BT = 'c:/Users/knick/dev/disney-app/.agents/tasks/fix-crowd-factor-inputs/backtest';
const require = createRequire(`${WT}/package.json`);
const { Client } = require('pg');
const cf = await import(`file:///${WT}/apps/api/src/services/intelligence/crowdForecast.ts`);
const cfi = await import(`file:///${WT}/apps/api/src/services/intelligence/crowdFactorInputs.ts`);
const spNew = await import(`file:///${WT}/apps/api/src/services/intelligence/seasonalPrior.ts`);
const spOld = await import(`file:///${BT}/seasonalPrior.base.ts`);

const PARKS = ['Magic Kingdom', 'EPCOT', 'Hollywood Studios', 'Animal Kingdom'];
const Q1 = `SELECT park, to_char(date,'YYYY-MM-DD') AS d, open_time, close_time, extended_evening, ll_multipass_price_cents FROM park_schedule_signals WHERE park = ANY($1) AND date BETWEEN '2026-07-01' AND '2026-12-18'`;
const Q2 = `SELECT park, to_char(date,'YYYY-MM-DD') AS d, crowd_index, source, sample_count FROM park_crowd_index WHERE park = ANY($1)`;
const Q3 = `SELECT e.park, l.experience_id, to_char(l.date,'YYYY-MM-DD') AS d, l.hour, l.lead_days, l.predicted_wait_minutes, l.observed_wait_minutes FROM wait_forecast_log l JOIN experiences e ON e.id = l.experience_id WHERE l.date BETWEEN '2026-09-01' AND '2026-12-18' AND l.error IS NOT NULL AND e.park = ANY($1)`;
const Q4 = `SELECT park, to_char(date,'YYYY-MM-DD') AS d, lead_days, forecast_index FROM crowd_forecast_log WHERE date BETWEEN '2026-09-01' AND '2026-12-18' AND park = ANY($1)`;

const cs = readFileSync('c:/Users/knick/dev/disney-app/apps/api/.env.dev', 'utf8')
  .split(/\r?\n/).find((l) => l.startsWith('DATABASE_URL='))!.slice(13).replace(/^"|"$/g, '');
const c = new Client({ connectionString: cs, statement_timeout: 60000, query_timeout: 65000, connectionTimeoutMillis: 20000 });
await c.connect();
await c.query("SET statement_timeout = '60s'");
await c.query('SET default_transaction_read_only = on');
const ro = (await c.query('SHOW default_transaction_read_only')).rows[0];
const sched = (await c.query(Q1, [PARKS])).rows;
const pci = (await c.query(Q2, [PARKS])).rows;
const wl = (await c.query(Q3, [PARKS])).rows;
const cfl = (await c.query(Q4, [PARKS])).rows;
await c.end();
console.log(`connection default_transaction_read_only=${ro.default_transaction_read_only}; rows Q1=${sched.length} Q2=${pci.length} Q3=${wl.length} Q4=${cfl.length}`);

const DAY = 86_400_000;
const day = (s: string) => Date.parse(`${s}T00:00:00Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const median = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); const n = a.length; return n === 0 ? NaN : n % 2 ? a[(n - 1) / 2]! : (a[n / 2 - 1]! + a[n / 2]!) / 2; };

const schedByPark = new Map<string, any[]>();
const schedBy = new Map<string, any>();
for (const r of sched) {
  const row = { date: r.d, open_time: r.open_time ? new Date(r.open_time) : null, close_time: r.close_time ? new Date(r.close_time) : null, ll_multipass_price_cents: r.ll_multipass_price_cents == null ? null : Number(r.ll_multipass_price_cents), extended_evening: !!r.extended_evening };
  (schedByPark.get(r.park) ?? schedByPark.set(r.park, []).get(r.park)!).push(row);
  schedBy.set(`${r.park}|${r.d}`, row);
}
const pciByPark = new Map<string, any[]>();
for (const r of pci) if (r.crowd_index != null) (pciByPark.get(r.park) ?? pciByPark.set(r.park, []).get(r.park)!).push({ d: r.d, crowd_index: Number(r.crowd_index), source: r.source });
const observedBy = new Map<string, number>();
for (const r of pci) if (r.source === 'observed' && r.crowd_index != null) observedBy.set(`${r.park}|${r.d}`, Number(r.crowd_index));

const VARIANTS = ['old', 'inputs', 'inputsR25', 'shipped'] as const;
type Variant = typeof VARIANTS[number];

const histCache = new Map<string, { historyEstimate: number | null; n: number }>();
function history(park: string, D: string, lead: number) {
  const key = `${park}|${D}|${lead}`; const hit = histCache.get(key); if (hit) return hit;
  const capture = day(D) - lead * DAY;
  const target = new Date(`${D}T12:00:00-04:00`);
  const tm = Number(D.slice(5, 7)); const lo = tm === 1 ? 12 : tm - 1; const hi = tm === 12 ? 1 : tm + 1;
  const rows = (pciByPark.get(park) ?? []).filter((r) => day(r.d) < capture && [lo, tm, hi].includes(Number(r.d.slice(5, 7))))
    .map((r) => ({ date: new Date(`${r.d}T00:00:00Z`), crowd_index: r.crowd_index }));
  const comps: number[] = cf.selectComparableIndices(target, rows);
  const out = { historyEstimate: comps.length ? comps.reduce((a, b) => a + b, 0) / comps.length : null, n: comps.length };
  histCache.set(key, out); return out;
}

const rawCache = new Map<string, number>();
function raw(park: string, D: string, lead: number, v: Variant): number {
  const key = `${park}|${D}|${lead}|${v}`; const hit = rawCache.get(key); if (hit !== undefined) return hit;
  const h = history(park, D, lead);
  let r: number;
  if (v === 'old') {
    const s = schedBy.get(`${park}|${D}`);
    const hours = s ? cfi.openHoursOf(s) : null;
    r = cf.forecastIndex({
      typicalContinuous: 1.0,
      llMultipassPrice: s?.ll_multipass_price_cents ? s.ll_multipass_price_cents / 100 : null,
      trailingMedianPrice: 25, openHours: hours ?? 12, typicalOpenHours: 12,
      extendedEvening: s?.extended_evening ?? false, seasonalPriorValue: spOld.seasonalPrior(D),
      historyEstimate: h.historyEstimate, comparableSampleCount: h.n, biasCorrection: 0,
    });
  } else {
    const prior = v === 'shipped' ? spNew.seasonalPrior(D) : spOld.seasonalPrior(D);
    const f = cfi.buildForecastFeatures({ targetDateKey: D, scheduleRows: schedByPark.get(park) ?? [], seasonalPriorValue: prior, historyEstimate: h.historyEstimate, comparableSampleCount: h.n, biasCorrection: 0 });
    if (v === 'inputs') f.seasonalPriorValue = prior; // no R2.5 damping
    r = cf.forecastIndex(f);
  }
  rawCache.set(key, r); return r;
}

const MONTHS: Record<string, string> = { '09': 'Sep', '10': 'Oct', '11': 'Nov', '12': 'Dec1-18' };
const BUCKETS = ['Sep', 'Oct', 'Nov', 'Dec1-18', 'Sep-Dec', 'Nov15-Dec18'];
const bucketsOf = (D: string) => { const b = [MONTHS[D.slice(5, 7)]!, 'Sep-Dec']; if (D >= '2026-11-15') b.push('Nov15-Dec18'); return b; };
const f2 = (x: number) => x.toFixed(2); const f3 = (x: number) => x.toFixed(3);
const sg = (x: number, d = 2) => (x >= 0 ? '+' : '') + x.toFixed(d);

// ---- Sanity: old reconstruction vs logged crowd forecast at lead 3
const sanity = new Map<string, number[]>();
for (const r of cfl) {
  if (Number(r.lead_days) !== 3 || !schedBy.has(`${r.park}|${r.d}`)) continue;
  const k = `${r.park}|${MONTHS[r.d.slice(5, 7)]}`;
  (sanity.get(k) ?? sanity.set(k, []).get(k)!).push(raw(r.park, r.d, 3, 'old') - Number(r.forecast_index));
}
const out: string[] = [];
// Explanatory columns: logged forecast minus observed vs reconstructed old raw
// minus observed (days with an observed index). Their difference is the R7.4
// bias that was subtracted at capture, which may be negative.
const sanityObs = new Map<string, { n: number; logged: number; raw: number }>();
for (const r of cfl) {
  if (Number(r.lead_days) !== 3 || !schedBy.has(`${r.park}|${r.d}`)) continue;
  const o = observedBy.get(`${r.park}|${r.d}`); if (o == null) continue;
  const k = `${r.park}|${MONTHS[r.d.slice(5, 7)]}`; const a = sanityObs.get(k) ?? { n: 0, logged: 0, raw: 0 };
  a.n++; a.logged += Number(r.forecast_index) - o; a.raw += raw(r.park, r.d, 3, 'old') - o; sanityObs.set(k, a);
}
out.push('\n### Sanity: median(oldRaw - logged crowd_forecast_log.forecast_index), lead 3 (pre-registered bound [-0.05, 0.35])');
out.push('| park | month | n | median | in range | mean(logged - obs) | mean(oldRaw - obs) |'); out.push('|---|---|---|---|---|---|---|');
let sanityOk = true; const sanityMiss: string[] = [];
for (const park of PARKS) for (const m of ['Sep', 'Oct', 'Nov', 'Dec1-18']) {
  const xs = sanity.get(`${park}|${m}`) ?? []; const med = median(xs); const ok = xs.length > 0 && med >= -0.05 && med <= 0.35;
  if (!ok) { sanityOk = false; sanityMiss.push(`${park} ${m}`); }
  const so = sanityObs.get(`${park}|${m}`);
  out.push(`| ${park} | ${m} | ${xs.length} | ${sg(med, 3)} | ${ok ? 'yes' : 'NO'} | ${so ? sg(so.logged / so.n, 3) : '-'} | ${so ? sg(so.raw / so.n, 3) : '-'} |`);
}

// ---- Crowd replay
type CA = { n: number; obs: number; raw: Record<Variant, number>; ae: Record<Variant, number>; e: Record<Variant, number> };
const zero = () => ({ old: 0, inputs: 0, inputsR25: 0, shipped: 0 });
const crowd = new Map<string, CA>();
for (const park of PARKS) for (let t = day('2026-09-01'); t <= day('2026-12-18'); t += DAY) {
  const D = iso(t); const o = observedBy.get(`${park}|${D}`); if (o == null) continue;
  for (const lead of [1, 3, 7]) for (const b of bucketsOf(D)) {
    const k = `${park}|${b}|${lead}`; const a = crowd.get(k) ?? { n: 0, obs: 0, raw: zero(), ae: zero(), e: zero() };
    a.n++; a.obs += o;
    for (const v of VARIANTS) { const r = raw(park, D, lead, v); a.raw[v] += r; a.ae[v] += Math.abs(r - o); a.e[v] += r - o; }
    crowd.set(k, a);
  }
}
function crowdTables(lead: number) {
  out.push(`\n### Crowd, lead ${lead}: avg raw (raw/obs, ratio of means)`);
  out.push(`| park | bucket | n days | avg obs | ${VARIANTS.join(' | ')} |`); out.push(`|---|---|---|---|${VARIANTS.map(() => '---').join('|')}|`);
  for (const park of PARKS) for (const b of BUCKETS) { const a = crowd.get(`${park}|${b}|${lead}`); if (!a) continue;
    out.push(`| ${park} | ${b} | ${a.n} | ${f3(a.obs / a.n)} | ${VARIANTS.map((v) => `${f3(a.raw[v] / a.n)} (${f2(a.raw[v] / a.obs)})`).join(' | ')} |`); }
  out.push(`\n### Crowd, lead ${lead}: MAE / bias (raw - observed)`);
  out.push(`| park | bucket | n days | ${VARIANTS.join(' | ')} |`); out.push(`|---|---|---|${VARIANTS.map(() => '---').join('|')}|`);
  for (const park of PARKS) for (const b of BUCKETS) { const a = crowd.get(`${park}|${b}|${lead}`); if (!a) continue;
    out.push(`| ${park} | ${b} | ${a.n} | ${VARIANTS.map((v) => `${f3(a.ae[v] / a.n)} / ${sg(a.e[v] / a.n, 3)}`).join(' | ')} |`); }
}

// ---- Wait replay
type WA = { n: number; obs: number; p: Record<Variant, number>; ae: Record<Variant, number>; e: Record<Variant, number> };
const waits = new Map<string, WA>();
const leadsSeen = new Set<number>();
for (const r of wl) {
  const lead = Number(r.lead_days); leadsSeen.add(lead);
  const logged = Number(r.predicted_wait_minutes); const o = Number(r.observed_wait_minutes);
  const oldR = raw(r.park, r.d, lead, 'old');
  const preds = {} as Record<Variant, number>;
  for (const v of VARIANTS) preds[v] = v === 'old' ? logged : Math.max(0, Math.round(logged * raw(r.park, r.d, lead, v) / oldR));
  for (const b of bucketsOf(r.d)) for (const lk of ['all', String(lead)]) {
    const k = `${r.park}|${b}|${lk}`; const a = waits.get(k) ?? { n: 0, obs: 0, p: zero(), ae: zero(), e: zero() };
    a.n++; a.obs += o;
    for (const v of VARIANTS) { a.p[v] += preds[v]; a.ae[v] += Math.abs(preds[v] - o); a.e[v] += preds[v] - o; }
    waits.set(k, a);
  }
}
function waitTable(lk: string) {
  out.push(`\n### Waits, lead ${lk === 'all' ? 'pooled' : lk}: avg pred / MAE / bias (minutes)`);
  out.push(`| park | bucket | n | avg obs | ${VARIANTS.join(' | ')} |`); out.push(`|---|---|---|---|${VARIANTS.map(() => '---').join('|')}|`);
  for (const park of PARKS) for (const b of BUCKETS) { const a = waits.get(`${park}|${b}|${lk}`); if (!a) continue;
    out.push(`| ${park} | ${b} | ${a.n} | ${f2(a.obs / a.n)} | ${VARIANTS.map((v) => `${f2(a.p[v] / a.n)} / ${f2(a.ae[v] / a.n)} / ${sg(a.e[v] / a.n)}`).join(' | ')} |`); }
}

// ---- Gates (shipped variant, crowd at lead 3, waits pooled)
const gates: string[] = []; let allPass = true;
out.push('\n### Gates (shipped vs old)');
out.push('| gate | park | old | shipped | bound | pass |'); out.push('|---|---|---|---|---|---|');
for (const park of PARKS) {
  const a = crowd.get(`${park}|Sep-Dec|3`)!; const ro = a.raw.old / a.obs; const rn = a.raw.shipped / a.obs;
  const p1 = rn >= 0.9 && rn <= 1.12; out.push(`| G1 Sep-Dec raw/obs | ${park} | ${f3(ro)} | ${f3(rn)} | [0.90, 1.12] | ${p1 ? 'PASS' : 'FAIL'} |`);
  const b = crowd.get(`${park}|Nov15-Dec18|3`)!; const bo = b.raw.old / b.obs; const bn = b.raw.shipped / b.obs; const bound = Math.max(0.1, Math.abs(bo - 1) / 2);
  const p1b = Math.abs(bn - 1) <= bound; out.push(`| G1 Nov15-Dec18 abs(raw/obs-1) | ${park} | ${f3(Math.abs(bo - 1))} | ${f3(Math.abs(bn - 1))} | <= ${f3(bound)} | ${p1b ? 'PASS' : 'FAIL'} |`);
  const w = waits.get(`${park}|Sep|all`)!; const p2 = w.ae.shipped / w.n <= w.ae.old / w.n;
  out.push(`| G2 Sep wait MAE | ${park} | ${f2(w.ae.old / w.n)} (bias ${sg(w.e.old / w.n)}) | ${f2(w.ae.shipped / w.n)} (bias ${sg(w.e.shipped / w.n)}) | new <= old | ${p2 ? 'PASS' : 'FAIL'} |`);
  const w3 = waits.get(`${park}|Sep-Dec|all`)!; const p3 = w3.ae.shipped / w3.n <= w3.ae.old / w3.n;
  out.push(`| G3 Sep-Dec wait MAE | ${park} | ${f2(w3.ae.old / w3.n)} | ${f2(w3.ae.shipped / w3.n)} | new <= old | ${p3 ? 'PASS' : 'FAIL'} |`);
  for (const [g, p] of [['G1', p1 && p1b], ['G2', p2], ['G3', p3]] as const) if (!p) { allPass = false; gates.push(`${g} ${park}`); }
}
out.push(`\nSANITY (pre-registered bound) ${sanityOk ? 'PASS' : `OUT OF BOUND: ${sanityMiss.join(', ')}`}; GATES ${allPass ? 'ALL PASS' : `FAIL: ${gates.join(', ')}`}`);

crowdTables(3);
waitTable('all');
out.push('\n## Appendix');
crowdTables(1); crowdTables(7);
for (const l of [...leadsSeen].sort((a, b) => a - b)) waitTable(String(l));
console.log(out.join('\n'));
// Exit 1 only when a gate fails; the sanity verdict is reported, not an exit condition.
if (!allPass) process.exitCode = 1;
