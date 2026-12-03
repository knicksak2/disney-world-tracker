import React, { useEffect } from 'react';
import { View } from 'react-native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { NavigatorScreenParams } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import type {
  AttentionItemRef,
  ExperienceCategory,
  MickeyZone,
  Park,
} from '@dwt/shared';

import { setOnUnauthorizedCallback } from '../api/client';
import { useSessionStore } from '../state/sessionStore';
import ExploreStack, { type ExploreStackParamList } from './ExploreStack';
import TripsStack, { type TripsStackParamList } from './TripsStack';
import CollectionStack, { type CollectionStackParamList } from './CollectionStack';
import YouAndCrewStack, { type YouAndCrewStackParamList } from './YouAndCrewStack';
import HomeScreen from '../screens/home/HomeScreen';
import LoginScreen from '../screens/LoginScreen';
import RegisterScreen from '../screens/RegisterScreen';
import ForgotPasswordScreen from '../screens/ForgotPasswordScreen';
import ResetPasswordScreen from '../screens/ResetPasswordScreen';
import ExperienceDetailScreen from '../screens/catalog/ExperienceDetailScreen';
import MenuScreen from '../screens/catalog/MenuScreen';
import ShareComposerScreen from '../screens/share/ShareComposerScreen';
import FoodListDetailScreen from '../screens/foodLists/FoodListDetailScreen';
import FoodListDiscoveryScreen from '../screens/foodLists/FoodListDiscoveryScreen';
import ExperienceListDetailScreen from '../screens/experienceLists/ExperienceListDetailScreen';
import ExperienceListDiscoveryScreen from '../screens/experienceLists/ExperienceListDiscoveryScreen';
import NotificationCenterScreen from '../screens/notifications/NotificationCenterScreen';
import HiddenMickeysScreen from '../screens/mickeys/HiddenMickeysScreen';
import HiddenMickeyDetailScreen from '../screens/mickeys/HiddenMickeyDetailScreen';
import SubmitMickeyScreen from '../screens/mickeys/SubmitMickeyScreen';
import MySubmissionsScreen from '../screens/mickeys/MySubmissionsScreen';
import LeaderboardsScreen, {
  type LeaderboardsRouteParams,
} from '../screens/leaderboards/LeaderboardsScreen';
import OnboardingFlowScreen from '../screens/onboarding/OnboardingFlowScreen';
import OnboardingGate from '../screens/onboarding/OnboardingGate';
import AccountRestoredNotice from '../components/AccountRestoredNotice';
import { useClaimablePinsBadge } from '../components/pins/useClaimablePinsBadge';
import MagicFab from '../screens/quickAction/MagicFab';
import LogToastHost from '../screens/logging/LogToastHost';
import { makeStyles } from '../theme/makeStyles';
import { useAppTheme } from '../theme/useAppTheme';

/**
 * Root navigator for the mobile app (Tasks 12.1, 12.2, 12.6, Requirements 1.1, 1.2, 1.5, 7.2, 8.2).
 *
 * AuthStack (Login, Register) when token is null.
 * MainTabs (Home, Explore, FAB, Trips, Collection) + root modals/detail screens when authenticated.
 */

export type AuthStackParamList = {
  Login: undefined;
  Register: undefined;
  ForgotPassword: { email?: string | undefined } | undefined;
  ResetPassword: { email: string };
};

export type MainTabParamList = {
  Home: undefined;
  Explore: NavigatorScreenParams<ExploreStackParamList> | undefined;
  Trips: NavigatorScreenParams<TripsStackParamList> | undefined;
  Collection: NavigatorScreenParams<CollectionStackParamList> | undefined;
};

export type ShareComposerParams =
  | {
      kind: 'experience';
      experienceId: string;
      experienceName: string;
      // `null` for a Resort's own representing row, which has no owning Park
      // (experience-detail-redesign R4.14, R4.15); the preview falls back to
      // `resortArea` in that case (social-sharing-loop R2.3).
      park: Park | null;
      resortArea?: string | null;
      category: ExperienceCategory;
      rating?: number;
      note?: string;
    }
  | {
      kind: 'progress';
      overallPercent: number;
      perParkPercent: { [park in Park]?: number };
      perCategoryPercent: { [category in ExperienceCategory]?: number };
    }
  | {
      kind: 'pinShowcase';
    }
  | {
      // photo-uploads task 22.4 (R15.8): in-app recap share to Friends. Only
      // the trip id and name travel; the server composes the pointer payload.
      kind: 'tripSummary';
      tripId: string;
      tripName: string;
    };

