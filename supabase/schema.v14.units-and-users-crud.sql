-- ============================================================
-- NODAAR TEAM HUB — PHASE 9 (v14):
-- 1. Standardize organizational units to the 3 official units:
--      - Product Operations (Technology & Product Unit)
--      - User Acquisition
--      - Internal Operations
-- 2. Full Admin User CRUD policies & RPCs:
--      - Admin profile delete policy & safe FK cleanup
--      - admin_delete_user(target_user_id uuid)
--      - admin_reset_user_password(target_user_id uuid, new_password text)
--      - admin_update_user_email(target_user_id uuid, new_email text)
-- ============================================================

create extension if not exists "pgcrypto";

-- ─────────────────────────────────────────────────────────────
-- 1. STANDARDIZE UNITS TO THE 3 CORE ORGANIZATIONAL UNITS
--    Preserves existing member assignments, tasks, meetings & OKRs
-- ─────────────────────────────────────────────────────────────
do $$
declare
  default_lead uuid;
  ops_id uuid;
  acq_id uuid;
  prod_id uuid;
begin
  select id into default_lead
    from public.profiles
   where access_level = 'Admin' and active = true
   order by created_at asc
   limit 1;

  -- A) Internal Operations (migrate legacy "Operations" in-place if present)
  select id into ops_id from public.units where lower(name) = 'internal operations' limit 1;
  if ops_id is null then
    select id into ops_id from public.units where lower(name) = 'operations' limit 1;
    if ops_id is not null then
      update public.units
         set name = 'Internal Operations',
             description = 'Internal operations, day-to-day team coordination, supplier & service delivery, finance, and logistics.'
       where id = ops_id;
    else
      insert into public.units (name, description, lead_id)
      values (
        'Internal Operations',
        'Internal operations, day-to-day team coordination, supplier & service delivery, finance, and logistics.',
        default_lead
      )
      returning id into ops_id;
    end if;
  end if;

  -- Sync unit channel display name for Internal Operations
  update public.channels
     set display_name = 'Internal Operations',
         description = 'Private unit channel for Internal Operations'
   where unit_id = ops_id;

  -- B) User Acquisition (migrate legacy "Growth" or "Users Acquisition" in-place if present)
  select id into acq_id from public.units where lower(name) in ('user acquisition', 'users acquisition') limit 1;
  if acq_id is null then
    select id into acq_id from public.units where lower(name) in ('growth', 'marketing', 'users') limit 1;
    if acq_id is not null then
      update public.units
         set name = 'User Acquisition',
             description = 'User and reseller acquisition, growth campaigns, onboarding, and customer retention.'
       where id = acq_id;
    else
      insert into public.units (name, description, lead_id)
      values (
        'User Acquisition',
        'User and reseller acquisition, growth campaigns, onboarding, and customer retention.',
        default_lead
      )
      returning id into acq_id;
    end if;
  else
    update public.units
       set name = 'User Acquisition',
           description = coalesce(nullif(description, ''), 'User and reseller acquisition, growth campaigns, onboarding, and customer retention.')
     where id = acq_id;
  end if;

  -- Sync unit channel display name for User Acquisition
  update public.channels
     set display_name = 'User Acquisition',
         description = 'Private unit channel for User Acquisition'
   where unit_id = acq_id;

  -- C) Product Operations (Technology & Product Unit)
  select id into prod_id from public.units where lower(name) like 'product operations%' or lower(name) in ('technology', 'product') limit 1;
  if prod_id is not null then
    update public.units
       set name = 'Product Operations',
           description = 'Technology & product unit — software engineering, platform architecture, product development, and technical operations.'
     where id = prod_id;
  else
    insert into public.units (name, description, lead_id)
    values (
      'Product Operations',
      'Technology & product unit — software engineering, platform architecture, product development, and technical operations.',
      default_lead
    )
    returning id into prod_id;
  end if;

  -- Sync unit channel display name for Product Operations
  update public.channels
     set display_name = 'Product Operations',
         description = 'Private unit channel for Product Operations (Technology)'
   where unit_id = prod_id;
end $$;

-- ─────────────────────────────────────────────────────────────
-- 2. ADMIN USER DELETE POLICY & SAFE USER CRUD RPC FUNCTIONS
-- ─────────────────────────────────────────────────────────────
drop policy if exists "Admins can delete profiles" on public.profiles;
create policy "Admins can delete profiles" on public.profiles
  for delete using (public.is_admin_uid(auth.uid()));

