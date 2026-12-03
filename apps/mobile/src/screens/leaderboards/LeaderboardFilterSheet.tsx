import React from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { LEADERBOARD_SCOPES, type LeaderboardScope } from '@dwt/shared';

import { makeStyles } from '../../theme/makeStyles';
import type { AppTheme } from '../../theme/theme';
import { useAppTheme, usePalette } from '../../theme/useAppTheme';
import { LEADERBOARD_ACCENTS } from './LeaderboardsScreen.palette';
import { formatScopeLabel } from './leaderboardsFormat';

export function getScopeAccentColor(
  scope: LeaderboardScope,
  t: AppTheme,
  resortAccent: string,
): string {
  if (scope === 'all') return t.color.primaryFg;
  if (scope === 'Resorts') return resortAccent;
  return t.parkAccent[scope];
}

export function buildScopeFilterOptions(
  testIDPrefix: string,
  t: AppTheme,
  resortAccent: string,
): readonly FilterSheetOption[] {
  return LEADERBOARD_SCOPES.map((s) => ({
    value: s,
    label: formatScopeLabel(s),
    color: getScopeAccentColor(s, t, resortAccent),
    testID: `${testIDPrefix}-${s}`,
  }));
}

export interface FilterSheetOption {
  readonly value: string;
  readonly label: string;
  readonly color?: string;
  readonly icon?: keyof typeof Ionicons.glyphMap;
  readonly testID: string;
}

export interface LeaderboardFilterSheetProps {
  readonly visible: boolean;
  readonly title: string;
  readonly options: readonly FilterSheetOption[];
  readonly selectedValue: string;
  readonly onSelect: (value: string) => void;
  readonly onClose: () => void;
  readonly testID: string;
}

/**
 * Compact modal bottom-sheet picker for Park Scope and Experience Category filters,
 * replacing horizontally scrolling chip strips.
 */
export function LeaderboardFilterSheet({
  visible,
  title,
  options,
  selectedValue,
  onSelect,
  onClose,
  testID,
}: LeaderboardFilterSheetProps): JSX.Element {
  const styles = useStyles();
  const t = useAppTheme();
  const accents = usePalette(LEADERBOARD_ACCENTS);
  const insets = React.useContext(SafeAreaInsetsContext);
  const bottomInset = insets?.bottom ?? 0;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      testID={testID}
    >
      <Pressable
        style={[styles.backdrop, { backgroundColor: accents.modalBackdrop }]}
        onPress={onClose}
        accessibilityLabel="Close picker"
      >
        <Pressable
          onPress={(event) => event.stopPropagation()}
          style={[styles.sheet, { paddingBottom: t.spacing.md + bottomInset }]}
        >
          <View style={styles.header}>
            <Text style={styles.title}>{title}</Text>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={`Close ${title}`}
              testID={`${testID}-close`}
              style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
            >
              <Text style={styles.closeText}>Close</Text>
            </Pressable>
          </View>

          <ScrollView
            style={styles.optionsScroll}
            contentContainerStyle={styles.optionsList}
            showsVerticalScrollIndicator={false}
          >
            {options.map((option) => {
              const selected = option.value === selectedValue;
              return (
                <Pressable
                  key={option.value}
                  onPress={() => {
                    onSelect(option.value);
                    onClose();
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  testID={option.testID}
                  style={({ pressed }) => [
                    styles.optionRow,
                    selected
                      ? {
                          backgroundColor: accents.activeOptionBg,
                          borderColor: t.color.primaryFg,
                        }
                      : null,
                    pressed && styles.pressed,
                  ]}
                >
                  <View style={styles.optionLeft}>
                    {option.icon ? (
                      <Ionicons
                        name={option.icon}
                        size={17}
                        color={option.color ?? t.color.primaryFg}
                      />
                    ) : option.color ? (
                      <View
                        style={[styles.colorDot, { backgroundColor: option.color }]}
                      />
                    ) : null}
                    <Text
                      style={[
                        styles.optionLabel,
                        selected ? { color: t.color.primaryFg } : null,
                      ]}
                      numberOfLines={1}
                    >
                      {option.label}
                    </Text>
                  </View>
                  {selected ? (
                    <Ionicons
                      name="checkmark"
                      size={18}
                      color={t.color.primaryFg}
                    />
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const useStyles = makeStyles((t) => ({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: t.color.surface,
    borderTopLeftRadius: t.radius.xl,
    borderTopRightRadius: t.radius.xl,
    borderTopWidth: 1,
    borderColor: t.color.border,
    maxHeight: '72%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: t.spacing.lg,
    paddingVertical: t.spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: t.color.border,
  },
  title: {
    ...t.typography.heading,
    fontSize: 17,
    fontWeight: '800',
    color: t.color.textPrimary,
  },
  closeBtn: {
    backgroundColor: t.color.surfaceAlt,
    borderWidth: 1,
    borderColor: t.color.border,
    borderRadius: t.radius.pill,
    paddingHorizontal: t.spacing.md,
    paddingVertical: t.spacing.xs + 1,
  },
  closeText: {
    ...t.typography.meta,
    fontWeight: '700',
    color: t.color.textPrimary,
  },
  optionsScroll: {
    paddingHorizontal: t.spacing.md,
  },
  optionsList: {
    paddingVertical: t.spacing.sm + 2,
    gap: t.spacing.xs + 2,
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: t.color.surfaceAlt,
    borderWidth: 1,
    borderColor: t.color.border,
    borderRadius: t.radius.md,
    paddingHorizontal: t.spacing.md,
    paddingVertical: t.spacing.sm + 3,
    gap: t.spacing.sm,
  },
  optionLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spacing.sm + 2,
    flex: 1,
    minWidth: 0,
  },
  colorDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  optionLabel: {
    ...t.typography.body,
    fontWeight: '700',
    color: t.color.textPrimary,
    flexShrink: 1,
  },
  pressed: {
    opacity: 0.8,
  },
}));
