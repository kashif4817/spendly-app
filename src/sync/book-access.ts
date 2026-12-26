/**
 * Read-only shared books, the sync half (supabase/book-access.sql).
 *
 * Both sides of the setting have to survive being offline:
 *
 *   • The OWNER can change it with no connection. The change waits in the
 *     outbox like any other and `pushBookAccess` sends it.
 *   • The MEMBER can still be holding a copy that says "write" when the owner
 *     has already said "read". What they add in the meantime is refused when
 *     it arrives, and `undoReadOnlyUpload` puts the server's version back —
 *     left alone it would sit in the outbox for ever, and this phone would
 *     show a balance the other one doesn't.
 */

import {
  applyRemoteRows,
  getRowForUpload,
  removeOutboxEntry,
  setBookAccessLocally,
  type SharedEntry,
} from '@/db';
import { notify } from '@/lib/confirm';
import { entryLabel } from '@/lib/entry-lock';
import { formatMoney } from '@/lib/money';
import { supabase } from '@/lib/supabase';

type ServerError = { code?: string; message?: string; details?: string };

/** Fetch one row as the server has it: null when it has none, undefined when it can't be asked. */
async function serverRow(table: 'shared_books' | 'shared_entries', id: string) {
  const { data, error } = await supabase.from(table).select('*').eq('id', id).maybeSingle();
  return error ? undefined : ((data as Record<string, any> | null) ?? null);
}

/**
 * Send a queued access setting. Returns the error to report when it has to
 * stay queued, or null when the outbox row is done with.
 */
export async function pushBookAccess(seq: number, bookId: string): Promise<ServerError | null> {
  const book = getRowForUpload('shared_books', bookId);
  if (!book) {
    removeOutboxEntry(seq); // left the book since
    return null;
  }

  const { error } = await supabase.rpc('set_book_access', {
    p_book_id: bookId,
    p_access: book.member_access === 'read' ? 'read' : 'write',
  });
  if (!error) {
    removeOutboxEntry(seq);
    return null;
  }

  if (error.message?.includes('NOT_OWNER')) {
    // No retry will change that answer: drop it and take the server's setting.
    const row = await serverRow('shared_books', bookId);
    if (row === undefined) return error;
    removeOutboxEntry(seq);
    if (row) applyRemoteRows('shared_books', [row as any], { force: true });
    return null;
  }

  // Said out loud, unlike a missing table: until the SQL is run the owner
  // would otherwise believe in a restriction nobody is enforcing.
  if (error.code === 'PGRST202') {
    return {
      code: error.code,
      message: 'Member access isn’t set up on the server yet. Run supabase/book-access.sql.',
    };
  }
  return error;
}

/** An upload that was taken back. `label` is null when nothing visible was lost. */
export type UndoneUpload = { label: string | null };

/**
 * Take back an entry change the server refused as BOOK_READ_ONLY. Returns null
 * when the server's copy couldn't be fetched, so the change stays queued and
 * this runs again on the next cycle.
 *
 * `local` is the row as this phone has it, or null for a delete.
 */
export async function undoReadOnlyUpload(
  seq: number,
  entryId: string,
  local: Record<string, any> | null
): Promise<UndoneUpload | null> {
  const row = await serverRow('shared_entries', entryId);
  if (row === undefined) return null;

  // Dropped first: a queued change shields the local row from the server's.
  removeOutboxEntry(seq);
  // No server copy means the entry never left this phone, so it goes.
  applyRemoteRows(
    'shared_entries',
    [(row ?? { id: entryId, updated_at: '', deleted: true }) as any],
    { force: true }
  );

  // The refusal is newer than whatever this phone believed, so the buttons go
  // now rather than after the pull.
  const bookId = (row?.book_id ?? local?.book_id) as string | undefined;
  if (bookId) setBookAccessLocally(bookId, 'read');

  // A reorder, or a re-send of something that had already arrived, takes
  // nothing away that anyone would miss.
  const unchanged =
    !!row &&
    !!local &&
    !row.deleted &&
    row.amount === local.amount &&
    row.note === local.note &&
    row.day === local.day &&
    row.payer_id === local.payer_id;
  const subject = (local ?? row) as SharedEntry | null;
  return {
    label:
      unchanged || !subject ? null : `${entryLabel(subject)} (${formatMoney(subject.amount)})`,
  };
}

/** One message for the whole run: a second dialog would replace the first. */
export function reportUndone(undone: UndoneUpload[]): void {
  const labels = undone.map((item) => item.label).filter((label): label is string => !!label);
  if (labels.length === 0) return;
  notify(
    labels.length === 1 ? 'A change wasn’t saved' : `${labels.length} changes weren’t saved`,
    `You can no longer change this shared book, so these were taken back:\n${labels.join('\n')}`
  );
}
