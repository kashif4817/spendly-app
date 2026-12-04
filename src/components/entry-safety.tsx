/**
 * The pieces of the shared-book safety feature that more than one screen
 * draws: the "Edited" tag, a before → after list, an approval request with its
 * buttons, and a log line.
 *
 * The rule itself is the server's (supabase/entry-safety.sql) and its mirror
 * is lib/entry-lock.ts; nothing here decides anything — it shows what the log
 * and the requests already say, the same way on both members' phones.
 */

import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ViewStyle,
} from 'react-native';

import { KeyboardAvoider } from '@/components/keyboard-avoider';
import { ThemedText } from '@/components/themed-text';
import { Radius, Scrim, Spacing } from '@/constants/theme';
import {
  getSharedMemberName,
  type SharedEntry,
  type SharedEntryLog,
  type SharedEntryRequest,
} from '@/db';
import { useTheme } from '@/hooks/use-theme';
import { confirm, notify } from '@/lib/confirm';
import { dateKey, formatDateTime, formatShortDate, formatTime, todayKey } from '@/lib/date';
import {
  changesBetween,
  daysBack,
  entryLabel,
  isRequestOpen,
  logAfter,
  logBefore,
  requestAfter,
  requestBefore,
  type FieldChange,
} from '@/lib/entry-lock';
import { formatMoney } from '@/lib/money';
import {
  cancelEntryRequest,
  EntryRequestError,
  respondToEntryRequest,
} from '@/sync/entry-requests';

/** What this reader calls a member: "You", their name, or "They". */
export function memberLabel(userId: string | null, me: string): string {
  if (!userId) return 'Someone';
  if (userId === me) return 'You';
  return getSharedMemberName(userId)?.split(' ')[0] ?? 'They';
}

