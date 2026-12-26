/**
 * Count the cash in your hand: how many of each note, and what it comes to.
 *
 * A calculator, not a ledger — nothing here is an entry and nothing syncs. The
 * count is kept on this phone, per account, so a call half way through a stack
 * of notes doesn't mean starting again.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { GlassDivider } from '@/components/glass';
import { KeyboardAvoider } from '@/components/keyboard-avoider';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { CASH_NOTES } from '@/constants/app';
import { BottomTabInset, MaxContentWidth, Radius, Spacing } from '@/constants/theme';
import { getCurrentUserId } from '@/db';
import { useTheme } from '@/hooks/use-theme';
import { formatMoney } from '@/lib/money';
import { offerUndo } from '@/lib/undo';

/** How many of each, by face value. A value that isn't here is zero. */
type Counts = Record<string, number>;

const MAX_DIGITS = 5;
const MAX_COUNT = 10 ** MAX_DIGITS - 1;

const storageKey = () => `spendly.cashCounter.${getCurrentUserId() ?? ''}`;

/** Whatever was stored, reduced to counts this screen could have written. */
function parseCounts(raw: string | null): Counts {
  const counts: Counts = {};
  try {
    const stored = JSON.parse(raw ?? '{}') as Record<string, unknown>;
    for (const value of CASH_NOTES) {
      const n = Number(stored?.[value]);
      if (Number.isInteger(n) && n > 0) counts[value] = Math.min(n, MAX_COUNT);
    }
  } catch {
    // Unreadable: start from an empty count.
  }
  return counts;
}

const sumNotes = (of: (value: number) => number) =>
  CASH_NOTES.reduce((total, value) => total + of(value), 0);

export default function CashCounterScreen() {
  const theme = useTheme();
  const [key] = useState(storageKey);
  // Null until the saved count is read, so an empty one can't overwrite it.
  const [counts, setCounts] = useState<Counts | null>(null);

  useEffect(() => {
    let live = true;
    AsyncStorage.getItem(key)
      .catch(() => null)
      .then((raw) => {
        if (live) setCounts(parseCounts(raw));
      });
    return () => {
      live = false;
    };
  }, [key]);

  useEffect(() => {
    if (counts) AsyncStorage.setItem(key, JSON.stringify(counts)).catch(() => {});
  }, [key, counts]);

  const countOf = (value: number) => counts?.[value] ?? 0;
  const setCount = (value: number, next: number) =>
    setCounts((current) =>
      current ? { ...current, [value]: Math.max(0, Math.min(MAX_COUNT, next)) } : current
    );

  const notes = sumNotes(countOf);
  const total = sumNotes((value) => value * countOf(value));

  const clear = () => {
    const before = counts;
    setCounts({});
    offerUndo('Count cleared', () => {
      setCounts(before);
      // The undo outlives this screen, so it can't rely on the effect above.
      return AsyncStorage.setItem(key, JSON.stringify(before ?? {}));
    });
  };

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView edges={['top']} style={styles.safeArea}>
        <ThemedText type="title" style={styles.title}>
          Cash counter
        </ThemedText>

        {/* Outside the scroll: the total is what you are watching while you
            type counts further down. */}
        <View style={[styles.total, theme.glass]}>
          <View style={styles.totalText}>
            <ThemedText type="small" themeColor="textSecondary">
              {notes} {notes === 1 ? 'note' : 'notes'}
            </ThemedText>
            <ThemedText style={styles.totalAmount} numberOfLines={1} adjustsFontSizeToFit>
              {formatMoney(total)}
            </ThemedText>
          </View>
          {total > 0 && (
            <Pressable
              onPress={clear}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Clear the count"
              style={({ pressed }) => [styles.clear, theme.glassWeak, pressed && styles.pressed]}>
              <ThemedText type="smallBold">Clear</ThemedText>
            </Pressable>
          )}
        </View>

        <KeyboardAvoider style={styles.flex}>
          <ScrollView
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            showsVerticalScrollIndicator={false}>
            <ThemedText type="smallBold" themeColor="textSecondary" style={styles.section}>
              Notes
            </ThemedText>
            <ThemedView type="backgroundElement" style={styles.card}>
              {CASH_NOTES.map((value, index) => (
                <View key={value}>
                  {index > 0 && <GlassDivider />}
                  <CashRow
                    value={value}
                    count={countOf(value)}
                    onChange={(next) => setCount(value, next)}
                  />
                </View>
              ))}
            </ThemedView>
          </ScrollView>
        </KeyboardAvoider>
      </SafeAreaView>
    </ThemedView>
  );
}