-- Guard last admin against deletion as well
create or replace function public.prevent_last_admin_delete()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  admin_count int;
begin
  if old.access_level = 'Admin' and coalesce(old.active, true) = true then
    select count(*) into admin_count
      from public.profiles
     where access_level = 'Admin'
       and coalesce(active, true) = true
       and id <> old.id;
    if admin_count = 0 then
      raise exception 'Cannot delete the last remaining active administrator.';
    end if;
  end if;
  return old;
end $$;

drop trigger if exists trg_last_admin_delete on public.profiles;
create trigger trg_last_admin_delete
  before delete on public.profiles
  for each row execute function public.prevent_last_admin_delete();

-- RPC: Permanently delete a user account (cleans nullable FK references + deletes auth.users & public.profiles)
create or replace function public.admin_delete_user(target_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  target_access text;
  target_active boolean;
  remaining_admins int;
begin
  if not public.is_admin_uid(auth.uid()) then
    raise exception 'Only administrators can delete user accounts.';
  end if;

  if target_user_id is null then
    raise exception 'Target user ID is required.';
  end if;

  if target_user_id = auth.uid() then
    raise exception 'You cannot delete your own active administrator account.';
  end if;

  select access_level, coalesce(active, true)
    into target_access, target_active
    from public.profiles
   where id = target_user_id;

  if target_access = 'Admin' and target_active then
    select count(*) into remaining_admins
      from public.profiles
     where access_level = 'Admin'
       and coalesce(active, true) = true
       and id <> target_user_id;
    if remaining_admins = 0 then
      raise exception 'Cannot delete the last remaining active administrator.';
    end if;
  end if;

  -- Nullify non-cascading references safely before deletion
  update public.units set lead_id = null where lead_id = target_user_id;
  update public.tasks set assignee_id = null where assignee_id = target_user_id;
  update public.tasks set created_by = null where created_by = target_user_id;
  update public.task_assignees set assigned_by = null where assigned_by = target_user_id;
  update public.daily_reports set reviewed_by = null where reviewed_by = target_user_id;
  update public.leave_requests set reviewed_by = null where reviewed_by = target_user_id;
  update public.periods set locked_by = null where locked_by = target_user_id;
  update public.weekly_scores set scored_by = null where scored_by = target_user_id;
  update public.monthly_scores set scored_by = null where scored_by = target_user_id;
  update public.meetings set organizer_id = null where organizer_id = target_user_id;
  update public.meeting_attendance set reviewed_by = null where reviewed_by = target_user_id;
  update public.weekly_feedback set reviewed_by = null where reviewed_by = target_user_id;
  update public.okrs set owner_id = null where owner_id = target_user_id;
  update public.library_items set added_by = null where added_by = target_user_id;
  update public.audit_log set actor_id = null where actor_id = target_user_id;

  -- Delete from public.profiles & auth.users
  delete from public.profiles where id = target_user_id;
  delete from auth.users where id = target_user_id;

  return true;
end;
$$;

-- RPC: Admin reset user temporary password without requiring service_role in browser
create or replace function public.admin_reset_user_password(target_user_id uuid, new_password text)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not public.is_admin_uid(auth.uid()) then
    raise exception 'Only administrators can reset user passwords.';
  end if;

  if new_password is null or char_length(new_password) < 6 then
    raise exception 'Password must be at least 6 characters.';
  end if;

  update auth.users
     set encrypted_password = crypt(new_password, gen_salt('bf')),
         updated_at = now()
   where id = target_user_id;

  update public.profiles
     set must_change_password = true
   where id = target_user_id;

  return true;
end;
$$;

-- RPC: Admin update user email across both auth.users and public.profiles
create or replace function public.admin_update_user_email(target_user_id uuid, new_email text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  clean_email text;
begin
  if not public.is_admin_uid(auth.uid()) then
    raise exception 'Only administrators can update user emails.';
  end if;

  clean_email := lower(trim(coalesce(new_email, '')));
  if clean_email = '' or position('@' in clean_email) = 0 then
    raise exception 'A valid email address is required.';
  end if;

  if exists (select 1 from auth.users where lower(email) = clean_email and id <> target_user_id) then
    raise exception 'Another account is already registered with this email.';
  end if;

  update auth.users
     set email = clean_email,
         email_confirmed_at = coalesce(email_confirmed_at, now()),
         updated_at = now()
   where id = target_user_id;

  update public.profiles
     set email = clean_email
   where id = target_user_id;

  return true;
end;
$$;
