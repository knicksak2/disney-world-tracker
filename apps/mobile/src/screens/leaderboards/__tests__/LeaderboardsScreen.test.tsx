import React from 'react';
import { StyleSheet } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  CommunityDishesResponseDTO,
  CommunityExperiencesResponseDTO,
  FriendsLeaderboardEntryDTO,
  FriendsLeaderboardResponseDTO,
} from '@dwt/shared';

import { apiRequest } from '../../../api/client';
import LeaderboardsScreen, {
  type LeaderboardsRouteParams,
} from '../LeaderboardsScreen';

const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
let mockRouteParams: LeaderboardsRouteParams = {};

jest.mock('@react-navigation/native', () => {
  const actual = jest.requireActual('@react-navigation/native');
  return {
    ...actual,
    useNavigation: () => ({
      navigate: mockNavigate,
      goBack: mockGoBack,
    }),
    useRoute: () => ({
      params: mockRouteParams,
    }),
  };
});

jest.mock('../../../api/client', () => {
  const actual = jest.requireActual('../../../api/client');
  return {
    __esModule: true,
    ...actual,
    apiRequest: jest.fn(),
  };
});

const mockApiRequest = apiRequest as jest.MockedFunction<typeof apiRequest>;

const USER_VIEWER = '11111111-1111-4111-8111-111111111111';
const USER_FRIEND_1 = '22222222-2222-4222-8222-222222222222';
const USER_FRIEND_3 = '22222222-2222-4222-8222-000000000002';
const EXP_1 = '33333333-3333-4333-8333-333333333333';
const EXP_2 = '33333333-3333-4333-8333-333333333334';
const FOOD_1 = '44444444-4444-4444-8444-444444444444';
const FOOD_2 = '44444444-4444-4444-8444-444444444445';

function makeFriendsEntries(
  count: number,
  viewerIndex: number,
): FriendsLeaderboardEntryDTO[] {
  return Array.from({ length: count }, (_, idx) => {
    const isViewer = idx === viewerIndex;
    const userId = isViewer
      ? USER_VIEWER
      : idx === 0
        ? USER_FRIEND_1
        : `22222222-2222-4222-8222-00000000000${idx}`;
    return {
      userId,
      displayName: isViewer ? 'Mickey Viewer' : `Pal ${idx + 1}`,
      avatarPreset: null,
      isViewer,
      rank: idx + 1,
      primaryValue: 40 - idx * 3,
      secondaryValue: null,
      percent: 80 - idx * 6,
      highestTier: null,
      tierCounts: null,
    };
  });
}

function makeFriendsResponse(
  overrides: Partial<FriendsLeaderboardResponseDTO> = {},
): FriendsLeaderboardResponseDTO {
  const entries = overrides.entries ?? makeFriendsEntries(3, 1);
  return {
    metric: 'coverage',
    scope: 'all',
    scopeTotal: 50,
    friendCount: Math.max(0, entries.length - 1),
    viewerRank: 2,
    viewerCompletionCount: 37,
    viewerPercentile: 82.4,
    entries,
    ...overrides,
  };
}

const SAMPLE_EXP_RES: CommunityExperiencesResponseDTO = {
  scope: 'all',
  category: 'all',
  entries: [
    {
      rank: 1,
      experienceId: EXP_1,
      name: 'Cosmic Rewind',
      park: 'EPCOT',
      land: 'World Discovery',
      category: 'Ride',
      value: 9.7,
      count: 14,
    },
    {
      rank: 2,
      experienceId: EXP_2,
      name: 'Jungle Cruise',
      park: 'Magic Kingdom',
      land: 'Adventureland',
      category: 'Ride',
      value: 8.4,
      count: 9,
    },
  ],
};