/** One face value: what it is, how many, and what those come to. */
function CashRow({
  value,
  count,
  onChange,
}: {
  value: number;
  count: number;
  onChange: (count: number) => void;
}) {
  const theme = useTheme();
  return (
    <View style={styles.row}>
      <ThemedText type="smallBold" style={styles.face}>
        {value}
      </ThemedText>
      <View style={styles.stepper}>
        <StepButton
          icon="remove"
          label={`One fewer ${value}`}
          disabled={count === 0}
          onPress={() => onChange(count - 1)}
        />
        <TextInput
          value={count ? String(count) : ''}
          onChangeText={(text) => onChange(Number(text.replace(/\D/g, '')))}
          placeholder="0"
          placeholderTextColor={theme.textSecondary}
          keyboardType="number-pad"
          maxLength={MAX_DIGITS}
          selectTextOnFocus
          accessibilityLabel={`How many ${value}`}
          style={[styles.input, theme.glassInput, { color: theme.text }]}
        />
        <StepButton icon="add" label={`One more ${value}`} onPress={() => onChange(count + 1)} />
      </View>
      <ThemedText
        type="small"
        themeColor={count ? 'text' : 'textSecondary'}
        numberOfLines={1}
        adjustsFontSizeToFit
        style={styles.subtotal}>
        {formatMoney(value * count)}
      </ThemedText>
    </View>
  );
}

function StepButton({
  icon,
  label,
  disabled,
  onPress,
}: {
  icon: 'add' | 'remove';
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      style={({ pressed }) => [
        styles.step,
        theme.glassWeak,
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}>
      <MaterialIcons name={icon} size={18} color={theme.accentTint} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  flex: { flex: 1 },
  safeArea: {
    flex: 1,
    alignSelf: 'center',
    width: '100%',
    maxWidth: MaxContentWidth,
  },
  title: {
    fontSize: 32,
    lineHeight: 38,
    fontWeight: '700',
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.two,
  },
  total: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    borderRadius: Radius.card,
    padding: Spacing.three,
    marginHorizontal: Spacing.four,
    marginTop: Spacing.three,
  },
  totalText: {
    flex: 1,
  },
  totalAmount: {
    fontSize: 30,
    lineHeight: 38,
    fontWeight: '800',
  },
  clear: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: Spacing.three,
    borderRadius: Radius.full,
  },
  content: {
    paddingHorizontal: Spacing.four,
    paddingBottom: BottomTabInset + Spacing.six,
  },
  section: {
    marginTop: Spacing.three,
    marginBottom: Spacing.two,
    marginLeft: Spacing.half,
  },
  card: {
    borderRadius: Radius.card,
    paddingHorizontal: Spacing.three,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    minHeight: 56,
  },
  face: {
    width: 46,
    fontSize: 16,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  step: {
    width: 36,
    height: 36,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    width: 68,
    height: 40,
    borderRadius: Radius.medium,
    paddingVertical: 0,
    textAlign: 'center',
    fontSize: 16,
    fontWeight: '600',
  },
  subtotal: {
    flex: 1,
    textAlign: 'right',
  },
  disabled: {
    opacity: 0.4,
  },
  pressed: {
    opacity: 0.7,
  },
});