/** '#RRGGBB' at some opacity — for soft tinted fills behind a coloured mark. */
export function withAlpha(hex: string, alpha: number): string {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!match) return hex;
  const n = Number.parseInt(match[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/**
 * One colour per kind of change, used the same way everywhere it appears:
 * amber edited, red deleted, green restored, violet back-dated, slate turned
 * down. Kept apart from the accent (which is the user's own choice) and from
 * the blue/rose money colours, so a colour here never reads as "money in".
 *
 *   base — fills and tints
 *   ink  — text and icons on glass, per theme, so it stays readable
 *   soft — the pale tile behind an icon
 */
export type ActivityTone = 'edited' | 'deleted' | 'restored' | 'added_late' | 'rejected';

const TONES: Record<ActivityTone, { base: string; light: string; dark: string }> = {
  edited: { base: '#F59E0B', light: '#B45309', dark: '#FBBF24' },
  deleted: { base: '#F23D6D', light: '#C0325E', dark: '#FF8FAB' },
  restored: { base: '#10B981', light: '#047857', dark: '#34D399' },
  added_late: { base: '#8B5CF6', light: '#6D28D9', dark: '#C4B5FD' },
  rejected: { base: '#64748B', light: '#475569', dark: '#CBD5E1' },
};

export function useTone(kind: ActivityTone): { base: string; ink: string; soft: string } {
  const theme = useTheme();
  const tone = TONES[kind];
  return { base: tone.base, ink: tone[theme.scheme], soft: withAlpha(tone.base, 0.16) };
}

/** An entry by what people call it: its note, quoted, or "an entry". */
export function entryName(values: { note: string | null }): string {
  const note = values.note?.trim();
  return note ? `“${note.length > 32 ? `${note.slice(0, 31)}…` : note}”` : 'an entry';
}

/**
 * Field by field as small inline pills — "AMOUNT PKR 500 → PKR 5,000" — for
 * lists where a full before/after box would be too tall. Coloured by the
 * kind of change they belong to.
 */
export function ChangePills({ changes, tone }: { changes: FieldChange[]; tone: ActivityTone }) {
  const theme = useTheme();
  const { ink } = useTone(tone);
  if (changes.length === 0) return null;
  return (
    <View style={styles.pills}>
      {changes.map((change) => (
        <View key={change.label} style={[styles.changePill, { backgroundColor: withAlpha(TONES[tone].base, 0.11) }]}>
          <Text style={[styles.pillLabel, { color: theme.textSecondary }]}>
            {change.label.toUpperCase()}
          </Text>
          <Text style={[styles.pillBefore, { color: theme.textSecondary }]} numberOfLines={1}>
            {change.before}
          </Text>
          <MaterialIcons name="arrow-forward" size={11} color={ink} />
          <Text style={[styles.pillAfter, { color: ink }]} numberOfLines={1}>
            {change.after}
          </Text>
        </View>
      ))}
    </View>
  );
}

/**
 * A change request still waiting for an answer, as one slim line: who wants
 * to do what, and a button. Pinned above a book's statement and listed in
 * its Activity. Tapping it opens the full request.
 *
 * The other member's request is a call to action — accent-tinted, with a
 * filled "Review". Your own is quiet: it's just waiting.
 */
export function RequestBar({
  request,
  me,
  onPress,
}: {
  request: SharedEntryRequest;
  me: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  const forMe = request.requester_id !== me;
  const verb = request.kind === 'delete' ? 'delete' : 'change';
  const name = entryName({ note: request.old_note });
  const quiet = useTone('rejected');

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={
        forMe
          ? `${memberLabel(request.requester_id, me)} wants to ${verb} ${name}. Review.`
          : `Your ${verb} to ${name} is waiting for approval.`
      }
      style={({ pressed }) => [
        styles.bar,
        forMe
          ? { backgroundColor: withAlpha(theme.accent, 0.13), borderColor: withAlpha(theme.accent, 0.4) }
          : [theme.glassWeak],
        pressed && styles.pressed,
      ]}>
      <View
        style={[
          styles.barIcon,
          { backgroundColor: forMe ? theme.accent : quiet.soft },
        ]}>
        <MaterialIcons
          name={forMe ? 'lock-clock' : 'hourglass-top'}
          size={15}
          color={forMe ? '#ffffff' : quiet.ink}
        />
      </View>
      <ThemedText type="small" style={styles.barText} numberOfLines={1}>
        {forMe ? (
          <>
            <Text style={styles.strong}>{memberLabel(request.requester_id, me)}</Text> wants to{' '}
            {verb} <Text style={styles.strong}>{name}</Text>
          </>
        ) : (
          <>
            Your {verb} to <Text style={styles.strong}>{name}</Text> is waiting
          </>
        )}
      </ThemedText>
      <View
        style={[
          styles.barButton,
          forMe
            ? { backgroundColor: theme.accent }
            : { borderWidth: 1, borderColor: theme.hero.divider },
        ]}>
        <Text style={[styles.barButtonText, { color: forMe ? '#ffffff' : theme.textSecondary }]}>
          {forMe ? 'Review' : 'View'}
        </Text>
      </View>
    </Pressable>
  );
}

/** The small "Edited" pill beside an entry that has been changed since it was added. */
export function EditedTag({ onTint }: { onTint?: boolean }) {
  const theme = useTheme();
  const color = onTint ? 'rgba(255,255,255,0.85)' : theme.accentTint;
  return (
    <View
      style={[styles.tag, { borderColor: color }]}
      accessibilityLabel="Edited after it was added">
      <ThemedText style={[styles.tagText, { color }]}>Edited</ThemedText>
    </View>
  );
}

/** A clock beside an entry with a change request waiting on it. */
export function AwaitingMark() {
  const theme = useTheme();
  return (
    <MaterialIcons
      name="hourglass-top"
      size={13}
      color={theme.accentTint}
      accessibilityLabel="Change request waiting for approval"
    />
  );
}

/**
 * Field by field, in an inset box: "AMOUNT   PKR 500 → PKR 5,000". The old
 * value is struck through and quiet, the new one carries the weight — the
 * eye should land on what it is now.
 */
export function ChangeList({ changes }: { changes: FieldChange[] }) {
  const theme = useTheme();
  if (changes.length === 0) return null;
  return (
    <View style={[styles.changes, theme.glassWeak]}>
      {changes.map((change, index) => (
        <View
          key={change.label}
          style={[
            styles.changeRow,
            index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.hero.divider },
          ]}>
          <ThemedText themeColor="textSecondary" style={styles.changeLabel}>
            {change.label.toUpperCase()}
          </ThemedText>
          <View style={styles.changeValues}>
            <ThemedText type="small" themeColor="textSecondary" style={styles.before} numberOfLines={2}>
              {change.before}
            </ThemedText>
            <MaterialIcons name="arrow-forward" size={13} color={theme.accentTint} />
            <ThemedText type="smallBold" style={styles.after} numberOfLines={2}>
              {change.after}
            </ThemedText>
          </View>
        </View>
      ))}
    </View>
  );
}

/** The headline of a request, from the reader's side. */
export function requestHeadline(request: SharedEntryRequest, me: string): string {
  const asker = request.requester_id === me ? 'You' : memberLabel(request.requester_id, me);
  const verb = request.kind === 'delete' ? 'delete' : 'change';
  const open = isRequestOpen(request);
  if (open) {
    return request.requester_id === me
      ? `You asked to ${verb} an entry`
      : `${asker} wants to ${verb} an entry`;
  }
  const answerer = request.decided_by ? memberLabel(request.decided_by, me) : null;
  switch (request.status) {
    case 'approved':
      return `${answerer ?? 'They'} approved ${request.requester_id === me ? 'your' : `${asker}’s`} ${verb}`;
    case 'rejected':
      return `${answerer ?? 'They'} turned down ${request.requester_id === me ? 'your' : `${asker}’s`} ${verb}`;
    case 'cancelled':
      return `${request.requester_id === me ? 'You' : asker} withdrew a request to ${verb} an entry`;
    default:
      return `A request to ${verb} an entry ran out of time`;
  }
}

/**
 * Approve / turn down / withdraw, with the calls and their messages in one
 * place — the pop-up, the request screen and the entry screen all use it.
 */
function report(e: unknown): void {
  notify(
    'Couldn’t send that',
    e instanceof EntryRequestError ? e.message : 'Check your connection and try again.'
  );
}

/** What an answer turned into, when it wasn't the answer itself. */
function explain(result: SharedEntryRequest): void {
  if (result.status === 'expired') {
    notify('Too late', 'This request ran out of time, so nothing was changed.');
  } else if (result.status === 'cancelled') {
    notify(
      'No longer needed',
      'The request was withdrawn, or the entry changed after it was sent, so nothing was changed.'
    );
  }
}

export function useRequestActions() {
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState<SharedEntryRequest | null>(null);

  const approve = useCallback(async (request: SharedEntryRequest, onDone?: () => void) => {
    setBusy(true);
    try {
      const result = await respondToEntryRequest(request.id, true);
      if (result.status !== 'approved') explain(result);
      onDone?.();
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  }, []);

  const [afterReject, setAfterReject] = useState<(() => void) | null>(null);

  /** Opens the optional-reason prompt; `submitReject` sends the answer. */
  const rejectThen = useCallback((request: SharedEntryRequest, onDone?: () => void) => {
    setAfterReject(() => onDone ?? null);
    setRejecting(request);
  }, []);

  const submitReject = async (reason: string) => {
    const request = rejecting;
    setRejecting(null);
    if (!request) return;
    setBusy(true);
    try {
      const result = await respondToEntryRequest(request.id, false, reason.trim());
      if (result.status !== 'rejected') explain(result);
      afterReject?.();
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
      setAfterReject(null);
    }
  };

  const cancel = useCallback((request: SharedEntryRequest, onDone?: () => void) => {
    confirm({
      title: 'Withdraw this request?',
      message: 'The entry stays as it is. You can ask again later.',
      confirmLabel: 'Withdraw',
      destructive: true,
      onConfirm: async () => {
        setBusy(true);
        try {
          await cancelEntryRequest(request.id);
          onDone?.();
        } catch (e) {
          report(e);
        } finally {
          setBusy(false);
        }
      },
    });
  }, []);

  /** Mount once beside whatever uses these: the optional "why not?" box. */
  const rejectPrompt = (
    <ReasonDialog
      visible={!!rejecting}
      onSubmit={(value) => {
        void submitReject(value);
      }}
      onCancel={() => {
        setRejecting(null);
        setAfterReject(null);
      }}
    />
  );

  return { busy, approve, rejectThen, cancel, rejectPrompt };
}

/**
 * "Turn down this request?" with an optional reason — the same size and shape
 * as the app's other confirmations (components/confirm-host.tsx), not the
 * larger rename dialog, which on a phone reached the edges of the screen.
 */
function ReasonDialog({
  visible,
  onSubmit,
  onCancel,
}: {
  visible: boolean;
  onSubmit: (reason: string) => void;
  onCancel: () => void;
}) {
  const theme = useTheme();
  const [reason, setReason] = useState('');

  // Every opening starts empty.
  useEffect(() => {
    if (visible) setReason('');
  }, [visible]);

  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={onCancel}>
      <KeyboardAvoider style={styles.flex}>
        <Pressable style={styles.dialogBackdrop} onPress={onCancel} accessibilityLabel="Cancel">
          {/* Swallows taps so pressing the dialog doesn't dismiss it. */}
          <Pressable onPress={() => {}} style={styles.dialogWrap}>
            <View style={[styles.dialog, theme.glassOverlay]}>
              <ThemedText type="smallBold" style={styles.dialogTitle}>
                Turn down this request?
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                The entry stays as it is.
              </ThemedText>
              <TextInput
                value={reason}
                onChangeText={setReason}
                placeholder="Reason (optional)"
                placeholderTextColor={theme.textSecondary}
                maxLength={300}
                autoFocus
                returnKeyType="done"
                onSubmitEditing={() => onSubmit(reason)}
                accessibilityLabel="Reason"
                style={[styles.dialogInput, theme.glassInput, { color: theme.text }]}
              />
              <View style={styles.dialogActions}>
                <Pressable
                  onPress={onCancel}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.dialogButton, theme.glassWeak, pressed && styles.pressed]}>
                  <ThemedText type="smallBold" style={{ color: theme.textSecondary }}>
                    Cancel
                  </ThemedText>
                </Pressable>
                <Pressable
                  onPress={() => onSubmit(reason)}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.dialogButton,
                    styles.dialogDanger,
                    { backgroundColor: theme.money.out },
                    pressed && styles.pressed,
                  ]}>
                  <ThemedText type="smallBold" style={styles.onFill}>
                    Turn down
                  </ThemedText>
                </Pressable>
              </View>
            </View>
          </Pressable>
        </Pressable>
      </KeyboardAvoider>
    </Modal>
  );
}

