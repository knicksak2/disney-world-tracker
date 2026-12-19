/**
 * pg-mem compatibility shims for the admin queries that read account-deletion state. The SQL under test is not
 * changed; Postgres runs it as written. Shared by `repo.deletion.test.ts` and `routes.deletion.test.ts`.
 */
import { DataType } from 'pg-mem';

import type { DbPool } from '../../../db/pool.js';
import type { World } from '../../accountDeletion/__tests__/visibility.harness.js';

/**
 * pg-mem has no `to_char`. The admin queries use exactly two formats, the ISO instant
 * `YYYY-MM-DD"T"HH24:MI:SS.MS"Z"` and the day `YYYY-MM-DD`; both are rendered in UTC here, as Postgres does for a
 * UTC session.
 */
export function registerToChar(db: World['db']): void {
  try {
    db.public.registerFunction({
      name: 'to_char',
      args: [DataType.timestamptz, DataType.text],
      returns: DataType.text,
      implementation: (value: unknown, format: unknown): string | null => {
        if (value === null || value === undefined) return null;
        const iso = new Date(value as string | Date).toISOString();
        return String(format).includes('"T"') ? iso : iso.slice(0, 10);
      },
    });
  } catch {
    /* already registered on the shared base database */
  }
}

/**
 * pg-mem returns scalar sub-selects in a SELECT list (used by `getGrowthTotals`) as a one-element array where
 * Postgres returns the scalar, so such values are unwrapped. Every query runs exactly as the repo sends it.
 */
export function adminPoolShim(pool: World['pool']): DbPool {
  return {
    async query(text: string, params?: unknown[]) {
      const res = await pool.query(text, params);
      for (const row of res.rows as Record<string, unknown>[]) {
        for (const [k, v] of Object.entries(row)) {
          if (Array.isArray(v) && v.length <= 1) row[k] = v[0] ?? null;
        }
      }
      return res;
    },
  } as unknown as DbPool;
}
