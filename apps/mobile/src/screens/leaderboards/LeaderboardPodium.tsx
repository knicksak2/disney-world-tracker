import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  isAvatarPresetId,
  type FriendsLeaderboardEntryDTO,
  type FriendsLeaderboardMetric,
} from '@dwt/shared';

import { renderAvatarPreset } from '../../avatars/AvatarPresets';
import { makeStyles } from '../../theme/makeStyles';
import { useAppTheme, usePalette } from '../../theme/useAppTheme';
import { PODIUM_MEDALS } from './LeaderboardsScreen.palette';
import { formatFriendsScore } from './leaderboardsFormat';

export interface LeaderboardPodiumProps {
  readonly entries: readonly FriendsLeaderboardEntryDTO[];
  readonly metric: FriendsLeaderboardMetric;
  readonly onSelectFriend: (entry: FriendsLeaderboardEntryDTO) => void;
}

const PEDESTAL_HEIGHTS: Readonly<Record<1 | 2 | 3, number>> = {
  1: 118,
  2: 94,
  3: 74,
};

/**
 * Renders the top 3 crew entries as floating avatars & names atop three
 * stepped `#2 | #1 | #3` pedestals aligned along a shared base.
 */
export function LeaderboardPodium({
  entries,
  metric,
  onSelectFriend,
}: LeaderboardPodiumProps): JSX.Element | null {
  const styles = useStyles();
  const t = useAppTheme();
  const medals = usePalette(PODIUM_MEDALS);

  if (entries.length < 3) {
    return null;
  }

  // Visual order: #2 (left), #1 (center, tallest), #3 (right)
  const slots: ReadonlyArray<{
    readonly entry: FriendsLeaderboardEntryDTO;
    readonly place: 1 | 2 | 3;
    readonly bg: string;
    readonly border: string;
    readonly fg: string;
    readonly badgeBg: string;
  }> = [
    {
      entry: entries[1]!,
      place: 2,
      bg: medals.silverBg,
      border: medals.silverBorder,
      fg: medals.silverFg,
      badgeBg: medals.silverBadgeBg,
    },
    {
      entry: entries[0]!,
      place: 1,
      bg: medals.goldBg,
      border: medals.goldBorder,
      fg: medals.goldFg,
      badgeBg: medals.goldBadgeBg,
    },
    {
      entry: entries[2]!,
      place: 3,
      bg: medals.bronzeBg,
      border: medals.bronzeBorder,
      fg: medals.bronzeFg,
      badgeBg: medals.bronzeBadgeBg,
    },
  ];

  return (
    <View style={styles.podiumRow} testID="leaderboards-podium">
      {slots.map(({ entry, place, bg, border, fg, badgeBg }) => {
        const score = formatFriendsScore(metric, entry);
        const canNavigate = !entry.isViewer;
        const avatarSize = place === 1 ? 52 : 42;
        const summary = `#${entry.rank} ${
          entry.isViewer ? `${entry.displayName} (You)` : entry.displayName
        }, ${score.primary}, ${score.secondary}`;
        const label = canNavigate ? `${summary}. Opens comparison.` : summary;

        return (
          <Pressable
            key={entry.userId}
            disabled={!canNavigate}
            onPress={() => {
              if (canNavigate) onSelectFriend(entry);
            }}
            accessibilityRole={canNavigate ? 'button' : 'text'}
            accessibilityLabel={label}
            testID={`leaderboards-podium-slot-${place}`}
            style={({ pressed }) => [
              styles.slotColumn,
              place === 1 ? styles.slotColumnFirst : styles.slotColumnSide,
              pressed && canNavigate && styles.slotPressed,
            ]}
          >
            {/* Floating Avatar + Name above the pedestal */}
            <View style={styles.floatingHeader}>
              {place === 1 ? (
                <Ionicons
                  name="trophy"
                  size={16}
                  color={medals.goldFg}
                  style={styles.crownIcon}
                />
              ) : null}

              <View
                style={[
                  styles.avatarRing,
                  {
                    borderColor: border,
                    borderWidth: place === 1 ? 2.5 : 2,
                    borderRadius: (avatarSize + 8) / 2,
                  },
                ]}
              >
                {isAvatarPresetId(entry.avatarPreset) ? (
                  renderAvatarPreset(entry.avatarPreset, avatarSize)
                ) : (
                  <View
                    style={[
                      styles.avatarFallback,
                      {
                        width: avatarSize,
                        height: avatarSize,
                        borderRadius: avatarSize / 2,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.avatarInitial,
                        place === 1 ? styles.avatarInitialLarge : null,
                      ]}
                    >
                      {entry.displayName.slice(0, 1).toUpperCase()}
                    </Text>
                  </View>
                )}
              </View>

              <View style={styles.nameRow}>
                <Text style={styles.name} numberOfLines={1}>
                  {entry.displayName}
                </Text>
                {entry.isViewer ? (
                  <View style={[styles.youPill, { backgroundColor: t.color.primary }]}>
                    <Text style={styles.youPillText}>You</Text>
                  </View>
                ) : (
                  <Ionicons
                    name="chevron-forward"
                    size={12}
                    color={t.color.primaryFg}
                  />
                )}
              </View>
            </View>

            {/* Stepped Pedestal Block */}
            <View
              testID={`leaderboards-podium-pedestal-${place}`}
              style={[
                styles.pedestal,
                {
                  minHeight: PEDESTAL_HEIGHTS[place],
                  backgroundColor: bg,
                  borderColor: border,
                },
              ]}
            >
              <View style={[styles.medalPill, { backgroundColor: badgeBg }]}>
                <Ionicons
                  name={place === 1 ? 'trophy' : 'medal'}
                  size={12}
                  color={fg}
                />
                <Text style={[styles.placeLabel, { color: fg }]}>
                  #{entry.rank}
                </Text>
              </View>

              <Text
                style={[
                  styles.primaryScore,
                  place === 1 ? styles.primaryScoreFirst : null,
                ]}
                numberOfLines={1}
              >
                {score.primary}
              </Text>
              <Text style={styles.secondaryScore} numberOfLines={1}>
                {score.secondary}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  podiumRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: t.spacing.xs + 2,
    paddingTop: t.spacing.xs,
  },
  slotColumn: {
    alignItems: 'center',
  },
  slotColumnFirst: {
    flex: 1.12,
  },
  slotColumnSide: {
    flex: 1,
  },
  slotPressed: {
    opacity: 0.85,
  },
  floatingHeader: {
    alignItems: 'center',
    width: '100%',
    paddingHorizontal: 2,
  },
  crownIcon: {
    marginBottom: 2,
  },
  avatarRing: {
    padding: 2,
  },
  avatarFallback: {
    backgroundColor: t.color.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarInitial: {
    ...t.typography.body,
    fontSize: 15,
    fontWeight: '800',
    color: t.color.primaryFg,
  },
  avatarInitialLarge: {
    fontSize: 18,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    marginTop: 6,
    marginBottom: 8,
    maxWidth: '100%',
  },
  name: {
    ...t.typography.body,
    fontSize: 12.5,
    fontWeight: '700',
    color: t.color.textPrimary,
    flexShrink: 1,
  },
  youPill: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 5,
  },
  youPillText: {
    fontSize: 9.5,
    fontWeight: '800',
    textTransform: 'uppercase',
    color: t.color.textOnPrimary,
  },
  pedestal: {
    width: '100%',
    borderTopLeftRadius: t.radius.lg,
    borderTopRightRadius: t.radius.lg,
    borderBottomLeftRadius: t.radius.sm,
    borderBottomRightRadius: t.radius.sm,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'flex-start',
    paddingTop: t.spacing.sm + 2,
    paddingBottom: t.spacing.sm,
    paddingHorizontal: t.spacing.xs + 2,
  },
  medalPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: t.radius.pill,
  },
  placeLabel: {
    ...t.typography.meta,
    fontSize: 11.5,
    fontWeight: '800',
  },
  primaryScore: {
    ...t.typography.body,
    fontSize: 15,
    fontWeight: '800',
    color: t.color.textPrimary,
    marginTop: 6,
  },
  primaryScoreFirst: {
    fontSize: 18,
  },
  secondaryScore: {
    ...t.typography.meta,
    fontSize: 11,
    color: t.color.textSecondary,
    marginTop: 2,
  },
}));