/**
 * How a request was answered, as one coloured line: green "Approved by Ali",
 * red "Turned down by Ali". The same shape either way, so the two read as a
 * pair wherever they appear.
 */
export function DecisionLine({
  approved,
  by,
  me,
}: {
  approved: boolean;
  by: string | null;
  me: string;
}) {
  const tone = useTone(approved ? 'restored' : 'deleted');
  const who = memberLabel(by, me);
  return (
    <View style={styles.decision}>
      <MaterialIcons name={approved ? 'verified' : 'cancel'} size={12} color={tone.ink} />
      <Text style={[styles.decisionText, { color: tone.ink }]} numberOfLines={1}>
        {approved ? 'Approved' : 'Turned down'} by {who === 'You' ? 'you' : who}
      </Text>
    </View>
  );
}

/** The reason a request was turned down, as a soft red quote. */
export function ReasonQuote({ reason }: { reason: string }) {
  const tone = useTone('deleted');
  return (
    <View
      style={[
        styles.reason,
        { backgroundColor: withAlpha(TONES.deleted.base, 0.09), borderLeftColor: tone.base },
      ]}>
      <MaterialIcons name="format-quote" size={13} color={tone.ink} />
      <Text style={[styles.reasonText, { color: tone.ink }]} numberOfLines={3}>
        {reason}
      </Text>
    </View>
  );
}

