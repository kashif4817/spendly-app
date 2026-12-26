import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { Stack, useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import { Segmented } from '@/components/segmented';
import { KeyboardAvoider } from '@/components/keyboard-avoider';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Radius, Spacing } from '@/constants/theme';
import { getCurrentUserId, type BookAccess } from '@/db';
import { useTheme } from '@/hooks/use-theme';
import { createSharedBook, joinSharedBook, SharedBookError } from '@/sync/shared';

const DANGER = '#e5484d';

type Mode = 'create' | 'join';

/** Codes are 6 characters from an alphabet with no O/0/I/1 in it. */
const CODE_LENGTH = 6;

export default function SharedNewScreen() {
  const theme = useTheme();
  const router = useRouter();

  const [mode, setMode] = useState<Mode>('create');
  const [name, setName] = useState('');
  const [access, setAccess] = useState<BookAccess>('write');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const userId = getCurrentUserId();

  const go = async () => {
    const uid = getCurrentUserId();
    if (!uid || busy) return;

    setBusy(true);
    setError(null);
    try {
      const book =
        mode === 'create'
          ? await createSharedBook(name.trim() || 'Shared book', uid, access)
          : await joinSharedBook(code, uid);
      router.replace(`/shared-book?id=${encodeURIComponent(book.id)}` as Href);
    } catch (e) {
      setError(
        e instanceof SharedBookError
          ? e.message
          : 'Couldn’t reach the server. Creating and joining a book both need a connection.'
      );
    } finally {
      setBusy(false);
    }
  };

  const canSubmit =
    !busy && (mode === 'create' ? name.trim().length > 0 : code.trim().length === CODE_LENGTH);

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen options={{ title: 'Shared book' }} />
      <KeyboardAvoider style={styles.flex}>
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag">
          <View style={styles.intro}>
            <View style={[styles.introIcon, theme.glassWeak]}>
              <MaterialIcons name="menu-book" size={26} color={theme.accentTint} />
            </View>
            <ThemedText type="subtitle" style={styles.introTitle}>
              One ledger, two people
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" style={styles.introText}>
              Both of you see the same entries as they’re added. When your friend records that he
              paid, it shows up on your side as money you owe.
            </ThemedText>
          </View>

          <Segmented
            options={[
              { label: 'Create', value: 'create' },
              { label: 'Join with code', value: 'join' },
            ]}
            value={mode}
            onChange={(next) => {
              setMode(next as Mode);
              setError(null);
            }}
          />

          {mode === 'create' ? (
            <View style={styles.field}>
              <ThemedText type="smallBold">Name this book</ThemedText>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder="e.g. Me & Bilal"
                placeholderTextColor={theme.textSecondary}
                autoCapitalize="words"
                returnKeyType="done"
                onSubmitEditing={go}
                style={[
                  styles.input,
                  theme.glassInput, { color: theme.text },
                ]}
              />
              <ThemedText type="small" themeColor="textSecondary">
                You’ll get a code to pass to the other person. Only one other person can join.
              </ThemedText>

              <ThemedText type="smallBold" style={styles.accessLabel}>
                The other person can
              </ThemedText>
              <Segmented
                options={[
                  { label: 'Read and write', value: 'write' },
                  { label: 'Read only', value: 'read' },
                ]}
                value={access}
                onChange={setAccess}
              />
              <ThemedText type="small" themeColor="textSecondary">
                {access === 'read'
                  ? 'They see every entry and can chat, but only you add and change entries.'
                  : 'You can both add entries.'}{' '}
                You can change this later.
              </ThemedText>
            </View>
          ) : (
            <View style={styles.field}>
              <ThemedText type="smallBold">Enter the code you were given</ThemedText>
              <TextInput
                value={code}
                onChangeText={(text) =>
                  setCode(text.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH))
                }
                placeholder="ABC123"
                placeholderTextColor={theme.textSecondary}
                autoCapitalize="characters"
                autoCorrect={false}
                returnKeyType="done"
                onSubmitEditing={go}
                style={[
                  styles.input,
                  styles.codeInput,
                  theme.glassInput, { color: theme.text },
                ]}
              />
              <ThemedText type="small" themeColor="textSecondary">
                Codes expire after 7 days. If yours has, ask for a fresh one.
              </ThemedText>
            </View>
          )}

          {error && (
            <View style={[styles.errorBox, theme.glass]}>
              <MaterialIcons name="error-outline" size={18} color={DANGER} />
              <ThemedText type="small" style={styles.errorText}>
                {error}
              </ThemedText>
            </View>
          )}

          <Pressable
            onPress={go}
            disabled={!canSubmit}
            style={({ pressed }) => [
              styles.submit,
              { backgroundColor: theme.accent },
              !canSubmit && styles.disabled,
              pressed && styles.pressed,
            ]}
            accessibilityRole="button">
            {busy ? (
              <ActivityIndicator color="#ffffff" />
            ) : (
              <ThemedText style={styles.submitLabel}>
                {mode === 'create' ? 'Create book' : 'Join book'}
              </ThemedText>
            )}
          </Pressable>

          {!userId && (
            <ThemedText type="small" themeColor="textSecondary" style={styles.note}>
              You need to be signed in to share a book.
            </ThemedText>
          )}
        </ScrollView>
      </KeyboardAvoider>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  flex: { flex: 1 },
  content: {
    padding: Spacing.four,
    gap: Spacing.four,
    alignSelf: 'center',
    width: '100%',
    maxWidth: MaxContentWidth,
  },
  intro: {
    alignItems: 'center',
    gap: Spacing.one,
    paddingTop: Spacing.two,
  },
  introIcon: {
    width: 60,
    height: 60,
    borderRadius: Radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.two,
  },
  introTitle: {
    marginTop: Spacing.one,
  },
  introText: {
    textAlign: 'center',
  },
  field: {
    gap: Spacing.two,
  },
  accessLabel: {
    marginTop: Spacing.three,
  },
  input: {
    borderRadius: Radius.medium,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.three,
    fontSize: 16,
    minHeight: 50,
  },
  codeInput: {
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: 8,
    textAlign: 'center',
    minHeight: 64,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderRadius: Radius.medium,
    padding: Spacing.three,
  },
  errorText: {
    flex: 1,
    color: DANGER,
  },
  submit: {
    borderRadius: Radius.medium,
    paddingVertical: Spacing.three,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 52,
  },
  submitLabel: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: '700',
  },
  disabled: {
    opacity: 0.5,
  },
  pressed: {
    opacity: 0.85,
  },
  note: {
    textAlign: 'center',
  },
});
