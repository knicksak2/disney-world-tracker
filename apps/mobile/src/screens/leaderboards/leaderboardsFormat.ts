import type {
  FriendsLeaderboardEntryDTO,
  FriendsLeaderboardMetric,
  LeaderboardScope,
} from '@dwt/shared';

export const FRIENDS_METRIC_LABELS: Readonly<Record<FriendsLeaderboardMetric, string>> = {
  coverage: 'Coverage',
  pins: 'Pins',
  visits: 'Visits',
  food: 'Food',
  mickeys: 'Mickeys',
};

/**
 * Format the viewer's anonymous global standing for the Friends tab banner.
 * Rounds down with `Math.floor` so the copy never overstates standing (R4.3,
 * Property 10) and never uses `"Top Y%"`.
 */
export function formatGlobalStanding(
  viewerCompletionCount: number,
  viewerPercentile: number,
): string {
  if (viewerCompletionCount <= 0) {
    return 'Log your first experience to unlock your global standing';
  }
  if (viewerPercentile <= 0) {
    return "You're just getting started";
  }
  const floored = Math.floor(viewerPercentile);
  if (floored === 0) {
    return 'Ahead of <1% of ParkHQ trackers';
  }
  return `Ahead of ${floored}% of ParkHQ trackers`;
}

/**
 * Show the pinned bottom `"Your rank"` bar iff the viewer has at least one
 * friend AND their entry sits outside the first 5 positions (`index >= 5`).
 */
export function shouldShowYourRankBar(
  entries: readonly { readonly isViewer: boolean }[],
  friendCount: number,
): boolean {
  if (friendCount < 1) {
    return false;
  }
  const viewerIndex = entries.findIndex((entry) => entry.isViewer);
  return viewerIndex >= 5;
}

export function formatScopeLabel(scope: LeaderboardScope): string {
  return scope === 'all' ? 'All WDW' : scope;
}

export function formatFriendsScore(
  metric: FriendsLeaderboardMetric,
  entry: FriendsLeaderboardEntryDTO,
): { readonly primary: string; readonly secondary: string } {
  switch (metric) {
    case 'coverage': {
      const pct = entry.percent !== null ? `${entry.percent.toFixed(1)}%` : '0.0%';
      const unit = entry.primaryValue === 1 ? 'experience' : 'experiences';
      return {
        primary: pct,
        secondary: `${entry.primaryValue} ${unit}`,
      };
    }
    case 'pins': {
      const unit = entry.primaryValue === 1 ? 'pin' : 'pins';
      const tierText = entry.highestTier
        ? `Best: ${entry.highestTier.charAt(0).toUpperCase()}${entry.highestTier.slice(1)}`
        : 'No pins yet';
      return {
        primary: `${entry.primaryValue} ${unit}`,
        secondary: tierText,
      };
    }
    case 'visits': {
      const visitUnit = entry.primaryValue === 1 ? 'visit' : 'visits';
      const unique = entry.secondaryValue ?? 0;
      return {
        primary: `${entry.primaryValue} ${visitUnit}`,
        secondary: `${unique} different`,
      };
    }
    case 'food': {
      const dishUnit = entry.primaryValue === 1 ? 'dish' : 'dishes';
      const logs = entry.secondaryValue ?? 0;
      const logUnit = logs === 1 ? 'log' : 'logs';
      return {
        primary: `${entry.primaryValue} ${dishUnit}`,
        secondary: `${logs} ${logUnit}`,
      };
    }
    case 'mickeys': {
      return {
        primary: `${entry.primaryValue}`,
        secondary: `${entry.primaryValue === 1 ? 'Mickey' : 'Mickeys'} found`,
      };
    }
  }
}
