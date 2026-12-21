/**
 * Migration test for `0083_crowd_model_version.sql` (crowd-calendar R21).
 *
 * Applies the prerequisite schema migrations (0001, 0015, 0020, 0033, 0082),
 * seeds one pre-0083 row in each of the four tables, applies 0083, and
 * verifies the version columns, their default of 1, the CHECK, and
 * idempotence on reapply.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DataType, newDb, type IMemoryDb } from 'pg-mem';
import { beforeEach, describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'migrations');
const MIGRATION = '0083_crowd_model_version.sql';
const EXPERIENCE_ID = '22222222-2222-4222-8222-222222222222';

function buildPgMemDatabase(): IMemoryDb {
  const db = newDb({ noAstCoverageCheck: true });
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
  db.public.registerFunction({
    name: 'char_length',
    args: [DataType.text],
    returns: DataType.integer,
    implementation: (s: unknown): number => (typeof s === 'string' ? s.length : 0),
  });
  db.public.registerFunction({
    name: 'lower',
    args: [DataType.text],
    returns: DataType.text,
    implementation: (s: unknown): string => (typeof s === 'string' ? s.toLowerCase() : ''),
  });
  return db;
}

function applyMigration(db: IMemoryDb, name: string): void {
  let sql = readFileSync(resolve(MIGRATIONS_DIR, name), 'utf8');
  sql = sql.replace(/CREATE INDEX[^;]+USING gin[^;]+;/gms, '');
  sql = sql.replace(/\s+AT\s+TIME\s+ZONE\s+('[^']*'|[A-Za-z_][\w.]*)/gimu, '');
  db.public.none(sql);
}

describe('migration 0083_crowd_model_version (pg-mem)', () => {
  let db: IMemoryDb;

  beforeEach(() => {
    db = buildPgMemDatabase();
    applyMigration(db, '0001_init.sql');
    applyMigration(db, '0015_trips.sql');
    applyMigration(db, '0020_wait_time_intelligence.sql');
    applyMigration(db, '0033_stable_baseline_and_wait_archive.sql');
    applyMigration(db, '0082_wait_forecast_raw_prediction.sql');
    db.public.none(
      `INSERT INTO experiences (id, upstream_entity_id, name, park, category, active)
       VALUES ('${EXPERIENCE_ID}', '${EXPERIENCE_ID}', 'Space Mountain', 'Magic Kingdom', 'Ride', true);`,
    );
    // State production has at deploy: rows and tallies from the old model.
    db.public.none(
      `INSERT INTO wait_forecast_log (experience_id, date, hour, lead_days, predicted_wait_minutes, forecasted_at)
       VALUES ('${EXPERIENCE_ID}', '2026-12-20', 14, 3, 72, '2026-12-17T12:00:00Z');`,
    );
    db.public.none(
      `INSERT INTO wait_forecast_accuracy (experience_id, lead_days, mae, bias, sample_count, raw_mae, raw_bias, raw_sample_count)
       VALUES ('${EXPERIENCE_ID}', 3, 16, 14, 300, 16, 14, 300);`,
    );
    db.public.none(
      `INSERT INTO crowd_forecast_log (park, date, lead_days, forecast_index, forecasted_at)
       VALUES ('Magic Kingdom', '2026-12-20', 3, 1.9, '2026-12-17T12:00:00Z');`,
    );
    db.public.none(
      `INSERT INTO crowd_forecast_accuracy (park, lead_days, mae, bias, sample_count)
       VALUES ('Magic Kingdom', 3, 0.4, 0.25, 130);`,
    );
  });

  it('marks every pre-existing row and tally as model version 1', () => {
    applyMigration(db, MIGRATION);
    expect(db.public.one(`SELECT model_version FROM wait_forecast_log;`)).toEqual({ model_version: 1 });
    expect(db.public.one(`SELECT raw_model_version FROM wait_forecast_accuracy;`)).toEqual({ raw_model_version: 1 });
    expect(db.public.one(`SELECT model_version FROM crowd_forecast_log;`)).toEqual({ model_version: 1 });
    expect(db.public.one(`SELECT model_version FROM crowd_forecast_accuracy;`)).toEqual({ model_version: 1 });
  });

  it('defaults an insert that omits the column to version 1 (an old instance during the switchover)', () => {
    applyMigration(db, MIGRATION);
    db.public.none(
      `INSERT INTO wait_forecast_log (experience_id, date, hour, lead_days, predicted_wait_minutes, forecasted_at)
       VALUES ('${EXPERIENCE_ID}', '2026-12-21', 10, 1, 40, '2026-12-20T12:00:00Z');`,
    );
    db.public.none(
      `INSERT INTO wait_forecast_accuracy (experience_id, lead_days) VALUES ('${EXPERIENCE_ID}', 7);`,
    );
    db.public.none(
      `INSERT INTO crowd_forecast_log (park, date, lead_days, forecast_index, forecasted_at)
       VALUES ('EPCOT', '2026-12-21', 1, 1.1, '2026-12-20T12:00:00Z');`,
    );
    db.public.none(`INSERT INTO crowd_forecast_accuracy (park, lead_days) VALUES ('EPCOT', 1);`);
    expect(
      db.public.one(`SELECT model_version FROM wait_forecast_log WHERE date = '2026-12-21';`),
    ).toEqual({ model_version: 1 });
    expect(
      db.public.one(`SELECT raw_model_version FROM wait_forecast_accuracy WHERE lead_days = 7;`),
    ).toEqual({ raw_model_version: 1 });
    expect(
      db.public.one(`SELECT model_version FROM crowd_forecast_log WHERE park = 'EPCOT';`),
    ).toEqual({ model_version: 1 });
    expect(
      db.public.one(`SELECT model_version FROM crowd_forecast_accuracy WHERE park = 'EPCOT';`),
    ).toEqual({ model_version: 1 });
  });

  it('rejects version 0 in all four columns', () => {
    applyMigration(db, MIGRATION);
    expect(() =>
      db.public.none(
        `INSERT INTO wait_forecast_log (experience_id, date, hour, lead_days, predicted_wait_minutes, forecasted_at, model_version)
         VALUES ('${EXPERIENCE_ID}', '2026-12-22', 10, 1, 40, '2026-12-21T12:00:00Z', 0);`,
      ),
    ).toThrow();
    expect(() =>
      db.public.none(
        `INSERT INTO wait_forecast_accuracy (experience_id, lead_days, raw_model_version)
         VALUES ('${EXPERIENCE_ID}', 1, 0);`,
      ),
    ).toThrow();
    expect(() =>
      db.public.none(
        `INSERT INTO crowd_forecast_log (park, date, lead_days, forecast_index, forecasted_at, model_version)
         VALUES ('EPCOT', '2026-12-22', 1, 1.1, '2026-12-21T12:00:00Z', 0);`,
      ),
    ).toThrow();
    expect(() =>
      db.public.none(
        `INSERT INTO crowd_forecast_accuracy (park, lead_days, model_version) VALUES ('EPCOT', 3, 0);`,
      ),
    ).toThrow();
  });

  it('is idempotent on reapply and never changes a stored version', () => {
    applyMigration(db, MIGRATION);
    db.public.none(`UPDATE wait_forecast_log SET model_version = 2;`);
    db.public.none(`UPDATE wait_forecast_accuracy SET raw_model_version = 2;`);
    db.public.none(`UPDATE crowd_forecast_log SET model_version = 2;`);
    db.public.none(`UPDATE crowd_forecast_accuracy SET model_version = 2;`);
    expect(() => applyMigration(db, MIGRATION)).not.toThrow();
    expect(db.public.one(`SELECT model_version FROM wait_forecast_log;`)).toEqual({ model_version: 2 });
    expect(db.public.one(`SELECT raw_model_version FROM wait_forecast_accuracy;`)).toEqual({ raw_model_version: 2 });
    expect(db.public.one(`SELECT model_version FROM crowd_forecast_log;`)).toEqual({ model_version: 2 });
    expect(db.public.one(`SELECT model_version FROM crowd_forecast_accuracy;`)).toEqual({ model_version: 2 });
  });

  it('avoids SQL the all-migrations pg-mem helper cannot build', () => {
    const sql = readFileSync(resolve(MIGRATIONS_DIR, MIGRATION), 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
    expect(sql).not.toMatch(/\bHAVING\b/i);
    expect(sql).not.toMatch(/\bNULLS\s+LAST\b/i);
    expect(sql).not.toMatch(/\bjsonb_array_length\s*\(/i);
    expect(sql).not.toMatch(/\bsubstr\s*\(/i);
    expect(sql).not.toMatch(/\bUPDATE\b/i);
  });
});
