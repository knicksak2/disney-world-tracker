/**
 * Migration test for `0084_wait_forecast_recent_avg_challenger.sql` (crowd-calendar R23).
 *
 * Applies the prerequisite schema migrations (0001, 0015, 0020, 0033, 0082, 0083),
 * seeds one pre-0084 forecast row and tally, applies 0084, and verifies the new
 * columns read NULL / 0 on existing rows, the sample-count CHECK, that the shared
 * challenger columns are untouched, and idempotence on reapply.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DataType, newDb, type IMemoryDb } from 'pg-mem';
import { beforeEach, describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'migrations');
const MIGRATION = '0084_wait_forecast_recent_avg_challenger.sql';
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

describe('migration 0084_wait_forecast_recent_avg_challenger (pg-mem)', () => {
  let db: IMemoryDb;

  beforeEach(() => {
    db = buildPgMemDatabase();
    applyMigration(db, '0001_init.sql');
    applyMigration(db, '0015_trips.sql');
    applyMigration(db, '0020_wait_time_intelligence.sql');
    applyMigration(db, '0033_stable_baseline_and_wait_archive.sql');
    applyMigration(db, '0082_wait_forecast_raw_prediction.sql');
    applyMigration(db, '0083_crowd_model_version.sql');
    db.public.none(
      `INSERT INTO experiences (id, upstream_entity_id, name, park, category, active)
       VALUES ('${EXPERIENCE_ID}', '${EXPERIENCE_ID}', 'Space Mountain', 'Magic Kingdom', 'Ride', true);`,
    );
    // State production has at deploy: a scored row with a shared challenger value and its tally.
    db.public.none(
      `INSERT INTO wait_forecast_log (experience_id, date, hour, lead_days, predicted_wait_minutes, forecasted_at,
                                      challenger_wait_minutes, observed_wait_minutes, error, challenger_error, model_version)
       VALUES ('${EXPERIENCE_ID}', '2026-12-20', 13, 3, 72, '2026-12-17T12:00:00Z', 65, 60, 12, 5, 3);`,
    );
    db.public.none(
      `INSERT INTO wait_forecast_accuracy (experience_id, lead_days, mae, bias, sample_count,
                                           challenger_mae, challenger_bias, challenger_sample_count)
       VALUES ('${EXPERIENCE_ID}', 3, 16, 14, 300, 9, 4, 120);`,
    );
  });

  it('leaves pre-existing rows with NULL challenger values and a zero tally', () => {
    applyMigration(db, MIGRATION);
    expect(
      db.public.one(`SELECT recent_avg_wait_minutes, recent_avg_error FROM wait_forecast_log;`),
    ).toEqual({ recent_avg_wait_minutes: null, recent_avg_error: null });
    expect(
      db.public.one(
        `SELECT recent_avg_mae, recent_avg_bias, recent_avg_sample_count FROM wait_forecast_accuracy;`,
      ),
    ).toEqual({ recent_avg_mae: null, recent_avg_bias: null, recent_avg_sample_count: 0 });
  });

  it('does not touch the shared challenger columns or the served tally', () => {
    applyMigration(db, MIGRATION);
    expect(
      db.public.one(
        `SELECT predicted_wait_minutes, challenger_wait_minutes, error, challenger_error, model_version FROM wait_forecast_log;`,
      ),
    ).toEqual({ predicted_wait_minutes: 72, challenger_wait_minutes: 65, error: 12, challenger_error: 5, model_version: 3 });
    expect(
      db.public.one(
        `SELECT mae, bias, sample_count, challenger_mae, challenger_bias, challenger_sample_count FROM wait_forecast_accuracy;`,
      ),
    ).toEqual({ mae: 16, bias: 14, sample_count: 300, challenger_mae: 9, challenger_bias: 4, challenger_sample_count: 120 });
  });

  it('stores challenger values and rejects a negative sample count', () => {
    applyMigration(db, MIGRATION);
    db.public.none(
      `INSERT INTO wait_forecast_log (experience_id, date, hour, lead_days, predicted_wait_minutes, forecasted_at,
                                      recent_avg_wait_minutes)
       VALUES ('${EXPERIENCE_ID}', '2026-12-21', 10, 1, 40, '2026-12-20T12:00:00Z', 47.5);`,
    );
    expect(
      db.public.one(`SELECT recent_avg_wait_minutes FROM wait_forecast_log WHERE date = '2026-12-21';`),
    ).toEqual({ recent_avg_wait_minutes: 47.5 });
    expect(() =>
      db.public.none(
        `INSERT INTO wait_forecast_accuracy (experience_id, lead_days, recent_avg_sample_count)
         VALUES ('${EXPERIENCE_ID}', 1, -1);`,
      ),
    ).toThrow();
  });

  it('is idempotent on reapply and never changes a stored value', () => {
    applyMigration(db, MIGRATION);
    db.public.none(`UPDATE wait_forecast_log SET recent_avg_wait_minutes = 58, recent_avg_error = -2;`);
    db.public.none(
      `UPDATE wait_forecast_accuracy SET recent_avg_mae = 7, recent_avg_bias = -1, recent_avg_sample_count = 40;`,
    );
    expect(() => applyMigration(db, MIGRATION)).not.toThrow();
    expect(
      db.public.one(`SELECT recent_avg_wait_minutes, recent_avg_error FROM wait_forecast_log;`),
    ).toEqual({ recent_avg_wait_minutes: 58, recent_avg_error: -2 });
    expect(
      db.public.one(
        `SELECT recent_avg_mae, recent_avg_bias, recent_avg_sample_count FROM wait_forecast_accuracy;`,
      ),
    ).toEqual({ recent_avg_mae: 7, recent_avg_bias: -1, recent_avg_sample_count: 40 });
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
