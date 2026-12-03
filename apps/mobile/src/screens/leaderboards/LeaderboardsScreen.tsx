import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useNavigation, useRoute } from '@react-navigation/native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import type {
  CommunityExperienceCategoryFilter,
  CommunityLeaderboardKind,
  FriendsLeaderboardMetric,
  LeaderboardScope,
} from '@dwt/shared';

import { ScreenContainer } from '../../theme/components';
import { makeStyles } from '../../theme/makeStyles';
import { useAppTheme, usePalette } from '../../theme/useAppTheme';
import { CommunityLeaderboardTab } from './CommunityLeaderboardTab';
import { FriendsLeaderboardTab } from './FriendsLeaderboardTab';
import { LEADERBOARD_ACCENTS } from './LeaderboardsScreen.palette';

export type LeaderboardsTopTab = 'friends' | 'experiences' | 'dishes';

export interface LeaderboardsRouteParams {
  readonly initialTab?: 'friends' | 'community' | 'experiences' | 'dishes';
  readonly initialMetric?: FriendsLeaderboardMetric;
  readonly initialCommunityKind?: CommunityLeaderboardKind;
  readonly initialScope?: LeaderboardScope;
}

function resolveInitialTab(params: LeaderboardsRouteParams): LeaderboardsTopTab {
  if (params.initialTab === 'community') {
    return params.initialCommunityKind === 'dishes' ? 'dishes' : 'experiences';
  }
  if (params.initialTab === 'experiences' || params.initialTab === 'dishes') {
    return params.initialTab;
  }
  return 'friends';
}

const TOP_TABS: ReadonlyArray<{
  readonly id: LeaderboardsTopTab;
  readonly label: string;
  readonly subtitle: string;
}> = [
  { id: 'friends', label: 'Friends', subtitle: 'All-time crew standings' },
  {
    id: 'experiences',
    label: 'Experiences',
    subtitle: 'Highest-rated parks & rides',
  },
  { id: 'dishes', label: 'Dishes', subtitle: 'Top community menu favorites' },
];

export default function LeaderboardsScreen(): JSX.Element {
  const styles = useStyles();
  const t = useAppTheme();
  const accents = usePalette(LEADERBOARD_ACCENTS);
  const insets = React.useContext(SafeAreaInsetsContext);
  const topInset = insets?.top ?? 0;
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const params = (route.params ?? {}) as LeaderboardsRouteParams;

  const [activeTab, setActiveTab] = useState<LeaderboardsTopTab>(() =>
    resolveInitialTab(params),
  );
  const [friendsMetric, setFriendsMetric] = useState<FriendsLeaderboardMetric>(
    params.initialMetric ?? 'coverage',
  );
  const [friendsScope, setFriendsScope] = useState<LeaderboardScope>(
    params.initialScope ?? 'all',
  );
  const [communityScope, setCommunityScope] = useState<LeaderboardScope>(
    params.initialScope ?? 'all',
  );
  const [communityCategory, setCommunityCategory] =
    useState<CommunityExperienceCategoryFilter>('all');

  const currentTabMeta =
    TOP_TABS.find((item) => item.id === activeTab) ?? TOP_TABS[0]!;

  return (
    <ScreenContainer style={styles.container} testID="leaderboards-screen">
      <LinearGradient
        colors={[...t.gradient.headerVivid]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[styles.header, { paddingTop: topInset + t.spacing.sm }]}
      >
        <Ionicons
          name="sparkles"
          size={14}
          color={accents.sparklePrimary}
          style={styles.sparkleTopRight}
        />
        <Ionicons
          name="star"
          size={10}
          color={accents.sparkleSecondary}
          style={styles.sparkleMidLeft}
        />

        <View style={styles.headerRow}>
          <Pressable
            testID="leaderboards-back-btn"
            onPress={() => navigation.goBack()}
            accessibilityRole="button"
            accessibilityLabel="Back"
            hitSlop={8}
            style={({ pressed }) => [
              styles.headerBackBtn,
              { backgroundColor: accents.headerBackBg },
              pressed && styles.pressed,
            ]}
          >
            <Ionicons name="arrow-back" size={22} color={t.color.textOnPrimary} />
          </Pressable>

          <View style={styles.headerTextWrap}>
            <View style={styles.headerTitleRow}>
              <Ionicons name="trophy" size={20} color={t.color.accent} />
              <Text style={styles.headerTitle} numberOfLines={1}>
                Leaderboards
              </Text>
            </View>
            <Text
              style={[styles.headerSubtitle, { color: accents.headerSubtitle }]}
              numberOfLines={1}
            >
              {currentTabMeta.subtitle}
            </Text>
          </View>
        </View>

        {/* Flush 3-Tab Header Strip */}
        <View
          style={[
            styles.tabBar,
            {
              backgroundColor: accents.headerTabBg,
              borderTopColor: accents.headerTabBorder,
            },
          ]}
          accessibilityRole="tablist"
        >
          {TOP_TABS.map((item) => {
            const selected = activeTab === item.id;
            return (
              <Pressable
                key={item.id}
                onPress={() => setActiveTab(item.id)}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                testID={`leaderboards-tab-${item.id}`}
                style={styles.tabBtn}
              >
                <Text
                  style={[
                    styles.tabLabel,
                    selected
                      ? { color: t.color.textOnPrimary, fontWeight: '800' }
                      : { color: accents.headerTabInactive },
                  ]}
                >
                  {item.label}
                </Text>
                {selected ? (
                  <View
                    style={[
                      styles.tabUnderline,
                      { backgroundColor: t.color.accent },
                    ]}
                  />
                ) : null}
              </Pressable>
            );
          })}
        </View>
      </LinearGradient>

      {activeTab === 'friends' ? (
        <FriendsLeaderboardTab
          metric={friendsMetric}
          scope={friendsScope}
          onChangeMetric={setFriendsMetric}
          onChangeScope={setFriendsScope}
        />
      ) : (
        <CommunityLeaderboardTab
          kind={activeTab}
          scope={communityScope}
          category={communityCategory}
          onChangeScope={setCommunityScope}
          onChangeCategory={setCommunityCategory}
        />
      )}
    </ScreenContainer>
  );
}

const useStyles = makeStyles((t) => ({
  container: {
    flex: 1,
    padding: 0,
    backgroundColor: t.color.background,
  },
  header: {
    overflow: 'hidden',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: t.spacing.lg,
    paddingBottom: t.spacing.md,
  },
  headerBackBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: t.spacing.sm,
  },
  headerTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spacing.sm,
  },
  headerTitle: {
    ...t.typography.title,
    color: t.color.textOnPrimary,
    flexShrink: 1,
  },
  headerSubtitle: {
    ...t.typography.meta,
    fontSize: 13,
    fontWeight: '500',
    marginTop: 2,
  },
  sparkleTopRight: {
    position: 'absolute',
    top: 44,
    right: 24,
  },
  sparkleMidLeft: {
    position: 'absolute',
    bottom: 48,
    left: 20,
  },
  tabBar: {
    flexDirection: 'row',
    borderTopWidth: 1,
    paddingHorizontal: t.spacing.sm,
  },
  tabBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: t.spacing.sm + 2,
    position: 'relative',
  },
  tabLabel: {
    ...t.typography.body,
    fontSize: 13.5,
    fontWeight: '600',
  },
  tabUnderline: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 0,
    height: 3,
    borderTopLeftRadius: 3,
    borderTopRightRadius: 3,
  },
  pressed: {
    opacity: 0.78,
  },
}));
