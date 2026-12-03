// Feature: leaderboards, Property 1: Competition Ranking and Tie-Break Determinism
// Feature: leaderboards, Property 3: Coverage Scope Denominator and Percentage Invariant
// Feature: leaderboards, Property 4: Pins Rarity Tie-Break Monotonicity

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  FRIENDS_LEADERBOARD_METRICS,
  PINS,
  PIN_TIERS,
  type PinTier,
} from '@dwt/shared';

import { computePercent } from '../../../stats/computePercent.js';
import {
  REVERSE_PIN_TIERS,
  buildPinTierCounts,
  rankFriendsEntries,
  type RawFriendsMetricRow,
} from '../friendsRanking.js';

const PIN_IDS_BY_TIER: Record<PinTier, string[]> = {
  bronze: [],
  silver: [],
  gold: [],
  amethyst: [],
  pearl: [],
  prism: [],
  mythic: [],
};
for (const pin of PINS) {
  PIN_IDS_BY_TIER[pin.tier].push(pin.id);
}

const VALID_PIN_IDS = PINS.map((p) => p.id);

const rawRowArb = fc
  .record({
    userId: fc.uuid(),
    displayName: fc.string({ minLength: 1, maxLength: 24 }),
    avatarPreset: fc.option(fc.constantFrom('castle', 'spaceship', 'tree'), {
      nil: null,
    }),
    primaryValue: fc.integer({ min: 0, max: 500 }),
    secondaryValue: fc.option(fc.integer({ min: 0, max: 500 }), { nil: null }),
    pinIds: fc.array(fc.constantFrom(...VALID_PIN_IDS), { maxLength: 25 }),
  })
  .map((r) => ({ ...r }));

const cohortRowsArb = fc
  .array(rawRowArb, { minLength: 1, maxLength: 12 })
  .map((rows) => {
    const seen = new Set<string>();
    const unique: RawFriendsMetricRow[] = [];
    for (const r of rows) {
      if (seen.has(r.userId)) continue;
      seen.add(r.userId);
      const { total, tierCounts, highestTier } = buildPinTierCounts(r.pinIds);
      unique.push({
        userId: r.userId,
        displayName: r.displayName,
        avatarPreset: r.avatarPreset,
        isViewer: unique.length === 0,
        primaryValue: r.primaryValue,
        secondaryValue: r.secondaryValue,
        highestTier,
        tierCounts,
      });
      void total;
    }
    return unique;
  });

