/**
 * The sync engine: moves data between the local SQLite database and Supabase.
 *
 * A cycle is push-then-pull:
 *   1. Push  — drain the local outbox (offline edits) up to Supabase.
 *   2. Pull  — fetch every row changed since the last cursor and apply it,
 *              resolving conflicts by last-write-wins.
 *
 * Everything is best-effort: the first network error aborts the cycle and it's
 * retried later (on app foreground, after the next edit, or on a timer). Nothing
 * here throws — callers just get `true` (synced) or `false` (offline/failed).
 */

import {
  columnsFor,
  getOutbox,
  getRowForUpload,
  getSyncCursor,
  isSharedTable,
  removeOutboxEntry,
  setSyncCursor,
  SHARED_OWNER_COLUMN,
  SHARED_TABLES,
  SYNC_TABLES,
  type AnyTable,
  type OutboxEntry,
} from '@/db';
import { supabase } from '@/lib/supabase';
import { isSyncConfigured } from '@/sync/config';
import { pushBookAccess, reportUndone, undoReadOnlyUpload, type UndoneUpload } from '@/sync/book-access';
import { sendLockedUploadAsRequest } from '@/sync/entry-requests';
import { foldCursors, isMissingTable, pullTable } from '@/sync/pull';
import { pullShared } from '@/sync/shared';

/**
 * The last row the server refused, kept so the UI can actually say what went
 * wrong. Everything here is best-effort and silent by design, which is fine
 * until something is permanently broken — then silence is the whole problem.
 */
export type SyncFailure = {
  table: string;
  rowId: string;
  op: 'upsert' | 'delete';
  code: string;
  message: string;
  at: string;
};

let lastFailure: SyncFailure | null = null;

export function getLastSyncFailure(): SyncFailure | null {
  return lastFailure;
}

export function clearLastSyncFailure(): void {
  lastFailure = null;
}

function recordFailure(
  table: string,
  rowId: string,
  op: 'upsert' | 'delete',
  error: { code?: string; message?: string; details?: string }
): void {
  lastFailure = {
    table,
    rowId,
    op,
    code: error.code ?? '',
    message: [error.message, error.details].filter(Boolean).join(' — ') || 'Unknown error',
    at: new Date().toISOString(),
  };
}

/**
 * Columns a row may be sent WITHOUT, when the project doesn't have them yet.
 *
 * An over-the-air update can reach a phone before the SQL that adds its newest
 * column has been run; PostgREST reports that as PGRST204 — "Could not find
 * the 'sort' column of 'ledger_entries' in the schema cache". The default
 * answer to that is the one below: leave the row queued and send it whole once
 * the column exists. Dropping a column to get a row accepted loses whatever
 * was in it, and for most columns that is a quiet lie about the data — a
 * message that uploads without its `edited_at` reads as never edited.
 *
 * A column earns a place here only when the row is worth more than the column:
 *
 *   • `sort` is which rung of a day an entry sits on. Losing it costs an
 *     arrangement its owner can redo with one drag, and the next reorder sends
 *     it again — whereas holding the row back would keep real money from
 *     syncing over a presentational detail.
 *   • `kind` marks a message as a balance reminder. Without it the message
 *     still arrives, word for word, just as ordinary chat — whereas holding
 *     it back would stall the whole conversation until notifications.sql ran.
 */
const OPTIONAL_COLUMNS = new Set(['sort', 'kind']);

/** The droppable column the server says it doesn't have, or null. */
function missingColumn(error: { code?: string; message?: string } | null): string | null {
  if (!error || error.code !== 'PGRST204') return null;
  const name = /'([^']+)' column/.exec(error.message ?? '')?.[1];
  return name && OPTIONAL_COLUMNS.has(name) ? name : null;
}

/**
 * Columns only the server writes. Pulled like any other, never uploaded:
 * `posted_at` is when the server received an entry — the start of its 24 free
 * hours — and a phone sending its own would be a phone choosing its own lock.
 * (The server ignores it anyway; leaving it out keeps the upload honest.)
 */
const SERVER_COLUMNS = new Set(['posted_at']);

/** The server refused an entry upload because the entry is past its 24 hours. */
function isLockedRefusal(table: AnyTable, error: { message?: string } | null): boolean {
  return table === 'shared_entries' && !!error?.message?.includes('ENTRY_LOCKED');
}

/** The server refused an entry upload because its book is read only for you. */
function isReadOnlyRefusal(table: AnyTable, error: { message?: string } | null): boolean {
  return table === 'shared_entries' && !!error?.message?.includes('BOOK_READ_ONLY');
}