/**
 * One request, fully: who asks for what, the entry as it is, what it would
 * become, and the buttons that fit this reader.
 */
export function RequestCard({
  request,
  me,
  onDone,
  onOpenEntry,
  style,
}: {
  request: SharedEntryRequest;
  me: string;
  /** After an answer or a withdrawal went through. */
  onDone?: () => void;
  onOpenEntry?: () => void;
  style?: ViewStyle;
}) {
  const theme = useTheme();
  const { busy, approve, rejectThen, cancel, rejectPrompt } = useRequestActions();
  const open = isRequestOpen(request);
  const mine = request.requester_id === me;
  const payer = (id: string | null) => memberLabel(id, me);
  const before = requestBefore(request);
  const changes =
    request.kind === 'edit' ? changesBetween(before, requestAfter(request), payer) : [];

  return (
    <View style={[styles.card, theme.glass, style]}>
      <View style={styles.cardHead}>
        <MaterialIcons
          name={request.kind === 'delete' ? 'delete-outline' : 'edit'}
          size={18}
          color={theme.accent}
        />
        <ThemedText type="smallBold" style={styles.flex} numberOfLines={1}>
          {requestHeadline(request, me)}
        </ThemedText>
      </View>

      <Pressable
        onPress={onOpenEntry}
        disabled={!onOpenEntry}
        style={({ pressed }) => [styles.entryBox, theme.glassWeak, pressed && styles.pressed]}>
        <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
          {entryLabel(before)}
        </ThemedText>
        <ThemedText type="smallBold">
          {payer(before.payer_id) === 'You' ? 'You paid' : `${payer(before.payer_id)} paid`}{' '}
          {formatMoney(request.old_amount)}
        </ThemedText>
      </Pressable>

      {request.kind === 'delete' ? (
        <ThemedText type="small" themeColor="textSecondary">
          {mine ? 'You asked to delete this entry.' : 'It would be removed from the book for both of you.'}
        </ThemedText>
      ) : (
        <ChangeList changes={changes} />
      )}

      {(request.status === 'approved' || request.status === 'rejected') && (
        <DecisionLine approved={request.status === 'approved'} by={request.decided_by} me={me} />
      )}
      {request.status === 'rejected' && !!request.reason && <ReasonQuote reason={request.reason} />}

      <ThemedText type="small" themeColor="textSecondary">
        Asked {formatDateTime(request.created_at)}
        {open ? ` · open until ${formatDateTime(request.expires_at)}` : ''}
      </ThemedText>

      {open && (
        <View style={styles.actions}>
          {busy ? (
            <ActivityIndicator color={theme.accent} style={styles.flex} />
          ) : mine ? (
            <ActionPill
              label="Withdraw request"
              icon="undo"
              color={theme.textSecondary}
              onPress={() => cancel(request, onDone)}
            />
          ) : (
            <>
              <ActionPill
                label="Turn down"
                icon="close"
                color={theme.money.out}
                onPress={() => rejectThen(request, onDone)}
              />
              <ActionPill
                label="Approve"
                icon="check"
                color={theme.money.in}
                filled
                onPress={() => approve(request, onDone)}
              />
            </>
          )}
        </View>
      )}
      {rejectPrompt}
    </View>
  );
}

