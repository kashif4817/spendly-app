import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { waitingChangeCount } from '@/db';
import { useQuery } from '@/db/hooks';
import { useTheme } from '@/hooks/use-theme';
import { useSync } from '@/sync/provider';

/**
 * How long a change may take to upload before it is worth mentioning. With a
 * connection it is gone in a second or two, and a line that flashed up after
 * every entry would only push the screen around.
 */
const QUIET_MS = 4_000;

/**
 * "3 changes to sync", while there are any. They exist on this phone alone
 * until then, so this is also the warning not to uninstall yet. Tap to try now.
 */
export function WaitingChanges() {
  const count = useQuery(() => waitingChangeCount());
  // Mounted only while something waits, so the quiet spell starts over each time.
  return count > 0 ? <WaitingLine count={count} /> : null;
}

function WaitingLine({ count }: { count: number }) {
  const theme = useTheme();
  const { status, syncNow } = useSync();
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setShown(true), QUIET_MS);
    return () => clearTimeout(timer);
  }, []);

  if (!shown && status !== 'offline') return null;

  const changes = `${count} ${count === 1 ? 'change' : 'changes'}`;
  const syncing = status === 'syncing';
  return (
    <Pressable
      onPress={() => {
        setShown(true); // or it would vanish for as long as the attempt takes
        syncNow();
      }}
      disabled={syncing}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={syncing ? `Syncing ${changes}` : `${changes} to sync. Tap to sync now.`}
      style={({ pressed }) => [
        styles.line,
        { backgroundColor: theme.waiting.fill, borderColor: theme.waiting.border },
        pressed && styles.pressed,
      ]}>
      <MaterialIcons
        name={syncing ? 'sync' : status === 'offline' ? 'cloud-off' : 'cloud-upload'}
        size={15}
        color={theme.waiting.text}
      />
      <ThemedText type="smallBold" style={[styles.text, { color: theme.waiting.text }]}>
        {syncing ? `Syncing ${changes}…` : `${changes} to sync`}
      </ThemedText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: Spacing.two,
    borderRadius: Radius.full,
    borderWidth: 1,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.one,
  },
  text: {
    fontSize: 12,
    lineHeight: 18,
  },
  pressed: {
    opacity: 0.7,
  },
});
