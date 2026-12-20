/**
 * crowd-calendar R20.3: which parks are SERVED the Step 3A per-ride wait bias
 * correction. Read from `WAIT_BIAS_SERVED_PARKS` so the list can change with a
 * Render env edit and a restart, without a code deploy. Pure; no I/O.
 */
import type { Park } from '@dwt/shared';

/** The parks the correction can be served at: the four theme parks R18 tracks. */
export const WAIT_BIAS_ELIGIBLE_PARKS: readonly Park[] = [
  'Magic Kingdom',
  'EPCOT',
  'Hollywood Studios',
  'Animal Kingdom',
];

/** Used when `WAIT_BIAS_SERVED_PARKS` is unset (user decision, 2026-11-10 check). */
export const DEFAULT_WAIT_BIAS_SERVED_PARKS: readonly Park[] = ['Magic Kingdom', 'Hollywood Studios'];

export type WaitBiasServedParksParse =
  | { ok: true; parks: Park[] }
  | { ok: false; invalid: string[] };

/**
 * Parses `WAIT_BIAS_SERVED_PARKS`: a comma-separated list of theme-park names.
 *
 * - `undefined` (unset): {@link DEFAULT_WAIT_BIAS_SERVED_PARKS}.
 * - Empty or whitespace-only: `[]`, which serves the correction nowhere and
 *   returns every park to shadow. This is the rollback lever.
 * - Entries are trimmed and matched case-insensitively, normalized to the
 *   canonical spelling, and de-duplicated in first-seen order.
 * - Any unknown entry (a water park, a typo) fails the whole value, so a
 *   mistyped edit cannot silently drop a park.
 */
export function parseWaitBiasServedParks(raw: string | undefined): WaitBiasServedParksParse {
  if (raw === undefined) return { ok: true, parks: [...DEFAULT_WAIT_BIAS_SERVED_PARKS] };
  const tokens = raw
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  const parks: Park[] = [];
  const invalid: string[] = [];
  for (const token of tokens) {
    const match = WAIT_BIAS_ELIGIBLE_PARKS.find((p) => p.toLowerCase() === token.toLowerCase());
    if (!match) {
      invalid.push(token);
    } else if (!parks.includes(match)) {
      parks.push(match);
    }
  }
  if (invalid.length > 0) return { ok: false, invalid };
  return { ok: true, parks };
}
