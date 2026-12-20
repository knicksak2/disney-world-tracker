/**
 * Migration test for `0082_wait_forecast_raw_prediction.sql` (crowd-calendar R20).
 *
 * Applies the prerequisite schema migrations (0001, 0015, 0020, 0033), seeds a
 * pre-0082 accuracy row, applies 0082, and verifies the raw columns, the
 * backfill, idempotence on reapply, and the raw_sample_count CHECK.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DataType, newDb, type IMemoryDb } from 'pg-mem';
import { beforeEach, describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'migrations');
const MIGRATION = '0082_wait_forecast_raw_prediction.sql';
const EXPERIENCE_ID = '11111111-1111-4111-8111-111111111111';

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

describe('migration 0082_wait_forecast_raw_prediction (pg-mem)', () => {
  let db: IMemoryDb;

  beforeEach(() => {
    db = buildPgMemDatabase();
    applyMigration(db, '0001_init.sql');
    applyMigration(db, '0015_trips.sql');
    applyMigration(db, '0020_wait_time_intelligence.sql');
    applyMigration(db, '0033_stable_baseline_and_wait_archive.sql');
    db.public.none(
      `INSERT INTO experiences (id, upstream_entity_id, name, park, category, active)
       VALUES ('${EXPERIENCE_ID}', '${EXPERIENCE_ID}', 'Seven Dwarfs Mine Train', 'Magic Kingdom', 'Ride', true);`,
    );
    // A served tally scored before 0082, when nothing was served corrected.
    db.public.none(
      `INSERT INTO wait_forecast_accuracy (experience_id, lead_days, mae, bias, sample_count)
       VALUES ('${EXPERIENCE_ID}', 1, 10, 6, 40);`,
    );
  });

  it('backfills the raw tally from the served tally on existing accuracy rows', () => {
    applyMigration(db, MIGRATION);
    const row = db.public.one(
      `SELECT raw_mae, raw_bias, raw_sample_count FROM wait_forecast_accuracy
       WHERE experience_id = '${EXPERIENCE_ID}' AND lead_days = 1;`,
    );
    expect(row).toEqual({ raw_mae: 10, raw_bias: 6, raw_sample_count: 40 });
  });

  it('is idempotent on reapply and never clobbers a live raw tally', () => {
    applyMigration(db, MIGRATION);
    db.public.none(
      `UPDATE wait_forecast_accuracy SET raw_bias = 3
       WHERE experience_id = '${EXPERIENCE_ID}' AND lead_days = 1;`,
    );
    expect(() => applyMigration(db, MIGRATION)).not.toThrow();
    const row = db.public.one(
      `SELECT raw_bias, bias FROM wait_forecast_accuracy
       WHERE experience_id = '${EXPERIENCE_ID}' AND lead_days = 1;`,
    );
    expect(row.raw_bias).toBe(3);
    expect(row.bias).toBe(6);
  });

  it('rejects a negative raw_sample_count', () => {
    applyMigration(db, MIGRATION);
    expect(() =>
      db.public.none(
        `INSERT INTO wait_forecast_accuracy (experience_id, lead_days, raw_sample_count)
         VALUES ('${EXPERIENCE_ID}', 3, -1);`,
      ),
    ).toThrow();
  });

  it('defaults raw_sample_count to 0 on a new accuracy row', () => {
    applyMigration(db, MIGRATION);
    db.public.none(
      `INSERT INTO wait_forecast_accuracy (experience_id, lead_days) VALUES ('${EXPERIENCE_ID}', 7);`,
    );
    const row = db.public.one(
      `SELECT raw_mae, raw_bias, raw_sample_count FROM wait_forecast_accuracy
       WHERE experience_id = '${EXPERIENCE_ID}' AND lead_days = 7;`,
    );
    expect(row).toEqual({ raw_mae: null, raw_bias: null, raw_sample_count: 0 });
  });

  it('leaves both raw log columns NULL when an insert omits them', () => {
    applyMigration(db, MIGRATION);
    db.public.none(
      `INSERT INTO wait_forecast_log (experience_id, date, hour, lead_days, predicted_wait_minutes, forecasted_at)
       VALUES ('${EXPERIENCE_ID}', '2027-01-10', 10, 1, 45, '2027-01-09T12:00:00Z');`,
    );
    const row = db.public.one(
      `SELECT raw_predicted_wait_minutes, raw_error FROM wait_forecast_log
       WHERE experience_id = '${EXPERIENCE_ID}';`,
    );
    expect(row).toEqual({ raw_predicted_wait_minutes: null, raw_error: null });
  });

  it('avoids SQL the all-migrations pg-mem helper cannot build', () => {
    const sql = readFileSync(resolve(MIGRATIONS_DIR, MIGRATION), 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
    expect(sql).not.toMatch(/\bHAVING\b/i);
    expect(sql).not.toMatch(/\bOVER\s*\(/i);
    expect(sql).not.toMatch(/\bsubstr\s*\(/i);
  });
});
