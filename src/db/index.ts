import * as Crypto from 'expo-crypto';
import * as SQLite from 'expo-sqlite';

import { PRESET_CATEGORIES } from '@/constants/categories';
import { todayKey } from '@/lib/date';

export type EntryType = 'in' | 'out';

export type Transaction = {
  id: string;
  type: EntryType;
  amount: number;
  category: string;
  note: string;
  day: string; // 'YYYY-MM-DD' local
  created_at: string; // ISO timestamp
  receipt_path: string | null; // Supabase Storage path, or null
};

export type SpendlyBackupData = {
  categories: Pick<Category, 'id' | 'name' | 'emoji' | 'type' | 'is_preset' | 'sort'>[];
  transactions: Pick<Transaction, 'id' | 'type' | 'amount' | 'category' | 'note' | 'day' | 'created_at' | 'receipt_path'>[];
  budgets: Pick<Budget, 'id' | 'category' | 'amount'>[];
  ledgerEntries: Pick<LedgerEntry, 'id' | 'person' | 'direction' | 'amount' | 'note' | 'day' | 'created_at'>[];
  people: ({ person: string } & Pick<PersonFlags, 'pinned' | 'archived'>)[];
};

export type BackupRestoreCounts = {
  categories: number;
  transactions: number;
  budgets: number;
  ledgerEntries: number;
  people: number;
};

export type Category = {
  id: string;
  name: string;
  emoji: string;
  type: EntryType;
  is_preset: number;
  sort: number;
};

/** 'given' = I lent money (they owe me), 'taken' = I borrowed (I owe them). */
export type LoanDirection = 'given' | 'taken';

export type Loan = {
  id: string;
  direction: LoanDirection;
  person: string;
  amount: number;
  note: string;
  day: string; // 'YYYY-MM-DD' local
  created_at: string; // ISO timestamp
  repaid: number; // sum of recorded repayments (derived, not stored)
};

export type LoanPayment = {
  id: string;
  loan_id: string;
  amount: number;
  day: string;
  created_at: string;
};

/** Outstanding balances across all open loans. */
export type LoanTotals = {
  owedToMe: number; // remaining on loans I gave
  iOwe: number; // remaining on loans I took
};

// --- People ledger (khata) --------------------------------------------------
// A running per-person account: each entry is a single "I gave" or "I took",
// and a person's balance is Σ(gave) − Σ(took). Positive = they owe you
// (receivable); negative = you owe them (payable).

export type LedgerDirection = 'gave' | 'took';

export type LedgerEntry = {
  id: string;
  person: string;
  direction: LedgerDirection;
  amount: number;
  note: string;
  day: string;
  created_at: string;
  /**
   * Where this entry sits inside its day when someone has arranged the day by
   * hand. 0 means "nobody has", and the list falls back to newest-first.
   * See `reorderLedgerDay`.
   */
  sort: number;
};

/** One person's rolled-up standing. */
export type PersonBalance = {
  person: string;
  balance: number; // >0 they owe you, <0 you owe them
  gave: number; // total you handed over
  took: number; // total you received
  entries: number;
  lastDay: string;
  pinned: number; // 1 = kept at the top of the people list
  archived: number; // 1 = hidden from the main list
  dueDay: string; // '' when nothing is expected by a date
  phone: string; // '' when no number is on file
};

/** Per-person display flags. Stored in their own synced table (see person_flags). */
export type PersonFlags = {
  pinned: boolean;
  archived: boolean;
  /**
   * The day this balance is expected back, or '' for no date.
   *
   * On the PERSON rather than on an entry, because it belongs to the balance:
   * lending someone another 500 does not reset when the first 500 was due,
   * and three entries with three dates is three answers to a question that
   * only has one.
   */
  dueDay: string;
  /**
   * Their number, if they gave you one — so a reminder can go to them rather
   * than out through a share sheet and back.
   *
   * `person_flags` is own-rows-only on the server, which is the only reason a
   * phone number is allowed anywhere near it.
   */
  phone: string;
};

/** Totals across everyone. */
export type LedgerTotals = {
  receivable: number; // sum of positive balances
  payable: number; // sum of |negative balances|
};

// --- Shared books -----------------------------------------------------------
// A shared book is one ledger two accounts both read and both write.
//
// An entry records WHO PAID, never "gave"/"took": gave/took is relative to
// whoever is looking, so it would mean opposite things on the two phones.
// `payer_id` is absolute, so both devices hold the identical row and each one
// works out the sign for its own user. See supabase/shared-books.sql.

export type SharedBook = {
  id: string;
  name: string;
  owner_id: string;
  join_code: string | null;
  code_expires_at: string | null;
  /**
   * How long a message in this book lives, in seconds — 0 for "forever".
   *
   * On the BOOK rather than per member: disappearing messages are an agreement
   * between two people about one conversation, and a setting only one side
   * could see would be a promise the other never made.
   */
  expire_after: number;
  /** The one message held at the top of this book's thread, or null. */
  pinned_message: string | null;
  /**
   * Whether this book is in a vanishing session, and who asked for one.
   *
   *   ''           — off
   *   'ask:<uuid>' — that member has invited the other into one
   *   'on'         — both agreed
   *
   * An invitation rather than a switch one person flips: the thread sits
   * beside a shared ledger, so "this conversation leaves no record" is
   * something both people should have agreed to.
   */
  vanish_state: string;
  /**
   * What the member who JOINED may do: 'read' or 'write'. Set by the owner,
   * who can always write. Null on a row from a server that hasn't run
   * supabase/book-access.sql, which means 'write' — see `canWriteBook`.
   */
  member_access: BookAccess | null;
  created_at: string;
  updated_at: string;
};

export type BookAccess = 'read' | 'write';

/** Pulled apart from `vanish_state`, which is one column doing three jobs. */
export type VanishSession =
  | { mode: 'off' }
  | { mode: 'asked'; by: string }
  | { mode: 'on' };

export function readVanish(state: string | null | undefined): VanishSession {
  if (state === 'on') return { mode: 'on' };
  if (state && state.startsWith('ask:')) return { mode: 'asked', by: state.slice(4) };
  return { mode: 'off' };
}

/**
 * One person's tap-back on one message.
 *
 * A row rather than a column on the message, because reacting to what the
 * OTHER person said would otherwise mean letting either member write to the
 * other's message row — and that is the one thing the message policy exists
 * to prevent. You own your reaction; they own their message.
 *
 * `emoji` empty means the reaction was taken back. The row stays so the
 * removal syncs as an ordinary update, exactly like a retracted message.
 */
export type SharedReaction = {
  id: string;
  book_id: string;
  message_id: string;
  user_id: string;
  emoji: string;
  created_at: string;
  updated_at: string;
};

export type SharedMember = {
  id: string;
  book_id: string;
  user_id: string;
  joined_at: string;
};

export type SharedEntry = {
  id: string;
  book_id: string;
  author_id: string; // who typed it in
  payer_id: string; // who actually handed over the money
  amount: number;
  note: string;
  day: string;
  created_at: string;
  updated_at: string;
  /** Hand-arranged position within the day. 0 = never dragged. */
  sort: number;
  /**
   * When the SERVER received it — the start of its 24 free hours (see
   * lib/entry-lock.ts). Null until it has been uploaded and pulled back, and
   * on a project that hasn't run supabase/entry-safety.sql.
   */
  posted_at: string | null;
};

/**
 * One line of a shared book's activity log: an edit, delete or restore of an
 * entry, or a back-dated one: added for an earlier day than it was added on.
 *
 * Written only by the server (supabase/entry-safety.sql) and never changed,
 * so both members read the very same record. `old_*` is the entry before the
 * change and `new_*` after it; an add has no `old_*`.
 */
export type EntryLogAction = 'edited' | 'deleted' | 'restored' | 'added_late';

export type SharedEntryLog = {
  id: string;
  book_id: string;
  entry_id: string;
  /** The entry's author — the only person who can change it. */
  actor_id: string;
  /** The other member, when the change went through a request they approved. */
  approved_by: string | null;
  action: EntryLogAction;
  old_amount: number | null;
  old_note: string | null;
  old_day: string | null;
  old_payer_id: string | null;
  new_amount: number | null;
  new_note: string | null;
  new_day: string | null;
  new_payer_id: string | null;
  created_at: string;
  updated_at: string;
};

/**
 * A request to change or delete an entry past its 24 free hours, waiting on
 * the other member. It carries the exact change, so approving applies that
 * and nothing else. Created and answered only through server functions (see
 * sync/entry-requests.ts); pulled here like any other shared row.
 */
export type EntryRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled' | 'expired';

export type SharedEntryRequest = {
  id: string;
  book_id: string;
  entry_id: string;
  requester_id: string;
  kind: 'edit' | 'delete';
  old_amount: number;
  old_note: string;
  old_day: string;
  old_payer_id: string;
  /** Null for a delete. */
  new_amount: number | null;
  new_note: string | null;
  new_day: string | null;
  new_payer_id: string | null;
  status: EntryRequestStatus;
  /** Why it was turned down, when the other member said. */
  reason: string;
  decided_by: string | null;
  decided_at: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
};

/**
 * One message in a book's thread.
 *
 * `entry_id` is the entry the message is about, when it is about one. It is a
 * plain id rather than a join: entries can be edited or deleted by their
 * author, and a quote has to keep working — or degrade to "entry removed" —
 * either way.
 */
export type SharedMessage = {
  id: string;
  book_id: string;
  sender_id: string;
  body: string;
  entry_id: string | null;
  /**
   * The message this one is a reply to, or null for an ordinary message.
   *
   * An id rather than a copy of the text. A reply quotes whatever that message
   * says NOW, so a retraction empties the quote everywhere instead of leaving
   * the retracted words preserved inside every reply to them — the one place
   * "delete for everyone" could otherwise be undone.
   *
   * Nothing guarantees the target is on this device: it may have been sent
   * before this member joined, or be a row a pull has not reached yet. The
   * screen resolves it locally and shows the quote as unavailable when it
   * cannot, exactly as it does for a quoted entry.
   */
  reply_to: string | null;
  /**
   * When this message deletes itself, or null if it is permanent.
   *
   * Stamped by the SENDER from the book's `expire_after` as it is sent, and
   * never recomputed. That is what makes the setting a promise rather than a
   * switch: turning disappearing messages on does not reach back and burn the
   * history, and turning it off does not resurrect what was meant to go.
   */
  expires_at: string | null;
  /**
   * When the sender last changed the words, or null if they never did.
   *
   * The time rather than a flag, so "edited" can be shown with the moment it
   * happened — and so a pull can tell a genuine edit from a row that merely
   * synced again.
   */
  edited_at: string | null;
  /**
   * Set when the message was sent into a VANISHING session, null otherwise.
   *
   * Not a deadline like `expires_at`. A vanishing message lives exactly as
   * long as the thread stays open, and each device drops its own copy the
   * moment that person walks away from it.
   */
  vanish_at: string | null;
  /**
   * When the sender retracted it, or null while it stands.
   *
   * Deliberately not the sync layer's `deleted` tombstone, which would drop
   * the row and leave a silent hole in the other person's thread. The row
   * stays and is emptied, so the thread can say a message was taken back —
   * while the body itself is gone from both devices and from the server.
   */
  deleted_at: string | null;
  /**
   * '' (or null, on rows from before the column existed) for ordinary chat,
   * 'reminder' for a balance reminder — which the thread heads as one and the
   * server announces as "… sent a balance reminder" instead of a plain message.
   */
  kind: string | null;
  created_at: string;
  updated_at: string;
};

/** The kinds a message can be sent as, besides ordinary chat. */
export type SharedMessageKind = 'reminder';

/**
 * How far a member has read a book's thread.
 *
 * One row per (book, member) holding the `created_at` of the newest message
 * they have seen. That single timestamp answers both questions the UI asks:
 * how many messages are unread (mine), and whether they have seen mine
 * (theirs).
 */
export type SharedRead = {
  id: string;
  book_id: string;
  user_id: string;
  /** Newest message that has REACHED this member's device. */
  delivered_at: string;
  /** Newest message this member has actually READ. */
  last_read_at: string;
  updated_at: string;
};

/** A shared book rolled up for the people list. */
export type SharedBookSummary = {
  id: string;
  name: string;
  /** The other member's id, or null while you're the only one in the book. */
  otherUserId: string | null;
  otherName: string | null;
  balance: number; // >0 they owe you, <0 you owe them
  gave: number; // total you paid
  took: number; // total they paid
  entries: number;
  lastDay: string;
  pinned: number; // 1 = kept at the top of the people list
  archived: number; // 1 = hidden from the main list
  /** The day this book is meant to be squared up by, or ''. */
  dueDay: string;
  /** True while nobody has redeemed the join code yet. */
  pending: boolean;
  /** Messages from the other member that you haven't read yet. */
  unread: number;
  /** The other member's change requests waiting on your answer. */
  awaitingApproval: number;
  /** False when the book's owner has made it read only for you. */
  canWrite: boolean;
};

/** Sentinel category for the overall (all-spending) monthly budget. */
export const OVERALL_BUDGET = '';

/** A monthly spending limit; category '' means all spending. */
export type Budget = {
  id: string;
  category: string;
  amount: number;
};

/** One budget's limit vs. what was actually spent in a period. */
export type BudgetProgress = {
  category: string;
  budget: number;
  spent: number;
};

/** In/out totals + net for a period. */
export type Totals = {
  income: number;
  expense: number;
  net: number;
};

/** One category's contribution within a period. */
export type CategorySlice = {
  category: string;
  total: number;
  count: number;
};

/** One day's in/out, used for the weekly chart. */
export type DayTotal = {
  day: string;
  income: number;
  expense: number;
};

// --- Sync model -------------------------------------------------------------
// Every data table uses a TEXT (UUID) primary key so a row keeps the same
// identity on every device, plus `user_id` (which account owns it) and
// `updated_at` (for last-write-wins). Local deletes are immediate; the deletion
// is remembered in `sync_outbox` so it can be mirrored to the server. Reads are
// unaffected — they never see tombstones because deletes are applied locally.

/** Data tables that sync to Supabase, in a dependency-friendly order. */
export const SYNC_TABLES = [
  'categories',
  'transactions',
  'loans',
  'loan_payments',
  'budgets',
  'ledger_entries',
  'person_flags',
] as const;

export type SyncTable = (typeof SYNC_TABLES)[number];

/**
 * Tables belonging to shared books. They are scoped by MEMBERSHIP rather than
 * by owner, so they can't join SYNC_TABLES — that list's queries all assume a
 * `user_id` column naming a single owner. They sync on their own lane with
 * their own cursor; see sync/engine.ts.
 *
 * Memberships are pulled but never pushed, and books very nearly so: creating
 * one, joining one and rotating a code all run as server-side functions, which
 * means one less way to trip over RLS. The one thing a queued book uploads is
 * its owner's access setting (see `setBookAccess`), so that it can be changed
 * offline. Entries, chat messages and read markers go both ways.
 *
 * The activity log and approval requests are pulled only, too: the log is
 * written by a server trigger, requests by server functions.
 */
export const SHARED_TABLES = [
  'shared_books',
  'shared_book_members',
  'shared_entries',
  'shared_messages',
  'shared_reactions',
  'shared_reads',
  'shared_entry_log',
  'shared_entry_requests',
] as const;

/**
 * The tables supabase/entry-safety.sql adds. Realtime listens to them on a
 * channel of their own, so a project that hasn't run that file yet can't take
 * the rest of the live updates down with it.
 */
export const ENTRY_SAFETY_TABLES = ['shared_entry_log', 'shared_entry_requests'] as const;

export type SharedTable = (typeof SHARED_TABLES)[number];

export type AnyTable = SyncTable | SharedTable;

export const SHARED_TABLE_COLUMNS: Record<SharedTable, string[]> = {
  shared_books: [
    'name',
    'owner_id',
    'join_code',
    'code_expires_at',
    'expire_after',
    'pinned_message',
    'vanish_state',
    'member_access',
    'created_at',
  ],
  shared_book_members: ['book_id', 'user_id', 'joined_at'],
  // `posted_at` is the server's to write: pulled, never uploaded (see
  // SERVER_COLUMNS in sync/engine.ts).
  shared_entries: [
    'book_id', 'author_id', 'payer_id', 'amount', 'note', 'day', 'created_at', 'sort', 'posted_at',
  ],
  shared_messages: [
    'book_id',
    'sender_id',
    'body',
    'entry_id',
    'reply_to',
    'expires_at',
    'edited_at',
    'vanish_at',
    'deleted_at',
    'kind',
    'created_at',
  ],
  shared_reactions: ['book_id', 'message_id', 'user_id', 'emoji', 'created_at'],
  shared_reads: ['book_id', 'user_id', 'delivered_at', 'last_read_at'],
  shared_entry_log: [
    'book_id', 'entry_id', 'actor_id', 'approved_by', 'action',
    'old_amount', 'old_note', 'old_day', 'old_payer_id',
    'new_amount', 'new_note', 'new_day', 'new_payer_id',
    'created_at',
  ],
  shared_entry_requests: [
    'book_id', 'entry_id', 'requester_id', 'kind',
    'old_amount', 'old_note', 'old_day', 'old_payer_id',
    'new_amount', 'new_note', 'new_day', 'new_payer_id',
    'status', 'reason', 'decided_by', 'decided_at', 'expires_at',
    'created_at',
  ],
};

