/**
 * The calendar behind every entry form's date.
 *
 * WHY: the form's arrows move one day at a time, which is right for
 * "yesterday" and hopeless for something from two months ago — sixty taps.
 * Here any day of the month on screen is one tap, the arrows move by month,
 * and the month's name opens a year of months for anything further back.
 *
 * Tapping a day IS the answer, so it closes the sheet; there is no OK button
 * to look for afterwards. Closing any other way leaves the date alone.
 *
 * Days after today can't be picked, the same rule the arrows follow.
 */

import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Pad } from '@/components/calculator-sheet';
import { ThemedText } from '@/components/themed-text';
import { MaxContentWidth, Radius, Scrim, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useWeekStart } from '@/hooks/use-week-start';
import {
  addDays,
  addMonths,
  formatFullDate,
  formatMonth,
  keyToDate,
  monthEnd,
  monthShort,
  monthStart,
  todayKey,
  weekdayHeadings,
} from '@/lib/date';

/** The server turns down anything older (supabase/entry-safety.sql). */
const EARLIEST_DAY = '2000-01-01';

/** Every month is drawn as six weeks, so the sheet never changes height. */
const WEEKS = 6;

type Props = {
  visible: boolean;
  /** The form's current date. */
  day: string;
  /** The form's colour, so the chosen day matches the button that saves it. */
  color: string;
  onChange: (day: string) => void;
  onClose: () => void;
};