function ActionPill({
  label,
  icon,
  color,
  filled,
  onPress,
}: {
  label: string;
  icon: keyof typeof MaterialIcons.glyphMap;
  color: string;
  filled?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  const ink = filled ? '#ffffff' : color;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.pill,
        filled ? { backgroundColor: color } : [theme.glassWeak, { borderColor: color, borderWidth: 1 }],
        pressed && styles.pressed,
      ]}>
      <MaterialIcons name={icon} size={17} color={ink} />
      <ThemedText type="smallBold" style={{ color: ink }}>
        {label}
      </ThemedText>
    </Pressable>
  );
}

/** What a log line says happened, from this reader's side. */
export function logHeadline(log: SharedEntryLog, me: string): string {
  const who = memberLabel(log.actor_id, me);
  switch (log.action) {
    case 'edited':
      return `${who} edited an entry`;
    case 'deleted':
      return `${who} deleted an entry`;
    case 'restored':
      return `${who} restored an entry`;
    default:
      // An add only reaches the log when it's back-dated.
      return `${who} added a back-dated entry`;
  }
}

export const LOG_ICONS: Record<string, keyof typeof MaterialIcons.glyphMap> = {
  edited: 'edit',
  deleted: 'delete-outline',
  restored: 'restore',
  added_late: 'history',
};