/**
 * The column naming who may change a row on each shared table.
 *
 * Personal tables all use `user_id`; shared ones don't agree, because each
 * says something different about who is allowed to touch a row — the author of
 * an entry, the sender of a message, the owner of a read marker. The push half
 * of a sync needs the right one to scope its soft-delete by, so the mapping
 * lives here next to the columns rather than as a guess in the engine.
 */
export const SHARED_OWNER_COLUMN: Record<SharedTable, string> = {
  shared_books: 'owner_id',
  shared_book_members: 'user_id',
  shared_entries: 'author_id',
  shared_messages: 'sender_id',
  shared_reactions: 'user_id',
  shared_reads: 'user_id',
  // Never pushed — listed only so every shared table has an answer.
  shared_entry_log: 'actor_id',
  shared_entry_requests: 'requester_id',
};

export function isSharedTable(table: AnyTable): table is SharedTable {
  return (SHARED_TABLES as readonly string[]).includes(table);
}

/** Data columns per table (excludes the common id / user_id / updated_at). */
export const TABLE_COLUMNS: Record<SyncTable, string[]> = {
  categories: ['name', 'emoji', 'type', 'is_preset', 'sort'],
  transactions: ['type', 'amount', 'category', 'note', 'day', 'created_at', 'receipt_path'],
  loans: ['direction', 'person', 'amount', 'note', 'day', 'created_at'],
  loan_payments: ['loan_id', 'amount', 'day', 'created_at'],
  budgets: ['category', 'amount'],
  ledger_entries: ['person', 'direction', 'amount', 'note', 'day', 'created_at', 'sort'],
  person_flags: ['person', 'pinned', 'archived', 'due_day', 'phone'],
};

/**
 * All columns for a table, in a stable order (id first, updated_at last).
 * Shared tables have no single owner, so they carry no `user_id` of their own.
 */
export function columnsFor(table: AnyTable): string[] {
  if (isSharedTable(table)) return ['id', ...SHARED_TABLE_COLUMNS[table], 'updated_at'];
  return ['id', 'user_id', ...TABLE_COLUMNS[table], 'updated_at'];
}

const newId = () => Crypto.randomUUID();
const nowIso = () => new Date().toISOString();

/**
 * How entries are ordered WITHIN a day, in both statements.
 *
 * `sort` is 1-based once a day has been arranged by hand and 0 (or null, on a
 * row pulled from a server that predates the column) when it hasn't — so 0
 * sorting first is doing two jobs at once: an untouched day falls through to
 * `created_at DESC`, the order the app has always used, and an entry added to
 * a day that HAS been arranged appears at the top of it, where a new entry
 * belongs. `created_at` stays as the tiebreaker rather than being replaced,
 * because several rows legitimately share a sort of 0.
 */
const MANUAL_ORDER = 'COALESCE(sort, 0) ASC, created_at DESC';

// The account whose rows new writes belong to. Set on sign-in; null when signed
// out (the app is gated behind auth, so writes only happen while it's set).
let currentUserId: string | null = null;

export function setCurrentUserId(id: string | null): void {
  currentUserId = id;
}

export function getCurrentUserId(): string | null {
  return currentUserId;
}

// Single shared connection for the whole app. `enableChangeListener` powers the
// live-refresh hook (see db/hooks.ts).
const db = SQLite.openDatabaseSync('expenses.db', { enableChangeListener: true });

const DATABASE_VERSION = 18;

let dbInitError: string | null = null;

/** A fatal migration/open error, surfaced by the auth screen instead of a blank app. */
export function getDbInitError(): string | null {
  return dbInitError;
}

// --- Lightweight change bus -------------------------------------------------
// Fires when data changes in a way the native SQLite change listener may miss
// (a sync wipe, or applying a batch of pulled rows). Screens subscribe via the
// useQuery hook so they re-render after a background sync.

type Listener = () => void;
const listeners = new Set<Listener>();

