import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DataType, newDb, type IMemoryDb } from 'pg-mem';
import { beforeEach, describe, expect, it } from 'vitest';
import { IntelligenceRepo } from '../IntelligenceRepo.js';

function buildPgMemDatabase(): IMemoryDb {
  const db = newDb();

  db.registerExtension('citext', () => {});
  db.registerExtension('pg_trgm', () => {});
  db.registerExtension('pgcrypto', (schema) => {
    schema.registerFunction({
      name: 'gen_random_uuid',
      returns: DataType.uuid,
      implementation: () => randomUUID(),
      impure: true,
    });
  });

  const pub = db.public;
  pub.registerFunction({
    name: 'char_length',
    args: [DataType.text],
    returns: DataType.integer,
    implementation: (s: unknown): number => (typeof s === 'string' ? s.length : 0),
  });
  pub.registerFunction({
    name: 'lower',
    args: [DataType.text],
    returns: DataType.text,
    implementation: (s: unknown): string => (typeof s === 'string' ? s.toLowerCase() : ''),
  });

  return db;
}

function applyMigration(db: IMemoryDb, name: string): void {
  const here = dirname(fileURLToPath(import.meta.url));
  let sql = readFileSync(resolve(here, '..', '..', '..', '..', 'migrations', name), 'utf8');
  sql = sql.replace(/CREATE INDEX[^;]+USING gin[^;]+;/gms, '');
  db.public.none(sql);
}

describe('IntelligenceRepo — crowd-calendar batch range queries (pg-mem)', () => {
  let db: IMemoryDb;
  let repo: IntelligenceRepo;

  beforeEach(async () => {
    db = buildPgMemDatabase();
    applyMigration(db, '0001_init.sql');
    applyMigration(db, '0020_wait_time_intelligence.sql');
    applyMigration(db, '0021_crowd_index_source.sql');
    applyMigration(db, '0033_stable_baseline_and_wait_archive.sql');
    applyMigration(db, '0083_crowd_model_version.sql');

    const { Pool } = db.adapters.createPg();
    repo = new IntelligenceRepo(new Pool() as any);
  });

  it('getParkCrowdIndicesForParksAndMonths filters parks and months including Dec/Jan wrap', async () => {
    db.public.none(`
      INSERT INTO park_crowd_index (park, date, crowd_index, daily_avg_wait, sample_count, source) VALUES
        ('Magic Kingdom', '2025-12-20', 1.4, 42, 50, 'seed'),
        ('Magic Kingdom', '2026-01-05', 1.1, 30, 50, 'seed'),
        ('Magic Kingdom', '2026-06-15', 1.3, 40, 50, 'seed'),
        ('EPCOT', '2025-12-22', 1.2, 34, 40, 'observed'),
        ('Animal Kingdom', '2025-12-22', 0.9, 22, 30, 'observed');
    `);

    const rows = await repo.getParkCrowdIndicesForParksAndMonths(['Magic Kingdom', 'EPCOT'], [12, 1]);
    expect(rows).toHaveLength(3);
    expect(rows.some((r) => r.park === 'Animal Kingdom')).toBe(false);
    expect(rows.some((r) => new Date(r.date).toISOString().startsWith('2026-06-15'))).toBe(false);
  });

  it('getParkScheduleSignalsForParks returns rows across requested parks within inclusive date bounds', async () => {
    db.public.none(`
      INSERT INTO park_schedule_signals (park, date, early_entry, extended_evening, ticketed_event, ll_multipass_price_cents) VALUES
        ('Magic Kingdom', '2026-12-01', true, false, false, 2900),
        ('Magic Kingdom', '2026-12-10', true, true, false, 3500),
        ('Magic Kingdom', '2026-12-20', true, false, true, 3900),
        ('EPCOT', '2026-12-10', true, false, false, 2400),
        ('Animal Kingdom', '2026-12-10', true, false, false, 1800);
    `);

    const rows = await repo.getParkScheduleSignalsForParks(
      ['Magic Kingdom', 'EPCOT'],
      new Date('2026-12-05T00:00:00Z'),
      new Date('2026-12-15T00:00:00Z'),
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.park).sort()).toEqual(['EPCOT', 'Magic Kingdom']);
  });

  it('getForecastAccuraciesForParks returns rows for the requested parks only', async () => {
    db.public.none(`
      INSERT INTO crowd_forecast_accuracy (park, lead_days, mae, bias, sample_count, model_version) VALUES
        ('Magic Kingdom', 7, 0.2, 0.1, 10, 2),
        ('EPCOT', 1, 0.15, -0.05, 8, 2),
        ('Animal Kingdom', 7, 0.3, 0.0, 5, 1);
    `);

    const rows = await repo.getForecastAccuraciesForParks(['Magic Kingdom', 'EPCOT']);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.park).sort()).toEqual(['EPCOT', 'Magic Kingdom']);
  });

  it('getCapturedForecastsForRange returns the earliest-issued (largest lead_days) capture per date', async () => {
    db.public.none(`
      INSERT INTO crowd_forecast_log (park, date, lead_days, forecast_index, forecasted_at, model_version) VALUES
        ('Magic Kingdom', '2026-12-20', 1, 1.05, '2026-12-19T12:00:00Z', 2),
        ('Magic Kingdom', '2026-12-20', 7, 1.28, '2026-12-13T12:00:00Z', 2),
        ('Magic Kingdom', '2026-12-21', 3, 1.15, '2026-12-18T12:00:00Z', 2),
        ('Magic Kingdom', '2026-12-25', 7, 1.50, '2026-12-18T12:00:00Z', 2),
        ('EPCOT', '2026-12-20', 7, 1.10, '2026-12-13T12:00:00Z', 2);
    `);

    const rows = await repo.getCapturedForecastsForRange(
      'Magic Kingdom',
      new Date('2026-12-20T00:00:00Z'),
      new Date('2026-12-22T00:00:00Z'),
    );

    expect(rows).toHaveLength(2);
    const dec20 = rows.find((r) => new Date(r.date).toISOString().startsWith('2026-12-20'));
    expect(dec20?.lead_days).toBe(7);
    expect(dec20?.forecast_index).toBeCloseTo(1.28, 2);
    const dec21 = rows.find((r) => new Date(r.date).toISOString().startsWith('2026-12-21'));
    expect(dec21?.lead_days).toBe(3);
  });
});
