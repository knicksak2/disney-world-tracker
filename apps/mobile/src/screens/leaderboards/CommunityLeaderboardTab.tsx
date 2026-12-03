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
import {
  COMMUNITY_LEADERBOARD_DEFAULT_LIMIT,
  EXPERIENCE_CATEGORIES,
  type CommunityExperienceCategoryFilter,
  type CommunityLeaderboardKind,
  type LeaderboardScope,
} from '@dwt/shared';

import {
  Card,
  EmptyState,
  SecondaryButton,
} from '../../theme/components';
import { makeStyles } from '../../theme/makeStyles';
import { categoryMeta } from '../../theme/theme';
import { useAppTheme, usePalette } from '../../theme/useAppTheme';
import {
  LeaderboardFilterSheet,
  buildScopeFilterOptions,
  getScopeAccentColor,
  type FilterSheetOption,
} from './LeaderboardFilterSheet';
import { LEADERBOARD_ACCENTS, PODIUM_MEDALS } from './LeaderboardsScreen.palette';
import {
  useCommunityDishes,
  useCommunityExperiences,
} from './leaderboardsApi';
import { formatScopeLabel } from './leaderboardsFormat';

export interface CommunityLeaderboardTabProps {
  readonly kind: CommunityLeaderboardKind;
  readonly scope: LeaderboardScope;
  readonly category: CommunityExperienceCategoryFilter;
  readonly onChangeScope: (scope: LeaderboardScope) => void;
  readonly onChangeCategory: (category: CommunityExperienceCategoryFilter) => void;
}

