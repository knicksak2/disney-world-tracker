/**
 * Feature: crowd-calendar — tasks 21.2 and 21.3, Property 17.
 *
 * `archiveWaitSamples` is a single server-side `INSERT ... SELECT ... GROUP BY`
 * that buckets by **Eastern** calendar date and hour. Two reasons it needs live
 * Postgres rather than pg-mem: it uses `AT TIME ZONE`, which pg-mem cannot
 * execute, and the whole point of the test is to run the real aggregation — a
 * mocked repo would prove nothing about the SQL, which is where an averaging or
 * bucketing bug would actually live.
 *
 * Also covers R17.5: the archive must be invisible to prediction. That one is a
 * guard against a future change quietly making it an input, which is exactly the
 * kind of thing that would otherwise be noticed only by its effect on accuracy.
 *
 * Skips cleanly when no database is reachable.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DbPool } from '../../../db/pool.js';
import { createLiveTestDb, probeDatabase, type LiveTestDb } from '../../../test/liveDbTemplate.js';
import { IntelligenceRepo } from '../IntelligenceRepo.js';
import { createPredictionService } from '../predictionService.js';
import type { WeatherClient } from '../weatherClient.js';

const DB_AVAILABLE = await probeDatabase();

const weatherClient: WeatherClient = {
  getWDWWeather: vi.fn().mockResolvedValue({
    current: { condition: 'Clear', tempF: 82, precip: 0 },
    forecast: [],
  }),
};

describe.skipIf(!DB_AVAILABLE)('wait_archive aggregation + prediction neutrality (live Postgres)', () => {
  let liveDb: LiveTestDb;
  let testPool: DbPool;
  let repo: IntelligenceRepo;
  let expId: string;

  beforeAll(async () => {
    liveDb = await createLiveTestDb('dwt_wait_archive', { maxConnections: 5 });
    testPool = liveDb.pool as unknown as DbPool;
    repo = new IntelligenceRepo(testPool as any);
  }, 120_000);

  afterAll(async () => {
    await liveDb?.cleanup();
  });

  beforeEach(async () => {
    await testPool.query('DELETE FROM wait_archive');
    await testPool.query('DELETE FROM wait_samples');
    await testPool.query('DELETE FROM ride_shapes');
    await testPool.query('DELETE FROM experiences');

    expId = randomUUID();
    await testPool.query(
      `INSERT INTO experiences (id, upstream_entity_id, name, park, category, active)
       VALUES ($1, $2, 'Space Mountain', 'Magic Kingdom', 'Ride', TRUE)`,
      [expId, `upstream-${expId}`],
    );
  });

  async function seedSample(observedAt: string, waitMinutes: number, status = 'OPERATING') {
    await testPool.query(
      `INSERT INTO wait_samples (experience_id, observed_at, wait_minutes, status)
       VALUES ($1, $2, $3, $4)`,
      [expId, observedAt, waitMinutes, status],
    );
  }

  async function archiveRows() {
    const res = await testPool.query(
      `SELECT date::text AS date, hour, avg_wait_minutes, sample_count, min_wait_minutes, max_wait_minutes
       FROM wait_archive WHERE experience_id = $1 ORDER BY date, hour`,
      [expId],
    );
    return res.rows;
  }

  /** Wide enough to cover every fixture timestamp below. */
  const SINCE = new Date('2026-08-01T00:00:00Z');

  it('aggregates mean, count, min and max per Eastern hour', async () => {
    await seedSample('2026-08-05T18:05:00Z', 30); // 14:05 ET
    await seedSample('2026-08-05T18:25:00Z', 50); // 14:25 ET
    await seedSample('2026-08-05T18:45:00Z', 40); // 14:45 ET

    const written = await repo.archiveWaitSamples(SINCE);
    expect(written).toBe(1);

    const rows = await archiveRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.date).toBe('2026-08-05');
    expect(rows[0]!.hour).toBe(14);
    expect(rows[0]!.avg_wait_minutes).toBeCloseTo(40, 4);
    expect(rows[0]!.sample_count).toBe(3);
    expect(rows[0]!.min_wait_minutes).toBeCloseTo(30, 4);
    expect(rows[0]!.max_wait_minutes).toBeCloseTo(50, 4);
  });

  it('buckets by EASTERN date and hour, so a late-evening sample stays on its park day', async () => {
    // 01:30 UTC on Aug 6 is 21:30 EDT on Aug 5 — the same park evening. A UTC
    // bucketing would file this as Aug 6 hour 1 and split the evening in two.
    await seedSample('2026-08-06T01:30:00Z', 25);

    await repo.archiveWaitSamples(SINCE);

    const rows = await archiveRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.date).toBe('2026-08-05');
    expect(rows[0]!.hour).toBe(21);
  });

  it('keeps separate hours and dates separate', async () => {
    await seedSample('2026-08-05T14:10:00Z', 10); // 10:10 ET, Aug 5 h10
    await seedSample('2026-08-05T18:10:00Z', 60); // 14:10 ET, Aug 5 h14
    await seedSample('2026-08-06T18:10:00Z', 20); // 14:10 ET, Aug 6 h14

    const written = await repo.archiveWaitSamples(SINCE);
    expect(written).toBe(3);

    const rows = await archiveRows();
    expect(rows.map((r) => [r.date, r.hour, r.avg_wait_minutes])).toEqual([
      ['2026-08-05', 10, 10],
      ['2026-08-05', 14, 60],
      ['2026-08-06', 14, 20],
    ]);
  });

  it('includes a walk-on 0-minute standby, which is real low-crowd signal', async () => {
    await seedSample('2026-08-05T18:05:00Z', 0);
    await seedSample('2026-08-05T18:25:00Z', 10);

    await repo.archiveWaitSamples(SINCE);

    const rows = await archiveRows();
    expect(rows[0]!.sample_count).toBe(2);
    expect(rows[0]!.min_wait_minutes).toBeCloseTo(0, 4);
    expect(rows[0]!.avg_wait_minutes).toBeCloseTo(5, 4);
  });

  it('excludes non-OPERATING samples', async () => {
    await seedSample('2026-08-05T18:05:00Z', 30, 'OPERATING');
    await seedSample('2026-08-05T18:25:00Z', 999, 'DOWN');

    await repo.archiveWaitSamples(SINCE);

    const rows = await archiveRows();
    expect(rows[0]!.sample_count).toBe(1);
    expect(rows[0]!.avg_wait_minutes).toBeCloseTo(30, 4);
    expect(rows[0]!.max_wait_minutes).toBeCloseTo(30, 4);
  });

  it('is idempotent: re-running does not double-count', async () => {
    await seedSample('2026-08-05T18:05:00Z', 30);
    await seedSample('2026-08-05T18:25:00Z', 50);

    await repo.archiveWaitSamples(SINCE);
    await repo.archiveWaitSamples(SINCE);
    await repo.archiveWaitSamples(SINCE);

    const rows = await archiveRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.sample_count).toBe(2);
    expect(rows[0]!.avg_wait_minutes).toBeCloseTo(40, 4);
  });

  it('recomputes an hour when later samples arrive for it', async () => {
    await seedSample('2026-08-05T18:05:00Z', 30);
    await repo.archiveWaitSamples(SINCE);
    expect((await archiveRows())[0]!.sample_count).toBe(1);

    await seedSample('2026-08-05T18:45:00Z', 50);
    await repo.archiveWaitSamples(SINCE);

    const rows = await archiveRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.sample_count).toBe(2);
    expect(rows[0]!.avg_wait_minutes).toBeCloseTo(40, 4);
  });

  it('leaves archive rows for already-pruned days untouched (R17.6)', async () => {
    // An old day is archived, then its raw samples are pruned, then the archive
    // leg runs again with a narrow window that no longer covers it.
    await seedSample('2026-08-05T18:05:00Z', 30);
    await repo.archiveWaitSamples(new Date('2026-08-01T00:00:00Z'));
    expect(await archiveRows()).toHaveLength(1);

    await repo.pruneWaitSamples(new Date('2026-08-20T00:00:00Z'));
    expect((await testPool.query('SELECT COUNT(*)::int AS n FROM wait_samples')).rows[0].n).toBe(0);

    // A later run with a recent window must not delete or zero the old row.
    await repo.archiveWaitSamples(new Date('2026-08-20T00:00:00Z'));

    const rows = await archiveRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.avg_wait_minutes).toBeCloseTo(30, 4);
    expect(rows[0]!.sample_count).toBe(1);
  });

  it('only aggregates samples inside the requested window', async () => {
    await seedSample('2026-08-05T18:05:00Z', 30);
    await seedSample('2026-08-25T18:05:00Z', 70);

    const written = await repo.archiveWaitSamples(new Date('2026-08-20T00:00:00Z'));
    expect(written).toBe(1);

    const rows = await archiveRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.date).toBe('2026-08-25');
  });

  it('prunes archive rows older than the retention cutoff', async () => {
    await seedSample('2026-08-05T18:05:00Z', 30);
    await seedSample('2026-08-25T18:05:00Z', 70);
    await repo.archiveWaitSamples(SINCE);
    expect(await archiveRows()).toHaveLength(2);

    await repo.pruneWaitArchive(new Date('2026-08-20'));

    const rows = await archiveRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.date).toBe('2026-08-25');
  });

  it('reads back archived hours for reconciliation after the raw prune (R18.3)', async () => {
    await seedSample('2026-08-05T18:05:00Z', 30);
    await seedSample('2026-08-05T18:25:00Z', 50);
    await repo.archiveWaitSamples(SINCE);
    await repo.pruneWaitSamples(new Date('2026-08-20T00:00:00Z'));

    const hours = await repo.getWaitArchiveHours(
      [expId],
      new Date('2026-08-01'),
      new Date('2026-08-10'),
    );
    expect(hours).toHaveLength(1);
    expect(hours[0]!.hour).toBe(14);
    expect(hours[0]!.avg_wait_minutes).toBeCloseTo(40, 4);
    expect(hours[0]!.sample_count).toBe(2);
  });

  // R17.5 / Property 17 — the archive must never become a prediction input.
  describe('prediction neutrality (R17.5)', () => {
    async function snapshotWaits() {
      const service = createPredictionService({ repo: repo as any, weatherClient });
      const snapshot = await service.getDaySnapshot(
        [expId],
        'Magic Kingdom',
        new Date('2026-08-05T16:00:00Z'),
      );
      return snapshot[expId]!.waits;
    }

    beforeEach(async () => {
      // A real shape so the snapshot produces non-trivial waits.
      await testPool.query(
        `INSERT INTO ride_shapes (
           experience_id, day_of_week, hour, avg_wait_minutes, sample_count,
           stddev_wait, p50_wait, p90_wait, down_rate,
           baseline_wait_minutes, baseline_sample_count
         )
         SELECT $1, dow, hr, 45, 40, 6, 44, 60, 0.02, 45, 40
         FROM generate_series(0, 6) AS dow, generate_series(9, 20) AS hr`,
        [expId],
      );
    });

    it('returns identical predictions with an empty and a populated archive', async () => {
      const before = await snapshotWaits();
      // Sanity: the fixture really does predict something.
      expect(before.some((w) => w.predictedWaitMinutes > 0)).toBe(true);

      // Populate the archive with values wildly unlike the shape, so any
      // accidental read would visibly move the prediction.
      for (let hour = 9; hour <= 20; hour++) {
        await testPool.query(
          `INSERT INTO wait_archive (experience_id, date, hour, avg_wait_minutes, sample_count, min_wait_minutes, max_wait_minutes)
           VALUES ($1, '2026-08-05', $2, 240, 12, 200, 300)`,
          [expId, hour],
        );
      }
      expect(await archiveRows()).toHaveLength(12);

      const after = await snapshotWaits();
      expect(after).toEqual(before);
    });

    it('leaves getCrowdMultiplier unchanged by archive contents', async () => {
      const service = createPredictionService({ repo: repo as any, weatherClient });
      const target = new Date('2026-08-05T16:00:00Z');
      const before = await service.getCrowdMultiplier('Magic Kingdom', target);

      await testPool.query(
        `INSERT INTO wait_archive (experience_id, date, hour, avg_wait_minutes, sample_count, min_wait_minutes, max_wait_minutes)
         VALUES ($1, '2026-08-05', 14, 240, 12, 200, 300)`,
        [expId],
      );

      expect(await service.getCrowdMultiplier('Magic Kingdom', target)).toBe(before);
    });
  });
});