/** "3:45 PM" today, "12 Nov, 3:45 PM" this year, "12 Nov 2025" before that. */
function shortWhen(iso: string): string {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '';
  const key = dateKey(d);
  if (key === todayKey()) return formatTime(iso);
  const full = formatShortDate(key); // "12 Nov 2026"
  if (key.slice(0, 4) !== todayKey().slice(0, 4)) return full;
  return `${full.slice(0, full.lastIndexOf(' '))}, ${formatTime(iso)}`;
}

type HistoryStepData = {
  key: string;
  /** null for the add itself, which takes the accent rather than a change's colour. */
  tone: ActivityTone | null;
  icon: keyof typeof MaterialIcons.glyphMap;
  title: string;
  when: string;
  changes: FieldChange[];
  /** One line in place of the pills: the money, struck through for a delete. */
  summary: { amount: number; struck: boolean; rest: string } | null;
  meta: string | null;
  approvedBy: string | null;
};

/**
 * An entry's whole story, oldest first, as a compact timeline in the same
 * colours as the book's Activity: when it was added (and, if back-dated, for
 * which day), then every edit, delete and restore with exactly what changed
 * and who approved it. "Added" isn't a log line unless it was back-dated, so
 * it is drawn from the entry itself.
 */
export function EntryHistory({
  entry,
  logs,
  me,
}: {
  entry: SharedEntry;
  logs: SharedEntryLog[];
  me: string;
}) {
  const theme = useTheme();
  const payer = (id: string | null) => memberLabel(id, me);

  const late = logs.find((log) => log.action === 'added_late');
  const changes = logs.filter((log) => log.action !== 'added_late');
  // What it said when it was first added: before its first change, or as it is.
  const first = changes.length > 0 ? logBefore(changes[0]) : null;
  const addedAt = entry.posted_at ?? entry.created_at;
  const back = late?.new_day ? daysBack(late.new_day, late.created_at) : 0;

  const steps: HistoryStepData[] = [
    {
      key: 'added',
      tone: late ? 'added_late' : null,
      icon: late ? 'history' : 'add',
      title: `${memberLabel(entry.author_id, me)} added it`,
      when: shortWhen(addedAt),
      changes: [],
      summary:
        first?.amount != null
          ? { amount: first.amount, struck: false, rest: `${payer(first.payer_id)} paid` }
          : null,
      meta: late
        ? `Back-dated · for ${formatShortDate(late.new_day ?? entry.day)}${back > 0 ? ` · ${back === 1 ? '1 day' : `${back} days`} back` : ''}`
        : null,
      approvedBy: null,
    },
    ...changes.map((log): HistoryStepData => {
      const before = logBefore(log);
      const after = logAfter(log);
      const verb = log.action === 'deleted' ? 'deleted' : log.action === 'restored' ? 'restored' : 'edited';
      return {
        key: log.id,
        tone: log.action,
        icon: LOG_ICONS[log.action] ?? 'edit',
        title: `${memberLabel(log.actor_id, me)} ${verb} it`,
        when: shortWhen(log.created_at),
        changes: log.action === 'edited' ? changesBetween(before, after, payer) : [],
        summary:
          log.action === 'deleted' && before.amount != null
            ? { amount: before.amount, struck: true, rest: `${payer(before.payer_id)} paid` }
            : log.action === 'restored' && after.amount != null
              ? { amount: after.amount, struck: false, rest: `${payer(after.payer_id)} paid` }
              : null,
        meta: null,
        approvedBy: log.approved_by,
      };
    }),
  ];

  return (
    <View style={[styles.historyCard, theme.glass]}>
      <View style={styles.historyHead}>
        <Text style={[styles.historyTitle, { color: theme.textSecondary }]}>HISTORY</Text>
        <Text style={[styles.historyTitle, { color: theme.textSecondary }]}>{steps.length}</Text>
      </View>
      {steps.map((step, index) => (
        <HistoryRow key={step.key} step={step} me={me} last={index === steps.length - 1} />
      ))}
    </View>
  );
}