const SAMPLE_DISH_RES: CommunityDishesResponseDTO = {
  scope: 'all',
  entries: [
    {
      rank: 1,
      foodItemId: FOOD_1,
      dishName: 'Bread Service',
      experienceId: EXP_1,
      restaurantName: 'Sanaa',
      park: null,
      land: 'Kidani Village',
      value: 9.5,
      raterCount: 6,
    },
    {
      rank: 2,
      foodItemId: FOOD_2,
      dishName: 'Dole Whip Float',
      experienceId: EXP_2,
      restaurantName: 'Aloha Isle',
      park: 'Magic Kingdom',
      land: 'Adventureland',
      value: 9.1,
      raterCount: 11,
    },
  ],
};

describe('LeaderboardsScreen', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    mockNavigate.mockReset();
    mockGoBack.mockReset();
    mockApiRequest.mockReset();
    mockRouteParams = {};
  });

  afterEach(() => {
    queryClient.clear();
  });

  function renderScreen(params: LeaderboardsRouteParams = {}) {
    mockRouteParams = params;
    return render(
      <QueryClientProvider client={queryClient}>
        <LeaderboardsScreen />
      </QueryClientProvider>,
    );
  }

  it('loads 3-tab header, deduplicated podium, 5-icon game switcher, scope sheet, and navigates to FriendProfile Compare', async () => {
    mockApiRequest.mockImplementation(async (_m, path) => {
      if (path.startsWith('/leaderboards/friends')) {
        if (path.includes('metric=pins')) {
          return makeFriendsResponse({ metric: 'pins', scopeTotal: null });
        }
        if (path.includes('metric=visits')) {
          return makeFriendsResponse({ metric: 'visits', scopeTotal: null });
        }
        if (path.includes('metric=food')) {
          return makeFriendsResponse({ metric: 'food', scopeTotal: null });
        }
        if (path.includes('metric=mickeys')) {
          return makeFriendsResponse({ metric: 'mickeys', scopeTotal: null });
        }
        return makeFriendsResponse();
      }
      return {};
    });

    renderScreen();

    // Flush 3-tab header bar
    expect(screen.getByTestId('leaderboards-tab-friends')).toBeTruthy();
    expect(screen.getByTestId('leaderboards-tab-experiences')).toBeTruthy();
    expect(screen.getByTestId('leaderboards-tab-dishes')).toBeTruthy();

    expect(
      await screen.findByTestId('leaderboards-global-standing-pill'),
    ).toHaveTextContent('Ahead of 82% of ParkHQ trackers');
    expect(screen.getByTestId('leaderboards-podium')).toBeTruthy();

    // Stepped pedestals enforce #1 > #2 > #3 height hierarchy
    const h1 = StyleSheet.flatten(
      screen.getByTestId('leaderboards-podium-pedestal-1').props.style,
    ).minHeight as number;
    const h2 = StyleSheet.flatten(
      screen.getByTestId('leaderboards-podium-pedestal-2').props.style,
    ).minHeight as number;
    const h3 = StyleSheet.flatten(
      screen.getByTestId('leaderboards-podium-pedestal-3').props.style,
    ).minHeight as number;
    expect(h1).toBeGreaterThan(h2);
    expect(h2).toBeGreaterThan(h3);

    // Podium shows #1-#3 and does NOT duplicate them as list rows underneath
    expect(screen.queryByTestId(`leaderboards-friend-row-${USER_VIEWER}`)).toBeNull();
    expect(screen.queryByTestId(`leaderboards-friend-row-${USER_FRIEND_1}`)).toBeNull();
    expect(screen.queryByTestId(`leaderboards-friend-row-${USER_FRIEND_3}`)).toBeNull();
    expect(screen.queryByTestId('leaderboards-your-rank-bar')).toBeNull();

    // Tapping viewer's podium slot (#2) does NOT navigate
    fireEvent.press(screen.getByTestId('leaderboards-podium-slot-2'));
    expect(mockNavigate).not.toHaveBeenCalled();

    // Tapping friend's podium slot (#1) opens FriendProfile Compare and has full a11y label
    const podiumFriend = screen.getByTestId('leaderboards-podium-slot-1');
    expect(podiumFriend.props.accessibilityLabel).toBe(
      '#1 Pal 1, 80.0%, 40 experiences. Opens comparison.',
    );
    fireEvent.press(podiumFriend);
    expect(mockNavigate).toHaveBeenCalledWith('YouAndCrew', {
      screen: 'FriendProfile',
      params: {
        friendId: USER_FRIEND_1,
        displayName: 'Pal 1',
        initialSection: 'comparison',
      },
    });

    // Coverage park scope picker sheet triggers EPCOT request
    fireEvent.press(screen.getByTestId('leaderboards-friends-scope-trigger'));
    fireEvent.press(screen.getByTestId('leaderboards-friends-scope-EPCOT'));
    await waitFor(() => {
      expect(mockApiRequest).toHaveBeenCalledWith(
        'GET',
        '/leaderboards/friends?metric=coverage&scope=EPCOT',
      );
    });

    // Switch through Pins, Visits, Food, Mickeys icons (scope trigger hides off Coverage)
    for (const metric of ['pins', 'visits', 'food', 'mickeys'] as const) {
      fireEvent.press(screen.getByTestId(`leaderboards-metric-${metric}`));
      expect(screen.queryByTestId('leaderboards-friends-scope-trigger')).toBeNull();
      await waitFor(() => {
        expect(mockApiRequest).toHaveBeenCalledWith(
          'GET',
          `/leaderboards/friends?metric=${metric}&scope=all`,
        );
      });
    }
  });

  it('starts crew list at #4 when 8 entries exist and keeps safe-area padding on pinned "Your rank" bar', async () => {
    mockApiRequest.mockResolvedValueOnce(
      makeFriendsResponse({
        entries: makeFriendsEntries(8, 5),
        friendCount: 7,
        viewerRank: 6,
      }),
    );

    mockRouteParams = {};
    render(
      <SafeAreaInsetsContext.Provider
        value={{ top: 0, right: 0, bottom: 34, left: 0 }}
      >
        <QueryClientProvider client={queryClient}>
          <LeaderboardsScreen />
        </QueryClientProvider>
      </SafeAreaInsetsContext.Provider>,
    );

    const rankBar = await screen.findByTestId('leaderboards-your-rank-bar');
    expect(rankBar).toHaveTextContent(/Your rank/);
    expect(rankBar).toHaveTextContent(/#6/);
    expect(rankBar).toHaveTextContent(/Mickey Viewer/);
    expect(StyleSheet.flatten(rankBar.props.style).paddingBottom).toBe(44);

    // Ranks #1-#3 are podium-only; #4-#8 render in the list including viewer (#6)
    expect(screen.queryByTestId(`leaderboards-friend-row-${USER_FRIEND_1}`)).toBeNull();
    expect(screen.getByTestId(`leaderboards-friend-row-${USER_VIEWER}`)).toBeTruthy();
  });

  it('renders 0-friends empty crew CTA navigating to FriendsSearch and starter standing when 0 completions', async () => {
    mockApiRequest.mockResolvedValueOnce(
      makeFriendsResponse({
        entries: makeFriendsEntries(1, 0),
        friendCount: 0,
        viewerRank: 1,
        viewerCompletionCount: 0,
        viewerPercentile: 0,
      }),
    );

    renderScreen();

    expect(
      await screen.findByTestId('leaderboards-global-standing-pill'),
    ).toHaveTextContent('Log your first experience to unlock your global standing');
    expect(screen.getByTestId(`leaderboards-friend-row-${USER_VIEWER}`)).toBeTruthy();
    expect(screen.getByTestId('leaderboards-friends-empty-crew')).toBeTruthy();
    expect(screen.queryByTestId('leaderboards-podium')).toBeNull();
    expect(screen.queryByTestId('leaderboards-your-rank-bar')).toBeNull();

    fireEvent.press(screen.getByTestId('leaderboards-find-friends-btn'));
    expect(mockNavigate).toHaveBeenCalledWith('YouAndCrew', {
      screen: 'FriendsSearch',
    });
  });

  it('handles Community Experiences & Dishes tabs, Hero Spotlight #1 card, filter sheets, reset, and deep links', async () => {
    mockApiRequest.mockImplementation(async (_m, path) => {
      if (path.startsWith('/leaderboards/friends')) {
        return makeFriendsResponse();
      }
      if (path.startsWith('/leaderboards/community/experiences')) {
        return SAMPLE_EXP_RES;
      }
      if (path.startsWith('/leaderboards/community/dishes')) {
        return SAMPLE_DISH_RES;
      }
      return {};
    });

    // Backward-compatible route params: initialTab='community' + initialCommunityKind='experiences'
    renderScreen({
      initialTab: 'community',
      initialCommunityKind: 'experiences',
    });

    const expHero = await screen.findByTestId(
      `leaderboards-community-exp-${EXP_1}`,
    );
    expect(expHero).toHaveTextContent(/#1 Top Rated/);
    expect(expHero).toHaveTextContent(/Cosmic Rewind/);
    expect(expHero).toHaveTextContent(/9\.7/);
    expect(screen.getByTestId(`leaderboards-community-exp-${EXP_2}`)).toHaveTextContent(
      /Jungle Cruise/,
    );

    // Category sheet shows plain "Character Meet" label while sending enum "Character_Meet"
    fireEvent.press(screen.getByTestId('leaderboards-community-category-trigger'));
    const charOpt = screen.getByTestId(
      'leaderboards-community-category-Character_Meet',
    );
    expect(charOpt).toHaveTextContent('Character Meet');
    expect(charOpt).not.toHaveTextContent(/Character_Meet/);
    fireEvent.press(charOpt);
    await waitFor(() => {
      expect(mockApiRequest).toHaveBeenCalledWith(
        'GET',
        '/leaderboards/community/experiences?scope=all&category=Character_Meet&limit=25',
      );
    });

    // Tapping an Experience card navigates to ExperienceDetail
    fireEvent.press(
      await screen.findByTestId(`leaderboards-community-exp-${EXP_1}`),
    );
    expect(mockNavigate).toHaveBeenCalledWith('ExperienceDetail', {
      experienceId: EXP_1,
    });

    // Switch directly to Dishes via flush top header tab
    fireEvent.press(screen.getByTestId('leaderboards-tab-dishes'));
    const dishHero = await screen.findByTestId(
      `leaderboards-community-dish-${FOOD_1}`,
    );
    expect(dishHero).toHaveTextContent(/#1 Top Rated/);
    expect(dishHero).toHaveTextContent(/Bread Service/);
    expect(dishHero).toHaveTextContent(/Sanaa/);

    // Filter EPCOT via park scope sheet, then clear via Reset
    fireEvent.press(screen.getByTestId('leaderboards-community-scope-trigger'));
    fireEvent.press(screen.getByTestId('leaderboards-community-scope-EPCOT'));
    await waitFor(() => {
      expect(mockApiRequest).toHaveBeenCalledWith(
        'GET',
        '/leaderboards/community/dishes?scope=EPCOT&limit=25',
      );
    });

    fireEvent.press(screen.getByTestId('leaderboards-community-reset-filters'));
    await waitFor(() => {
      expect(mockApiRequest).toHaveBeenCalledWith(
        'GET',
        '/leaderboards/community/dishes?scope=all&limit=25',
      );
    });

    // Tapping a Dish card opens Menu focused on that dish
    fireEvent.press(screen.getByTestId(`leaderboards-community-dish-${FOOD_1}`));
    expect(mockNavigate).toHaveBeenCalledWith('Menu', {
      experienceId: EXP_1,
      focusFoodItemId: FOOD_1,
    });
  });

  it('shows error state and retries on Try Again', async () => {
    mockApiRequest
      .mockRejectedValueOnce(new Error('network_down'))
      .mockResolvedValueOnce(makeFriendsResponse());

    renderScreen();

    expect(await screen.findByTestId('leaderboards-friends-error')).toBeTruthy();
    fireEvent.press(screen.getByTestId('leaderboards-friends-retry'));

    expect(
      await screen.findByTestId('leaderboards-global-standing-pill'),
    ).toBeTruthy();
  });
});