export type RootStackParamList = {
  MainTabs: NavigatorScreenParams<MainTabParamList> | undefined;
  ExperienceDetail: { experienceId: string; initialLens?: 'today' | 'passport' };
  Menu: { experienceId: string; focusFoodItemId?: string };
  ShareComposer: ShareComposerParams;
  FoodListDetail: { foodListId: string };
  FoodListDiscovery: undefined;
  ExperienceListDetail: { experienceListId: string };
  ExperienceListDiscovery: undefined;
  YouAndCrew: NavigatorScreenParams<YouAndCrewStackParamList> | undefined;
  NotificationCenter: { focusRef?: AttentionItemRef } | undefined;
  PinShowcase?: { userId?: string; readOnly?: boolean };
  HiddenMickeys?: {
    experienceId?: string;
    park?: Park;
    areaType?: 'Park' | 'Resort';
    zone?: MickeyZone;
    scope?: 'all' | 'official' | 'community';
    found?: 'all' | 'found' | 'unfound';
  };
  HiddenMickeyDetail: { mickeyId: string };
  SubmitMickey?: { experienceId?: string };
  MySubmissions: undefined;
  Leaderboards?: LeaderboardsRouteParams;
  OnboardingFlow: { mode: 'firstRun' | 'replay' | 'preview' };
};

declare global {
  namespace ReactNavigation {
    interface RootParamList extends RootStackParamList {}
  }
}

const AuthStack = createNativeStackNavigator<AuthStackParamList>();
const MainTabs = createBottomTabNavigator<MainTabParamList>();
const RootStack = createNativeStackNavigator<RootStackParamList>();

function AuthStackNavigator(): JSX.Element {
  return (
    <AuthStack.Navigator screenOptions={{ headerShown: false }}>
      <AuthStack.Screen name="Login" component={LoginScreen} />
      <AuthStack.Screen name="Register" component={RegisterScreen} />
      <AuthStack.Screen name="ForgotPassword" component={ForgotPasswordScreen} />
      <AuthStack.Screen name="ResetPassword" component={ResetPasswordScreen} />
    </AuthStack.Navigator>
  );
}

const TAB_ICONS: Record<
  keyof MainTabParamList,
  { readonly focused: keyof typeof Ionicons.glyphMap; readonly unfocused: keyof typeof Ionicons.glyphMap }
> = {
  Home: { focused: 'home', unfocused: 'home-outline' },
  Explore: { focused: 'compass', unfocused: 'compass-outline' },
  Trips: { focused: 'map', unfocused: 'map-outline' },
  Collection: { focused: 'person', unfocused: 'person-outline' },
};

function EmptySlot(): JSX.Element {
  return <View />;
}

const useMainTabsStyles = makeStyles((t) => ({
  root: { flex: 1, backgroundColor: t.color.background },
}));

export type TabResetTarget = 'Explore' | 'Trips' | 'Collection';

export interface TabPressNavigationLike {
  navigate: (...args: any[]) => void;
  getState?: () =>
    | {
        readonly routes?: ReadonlyArray<{
          readonly name: string;
          readonly params?: unknown;
          readonly state?: {
            readonly routes?: ReadonlyArray<{ readonly name: string }>;
          };
        }>;
      }
    | undefined;
}

/**
 * Ensures tapping a bottom tab always lands and stays on that tab's home screen.
 *
 * Calls `preventDefault()` so React Navigation's `createNativeStackNavigator` does
 * not queue a competing `popToTop()` on the next frame, and resets the nested stack
 * cleanly when it was first initialized onto a deep non-home route (such as `PinBoard`
 * or `LiveWaits`).
 */
export function handleTabPressToHome(
  navigation: TabPressNavigationLike,
  tabName: TabResetTarget,
  homeScreen: string,
  event?: { readonly preventDefault?: () => void },
): void {
  event?.preventDefault?.();

  const tabRoute = navigation
    .getState?.()
    ?.routes?.find((r) => r.name === tabName);
  const childRoutes = tabRoute?.state?.routes;
  const tabParams = tabRoute?.params as
    | { readonly screen?: unknown; readonly initial?: unknown }
    | undefined;

  const hasNonHomeRoot =
    (Array.isArray(childRoutes) &&
      childRoutes.length > 0 &&
      childRoutes[0]?.name !== homeScreen) ||
    (childRoutes == null &&
      typeof tabParams?.screen === 'string' &&
      tabParams.screen !== homeScreen &&
      tabParams.initial !== false);

  if (hasNonHomeRoot) {
    navigation.navigate(tabName, {
      state: {
        index: 0,
        routes: [{ name: homeScreen }],
      },
    });
    return;
  }

  navigation.navigate(tabName, { screen: homeScreen });
}

/**
 * `AccountRestoredNotice` is the FIRST child so the one-time "welcome back"
 * banner (account-deletion R4.9) sits above the tab content; it renders nothing
 * unless the in-memory `accountRestoredNotice` flag is set.
 */
