-- Member access for shared books — run in the Supabase SQL editor AFTER
-- shared-books.sql, entry-order.sql and entry-safety.sql. Safe to re-run.
--
-- The person who created a book (its owner) decides what the person who joined
-- may do in it:
--
--   'write'  read and write — the default, and what every existing book gets
--   'read'   read only — no adding, editing, deleting, reordering or renaming
--
-- The app hides the buttons, but the rule is enforced HERE, because a phone
-- can be offline when the setting changes and still believe it may write. Its
-- entries are refused with BOOK_READ_ONLY when they arrive, and the app then
-- puts the server's copy back and says so (see sync/engine.ts).
--
-- NO REQUESTS IN A READ-ONLY BOOK. Normally an entry older than 24 hours only
-- changes once the other member approves (entry-safety.sql). A member who can
-- only read has no say in the record, so there the owner's edits and deletes
-- apply at once, and the activity log shows both of them what changed. Back on
-- 'write', the lock and the requests are back too.
--
-- WHAT READ ONLY LEAVES ALONE: the chat.

-- 1) The setting --------------------------------------------------------------

alter table public.shared_books
  add column if not exists member_access text not null default 'write';

alter table public.shared_books drop constraint if exists shared_books_member_access_check;
alter table public.shared_books add constraint shared_books_member_access_check
  check (member_access in ('read', 'write'));

-- No UPDATE grant on the column, on purpose: any member may update the columns
-- they are granted, so the only way to this one is the function below.

/** Set what the other member may do. Owner only. */
create or replace function public.set_book_access(p_book_id text, p_access text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'NOT_SIGNED_IN';
  end if;
  if p_access is null or p_access not in ('read', 'write') then
    raise exception 'BAD_ACCESS';
  end if;

  -- Not once they have left: nobody could undo it (see section 4).
  update public.shared_books b
     set member_access = p_access
   where b.id = p_book_id and b.owner_id = auth.uid()
     and public.is_book_member(p_book_id);
  if not found then
    raise exception 'NOT_OWNER';
  end if;

  -- Whatever the owner was waiting on needs nobody's approval any more. The
  -- member's own requests stay: the owner can still say yes or no to those.
  if p_access = 'read' then
    update public.shared_entry_requests r
       set status = 'cancelled', decided_at = now()
     where r.book_id = p_book_id and r.requester_id = auth.uid() and r.status = 'pending';
  end if;
end;
$$;

/** True when the book is read only for whoever is calling. */
create or replace function public.book_is_read_only(p_book_id text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.shared_books b
     where b.id = p_book_id
       and b.member_access = 'read'
       and b.owner_id is distinct from auth.uid()
  );
$$;

-- 2) Entries ------------------------------------------------------------------
--
-- Named so it runs before entry_guard (triggers fire in name order): "this
-- book is read only" is the answer to give before "this entry is locked",
-- which the app would turn into a change request.
--
-- Checked against auth.uid() rather than the database role, so it also covers
-- reorder_entries(), which runs as its owner.

create or replace function public.guard_entry_access()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- No auth.uid() is the SQL editor or a server job, not a member.
  if auth.uid() is not null
     and public.book_is_read_only(case when tg_op = 'UPDATE' then old.book_id else new.book_id end) then
    raise exception 'BOOK_READ_ONLY';
  end if;
  return new;
end;
$$;

drop trigger if exists entry_access on public.shared_entries;
create trigger entry_access before insert or update on public.shared_entries
  for each row execute function public.guard_entry_access();

-- Requests: the member can't make one, and the owner has no need to. The app
-- doesn't offer either; this answers a phone whose copy is behind.
create or replace function public.guard_request_access()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.book_is_read_only(new.book_id) then
    raise exception 'BOOK_READ_ONLY';
  end if;
  if exists (
    select 1 from public.shared_books b
     where b.id = new.book_id and b.owner_id = new.requester_id and b.member_access = 'read'
  ) then
    raise exception 'NO_APPROVAL_NEEDED';
  end if;
  return new;
end;
$$;

drop trigger if exists request_access on public.shared_entry_requests;
create trigger request_access before insert on public.shared_entry_requests
  for each row execute function public.guard_request_access();

-- The 24-hour lock, letting the owner of a read-only book through. The same
-- function as in entry-safety.sql, which explains it — change both together.
create or replace function public.guard_shared_entry()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_problem text;
  v_content boolean;
