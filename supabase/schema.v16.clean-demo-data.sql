-- ============================================================
-- NODAAR TEAM HUB — SCHEMA V16: REMOVE ALL DEMO DATA & RECORDS
-- + Admin Delete RLS Policies + Library Recursion Timeout Fix
-- Run in Supabase SQL Editor (safe & idempotent).
--
-- Preserves:
--   • Real user accounts (public.profiles / auth.users)
--   • 3 Core Units (Product Operations, User Acquisition, Internal Operations)
--   • Unit memberships & roles (public.unit_members, public.positions)
--   • Official & Unit chat channels (public.channels, public.channel_members)
--   • Score criteria weights & workspace deadline (public.score_criteria, public.org_settings)
--   • Current active weekly/monthly periods
--
-- Removes:
--   • All demo/test daily reports, tasks, task updates, OKRs, key results
--   • All demo/test meetings, meeting attendance & meeting participant rows
--   • All demo/test weekly ideas & problems, weekly/monthly scores
--   • All demo/test library items, leave requests, calendar events
--   • All demo/test channel chat posts, legacy demo channels & demo WhatsApp links
--   • All demo/test notifications, audit log entries & old demo periods
-- ============================================================

-- 1. Fix Library RLS recursion timeout for non-admin members
--    (can_see_library_item reads library_grants, whose SELECT policy called
--     can_see_library_item without SECURITY DEFINER, causing statement timeout 57014)
create or replace function public.can_see_library_item(item_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.library_grants g
    where g.item_id = can_see_library_item.item_id
      and (g.scope = 'everyone'
           or g.scope = 'member:' || coalesce(auth.uid()::text, '')
           or (g.scope like 'unit:%' and exists (
                select 1 from public.unit_members m
                where m.unit_id::text = substring(g.scope from 6)
                  and m.user_id = auth.uid())))
  );
$$;

-- 2. Ensure Admins have explicit DELETE RLS policies on all record tables
drop policy if exists "daily admin delete" on public.daily_reports;
create policy "daily admin delete" on public.daily_reports for delete
  using (public.is_admin_uid(auth.uid()));

drop policy if exists "weekly_scores admin delete" on public.weekly_scores;
create policy "weekly_scores admin delete" on public.weekly_scores for delete
  using (public.is_admin_uid(auth.uid()));

drop policy if exists "monthly_scores admin delete" on public.monthly_scores;
create policy "monthly_scores admin delete" on public.monthly_scores for delete
  using (public.is_admin_uid(auth.uid()));

drop policy if exists "leave admin delete" on public.leave_requests;
create policy "leave admin delete" on public.leave_requests for delete
  using (public.is_admin_uid(auth.uid()));

drop policy if exists "notifications owner or admin delete" on public.notifications;
create policy "notifications owner or admin delete" on public.notifications for delete
  using (auth.uid() = user_id or public.is_admin_uid(auth.uid()));

drop policy if exists "calendar_events admin write" on public.calendar_events;
create policy "calendar_events admin write" on public.calendar_events for all
  using (public.is_admin_uid(auth.uid()))
  with check (public.is_admin_uid(auth.uid()));

drop policy if exists "audit admin delete" on public.audit_log;
create policy "audit admin delete" on public.audit_log for delete
  using (public.is_admin_uid(auth.uid()));

-- 2b. Allow ensure_current_periods() to run from Supabase SQL Editor (where auth.uid() is null and auth.role() is not 'anon')
create or replace function public.ensure_current_periods()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  lagos_today date := (now() at time zone 'Africa/Lagos')::date;
  iso_yr int := extract(isoyear from lagos_today)::int;
  iso_wk int := extract(week from lagos_today)::int;
  wk_label text := iso_yr::text || '-W' || lpad(iso_wk::text, 2, '0');
  wk_start date := date_trunc('week', lagos_today)::date;
  wk_end date := (date_trunc('week', lagos_today)::date + 6);
  mo_label text := to_char(lagos_today, 'YYYY-MM');
  mo_start date := date_trunc('month', lagos_today)::date;
  mo_end date := (date_trunc('month', lagos_today) + interval '1 month - 1 day')::date;
  wk_id uuid;
  mo_id uuid;
begin
  if auth.uid() is null and coalesce(auth.role(), '') = 'anon' then
    raise exception 'Authentication required';
  end if;

  insert into public.periods (type, label, start_date, end_date, locked)
  values ('weekly', wk_label, wk_start, wk_end, false)
  on conflict (type, label) do update set label = excluded.label
  returning id into wk_id;

  insert into public.periods (type, label, start_date, end_date, locked)
  values ('monthly', mo_label, mo_start, mo_end, false)
  on conflict (type, label) do update set label = excluded.label
  returning id into mo_id;

  return jsonb_build_object(
    'weekly_id', wk_id,
    'weekly_label', wk_label,
    'monthly_id', mo_id,
    'monthly_label', mo_label
  );
end;
$$;