/** Build the row object to upload, forcing the owner and a live (non-deleted) state. */
function buildUploadRow(table: AnyTable, local: Record<string, any>, userId: string) {
  const row: Record<string, any> = {};
  for (const col of columnsFor(table)) {
    if (!SERVER_COLUMNS.has(col)) row[col] = local[col];
  }
  // Shared rows belong to a book, not to one account, so they carry no
  // `user_id`; the server ties them to you through `author_id` instead.
  if (!isSharedTable(table)) row.user_id = userId;
  row.deleted = false;
  return row;
}

/**
 * The column naming who may change a row. On personal tables that's the owner;
 * on shared tables it's whoever wrote the row — the author of an entry, the
 * sender of a message — which is what stops either member rewriting the
 * other's record.
 */
function ownerColumn(table: AnyTable): string {
  return isSharedTable(table) ? SHARED_OWNER_COLUMN[table] : 'user_id';
}

/**
 * An entry change the server refused as locked: made in time, arrived late.
 * It goes to the other member as a request for the same change instead of
 * sitting in the outbox for ever (see sync/entry-requests.ts). The outbox row
 * is dropped only once the server has answered, and dropped BEFORE the
 * server's copy is put back — a queued change shields the local row from
 * every pull.
 */
async function settleLocked(seq: number, rowId: string, local: Record<string, any> | null) {
  const { handled, restore } = await sendLockedUploadAsRequest(rowId, local);
  if (!handled) return; // couldn't reach the server — stays queued, tried again next cycle
  removeOutboxEntry(seq);
  await restore();
}

type UploadError = { code?: string; message?: string; details?: string };

/**
 * Everything queued, in the order it should go up. Making a book read only is
 * also what lets its owner change old entries without asking, so it has to
 * arrive before the changes made under it.
 */
function uploadOrder(): Set<OutboxEntry> {
  const outbox = getOutbox();
  const readOnlyFirst = outbox.filter(
    (entry) =>
      entry.table_name === 'shared_books' &&
      getRowForUpload('shared_books', entry.row_id)?.member_access === 'read'
  );
  return new Set([...readOnlyFirst, ...outbox]);
}

/**
 * Send one queued row and hand back the server's answer. What to do about a
 * refusal is the caller's business. `local` is the row as this phone has it,
 * or null for a delete (and for a row that is gone, which has nothing to send).
 */
async function upload(
  entry: OutboxEntry,
  userId: string
): Promise<{ error: UploadError | null; local: Record<string, any> | null }> {
  const table = entry.table_name;

  if (entry.op === 'delete') {
    // Soft-delete on the server so other devices see the tombstone on pull.
    // A row that was never uploaded simply matches nothing — harmless.
    const { error } = await supabase
      .from(table)
      .update({ deleted: true, updated_at: new Date().toISOString() })
      .eq('id', entry.row_id)
      .eq(ownerColumn(table), userId);
    return { error, local: null };
  }

  const local = getRowForUpload(table, entry.row_id);
  if (!local) return { error: null, local: null };

  const row = buildUploadRow(table, local, userId);
  let { error } = await supabase.from(table).upsert(row);

  // A droppable column this build knows about and the project doesn't yet
  // (see OPTIONAL_COLUMNS): send the rest of the row rather than hold a
  // real entry hostage to a presentational detail. Any other unknown
  // column is returned as a failure and stays queued, so nothing is
  // quietly lost.
  //
  // `absent in row` is what keeps this a loop and not a spin: a name we
  // did not actually send cannot be dropped, so asking again would get the
  // same answer for ever.
  for (let absent = missingColumn(error); absent && absent in row; absent = missingColumn(error)) {
    delete row[absent];
    ({ error } = await supabase.from(table).upsert(row));
  }
  return { error, local };
}

/**
 * Send queued local changes to Supabase.
 *
 * A row the server REFUSES (a policy rejection, a constraint, a bad value) is
 * recorded and stepped over rather than aborting the run. It used to return
 * false here, which meant one permanently-unacceptable row stopped the whole
 * queue — and, because push runs before pull, stopped every other table from
 * syncing too, for good. The row stays queued, so it still goes up the moment
 * whatever the server objected to is fixed.
 *
 * A dropped connection is different: that throws rather than returning an
 * error, and runSync's catch treats it as "offline, try again later".
 */
async function push(userId: string, only?: readonly string[]): Promise<boolean> {
  let allSent = true;
  const undone: UndoneUpload[] = [];

  for (const entry of uploadOrder()) {
    const table = entry.table_name;
    // The shared lane drains only shared rows: a book shouldn't wait on a
    // queued expense, and an expense shouldn't wait on a book.
    if (only && !only.includes(table)) continue;

    // A book is never uploaded as a row — only its owner's access setting is.
    if (table === 'shared_books') {
      const error = await pushBookAccess(entry.seq, entry.row_id);
      if (error) {
        recordFailure(table, entry.row_id, 'upsert', error);
        allSent = false;
      }
      continue;
    }

    const { error, local } = await upload(entry, userId);
    if (isLockedRefusal(table, error)) {
      await settleLocked(entry.seq, entry.row_id, local);
      continue;
    }
    if (isReadOnlyRefusal(table, error)) {
      const result = await undoReadOnlyUpload(entry.seq, entry.row_id, local);
      if (result) undone.push(result);
      else allSent = false;
      continue;
    }
    if (error) {
      if (!isMissingTable(error)) recordFailure(table, entry.row_id, entry.op, error);
      allSent = false;
      continue; // leave it queued, and keep draining the rest
    }

    removeOutboxEntry(entry.seq);
  }

  reportUndone(undone);
  return allSent;
}

