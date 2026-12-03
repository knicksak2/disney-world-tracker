// Feature: experience-detail-redesign, Task 21.1 — FloatingActionDock
//
// Validates: Requirements 19.1, 19.2, 19.3, 19.4, 19.5, 19.6, 19.7
//
// Behavior summary:
//   - Fixed to the bottom of the screen, rendered across both Lenses for every
//     Experience category (R19.1).
//   - Ride / Character_Meet / Show on Today lens: Primary = "Log visit",
//     Secondary = "Add to plan" (R19.2).
//   - Ride / Character_Meet / Show on Passport lens: Primary = "Log visit",
//     Secondary = "Add to plan" (R19.3).
//   - Restaurant on both lenses: Primary = "Log dish", Secondary = "Reserve table" (R19.4).
//   - Delegates to passed-in existing handlers with no new mutation logic (R19.5).
//   - Provides non-empty accessibility labels reflecting current action labels (R19.6).
//   - Rendered with absolute bottom positioning (R19.7).

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import type { ExperienceCategory } from '@dwt/shared';

import { withAlpha } from '../../theme/theme';
import { makeStyles } from '../../theme/makeStyles';
import { useAppTheme } from '../../theme/useAppTheme';
import AddToTripOrListChoiceSheet from './AddToTripOrListChoiceSheet';
import { DOCK } from './FloatingActionDock.palette';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface FloatingActionDockProps {
  readonly category: ExperienceCategory;
  readonly activeLens: 'today' | 'passport';
  readonly isQuickService?: boolean | undefined;
  readonly onLogVisit: () => void;
  readonly onAddToPlan: () => void;
  readonly onRateMostRecent?: (() => void) | undefined;
  readonly onRateVisit?: (() => void) | undefined;
  readonly onLogDish: () => void;
  readonly onReserve?: (() => void) | undefined;
  readonly onReserveTable?: (() => void) | undefined;
  /**
   * Requirement 17.3: opens the existing AddToExperienceListsSheet. Required
   * only for the categories where the secondary action becomes the merged
   * "Add to Trip or List" choice (Ride/Character_Meet/Show, Resort) — the
   * Restaurant branch never reads this prop (Requirement 17.5).
   */
  readonly onAddToExperienceList?: (() => void) | undefined;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function FloatingActionDock({
  category,
  activeLens: _activeLens,
  isQuickService,
  onLogVisit,
  onAddToPlan,
  onRateMostRecent: _onRateMostRecent,
  onRateVisit: _onRateVisit,
  onLogDish: _onLogDish,
  onReserve,
  onReserveTable,
  onAddToExperienceList,
}: FloatingActionDockProps): JSX.Element {
  const styles = useStyles();
  const t = useAppTheme();
  // Consume the inset context directly (not `useSafeAreaInsets`, which throws
  // when no SafeAreaProvider is mounted in tests) so the floating dock clears
  // the Android system navigation bar (edge-to-edge) and iOS home indicator.
  const insets = React.useContext(SafeAreaInsetsContext);
  const bottomOffset = DOCK_BOTTOM_MARGIN + (insets?.bottom ?? 0);
  const isRestaurant = category === 'Restaurant';
  const reserveHandler = onReserve ?? onReserveTable ?? (() => {});

  // Requirement 17.1: the three non-Restaurant "Add to Trip" branches below
  // open this choice instead of calling onAddToPlan directly; the Restaurant
  // branch never sets this true (Requirement 17.5).
  const [choiceSheetVisible, setChoiceSheetVisible] = React.useState(false);

  let primaryLabel: string;
  let primaryAccessibilityLabel: string;
  let primaryIcon: keyof typeof Ionicons.glyphMap;
  let primaryHandler: () => void;

  let secondaryLabel: string;
  let secondaryAccessibilityLabel: string;
  let secondaryIcon: keyof typeof Ionicons.glyphMap;
  let secondaryHandler: () => void;

  if (category === 'Resort') {
    // R20.5: Resort on both lenses
    primaryLabel = 'Log Stay';
    primaryAccessibilityLabel = 'Log Stay';
    primaryIcon = 'bed-outline';
    primaryHandler = onLogVisit;

    secondaryLabel = 'Add to…';
    secondaryAccessibilityLabel = 'Add to trip or list';
    secondaryIcon = 'add';
    secondaryHandler = () => setChoiceSheetVisible(true);
  } else if (isRestaurant) {
    // R19.4, R21.3, unified-dining-logging R4.1: Restaurant primary action opens LogExperienceSheet
    primaryLabel = 'Log Visit';
    primaryAccessibilityLabel = 'Log visit';
    primaryIcon = 'checkmark-sharp';
    primaryHandler = onLogVisit;

    if (isQuickService || (!onReserveTable && !onReserve)) {
      secondaryLabel = 'Add to Trip';
      secondaryAccessibilityLabel = 'Add to trip';
      secondaryIcon = 'add';
      secondaryHandler = onAddToPlan;
    } else {
      secondaryLabel = 'Reserve Table';
      secondaryAccessibilityLabel = 'Reserve Table';
      secondaryIcon = 'calendar-outline';
      secondaryHandler = reserveHandler;
    }
  } else {
    // R19.2, R19.3: Ride/Character_Meet/Show on both Today and Passport lenses
    primaryLabel = 'Log Visit';
    primaryAccessibilityLabel = 'Log visit';
    primaryIcon = 'checkmark-sharp';
    primaryHandler = onLogVisit;

    secondaryLabel = 'Add to…';
    secondaryAccessibilityLabel = 'Add to trip or list';
    secondaryIcon = 'add';
    secondaryHandler = () => setChoiceSheetVisible(true);
  }

  return (
    <View
      style={[styles.container, { bottom: bottomOffset }]}
      testID="floating-action-dock"
    >
      <Pressable
        onPress={primaryHandler}
        accessibilityRole="button"
        accessibilityLabel={primaryAccessibilityLabel}
        testID="dock-primary-action"
        style={({ pressed }) => [
          styles.primaryPill,
          pressed && styles.pillPressed,
        ]}
      >
        <Ionicons name={primaryIcon} size={16} color={t.color.textOnPrimary} />
        <Text style={styles.primaryPillText}>{primaryLabel}</Text>
      </Pressable>

      <Pressable
        onPress={secondaryHandler}
        accessibilityRole="button"
        accessibilityLabel={secondaryAccessibilityLabel}
        testID="dock-secondary-action"
        style={({ pressed }) => [
          styles.secondaryPill,
          pressed && styles.pillPressed,
        ]}
      >
        <Ionicons name={secondaryIcon} size={16} color={t.color.primaryFg} />
        <Text style={styles.secondaryPillText}>{secondaryLabel}</Text>
      </Pressable>

      <AddToTripOrListChoiceSheet
        visible={choiceSheetVisible}
        onClose={() => setChoiceSheetVisible(false)}
        onAddToTrip={() => {
          setChoiceSheetVisible(false);
          onAddToPlan();
        }}
        onAddToList={() => {
          setChoiceSheetVisible(false);
          onAddToExperienceList?.();
        }}
      />
    </View>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

export const DOCK_HEIGHT = 80;
export const DOCK_BOTTOM_MARGIN = 14;

const useStyles = makeStyles((t) => ({
  container: {
    position: 'absolute',
    bottom: DOCK_BOTTOM_MARGIN,
    left: 14,
    right: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: withAlpha(t.color.surface, 0.95),
    borderRadius: 999,
    paddingVertical: 7,
    paddingHorizontal: 9,
    borderWidth: 1.5,
    borderColor: DOCK[t.scheme].dockBorder,
    shadowColor: DOCK[t.scheme].dockShadow,
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.24,
    shadowRadius: 24,
    elevation: 8,
  },
  primaryPill: {
    flex: 1.25,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: t.color.primary,
    borderRadius: 999,
    paddingVertical: 12,
    paddingHorizontal: 14,
    shadowColor: DOCK[t.scheme].primaryShadow,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.35,
    shadowRadius: 10,
    elevation: 3,
  },
  primaryPillText: {
    fontSize: 13,
    fontWeight: '800',
    color: t.color.textOnPrimary,
  },
  secondaryPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: DOCK[t.scheme].secondaryBg,
    borderWidth: 1.5,
    borderColor: DOCK[t.scheme].secondaryBorder,
    borderRadius: 999,
    paddingVertical: 12,
    paddingHorizontal: 12,
  },
  secondaryPillText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: DOCK[t.scheme].secondaryText,
  },
  pillPressed: {
    transform: [{ scale: 0.97 }],
    opacity: 0.85,
  },
}));