-- 3. Admin RPC to purge demo / activity records (either all or before a cutoff timestamp)
create or replace function public.admin_purge_demo_records(p_cutoff timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller uuid := auth.uid();
  v_role text := coalesce(auth.role(), '');
  v_today date := (now() at time zone 'Africa/Lagos')::date;
  v_month_start date := date_trunc('month', v_today)::date;
begin
  -- Block anonymous API calls; allow SQL Editor (v_caller is null and v_role <> 'anon') or authenticated Admin
  if v_role = 'anon' or (v_caller is not null and not public.is_admin_uid(v_caller)) then
    raise exception 'Only administrators can clear workspace records.';
  end if;

  if p_cutoff is null then
    -- Full clean slate of all operational/activity records
    delete from public.task_updates where true;
    delete from public.task_assignees where true;
    delete from public.tasks where true;

    delete from public.key_results where true;
    delete from public.okrs where true;

    delete from public.meeting_attendance where true;
    if to_regclass('public.meeting_participants') is not null then
      execute 'delete from public.meeting_participants where true';
    end if;
    delete from public.meetings where true;

    delete from public.daily_reports where true;
    delete from public.weekly_feedback where true;
    delete from public.weekly_scores where true;
    delete from public.monthly_scores where true;
    if to_regclass('public.member_scores') is not null then
      execute 'delete from public.member_scores where true';
    end if;

    delete from public.library_grants where true;
    delete from public.library_items where true;

    delete from public.leave_requests where true;
    delete from public.calendar_events where true;

    delete from public.channel_updates where true;
    delete from public.notifications where true;
    delete from public.audit_log where true;
  else
    -- Cutoff-scoped purge (removes only pre-cutoff demo/seed records, preserving any newer real work)
    delete from public.task_updates where created_at < p_cutoff;
    delete from public.task_assignees where task_id in (select id from public.tasks where created_at < p_cutoff);
    delete from public.tasks where created_at < p_cutoff;

    delete from public.key_results where created_at < p_cutoff or okr_id in (select id from public.okrs where created_at < p_cutoff);
    delete from public.okrs where created_at < p_cutoff;

    delete from public.meeting_attendance
     where created_at < p_cutoff
        or (reviewed_at is not null and reviewed_at < p_cutoff)
        or meeting_id not in (select id from public.meetings where created_at >= p_cutoff);
    if to_regclass('public.meeting_participants') is not null then
      execute 'delete from public.meeting_participants where created_at < $1' using p_cutoff;
    end if;
    delete from public.meetings where created_at < p_cutoff;

    delete from public.daily_reports where submitted_at < p_cutoff;
    delete from public.weekly_feedback where created_at < p_cutoff;
    delete from public.weekly_scores where scored_at < p_cutoff;
    delete from public.monthly_scores where scored_at < p_cutoff;

    delete from public.library_grants where item_id in (select id from public.library_items where created_at < p_cutoff);
    delete from public.library_items where created_at < p_cutoff;

    delete from public.leave_requests where created_at < p_cutoff;
    delete from public.calendar_events where created_at < p_cutoff;

    delete from public.channel_updates where created_at < p_cutoff;
    delete from public.notifications where created_at < p_cutoff;
    delete from public.audit_log where created_at < p_cutoff;
  end if;

  -- Remove legacy demo channels & fake seeded WhatsApp groups
  delete from public.channels
   where name in ('engineering-tech', 'product-design', 'growth-marketing', 'executive-leadership');

  if to_regclass('public.whatsapp_groups') is not null then
    execute $sql$
      delete from public.whatsapp_groups
       where id in ('wa_all_team', 'wa_engineering', 'wa_design', 'wa_marketing', 'wa_executive')
          or url like 'https://chat.whatsapp.com/invites/nodaar-%'
    $sql$;
  end if;

  -- Remove old seeded demo periods from previous months that have no remaining references
  delete from public.periods p
   where p.end_date < v_month_start
     and not exists (select 1 from public.okrs o where o.period_id = p.id)
     and not exists (select 1 from public.weekly_feedback f where f.period_id = p.id)
     and not exists (select 1 from public.weekly_scores ws where ws.period_id = p.id)
     and not exists (select 1 from public.monthly_scores ms where ms.period_id = p.id);

  -- Ensure current active weekly & monthly periods exist cleanly
  if exists (select 1 from pg_proc where proname = 'ensure_current_periods') then
    perform public.ensure_current_periods();
  end if;

  -- Ensure each of the 3 real units has its own clean unit channel
  insert into public.channels (name, display_name, description, icon, is_private, kind, unit_id)
  select
    'unit-' || lower(regexp_replace(u.name, '[^a-zA-Z0-9]+', '-', 'g')),
    u.name,
    coalesce(u.description, 'Private unit channel for ' || u.name),
    '🏢',
    true,
    'unit',
    u.id
  from public.units u
  where not exists (select 1 from public.channels c where c.unit_id = u.id)
  on conflict (name) do nothing;

  return jsonb_build_object('ok', true, 'purged_at', now());
end;
$$;

grant execute on function public.admin_purge_demo_records(timestamptz) to authenticated;

-- 4. Execute immediate full demo cleanup right now when run in SQL Editor!
select public.admin_purge_demo_records(null);