/**
 * Fetch and apply everything changed since the cursor. Advances the cursor on
 * success.
 *
 * The seven tables are asked for at the same time rather than one after the
 * other. They don't depend on each other, so running them in series only ever
 * added six round trips of latency to a cycle that usually finds nothing to
 * do at all.
 */
async function pull(userId: string): Promise<boolean> {
  const cursor = getSyncCursor();
  const results = await Promise.allSettled(
    SYNC_TABLES.map((table) => pullTable(table, cursor, userId))
  );

  const newest = foldCursors(cursor, results);
  if (newest === false) return false;
  if (newest && newest !== cursor) setSyncCursor(newest);
  return true;
}

let running: Promise<unknown> = Promise.resolve();

/**
 * Never two cycles at once. The provider already shares its own, but a
 * background upload can still be on its last row when the app is opened, and
 * an older copy of a row must not land on top of a newer one.
 */
function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const next = running.then(work);
  running = next.catch(() => {});
  return next;
}

/**
 * Run one full cycle for the signed-in user: push, pull the personal tables,
 * then pull the shared ones.
 *
 * The shared lane runs last and its result is folded in, so a project without
 * shared-books.sql installed still syncs everything else normally.
 */
export async function runSync(userId: string): Promise<boolean> {
  if (!isSyncConfigured()) return false;
  return oneAtATime(() => fullCycle(userId));
}

async function fullCycle(userId: string): Promise<boolean> {
  try {
    // Note push's result does NOT short-circuit the pulls. A rejected row is a
    // problem with that row, not with the connection, and blocking reads on it
    // is what made a single bad row look like the app being permanently offline.
    const pushed = await push(userId);
    // The two lanes are independent: the personal tables are scoped by owner,
    // the shared ones by membership. Nothing in one waits on the other.
    const [personal, shared] = await Promise.all([pull(userId), pullShared()]);
    if (!personal || !shared) return false;
    return pushed;
  } catch {
    return false; // network blip / offline — try again later
  }
}

/**
 * Run one cycle for the shared books ONLY — their outbox rows up, their three
 * tables down.
 *
 * Opening a shared book used to run the full cycle above, which meant waiting
 * on categories, transactions, budgets and the rest before the balance could
 * be trusted. None of that has any bearing on what two people owe each other,
 * so the book screen asks for this instead: the same guarantees over a third
 * of the requests.
 */
export async function runSharedSync(userId: string): Promise<boolean> {
  if (!isSyncConfigured()) return false;
  return oneAtATime(() => sharedCycle(userId));
}

async function sharedCycle(userId: string): Promise<boolean> {
  try {
    const pushed = await push(userId, SHARED_TABLES);
    if (!(await pullShared())) return false;
    return pushed;
  } catch {
    return false; // network blip / offline — try again later
  }
}

/** Server trouble that passes by itself, as opposed to a no that stays a no. */
const PASSING_ERROR = /^(PGRST0|08|40|53|57)/;

/**
 * Send what is queued while the app is closed (see sync/background.ts).
 *
 * Uploads only. Pulling waits for the app to be opened, and so does anything
 * the server refuses: turning a late edit into a request, or taking an entry
 * back from a read-only book, ends in a message to the user, and there is no
 * screen here to show it on. Those rows stay queued and the next ordinary
 * cycle deals with them.
 *
 * Resolves with whether it is worth trying again before the app is opened.
 */
export async function runBackgroundUpload(
  userId: string,
  appIsOpen: () => boolean
): Promise<boolean> {
  if (!isSyncConfigured()) return false;
  return oneAtATime(async () => {
    let tryAgain = false;
    for (const entry of uploadOrder()) {
      if (appIsOpen()) return true; // its own sync takes over from here

      const access = entry.table_name === 'shared_books';
      const error = access
        ? await pushBookAccess(entry.seq, entry.row_id)
        : (await upload(entry, userId)).error;

      if (!error) {
        if (!access) removeOutboxEntry(entry.seq);
      } else if (!error.code) {
        return true; // never reached the server, and nor would the rest
      } else if (PASSING_ERROR.test(error.code)) {
        tryAgain = true;
      }
    }
    return tryAgain;
  }).catch(() => true);
}