export function MainTabsNavigator(): JSX.Element {
  const { count: claimableCount } = useClaimablePinsBadge();
  const t = useAppTheme();
  const styles = useMainTabsStyles();

  return (
    <View style={styles.root} testID="main-tabs-root">
      <AccountRestoredNotice />
      <OnboardingGate />
      <MainTabs.Navigator
        screenOptions={({ route }) => ({
          headerShown: false,
          tabBarActiveTintColor: t.tabBar.activeTint,
          tabBarInactiveTintColor: t.tabBar.inactiveTint,
          tabBarIcon: ({ focused, color, size }) => {
            const glyphs = TAB_ICONS[route.name as keyof MainTabParamList];
            if (!glyphs) return null;
            const name = focused ? glyphs.focused : glyphs.unfocused;
            return <Ionicons name={name} size={size} color={color} />;
          },
        })}
      >
        <MainTabs.Screen name="Home" component={HomeScreen} />
        <MainTabs.Screen
          name="Explore"
          component={ExploreStack}
          options={{ headerShown: false }}
          listeners={({ navigation }) => ({
            tabPress: (e) => handleTabPressToHome(navigation, 'Explore', 'CatalogList', e),
          })}
        />
        <MainTabs.Screen
          name={'MagicFab' as any}
          component={EmptySlot}
          options={{
            tabBarButton: () => <MagicFab />,
          }}
          listeners={{
            tabPress: (e) => {
              e.preventDefault();
            },
          }}
        />
        <MainTabs.Screen
          name="Trips"
          component={TripsStack}
          options={{ headerShown: false }}
          listeners={({ navigation }) => ({
            tabPress: (e) => handleTabPressToHome(navigation, 'Trips', 'TripsList', e),
          })}
        />
        <MainTabs.Screen
          name="Collection"
          component={CollectionStack}
          options={{
            headerShown: false,
            tabBarLabel: 'You',
            ...(claimableCount > 0
              ? {
                  tabBarBadge: claimableCount > 99 ? '99+' : claimableCount,
                  tabBarBadgeStyle: {
                    backgroundColor: t.tabBar.badgeBackground,
                    color: t.tabBar.badgeText,
                    fontSize: 10,
                    fontWeight: '700',
                  },
                }
              : {}),
          }}
          listeners={({ navigation }) => ({
            tabPress: (e) => handleTabPressToHome(navigation, 'Collection', 'CollectionHome', e),
          })}
        />
      </MainTabs.Navigator>
    </View>
  );
}

function RootStackNavigator(): JSX.Element {
  return (
    <RootStack.Navigator initialRouteName="MainTabs">
      <RootStack.Screen
        name="MainTabs"
        component={MainTabsNavigator}
        options={{ headerShown: false }}
      />
      <RootStack.Screen
        name="ExperienceDetail"
        component={ExperienceDetailScreen}
        options={{ headerShown: false }}
      />
      <RootStack.Screen
        name="Menu"
        component={MenuScreen}
        options={{ headerShown: false }}
      />
      <RootStack.Screen
        name="ShareComposer"
        component={ShareComposerScreen}
        options={{ title: 'Share', presentation: 'modal' }}
      />
      <RootStack.Screen
        name="FoodListDetail"
        component={FoodListDetailScreen}
        options={{ headerShown: false }}
      />
      <RootStack.Screen
        name="FoodListDiscovery"
        component={FoodListDiscoveryScreen}
        options={{ headerShown: false }}
      />
      <RootStack.Screen
        name="ExperienceListDetail"
        component={ExperienceListDetailScreen}
        options={{ headerShown: false }}
      />
      <RootStack.Screen
        name="ExperienceListDiscovery"
        component={ExperienceListDiscoveryScreen}
        options={{ headerShown: false }}
      />
      <RootStack.Screen
        name="YouAndCrew"
        component={YouAndCrewStack}
        options={{ headerShown: false }}
      />
      <RootStack.Screen
        name="NotificationCenter"
        component={NotificationCenterScreen}
        options={{ presentation: 'modal', headerShown: false }}
      />
      <RootStack.Screen
        name="PinShowcase"
        component={require('../screens/profile/PinShowcaseScreen').default}
        options={{ headerShown: false }}
      />
      <RootStack.Screen
        name="HiddenMickeys"
        component={HiddenMickeysScreen}
        options={{ headerShown: false }}
      />
      <RootStack.Screen
        name="HiddenMickeyDetail"
        component={HiddenMickeyDetailScreen}
        options={{ headerShown: false }}
      />
      <RootStack.Screen
        name="SubmitMickey"
        component={SubmitMickeyScreen}
        options={{ headerShown: false }}
      />
      <RootStack.Screen
        name="MySubmissions"
        component={MySubmissionsScreen}
        options={{ headerShown: false }}
      />
      <RootStack.Screen
        name="Leaderboards"
        component={LeaderboardsScreen}
        options={{ headerShown: false }}
      />
      <RootStack.Screen
        name="OnboardingFlow"
        component={OnboardingFlowScreen}
        options={{ headerShown: false, presentation: 'fullScreenModal', gestureEnabled: false }}
      />
    </RootStack.Navigator>
  );
}

export default function RootNavigator(): JSX.Element {
  const token = useSessionStore((state) => state.token);
  const clearToken = useSessionStore((state) => state.clearToken);
  const queryClient = useQueryClient();

  useEffect(() => {
    setOnUnauthorizedCallback(() => {
      void clearToken();
      queryClient.clear();
    });
    return () => {
      setOnUnauthorizedCallback(null);
    };
  }, [clearToken, queryClient]);

  return (
    <>
      {token === null ? <AuthStackNavigator /> : <RootStackNavigator />}
      <LogToastHost />
    </>
  );
}
