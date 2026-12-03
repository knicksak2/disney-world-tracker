import React, { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import {
  FRIENDS_LEADERBOARD_METRICS,
  isAvatarPresetId,
  type FriendsLeaderboardEntryDTO,
  type FriendsLeaderboardMetric,
  type LeaderboardScope,
} from '@dwt/shared';

import { renderAvatarPreset } from '../../avatars/AvatarPresets';
import {
  Badge,
  Card,
  EmptyState,
  PrimaryButton,
  SecondaryButton,
} from '../../theme/components';
import { makeStyles } from '../../theme/makeStyles';
import { useAppTheme, usePalette } from '../../theme/useAppTheme';
import {
  LeaderboardFilterSheet,
  buildScopeFilterOptions,
  getScopeAccentColor,
} from './LeaderboardFilterSheet';
import { LeaderboardPodium } from './LeaderboardPodium';
import { LEADERBOARD_ACCENTS } from './LeaderboardsScreen.palette';
import { useFriendsLeaderboard } from './leaderboardsApi';
import {
  FRIENDS_METRIC_LABELS,
  formatFriendsScore,
  formatGlobalStanding,
  formatScopeLabel,
  shouldShowYourRankBar,
} from './leaderboardsFormat';

export interface FriendsLeaderboardTabProps {
  readonly metric: FriendsLeaderboardMetric;
  readonly scope: LeaderboardScope;
  readonly onChangeMetric: (metric: FriendsLeaderboardMetric) => void;
  readonly onChangeScope: (scope: LeaderboardScope) => void;
}

const METRIC_VISUALS: Readonly<
  Record<
    FriendsLeaderboardMetric,
    {
      readonly activeIcon: keyof typeof Ionicons.glyphMap;
      readonly inactiveIcon: keyof typeof Ionicons.glyphMap;
      readonly hint: string;
    }
  >
> = {
  coverage: {
    activeIcon: 'map',
    inactiveIcon: 'map-outline',
    hint: 'Completed experiences',
  },
  pins: {
    activeIcon: 'ribbon',
    inactiveIcon: 'ribbon-outline',
    hint: 'All-time pins earned',
  },
  visits: {
    activeIcon: 'location',
    inactiveIcon: 'location-outline',
    hint: 'Park days & visits',
  },
  food: {
    activeIcon: 'restaurant',
    inactiveIcon: 'restaurant-outline',
    hint: 'Dishes tried & rated',
  },
  mickeys: {
    activeIcon: 'sparkles',
    inactiveIcon: 'sparkles-outline',
    hint: 'Official Hidden Mickeys',
  },
};

export function FriendsLeaderboardTab({
  metric,
  scope,
  onChangeMetric,
  onChangeScope,
}: FriendsLeaderboardTabProps): JSX.Element {
  const styles = useStyles();
  const t = useAppTheme();
  const accents = usePalette(LEADERBOARD_ACCENTS);
  const navigation = useNavigation<any>();
  const insets = React.useContext(SafeAreaInsetsContext);
  const bottomInset = insets?.bottom ?? 0;
  const [refreshing, setRefreshing] = useState(false);
  const [scopeSheetOpen, setScopeSheetOpen] = useState(false);

  const query = useFriendsLeaderboard(metric, scope);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await query.refetch();
    setRefreshing(false);
  }, [query]);

  const handleSelectFriend = useCallback(
    (entry: FriendsLeaderboardEntryDTO) => {
      if (entry.isViewer) return;
      navigation.navigate('YouAndCrew', {
        screen: 'FriendProfile',
        params: {
          friendId: entry.userId,
          displayName: entry.displayName,
          initialSection: 'comparison',
        },
      });
    },
    [navigation],
  );

  const scopeOptions = useMemo(
    () =>
      buildScopeFilterOptions(
        'leaderboards-friends-scope',
        t,
        accents.resortAccent,
      ),
    [t, accents.resortAccent],
  );

  const data = query.data;
  const entries = data?.entries ?? [];
  const hasPodium = entries.length >= 3;
  // Podium slots display #1-#3 directly (with #2/#3 tappable), so start the
  // scrollable crew list below the podium at #4 to avoid repeating #1-#3.
  const listEntries = hasPodium ? entries.slice(3) : entries;
  const viewerEntry = entries.find((e) => e.isViewer);
  const showRankBar = data ? shouldShowYourRankBar(entries, data.friendCount) : false;
  const scopeColor = getScopeAccentColor(scope, t, accents.resortAccent);

  return (
    <View style={styles.container}>
      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          showRankBar ? { paddingBottom: 88 + bottomInset } : null,
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={t.color.primaryFg}
          />
        }
        showsVerticalScrollIndicator={false}
      >
        {/* 5-Column Icon Game Switcher (fits without scrolling or clipping) */}
        <View
          style={styles.metricDock}
          accessibilityRole="radiogroup"
          accessibilityLabel="Crew metric"
        >
          {FRIENDS_LEADERBOARD_METRICS.map((m) => {
            const active = metric === m;
            const visual = METRIC_VISUALS[m];
            return (
              <Pressable
                key={m}
                onPress={() => onChangeMetric(m)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                testID={`leaderboards-metric-${m}`}
                style={({ pressed }) => [
                  styles.metricBtn,
                  active
                    ? {
                        backgroundColor: t.color.surfaceAlt,
                        borderColor: t.color.primaryFg,
                      }
                    : null,
                  pressed && styles.pressed,
                ]}
              >
                <Ionicons
                  name={active ? visual.activeIcon : visual.inactiveIcon}
                  size={19}
                  color={active ? t.color.primaryFg : t.color.textSecondary}
                />
                <Text
                  style={[
                    styles.metricLabel,
                    active ? { color: t.color.primaryFg } : null,
                  ]}
                  numberOfLines={1}
                >
                  {FRIENDS_METRIC_LABELS[m]}
                </Text>
                {active ? (
                  <View
                    style={[
                      styles.metricGoldBar,
                      { backgroundColor: t.color.accent },
                    ]}
                  />
                ) : null}
              </Pressable>
            );
          })}
        </View>

        {/* Slim Utility Bar: Scope Trigger (Coverage) / Hint + Standing Pill */}
        <View style={styles.utilityBar}>
          {metric === 'coverage' ? (
            <Pressable
              onPress={() => setScopeSheetOpen(true)}
              accessibilityRole="button"
              accessibilityLabel={`Filter by park, currently ${formatScopeLabel(scope)}`}
              testID="leaderboards-friends-scope-trigger"
              style={({ pressed }) => [
                styles.scopeTrigger,
                scope !== 'all' ? styles.scopeTriggerFiltered : null,
                pressed && styles.pressed,
              ]}
            >
              <View style={[styles.scopeDot, { backgroundColor: scopeColor }]} />
              <Text
                style={[
                  styles.scopeTriggerText,
                  scope !== 'all' ? { color: t.color.primaryFg } : null,
                ]}
              >
                {formatScopeLabel(scope)}
              </Text>
              <Ionicons
                name="chevron-down"
                size={14}
                color={scope !== 'all' ? t.color.primaryFg : t.color.textSecondary}
              />
            </Pressable>
          ) : (
            <Text style={styles.metricHint}>{METRIC_VISUALS[metric].hint}</Text>
          )}

          {data ? (
            <View
              style={[
                styles.standingPill,
                {
                  backgroundColor: accents.pillBg,
                  borderColor: accents.pillBorder,
                },
              ]}
              testID="leaderboards-global-standing-pill"
            >
              <Ionicons name="earth-outline" size={14} color={accents.pillFg} />
              <Text
                style={[styles.standingText, { color: accents.pillFg }]}
                numberOfLines={2}
              >
                {formatGlobalStanding(
                  data.viewerCompletionCount,
                  data.viewerPercentile,
                )}
              </Text>
            </View>
          ) : null}
        </View>

        {/* Loading State */}
        {query.isLoading && !data ? (
          <View style={styles.centerBox} testID="leaderboards-friends-loading">
            <ActivityIndicator size="large" color={t.color.primaryFg} />
          </View>
        ) : null}

        {/* Error State */}
        {query.isError && !data ? (
          <View style={styles.centerBox} testID="leaderboards-friends-error">
            <EmptyState
              icon="cloud-offline-outline"
              title="Couldn't load crew standings"
              body="Check your connection and try again."
            />
            <SecondaryButton
              label="Try Again"
              onPress={() => void query.refetch()}
              testID="leaderboards-friends-retry"
            />
          </View>
        ) : null}

        {/* Ranked Content */}
        {data ? (
          <>
            {hasPodium ? (
              <LeaderboardPodium
                entries={entries}
                metric={metric}
                onSelectFriend={handleSelectFriend}
              />
            ) : null}

            {listEntries.length > 0 ? (
              <>
                {hasPodium ? (
                  <View style={styles.sectionHeader}>
                    <Text style={styles.sectionHeaderText}>Rest of the crew</Text>
                    <Text style={styles.sectionHeaderText}>
                      {entries.length} people
                    </Text>
                  </View>
                ) : null}

                <View style={styles.list}>
                  {listEntries.map((entry) => {
                    const score = formatFriendsScore(metric, entry);
                    const rowSummary = `#${entry.rank} ${
                      entry.isViewer
                        ? `${entry.displayName} (You)`
                        : entry.displayName
                    }, ${score.primary}, ${score.secondary}`;
                    const rowContent = (
                      <View
                        style={styles.rowInner}
                        {...(entry.isViewer
                          ? { accessibilityLabel: rowSummary }
                          : {})}
                      >
                        <View
                          style={[
                            styles.rankBadge,
                            entry.isViewer ? styles.rankBadgeViewer : null,
                          ]}
                        >
                          <Text
                            style={[
                              styles.rankText,
                              entry.isViewer ? styles.rankTextViewer : null,
                            ]}
                          >
                            {entry.rank}
                          </Text>
                        </View>

                        <View style={styles.avatarWrap}>
                          {isAvatarPresetId(entry.avatarPreset) ? (
                            renderAvatarPreset(entry.avatarPreset, 36)
                          ) : (
                            <View style={styles.avatarPlaceholder}>
                              <Text style={styles.avatarInitial}>
                                {entry.displayName.slice(0, 1).toUpperCase()}
                              </Text>
                            </View>
                          )}
                        </View>

                        <View style={styles.rowInfo}>
                          <View style={styles.nameRow}>
                            <Text style={styles.rowName} numberOfLines={1}>
                              {entry.displayName}
                            </Text>
                            {entry.isViewer ? (
                              <Badge label="You" color={t.color.primaryFg} />
                            ) : null}
                          </View>
                          <Text style={styles.rowSecondary} numberOfLines={1}>
                            {score.secondary}
                          </Text>
                        </View>

                        <View style={styles.scoreCol}>
                          <Text style={styles.scorePrimary}>{score.primary}</Text>
                          {!entry.isViewer ? (
                            <Ionicons
                              name="chevron-forward"
                              size={14}
                              color={t.color.textSecondary}
                            />
                          ) : null}
                        </View>
                      </View>
                    );

                    return (
                      <Card
                        key={entry.userId}
                        {...(!entry.isViewer
                          ? {
                              onPress: () => handleSelectFriend(entry),
                              accessibilityRole: 'button' as const,
                              accessibilityLabel: `${rowSummary}. Opens comparison.`,
                            }
                          : {})}
                        style={[
                          styles.rowCard,
                          entry.isViewer
                            ? {
                                backgroundColor: accents.viewerBg,
                                borderColor: accents.viewerBorder,
                                borderWidth: 1.5,
                              }
                            : null,
                        ]}
                        testID={`leaderboards-friend-row-${entry.userId}`}
                      >
                        {rowContent}
                      </Card>
                    );
                  })}
                </View>
              </>
            ) : null}

            {/* 0-Friends Empty Crew Prompt */}
            {data.friendCount === 0 ? (
              <Card
                style={styles.emptyCrewCard}
                testID="leaderboards-friends-empty-crew"
              >
                <EmptyState
                  icon="people-outline"
                  title="Your crew leaderboard is waiting"
                  body="Add friends to compare rides, pins, dishes, and Hidden Mickeys."
                />
                <PrimaryButton
                  label="Find Friends"
                  icon="person-add-outline"
                  onPress={() =>
                    navigation.navigate('YouAndCrew', { screen: 'FriendsSearch' })
                  }
                  testID="leaderboards-find-friends-btn"
                />
              </Card>
            ) : null}
          </>
        ) : null}
      </ScrollView>

      {/* Fixed Bottom "Your rank" Bar (friendCount >= 1 && viewer index >= 5) */}
      {showRankBar && viewerEntry ? (
        <View
          style={[
            styles.pinnedBar,
            {
              backgroundColor: accents.viewerBg,
              borderTopColor: accents.viewerBorder,
              paddingBottom: t.spacing.sm + 2 + bottomInset,
            },
          ]}
          testID="leaderboards-your-rank-bar"
          accessibilityLabel={`Your rank: #${viewerEntry.rank} ${viewerEntry.displayName}, ${formatFriendsScore(metric, viewerEntry).primary}`}
        >
          <Text style={styles.pinnedPrefix}>Your rank</Text>
          <View style={styles.pinnedRight}>
            <Text style={styles.pinnedRank}>#{viewerEntry.rank}</Text>
            <Text style={styles.pinnedName} numberOfLines={1}>
              {viewerEntry.displayName}
            </Text>
            <Text style={styles.pinnedScore}>
              {formatFriendsScore(metric, viewerEntry).primary}
            </Text>
          </View>
        </View>
      ) : null}

      <LeaderboardFilterSheet
        visible={scopeSheetOpen}
        title="Choose Park or Resort"
        options={scopeOptions}
        selectedValue={scope}
        onSelect={(val) => onChangeScope(val as LeaderboardScope)}
        onClose={() => setScopeSheetOpen(false)}
        testID="leaderboards-friends-scope-sheet"
      />
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  container: {
    flex: 1,
  },
  scrollContent: {
    padding: t.spacing.md,
    gap: t.spacing.sm + 2,
    paddingBottom: t.spacing.xxl,
  },
  metricDock: {
    flexDirection: 'row',
    backgroundColor: t.color.surface,
    borderWidth: 1,
    borderColor: t.color.border,
    borderRadius: t.radius.lg,
    padding: 5,
    gap: 5,
  },
  metricBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: t.spacing.sm,
    paddingHorizontal: 2,
    borderRadius: t.radius.md - 1,
    borderWidth: 1,
    borderColor: 'transparent',
    gap: 4,
    overflow: 'hidden',
    position: 'relative',
  },
  metricLabel: {
    ...t.typography.meta,
    fontSize: 11,
    fontWeight: '700',
    color: t.color.textSecondary,
  },
  metricGoldBar: {
    position: 'absolute',
    left: 10,
    right: 10,
    bottom: 0,
    height: 2.5,
    borderTopLeftRadius: 2,
    borderTopRightRadius: 2,
  },
  utilityBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: t.spacing.xs + 2,
  },
  scopeTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: t.color.surface,
    borderWidth: 1,
    borderColor: t.color.border,
    borderRadius: t.radius.md,
    paddingHorizontal: t.spacing.sm + 2,
    paddingVertical: t.spacing.xs + 3,
  },
  scopeTriggerFiltered: {
    backgroundColor: t.color.surfaceAlt,
    borderColor: t.color.primaryFg,
  },
  scopeDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  scopeTriggerText: {
    ...t.typography.meta,
    fontSize: 12.5,
    fontWeight: '700',
    color: t.color.textPrimary,
  },
  metricHint: {
    ...t.typography.meta,
    fontSize: 12,
    fontWeight: '600',
    color: t.color.textSecondary,
  },
  standingPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: t.radius.md,
    borderWidth: 1,
    paddingHorizontal: t.spacing.sm + 2,
    paddingVertical: t.spacing.xs + 2,
    flexShrink: 1,
  },
  standingText: {
    ...t.typography.meta,
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: t.spacing.xs,
    marginTop: t.spacing.xs,
  },
  sectionHeaderText: {
    ...t.typography.meta,
    fontSize: 11.5,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    color: t.color.textSecondary,
  },
  centerBox: {
    paddingVertical: t.spacing.xxl,
    alignItems: 'center',
    gap: t.spacing.md,
  },
  list: {
    gap: t.spacing.sm,
  },
  rowCard: {
    padding: t.spacing.md,
  },
  rowInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spacing.sm,
  },
  rankBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: t.color.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rankBadgeViewer: {
    backgroundColor: t.color.primary,
  },
  rankText: {
    ...t.typography.body,
    fontSize: 12.5,
    fontWeight: '800',
    color: t.color.textPrimary,
  },
  rankTextViewer: {
    color: t.color.textOnPrimary,
  },
  avatarWrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarPlaceholder: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: t.color.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarInitial: {
    ...t.typography.body,
    fontWeight: '700',
    color: t.color.primaryFg,
  },
  rowInfo: {
    flex: 1,
    gap: 2,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spacing.xs,
  },
  rowName: {
    ...t.typography.body,
    fontWeight: '700',
    color: t.color.textPrimary,
    flexShrink: 1,
  },
  rowSecondary: {
    ...t.typography.meta,
    color: t.color.textSecondary,
  },
  scoreCol: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  scorePrimary: {
    ...t.typography.body,
    fontWeight: '800',
    color: t.color.textPrimary,
  },
  emptyCrewCard: {
    marginTop: t.spacing.sm,
    padding: t.spacing.lg,
    gap: t.spacing.md,
  },
  pinnedBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopWidth: 1.5,
    paddingHorizontal: t.spacing.md,
    paddingVertical: t.spacing.sm + 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: t.spacing.sm,
  },
  pinnedPrefix: {
    ...t.typography.meta,
    fontWeight: '800',
    textTransform: 'uppercase',
    color: t.color.primaryFg,
  },
  pinnedRight: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: t.spacing.sm,
  },
  pinnedRank: {
    ...t.typography.body,
    fontWeight: '800',
    color: t.color.primaryFg,
  },
  pinnedName: {
    ...t.typography.body,
    fontWeight: '700',
    color: t.color.textPrimary,
    flexShrink: 1,
  },
  pinnedScore: {
    ...t.typography.body,
    fontWeight: '800',
    color: t.color.textPrimary,
  },
  pressed: {
    opacity: 0.8,
  },
}));