function HistoryRow({ step, me, last }: { step: HistoryStepData; me: string; last: boolean }) {
  const theme = useTheme();
  const changeTone = useTone(step.tone ?? 'edited');
  const ink = step.tone ? changeTone.ink : theme.accentTint;
  const soft = step.tone ? changeTone.soft : withAlpha(theme.accent, 0.14);

  return (
    <View style={styles.historyRow}>
      {/* The rail: each step's icon, joined to the next by a thin line. */}
      <View style={styles.rail}>
        <View style={[styles.railIcon, { backgroundColor: soft }]}>
          <MaterialIcons name={step.icon} size={14} color={ink} />
        </View>
        {!last && <View style={[styles.railLine, { backgroundColor: theme.hero.divider }]} />}
      </View>

      <View style={[styles.historyBody, !last && styles.historyBodyGap]}>
        <View style={styles.historyTop}>
          <ThemedText style={styles.historyText} numberOfLines={1}>
            {step.title}
          </ThemedText>
          <Text style={[styles.historyWhen, { color: theme.textSecondary }]}>{step.when}</Text>
        </View>

        {step.changes.length > 0 && <ChangePills changes={step.changes} tone={step.tone ?? 'edited'} />}

        {step.summary && (
          <Text style={[styles.historySummary, { color: theme.textSecondary }]} numberOfLines={1}>
            <Text
              style={[
                styles.strong,
                { color: ink },
                step.summary.struck && styles.struck,
              ]}>
              {formatMoney(step.summary.amount)}
            </Text>
            {'  ·  '}
            {step.summary.rest}
          </Text>
        )}

        {step.meta && (
          <Text style={[styles.historyMeta, { color: ink }]} numberOfLines={1}>
            {step.meta}
          </Text>
        )}

        {step.approvedBy && <DecisionLine approved by={step.approvedBy} me={me} />}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  strong: {
    fontWeight: '700',
  },
  pills: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.one,
  },
  changePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    maxWidth: '100%',
    borderRadius: 8,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  pillLabel: {
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.5,
    marginRight: 2,
  },
  pillBefore: {
    fontSize: 12,
    textDecorationLine: 'line-through',
    flexShrink: 1,
  },
  pillAfter: {
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    minHeight: 48,
    borderRadius: Radius.medium,
    borderWidth: 1,
    paddingLeft: Spacing.two,
    paddingRight: Spacing.two,
    paddingVertical: Spacing.two,
  },
  barIcon: {
    width: 28,
    height: 28,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  barText: {
    flex: 1,
    fontSize: 14,
  },
  barButton: {
    borderRadius: Radius.full,
    paddingHorizontal: Spacing.three,
    paddingVertical: 6,
  },
  barButtonText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  tag: {
    borderWidth: 1,
    borderRadius: Radius.full,
    paddingHorizontal: 6,
    paddingVertical: 0,
  },
  tagText: {
    fontSize: 10,
    lineHeight: 14,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  changes: {
    borderRadius: Radius.medium,
    paddingHorizontal: Spacing.three,
    marginTop: Spacing.two,
  },
  changeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: Spacing.two,
  },
  changeLabel: {
    width: 70,
    fontSize: 10.5,
    lineHeight: 14,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  changeValues: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.one,
  },
  before: {
    textDecorationLine: 'line-through',
  },
  after: {
    flexShrink: 1,
  },
  card: {
    borderRadius: Radius.card,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  cardHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  entryBox: {
    borderRadius: Radius.medium,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    gap: 2,
  },
  actions: {
    flexDirection: 'row',
    gap: Spacing.two,
    marginTop: Spacing.one,
    minHeight: 44,
    alignItems: 'center',
  },
  pill: {
    flex: 1,
    minHeight: 44,
    borderRadius: Radius.medium,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.one,
    paddingHorizontal: Spacing.two,
  },
  pressed: {
    opacity: 0.85,
  },
  struck: {
    textDecorationLine: 'line-through',
  },
  // The reason dialog: the same measurements as components/confirm-host.tsx.
  dialogBackdrop: {
    flex: 1,
    backgroundColor: Scrim,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.four,
  },
  dialogWrap: {
    width: '100%',
    maxWidth: 360,
  },
  dialog: {
    borderRadius: Radius.large,
    padding: Spacing.four,
    gap: Spacing.two,
  },
  dialogTitle: {
    fontSize: 19,
    lineHeight: 26,
  },
  dialogInput: {
    borderRadius: Radius.medium,
    borderWidth: 1,
    paddingHorizontal: Spacing.three,
    paddingVertical: 10,
    fontSize: 15,
    minHeight: 44,
    marginTop: Spacing.one,
  },
  dialogActions: {
    flexDirection: 'row',
    gap: Spacing.two,
    marginTop: Spacing.two,
  },
  dialogButton: {
    flex: 1,
    minHeight: 46,
    borderRadius: Radius.medium,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.three,
  },
  dialogDanger: {
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.38)',
  },
  onFill: {
    color: '#ffffff',
  },
  decision: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  decisionText: {
    fontSize: 11.5,
    lineHeight: 15,
    fontWeight: '700',
  },
  reason: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 4,
    borderLeftWidth: 2,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  reasonText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 17,
    fontStyle: 'italic',
  },
  historyCard: {
    borderRadius: Radius.card,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 12,
    gap: Spacing.two,
  },
  historyHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
  },
  historyTitle: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  historyRow: {
    flexDirection: 'row',
    gap: 10,
  },
  rail: {
    alignItems: 'center',
    width: 26,
  },
  railIcon: {
    width: 26,
    height: 26,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  railLine: {
    width: 2,
    flex: 1,
    borderRadius: 1,
    marginVertical: 3,
  },
  historyBody: {
    flex: 1,
    gap: 4,
    paddingTop: 3,
  },
  historyBodyGap: {
    paddingBottom: Spacing.three,
  },
  historyTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  historyText: {
    flex: 1,
    fontSize: 14,
    lineHeight: 19,
    fontWeight: '700',
  },
  historyWhen: {
    fontSize: 11.5,
    lineHeight: 15,
  },
  historySummary: {
    fontSize: 12.5,
    lineHeight: 17,
  },
  historyMeta: {
    fontSize: 11.5,
    lineHeight: 15,
    fontWeight: '700',
  },
});