export function CommunityLeaderboardTab({
  kind,
  scope,
  category,
  onChangeScope,
  onChangeCategory,
}: CommunityLeaderboardTabProps): JSX.Element {
  const styles = useStyles();
  const t = useAppTheme();
  const accents = usePalette(LEADERBOARD_ACCENTS);
  const medals = usePalette(PODIUM_MEDALS);
  const navigation = useNavigation<any>();
  const [refreshing, setRefreshing] = useState(false);
  const [scopeSheetOpen, setScopeSheetOpen] = useState(false);
  const [categorySheetOpen, setCategorySheetOpen] = useState(false);

  const expQuery = useCommunityExperiences(
    scope,
    category,
    COMMUNITY_LEADERBOARD_DEFAULT_LIMIT,
    kind === 'experiences',
  );
  const dishQuery = useCommunityDishes(
    scope,
    COMMUNITY_LEADERBOARD_DEFAULT_LIMIT,
    kind === 'dishes',
  );

  const activeQuery = kind === 'experiences' ? expQuery : dishQuery;

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await activeQuery.refetch();
    setRefreshing(false);
  }, [activeQuery]);

  const scopeOptions = useMemo(
    () =>
      buildScopeFilterOptions(
        'leaderboards-community-scope',
        t,
        accents.resortAccent,
      ),
    [t, accents.resortAccent],
  );

  const categoryOptions = useMemo<readonly FilterSheetOption[]>(
    () => [
      {
        value: 'all',
        label: 'All types',
        icon: 'sparkles-outline',
        color: t.color.primaryFg,
        testID: 'leaderboards-community-category-all',
      },
      ...EXPERIENCE_CATEGORIES.map((cat) => ({
        value: cat,
        label: categoryMeta[cat].label,
        icon: t.categoryVisual[cat].glyph as keyof typeof Ionicons.glyphMap,
        color: t.categoryVisual[cat].tint,
        testID: `leaderboards-community-category-${cat}`,
      })),
    ],
    [t],
  );

  const expEntries = expQuery.data?.entries ?? [];
  const dishEntries = dishQuery.data?.entries ?? [];
  const activeCount = kind === 'experiences' ? expEntries.length : dishEntries.length;
  const isLoading = activeQuery.isLoading && activeQuery.data === undefined;
  const isError = activeQuery.isError && activeQuery.data === undefined;
  const isEmpty = !isLoading && !isError && activeCount === 0;
  const hasFilters =
    scope !== 'all' || (kind === 'experiences' && category !== 'all');

  const scopeColor = getScopeAccentColor(scope, t, accents.resortAccent);
  const activeCategoryVisual =
    category === 'all' ? null : t.categoryVisual[category];
  const categoryLabel =
    category === 'all' ? 'All types' : categoryMeta[category].label;

  const resetFilters = useCallback(() => {
    onChangeScope('all');
    onChangeCategory('all');
  }, [onChangeScope, onChangeCategory]);

  function getMedalVisual(rank: number): {
    readonly bg: string;
    readonly border: string;
    readonly fg: string;
  } | null {
    if (rank === 1) {
      return {
        bg: medals.goldBadgeBg,
        border: medals.goldBorder,
        fg: medals.goldFg,
      };
    }
    if (rank === 2) {
      return {
        bg: medals.silverBadgeBg,
        border: medals.silverBorder,
        fg: medals.silverFg,
      };
    }
    if (rank === 3) {
      return {
        bg: medals.bronzeBadgeBg,
        border: medals.bronzeBorder,
        fg: medals.bronzeFg,
      };
    }
    return null;
  }

  return (
    <View style={styles.container}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={t.color.primaryFg}
          />
        }
        showsVerticalScrollIndicator={false}
      >
        {/* Slim Utility Bar: Scope Trigger + Category Trigger + Reset */}
        <View style={styles.utilityBar}>
          <View style={styles.filterGroup}>
            <Pressable
              onPress={() => setScopeSheetOpen(true)}
              accessibilityRole="button"
              accessibilityLabel={`Filter by park, currently ${formatScopeLabel(scope)}`}
              testID="leaderboards-community-scope-trigger"
              style={({ pressed }) => [
                styles.filterTrigger,
                scope !== 'all' ? styles.filterTriggerActive : null,
                pressed && styles.pressed,
              ]}
            >
              <View style={[styles.scopeDot, { backgroundColor: scopeColor }]} />
              <Text
                style={[
                  styles.filterText,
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

            {kind === 'experiences' ? (
              <Pressable
                onPress={() => setCategorySheetOpen(true)}
                accessibilityRole="button"
                accessibilityLabel={`Filter by type, currently ${categoryLabel}`}
                testID="leaderboards-community-category-trigger"
                style={({ pressed }) => [
                  styles.filterTrigger,
                  category !== 'all' ? styles.filterTriggerActive : null,
                  pressed && styles.pressed,
                ]}
              >
                <Ionicons
                  name={
                    (activeCategoryVisual?.glyph ??
                      'sparkles-outline') as keyof typeof Ionicons.glyphMap
                  }
                  size={14}
                  color={activeCategoryVisual?.tint ?? t.color.primaryFg}
                />
                <Text
                  style={[
                    styles.filterText,
                    category !== 'all' ? { color: t.color.primaryFg } : null,
                  ]}
                >
                  {categoryLabel}
                </Text>
                <Ionicons
                  name="chevron-down"
                  size={14}
                  color={
                    category !== 'all' ? t.color.primaryFg : t.color.textSecondary
                  }
                />
              </Pressable>
            ) : null}

            {hasFilters ? (
              <Pressable
                onPress={resetFilters}
                accessibilityRole="button"
                accessibilityLabel="Reset filters"
                testID="leaderboards-community-reset-filters"
                style={({ pressed }) => [styles.resetBtn, pressed && styles.pressed]}
              >
                <Text style={styles.resetText}>Reset ×</Text>
              </Pressable>
            ) : null}
          </View>

          {!isLoading && !isError ? (
            <Text style={styles.countHint}>{activeCount} rated</Text>
          ) : null}
        </View>

        {isLoading ? (
          <View style={styles.centerBox} testID="leaderboards-community-loading">
            <ActivityIndicator size="large" color={t.color.primaryFg} />
          </View>
        ) : null}

        {isError ? (
          <View style={styles.centerBox} testID="leaderboards-community-error">
            <EmptyState
              icon="cloud-offline-outline"
              title="Couldn't load community rankings"
              body="Check your connection and try again."
            />
            <SecondaryButton
              label="Try Again"
              onPress={() => void activeQuery.refetch()}
              testID="leaderboards-community-retry"
            />
          </View>
        ) : null}

        {isEmpty ? (
          <View style={styles.centerBox} testID="leaderboards-community-empty">
            <EmptyState
              icon={kind === 'experiences' ? 'sparkles-outline' : 'restaurant-outline'}
              title={
                kind === 'experiences'
                  ? 'No rated experiences match this filter yet'
                  : 'No rated dishes match this filter yet'
              }
              body="Try widening the park or type filter to see top picks."
            />
            {hasFilters ? (
              <SecondaryButton
                label="Clear Filters"
                onPress={resetFilters}
                testID="leaderboards-community-empty-reset"
              />
            ) : null}
          </View>
        ) : null}

        {!isLoading && !isError && !isEmpty && kind === 'experiences' ? (
          <View style={styles.list}>
            {expEntries.map((entry, idx) => {
              const visual = t.categoryVisual[entry.category];
              const parkLabel = entry.park ?? 'Resort';
              const accentColor = entry.park
                ? t.parkAccent[entry.park]
                : accents.resortAccent;
              const ratingCountLabel = `${entry.count} ${
                entry.count === 1 ? 'rating' : 'ratings'
              }`;
              const onPress = () =>
                navigation.navigate('ExperienceDetail', {
                  experienceId: entry.experienceId,
                });
              const a11yLabel = `#${entry.rank} ${entry.name}, ${parkLabel}${
                entry.land ? `, ${entry.land}` : ''
              }, ${visual.label}, rated ${entry.value.toFixed(1)} from ${ratingCountLabel}`;

              if (idx === 0) {
                return (
                  <Card
                    key={entry.experienceId}
                    accentColor={medals.goldBorder}
                    onPress={onPress}
                    accessibilityRole="button"
                    accessibilityLabel={a11yLabel}
                    style={[
                      styles.heroCard,
                      {
                        backgroundColor: medals.goldBg,
                        borderColor: medals.goldBorder,
                      },
                    ]}
                    testID={`leaderboards-community-exp-${entry.experienceId}`}
                  >
                    <View style={styles.heroTopLine}>
                      <View
                        style={[
                          styles.heroCrownPill,
                          { backgroundColor: medals.goldBadgeBg },
                        ]}
                      >
                        <Ionicons name="trophy" size={12} color={medals.goldFg} />
                        <Text style={[styles.heroCrownText, { color: medals.goldFg }]}>
                          #{entry.rank} Top Rated
                        </Text>
                      </View>
                      <View style={styles.heroParkTag}>
                        <View
                          style={[
                            styles.scopeDot,
                            { backgroundColor: accentColor },
                          ]}
                        />
                        <Text
                          style={[styles.heroParkText, { color: accentColor }]}
                          numberOfLines={1}
                        >
                          {parkLabel}
                        </Text>
                      </View>
                    </View>

                    <View style={styles.heroBody}>
                      <View style={styles.heroMain}>
                        <Text style={styles.heroTitle} numberOfLines={2}>
                          {entry.name}
                        </Text>
                        <View style={styles.metaLine}>
                          <Ionicons
                            name={visual.glyph as keyof typeof Ionicons.glyphMap}
                            size={13}
                            color={visual.tint}
                          />
                          <Text
                            style={[styles.catInlineLabel, { color: visual.tint }]}
                          >
                            {visual.label}
                          </Text>
                          {entry.land ? (
                            <Text style={styles.rowSubtitle} numberOfLines={1}>
                              • {entry.land}
                            </Text>
                          ) : null}
                        </View>
                      </View>

                      <View style={styles.ratingCol}>
                        <View style={styles.ratingPill}>
                          <Ionicons
                            name="star"
                            size={16}
                            color={t.color.starRating}
                          />
                          <Text style={styles.heroRatingValue}>
                            {entry.value.toFixed(1)}
                          </Text>
                        </View>
                        <Text style={styles.ratingCount}>{ratingCountLabel}</Text>
                      </View>
                    </View>
                  </Card>
                );
              }

              const medal = getMedalVisual(entry.rank);
              return (
                <Card
                  key={entry.experienceId}
                  accentColor={accentColor}
                  onPress={onPress}
                  accessibilityRole="button"
                  accessibilityLabel={a11yLabel}
                  style={styles.rowCard}
                  testID={`leaderboards-community-exp-${entry.experienceId}`}
                >
                  <View style={styles.rowInner}>
                    <View
                      style={[
                        styles.rankBadge,
                        medal
                          ? {
                              backgroundColor: medal.bg,
                              borderColor: medal.border,
                              borderWidth: 1,
                            }
                          : null,
                      ]}
                    >
                      <Text
                        style={[
                          styles.rankText,
                          medal ? { color: medal.fg } : null,
                        ]}
                      >
                        {entry.rank}
                      </Text>
                    </View>

                    <View style={styles.rowText}>
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {entry.name}
                      </Text>
                      <View style={styles.metaLine}>
                        <Ionicons
                          name={visual.glyph as keyof typeof Ionicons.glyphMap}
                          size={12}
                          color={visual.tint}
                        />
                        <Text
                          style={[styles.catInlineLabel, { color: visual.tint }]}
                        >
                          {visual.label}
                        </Text>
                        <Text style={styles.rowSubtitle} numberOfLines={1}>
                          • {parkLabel}
                          {entry.land ? ` • ${entry.land}` : ''}
                        </Text>
                      </View>
                    </View>

                    <View style={styles.ratingCol}>
                      <View style={styles.ratingPill}>
                        <Ionicons name="star" size={14} color={t.color.starRating} />
                        <Text style={styles.ratingValue}>
                          {entry.value.toFixed(1)}
                        </Text>
                      </View>
                      <Text style={styles.ratingCount}>{ratingCountLabel}</Text>
                    </View>
                  </View>
                </Card>
              );
            })}
          </View>
        ) : null}

        {!isLoading && !isError && !isEmpty && kind === 'dishes' ? (
          <View style={styles.list}>
            {dishEntries.map((entry, idx) => {
              const parkLabel = entry.park ?? 'Resort';
              const accentColor = entry.park
                ? t.parkAccent[entry.park]
                : accents.resortAccent;
              const raterLabel = `${entry.raterCount} ${
                entry.raterCount === 1 ? 'rater' : 'raters'
              }`;
              const onPress = () =>
                navigation.navigate('Menu', {
                  experienceId: entry.experienceId,
                  focusFoodItemId: entry.foodItemId,
                });
              const a11yLabel = `#${entry.rank} ${entry.dishName} at ${entry.restaurantName}, ${parkLabel}, rated ${entry.value.toFixed(1)} from ${raterLabel}`;

              if (idx === 0) {
                return (
                  <Card
                    key={entry.foodItemId}
                    accentColor={medals.goldBorder}
                    onPress={onPress}
                    accessibilityRole="button"
                    accessibilityLabel={a11yLabel}
                    style={[
                      styles.heroCard,
                      {
                        backgroundColor: medals.goldBg,
                        borderColor: medals.goldBorder,
                      },
                    ]}
                    testID={`leaderboards-community-dish-${entry.foodItemId}`}
                  >
                    <View style={styles.heroTopLine}>
                      <View
                        style={[
                          styles.heroCrownPill,
                          { backgroundColor: medals.goldBadgeBg },
                        ]}
                      >
                        <Ionicons name="trophy" size={12} color={medals.goldFg} />
                        <Text style={[styles.heroCrownText, { color: medals.goldFg }]}>
                          #{entry.rank} Top Rated
                        </Text>
                      </View>
                      <View style={styles.heroParkTag}>
                        <View
                          style={[
                            styles.scopeDot,
                            { backgroundColor: accentColor },
                          ]}
                        />
                        <Text
                          style={[styles.heroParkText, { color: accentColor }]}
                          numberOfLines={1}
                        >
                          {parkLabel}
                        </Text>
                      </View>
                    </View>

                    <View style={styles.heroBody}>
                      <View style={styles.heroMain}>
                        <Text style={styles.heroTitle} numberOfLines={2}>
                          {entry.dishName}
                        </Text>
                        <View style={styles.metaLine}>
                          <Ionicons
                            name="restaurant"
                            size={13}
                            color={t.categoryVisual.Restaurant.tint}
                          />
                          <Text
                            style={[
                              styles.catInlineLabel,
                              { color: t.categoryVisual.Restaurant.tint },
                            ]}
                            numberOfLines={1}
                          >
                            {entry.restaurantName}
                          </Text>
                          {entry.land ? (
                            <Text style={styles.rowSubtitle} numberOfLines={1}>
                              • {entry.land}
                            </Text>
                          ) : null}
                        </View>
                      </View>

                      <View style={styles.ratingCol}>
                        <View style={styles.ratingPill}>
                          <Ionicons
                            name="star"
                            size={16}
                            color={t.color.starRating}
                          />
                          <Text style={styles.heroRatingValue}>
                            {entry.value.toFixed(1)}
                          </Text>
                        </View>
                        <Text style={styles.ratingCount}>{raterLabel}</Text>
                      </View>
                    </View>
                  </Card>
                );
              }

              const medal = getMedalVisual(entry.rank);
              return (
                <Card
                  key={entry.foodItemId}
                  accentColor={accentColor}
                  onPress={onPress}
                  accessibilityRole="button"
                  accessibilityLabel={a11yLabel}
                  style={styles.rowCard}
                  testID={`leaderboards-community-dish-${entry.foodItemId}`}
                >
                  <View style={styles.rowInner}>
                    <View
                      style={[
                        styles.rankBadge,
                        medal
                          ? {
                              backgroundColor: medal.bg,
                              borderColor: medal.border,
                              borderWidth: 1,
                            }
                          : null,
                      ]}
                    >
                      <Text
                        style={[
                          styles.rankText,
                          medal ? { color: medal.fg } : null,
                        ]}
                      >
                        {entry.rank}
                      </Text>
                    </View>

                    <View style={styles.rowText}>
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {entry.dishName}
                      </Text>
                      <Text style={styles.rowSubtitle} numberOfLines={1}>
                        {entry.restaurantName} • {parkLabel}
                        {entry.land ? ` • ${entry.land}` : ''}
                      </Text>
                    </View>

                    <View style={styles.ratingCol}>
                      <View style={styles.ratingPill}>
                        <Ionicons name="star" size={14} color={t.color.starRating} />
                        <Text style={styles.ratingValue}>
                          {entry.value.toFixed(1)}
                        </Text>
                      </View>
                      <Text style={styles.ratingCount}>{raterLabel}</Text>
                    </View>
                  </View>
                </Card>
              );
            })}
          </View>
        ) : null}
      </ScrollView>

      <LeaderboardFilterSheet
        visible={scopeSheetOpen}
        title="Choose Park or Resort"
        options={scopeOptions}
        selectedValue={scope}
        onSelect={(val) => onChangeScope(val as LeaderboardScope)}
        onClose={() => setScopeSheetOpen(false)}
        testID="leaderboards-community-scope-sheet"
      />

      <LeaderboardFilterSheet
        visible={categorySheetOpen}
        title="Experience Type"
        options={categoryOptions}
        selectedValue={category}
        onSelect={(val) =>
          onChangeCategory(val as CommunityExperienceCategoryFilter)
        }
        onClose={() => setCategorySheetOpen(false)}
        testID="leaderboards-community-category-sheet"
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
  utilityBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: t.spacing.xs + 2,
  },
  filterGroup: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: t.spacing.xs + 2,
    flexShrink: 1,
  },
  filterTrigger: {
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
  filterTriggerActive: {
    backgroundColor: t.color.surfaceAlt,
    borderColor: t.color.primaryFg,
  },
  scopeDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  filterText: {
    ...t.typography.meta,
    fontSize: 12.5,
    fontWeight: '700',
    color: t.color.textPrimary,
  },
  resetBtn: {
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: t.color.borderStrong,
    borderRadius: t.radius.pill,
    paddingHorizontal: t.spacing.sm + 1,
    paddingVertical: t.spacing.xs + 1,
  },
  resetText: {
    ...t.typography.meta,
    fontSize: 11.5,
    fontWeight: '700',
    color: t.color.textSecondary,
  },
  countHint: {
    ...t.typography.meta,
    fontSize: 12,
    fontWeight: '600',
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
  heroCard: {
    padding: t.spacing.md,
    borderWidth: 1.5,
    gap: t.spacing.xs + 2,
  },
  heroTopLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: t.spacing.sm,
  },
  heroCrownPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: t.spacing.sm + 1,
    paddingVertical: 3,
    borderRadius: t.radius.pill,
  },
  heroCrownText: {
    ...t.typography.meta,
    fontSize: 11,
    fontWeight: '800',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  heroParkTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexShrink: 1,
  },
  heroParkText: {
    ...t.typography.meta,
    fontSize: 12,
    fontWeight: '700',
  },
  heroBody: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: t.spacing.md,
  },
  heroMain: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  heroTitle: {
    ...t.typography.heading,
    fontSize: 17,
    fontWeight: '800',
    color: t.color.textPrimary,
  },
  heroRatingValue: {
    ...t.typography.heading,
    fontSize: 20,
    fontWeight: '800',
    color: t.color.textPrimary,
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
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: t.color.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rankText: {
    ...t.typography.body,
    fontSize: 13,
    fontWeight: '800',
    color: t.color.textPrimary,
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  rowTitle: {
    ...t.typography.body,
    fontWeight: '700',
    color: t.color.textPrimary,
  },
  metaLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexWrap: 'nowrap',
    minWidth: 0,
  },
  catInlineLabel: {
    ...t.typography.meta,
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 0,
  },
  rowSubtitle: {
    ...t.typography.meta,
    fontSize: 12,
    color: t.color.textSecondary,
    flexShrink: 1,
  },
  ratingCol: {
    alignItems: 'flex-end',
    gap: 2,
    flexShrink: 0,
  },
  ratingPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  ratingValue: {
    ...t.typography.body,
    fontWeight: '800',
    color: t.color.textPrimary,
  },
  ratingCount: {
    ...t.typography.meta,
    fontSize: 11,
    color: t.color.textSecondary,
  },
  pressed: {
    opacity: 0.8,
  },
}));
