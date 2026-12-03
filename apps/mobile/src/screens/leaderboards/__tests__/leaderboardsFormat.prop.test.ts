// Feature: leaderboards, Property 10: Global Standing Copy

import fc from 'fast-check';
import type { FriendsLeaderboardEntryDTO } from '@dwt/shared';

import {
  formatFriendsScore,
  formatGlobalStanding,
  shouldShowYourRankBar,
} from '../leaderboardsFormat';

describe('leaderboardsFormat', () => {
  it('Property 10: formats Global Standing Pill without "Top" and rounds down via Math.floor', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: 0, max: 1000 }).map((n) => n / 10),
        (viewerCompletionCount, viewerPercentile) => {
          const copy = formatGlobalStanding(
            viewerCompletionCount,
            viewerPercentile,
          );
          expect(copy).not.toContain('Top');

          if (viewerCompletionCount === 0) {
            expect(copy).toBe(
              'Log your first experience to unlock your global standing',
            );
            return;
          }
          if (viewerPercentile === 0.0) {
            expect(copy).toBe("You're just getting started");
            return;
          }
          const floored = Math.floor(viewerPercentile);
          if (floored === 0) {
            expect(copy).toBe('Ahead of <1% of ParkHQ trackers');
          } else {
            expect(copy).toBe(`Ahead of ${floored}% of ParkHQ trackers`);
            expect(floored).toBeLessThanOrEqual(viewerPercentile);
            if (floored === 100) {
              expect(viewerPercentile).toBe(100);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('guards top-end rounding (99.6 -> 99%, never 100%)', () => {
    expect(formatGlobalStanding(10, 99.6)).toBe(
      'Ahead of 99% of ParkHQ trackers',
    );
    expect(formatGlobalStanding(10, 100.0)).toBe(
      'Ahead of 100% of ParkHQ trackers',
    );
    expect(formatGlobalStanding(10, 0.4)).toBe(
      'Ahead of <1% of ParkHQ trackers',
    );
  });

  it('shouldShowYourRankBar shows only when friendCount >= 1 and viewer index >= 5', () => {
    const makeEntries = (viewerIndex: number, count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        isViewer: idx === viewerIndex,
      }));

    expect(shouldShowYourRankBar(makeEntries(0, 1), 0)).toBe(false);
    expect(shouldShowYourRankBar(makeEntries(4, 8), 7)).toBe(false);
    expect(shouldShowYourRankBar(makeEntries(5, 8), 7)).toBe(true);
    expect(shouldShowYourRankBar(makeEntries(1, 8), 7)).toBe(false);
  });

  it('formatFriendsScore uses plain words ("experiences", "different", "found")', () => {
    const baseEntry: FriendsLeaderboardEntryDTO = {
      userId: '11111111-1111-4111-8111-111111111111',
      displayName: 'Alex',
      avatarPreset: null,
      isViewer: false,
      rank: 1,
      primaryValue: 1,
      secondaryValue: 1,
      percent: 10,
      highestTier: null,
      tierCounts: null,
    };

    expect(formatFriendsScore('coverage', baseEntry)).toEqual({
      primary: '10.0%',
      secondary: '1 experience',
    });
    expect(
      formatFriendsScore('coverage', { ...baseEntry, primaryValue: 12, percent: 45 }),
    ).toEqual({
      primary: '45.0%',
      secondary: '12 experiences',
    });
    expect(
      formatFriendsScore('visits', { ...baseEntry, primaryValue: 10, secondaryValue: 8 }),
    ).toEqual({
      primary: '10 visits',
      secondary: '8 different',
    });
    expect(formatFriendsScore('mickeys', baseEntry)).toEqual({
      primary: '1',
      secondary: 'Mickey found',
    });
    expect(
      formatFriendsScore('mickeys', { ...baseEntry, primaryValue: 3 }),
    ).toEqual({
      primary: '3',
      secondary: 'Mickeys found',
    });
  });
});
