-- The daily "Track today's spending" reminder, sent by the server — run in
-- the Supabase SQL editor AFTER notifications.sql. Safe to re-run.
--
-- WHY THE SERVER. The reminder used to be an alarm the app left with Android.
-- Many phones throw those away when the app is swiped off or put to sleep to
-- save battery, so it never rang, while every shared-book notification, which
-- comes from here, got through. Now it takes the same road as those.
--
-- Until this has been run, the app keeps using the phone's own alarm. Once it
-- has, each phone hands its reminder over the next time Spendly is opened and
-- drops the alarm, so nobody is reminded twice.

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

-- 1) When each phone wants it --------------------------------------------------
--
-- `remind_at` is minutes after midnight UTC, or null for no reminder. The app
-- works it out from the time picked on the phone, so the server needs to know
-- nothing about time zones.
--
-- `reminded_at` is the server's own note of the last one. It starts at "now",
-- and is set to "now" whenever the time changes, so picking 6 PM at 6:05 PM
-- means tomorrow rather than at once.

alter table public.push_tokens add column if not exists remind_at   smallint;
alter table public.push_tokens add column if not exists reminded_at timestamptz not null default now();

alter table public.push_tokens drop constraint if exists push_tokens_remind_at_check;
alter table public.push_tokens add constraint push_tokens_remind_at_check
  check (remind_at between 0 and 1439);

create or replace function public.restart_daily_reminder()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.reminded_at := now();
  return new;
end;
$$;

drop trigger if exists restart_daily_reminder on public.push_tokens;
create trigger restart_daily_reminder before update on public.push_tokens
  for each row when (old.remind_at is distinct from new.remind_at)
  execute function public.restart_daily_reminder();

-- 2) Sending -------------------------------------------------------------------

/**
 * Send the reminder to every phone whose time has come round since its last
 * one. Returns how many. One that is more than half an hour late is skipped:
 * after an outage, tomorrow's is better than one at a random hour.
 */
create or replace function public.send_daily_reminders()
returns integer
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_tokens text[];
begin
  with today as (
    select t.id,
           date_trunc('day', now(), 'UTC') + t.remind_at * interval '1 minute' as at
      from public.push_tokens t
     where t.remind_at is not null and not t.deleted
  ), due as (
    -- Before today's time, the latest one was yesterday's.
    select id, case when at > now() then at - interval '1 day' else at end as at
      from today
  ), sent as (
    update public.push_tokens t
       set reminded_at = now()
      from due
     where t.id = due.id
       and t.reminded_at < due.at
       and due.at > now() - interval '30 minutes'
    returning t.id
  )
  select array_agg(id) into v_tokens from sent;

  -- Expo takes at most 100 phones a request.
  for i in 1 .. coalesce(array_length(v_tokens, 1), 0) by 100 loop
    perform net.http_post(
      url     := 'https://exp.host/--/api/v2/push/send',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'accept', 'application/json'
      ),
      body    := jsonb_build_object(
        'to', to_jsonb(v_tokens[i : i + 99]),
        'title', 'Track today’s spending',
        'body', 'Add what you spent today so your balance stays accurate.',
        -- Must match the reminder channel in lib/notifications.ts.
        'channelId', 'reminders-v2',
        'priority', 'high',
        -- A phone that is off for the evening shouldn't get it at breakfast.
        'ttl', 10800,
        'tag', 'daily-reminder',
        'data', jsonb_build_object('type', 'reminder')
      )
    );
  end loop;

  return coalesce(array_length(v_tokens, 1), 0);
end;
$$;

revoke all on function public.send_daily_reminders() from public, anon, authenticated;
revoke all on function public.restart_daily_reminder() from public, anon, authenticated;

-- 3) Every five minutes ----------------------------------------------------------
-- Scheduling under the same name replaces the job, so re-running adds nothing.

select cron.schedule(
  'spendly-daily-reminder',
  '*/5 * * * *',
  'select public.send_daily_reminders()'
);

-- 4) Did it work? ------------------------------------------------------------------
-- Expect one active job, then your phones. `remind_at_utc` fills in once the
-- updated app has been opened on a phone with the reminder on.

select jobname, schedule, active from cron.job where jobname = 'spendly-daily-reminder';

select platform,
       to_char(make_interval(mins => remind_at), 'HH24:MI') as remind_at_utc,
       reminded_at
  from public.push_tokens
 where not deleted
 order by updated_at desc;