export function onDbChanged(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function notifyDbChanged(): void {
  listeners.forEach((fn) => fn());
}

// --- Schema -----------------------------------------------------------------

/** The always-present metadata tables (outbox + sync cursor). */
function createMetaTables(): void {
  db.execSync(`
    CREATE TABLE IF NOT EXISTS sync_outbox (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      table_name TEXT NOT NULL,
      row_id TEXT NOT NULL,
      op TEXT NOT NULL CHECK (op IN ('upsert', 'delete')),
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sync_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      user_id TEXT,
      last_pulled_at TEXT
    );
    INSERT OR IGNORE INTO sync_state (id, user_id, last_pulled_at) VALUES (1, NULL, NULL);
  `);

  // Shared books pull on their own lane, so they need their own cursor. Added
  // here rather than in a versioned step because createMetaTables() runs before
  // the version check — the outbox must exist even when migrate() early-returns.
  if (!hasColumn('sync_state', 'shared_pulled_at')) {
    db.execSync('ALTER TABLE sync_state ADD COLUMN shared_pulled_at TEXT');
  }

  // A cursor of their own for tables that mustn't share the lane's. See
  // pullOnOwnCursor in sync/shared.ts. Here, not in a versioned step, so a
  // database already at the current version still gains it.
  db.execSync(`
    CREATE TABLE IF NOT EXISTS sync_cursors (
      table_name TEXT PRIMARY KEY NOT NULL,
      cursor TEXT
    );
  `);
}

/** How far a table on its own cursor has been pulled, or null for "from the start". */
export function getTableCursor(table: string): string | null {
  const row = db.getFirstSync<{ cursor: string | null }>(
    'SELECT cursor FROM sync_cursors WHERE table_name = ?',
    table
  );
  return row?.cursor ?? null;
}

export function setTableCursor(table: string, cursor: string | null): void {
  db.runSync(
    `INSERT INTO sync_cursors (table_name, cursor) VALUES (?, ?)
     ON CONFLICT(table_name) DO UPDATE SET cursor = excluded.cursor`,
    table, cursor
  );
}

/** The five synced data tables, with UUID ids + user_id + updated_at. */
function createDataTables(): void {
  db.execSync(`
    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL CHECK (type IN ('in', 'out')),
      amount REAL NOT NULL,
      category TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      day TEXT NOT NULL,
      created_at TEXT NOT NULL,
      receipt_path TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_transactions_day ON transactions(day);

    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      emoji TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('in', 'out')),
      is_preset INTEGER NOT NULL DEFAULT 0,
      sort INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      UNIQUE (name, type)
    );

    CREATE TABLE IF NOT EXISTS loans (
      id TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL DEFAULT '',
      direction TEXT NOT NULL CHECK (direction IN ('given', 'taken')),
      person TEXT NOT NULL,
      amount REAL NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      day TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS loan_payments (
      id TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL DEFAULT '',
      loan_id TEXT NOT NULL,
      amount REAL NOT NULL,
      day TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_loan_payments_loan ON loan_payments(loan_id);

    CREATE TABLE IF NOT EXISTS budgets (
      id TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '',
      amount REAL NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (category)
    );
  `);
  createLedgerTable();
  createPersonFlagsTable();
  createSharedTables();
}

/**
 * The shared-book tables (also created on their own for the v7 → v8 upgrade).
 *
 * `shared_profiles` is a local-only cache of who the other member is — names
 * live in `public.profiles` on the server, and copying them down means an
 * entry still says "Bilal paid" rather than a bare uuid while offline.
 */
function createSharedTables(): void {
  db.execSync(`
    CREATE TABLE IF NOT EXISTS shared_books (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      owner_id TEXT NOT NULL,
      join_code TEXT,
      code_expires_at TEXT,
      expire_after INTEGER NOT NULL DEFAULT 0,
      pinned_message TEXT,
      vanish_state TEXT NOT NULL DEFAULT '',
      member_access TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS shared_book_members (
      id TEXT PRIMARY KEY NOT NULL,
      book_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      joined_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (book_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS shared_entries (
      id TEXT PRIMARY KEY NOT NULL,
      book_id TEXT NOT NULL,
      author_id TEXT NOT NULL,
      payer_id TEXT NOT NULL,
      amount REAL NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      day TEXT NOT NULL,
      created_at TEXT NOT NULL,
      -- Nullable on purpose: a pull from a server that hasn't run
      -- supabase/entry-order.sql yet binds null here (see applyRemoteRows),
      -- and every read COALESCEs it to 0.
      sort INTEGER DEFAULT 0,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_shared_entries_book ON shared_entries(book_id);

    CREATE TABLE IF NOT EXISTS shared_profiles (
      user_id TEXT PRIMARY KEY NOT NULL,
      name TEXT,
      email TEXT,
      updated_at TEXT NOT NULL
    );
  `);
  createChatTables();
  addEntrySafetyTables();
}

/**
 * The 24-hour lock, the activity log and approval requests (v16 → v17).
 *
 * Every column on the two new tables is nullable apart from the keys: they
 * are filled only by pulls, and a pull binds null for anything the server
 * leaves out. `activity_seen` is this device's own — how far down a book's
 * log you have read — and never syncs.
 */
function addEntrySafetyTables(): void {
  if (!hasColumn('shared_entries', 'posted_at')) {
    db.execSync('ALTER TABLE shared_entries ADD COLUMN posted_at TEXT');
  }
  db.execSync(`
    CREATE TABLE IF NOT EXISTS shared_entry_log (
      id TEXT PRIMARY KEY NOT NULL,
      book_id TEXT NOT NULL,
      entry_id TEXT NOT NULL,
      actor_id TEXT,
      approved_by TEXT,
      action TEXT,
      old_amount REAL,
      old_note TEXT,
      old_day TEXT,
      old_payer_id TEXT,
      new_amount REAL,
      new_note TEXT,
      new_day TEXT,
      new_payer_id TEXT,
      created_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_shared_entry_log_book ON shared_entry_log(book_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_shared_entry_log_entry ON shared_entry_log(entry_id);

    CREATE TABLE IF NOT EXISTS shared_entry_requests (
      id TEXT PRIMARY KEY NOT NULL,
      book_id TEXT NOT NULL,
      entry_id TEXT NOT NULL,
      requester_id TEXT,
      kind TEXT,
      old_amount REAL,
      old_note TEXT,
      old_day TEXT,
      old_payer_id TEXT,
      new_amount REAL,
      new_note TEXT,
      new_day TEXT,
      new_payer_id TEXT,
      status TEXT,
      reason TEXT,
      decided_by TEXT,
      decided_at TEXT,
      expires_at TEXT,
      created_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_shared_entry_requests_book ON shared_entry_requests(book_id);
    CREATE INDEX IF NOT EXISTS idx_shared_entry_requests_entry ON shared_entry_requests(entry_id);

    CREATE TABLE IF NOT EXISTS activity_seen (
      book_id TEXT PRIMARY KEY NOT NULL,
      seen_at TEXT NOT NULL
    );
  `);
}

/**
 * The chat tables (also created on their own for the v8 → v9 upgrade).
 *
 * `shared_reads` holds one row per (book, member) rather than a flag per
 * message: an unread count is "messages newer than my marker", which one
 * timestamp answers, and it syncs as a single last-write-wins row so reading
 * on one device clears the badge on the others.
 */
function createChatTables(): void {
  db.execSync(`
    CREATE TABLE IF NOT EXISTS shared_messages (
      id TEXT PRIMARY KEY NOT NULL,
      book_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      entry_id TEXT,
      reply_to TEXT,
      expires_at TEXT,
      edited_at TEXT,
      vanish_at TEXT,
      deleted_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_shared_messages_book
      ON shared_messages(book_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_shared_messages_expiry
      ON shared_messages(expires_at);

    CREATE TABLE IF NOT EXISTS shared_reactions (
      id TEXT PRIMARY KEY NOT NULL,
      book_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      emoji TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_shared_reactions_message
      ON shared_reactions(message_id);

    CREATE TABLE IF NOT EXISTS shared_reads (
      id TEXT PRIMARY KEY NOT NULL,
      book_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      delivered_at TEXT NOT NULL DEFAULT '',
      last_read_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      UNIQUE (book_id, user_id)
    );
  `);
  addChatColumns();
}

/**
 * Columns the chat tables gained after their first release (also run on their
 * own for the v9 → v10 upgrade).
 *
 * `deleted_at` is what lets a retracted message leave a line behind instead of
 * a hole; `delivered_at` is what turns one tick into two; `reply_to` points a
 * message at the one it answers; `expires_at` and `expire_after` are
 * disappearing messages. All are guarded, so this is safe to run over tables
 * that already have them — and it runs on every upgrade path, which is why
 * each release's columns can simply be appended here.
 */
function addChatColumns(): void {
  if (!hasColumn('shared_messages', 'deleted_at')) {
    db.execSync('ALTER TABLE shared_messages ADD COLUMN deleted_at TEXT');
  }
  if (!hasColumn('shared_messages', 'reply_to')) {
    db.execSync('ALTER TABLE shared_messages ADD COLUMN reply_to TEXT');
  }
  if (!hasColumn('shared_messages', 'expires_at')) {
    db.execSync('ALTER TABLE shared_messages ADD COLUMN expires_at TEXT');
    db.execSync(
      'CREATE INDEX IF NOT EXISTS idx_shared_messages_expiry ON shared_messages(expires_at)'
    );
  }
  if (!hasColumn('shared_messages', 'edited_at')) {
    db.execSync('ALTER TABLE shared_messages ADD COLUMN edited_at TEXT');
  }
  if (!hasColumn('shared_messages', 'vanish_at')) {
    db.execSync('ALTER TABLE shared_messages ADD COLUMN vanish_at TEXT');
  }
  // Nullable with no default, on purpose: a pull from a server that doesn't
  // have the column yet writes null here, and that has to be accepted.
  if (!hasColumn('shared_messages', 'kind')) {
    db.execSync('ALTER TABLE shared_messages ADD COLUMN kind TEXT');
  }
  if (!hasColumn('shared_books', 'expire_after')) {
    db.execSync('ALTER TABLE shared_books ADD COLUMN expire_after INTEGER NOT NULL DEFAULT 0');
  }
  if (!hasColumn('shared_books', 'pinned_message')) {
    db.execSync('ALTER TABLE shared_books ADD COLUMN pinned_message TEXT');
  }
  if (!hasColumn('shared_books', 'vanish_state')) {
    db.execSync("ALTER TABLE shared_books ADD COLUMN vanish_state TEXT NOT NULL DEFAULT ''");
  }
  if (!hasColumn('shared_reads', 'delivered_at')) {
    db.execSync("ALTER TABLE shared_reads ADD COLUMN delivered_at TEXT NOT NULL DEFAULT ''");
  }
  // Its own statement rather than part of createChatTables(), so a database
  // that already had the chat tables still gains it on upgrade.
  db.execSync(`
    CREATE TABLE IF NOT EXISTS shared_reactions (
      id TEXT PRIMARY KEY NOT NULL,
      book_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      emoji TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_shared_reactions_message
      ON shared_reactions(message_id);
  `);
}

/**
 * Per-person pin / archive flags (also created on its own for the v6 → v7
 * upgrade). There is no "people" table — a person is just a name that appears
 * in `ledger_entries` — so this holds the extra state a person can carry.
 *
 * The id is derived from the name rather than random, so two devices that pin
 * the same person independently produce the SAME row instead of duplicates.
 */
/**
 * Columns person_flags gained after its first release.
 *
 * Guarded, so it is safe over a table that already has them — and called from
 * the creator below as well as from the upgrade path, so a fresh install and
 * an upgrade land in exactly the same place.
 */
/**
 * The hand-arranged entry order (v14 → v15).
 *
 * Nothing is backfilled: 0 on every existing row is exactly what "this day has
 * never been arranged by hand" means, and the statement queries already read
 * that as newest-first — the order the app has always shown.
 */
function addEntryOrderColumns(): void {
  if (!hasColumn('ledger_entries', 'sort')) {
    db.execSync('ALTER TABLE ledger_entries ADD COLUMN sort INTEGER DEFAULT 0');
  }
  if (!hasColumn('shared_entries', 'sort')) {
    db.execSync('ALTER TABLE shared_entries ADD COLUMN sort INTEGER DEFAULT 0');
  }
}

function addPersonFlagColumns(): void {
  if (!hasColumn('person_flags', 'due_day')) {
    db.execSync('ALTER TABLE person_flags ADD COLUMN due_day TEXT');
  }
  if (!hasColumn('person_flags', 'phone')) {
    db.execSync('ALTER TABLE person_flags ADD COLUMN phone TEXT');
  }
}

function createPersonFlagsTable(): void {
  db.execSync(`
    CREATE TABLE IF NOT EXISTS person_flags (
      id TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL DEFAULT '',
      person TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
      -- Nullable, deliberately. A pull from a project whose SQL has not been
      -- run yet carries no value for these at all; NOT NULL would turn that
      -- into a failed transaction rather than an empty field. Every reader
      -- coalesces to ''.
      due_day TEXT,
      phone TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE (person)
    );
  `);
  addPersonFlagColumns();
}

/** The people-ledger table (also created on its own for the v5 → v6 upgrade). */
function createLedgerTable(): void {
  db.execSync(`
    CREATE TABLE IF NOT EXISTS ledger_entries (
      id TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL DEFAULT '',
      person TEXT NOT NULL,
      direction TEXT NOT NULL CHECK (direction IN ('gave', 'took')),
      amount REAL NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      day TEXT NOT NULL,
      created_at TEXT NOT NULL,
      -- See the note on shared_entries.sort: nullable so a pull that predates
      -- the server column can still be applied.
      sort INTEGER DEFAULT 0,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ledger_person ON ledger_entries(person);
  `);
}

/**
 * Fold the old one-loan-at-a-time data into the people ledger. Each loan
 * becomes a single give/take entry and each repayment becomes the opposite —
 * so per-person balances carry over. IDs are derived from the source row's id
 * (`L-…` / `P-…`) so every device migrates to the SAME entry, never a duplicate.
 */
function migrateLoansToLedger(): void {
  db.withTransactionSync(() => {
    const loans = db.getAllSync<any>('SELECT * FROM loans');
    for (const l of loans) {
      const id = `L-${l.id}`;
      const direction = l.direction === 'given' ? 'gave' : 'took';
      const res = db.runSync(
        `INSERT OR IGNORE INTO ledger_entries (id, user_id, person, direction, amount, note, day, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, l.user_id ?? '', l.person, direction, l.amount, l.note ?? '', l.day, l.created_at, l.updated_at ?? nowIso()
      );
      if (res.changes > 0) enqueue('ledger_entries', id, 'upsert', l.updated_at ?? nowIso());
    }

    const payments = db.getAllSync<any>(
      `SELECT p.*, l.person AS loan_person, l.direction AS loan_dir
       FROM loan_payments p JOIN loans l ON l.id = p.loan_id`
    );
    for (const p of payments) {
      const id = `P-${p.id}`;
      // A repayment moves money the other way, so it flips the loan's direction.
      const direction = p.loan_dir === 'given' ? 'took' : 'gave';
      const res = db.runSync(
        `INSERT OR IGNORE INTO ledger_entries (id, user_id, person, direction, amount, note, day, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, p.user_id ?? '', p.loan_person, direction, p.amount, 'Repayment', p.day, p.created_at, p.updated_at ?? nowIso()
      );
      if (res.changes > 0) enqueue('ledger_entries', id, 'upsert', p.updated_at ?? nowIso());
    }
  });
}

/**
 * One-time upgrade from the pre-sync integer-id schema (versions 1–3) to the
 * UUID + user_id schema (version 4). Existing rows are preserved: each gets a
 * fresh UUID, loan repayments are re-pointed to their loan's new id, and every
 * row is left unassigned (user_id = '') so it can be adopted into the first
 * account that signs in on this device.
 */
function convertLegacyToV4(): void {
  db.withTransactionSync(() => {
    db.execSync(`
      ALTER TABLE transactions RENAME TO _old_transactions;
      ALTER TABLE categories RENAME TO _old_categories;
      ALTER TABLE loans RENAME TO _old_loans;
      ALTER TABLE loan_payments RENAME TO _old_loan_payments;
      ALTER TABLE budgets RENAME TO _old_budgets;
    `);

    createDataTables();

    const stamp = nowIso();

    // Loans first, so payments can be re-pointed to the new loan ids.
    const loanIdMap = new Map<number, string>();
    for (const l of db.getAllSync<any>('SELECT * FROM _old_loans')) {
      const id = newId();
      loanIdMap.set(l.id, id);
      db.runSync(
        `INSERT INTO loans (id, user_id, direction, person, amount, note, day, created_at, updated_at)
         VALUES (?, '', ?, ?, ?, ?, ?, ?, ?)`,
        id, l.direction, l.person, l.amount, l.note ?? '', l.day, l.created_at, stamp
      );
    }

    for (const p of db.getAllSync<any>('SELECT * FROM _old_loan_payments')) {
      const loanId = loanIdMap.get(p.loan_id);
      if (!loanId) continue; // orphaned payment; drop it
      db.runSync(
        `INSERT INTO loan_payments (id, user_id, loan_id, amount, day, created_at, updated_at)
         VALUES (?, '', ?, ?, ?, ?, ?)`,
        newId(), loanId, p.amount, p.day, p.created_at, stamp
      );
    }

    for (const t of db.getAllSync<any>('SELECT * FROM _old_transactions')) {
      db.runSync(
        `INSERT INTO transactions (id, user_id, type, amount, category, note, day, created_at, updated_at)
         VALUES (?, '', ?, ?, ?, ?, ?, ?, ?)`,
        newId(), t.type, t.amount, t.category, t.note ?? '', t.day, t.created_at, stamp
      );
    }

    for (const c of db.getAllSync<any>('SELECT * FROM _old_categories')) {
      db.runSync(
        `INSERT INTO categories (id, user_id, name, emoji, type, is_preset, sort, updated_at)
         VALUES (?, '', ?, ?, ?, ?, ?, ?)`,
        newId(), c.name, c.emoji, c.type, c.is_preset, c.sort, stamp
      );
    }

    for (const b of db.getAllSync<any>('SELECT * FROM _old_budgets')) {
      db.runSync(
        `INSERT INTO budgets (id, user_id, category, amount, updated_at)
         VALUES (?, '', ?, ?, ?)`,
        newId(), b.category, b.amount, stamp
      );
    }

    db.execSync(`
      DROP TABLE _old_transactions;
      DROP TABLE _old_categories;
      DROP TABLE _old_loans;
      DROP TABLE _old_loan_payments;
      DROP TABLE _old_budgets;
    `);
  });
}

function hasColumn(table: string, column: string): boolean {
  const cols = db.getAllSync<{ name: string }>(`PRAGMA table_info(${table})`);
  return cols.some((c) => c.name === column);
}

/** Bring an old integer-schema database up to the full v3 shape before converting. */
function ensureLegacyV3Shape(version: number): void {
  if (version < 2) {
    db.execSync(`
      CREATE TABLE IF NOT EXISTS loans (
        id INTEGER PRIMARY KEY NOT NULL, direction TEXT NOT NULL, person TEXT NOT NULL,
        amount REAL NOT NULL, note TEXT NOT NULL DEFAULT '', day TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS loan_payments (
        id INTEGER PRIMARY KEY NOT NULL, loan_id INTEGER NOT NULL, amount REAL NOT NULL,
        day TEXT NOT NULL, created_at TEXT NOT NULL
      );
    `);
  }
  if (version < 3) {
    db.execSync(`
      CREATE TABLE IF NOT EXISTS budgets (
        id INTEGER PRIMARY KEY NOT NULL, category TEXT NOT NULL DEFAULT '', amount REAL NOT NULL, UNIQUE (category)
      );
    `);
  }
}

/** Create tables / run migrations. Idempotent; runs once per schema version. */
export function migrate(): void {
  createMetaTables();

  const row = db.getFirstSync<{ user_version: number }>('PRAGMA user_version');
  let version = row?.user_version ?? 0;

  if (version >= DATABASE_VERSION) return;

  db.execSync(`PRAGMA journal_mode = 'wal'`);

  if (version === 0) {
    // Fresh install → create the current schema directly. Preset categories are
    // NOT seeded here; they're seeded into a brand-new account on sign-up.
    createDataTables();
    version = 18;
  } else {
    if (version < 4) {
      // Existing pre-sync database (integer ids) → migrate its data to the
      // UUID + user_id schema. createDataTables() already includes receipt_path.
      ensureLegacyV3Shape(version);
      convertLegacyToV4();
      version = 4;
    }
    if (version === 4) {
      // v4 databases created before receipts existed need the column added.
      if (!hasColumn('transactions', 'receipt_path')) {
        db.execSync('ALTER TABLE transactions ADD COLUMN receipt_path TEXT');
      }
      version = 5;
    }
    if (version === 5) {
      // Introduce the people ledger and fold existing loans into it.
      createLedgerTable();
      migrateLoansToLedger();
      version = 6;
    }
    if (version === 6) {
      // Introduce per-person pin / archive flags. Nothing to backfill — no
      // flags means "not pinned, not archived", which is the old behaviour.
      createPersonFlagsTable();
      version = 7;
    }
    if (version === 7) {
      // Introduce shared books. Empty until the user creates or joins one, so
      // again there's nothing to backfill.
      createSharedTables();
      version = 8;
    }
    if (version === 8) {
      // Introduce the shared-book chat. An empty thread and no read marker is
      // exactly what a book that has never been chatted in looks like, so
      // there is nothing to backfill here either.
      createChatTables();
      version = 9;
    }
    if (version === 9) {
      // Delivery receipts and retracted-message tombstones. Existing messages
      // stand (no deleted_at) and existing read markers start undelivered,
      // which the next pull corrects on its own.
      addChatColumns();
      version = 10;
    }
    if (version === 10) {
      // Replies. Every message already in the thread answers nothing in
      // particular, which is exactly what a null reply_to means — so the
      // column is added and nothing is backfilled.
      addChatColumns();
      version = 11;
    }
    if (version === 11) {
      // Reactions and disappearing messages. An empty reactions table and a
      // zero expiry are what every existing book already means, so again
      // there is nothing to backfill — just the columns and the new table.
      addChatColumns();
      version = 12;
    }
    if (version === 12) {
      // Edits, a pinned message, and vanishing sessions. Null, null and ''
      // are what every message and book already means, so nothing is
      // backfilled here either.
      addChatColumns();
      version = 13;
    }
    if (version === 13) {
      // A due date and a phone number per person. No date and no number is
      // what every person already means, so again nothing is backfilled.
      addPersonFlagColumns();
      version = 14;
    }
    if (version === 14) {
      // Hand-arranged entry order. Every existing row stays at 0, which the
      // statement queries read as "newest first" — so nothing moves.
      addEntryOrderColumns();
      version = 15;
    }
    if (version === 15) {
      // Balance reminders as a kind of message. Every existing message is
      // ordinary chat, which is what a null kind means — nothing to backfill.
      addChatColumns();
      version = 16;
    }
    if (version === 16) {
      // The 24-hour lock, the activity log and approval requests. Nothing to
      // backfill here: the log starts empty by design, and every entry's
      // posted_at comes down from the server (sync/shared.ts re-fetches the
      // entries once so rows pulled before this update get theirs).
      addEntrySafetyTables();
      version = 17;
    }
    if (version === 17) {
      // What the member who joined a book may do. Null means read and write,
      // which is what every existing book already allows; sync/shared.ts
      // re-fetches the books once to pick up any that are already read only.
      if (!hasColumn('shared_books', 'member_access')) {
        db.execSync('ALTER TABLE shared_books ADD COLUMN member_access TEXT');
      }
      version = 18;
    }
  }

  db.execSync(`PRAGMA user_version = ${DATABASE_VERSION}`);
}

// --- Outbox -----------------------------------------------------------------

/** Queue a change for the next push. Only the latest op per row is kept. */
function enqueue(table: AnyTable, id: string, op: 'upsert' | 'delete', updatedAt: string): void {
  db.runSync('DELETE FROM sync_outbox WHERE table_name = ? AND row_id = ?', table, id);
  db.runSync(
    'INSERT INTO sync_outbox (table_name, row_id, op, updated_at) VALUES (?, ?, ?, ?)',
    table, id, op, updatedAt
  );
}

// --- Transactions -----------------------------------------------------------

export type TransactionInput = {
  type: EntryType;
  amount: number;
  category: string;
  note?: string;
  day?: string; // defaults to today
};

export function addTransaction(input: TransactionInput): string {
  const id = newId();
  const updatedAt = nowIso();
  db.runSync(
    `INSERT INTO transactions (id, user_id, type, amount, category, note, day, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, currentUserId ?? '', input.type, input.amount, input.category,
    input.note ?? '', input.day ?? todayKey(), updatedAt, updatedAt
  );
  enqueue('transactions', id, 'upsert', updatedAt);
  return id;
}

export function updateTransaction(id: string, input: TransactionInput): void {
  const updatedAt = nowIso();
  db.runSync(
    'UPDATE transactions SET type = ?, amount = ?, category = ?, note = ?, day = ?, updated_at = ? WHERE id = ?',
    input.type, input.amount, input.category, input.note ?? '', input.day ?? todayKey(), updatedAt, id
  );
  enqueue('transactions', id, 'upsert', updatedAt);
}

export function deleteTransaction(id: string): void {
  db.runSync('DELETE FROM transactions WHERE id = ?', id);
  enqueue('transactions', id, 'delete', nowIso());
}

/** Reinsert a deleted transaction for the temporary Undo action. */
export function restoreTransaction(entry: Transaction): void {
  const updatedAt = nowIso();
  db.runSync(
    `INSERT OR REPLACE INTO transactions
       (id, user_id, type, amount, category, note, day, created_at, receipt_path, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    entry.id, currentUserId ?? '', entry.type, entry.amount, entry.category, entry.note,
    entry.day, entry.created_at, entry.receipt_path, updatedAt
  );
  enqueue('transactions', entry.id, 'upsert', updatedAt);
  notifyDbChanged();
}

/** Attach (or clear, with null) the Supabase Storage path of a receipt image. */
export function setTransactionReceipt(id: string, path: string | null): void {
  const updatedAt = nowIso();
  db.runSync('UPDATE transactions SET receipt_path = ?, updated_at = ? WHERE id = ?', path, updatedAt, id);
  enqueue('transactions', id, 'upsert', updatedAt);
}

export function getTransaction(id: string): Transaction | null {
  return db.getFirstSync<Transaction>('SELECT * FROM transactions WHERE id = ?', id);
}

/** Entries for a single day, newest first. */
export function getTransactionsByDay(day: string): Transaction[] {
  return db.getAllSync<Transaction>(
    'SELECT * FROM transactions WHERE day = ? ORDER BY created_at DESC',
    day
  );
}

/** Every entry, newest day first (for the History screen). */
export function getAllTransactions(): Transaction[] {
  return db.getAllSync<Transaction>(
    'SELECT * FROM transactions ORDER BY day DESC, created_at DESC'
  );
}

/** The latest few entries of any date, newest first (for the dashboard). */
export function getRecentTransactions(limit: number): Transaction[] {
  return db.getAllSync<Transaction>(
    'SELECT * FROM transactions ORDER BY day DESC, created_at DESC LIMIT ?',
    limit
  );
}

/** Entries within an inclusive day-key range, newest day first (for export). */
export function getTransactionsInRange(startDay: string, endDay: string): Transaction[] {
  return db.getAllSync<Transaction>(
    'SELECT * FROM transactions WHERE day BETWEEN ? AND ? ORDER BY day DESC, created_at DESC',
    startDay,
    endDay
  );
}

// --- Aggregates -------------------------------------------------------------

/** In/out/net totals for an inclusive day-key range. */
export function getTotals(startDay: string, endDay: string): Totals {
  const row = db.getFirstSync<{ income: number; expense: number }>(
    `SELECT
       COALESCE(SUM(CASE WHEN type = 'in'  THEN amount END), 0) AS income,
       COALESCE(SUM(CASE WHEN type = 'out' THEN amount END), 0) AS expense
     FROM transactions
     WHERE day BETWEEN ? AND ?`,
    startDay,
    endDay
  );
  const income = row?.income ?? 0;
  const expense = row?.expense ?? 0;
  return { income, expense, net: income - expense };
}

/** Per-category totals for one direction (in/out) within a range. */
export function getCategoryBreakdown(
  startDay: string,
  endDay: string,
  type: EntryType
): CategorySlice[] {
  return db.getAllSync<CategorySlice>(
    `SELECT category, SUM(amount) AS total, COUNT(*) AS count
     FROM transactions
     WHERE type = ? AND day BETWEEN ? AND ?
     GROUP BY category
     ORDER BY total DESC`,
    type,
    startDay,
    endDay
  );
}

/** Headline stats for an inclusive day-key range (for the advanced report). */
export type ReportStats = {
  income: number;
  expense: number;
  net: number;
  count: number;
  spendDays: number; // distinct days that had spending
  avgPerDay: number; // expense / spendDays
};

export function getReportStats(startDay: string, endDay: string): ReportStats {
  const row = db.getFirstSync<{ income: number; expense: number; count: number; spendDays: number }>(
    `SELECT
       COALESCE(SUM(CASE WHEN type = 'in'  THEN amount END), 0) AS income,
       COALESCE(SUM(CASE WHEN type = 'out' THEN amount END), 0) AS expense,
       COUNT(*) AS count,
       COUNT(DISTINCT CASE WHEN type = 'out' THEN day END) AS spendDays
     FROM transactions
     WHERE day BETWEEN ? AND ?`,
    startDay,
    endDay
  );
  const income = row?.income ?? 0;
  const expense = row?.expense ?? 0;
  const spendDays = row?.spendDays ?? 0;
  return {
    income,
    expense,
    net: income - expense,
    count: row?.count ?? 0,
    spendDays,
    avgPerDay: spendDays > 0 ? expense / spendDays : 0,
  };
}

/** In/out per calendar month within a range (for the trend chart). */
export type MonthTotal = { month: string; income: number; expense: number };

export function getMonthlyTotals(startDay: string, endDay: string): MonthTotal[] {
  return db.getAllSync<MonthTotal>(
    `SELECT substr(day, 1, 7) AS month,
       COALESCE(SUM(CASE WHEN type = 'in'  THEN amount END), 0) AS income,
       COALESCE(SUM(CASE WHEN type = 'out' THEN amount END), 0) AS expense
     FROM transactions
     WHERE day BETWEEN ? AND ?
     GROUP BY month
     ORDER BY month ASC`,
    startDay,
    endDay
  );
}

/** The largest entries of one direction in a range (biggest expenses/incomes). */
export function getTopTransactions(
  startDay: string,
  endDay: string,
  type: EntryType,
  limit: number
): Transaction[] {
  return db.getAllSync<Transaction>(
    'SELECT * FROM transactions WHERE type = ? AND day BETWEEN ? AND ? ORDER BY amount DESC LIMIT ?',
    type,
    startDay,
    endDay,
    limit
  );
}

/** Per-day in/out within a range, with empty days filled as zero. */
export function getDailyTotals(startDay: string, endDay: string): DayTotal[] {
  const rows = db.getAllSync<{ day: string; income: number; expense: number }>(
    `SELECT day,
       COALESCE(SUM(CASE WHEN type = 'in'  THEN amount END), 0) AS income,
       COALESCE(SUM(CASE WHEN type = 'out' THEN amount END), 0) AS expense
     FROM transactions
     WHERE day BETWEEN ? AND ?
     GROUP BY day`,
    startDay,
    endDay
  );
  return rows;
}

// --- Categories -------------------------------------------------------------

export function getCategories(type?: EntryType): Category[] {
  if (type) {
    return db.getAllSync<Category>(
      'SELECT * FROM categories WHERE type = ? ORDER BY sort ASC, name ASC',
      type
    );
  }
  return db.getAllSync<Category>('SELECT * FROM categories ORDER BY sort ASC, name ASC');
}

export function hasAnyCategories(): boolean {
  const row = db.getFirstSync<{ n: number }>('SELECT COUNT(*) AS n FROM categories');
  return (row?.n ?? 0) > 0;
}

/**
 * Add a custom category (or return the existing one with the same name+type).
 * Returns the category name so callers can select it immediately.
 */
export function addCategory(name: string, emoji: string, type: EntryType): string {
  const trimmed = name.trim();
  const existing = db.getFirstSync<{ id: string }>(
    'SELECT id FROM categories WHERE name = ? AND type = ?',
    trimmed, type
  );
  if (existing) return trimmed;

  const id = newId();
  const updatedAt = nowIso();
  db.runSync(
    `INSERT INTO categories (id, user_id, name, emoji, type, is_preset, sort, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, 999, ?)`,
    id, currentUserId ?? '', trimmed, emoji, type, updatedAt
  );
  enqueue('categories', id, 'upsert', updatedAt);
  return trimmed;
}

/** Change a category's icon. Presets can be re-iconed too. */
export function updateCategoryEmoji(id: string, emoji: string): void {
  const updatedAt = nowIso();
  db.runSync(
    'UPDATE categories SET emoji = ?, updated_at = ? WHERE id = ?',
    emoji, updatedAt, id
  );
  enqueue('categories', id, 'upsert', updatedAt);
}

/**
 * Rename a category, carrying its entries and budget across with it.
 *
 * Entries and budgets reference a category by *name*, not id, so the rename has
 * to cascade or the history would detach from the category it belongs to.
 * Returns 'duplicate' if another category of the same type already owns the
 * name, so callers can tell the user instead of silently doing nothing.
 */
export function renameCategory(id: string, name: string): 'ok' | 'empty' | 'duplicate' {
  const trimmed = name.trim();
  if (!trimmed) return 'empty';

  const cat = db.getFirstSync<Category>('SELECT * FROM categories WHERE id = ?', id);
  if (!cat) return 'empty';
  if (cat.name === trimmed) return 'ok';

  const clash = db.getFirstSync<{ id: string }>(
    'SELECT id FROM categories WHERE name = ? AND type = ? AND id <> ?',
    trimmed, cat.type, id
  );
  if (clash) return 'duplicate';

  const updatedAt = nowIso();
  db.withTransactionSync(() => {
    db.runSync(
      'UPDATE categories SET name = ?, updated_at = ? WHERE id = ?',
      trimmed, updatedAt, id
    );
    enqueue('categories', id, 'upsert', updatedAt);

    // Entries of the same direction that carried the old name.
    const moved = db.getAllSync<{ id: string }>(
      'SELECT id FROM transactions WHERE category = ? AND type = ?',
      cat.name, cat.type
    );
    db.runSync(
      'UPDATE transactions SET category = ?, updated_at = ? WHERE category = ? AND type = ?',
      trimmed, updatedAt, cat.name, cat.type
    );
    for (const row of moved) enqueue('transactions', row.id, 'upsert', updatedAt);

    // Budgets cap spending only, and hold one row per category name.
    if (cat.type === 'out') {
      const old = db.getFirstSync<{ id: string }>(
        'SELECT id FROM budgets WHERE category = ?',
        cat.name
      );
      if (old) {
        const taken = db.getFirstSync<{ id: string }>(
          'SELECT id FROM budgets WHERE category = ?',
          trimmed
        );
        if (taken) {
          // A stray budget already sits under the new name; keep it and drop
          // the old row rather than trip the UNIQUE (category) constraint.
          db.runSync('DELETE FROM budgets WHERE id = ?', old.id);
          enqueue('budgets', old.id, 'delete', updatedAt);
        } else {
          db.runSync(
            'UPDATE budgets SET category = ?, updated_at = ? WHERE id = ?',
            trimmed, updatedAt, old.id
          );
          enqueue('budgets', old.id, 'upsert', updatedAt);
        }
      }
    }
  });
  return 'ok';
}

// --- Loans ------------------------------------------------------------------
// A loan's status is derived from its repayments: it is settled once the
// recorded repayments cover the full amount. "Mark as settled" simply records
// the remaining balance as a repayment, so payments stay the single source of
// truth (and deleting one reopens the loan).

/** What's still unpaid on a loan (never negative). */
export function loanRemaining(loan: Pick<Loan, 'amount' | 'repaid'>): number {
  return Math.max(0, loan.amount - loan.repaid);
}

/** Fully repaid (with a small tolerance for floating-point cents). */
export function isLoanSettled(loan: Pick<Loan, 'amount' | 'repaid'>): boolean {
  return loan.repaid >= loan.amount - 0.005;
}

export type LoanInput = {
  direction: LoanDirection;
  person: string;
  amount: number;
  note?: string;
  day?: string; // defaults to today
};

export function addLoan(input: LoanInput): string {
  const id = newId();
  const updatedAt = nowIso();
  db.runSync(
    `INSERT INTO loans (id, user_id, direction, person, amount, note, day, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, currentUserId ?? '', input.direction, input.person.trim(), input.amount,
    input.note ?? '', input.day ?? todayKey(), updatedAt, updatedAt
  );
  enqueue('loans', id, 'upsert', updatedAt);
  return id;
}

export function updateLoan(id: string, input: LoanInput): void {
  const updatedAt = nowIso();
  db.runSync(
    'UPDATE loans SET direction = ?, person = ?, amount = ?, note = ?, day = ?, updated_at = ? WHERE id = ?',
    input.direction, input.person.trim(), input.amount, input.note ?? '', input.day ?? todayKey(), updatedAt, id
  );
  enqueue('loans', id, 'upsert', updatedAt);
}

/** Removes the loan and its repayment history. */
export function deleteLoan(id: string): void {
  const payments = db.getAllSync<{ id: string }>(
    'SELECT id FROM loan_payments WHERE loan_id = ?',
    id
  );
  db.runSync('DELETE FROM loan_payments WHERE loan_id = ?', id);
  db.runSync('DELETE FROM loans WHERE id = ?', id);
  const stamp = nowIso();
  for (const p of payments) enqueue('loan_payments', p.id, 'delete', stamp);
  enqueue('loans', id, 'delete', stamp);
}

export function getLoan(id: string): Loan | null {
  return db.getFirstSync<Loan>(
    `SELECT l.*, COALESCE(SUM(p.amount), 0) AS repaid
     FROM loans l
     LEFT JOIN loan_payments p ON p.loan_id = l.id
     WHERE l.id = ?
     GROUP BY l.id`,
    id
  );
}

/** All loans with their repaid totals: open first, then newest first. */
export function getLoans(): Loan[] {
  return db.getAllSync<Loan>(
    `SELECT l.*, COALESCE(SUM(p.amount), 0) AS repaid
     FROM loans l
     LEFT JOIN loan_payments p ON p.loan_id = l.id
     GROUP BY l.id
     ORDER BY (COALESCE(SUM(p.amount), 0) >= l.amount) ASC, l.day DESC, l.created_at DESC`
  );
}

export function addLoanPayment(loanId: string, amount: number, day?: string): string {
  const id = newId();
  const updatedAt = nowIso();
  db.runSync(
    `INSERT INTO loan_payments (id, user_id, loan_id, amount, day, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id, currentUserId ?? '', loanId, amount, day ?? todayKey(), updatedAt, updatedAt
  );
  enqueue('loan_payments', id, 'upsert', updatedAt);
  return id;
}

export function deleteLoanPayment(id: string): void {
  db.runSync('DELETE FROM loan_payments WHERE id = ?', id);
  enqueue('loan_payments', id, 'delete', nowIso());
}

/** Repayments for one loan, newest first. */
export function getLoanPayments(loanId: string): LoanPayment[] {
  return db.getAllSync<LoanPayment>(
    'SELECT * FROM loan_payments WHERE loan_id = ? ORDER BY day DESC, created_at DESC',
    loanId
  );
}

/** Outstanding totals across open loans, per direction. */
export function getLoanTotals(): LoanTotals {
  const row = db.getFirstSync<{ owedToMe: number; iOwe: number }>(
    `SELECT
       COALESCE(SUM(CASE WHEN direction = 'given' THEN remaining END), 0) AS owedToMe,
       COALESCE(SUM(CASE WHEN direction = 'taken' THEN remaining END), 0) AS iOwe
     FROM (
       SELECT l.direction,
              MAX(l.amount - COALESCE(
                (SELECT SUM(p.amount) FROM loan_payments p WHERE p.loan_id = l.id), 0
              ), 0) AS remaining
       FROM loans l
     )`
  );
  return { owedToMe: row?.owedToMe ?? 0, iOwe: row?.iOwe ?? 0 };
}

// --- Budgets ----------------------------------------------------------------
// Budgets are monthly limits on spending ('out' entries only). One row per
// category, plus an optional overall row (category = OVERALL_BUDGET).

/** Set a monthly limit; zero or less removes it. */
export function setBudget(category: string, amount: number): void {
  const existing = db.getFirstSync<{ id: string }>(
    'SELECT id FROM budgets WHERE category = ?',
    category
  );

  if (amount <= 0) {
    if (existing) {
      db.runSync('DELETE FROM budgets WHERE id = ?', existing.id);
      enqueue('budgets', existing.id, 'delete', nowIso());
    }
    return;
  }

  const updatedAt = nowIso();
  if (existing) {
    db.runSync('UPDATE budgets SET amount = ?, updated_at = ? WHERE id = ?', amount, updatedAt, existing.id);
    enqueue('budgets', existing.id, 'upsert', updatedAt);
  } else {
    const id = newId();
    db.runSync(
      'INSERT INTO budgets (id, user_id, category, amount, updated_at) VALUES (?, ?, ?, ?, ?)',
      id, currentUserId ?? '', category, amount, updatedAt
    );
    enqueue('budgets', id, 'upsert', updatedAt);
  }
}

/** All budgets: overall first, then categories alphabetically. */
export function getBudgets(): Budget[] {
  return db.getAllSync<Budget>(
    "SELECT * FROM budgets ORDER BY (category = '') DESC, category ASC"
  );
}

/** Each budget with its spend in the given range (usually one month). */
export function getBudgetProgress(startDay: string, endDay: string): BudgetProgress[] {
  return db.getAllSync<BudgetProgress>(
    `SELECT b.category, b.amount AS budget,
       COALESCE((
         SELECT SUM(t.amount) FROM transactions t
         WHERE t.type = 'out' AND t.day BETWEEN ? AND ?
           AND (b.category = '' OR t.category = b.category)
       ), 0) AS spent
     FROM budgets b
     ORDER BY (b.category = '') DESC, b.category ASC`,
    startDay,
    endDay
  );
}

/** Danger zone: wipe all entries (categories are kept). */
export function clearAllTransactions(): void {
  const ids = db.getAllSync<{ id: string }>('SELECT id FROM transactions');
  db.execSync('DELETE FROM transactions');
  const stamp = nowIso();
  for (const t of ids) enqueue('transactions', t.id, 'delete', stamp);
}

// --- People ledger ----------------------------------------------------------

export type LedgerInput = {
  person: string;
  direction: LedgerDirection;
  amount: number;
  note?: string;
  day?: string; // defaults to today
};

export function addLedgerEntry(input: LedgerInput): string {
  const id = newId();
  const updatedAt = nowIso();
  db.runSync(
    `INSERT INTO ledger_entries (id, user_id, person, direction, amount, note, day, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, currentUserId ?? '', input.person.trim(), input.direction, input.amount,
    input.note ?? '', input.day ?? todayKey(), updatedAt, updatedAt
  );
  enqueue('ledger_entries', id, 'upsert', updatedAt);
  return id;
}

export function updateLedgerEntry(id: string, input: LedgerInput): void {
  const updatedAt = nowIso();
  db.runSync(
    'UPDATE ledger_entries SET person = ?, direction = ?, amount = ?, note = ?, day = ?, updated_at = ? WHERE id = ?',
    input.person.trim(), input.direction, input.amount, input.note ?? '', input.day ?? todayKey(), updatedAt, id
  );
  enqueue('ledger_entries', id, 'upsert', updatedAt);
}

export function deleteLedgerEntry(id: string): void {
  db.runSync('DELETE FROM ledger_entries WHERE id = ?', id);
  enqueue('ledger_entries', id, 'delete', nowIso());
}

/** Reinsert a deleted ledger row for the temporary Undo action. */
export function restoreLedgerEntry(entry: LedgerEntry): void {
  const updatedAt = nowIso();
  db.runSync(
    `INSERT OR REPLACE INTO ledger_entries
       (id, user_id, person, direction, amount, note, day, created_at, sort, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    entry.id, currentUserId ?? '', entry.person, entry.direction, entry.amount,
    entry.note, entry.day, entry.created_at, entry.sort ?? 0, updatedAt
  );
  enqueue('ledger_entries', entry.id, 'upsert', updatedAt);
  notifyDbChanged();
}

export function getLedgerEntry(id: string): LedgerEntry | null {
  return db.getFirstSync<LedgerEntry>('SELECT * FROM ledger_entries WHERE id = ?', id);
}

// --- Person flags (pin / archive) -------------------------------------------
// A person has no row of their own — they exist because their name appears in
// `ledger_entries`. `person_flags` hangs the extra per-person state off that
// name, with an id derived from the name so every device agrees on the row.

/**
 * Shared books get their pin / archive flags from `person_flags` too, under a
 * reserved key. A book isn't a person, but the flags are the same idea — your
 * own view of a row — and reusing the table means they sync to your other
 * devices for free instead of needing another table and another migration.
 *
 * The prefix can't collide with a real name: `createPerson` and `renamePerson`
 * both reject it, and `getPeople` / `findPerson` filter it out.
 */
export const BOOK_FLAG_PREFIX = '#book:';

export const bookFlagKey = (bookId: string): string => `${BOOK_FLAG_PREFIX}${bookId}`;

/**
 * The stable row id for a person's flags. Derived rather than random so two
 * devices on the same account agree on the row instead of each making their own.
 *
 * The account id is part of it, and has to be. `person_flags.id` is the primary
 * key of a table every account shares, so keying it on the name alone meant
 * "Ali" was the SAME row for everybody: the first account to save flags for an
 * Ali owned that id, and every other account's upsert hit their row and was
 * refused by row-level security (42501). Names collide constantly — that made
 * flags unsyncable for anyone with a common name in their list, and because a
 * rejected row used to stall the whole outbox, it stopped all syncing.
 */
function personFlagId(person: string, userId: string): string {
  return `PF-${userId}-${person.trim()}`;
}

/** Write one or both flags for a person, creating the row on first use. */
function setPersonFlags(person: string, patch: Partial<PersonFlags>): void {
  const name = person.trim();
  if (!name) return;

  const id = personFlagId(name, currentUserId ?? '');
  const updatedAt = nowIso();
  const current = getPersonFlags(name);
  const pinned = (patch.pinned ?? current.pinned) ? 1 : 0;
  const archived = (patch.archived ?? current.archived) ? 1 : 0;
  const dueDay = patch.dueDay ?? current.dueDay;
  const phone = patch.phone ?? current.phone;

  // Clear any stray row for the same person under a different id, so the
  // UNIQUE (person) constraint can never block the upsert below. Queue the
  // removal too, otherwise the next pull would just bring the stray back.
  const strays = db.getAllSync<{ id: string }>(
    'SELECT id FROM person_flags WHERE person = ? AND id <> ?',
    name, id
  );
  for (const stray of strays) {
    db.runSync('DELETE FROM person_flags WHERE id = ?', stray.id);
    enqueue('person_flags', stray.id, 'delete', updatedAt);
  }
  db.runSync(
    `INSERT INTO person_flags
       (id, user_id, person, pinned, archived, due_day, phone, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       pinned = excluded.pinned,
       archived = excluded.archived,
       due_day = excluded.due_day,
       phone = excluded.phone,
       updated_at = excluded.updated_at`,
    id, currentUserId ?? '', name, pinned, archived, dueDay, phone, updatedAt
  );
  enqueue('person_flags', id, 'upsert', updatedAt);
}

/**
 * Move any flags row still using the old, account-less id onto the new scheme.
 *
 * Runs on sign-in rather than in migrate(), because the id now depends on the
 * account and migrations run at import time, before anyone has signed in. The
 * old id is queued for deletion as well — scoped to this account, so if the row
 * on the server actually belongs to somebody else the delete simply matches
 * nothing instead of touching their data.
 */
export function migratePersonFlagIds(userId: string): void {
  if (!userId) return;

  const rows = db.getAllSync<{ id: string; person: string }>(
    'SELECT id, person FROM person_flags'
  );
  const stamp = nowIso();
  let moved = 0;

  db.withTransactionSync(() => {
    for (const row of rows) {
      const wanted = personFlagId(row.person, userId);
      if (row.id === wanted) continue;

      db.runSync(
        'UPDATE person_flags SET id = ?, user_id = ?, updated_at = ? WHERE id = ?',
        wanted, userId, stamp, row.id
      );
      enqueue('person_flags', row.id, 'delete', stamp);
      enqueue('person_flags', wanted, 'upsert', stamp);
      moved++;
    }
  });

  if (moved > 0) notifyDbChanged();
}

/** Keep a person at the top of the people list (or stop doing so). */
export function setPersonPinned(person: string, pinned: boolean): void {
  setPersonFlags(person, { pinned });
}

/**
 * Hide a person from the main list. Archiving never deletes anything — their
 * entries and balance are untouched, they just move to the Archived view. A
 * person is also unpinned when archived, since the two make no sense together.
 */
export function setPersonArchived(person: string, archived: boolean): void {
  setPersonFlags(person, archived ? { archived: true, pinned: false } : { archived: false });
}

/** A person's current flags. Missing row = not pinned, not archived, no date. */
export function getPersonFlags(person: string): PersonFlags {
  const row = db.getFirstSync<{
    pinned: number;
    archived: number;
    due_day: string;
    phone: string;
  }>('SELECT pinned, archived, due_day, phone FROM person_flags WHERE person = ?', person.trim());
  return {
    pinned: !!row?.pinned,
    archived: !!row?.archived,
    dueDay: row?.due_day ?? '',
    phone: row?.phone ?? '',
  };
}

/**
 * When this balance is expected back. Pass '' to drop the date.
 *
 * Cleared automatically when a balance settles — see `settlePerson` callers —
 * because a date on a balance of zero is a promise about nothing.
 */
export function setPersonDue(person: string, day: string): void {
  setPersonFlags(person, { dueDay: day });
}

/** The number to reach them on, or '' to forget it. */
export function setPersonPhone(person: string, phone: string): void {
  setPersonFlags(person, { phone: phone.trim() });
}

/**
 * Fold one person into another: same human, two spellings.
 *
 * Every entry moves, so the balance that comes out is the sum of both — which
 * is the whole point, and why this is not the same as renaming. The flags of
 * the person being KEPT win, except for a due date, where the earlier of the
 * two is the honest answer: the soonest thing either name was expecting.
 */
export function mergePeople(from: string, into: string): void {
  const source = from.trim();
  const target = into.trim();
  if (!source || !target || source === target) return;

  const sourceFlags = getPersonFlags(source);
  const targetFlags = getPersonFlags(target);
  const updatedAt = nowIso();

  db.withTransactionSync(() => {
    const moved = db.getAllSync<{ id: string }>(
      'SELECT id FROM ledger_entries WHERE person = ?',
      source
    );
    db.runSync(
      'UPDATE ledger_entries SET person = ?, updated_at = ? WHERE person = ?',
      target, updatedAt, source
    );
    for (const row of moved) enqueue('ledger_entries', row.id, 'upsert', updatedAt);

    dropPersonFlags(source, updatedAt);
    setPersonFlags(target, {
      pinned: targetFlags.pinned || sourceFlags.pinned,
      archived: targetFlags.archived && sourceFlags.archived,
      dueDay: [targetFlags.dueDay, sourceFlags.dueDay].filter(Boolean).sort()[0] ?? '',
      phone: targetFlags.phone || sourceFlags.phone,
    });
  });
  notifyDbChanged();
}

/** Wipe every flags row for a name, remembering the deletes for the server. */
function dropPersonFlags(person: string, updatedAt: string): void {
  const rows = db.getAllSync<{ id: string }>(
    'SELECT id FROM person_flags WHERE person = ?',
    person
  );
  for (const row of rows) {
    db.runSync('DELETE FROM person_flags WHERE id = ?', row.id);
    enqueue('person_flags', row.id, 'delete', updatedAt);
  }
}

// --- People CRUD ------------------------------------------------------------
// A person is still just a name, so these work on the name across both tables:
// their entries in `ledger_entries` and their flags row in `person_flags`.

/**
 * The stored spelling of a name, ignoring case, or null if nobody goes by it.
 * Use this before creating or renaming so "Ali" and "ali" can't become two
 * people whose balances each tell half the story.
 */
export function findPerson(person: string): string | null {
  const name = person.trim();
  if (!name) return null;
  const row = db.getFirstSync<{ person: string }>(
    `SELECT person FROM (
       SELECT person FROM ledger_entries
       UNION
       SELECT person FROM person_flags WHERE person NOT LIKE '#book:%'
     ) WHERE person = ? COLLATE NOCASE
     LIMIT 1`,
    name
  );
  return row?.person ?? null;
}

/**
 * Put a name on the people list before any money changes hands. Backed by a
 * `person_flags` row, which is what makes an entry-less person exist at all.
 *
 * Throws if the name is blank or already taken, so the caller can show why.
 */
export function createPerson(person: string): string {
  const name = person.trim();
  if (!name) throw new Error('Enter a name.');
  if (name.startsWith(BOOK_FLAG_PREFIX)) throw new Error('That name isn’t allowed.');

  const existing = findPerson(name);
  if (existing) throw new Error(`${existing} is already on your list.`);

  setPersonFlags(name, {});
  notifyDbChanged();
  return name;
}

/**
 * Rename a person everywhere at once: every entry of theirs plus their flags.
 * Changing only the capitalisation is fine; taking someone else's name is not,
 * since that would silently merge two accounts into one.
 */
export function renamePerson(from: string, to: string): string {
  const oldName = from.trim();
  const newName = to.trim();
  if (!newName) throw new Error('Enter a name.');
  if (newName.startsWith(BOOK_FLAG_PREFIX)) throw new Error('That name isn’t allowed.');
  if (!oldName || oldName === newName) return newName;

  const clash = findPerson(newName);
  if (clash && clash.toLowerCase() !== oldName.toLowerCase()) {
    throw new Error(`${clash} is already on your list.`);
  }

  const flags = getPersonFlags(oldName);
  const updatedAt = nowIso();
  db.withTransactionSync(() => {
    const moved = db.getAllSync<{ id: string }>(
      'SELECT id FROM ledger_entries WHERE person = ?',
      oldName
    );
    db.runSync(
      'UPDATE ledger_entries SET person = ?, updated_at = ? WHERE person = ?',
      newName, updatedAt, oldName
    );
    for (const row of moved) enqueue('ledger_entries', row.id, 'upsert', updatedAt);

    // The flags id is derived from the name, so the row is replaced rather
    // than edited — otherwise the old id would linger and drag the old name
    // back on the next pull.
    dropPersonFlags(oldName, updatedAt);
    setPersonFlags(newName, flags);
  });
  notifyDbChanged();
  return newName;
}

/**
 * Remove a person and every entry of theirs, on this device and the server.
 * There is no undo — an outstanding balance just disappears — so callers are
 * expected to warn first (see the people screen).
 */
export function deletePerson(person: string): void {
  const name = person.trim();
  if (!name) return;

  const updatedAt = nowIso();
  db.withTransactionSync(() => {
    const entries = db.getAllSync<{ id: string }>(
      'SELECT id FROM ledger_entries WHERE person = ?',
      name
    );
    db.runSync('DELETE FROM ledger_entries WHERE person = ?', name);
    for (const entry of entries) enqueue('ledger_entries', entry.id, 'delete', updatedAt);
    dropPersonFlags(name, updatedAt);
  });
  notifyDbChanged();
}

/**
 * Every person with their rolled-up balance: pinned first, then most recently
 * active. Archived people are included — callers filter on `archived` so the
 * Archived view can be built from the same query.
 *
 * The names come from the ledger *and* from `person_flags`, so someone added
 * by hand shows up right away with an empty statement instead of waiting for
 * their first entry. Such a person has `entries: 0` and an empty `lastDay`,
 * and sorts to the top rather than the bottom — they were just added, so
 * that's where the user is looking for them.
 */
export function getPeople(): PersonBalance[] {
  return db.getAllSync<PersonBalance>(
    `SELECT p.person AS person,
       COALESCE(SUM(CASE WHEN e.direction = 'gave' THEN e.amount ELSE -e.amount END), 0) AS balance,
       COALESCE(SUM(CASE WHEN e.direction = 'gave' THEN e.amount END), 0) AS gave,
       COALESCE(SUM(CASE WHEN e.direction = 'took' THEN e.amount END), 0) AS took,
       COUNT(e.id) AS entries,
       COALESCE(MAX(e.day), '') AS lastDay,
       COALESCE(MAX(f.pinned), 0) AS pinned,
       COALESCE(MAX(f.archived), 0) AS archived,
       COALESCE(MAX(f.due_day), '') AS dueDay,
       COALESCE(MAX(f.phone), '') AS phone
     FROM (
       SELECT person FROM ledger_entries
       UNION
       SELECT person FROM person_flags WHERE person NOT LIKE '#book:%'
     ) p
     LEFT JOIN ledger_entries e ON e.person = p.person
     LEFT JOIN person_flags f ON f.person = p.person
     GROUP BY p.person
     ORDER BY pinned DESC, COALESCE(MAX(e.day), '9999-99-99') DESC, person ASC`
  );
}

/**
 * All entries with one person: newest day first, and inside a day whatever
 * order was set by hand — falling back to newest-first.
 */
export function getPersonEntries(person: string): LedgerEntry[] {
  return db.getAllSync<LedgerEntry>(
    `SELECT * FROM ledger_entries WHERE person = ?
     ORDER BY day DESC, ${MANUAL_ORDER}`,
    person
  );
}

/**
 * Fix one day's order by hand.
 *
 * `sort` is written for the WHOLE day at once, 1-based in display order. That
 * is what keeps it meaningful — a number on one row says nothing on its own —
 * and renumbering from 1 every time means the values can never drift into a
 * tangle that needs rebalancing.
 *
 * A day nobody has touched keeps 0 on every row and reads newest-first, the
 * order the app has always used. A row ADDED to a day that has been arranged
 * also arrives at 0, so it appears at the top of that day, which is where a
 * new entry belongs.
 *
 * `ids` is the day in its new display order. Ids that aren't actually in that
 * person's day are ignored rather than trusted, so a stale list from a screen
 * that has since re-queried can't write someone else's rows.
 */
export function reorderLedgerDay(person: string, day: string, ids: string[]): void {
  const updatedAt = nowIso();
  db.withTransactionSync(() => {
    ids.forEach((id, index) => {
      const result = db.runSync(
        `UPDATE ledger_entries SET sort = ?, updated_at = ?
         WHERE id = ? AND person = ? AND day = ?`,
        index + 1, updatedAt, id, person, day
      );
      if (result.changes > 0) enqueue('ledger_entries', id, 'upsert', updatedAt);
    });
  });
  notifyDbChanged();
}

/** Every ledger entry across all people, oldest first (for export). */
export function getAllLedgerEntries(): LedgerEntry[] {
  return db.getAllSync<LedgerEntry>(
    'SELECT * FROM ledger_entries ORDER BY day ASC, created_at ASC'
  );
}

/** Portable financial snapshot. Shared books remain server-managed. */
export function getSpendlyBackupData(): SpendlyBackupData {
  return {
    categories: db.getAllSync<SpendlyBackupData['categories'][number]>(
      'SELECT id, name, emoji, type, is_preset, sort FROM categories ORDER BY type, sort, name'
    ),
    transactions: db.getAllSync<SpendlyBackupData['transactions'][number]>(
      `SELECT id, type, amount, category, note, day, created_at, receipt_path
       FROM transactions ORDER BY day, created_at`
    ),
    budgets: db.getAllSync<SpendlyBackupData['budgets'][number]>(
      'SELECT id, category, amount FROM budgets ORDER BY category'
    ),
    ledgerEntries: db.getAllSync<SpendlyBackupData['ledgerEntries'][number]>(
      `SELECT id, person, direction, amount, note, day, created_at
       FROM ledger_entries ORDER BY day, created_at`
    ),
    people: db.getAllSync<{ person: string; pinned: number; archived: number }>(
      "SELECT person, pinned, archived FROM person_flags WHERE person NOT LIKE '#book:%' ORDER BY person"
    ).map((row) => ({ person: row.person, pinned: !!row.pinned, archived: !!row.archived })),
  };
}

/**
 * Merge a validated backup without replacing local rows. Existing ids and
 * unique category/budget names are kept; newly inserted rows enter normal sync.
 */
export function restoreSpendlyBackupData(
  data: SpendlyBackupData,
  options: { regenerateIds?: boolean } = {}
): BackupRestoreCounts {
  const counts: BackupRestoreCounts = {
    categories: 0,
    transactions: 0,
    budgets: 0,
    ledgerEntries: 0,
    people: 0,
  };
  const userId = currentUserId ?? '';
  const stamp = nowIso();
  const ids = new Map<string, string>();
  const importedId = (oldId: string) => {
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!options.regenerateIds && uuidPattern.test(oldId)) return oldId;
    const known = ids.get(oldId);
    if (known) return known;

    let next: string;
    if (uuidPattern.test(oldId) && uuidPattern.test(userId)) {
      const source = oldId.replace(/-/g, '').toLowerCase();
      const owner = userId.replace(/-/g, '').toLowerCase();
      const mixed = Array.from(source, (char, index) =>
        (parseInt(char, 16) ^ parseInt(owner[index], 16)).toString(16)
      );
      mixed[12] = '4';
      mixed[16] = ((parseInt(mixed[16], 16) & 0x3) | 0x8).toString(16);
      const hex = mixed.join('');
      next = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    } else {
      next = newId();
    }
    ids.set(oldId, next);
    return next;
  };

  db.withTransactionSync(() => {
    for (const row of data.categories) {
      const result = db.runSync(
        `INSERT OR IGNORE INTO categories
           (id, user_id, name, emoji, type, is_preset, sort, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        importedId(row.id), userId, row.name, row.emoji, row.type, row.is_preset, row.sort, stamp
      );
      if (result.changes) {
        counts.categories += 1;
        enqueue('categories', importedId(row.id), 'upsert', stamp);
      }
    }

    for (const row of data.transactions) {
      const result = db.runSync(
        `INSERT OR IGNORE INTO transactions
           (id, user_id, type, amount, category, note, day, created_at, receipt_path, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        importedId(row.id), userId, row.type, row.amount, row.category, row.note, row.day,
        row.created_at,
        row.receipt_path?.startsWith(`${userId}/`) ? row.receipt_path : null,
        stamp
      );
      if (result.changes) {
        counts.transactions += 1;
        enqueue('transactions', importedId(row.id), 'upsert', stamp);
      }
    }

    for (const row of data.budgets) {
      const result = db.runSync(
        `INSERT OR IGNORE INTO budgets (id, user_id, category, amount, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
        importedId(row.id), userId, row.category, row.amount, stamp
      );
      if (result.changes) {
        counts.budgets += 1;
        enqueue('budgets', importedId(row.id), 'upsert', stamp);
      }
    }

    for (const row of data.ledgerEntries) {
      const result = db.runSync(
        `INSERT OR IGNORE INTO ledger_entries
           (id, user_id, person, direction, amount, note, day, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        importedId(row.id), userId, row.person, row.direction, row.amount, row.note, row.day,
        row.created_at, stamp
      );
      if (result.changes) {
        counts.ledgerEntries += 1;
        enqueue('ledger_entries', importedId(row.id), 'upsert', stamp);
      }
    }

    for (const row of data.people) {
      const id = personFlagId(row.person, userId);
      const result = db.runSync(
        `INSERT OR IGNORE INTO person_flags
           (id, user_id, person, pinned, archived, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        id, userId, row.person, Number(row.pinned), Number(row.archived), stamp
      );
      if (result.changes) {
        counts.people += 1;
        enqueue('person_flags', id, 'upsert', stamp);
      }
    }
  });

  notifyDbChanged();
  return counts;
}

/** One person's net balance (>0 they owe you, <0 you owe them). */
export function getPersonBalance(person: string): number {
  const row = db.getFirstSync<{ balance: number }>(
    `SELECT COALESCE(SUM(CASE WHEN direction = 'gave' THEN amount ELSE -amount END), 0) AS balance
     FROM ledger_entries WHERE person = ?`,
    person
  );
  return row?.balance ?? 0;
}

/** How much you gave / took across people within a day range (for the dashboard). */
export function getLedgerPeriodTotals(startDay: string, endDay: string): { gave: number; took: number } {
  const row = db.getFirstSync<{ gave: number; took: number }>(
    `SELECT
       COALESCE(SUM(CASE WHEN direction = 'gave' THEN amount END), 0) AS gave,
       COALESCE(SUM(CASE WHEN direction = 'took' THEN amount END), 0) AS took
     FROM ledger_entries
     WHERE day BETWEEN ? AND ?`,
    startDay,
    endDay
  );
  return { gave: row?.gave ?? 0, took: row?.took ?? 0 };
}

/**
 * Total receivable / payable across everyone.
 *
 * Archived people are left out by default, so archiving someone actually takes
 * them off the headline figures. Pass `includeArchived` for the Archived view's
 * own totals.
 */
export function getLedgerTotals(options?: { includeArchived?: boolean }): LedgerTotals {
  const scope = options?.includeArchived
    ? ''
    : 'WHERE COALESCE(f.archived, 0) = 0';
  const row = db.getFirstSync<{ receivable: number; payable: number }>(
    `SELECT
       COALESCE(SUM(CASE WHEN balance > 0 THEN balance END), 0) AS receivable,
       COALESCE(SUM(CASE WHEN balance < 0 THEN -balance END), 0) AS payable
     FROM (
       SELECT SUM(CASE WHEN e.direction = 'gave' THEN e.amount ELSE -e.amount END) AS balance
       FROM ledger_entries e
       LEFT JOIN person_flags f ON f.person = e.person
       ${scope}
       GROUP BY e.person
     )`
  );
  return { receivable: row?.receivable ?? 0, payable: row?.payable ?? 0 };
}

// --- Shared books -----------------------------------------------------------
// Local mirror of the shared tables. Everything here is a plain read/write of
// the cache; getting the rows in and out of Supabase is sync/shared.ts's job.

/** Store a book pulled down or returned by create_book / join_book. */
export function upsertSharedBook(book: SharedBook): void {
  db.runSync(
    `INSERT OR REPLACE INTO shared_books
       (id, name, owner_id, join_code, code_expires_at, expire_after,
        pinned_message, vanish_state, member_access, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    book.id, book.name ?? '', book.owner_id, book.join_code ?? null,
    book.code_expires_at ?? null, book.expire_after ?? 0,
    book.pinned_message ?? null, book.vanish_state ?? '', book.member_access ?? null,
    book.created_at, book.updated_at
  );
  notifyDbChanged();
}

export function getSharedBooks(): SharedBook[] {
  return db.getAllSync<SharedBook>('SELECT * FROM shared_books ORDER BY created_at DESC');
}

export function getSharedBook(id: string): SharedBook | null {
  return db.getFirstSync<SharedBook>('SELECT * FROM shared_books WHERE id = ?', id);
}

/**
 * Whether you may add to or change a book. Its owner always may; the member
 * who joined may unless the owner has made the book read only for them.
 *
 * Answered from this phone's copy, so it holds offline. The server enforces
 * the same rule (supabase/book-access.sql) for a phone whose copy is behind.
 */
export function canWriteBook(bookId: string, userId: string): boolean {
  const book = getSharedBook(bookId);
  return !book || book.owner_id === userId || book.member_access !== 'read';
}

/**
 * Whether changing one of your entries after its first 24 hours takes the
 * other member's approval. It doesn't in a book you have made read only for
 * them: they have no say in the record, so your change applies at once and
 * goes into the activity log. The server decides the same way.
 */
export function changesNeedApproval(bookId: string, userId: string): boolean {
  const book = getSharedBook(bookId);
  return !(book?.owner_id === userId && book.member_access === 'read');
}

/**
 * Set what the other member may do in a book you own.
 *
 * Unlike the other book settings this one is queued rather than sent first,
 * so it works offline. `updated_at` is left alone: the server stamps its own
 * when the change lands, and that is what the next pull must see as newer.
 */
export function setBookAccess(bookId: string, access: BookAccess): void {
  if (getSharedBook(bookId)?.owner_id !== currentUserId) return;
  setBookAccessLocally(bookId, access);
  enqueue('shared_books', bookId, 'upsert', nowIso());
}

/** Record an access setting without queueing it — for one the server told us. */
export function setBookAccessLocally(bookId: string, access: BookAccess): void {
  db.runSync('UPDATE shared_books SET member_access = ? WHERE id = ?', access, bookId);
  notifyDbChanged();
}

/** Forget a book locally — used after leaving one. */
export function deleteSharedBookLocally(id: string): void {
  const stamp = nowIso();
  db.withTransactionSync(() => {
    db.runSync('DELETE FROM shared_entries WHERE book_id = ?', id);
    db.runSync('DELETE FROM shared_entry_log WHERE book_id = ?', id);
    db.runSync('DELETE FROM shared_entry_requests WHERE book_id = ?', id);
    db.runSync('DELETE FROM activity_seen WHERE book_id = ?', id);
    db.runSync('DELETE FROM shared_reactions WHERE book_id = ?', id);
    db.runSync('DELETE FROM shared_messages WHERE book_id = ?', id);
    db.runSync('DELETE FROM shared_reads WHERE book_id = ?', id);
    db.runSync('DELETE FROM shared_book_members WHERE book_id = ?', id);
    db.runSync('DELETE FROM shared_books WHERE id = ?', id);
    // Leave no orphan flags row behind to sync back and haunt the list.
    dropPersonFlags(bookFlagKey(id), stamp);
  });
  notifyDbChanged();
}

/** Record a membership row (yours or the other member's). */
export function upsertSharedMember(member: SharedMember & { updated_at?: string }): void {
  db.runSync(
    `INSERT OR REPLACE INTO shared_book_members (id, book_id, user_id, joined_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
    member.id, member.book_id, member.user_id, member.joined_at,
    member.updated_at ?? nowIso()
  );
  notifyDbChanged();
}

export function getBookMembers(bookId: string): SharedMember[] {
  return db.getAllSync<SharedMember>(
    'SELECT * FROM shared_book_members WHERE book_id = ? ORDER BY joined_at ASC',
    bookId
  );
}

/** Cache a member's display name so entries read "Bilal paid" even offline. */
export function cacheSharedProfile(userId: string, name: string | null, email: string | null): void {
  db.runSync(
    'INSERT OR REPLACE INTO shared_profiles (user_id, name, email, updated_at) VALUES (?, ?, ?, ?)',
    userId, name, email, nowIso()
  );
}

/** Every member id across all books whose name we don't have yet. */
export function getUncachedMemberIds(): string[] {
  const rows = db.getAllSync<{ user_id: string }>(
    `SELECT DISTINCT m.user_id FROM shared_book_members m
     LEFT JOIN shared_profiles p ON p.user_id = m.user_id
     WHERE p.user_id IS NULL`
  );
  return rows.map((r) => r.user_id);
}

/** A member's best available label: their name, then their email, then null. */
export function getSharedMemberName(userId: string): string | null {
  const row = db.getFirstSync<{ name: string | null; email: string | null }>(
    'SELECT name, email FROM shared_profiles WHERE user_id = ?',
    userId
  );
  return row?.name?.trim() || row?.email?.trim() || null;
}

export type SharedEntryInput = {
  bookId: string;
  /** Who handed over the money — you, or the other member. */
  payerId: string;
  amount: number;
  note?: string;
  day?: string;
};

/**
 * The longest note the server accepts on a shared entry (entry-safety.sql).
 * Cut here rather than refused there: a refused row would sit in the outbox
 * for ever, and a note from a pasted chat message can easily run long.
 */
export const SHARED_NOTE_MAX = 1000;

const clampNote = (note: string | undefined) => (note ?? '').slice(0, SHARED_NOTE_MAX);

/**
 * Add an entry to a shared book. `author_id` is always you (the server enforces
 * that), while `payer_id` may be either member — that's how you record "he paid
 * for me" without needing him to be online.
 */
export function addSharedEntry(input: SharedEntryInput): string {
  const id = newId();
  const updatedAt = nowIso();
  db.runSync(
    `INSERT INTO shared_entries
       (id, book_id, author_id, payer_id, amount, note, day, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, input.bookId, currentUserId ?? '', input.payerId, input.amount,
    clampNote(input.note), input.day ?? todayKey(), updatedAt, updatedAt
  );
  enqueue('shared_entries', id, 'upsert', updatedAt);
  return id;
}

/**
 * Change an entry directly — only inside its first 24 hours. After that the
 * server refuses, and the change goes as a request instead (see
 * sync/entry-requests.ts); the entry screen picks the road.
 */
export function updateSharedEntry(id: string, input: Omit<SharedEntryInput, 'bookId'>): void {
  const updatedAt = nowIso();
  db.runSync(
    `UPDATE shared_entries SET payer_id = ?, amount = ?, note = ?, day = ?, updated_at = ?
     WHERE id = ?`,
    input.payerId, input.amount, clampNote(input.note), input.day ?? todayKey(), updatedAt, id
  );
  enqueue('shared_entries', id, 'upsert', updatedAt);
}

export function deleteSharedEntry(id: string): void {
  db.runSync('DELETE FROM shared_entries WHERE id = ?', id);
  enqueue('shared_entries', id, 'delete', nowIso());
}

/** Reinsert a deleted shared entry for the temporary Undo action. */
export function restoreSharedEntry(entry: SharedEntry): void {
  const updatedAt = nowIso();
  db.runSync(
    `INSERT OR REPLACE INTO shared_entries
       (id, book_id, author_id, payer_id, amount, note, day, created_at, sort, posted_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    entry.id, entry.book_id, entry.author_id, entry.payer_id, entry.amount,
    entry.note, entry.day, entry.created_at, entry.sort ?? 0, entry.posted_at ?? null, updatedAt
  );
  enqueue('shared_entries', entry.id, 'upsert', updatedAt);
  notifyDbChanged();
}

// --- Activity log and approval requests ---------------------------------------
// Both tables are filled only by pulls (see supabase/entry-safety.sql). What
// follows is reading them; nothing here writes to the server.

/** A book's activity, newest first. */
export function getEntryLog(bookId: string): SharedEntryLog[] {
  return db.getAllSync<SharedEntryLog>(
    'SELECT * FROM shared_entry_log WHERE book_id = ? ORDER BY created_at DESC',
    bookId
  );
}

/** One entry's changes, oldest first — its history read top to bottom. */
export function getEntryHistory(entryId: string): SharedEntryLog[] {
  return db.getAllSync<SharedEntryLog>(
    'SELECT * FROM shared_entry_log WHERE entry_id = ? ORDER BY created_at ASC',
    entryId
  );
}

/** Ids of a book's entries that have been edited at least once — the "Edited" tag. */
export function getEditedEntryIds(bookId: string): Set<string> {
  const rows = db.getAllSync<{ entry_id: string }>(
    `SELECT DISTINCT entry_id FROM shared_entry_log WHERE book_id = ? AND action = 'edited'`,
    bookId
  );
  return new Set(rows.map((r) => r.entry_id));
}

export function getEntryRequest(id: string): SharedEntryRequest | null {
  return db.getFirstSync<SharedEntryRequest>('SELECT * FROM shared_entry_requests WHERE id = ?', id);
}

/** A book's requests, newest first, whatever became of them. */
export function getBookRequests(bookId: string): SharedEntryRequest[] {
  return db.getAllSync<SharedEntryRequest>(
    'SELECT * FROM shared_entry_requests WHERE book_id = ? ORDER BY created_at DESC',
    bookId
  );
}

/**
 * Requests still open, across every book. "Open" is decided in JS rather than
 * SQL: a request nobody answered in time still reads 'pending' until the
 * server next touches it, and `expires_at` is the server's timestamp format,
 * which only compares safely as a parsed date.
 *
 * The owner's own requests in a book that is now read only are left out: they
 * need nobody's approval any more. The server cancels them when it hears of
 * the change; until then this phone already treats them as gone.
 */
export function getOpenRequests(): SharedEntryRequest[] {
  const now = Date.now();
  return db
    .getAllSync<SharedEntryRequest>(
      `SELECT r.* FROM shared_entry_requests r
       LEFT JOIN shared_books b ON b.id = r.book_id
       WHERE r.status = 'pending'
         AND NOT (COALESCE(b.member_access, 'write') = 'read' AND b.owner_id = r.requester_id)
       ORDER BY r.created_at ASC`
    )
    .filter((r) => Date.parse(r.expires_at) > now);
}

/** The open request on one entry, if there is one (there is never more than one). */
export function getOpenRequestForEntry(entryId: string): SharedEntryRequest | null {
  return getOpenRequests().find((r) => r.entry_id === entryId) ?? null;
}

/**
 * How many of a book's log lines this device hasn't shown you yet. Your own
 * changes don't count: they're not news to you.
 *
 * The marker is the newest `created_at` you were shown, in the server's own
 * format, so the comparison is like for like.
 */
export function getUnseenActivityCount(bookId: string, userId: string): number {
  const row = db.getFirstSync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM shared_entry_log l
     LEFT JOIN activity_seen s ON s.book_id = l.book_id
     WHERE l.book_id = ? AND l.actor_id <> ? AND l.created_at > COALESCE(s.seen_at, '')`,
    bookId, userId
  );
  return row?.n ?? 0;
}

/** The newest log time you've been shown in a book, or '' for none. */
export function getActivitySeenAt(bookId: string): string {
  const row = db.getFirstSync<{ seen_at: string }>(
    'SELECT seen_at FROM activity_seen WHERE book_id = ?',
    bookId
  );
  return row?.seen_at ?? '';
}

/** You've looked at a book's activity: everything in it now counts as seen. */
export function markActivitySeen(bookId: string): void {
  const row = db.getFirstSync<{ newest: string | null }>(
    'SELECT MAX(created_at) AS newest FROM shared_entry_log WHERE book_id = ?',
    bookId
  );
  if (!row?.newest) return;
  db.runSync(
    `INSERT INTO activity_seen (book_id, seen_at) VALUES (?, ?)
     ON CONFLICT(book_id) DO UPDATE SET seen_at = excluded.seen_at
     WHERE excluded.seen_at > activity_seen.seen_at`,
    bookId, row.newest
  );
}

export function getSharedEntry(id: string): SharedEntry | null {
  return db.getFirstSync<SharedEntry>('SELECT * FROM shared_entries WHERE id = ?', id);
}

/** A book's entries: newest day first, each day in its hand-set order. */
export function getSharedEntries(bookId: string): SharedEntry[] {
  return db.getAllSync<SharedEntry>(
    `SELECT * FROM shared_entries WHERE book_id = ?
     ORDER BY day DESC, ${MANUAL_ORDER}`,
    bookId
  );
}

/**
 * Fix one day's order by hand in a shared book. See `reorderLedgerDay` for how
 * `sort` works; the difference here is WHO IS ALLOWED TO SEND IT.
 *
 * A day usually mixes both members' entries, and dragging has to move all of
 * them — but `shared_entries` lets only an author write their own row, which
 * is the rule that stops either side quietly rewriting the record. It stays.
 *
 * So the order travels by two roads. Rows you authored go up the ordinary way,
 * through the outbox, which means they survive being offline. The rest are
 * written locally only and carried by `reorder_entries()`, a definer function
 * either member may call that touches `sort` and nothing else — see
 * `pushEntryOrder` in sync/shared.ts. Queueing the other member's rows instead
 * would be worse than useless: the server would refuse each one, and a refused
 * row sits in the outbox retrying for ever.
 */
export function reorderSharedDay(bookId: string, day: string, ids: string[]): void {
  const updatedAt = nowIso();
  db.withTransactionSync(() => {
    ids.forEach((id, index) => {
      const row = db.getFirstSync<{ author_id: string }>(
        'SELECT author_id FROM shared_entries WHERE id = ? AND book_id = ? AND day = ?',
        id, bookId, day
      );
      if (!row) return; // not in this day — ignore rather than trust
      db.runSync(
        'UPDATE shared_entries SET sort = ?, updated_at = ? WHERE id = ?',
        index + 1, updatedAt, id
      );
      if (row.author_id === currentUserId) {
        enqueue('shared_entries', id, 'upsert', updatedAt);
      }
    });
  });
  notifyDbChanged();
}

/**
 * What the book comes to for the signed-in user:
 *
 *   balance = Σ(you paid) − Σ(they paid)
 *
 * so it reads positive when you're owed. Both devices run this same sum over
 * the same rows and land on equal-and-opposite answers — which is the whole
 * reason entries store `payer_id` instead of "gave"/"took".
 */
export function getSharedBalance(bookId: string, userId: string): number {
  const row = db.getFirstSync<{ balance: number }>(
    `SELECT COALESCE(SUM(CASE WHEN payer_id = ? THEN amount ELSE -amount END), 0) AS balance
     FROM shared_entries WHERE book_id = ?`,
    userId, bookId
  );
  return row?.balance ?? 0;
}

/** Keep a shared book at the top of the people list (or stop doing so). */
/** When this book is meant to be squared up by. '' drops the date. */
export function setBookDue(bookId: string, day: string): void {
  setPersonFlags(bookFlagKey(bookId), { dueDay: day });
}

export function setBookPinned(bookId: string, pinned: boolean): void {
  setPersonFlags(bookFlagKey(bookId), { pinned });
}

/** Hide a shared book from the main list. Nothing is deleted or left. */
export function setBookArchived(bookId: string, archived: boolean): void {
  setPersonFlags(
    bookFlagKey(bookId),
    archived ? { archived: true, pinned: false } : { archived: false }
  );
}

export function getBookFlags(bookId: string): PersonFlags {
  return getPersonFlags(bookFlagKey(bookId));
}

/** Rename a book locally. The server copy is updated by sync/shared.ts. */
export function renameSharedBookLocally(bookId: string, name: string): void {
  db.runSync(
    'UPDATE shared_books SET name = ?, updated_at = ? WHERE id = ?',
    name.trim(), nowIso(), bookId
  );
  notifyDbChanged();
}

/** Drop a book's flags — used when leaving, so nothing is left behind. */
export function clearBookFlags(bookId: string): void {
  dropPersonFlags(bookFlagKey(bookId), nowIso());
  notifyDbChanged();
}

/** Every shared book rolled up for the people list. */
export function getSharedBookSummaries(userId: string): SharedBookSummary[] {
  const books = db.getAllSync<{
    id: string;
    name: string;
    balance: number;
    gave: number;
    took: number;
    entries: number;
    lastDay: string | null;
    ownerId: string;
    access: BookAccess | null;
  }>(
    `SELECT b.id AS id,
       b.name AS name,
       b.owner_id AS ownerId,
       b.member_access AS access,
       COALESCE(SUM(CASE WHEN e.payer_id = ? THEN e.amount ELSE -e.amount END), 0) AS balance,
       COALESCE(SUM(CASE WHEN e.payer_id = ? THEN e.amount END), 0) AS gave,
       COALESCE(SUM(CASE WHEN e.payer_id <> ? THEN e.amount END), 0) AS took,
       COUNT(e.id) AS entries,
       MAX(e.day) AS lastDay
     FROM shared_books b
     LEFT JOIN shared_entries e ON e.book_id = b.id
     GROUP BY b.id
     ORDER BY lastDay DESC, b.created_at DESC`,
    userId, userId, userId
  );

  // One query for every book's unread count, rather than one per row below.
  const unread = getUnreadCounts(userId);
  // Same for requests waiting on YOUR answer.
  const awaiting: Record<string, number> = {};
  for (const request of getOpenRequests()) {
    if (request.requester_id === userId) continue;
    awaiting[request.book_id] = (awaiting[request.book_id] ?? 0) + 1;
  }

  return books.map((book) => {
    const other = db.getFirstSync<{ user_id: string }>(
      'SELECT user_id FROM shared_book_members WHERE book_id = ? AND user_id <> ? LIMIT 1',
      book.id, userId
    );
    const flags = getBookFlags(book.id);
    return {
      id: book.id,
      name: book.name,
      otherUserId: other?.user_id ?? null,
      otherName: other ? getSharedMemberName(other.user_id) : null,
      balance: book.balance,
      gave: book.gave,
      took: book.took,
      entries: book.entries,
      lastDay: book.lastDay ?? '',
      pinned: flags.pinned ? 1 : 0,
      archived: flags.archived ? 1 : 0,
      dueDay: flags.dueDay,
      pending: !other,
      unread: unread[book.id] ?? 0,
      awaitingApproval: awaiting[book.id] ?? 0,
      canWrite: book.ownerId === userId || book.access !== 'read',
    };
  });
}

/**
 * Receivable / payable across your own ledger AND your shared books — the
 * headline the Loans tab shows, and the dashboard repeats. Archived books are
 * left out, the same way getLedgerTotals() leaves out archived people.
 */
export function combineLedgerTotals(own: LedgerTotals, books: SharedBookSummary[]): LedgerTotals {
  let { receivable, payable } = own;
  for (const book of books) {
    if (book.archived) continue;
    if (book.balance > 0) receivable += book.balance;
    else payable += -book.balance;
  }
  return { receivable, payable };
}

// --- Shared-book chat -------------------------------------------------------
// The conversation that goes with a book. Messages ride the shared sync lane,
// so a message typed offline uploads itself exactly like an entry does, and
// Realtime delivers the other member's as they arrive.

export type SharedMessageInput = {
  bookId: string;
  body: string;
  /** The entry this message is about, when it is about one. */
  entryId?: string | null;
  /** The message this one answers, when it answers one. */
  replyTo?: string | null;
  /** Send it as something other than ordinary chat — a balance reminder. */
  kind?: SharedMessageKind | null;
};

/**
 * A SQL fragment that excludes messages which have reached their expiry.
 *
 * Every read of the thread uses it, not just the sweep in
 * `purgeExpiredMessages`. The sweep is what eventually removes the rows, but
 * it runs on a timer and on focus — and a pull can briefly bring an expired
 * row back from a server copy the sender's device has not managed to delete
 * yet. Filtering at read time means neither gap is ever visible.
 */
const LIVE_ONLY = "(expires_at IS NULL OR expires_at > ?)";

/**
 * Send a message. `sender_id` is always you — the server enforces that, and
 * mirroring it here keeps the bubble on the right side of the screen before
 * the row has been anywhere near the network.
 */
export function addSharedMessage(input: SharedMessageInput): string {
  const id = newId();
  const updatedAt = nowIso();
  db.runSync(
    `INSERT INTO shared_messages
       (id, book_id, sender_id, body, entry_id, reply_to, expires_at, vanish_at,
        edited_at, deleted_at, kind, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
    id,
    input.bookId,
    currentUserId ?? '',
    input.body,
    input.entryId ?? null,
    input.replyTo ?? null,
    expiryFor(input.bookId, updatedAt),
    // Stamped from the book's session at the moment of sending, like the
    // expiry beside it: what a message promised when it was sent does not
    // change because the setting did afterwards.
    readVanish(getSharedBook(input.bookId)?.vanish_state).mode === 'on' ? updatedAt : null,
    input.kind ?? '',
    updatedAt,
    updatedAt
  );
  enqueue('shared_messages', id, 'upsert', updatedAt);
  return id;
}

/**
 * Delete your own message for everyone.
 *
 * An UPDATE, not a delete. The body, any quoted entry and the pointer to the
 * message it answered are wiped — on this device, and on the server and theirs
 * once it syncs, so the content really is gone — but the row stays, carrying
 * `deleted_at`. That is what lets both
 * threads show a line where the message was instead of quietly closing the gap
 * as though nothing had ever been said.
 *
 * It also means this rides the ordinary upsert path: a retraction made offline
 * queues and uploads itself exactly like the message did.
 */
export function deleteSharedMessage(id: string): void {
  const updatedAt = nowIso();
  db.runSync(
    `UPDATE shared_messages
       SET body = '', entry_id = NULL, reply_to = NULL, deleted_at = ?, updated_at = ?
     WHERE id = ?`,
    updatedAt, updatedAt, id
  );
  enqueue('shared_messages', id, 'upsert', updatedAt);
}

/**
 * Change the words of a message you sent.
 *
 * Only the body moves. `created_at` stays where it was, so the message keeps
 * its place in the conversation rather than jumping to the end — an edit is a
 * correction to something already said, not a new thing to say.
 *
 * The server's own policy allows this for the sender only, so a bad actor
 * editing their way into someone else's bubble is refused there as well as
 * being impossible to ask for here.
 */
export function editSharedMessage(id: string, body: string): void {
  const updatedAt = nowIso();
  db.runSync(
    `UPDATE shared_messages SET body = ?, edited_at = ?, updated_at = ?
     WHERE id = ? AND sender_id = ? AND deleted_at IS NULL`,
    body, updatedAt, updatedAt, id, currentUserId ?? ''
  );
  enqueue('shared_messages', id, 'upsert', updatedAt);
  notifyDbChanged();
}

export function getSharedMessage(id: string): SharedMessage | null {
  return db.getFirstSync<SharedMessage>('SELECT * FROM shared_messages WHERE id = ?', id);
}

/** A book's thread, oldest first — the order a conversation is read in. */
export function getSharedMessages(bookId: string): SharedMessage[] {
  return db.getAllSync<SharedMessage>(
    `SELECT * FROM shared_messages WHERE book_id = ? AND ${LIVE_ONLY}
     ORDER BY created_at ASC, id ASC`,
    bookId, nowIso()
  );
}

/** The newest message in a book, for a one-line preview. */
export function getLastSharedMessage(bookId: string): SharedMessage | null {
  return db.getFirstSync<SharedMessage>(
    `SELECT * FROM shared_messages WHERE book_id = ? AND ${LIVE_ONLY}
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    bookId, nowIso()
  );
}

// --- Disappearing messages --------------------------------------------------

/** How long messages in this book live, in seconds. 0 means forever. */
export function getBookExpiry(bookId: string): number {
  const row = db.getFirstSync<{ expire_after: number }>(
    'SELECT expire_after FROM shared_books WHERE id = ?',
    bookId
  );
  return row?.expire_after ?? 0;
}

/**
 * Mirror a setting the server has already accepted.
 *
 * Local-only, like `renameSharedBookLocally`: books are not pushed from the
 * outbox, so sync/shared.ts writes to Supabase first and calls this after. Had
 * it gone the other way, a failed write would leave a local `updated_at`
 * newer than the server's and last-write-wins would keep the wrong setting
 * forever — which for a promise about deleting messages is the worst way to
 * be wrong.
 */
export function setBookExpiryLocally(bookId: string, seconds: number): void {
  db.runSync('UPDATE shared_books SET expire_after = ? WHERE id = ?', seconds, bookId);
  notifyDbChanged();
}

/** The stamp a message sent now should carry, or null when the book is off. */
function expiryFor(bookId: string, from: string): string | null {
  const seconds = getBookExpiry(bookId);
  if (seconds <= 0) return null;
  return new Date(new Date(from).getTime() + seconds * 1000).toISOString();
}

/**
 * Drop every message that has reached its expiry, everywhere.
 *
 * Across all books in one pass rather than per book: the sweep runs on a timer
 * and on app focus, and a query per book is what turns a background tick into
 * a stutter.
 *
 * Only the SENDER queues the server-side delete, because only the sender is
 * allowed to — that is what `message_sender_write` says. The other device
 * removes its own copy and leaves the row to the person who wrote it, which
 * is also the honest division: you can promise to delete what you said, not
 * what someone else did.
 *
 * Returns how many went, so a caller can skip a pointless re-render.
 */
export function purgeExpiredMessages(userId: string): number {
  const now = nowIso();
  const due = db.getAllSync<{ id: string; sender_id: string }>(
    'SELECT id, sender_id FROM shared_messages WHERE expires_at IS NOT NULL AND expires_at <= ?',
    now
  );
  if (due.length === 0) return 0;

  db.withTransactionSync(() => {
    for (const row of due) {
      if (row.sender_id === userId) enqueue('shared_messages', row.id, 'delete', now);
      db.runSync('DELETE FROM shared_reactions WHERE message_id = ?', row.id);
      db.runSync('DELETE FROM shared_messages WHERE id = ?', row.id);
    }
  });
  notifyDbChanged();
  return due.length;
}

// --- The pinned message -----------------------------------------------------

/** Mirror a pin the server has already accepted. See setBookExpiryLocally. */
export function setBookPinnedLocally(bookId: string, messageId: string | null): void {
  db.runSync('UPDATE shared_books SET pinned_message = ? WHERE id = ?', messageId, bookId);
  notifyDbChanged();
}

// --- Vanishing sessions -----------------------------------------------------

/** Mirror a session change the server has already accepted. */
export function setBookVanishLocally(bookId: string, state: string): void {
  db.runSync('UPDATE shared_books SET vanish_state = ? WHERE id = ?', state, bookId);
  notifyDbChanged();
}

/**
 * Clear what was said in a vanishing session — on leaving the thread, or on
 * the session ending.
 *
 * Both devices do this to their own copy, independently. There is no handshake
 * and no "they have seen it" to wait for: you were in the room, you have read
 * it, and walking out is what ends it. The SENDER additionally queues the
 * server-side delete, because the server only lets the sender remove a row.
 *
 * Your own messages go too. A vanishing conversation where one side keeps a
 * transcript of half of it is not one, and the other person agreed to the
 * former rather than the latter.
 *
 * Returns how many went, so a caller can skip a pointless re-render.
 */
export function purgeVanishedMessages(bookId: string, userId: string): number {
  const now = nowIso();
  const due = db.getAllSync<{ id: string; sender_id: string }>(
    'SELECT id, sender_id FROM shared_messages WHERE book_id = ? AND vanish_at IS NOT NULL',
    bookId
  );
  if (due.length === 0) return 0;

  db.withTransactionSync(() => {
    for (const row of due) {
      if (row.sender_id === userId) enqueue('shared_messages', row.id, 'delete', now);
      db.runSync('DELETE FROM shared_reactions WHERE message_id = ?', row.id);
      db.runSync('DELETE FROM shared_messages WHERE id = ?', row.id);
    }
    // A pin pointing at something that no longer exists is just a blank bar.
    db.runSync(
      `UPDATE shared_books SET pinned_message = NULL
       WHERE id = ? AND pinned_message NOT IN (SELECT id FROM shared_messages)`,
      bookId
    );
  });
  notifyDbChanged();
  return due.length;
}

/**
 * Empty a thread on THIS device.
 *
 * Local only, and the wording in the UI has to say so: the other person keeps
 * their copy, and nothing is deleted from the server. What makes it stick is
 * the pull cursor — a pull only asks for rows changed since it, so messages
 * that are already old do not come back. One that somebody later edits or
 * reacts to will, which is the honest limit of a local clear.
 *
 * Reactions go with them, and the pin, which would otherwise point at a row
 * that is no longer here.
 */
export function clearSharedChatLocally(bookId: string): void {
  db.withTransactionSync(() => {
    db.runSync('DELETE FROM shared_reactions WHERE book_id = ?', bookId);
    db.runSync('DELETE FROM shared_messages WHERE book_id = ?', bookId);
    db.runSync('UPDATE shared_books SET pinned_message = NULL WHERE id = ?', bookId);
  });
  notifyDbChanged();
}

/**
 * Put the thread back to unread, so the badge comes back.
 *
 * The one place a read marker is allowed to move BACKWARDS, which is why it
 * writes the row directly rather than going through `setReadMarker` — that
 * one takes a MAX precisely so a stale device can never drag the marker back
 * and resurrect read messages. Here that is exactly the intent, and it is the
 * user asking for it.
 *
 * It leaves the marker just before the newest message, so the book shows one
 * unread rather than the whole history.
 */
export function markBookUnread(bookId: string, userId: string): boolean {
  const newest = db.getFirstSync<{ created_at: string }>(
    `SELECT created_at FROM shared_messages
     WHERE book_id = ? AND sender_id <> ? AND deleted_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    bookId, userId
  );
  if (!newest) return false; // nothing of theirs to be unread about

  // One tick before it, so the newest message counts as unseen and nothing
  // older does.
  const upTo = new Date(new Date(newest.created_at).getTime() - 1).toISOString();
  const updatedAt = nowIso();
  const id = `${bookId}:${userId}`;
  db.runSync(
    `INSERT INTO shared_reads (id, book_id, user_id, delivered_at, last_read_at, updated_at)
     VALUES (?, ?, ?, '', ?, ?)
     ON CONFLICT(id) DO UPDATE SET last_read_at = excluded.last_read_at,
                                   updated_at = excluded.updated_at`,
    id, bookId, userId, upTo, updatedAt
  );
  enqueue('shared_reads', id, 'upsert', updatedAt);
  notifyDbChanged();
  return true;
}

// --- Reactions --------------------------------------------------------------

/** Every reaction in a book, for the thread to group by message. */
export function getSharedReactions(bookId: string): SharedReaction[] {
  return db.getAllSync<SharedReaction>(
    "SELECT * FROM shared_reactions WHERE book_id = ? AND emoji <> '' ORDER BY created_at ASC",
    bookId
  );
}

/**
 * React to a message, change the reaction, or take it back with ''.
 *
 * The id is derived from the message and the reactor rather than random, so
 * reacting twice REPLACES instead of stacking, and the same person on two
 * devices converges on one row instead of racing to create two.
 */
export function setSharedReaction(bookId: string, messageId: string, emoji: string): void {
  const me = currentUserId ?? '';
  const id = `${messageId}:${me}`;
  const updatedAt = nowIso();
  db.runSync(
    `INSERT INTO shared_reactions
       (id, book_id, message_id, user_id, emoji, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET emoji = excluded.emoji, updated_at = excluded.updated_at`,
    id, bookId, messageId, me, emoji, updatedAt, updatedAt
  );
  enqueue('shared_reactions', id, 'upsert', updatedAt);
  notifyDbChanged();
}

/**
 * How far a member's device has received, and how far they have read.
 *
 * Both come back together because the ticks need both: one tick means the
 * server has it, two mean their phone has it, blue means they have read it.
 * Either is '' when it has never happened.
 */
export function getBookReadState(
  bookId: string,
  userId: string
): { delivered: string; read: string } {
  const row = db.getFirstSync<{ delivered_at: string; last_read_at: string }>(
    'SELECT delivered_at, last_read_at FROM shared_reads WHERE book_id = ? AND user_id = ?',
    bookId, userId
  );
  return { delivered: row?.delivered_at ?? '', read: row?.last_read_at ?? '' };
}

/**
 * Move one member's marker forward.
 *
 * ON CONFLICT rather than INSERT OR REPLACE because the two markers live in
 * the same row and are written by different events — a replace would clear
 * whichever one this call isn't carrying.
 *
 * Reading implies receiving, so a read marker drags `delivered_at` up with it;
 * without that, a message read the instant it landed would show one tick
 * forever, since nothing would ever have recorded its delivery.
 */
function setReadMarker(
  bookId: string,
  userId: string,
  upTo: string,
  kind: 'delivered' | 'read'
): void {
  const updatedAt = nowIso();
  const id = `${bookId}:${userId}`;
  const read = kind === 'read' ? upTo : '';
  db.runSync(
    `INSERT INTO shared_reads (id, book_id, user_id, delivered_at, last_read_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       delivered_at = MAX(delivered_at, excluded.delivered_at),
       last_read_at = MAX(last_read_at, excluded.last_read_at),
       updated_at = excluded.updated_at`,
    id, bookId, userId, upTo, read, updatedAt
  );
  enqueue('shared_reads', id, 'upsert', updatedAt);
}

/**
 * Mark a book's thread read up to its newest message.
 *
 * The marker is set to that message's `created_at` rather than to now, so it
 * means "I have seen up to here" and not "I looked at this screen at some
 * point" — which is what makes the other side's "Seen" tick truthful.
 *
 * Only ever moves forward. A device that was offline while the thread moved on
 * must not be able to drag the marker back and resurrect read messages.
 * Returns true when it actually moved, so callers can skip a pointless sync.
 */
export function markBookRead(bookId: string, userId: string): boolean {
  const newest = db.getFirstSync<{ created_at: string }>(
    `SELECT created_at FROM shared_messages WHERE book_id = ? AND ${LIVE_ONLY}
     ORDER BY created_at DESC LIMIT 1`,
    bookId, nowIso()
  );
  const upTo = newest?.created_at;
  if (!upTo) return false; // nothing has been said yet

  if (getBookReadState(bookId, userId).read >= upTo) return false;
  setReadMarker(bookId, userId, upTo, 'read');
  return true;
}

/**
 * Record that this device now holds every message it can see — the second
 * tick on the other person's screen.
 *
 * Run after a pull or a realtime insert, across every book at once: a sync
 * brings messages for all of them in one go, and asking per book would mean a
 * query per book on every cycle.
 */
export function markBooksDelivered(userId: string): void {
  const rows = db.getAllSync<{ book_id: string; newest: string }>(
    `SELECT m.book_id AS book_id, MAX(m.created_at) AS newest
     FROM shared_messages m
     LEFT JOIN shared_reads r ON r.book_id = m.book_id AND r.user_id = ?
     WHERE m.sender_id <> ? AND m.created_at > COALESCE(r.delivered_at, '')
     GROUP BY m.book_id`,
    userId, userId
  );
  for (const row of rows) setReadMarker(row.book_id, userId, row.newest, 'delivered');
}

/** Messages in one book from anyone but you that you haven't read. */
export function getUnreadCount(bookId: string, userId: string): number {
  const row = db.getFirstSync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM shared_messages
     WHERE book_id = ? AND sender_id <> ? AND deleted_at IS NULL AND created_at > ?
       AND ${LIVE_ONLY}`,
    bookId, userId, getBookReadState(bookId, userId).read, nowIso()
  );
  return row?.n ?? 0;
}

/**
 * Unread counts for every book at once, keyed by book id.
 *
 * One query rather than one per book: the people list draws every book on the
 * same pass, and a query per row is what turns a list into a stutter.
 */
export function getUnreadCounts(userId: string): Record<string, number> {
  const rows = db.getAllSync<{ book_id: string; n: number }>(
    `SELECT m.book_id AS book_id, COUNT(*) AS n
     FROM shared_messages m
     LEFT JOIN shared_reads r ON r.book_id = m.book_id AND r.user_id = ?
     WHERE m.sender_id <> ? AND m.deleted_at IS NULL
       AND m.created_at > COALESCE(r.last_read_at, '')
       AND (m.expires_at IS NULL OR m.expires_at > ?)
     GROUP BY m.book_id`,
    userId, userId, nowIso()
  );
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.book_id] = row.n;
  return counts;
}

/** The shared pull cursor. Separate from the personal one — different lane. */
export function getSharedCursor(): string | null {
  const row = db.getFirstSync<{ shared_pulled_at: string | null }>(
    'SELECT shared_pulled_at FROM sync_state WHERE id = 1'
  );
  return row?.shared_pulled_at ?? null;
}

export function setSharedCursor(cursor: string | null): void {
  db.runSync('UPDATE sync_state SET shared_pulled_at = ? WHERE id = 1', cursor);
}

// --- Account setup ----------------------------------------------------------

/** The account currently owning this device's local data (from sync_state). */
export function getLocalUserId(): string | null {
  const row = db.getFirstSync<{ user_id: string | null }>(
    'SELECT user_id FROM sync_state WHERE id = 1'
  );
  return row?.user_id ?? null;
}

export function setLocalUserId(userId: string | null): void {
  db.runSync('UPDATE sync_state SET user_id = ? WHERE id = 1', userId);
}

export function getSyncCursor(): string | null {
  const row = db.getFirstSync<{ last_pulled_at: string | null }>(
    'SELECT last_pulled_at FROM sync_state WHERE id = 1'
  );
  return row?.last_pulled_at ?? null;
}

export function setSyncCursor(cursor: string | null): void {
  db.runSync('UPDATE sync_state SET last_pulled_at = ? WHERE id = 1', cursor);
}

/**
 * Erase this device's local data. Used when a different account signs in on a
 * device that already holds someone else's data.
 */
export function wipeLocalData(): void {
  db.withTransactionSync(() => {
    for (const table of SYNC_TABLES) db.execSync(`DELETE FROM ${table}`);
    // Shared books belong to a membership, not to this device — a different
    // account signing in must not inherit the last user's shared ledgers.
    for (const table of SHARED_TABLES) db.execSync(`DELETE FROM ${table}`);
    db.execSync('DELETE FROM shared_profiles');
    db.execSync('DELETE FROM activity_seen');
    db.execSync('DELETE FROM sync_cursors');
    db.execSync('DELETE FROM sync_outbox');
    db.runSync(
      `UPDATE sync_state
       SET user_id = NULL, last_pulled_at = NULL, shared_pulled_at = NULL
       WHERE id = 1`
    );
  });
  notifyDbChanged();
}

/**
 * Claim any unassigned local rows (user_id = '') for an account and queue them
 * for upload. Covers data created before sync existed, so it isn't lost.
 */
export function adoptUnassignedData(userId: string): void {
  const stamp = nowIso();
  db.withTransactionSync(() => {
    for (const table of SYNC_TABLES) {
      const rows = db.getAllSync<{ id: string }>(
        `SELECT id FROM ${table} WHERE user_id = ''`
      );
      if (rows.length === 0) continue;
      db.runSync(`UPDATE ${table} SET user_id = ?, updated_at = ? WHERE user_id = ''`, userId, stamp);
      for (const r of rows) enqueue(table as SyncTable, r.id, 'upsert', stamp);
    }
  });
}

/** Seed the preset categories into a brand-new account and queue them for upload. */
export function seedPresets(userId: string): void {
  const stamp = nowIso();
  db.withTransactionSync(() => {
    PRESET_CATEGORIES.forEach((cat, index) => {
      const id = newId();
      db.runSync(
        `INSERT OR IGNORE INTO categories (id, user_id, name, emoji, type, is_preset, sort, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        id, userId, cat.name, cat.emoji, cat.type, index, stamp
      );
      enqueue('categories', id, 'upsert', stamp);
    });
  });
  notifyDbChanged();
}

/**
 * Add any preset categories the account is missing (matched by name + type),
 * appended after the existing ones. Idempotent, so it's safe to introduce new
 * presets in an app update and have existing accounts pick them up once.
 * Returns how many were added.
 */
export function seedMissingPresets(userId: string): number {
  const stamp = nowIso();
  let added = 0;
  db.withTransactionSync(() => {
    const existing = db.getAllSync<{ name: string; type: string }>(
      'SELECT name, type FROM categories'
    );
    const have = new Set(existing.map((c) => `${c.type}:${c.name.trim().toLowerCase()}`));
    const base = db.getFirstSync<{ next: number }>(
      'SELECT COALESCE(MAX(sort), -1) + 1 AS next FROM categories'
    );
    let sort = base?.next ?? 0;
    for (const cat of PRESET_CATEGORIES) {
      if (have.has(`${cat.type}:${cat.name.trim().toLowerCase()}`)) continue;
      const id = newId();
      db.runSync(
        `INSERT OR IGNORE INTO categories (id, user_id, name, emoji, type, is_preset, sort, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        id, userId, cat.name, cat.emoji, cat.type, sort++, stamp
      );
      enqueue('categories', id, 'upsert', stamp);
      added++;
    }
  });
  if (added > 0) notifyDbChanged();
  return added;
}

// --- Sync apply -------------------------------------------------------------
// Used only by the sync engine to write rows pulled from the server. These do
// NOT touch the outbox (pulled changes must not be re-uploaded) and use
// last-write-wins: a remote row is applied only if it's newer than the local one.

type RemoteRow = Record<string, any> & { id: string; updated_at: string; deleted?: boolean };

function localUpdatedAt(table: AnyTable, id: string): string | null {
  const row = db.getFirstSync<{ updated_at: string }>(
    `SELECT updated_at FROM ${table} WHERE id = ?`,
    id
  );
  return row?.updated_at ?? null;
}

function remoteIsNewer(table: AnyTable, id: string, remoteUpdatedAt: string): boolean {
  const local = localUpdatedAt(table, id);
  if (!local) return true;
  return new Date(remoteUpdatedAt).getTime() >= new Date(local).getTime();
}

/**
 * Apply a batch of pulled rows for a table, resolving conflicts by last-write-wins.
 *
 * `force` puts the server's copy back even when the local one looks newer —
 * for a local change the server has refused for good (an edit to a locked
 * entry), whose newer `updated_at` would otherwise keep it on this phone for
 * ever.
 */
export function applyRemoteRows(
  table: AnyTable,
  rows: RemoteRow[],
  { force = false }: { force?: boolean } = {}
): void {
  if (rows.length === 0) return;
  const cols = columnsFor(table);
  const placeholders = cols.map(() => '?').join(', ');

  db.withTransactionSync(() => {
    for (const row of rows) {
      // A queued local change for this row wins until it's been pushed, so a
      // background pull can never clobber an edit that hasn't synced yet.
      const pending = db.getFirstSync(
        'SELECT 1 AS x FROM sync_outbox WHERE table_name = ? AND row_id = ?',
        table, row.id
      );
      if (pending) continue;

      if (row.deleted) {
        db.runSync(`DELETE FROM ${table} WHERE id = ?`, row.id);
        continue;
      }
      if (!force && !remoteIsNewer(table, row.id, row.updated_at)) continue;
      // `undefined` is what a column the SERVER doesn't have yet looks like
      // after an app update lands before its SQL does. SQLite cannot bind it,
      // so without this the whole pull throws and every table stops syncing —
      // over a column nobody is using yet.
      const values = cols.map((c) => row[c] ?? null);
      // INSERT OR REPLACE (not ON CONFLICT id) so a remote row also wins over a
      // local row that clashes on a secondary UNIQUE key — e.g. the same
      // category name created on two devices before they synced.
      db.runSync(
        `INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`,
        ...values
      );
    }
  });
  notifyDbChanged();
}

/**
 * Row ids of a table still waiting to go up.
 *
 * Screens use this to mark an entry as pending rather than synced. It reads the
 * outbox, which lives in the same database, so the `useQuery` hook re-runs and
 * the mark clears by itself the moment the push succeeds.
 */
export function getPendingRowIds(table: AnyTable): string[] {
  const rows = db.getAllSync<{ row_id: string }>(
    'SELECT row_id FROM sync_outbox WHERE table_name = ?',
    table
  );
  return rows.map((r) => r.row_id);
}

/**
 * How many rows are waiting to go up.
 *
 * Used to tell a write the user made (which is worth a sync) from a write the
 * sync itself made while draining the queue or applying pulled rows (which is
 * not) — every one of those used to schedule another full cycle.
 */
export function outboxCount(): number {
  const row = db.getFirstSync<{ n: number }>('SELECT COUNT(*) AS n FROM sync_outbox');
  return row?.n ?? 0;
}

/**
 * How many of the user's own changes are waiting to go up: the figure shown on
 * the dashboard. Having read a chat is queued as well, but nobody would call
 * that a change.
 */
export function waitingChangeCount(): number {
  const row = db.getFirstSync<{ n: number }>(
    "SELECT COUNT(*) AS n FROM sync_outbox WHERE table_name <> 'shared_reads'"
  );
  return row?.n ?? 0;
}

/** The rows currently queued for upload, oldest first. */
export type OutboxEntry = { seq: number; table_name: AnyTable; row_id: string; op: 'upsert' | 'delete' };

export function getOutbox(): OutboxEntry[] {
  return db.getAllSync<OutboxEntry>(
    'SELECT seq, table_name, row_id, op FROM sync_outbox ORDER BY seq ASC'
  );
}

/** Read a single row as a plain object for upload, or null if it's gone. */
export function getRowForUpload(table: AnyTable, id: string): Record<string, any> | null {
  return db.getFirstSync<Record<string, any>>(`SELECT * FROM ${table} WHERE id = ?`, id);
}

export function removeOutboxEntry(seq: number): void {
  db.runSync('DELETE FROM sync_outbox WHERE seq = ?', seq);
}

// Ensure the schema exists before any query runs (idempotent).
try {
  migrate();
} catch (e) {
  dbInitError = e instanceof Error ? e.message : String(e);
}