export function DateSheet({ visible, day, color, onChange, onClose }: Props) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const weekStartsOn = useWeekStart();
  const pad = Pad[theme.scheme];
  const today = todayKey();
  const yesterday = addDays(today, -1);

  /** First day of the month on screen. */
  const [month, setMonth] = useState(() => monthStart(day));
  const [choosingMonth, setChoosingMonth] = useState(false);

  // Always opens on the month of the date in the form.
  useEffect(() => {
    if (!visible) return;
    setMonth(monthStart(day));
    setChoosingMonth(false);
  }, [visible, day]);

  const pick = (key: string) => {
    onChange(key);
    onClose();
  };

  const year = month.slice(0, 4);
  const thisMonth = monthStart(today);
  const atStart = choosingMonth ? year <= EARLIEST_DAY.slice(0, 4) : month <= EARLIEST_DAY;
  const atEnd = choosingMonth ? year >= today.slice(0, 4) : month >= thisMonth;

  /** One month at a time, or one year while choosing a month. */
  const move = (direction: -1 | 1) => {
    const next = addMonths(month, direction * (choosingMonth ? 12 : 1));
    // A year forward from last October would land past this month.
    setMonth(next > thisMonth ? thisMonth : next < EARLIEST_DAY ? EARLIEST_DAY : next);
  };

  // Sized off the screen, so a short phone still fits all six weeks.
  const rowHeight = Math.max(38, Math.min(48, Math.round(height * 0.056)));
  const dot = rowHeight - 4;

  // Blanks before the 1st, so it lands under the right weekday.
  const leading = (keyToDate(month).getDay() - weekStartsOn + 7) % 7;
  const dayCount = keyToDate(monthEnd(month)).getDate();

  const renderDay = (cell: number) => {
    const number = cell - leading + 1;
    if (number < 1 || number > dayCount) return <View key={cell} style={styles.cell} />;

    const key = addDays(month, number - 1);
    const selected = key === day;
    const disabled = key > today;
    return (
      <Pressable
        key={cell}
        onPress={() => pick(key)}
        disabled={disabled}
        style={styles.cell}
        accessibilityRole="button"
        accessibilityState={{ selected, disabled }}
        accessibilityLabel={formatFullDate(key)}>
        {({ pressed }) => (
          <View
            style={[
              styles.day,
              { width: dot, height: dot },
              key === today && { borderColor: color },
              pressed && { backgroundColor: pad.keyDown },
              selected && { backgroundColor: color, borderColor: color },
            ]}>
            <ThemedText
              style={[styles.dayText, selected && styles.onColor, disabled && styles.dim]}>
              {number}
            </ThemedText>
          </View>
        )}
      </Pressable>
    );
  };

  const renderMonth = (index: number) => {
    const key = `${year}-${String(index + 1).padStart(2, '0')}-01`;
    const selected = key === monthStart(day);
    const disabled = key > thisMonth;
    return (
      <Pressable
        key={key}
        onPress={() => {
          setMonth(key);
          setChoosingMonth(false);
        }}
        disabled={disabled}
        style={({ pressed }) => [
          styles.month,
          { backgroundColor: pad.key, borderColor: key === thisMonth ? color : pad.keyEdge },
          pressed && { backgroundColor: pad.keyDown },
          selected && { backgroundColor: color, borderColor: color },
          disabled && styles.dim,
        ]}
        accessibilityRole="button"
        accessibilityState={{ selected, disabled }}
        accessibilityLabel={formatMonth(key)}>
        <ThemedText type="smallBold" style={selected && styles.onColor}>
          {monthShort(key)}
        </ThemedText>
      </Pressable>
    );
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close the calendar">
        {/* Swallows taps so pressing between two days doesn't close it. */}
        <Pressable
          onPress={() => {}}
          style={[
            styles.sheet,
            {
              backgroundColor: pad.sheet,
              borderTopColor: pad.edge,
              paddingBottom: insets.bottom + Spacing.three,
            },
          ]}>
          <View style={[styles.grabber, { backgroundColor: pad.rule }]} />

          <View style={styles.nav}>
            <NavButton
              icon="chevron-left"
              label={choosingMonth ? 'Previous year' : 'Previous month'}
              disabled={atStart}
              onPress={() => move(-1)}
            />
            <Pressable
              onPress={() => setChoosingMonth((open) => !open)}
              style={({ pressed }) => [styles.title, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityState={{ expanded: choosingMonth }}
              accessibilityLabel={`${formatMonth(month)}. ${choosingMonth ? 'Back to the days' : 'Choose a month'}`}>
              <ThemedText style={styles.titleText}>
                {choosingMonth ? year : formatMonth(month)}
              </ThemedText>
              <MaterialIcons
                name={choosingMonth ? 'arrow-drop-up' : 'arrow-drop-down'}
                size={26}
                color={theme.textSecondary}
              />
            </Pressable>
            <NavButton
              icon="chevron-right"
              label={choosingMonth ? 'Next year' : 'Next month'}
              disabled={atEnd}
              onPress={() => move(1)}
            />
          </View>

          {/* One height for both views, so nothing moves under the thumb. */}
          <View style={{ height: HEADING_HEIGHT + WEEKS * rowHeight }}>
            {choosingMonth ? (
              <View style={styles.months}>
                {[0, 3, 6, 9].map((first) => (
                  <View key={first} style={styles.monthRow}>
                    {[0, 1, 2].map((offset) => renderMonth(first + offset))}
                  </View>
                ))}
              </View>
            ) : (
              <>
                <View style={[styles.week, styles.headings]}>
                  {weekdayHeadings(weekStartsOn).map((label) => (
                    <View key={label} style={styles.cell}>
                      <ThemedText type="small" themeColor="textSecondary" style={styles.heading}>
                        {label}
                      </ThemedText>
                    </View>
                  ))}
                </View>
                {Array.from({ length: WEEKS }, (_, week) => (
                  <View key={week} style={[styles.week, { height: rowHeight }]}>
                    {Array.from({ length: 7 }, (_unused, i) => renderDay(week * 7 + i))}
                  </View>
                ))}
              </>
            )}
          </View>

          <View style={styles.shortcuts}>
            {[
              { label: 'Today', key: today },
              { label: 'Yesterday', key: yesterday },
            ].map((shortcut) => (
              <Pressable
                key={shortcut.key}
                onPress={() => pick(shortcut.key)}
                style={({ pressed }) => [
                  styles.shortcut,
                  {
                    backgroundColor: pressed ? pad.keyDown : pad.key,
                    borderColor: shortcut.key === day ? color : pad.keyEdge,
                  },
                ]}
                accessibilityRole="button"
                accessibilityState={{ selected: shortcut.key === day }}>
                <ThemedText type="smallBold">{shortcut.label}</ThemedText>
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function NavButton({
  icon,
  label,
  disabled,
  onPress,
}: {
  icon: 'chevron-left' | 'chevron-right';
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  const pad = Pad[theme.scheme];
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={6}
      style={({ pressed }) => [
        styles.navButton,
        { backgroundColor: pressed ? pad.keyDown : pad.key, borderColor: pad.keyEdge },
        disabled && styles.dim,
      ]}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      accessibilityLabel={label}>
      <MaterialIcons name={icon} size={24} color={theme.text} />
    </Pressable>
  );
}

const HEADING_HEIGHT = 26;

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: Scrim,
    justifyContent: 'flex-end',
  },
  sheet: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    borderTopLeftRadius: Radius.large,
    borderTopRightRadius: Radius.large,
    borderTopWidth: 1,
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.two,
    gap: Spacing.three,
  },
  grabber: {
    width: 40,
    height: 4,
    borderRadius: Radius.full,
    alignSelf: 'center',
  },
  nav: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  navButton: {
    width: 40,
    height: 40,
    borderRadius: Radius.full,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 40,
    paddingLeft: Spacing.three,
    paddingRight: Spacing.two,
  },
  titleText: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '700',
  },
  week: {
    flexDirection: 'row',
  },
  headings: {
    height: HEADING_HEIGHT,
  },
  heading: {
    fontSize: 12,
    lineHeight: 18,
  },
  cell: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  day: {
    borderRadius: Radius.full,
    borderWidth: 1.5,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '600',
  },
  onColor: {
    color: '#ffffff',
  },
  months: {
    flex: 1,
    gap: Spacing.two,
  },
  monthRow: {
    flex: 1,
    flexDirection: 'row',
    gap: Spacing.two,
  },
  month: {
    flex: 1,
    borderRadius: Radius.medium,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shortcuts: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  shortcut: {
    flex: 1,
    minHeight: 46,
    borderRadius: Radius.medium,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dim: {
    opacity: 0.3,
  },
  pressed: {
    opacity: 0.7,
  },
});
