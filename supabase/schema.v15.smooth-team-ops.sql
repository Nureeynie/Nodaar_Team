-- ============================================================
-- NODAAR TEAM HUB — PHASE 10 (v15): Smooth Team Operations & Meeting Attendance Model
-- Fixes:
-- 1. Post-meeting attendance & report model on meeting_attendance:
--      clock_in, clock_out, stayed_till_close, understanding,
--      contribution, feedback, absence_reason, submitted_at
-- 2. Member RLS write policies on meeting_attendance & weekly_feedback
--    (previously members were blocked by RLS from submitting meeting
--    reports or resubmitting rejected weekly ideas/problems!)
-- 3. Automatic weekly & monthly period provisioning RPC (ensure_current_periods)
--    so members are never blocked by missing weekly periods.
-- 4. Optional mood & hours_worked columns on daily_reports.
-- ============================================================

-- ─────────────────────────────────────────────────────────────
-- 1. EXTEND meeting_attendance WITH CLOCK-IN / CLOCK-OUT & UNDERSTANDING
-- ─────────────────────────────────────────────────────────────
alter table public.meeting_attendance add column if not exists clock_in text;
alter table public.meeting_attendance add column if not exists clock_out text;
alter table public.meeting_attendance add column if not exists stayed_till_close boolean default true;
alter table public.meeting_attendance add column if not exists understanding text;
alter table public.meeting_attendance add column if not exists contribution text;
alter table public.meeting_attendance add column if not exists feedback text;
alter table public.meeting_attendance add column if not exists absence_reason text;
alter table public.meeting_attendance add column if not exists submitted_at timestamptz default now();
alter table public.meeting_attendance add column if not exists created_at timestamptz default now();

-- Allow members to insert and update their own meeting attendance report
drop policy if exists "meeting_attendance member insert" on public.meeting_attendance;
create policy "meeting_attendance member insert" on public.meeting_attendance
  for insert with check (auth.uid() = user_id or public.is_admin_uid(auth.uid()));

drop policy if exists "meeting_attendance member update" on public.meeting_attendance;
create policy "meeting_attendance member update" on public.meeting_attendance
  for update using (auth.uid() = user_id or public.is_admin_uid(auth.uid()))
  with check (auth.uid() = user_id or public.is_admin_uid(auth.uid()));

-- ─────────────────────────────────────────────────────────────
-- 2. FIX weekly_feedback MEMBER UPDATE POLICY (allow editing Submitted/Rejected)
-- ─────────────────────────────────────────────────────────────
drop policy if exists "feedback update own-open" on public.weekly_feedback;
drop policy if exists "feedback update own-editable" on public.weekly_feedback;
create policy "feedback update own-editable" on public.weekly_feedback
  for update
  using (auth.uid() = user_id and status in ('Open', 'Submitted', 'Rejected', 'Dismissed'))
  with check (auth.uid() = user_id);

-- ─────────────────────────────────────────────────────────────
-- 3. EXTEND daily_reports WITH OPTIONAL MOOD & HOURS WORKED
-- ─────────────────────────────────────────────────────────────
alter table public.daily_reports add column if not exists mood int check (mood is null or (mood between 1 and 5));
alter table public.daily_reports add column if not exists hours_worked numeric(4,1) check (hours_worked is null or (hours_worked between 0 and 24));

-- Fix daily report review notification deep-link tab ('report', not 'reports')
create or replace function public.trg_notify_report_review()
returns trigger language plpgsql security definer as $$
begin
  if TG_OP = 'UPDATE' and new.status <> old.status and new.status in ('Approved','Rejected','Scored') then
    perform public.notify_user(new.user_id, 'report', 'Daily report ' || new.status || ' (' || new.report_date::text || ')', new.review_note, 'report');
  end if;
  return new;
end $$;

-- ─────────────────────────────────────────────────────────────
-- 4. AUTO-PROVISION CURRENT WEEKLY & MONTHLY PERIODS RPC
--    Callable by any authenticated user so Weekly Idea & Problem
--    and Score Sheets always have an active period ready.
-- ─────────────────────────────────────────────────────────────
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
