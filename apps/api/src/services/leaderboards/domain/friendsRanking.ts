/**
 * Pure domain ranking and tie-breaking logic for Friends Leaderboards.
 *
 * No I/O, no DB, no clock. Validates: Requirements 3.2, 3.3, 3.4.
 */

import {
  PINS,
  PIN_TIERS,
  type FriendsLeaderboardEntryDTO,
  type FriendsLeaderboardMetric,
  type PinTier,
} from '@dwt/shared';

import { computePercent } from '../../stats/computePercent.js';

/** Pin tiers ordered from rarest (`mythic`) to most common (`bronze`). */
export const REVERSE_PIN_TIERS: readonly PinTier[] = [...PIN_TIERS].reverse();

const PIN_TIER_BY_ID: ReadonlyMap<string, PinTier> = new Map(
  PINS.map((pin) => [pin.id, pin.tier]),
);

export function emptyPinTierCounts(): Record<PinTier, number> {
  return {
    bronze: 0,
    silver: 0,
    gold: 0,
    amethyst: 0,
    pearl: 0,
    prism: 0,
    mythic: 0,
  };
}

/**
 * Fold awarded `user_pins.pin_id` values against `PINS`, ignoring unknown or
 * retired pin IDs so `total === sum(tierCounts)` always holds.
 */
export function buildPinTierCounts(pinIds: readonly string[]): {
  readonly total: number;
  readonly tierCounts: Readonly<Record<PinTier, number>>;
  readonly highestTier: PinTier | null;
} {
  const counts = emptyPinTierCounts();
  let total = 0;

  for (const pinId of pinIds) {
    const tier = PIN_TIER_BY_ID.get(pinId);
    if (tier !== undefined) {
      counts[tier] += 1;
      total += 1;
    }
  }

  let highestTier: PinTier | null = null;
  for (const tier of REVERSE_PIN_TIERS) {
    if (counts[tier] > 0) {
      highestTier = tier;
      break;
    }
  }

  return { total, tierCounts: counts, highestTier };
}

/**
 * Compare two pin tier histograms descending from rarest (`mythic`) to most
 * common (`bronze`). Returns `< 0` when `a` is rarer (sorts ahead of `b`).
 */
export function comparePinRarities(
  a: Readonly<Record<PinTier, number>>,
  b: Readonly<Record<PinTier, number>>,
): number {
  for (const tier of REVERSE_PIN_TIERS) {
    const diff = b[tier] - a[tier];
    if (diff !== 0) {
      return diff;
    }
  }
  return 0;
}

export interface RawFriendsMetricRow {
  readonly userId: string;
  readonly displayName: string;
  readonly avatarPreset: string | null;
  readonly isViewer: boolean;
  readonly primaryValue: number;
  readonly secondaryValue: number | null;
  readonly highestTier: PinTier | null;
  readonly tierCounts: Readonly<Record<PinTier, number>> | null;
}

export interface RankFriendsInput {
  readonly metric: FriendsLeaderboardMetric;
  readonly scopeTotal: number | null;
  readonly rows: readonly RawFriendsMetricRow[];
}

export interface RankFriendsResult {
  readonly entries: readonly FriendsLeaderboardEntryDTO[];
  readonly viewerRank: number;
}

function compareDisplayNameAndId(
  a: RawFriendsMetricRow,
  b: RawFriendsMetricRow,
): number {
  const nameA = a.displayName.toLowerCase();
  const nameB = b.displayName.toLowerCase();
  if (nameA < nameB) return -1;
  if (nameA > nameB) return 1;
  if (a.userId < b.userId) return -1;
  if (a.userId > b.userId) return 1;
  return 0;
}

/**
 * Sort cohort rows deterministically by metric + tiebreakers and assign
 * standard competition ranks (`1, 2, 2, 4`) strictly on `primaryValue`.
 */
export function rankFriendsEntries(input: RankFriendsInput): RankFriendsResult {
  const { metric, scopeTotal, rows } = input;
  const sorted = [...rows].sort((a, b) => {
    const primaryDiff = b.primaryValue - a.primaryValue;
    if (primaryDiff !== 0) {
      return primaryDiff;
    }

    if (metric === 'pins') {
      const rarityDiff = comparePinRarities(
        a.tierCounts ?? emptyPinTierCounts(),
        b.tierCounts ?? emptyPinTierCounts(),
      );
      if (rarityDiff !== 0) {
        return rarityDiff;
      }
    } else if (metric === 'visits' || metric === 'food') {
      const secondaryDiff = (b.secondaryValue ?? 0) - (a.secondaryValue ?? 0);
      if (secondaryDiff !== 0) {
        return secondaryDiff;
      }
    }

    return compareDisplayNameAndId(a, b);
  });

  const entries: FriendsLeaderboardEntryDTO[] = [];
  let viewerRank = 1;
  let currentRank = 1;

  for (let i = 0; i < sorted.length; i += 1) {
    const row = sorted[i]!;
    if (i > 0 && row.primaryValue !== sorted[i - 1]!.primaryValue) {
      currentRank = i + 1;
    }

    const percent =
      metric === 'coverage'
        ? computePercent(row.primaryValue, scopeTotal ?? 0)
        : null;

    if (row.isViewer) {
      viewerRank = currentRank;
    }

    entries.push({
      userId: row.userId,
      displayName: row.displayName,
      avatarPreset: row.avatarPreset,
      isViewer: row.isViewer,
      rank: currentRank,
      primaryValue: row.primaryValue,
      secondaryValue: row.secondaryValue,
      percent,
      highestTier: row.highestTier,
      tierCounts: row.tierCounts,
    });
  }

  return { entries, viewerRank };
}