begin
  if tg_op = 'INSERT' then
    new.posted_at := now();
    v_problem := public.entry_values_problem(
      new.book_id, new.amount, new.note, new.day, new.payer_id);
    if v_problem is not null then
      raise exception '%', v_problem;
    end if;
    return new;
  end if;

  -- What an entry IS never changes: moving it to another book, or rewriting
  -- who wrote it or when, would be a new entry dressed up as an old one.
  new.book_id    := old.book_id;
  new.author_id  := old.author_id;
  new.created_at := old.created_at;
  new.posted_at  := coalesce(old.posted_at, new.posted_at);

  v_content := new.amount   is distinct from old.amount
            or new.note     is distinct from old.note
            or new.day      is distinct from old.day
            or new.payer_id is distinct from old.payer_id;

  if v_content then
    v_problem := public.entry_values_problem(
      new.book_id,
      case when new.amount   is distinct from old.amount   then new.amount end,
      case when new.note     is distinct from old.note     then new.note end,
      case when new.day      is distinct from old.day      then new.day end,
      case when new.payer_id is distinct from old.payer_id then new.payer_id end);
    if v_problem is not null then
      raise exception '%', v_problem;
    end if;
  end if;

  -- The lock. Content changes, deletes and restores all count; `sort` alone
  -- (reordering) and a re-upload of an unchanged row do not.
  --
  -- Not for the owner of a book that is read only for the other member
  -- (book-access.sql): there is nobody to ask, so the change simply goes into
  -- the activity log. Read through to_jsonb because the column doesn't exist
  -- until that file has been run.
  if current_user in ('authenticated', 'anon')
     and (v_content or new.deleted is distinct from old.deleted)
     and now() > old.posted_at + interval '24 hours'
     and not exists (
       select 1 from public.shared_books b
        where b.id = old.book_id
          and b.owner_id = auth.uid()
          and to_jsonb(b) ->> 'member_access' = 'read'
     ) then
    raise exception 'ENTRY_LOCKED';
  end if;

  return new;
end;
$$;

-- 3) The book's name ------------------------------------------------------------

create or replace function public.guard_book_name()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if auth.uid() is not null and public.book_is_read_only(old.id) then
    raise exception 'BOOK_READ_ONLY';
  end if;
  return new;
end;
$$;

drop trigger if exists book_name_access on public.shared_books;
create trigger book_name_access before update on public.shared_books
  for each row when (old.name is distinct from new.name)
  execute function public.guard_book_name();

-- 4) When the owner leaves -------------------------------------------------------
--
-- Only the owner can change the setting, so a book they walk out of must not
-- stay read only: the member left behind could never write in it again.

create or replace function public.open_book_when_owner_leaves()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.shared_books b
     set member_access = 'write'
   where b.id = new.book_id and b.owner_id = new.user_id and b.member_access = 'read';
  return null;
end;
$$;

drop trigger if exists owner_left_access on public.shared_book_members;
create trigger owner_left_access after update on public.shared_book_members
  for each row when (new.deleted and not old.deleted)
  execute function public.open_book_when_owner_leaves();

-- 5) Books already read only -----------------------------------------------------
-- What sections 1 and 4 do from now on, for books set before this was run.

update public.shared_books b
   set member_access = 'write'
 where b.member_access = 'read'
   and not exists (
     select 1 from public.shared_book_members m
      where m.book_id = b.id and m.user_id = b.owner_id and not m.deleted
   );

update public.shared_entry_requests r
   set status = 'cancelled', decided_at = now()
  from public.shared_books b
 where b.id = r.book_id and b.member_access = 'read'
   and r.requester_id = b.owner_id and r.status = 'pending';

-- 6) Who may call what ----------------------------------------------------------

revoke all on function public.set_book_access(text, text) from public, anon;
grant execute on function public.set_book_access(text, text) to authenticated;
-- Callable because the triggers above run as the client.
revoke all on function public.book_is_read_only(text) from public, anon;
grant execute on function public.book_is_read_only(text) to authenticated;
revoke all on function public.guard_entry_access() from public, anon, authenticated;
revoke all on function public.guard_request_access() from public, anon, authenticated;
revoke all on function public.guard_shared_entry() from public, anon, authenticated;
revoke all on function public.guard_book_name() from public, anon, authenticated;
revoke all on function public.open_book_when_owner_leaves() from public, anon, authenticated;

-- 7) Did it work? ---------------------------------------------------------------
-- Expect four triggers, and how many books are on each setting.

select tgname as trigger_name, tgrelid::regclass as on_table
  from pg_trigger
 where tgname in ('entry_access', 'request_access', 'book_name_access', 'owner_left_access')
 order by tgname;

select member_access, count(*) as books from public.shared_books group by member_access;