describe('friendsRanking property tests', () => {
  it('Property 1: produces permutation-invariant order, competition rank (1,2,2,4), and matching viewerRank', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...FRIENDS_LEADERBOARD_METRICS),
        fc.integer({ min: 1, max: 500 }),
        cohortRowsArb,
        fc.infiniteStream(fc.integer({ min: 0, max: 1000 })),
        (metric, scopeTotal, rows, randStream) => {
          const normalizedRows: RawFriendsMetricRow[] = rows.map((row) =>
            metric === 'pins'
              ? {
                  ...row,
                  primaryValue: Object.values(row.tierCounts!).reduce(
                    (acc, n) => acc + n,
                    0,
                  ),
                }
              : metric === 'coverage'
                ? {
                    ...row,
                    primaryValue: Math.min(row.primaryValue, scopeTotal),
                    secondaryValue: null,
                    highestTier: null,
                    tierCounts: null,
                  }
                : {
                    ...row,
                    highestTier: null,
                    tierCounts: null,
                  },
          );

          // Fisher-Yates shuffle copy to assert permutation invariance
          const shuffled = [...normalizedRows];
          const iter = randStream[Symbol.iterator]();
          for (let i = shuffled.length - 1; i > 0; i -= 1) {
            const j = iter.next().value % (i + 1);
            [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
          }

          const resA = rankFriendsEntries({
            metric,
            scopeTotal: metric === 'coverage' ? scopeTotal : null,
            rows: normalizedRows,
          });
          const resB = rankFriendsEntries({
            metric,
            scopeTotal: metric === 'coverage' ? scopeTotal : null,
            rows: shuffled,
          });

          expect(resA).toEqual(resB);
          expect(resA.entries.length).toBe(normalizedRows.length);

          // Standard competition rank: 1, 2, 2, 4 strictly on primaryValue
          for (let i = 0; i < resA.entries.length; i += 1) {
            const entry = resA.entries[i]!;
            if (i === 0) {
              expect(entry.rank).toBe(1);
            } else {
              const prev = resA.entries[i - 1]!;
              expect(entry.primaryValue).toBeLessThanOrEqual(prev.primaryValue);
              if (entry.primaryValue === prev.primaryValue) {
                expect(entry.rank).toBe(prev.rank);
              } else {
                expect(entry.rank).toBe(i + 1);
              }
            }
          }

          const viewerEntries = resA.entries.filter((e) => e.isViewer);
          expect(viewerEntries).toHaveLength(1);
          expect(resA.viewerRank).toBe(viewerEntries[0]!.rank);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('Property 3: coverage bounds and computePercent consistency across arbitrary scopes', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 400 }),
        fc.array(fc.uuid(), { minLength: 1, maxLength: 8 }),
        fc.infiniteStream(fc.integer({ min: 0, max: 400 })),
        (scopeTotal, userIds, countsStream) => {
          const uniqueIds = [...new Set(userIds)];
          const iter = countsStream[Symbol.iterator]();
          const rows: RawFriendsMetricRow[] = uniqueIds.map((userId, idx) => {
            const completed =
              scopeTotal === 0 ? 0 : iter.next().value % (scopeTotal + 1);
            return {
              userId,
              displayName: `User ${idx}`,
              avatarPreset: null,
              isViewer: idx === 0,
              primaryValue: completed,
              secondaryValue: null,
              highestTier: null,
              tierCounts: null,
            };
          });

          const { entries } = rankFriendsEntries({
            metric: 'coverage',
            scopeTotal,
            rows,
          });

          for (const entry of entries) {
            expect(entry.primaryValue).toBeGreaterThanOrEqual(0);
            expect(entry.primaryValue).toBeLessThanOrEqual(scopeTotal);
            expect(entry.percent).toBe(
              computePercent(entry.primaryValue, scopeTotal),
            );
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('Property 4: pins rarity tiebreak puts rarer tier holder ahead while sharing rank, and drops unknown pin IDs', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: PIN_TIERS.length - 1 }),
        fc.integer({ min: 0, max: 3 }),
        fc.array(fc.string({ minLength: 3, maxLength: 20 }), { maxLength: 5 }),
        (rarerIdx, commonExtra, unknownRaw) => {
          const rarerTier = REVERSE_PIN_TIERS[rarerIdx - 1]!;
          const commonTier = REVERSE_PIN_TIERS[rarerIdx]!;
          const unknownIds = unknownRaw.map((s) => `retired_unknown_${s}`);

          const rarerPins = [
            PIN_IDS_BY_TIER[rarerTier][0]!,
            ...Array.from(
              { length: commonExtra },
              () => PIN_IDS_BY_TIER[commonTier][0]!,
            ),
            ...unknownIds,
          ];
          const commonPins = Array.from(
            { length: 1 + commonExtra },
            () => PIN_IDS_BY_TIER[commonTier][0]!,
          );

          const builtRarer = buildPinTierCounts(rarerPins);
          const builtCommon = buildPinTierCounts(commonPins);

          expect(builtRarer.total).toBe(1 + commonExtra);
          expect(builtCommon.total).toBe(1 + commonExtra);

          const sumRarer = Object.values(builtRarer.tierCounts).reduce(
            (a, b) => a + b,
            0,
          );
          expect(sumRarer).toBe(builtRarer.total);

          const rows: RawFriendsMetricRow[] = [
            {
              userId: '00000000-0000-4000-8000-000000000001',
              displayName: 'Alpha Common',
              avatarPreset: null,
              isViewer: true,
              primaryValue: builtCommon.total,
              secondaryValue: null,
              highestTier: builtCommon.highestTier,
              tierCounts: builtCommon.tierCounts,
            },
            {
              userId: '00000000-0000-4000-8000-000000000002',
              displayName: 'Zeta Rarer',
              avatarPreset: null,
              isViewer: false,
              primaryValue: builtRarer.total,
              secondaryValue: null,
              highestTier: builtRarer.highestTier,
              tierCounts: builtRarer.tierCounts,
            },
          ];

          const result = rankFriendsEntries({
            metric: 'pins',
            scopeTotal: null,
            rows,
          });

          expect(result.entries[0]!.displayName).toBe('Zeta Rarer');
          expect(result.entries[0]!.rank).toBe(1);
          expect(result.entries[1]!.rank).toBe(1);
          expect(result.viewerRank).toBe(1);
        },
      ),
      { numRuns: 100 },
    );
  });
});