/**
 * Feature: crowd-calendar, Property 18 — the frozen-prediction guarantee lives in
 * the SQL, so it needs live Postgres.
 *
 * `upsertWaitForecastLogs` deliberately omits `predicted_wait_minutes` and
 * `forecasted_at` from its ON CONFLICT UPDATE clause. If a later capture could
 * overwrite an earlier one, accuracy would be measured against a number that was
 * never issued — the exact hindsight leak R18.1 and R7.1 forbid. A mocked repo
 * cannot test that; only running the real statement can.
 */
describe.skipIf(!DB_AVAILABLE)('wait_forecast_log SQL guarantees (live Postgres)', () => {
  let liveDb: LiveTestDb;
  let testPool: DbPool;
  let repo: IntelligenceRepo;
  let expId: string;
  let otherId: string;

  beforeAll(async () => {
    liveDb = await createLiveTestDb('dwt_wait_fc', { maxConnections: 5 });
    testPool = liveDb.pool as unknown as DbPool;
    repo = new IntelligenceRepo(testPool as any);
  }, 120_000);

  afterAll(async () => {
    await liveDb?.cleanup();
  });

  beforeEach(async () => {
    await testPool.query('DELETE FROM wait_forecast_log');
    await testPool.query('DELETE FROM wait_forecast_accuracy');
    await testPool.query('DELETE FROM ride_shapes');
    await testPool.query('DELETE FROM experiences');

    expId = randomUUID();
    otherId = randomUUID();
    for (const [id, name] of [
      [expId, 'Seven Dwarfs Mine Train'],
      [otherId, 'Dumbo the Flying Elephant'],
    ] as const) {
      await testPool.query(
        `INSERT INTO experiences (id, upstream_entity_id, name, park, category, active)
         VALUES ($1, $2, $3, 'Magic Kingdom', 'Ride', TRUE)`,
        [id, `upstream-${id}`, name],
      );
    }
  });

  const TARGET = new Date('2026-09-02T12:00:00-04:00');

  function log(overrides: Record<string, unknown> = {}) {
    return {
      experience_id: expId,
      date: TARGET,
      hour: 13,
      lead_days: 7,
      predicted_wait_minutes: 52,
      forecasted_at: new Date('2026-08-26T12:00:00Z'),
      challenger_wait_minutes: null,
      observed_wait_minutes: null,
      error: null,
      challenger_error: null,
      raw_predicted_wait_minutes: 52,
      raw_error: null,
      ...overrides,
    } as any;
  }

  async function rows() {
    const res = await testPool.query(
      `SELECT date::text AS date, hour, lead_days, predicted_wait_minutes, forecasted_at,
              challenger_wait_minutes, observed_wait_minutes, error, challenger_error,
              raw_predicted_wait_minutes, raw_error
       FROM wait_forecast_log WHERE experience_id = $1 ORDER BY lead_days, hour`,
      [expId],
    );
    return res.rows;
  }

  it('stores the frozen prediction against the intended Eastern date', async () => {
    await repo.upsertWaitForecastLogs([log()]);

    const r = await rows();
    expect(r).toHaveLength(1);
    // The ET-noon instant must land on Sep 2, not Sep 3 via a UTC rollover.
    expect(r[0]!.date).toBe('2026-09-02');
    expect(r[0]!.predicted_wait_minutes).toBeCloseTo(52, 4);
  });

  it('does NOT overwrite predicted_wait_minutes on a repeat capture', async () => {
    await repo.upsertWaitForecastLogs([log({ predicted_wait_minutes: 52 })]);
    await repo.upsertWaitForecastLogs([
      log({ predicted_wait_minutes: 99, forecasted_at: new Date('2026-08-27T12:00:00Z') }),
    ]);

    const r = await rows();
    expect(r).toHaveLength(1);
    // Frozen: the forecast as ISSUED, and the timestamp it was issued at.
    expect(r[0]!.predicted_wait_minutes).toBeCloseTo(52, 4);
    expect(new Date(r[0]!.forecasted_at).toISOString()).toBe('2026-08-26T12:00:00.000Z');
  });

  it('lets a challenger be attached later when it was derived from the same served prediction', async () => {
    await repo.upsertWaitForecastLogs([log()]);
    await repo.upsertWaitForecastLogs([
      log({ predicted_wait_minutes: 52, challenger_wait_minutes: 44 }),
    ]);

    const r = await rows();
    expect(r[0]!.predicted_wait_minutes).toBeCloseTo(52, 4);
    expect(r[0]!.challenger_wait_minutes).toBeCloseTo(44, 4);
  });

  // Regression (2026-11-10 runbook, anomaly 1): a same-day re-run must not pair
  // the frozen served value with a challenger computed from a DIFFERENT served
  // value — R18.5 scores the challenger "on identical inputs" (Property 22).
  it('does NOT attach a challenger derived from a different served prediction', async () => {
    await repo.upsertWaitForecastLogs([log({ predicted_wait_minutes: 52 })]);
    await repo.upsertWaitForecastLogs([
      log({ predicted_wait_minutes: 99, challenger_wait_minutes: 84 }),
    ]);

    const r = await rows();
    expect(r[0]!.predicted_wait_minutes).toBeCloseTo(52, 4);
    expect(r[0]!.challenger_wait_minutes).toBeNull();
  });

  it('does NOT overwrite an existing challenger on a repeat capture', async () => {
    await repo.upsertWaitForecastLogs([
      log({ predicted_wait_minutes: 52, challenger_wait_minutes: 40 }),
    ]);
    await repo.upsertWaitForecastLogs([
      log({ predicted_wait_minutes: 99, challenger_wait_minutes: 84 }),
    ]);
    await repo.upsertWaitForecastLogs([
      log({ predicted_wait_minutes: 52, challenger_wait_minutes: 44 }),
    ]);

    const r = await rows();
    // The pair stays exactly as first issued: 52 served, 40 challenger.
    expect(r[0]!.predicted_wait_minutes).toBeCloseTo(52, 4);
    expect(r[0]!.challenger_wait_minutes).toBeCloseTo(40, 4);
  });

  it('keeps an existing challenger when a later capture supplies none', async () => {
    await repo.upsertWaitForecastLogs([log({ challenger_wait_minutes: 44 })]);
    await repo.upsertWaitForecastLogs([log({ challenger_wait_minutes: null })]);

    const r = await rows();
    expect(r[0]!.challenger_wait_minutes).toBeCloseTo(44, 4);
  });

  it('accepts a batch containing a duplicated conflict key (Postgres 21000)', async () => {
    await expect(
      repo.upsertWaitForecastLogs([
        log({ predicted_wait_minutes: 10 }),
        log({ predicted_wait_minutes: 20 }),
      ]),
    ).resolves.toBeUndefined();

    const r = await rows();
    expect(r).toHaveLength(1);
  });

  it('reconciliation writes only the observed/error columns', async () => {
    await repo.upsertWaitForecastLogs([log({ predicted_wait_minutes: 52 })]);

    await repo.updateWaitForecastReconciliation([
      {
        experience_id: expId,
        date: TARGET,
        hour: 13,
        lead_days: 7,
        observed_wait_minutes: 38,
        error: 14,
        challenger_error: null,
        raw_error: 14,
      },
    ]);

    const r = await rows();
    expect(r[0]!.predicted_wait_minutes).toBeCloseTo(52, 4);
    expect(r[0]!.observed_wait_minutes).toBeCloseTo(38, 4);
    expect(r[0]!.error).toBeCloseTo(14, 4);
  });

  // R20.4: the raw model value is frozen with the served one.
  it('stores raw_predicted_wait_minutes and does NOT overwrite it on a repeat capture', async () => {
    await repo.upsertWaitForecastLogs([
      log({ predicted_wait_minutes: 44, raw_predicted_wait_minutes: 50 }),
    ]);
    await repo.upsertWaitForecastLogs([
      log({ predicted_wait_minutes: 44, raw_predicted_wait_minutes: 61, challenger_wait_minutes: 40 }),
    ]);

    const r = await rows();
    expect(r).toHaveLength(1);
    expect(r[0]!.predicted_wait_minutes).toBeCloseTo(44, 4);
    expect(r[0]!.raw_predicted_wait_minutes).toBeCloseTo(50, 4);
    expect(r[0]!.raw_error).toBeNull();
  });

  // R20.5: reconcile scores the raw model without touching the frozen values.
  it('reconciliation writes raw_error and leaves raw_predicted_wait_minutes unchanged', async () => {
    await repo.upsertWaitForecastLogs([
      log({ predicted_wait_minutes: 44, raw_predicted_wait_minutes: 50 }),
    ]);

    await repo.updateWaitForecastReconciliation([
      {
        experience_id: expId,
        date: TARGET,
        hour: 13,
        lead_days: 7,
        observed_wait_minutes: 38,
        error: 6,
        challenger_error: null,
        raw_error: 12,
      },
    ]);

    const r = await rows();
    expect(r[0]!.predicted_wait_minutes).toBeCloseTo(44, 4);
    expect(r[0]!.raw_predicted_wait_minutes).toBeCloseTo(50, 4);
    expect(r[0]!.error).toBeCloseTo(6, 4);
    expect(r[0]!.raw_error).toBeCloseTo(12, 4);
  });

  it('getWaitForecastLogsToReconcile returns the raw prediction', async () => {
    await repo.upsertWaitForecastLogs([
      log({ predicted_wait_minutes: 44, raw_predicted_wait_minutes: 50 }),
    ]);
    const pending = await repo.getWaitForecastLogsToReconcile(TARGET);
    expect(pending).toHaveLength(1);
    expect(pending[0]!.raw_predicted_wait_minutes).toBeCloseTo(50, 4);
    expect(pending[0]!.raw_error).toBeNull();
  });

  it('returns only unreconciled rows on or before the requested date', async () => {
    await repo.upsertWaitForecastLogs([
      log({ date: new Date('2026-08-25T12:00:00-04:00'), lead_days: 1 }),
      log({ date: new Date('2026-09-02T12:00:00-04:00'), lead_days: 7 }),
    ]);

    const pending = await repo.getWaitForecastLogsToReconcile(
      new Date('2026-08-25T12:00:00-04:00'),
    );
    expect(pending).toHaveLength(1);
    expect(pending[0]!.lead_days).toBe(1);

    // Once scored it drops out of the pending set.
    await repo.updateWaitForecastReconciliation([
      {
        experience_id: expId,
        date: new Date('2026-08-25T12:00:00-04:00'),
        hour: 13,
        lead_days: 1,
        observed_wait_minutes: 40,
        error: 12,
        challenger_error: null,
        raw_error: 12,
      },
    ]);
    expect(
      await repo.getWaitForecastLogsToReconcile(new Date('2026-08-25T12:00:00-04:00')),
    ).toHaveLength(0);
  });

  it('prunes only rows that have already been scored', async () => {
    const old = new Date('2026-01-01T12:00:00-04:00');
    await repo.upsertWaitForecastLogs([
      log({ date: old, hour: 10, lead_days: 1 }),
      log({ date: old, hour: 13, lead_days: 1 }),
    ]);
    await repo.updateWaitForecastReconciliation([
      {
        experience_id: expId,
        date: old,
        hour: 10,
        lead_days: 1,
        observed_wait_minutes: 40,
        error: 12,
        challenger_error: null,
        raw_error: 12,
      },
    ]);

    await repo.pruneWaitForecastLog(new Date('2026-06-01'));

    const r = await rows();
    // The scored row is gone; the unscored one survives so it is not silently
    // lost before it can ever contribute to the accuracy summary.
    expect(r).toHaveLength(1);
    expect(r[0]!.hour).toBe(13);
    expect(r[0]!.observed_wait_minutes).toBeNull();
  });

  it('round-trips the accuracy summary with a separate challenger tally', async () => {
    await repo.upsertWaitForecastAccuracies([
      {
        experience_id: expId,
        lead_days: 1,
        mae: 8.25,
        bias: -1.5,
        sample_count: 40,
        challenger_mae: 6.5,
        challenger_bias: 0.25,
        challenger_sample_count: 12,
        raw_mae: 9.5,
        raw_bias: 4.25,
        raw_sample_count: 40,
      },
    ]);

    const accs = await repo.getWaitForecastAccuracies([expId]);
    expect(accs).toHaveLength(1);
    expect(accs[0]!.mae).toBeCloseTo(8.25, 4);
    expect(accs[0]!.sample_count).toBe(40);
    expect(accs[0]!.challenger_mae).toBeCloseTo(6.5, 4);
    expect(accs[0]!.challenger_sample_count).toBe(12);
    expect(accs[0]!.raw_mae).toBeCloseTo(9.5, 4);
    expect(accs[0]!.raw_bias).toBeCloseTo(4.25, 4);
    expect(accs[0]!.raw_sample_count).toBe(40);

    // R20.5: the raw tally is updated on conflict, independently of the served one.
    await repo.upsertWaitForecastAccuracies([
      {
        ...accs[0]!,
        raw_mae: 11,
        raw_bias: 7.5,
        raw_sample_count: 41,
      },
    ]);
    const after = await repo.getWaitForecastAccuracies([expId]);
    expect(after[0]!.raw_mae).toBeCloseTo(11, 4);
    expect(after[0]!.raw_bias).toBeCloseTo(7.5, 4);
    expect(after[0]!.raw_sample_count).toBe(41);
    expect(after[0]!.bias).toBeCloseTo(-1.5, 4);
    expect(after[0]!.sample_count).toBe(40);
  });

  // R21.6: the model version is frozen with the prediction it came from.
  it('stamps model_version (default: the running version) and never overwrites it on a repeat capture', async () => {
    await repo.upsertWaitForecastLogs([log()]);
    await repo.upsertWaitForecastLogs([log({ lead_days: 3, model_version: 1 })]);
    // Repeat capture of the lead-7 key with a different version (and a challenger).
    await repo.upsertWaitForecastLogs([log({ model_version: 1, challenger_wait_minutes: 40 })]);

    const pending = await repo.getWaitForecastLogsToReconcile(TARGET);
    const byLead = new Map(pending.map((p) => [p.lead_days, p.model_version]));
    expect(byLead.get(7)).toBe(3);
    expect(byLead.get(3)).toBe(1);
  });

  it('round-trips raw_model_version on the accuracy summary and updates it on conflict', async () => {
    const base = {
      experience_id: expId,
      lead_days: 1,
      mae: 16,
      bias: 14,
      sample_count: 300,
      challenger_mae: null,
      challenger_bias: null,
      challenger_sample_count: 0,
      raw_mae: 16,
      raw_bias: 14,
      raw_sample_count: 300,
    };
    await repo.upsertWaitForecastAccuracies([{ ...base, raw_model_version: 1 }]);
    expect((await repo.getWaitForecastAccuracies([expId]))[0]!.raw_model_version).toBe(1);

    await repo.upsertWaitForecastAccuracies([
      { ...base, raw_mae: 2, raw_bias: 2, raw_sample_count: 1, raw_model_version: 3 },
    ]);
    const after = await repo.getWaitForecastAccuracies([expId]);
    expect(after[0]!.raw_model_version).toBe(3);
    expect(after[0]!.raw_sample_count).toBe(1);

    // Omitted on write: the running version.
    await repo.upsertWaitForecastAccuracies([{ ...base, lead_days: 3 }]);
    const lead3 = (await repo.getWaitForecastAccuracies([expId])).find((a) => a.lead_days === 3);
    expect(lead3!.raw_model_version).toBe(3);
  });

  // Feature: crowd-calendar, Property 36 (R23.5): the recent-average challenger
  // lives in its own columns and is frozen at insert like the raw value.
  describe('recent-average challenger columns (R23)', () => {
    async function recentRows() {
      const res = await testPool.query(
        `SELECT lead_days, predicted_wait_minutes, challenger_wait_minutes, raw_predicted_wait_minutes,
                recent_avg_wait_minutes, recent_avg_error, observed_wait_minutes, error, challenger_error, raw_error
         FROM wait_forecast_log WHERE experience_id = $1 ORDER BY lead_days, hour`,
        [expId],
      );
      return res.rows;
    }

    it('stores recent_avg_wait_minutes and does NOT overwrite it on a repeat capture', async () => {
      await repo.upsertWaitForecastLogs([
        log({ predicted_wait_minutes: 44, raw_predicted_wait_minutes: 50, recent_avg_wait_minutes: 47.25 }),
      ]);
      // A same-day re-run with a different recent value, and a challenger derived
      // from the same served value (which IS allowed to attach, R18.5).
      await repo.upsertWaitForecastLogs([
        log({
          predicted_wait_minutes: 44,
          raw_predicted_wait_minutes: 61,
          challenger_wait_minutes: 40,
          recent_avg_wait_minutes: 90,
        }),
      ]);
      // A later run with no recent value must not clear it either.
      await repo.upsertWaitForecastLogs([log({ predicted_wait_minutes: 44, recent_avg_wait_minutes: null })]);

      const r = await recentRows();
      expect(r).toHaveLength(1);
      expect(r[0]!.recent_avg_wait_minutes).toBeCloseTo(47.25, 4);
      expect(r[0]!.recent_avg_error).toBeNull();
      // Existing frozen/attach semantics are unchanged.
      expect(r[0]!.predicted_wait_minutes).toBeCloseTo(44, 4);
      expect(r[0]!.raw_predicted_wait_minutes).toBeCloseTo(50, 4);
      expect(r[0]!.challenger_wait_minutes).toBeCloseTo(40, 4);
    });

    it('writes NULL when a capture supplies no recent value', async () => {
      await repo.upsertWaitForecastLogs([log()]);
      const r = await recentRows();
      expect(r[0]!.recent_avg_wait_minutes).toBeNull();
    });

    it('reconciliation writes recent_avg_error and leaves every frozen column intact', async () => {
      await repo.upsertWaitForecastLogs([
        log({
          predicted_wait_minutes: 44,
          raw_predicted_wait_minutes: 50,
          challenger_wait_minutes: 41,
          recent_avg_wait_minutes: 35.5,
        }),
      ]);

      await repo.updateWaitForecastReconciliation([
        {
          experience_id: expId,
          date: TARGET,
          hour: 13,
          lead_days: 7,
          observed_wait_minutes: 38,
          error: 6,
          challenger_error: 3,
          raw_error: 12,
          recent_avg_error: -2.5,
        },
      ]);

      const r = await recentRows();
      expect(r[0]!.recent_avg_error).toBeCloseTo(-2.5, 4);
      expect(r[0]!.recent_avg_wait_minutes).toBeCloseTo(35.5, 4);
      expect(r[0]!.predicted_wait_minutes).toBeCloseTo(44, 4);
      expect(r[0]!.raw_predicted_wait_minutes).toBeCloseTo(50, 4);
      expect(r[0]!.challenger_wait_minutes).toBeCloseTo(41, 4);
      expect(r[0]!.error).toBeCloseTo(6, 4);
      expect(r[0]!.challenger_error).toBeCloseTo(3, 4);
      expect(r[0]!.raw_error).toBeCloseTo(12, 4);
    });

    it('reconciliation without a recent error leaves recent_avg_error NULL', async () => {
      await repo.upsertWaitForecastLogs([log()]);
      await repo.updateWaitForecastReconciliation([
        {
          experience_id: expId,
          date: TARGET,
          hour: 13,
          lead_days: 7,
          observed_wait_minutes: 38,
          error: 14,
          challenger_error: null,
          raw_error: 14,
        },
      ]);
      const r = await recentRows();
      expect(r[0]!.observed_wait_minutes).toBeCloseTo(38, 4);
      expect(r[0]!.recent_avg_error).toBeNull();
    });

    it('getWaitForecastLogsToReconcile returns the recent-average value and error', async () => {
      await repo.upsertWaitForecastLogs([log({ recent_avg_wait_minutes: 47.25 })]);
      const pending = await repo.getWaitForecastLogsToReconcile(TARGET);
      expect(pending).toHaveLength(1);
      expect(pending[0]!.recent_avg_wait_minutes).toBeCloseTo(47.25, 4);
      expect(pending[0]!.recent_avg_error).toBeNull();
    });

    it('round-trips the recent-average tally and updates it on conflict without touching other tallies', async () => {
      const base = {
        experience_id: expId,
        lead_days: 1,
        mae: 8.25,
        bias: -1.5,
        sample_count: 40,
        challenger_mae: 6.5,
        challenger_bias: 0.25,
        challenger_sample_count: 12,
        raw_mae: 9.5,
        raw_bias: 4.25,
        raw_sample_count: 40,
      };
      // Omitted: null / null / 0.
      await repo.upsertWaitForecastAccuracies([base]);
      const fresh = (await repo.getWaitForecastAccuracies([expId]))[0]!;
      expect(fresh.recent_avg_mae).toBeNull();
      expect(fresh.recent_avg_bias).toBeNull();
      expect(fresh.recent_avg_sample_count).toBe(0);

      await repo.upsertWaitForecastAccuracies([
        { ...base, recent_avg_mae: 7.75, recent_avg_bias: -0.5, recent_avg_sample_count: 33 },
      ]);
      const after = (await repo.getWaitForecastAccuracies([expId]))[0]!;
      expect(after.recent_avg_mae).toBeCloseTo(7.75, 4);
      expect(after.recent_avg_bias).toBeCloseTo(-0.5, 4);
      expect(after.recent_avg_sample_count).toBe(33);
      expect(after.mae).toBeCloseTo(8.25, 4);
      expect(after.challenger_mae).toBeCloseTo(6.5, 4);
      expect(after.challenger_sample_count).toBe(12);
      expect(after.raw_bias).toBeCloseTo(4.25, 4);
      expect(after.raw_sample_count).toBe(40);
    });

    it('getRecentWaitArchive filters by id, inclusive date bounds and hour, returning YYYY-MM-DD strings', async () => {
      const seed = async (id: string, date: string, hour: number, avg: number) => {
        await testPool.query(
          `INSERT INTO wait_archive (experience_id, date, hour, avg_wait_minutes, sample_count, min_wait_minutes, max_wait_minutes)
           VALUES ($1, $2, $3, $4, 6, $4, $4)`,
          [id, date, hour, avg],
        );
      };
      await seed(expId, '2026-10-29', 13, 41); // before the window
      await seed(expId, '2026-10-30', 13, 42); // from bound (inclusive)
      await seed(expId, '2026-11-12', 13, 55);
      await seed(expId, '2026-11-12', 14, 99); // hour not requested
      await seed(expId, '2026-12-24', 19, 63); // through bound (inclusive)
      await seed(expId, '2026-12-25', 13, 70); // after the window
      await seed(otherId, '2026-11-12', 13, 12); // id not requested

      const result = await repo.getRecentWaitArchive(
        [expId],
        '2026-10-30',
        '2026-12-24',
        [10, 13, 16, 19],
      );
      const sorted = [...result].sort((a, b) => a.date.localeCompare(b.date));
      expect(sorted.map((r) => [r.experience_id, r.date, r.hour])).toEqual([
        [expId, '2026-10-30', 13],
        [expId, '2026-11-12', 13],
        [expId, '2026-12-24', 19],
      ]);
      expect(sorted.map((r) => r.avg_wait_minutes)).toEqual([42, 55, 63]);
      for (const r of result) expect(r.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

      expect(await repo.getRecentWaitArchive([], '2026-10-30', '2026-12-24', [13])).toEqual([]);
    });
  });

  describe('getTopExperiencesByBaseline (R18.2)', () => {
    async function seedShape(id: string, baseline: number | null, hour = 14) {
      await testPool.query(
        `INSERT INTO ride_shapes (
           experience_id, day_of_week, hour, avg_wait_minutes, sample_count,
           stddev_wait, p50_wait, p90_wait, down_rate,
           baseline_wait_minutes, baseline_sample_count
         ) VALUES ($1, 3, $2, 45, 40, 5, 44, 60, 0, $3, 40)`,
        [id, hour, baseline],
      );
    }

    it('ranks by peak frozen baseline and honours the limit', async () => {
      await seedShape(expId, 70);
      await seedShape(otherId, 12);

      const top = await repo.getTopExperiencesByBaseline(10);
      expect(top.map((t) => t.experience_id)).toEqual([expId, otherId]);
      expect(top[0]!.peak_baseline).toBeCloseTo(70, 4);
      expect(top[0]!.park).toBe('Magic Kingdom');

      expect(await repo.getTopExperiencesByBaseline(1)).toHaveLength(1);
    });

    it('excludes experiences with no established baseline', async () => {
      await seedShape(expId, 70);
      await seedShape(otherId, null);

      const top = await repo.getTopExperiencesByBaseline(10);
      expect(top.map((t) => t.experience_id)).toEqual([expId]);
    });

    it('collapses an experience to one row using its busiest hour', async () => {
      await seedShape(expId, 30, 10);
      await seedShape(expId, 85, 14);

      const top = await repo.getTopExperiencesByBaseline(10);
      expect(top).toHaveLength(1);
      expect(top[0]!.peak_baseline).toBeCloseTo(85, 4);
    });
  });
});

/**
 * Feature: crowd-calendar — R7.5 / R7.6, tasks 20.2 and 20.3 at the SQL layer.
 *
 * `getCapturedForecast` picks which frozen capture backs the "we predicted" line,
 * and `pruneCrowdForecastLog` must never delete a row that has not been scored —
 * doing so would silently drop a sample from the calibration loop. Both are real
 * queries with real ordering and filtering, so a mocked repo proves nothing.
 */
describe.skipIf(!DB_AVAILABLE)('crowd_forecast_log read + prune (live Postgres)', () => {
  let liveDb: LiveTestDb;
  let testPool: DbPool;
  let repo: IntelligenceRepo;

  beforeAll(async () => {
    liveDb = await createLiveTestDb('dwt_crowd_fc', { maxConnections: 5 });
    testPool = liveDb.pool as unknown as DbPool;
    repo = new IntelligenceRepo(testPool as any);
  }, 120_000);

  afterAll(async () => {
    await liveDb?.cleanup();
  });

  beforeEach(async () => {
    await testPool.query('DELETE FROM crowd_forecast_log');
  });

  const PARK = 'Magic Kingdom';

  async function seedCapture(
    date: string,
    leadDays: number,
    forecastIndex: number,
    observedIndex: number | null = null,
  ) {
    await testPool.query(
      `INSERT INTO crowd_forecast_log
         (park, date, lead_days, forecast_index, forecasted_at, observed_index, error)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        PARK,
        date,
        leadDays,
        forecastIndex,
        new Date(`2026-08-0${Math.min(9, leadDays)}T12:00:00Z`),
        observedIndex,
        observedIndex === null ? null : forecastIndex - observedIndex,
      ],
    );
  }

  it('returns the earliest-issued capture for the date', async () => {
    await seedCapture('2026-08-20', 1, 1.05);
    await seedCapture('2026-08-20', 7, 1.28);
    await seedCapture('2026-08-20', 3, 1.15);

    const captured = await repo.getCapturedForecast(PARK, new Date('2026-08-20T12:00:00Z'));
    expect(captured).not.toBeNull();
    // Largest lead_days wins: the strongest honest claim, and the one least
    // contaminated by the same-day live correction.
    expect(captured!.lead_days).toBe(7);
    expect(captured!.forecast_index).toBeCloseTo(1.28, 4);
  });

  it('returns null when the date has no capture', async () => {
    await seedCapture('2026-08-20', 7, 1.28);
    expect(await repo.getCapturedForecast(PARK, new Date('2026-08-21T12:00:00Z'))).toBeNull();
  });

  it('does not leak another park\'s capture', async () => {
    await testPool.query(
      `INSERT INTO crowd_forecast_log (park, date, lead_days, forecast_index, forecasted_at)
       VALUES ('EPCOT', '2026-08-20', 7, 2.0, '2026-08-13T12:00:00Z')`,
    );
    expect(await repo.getCapturedForecast(PARK, new Date('2026-08-20T12:00:00Z'))).toBeNull();
  });

  /**
   * `toDateKey` keys a DATE column off the instant's **UTC** calendar date, and
   * that is deliberate rather than incidental. Both callers supply an instant
   * whose UTC date already equals the intended park day:
   *
   *  - `getCrowdCalendarDay` receives midnight-UTC dates from the route.
   *  - `captureForecasts` supplies ET-noon instants (16:00Z), whose UTC date is
   *    the same day.
   *
   * Converting to Eastern instead would shift a midnight-UTC date back to the
   * previous day (00:00Z Aug 20 is 20:00 ET Aug 19) and silently break every
   * calendar read. These two cases pin the convention so a future "timezone fix"
   * has to confront it explicitly.
   */
  it('resolves a midnight-UTC date (the calendar route\'s shape) to that date', async () => {
    await seedCapture('2026-08-20', 7, 1.28);

    const captured = await repo.getCapturedForecast(PARK, new Date('2026-08-20T00:00:00Z'));
    expect(captured).not.toBeNull();
    expect(captured!.lead_days).toBe(7);
  });

  it('resolves an ET-noon instant (the capture leg\'s shape) to that date', async () => {
    await seedCapture('2026-08-20', 7, 1.28);

    const captured = await repo.getCapturedForecast(PARK, new Date('2026-08-20T12:00:00-04:00'));
    expect(captured).not.toBeNull();
    expect(captured!.lead_days).toBe(7);
  });

  it('prunes scored rows past the cutoff and keeps unscored ones', async () => {
    await seedCapture('2026-01-10', 7, 1.2, 1.1); // old + scored -> pruned
    await seedCapture('2026-01-11', 7, 1.3, null); // old + UNSCORED -> kept
    await seedCapture('2026-08-20', 7, 1.28, 1.0); // recent + scored -> kept

    await repo.pruneCrowdForecastLog(new Date('2026-06-01'));

    const rows = await testPool.query(
      `SELECT date::text AS date, observed_index FROM crowd_forecast_log ORDER BY date`,
    );
    expect(rows.rows.map((r) => r.date)).toEqual(['2026-01-11', '2026-08-20']);
    // The survivor from January is precisely the one that still owes the
    // calibration loop a sample.
    expect(rows.rows[0]!.observed_index).toBeNull();
  });

  // R21.6: a recapture overwrites the forecast, so its version must follow it.
  it('upsertForecastLogs stamps model_version and overwrites it with the forecast', async () => {
    await seedCapture('2026-12-24', 3, 1.9); // written by the old model: column default 1
    const date = new Date('2026-12-24T12:00:00-04:00');
    const before = await repo.getForecastLogsToReconcile(PARK, date);
    expect(before[0]!.model_version).toBe(1);

    await repo.upsertForecastLogs([
      {
        park: PARK,
        date,
        lead_days: 3,
        forecast_index: 1.2,
        forecasted_at: new Date('2026-12-21T12:00:00Z'),
        observed_index: null,
        error: null,
      },
    ]);
    const after = await repo.getForecastLogsToReconcile(PARK, date);
    expect(after[0]!.forecast_index).toBeCloseTo(1.2, 4);
    expect(after[0]!.model_version).toBe(3);

    // Reconcile re-upserts the row it read, so the stored version is preserved.
    await repo.upsertForecastLogs([{ ...after[0]!, model_version: 1, observed_index: 1.1, error: 0.1 }]);
    const scored = await testPool.query(
      `SELECT model_version, observed_index FROM crowd_forecast_log WHERE park = $1 AND date = '2026-12-24'`,
      [PARK],
    );
    expect(scored.rows[0]!.model_version).toBe(1);
    expect(scored.rows[0]!.observed_index).toBeCloseTo(1.1, 4);
  });

  it('getForecastAccuracies returns model_version and upsertForecastAccuracies updates it', async () => {
    await testPool.query('DELETE FROM crowd_forecast_accuracy');
    await repo.upsertForecastAccuracies([
      { park: PARK, lead_days: 3, mae: 0.4, bias: 0.25, sample_count: 130, model_version: 1 },
    ]);
    expect((await repo.getForecastAccuracies(PARK))[0]!.model_version).toBe(1);

    await repo.upsertForecastAccuracies([
      { park: PARK, lead_days: 3, mae: 0.05, bias: 0.05, sample_count: 1, model_version: 3 },
    ]);
    const after = await repo.getForecastAccuracies(PARK);
    expect(after[0]!.model_version).toBe(3);
    expect(after[0]!.sample_count).toBe(1);

    await repo.upsertForecastAccuracies([{ park: PARK, lead_days: 1, mae: 0, bias: 0, sample_count: 0 }]);
    const lead1 = (await repo.getForecastAccuracies(PARK)).find((a) => a.lead_days === 1);
    expect(lead1!.model_version).toBe(3);
  });
});
