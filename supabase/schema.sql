-- Sarcopenia Service: database schema for Supabase (PostgreSQL).
-- Run the whole file in Supabase > SQL Editor > New query > Run.
-- Safe to run again after changes: every statement is idempotent.
--
-- Access model: anyone may sign up, which creates a 'pending' row in public.staff.
-- Only 'approved' staff can read or write patient data. Admins (role = 'admin')
-- approve, suspend and promote staff and reset passwords through the admin_* functions.
-- The first admin is set by hand; see README.md.

-- Staff ---------------------------------------------------------------------

create table if not exists public.staff (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  created_at   timestamptz not null default now()
);

alter table public.staff add column if not exists email text;
alter table public.staff add column if not exists status text not null default 'pending'
  check (status in ('pending', 'approved', 'rejected', 'suspended'));
alter table public.staff add column if not exists role text not null default 'staff'
  check (role in ('staff', 'admin'));
alter table public.staff add column if not exists decided_by uuid references auth.users (id) on delete set null;
alter table public.staff add column if not exists decided_at timestamptz;

alter table public.staff enable row level security;

create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.staff where user_id = auth.uid() and status = 'approved');
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.staff
                 where user_id = auth.uid() and status = 'approved' and role = 'admin');
$$;

revoke all on function public.is_staff() from public, anon;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_staff() to authenticated;
grant execute on function public.is_admin() to authenticated;

drop policy if exists "staff can read own row" on public.staff;
create policy "staff can read own row" on public.staff
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

-- Every new sign-up gets a pending staff row.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.staff (user_id, email, display_name)
  values (new.id, new.email, nullif(trim(coalesce(new.raw_user_meta_data ->> 'display_name', '')), ''))
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Admin actions. Admins cannot change their own status or role, so the last
-- admin can never lock everyone out by accident.

create or replace function public.admin_set_status(targets uuid[], new_status text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if new_status not in ('pending', 'approved', 'rejected', 'suspended') then raise exception 'bad status'; end if;
  if auth.uid() = any (targets) then raise exception 'cannot change your own account'; end if;
  update public.staff
     set status = new_status, decided_by = auth.uid(), decided_at = now()
   where user_id = any (targets);
end;
$$;

create or replace function public.admin_set_role(target uuid, new_role text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if new_role not in ('staff', 'admin') then raise exception 'bad role'; end if;
  if target = auth.uid() then raise exception 'cannot change your own account'; end if;
  update public.staff set role = new_role where user_id = target;
end;
$$;

-- Sets a temporary password; the staff member then changes it in the app.
create or replace function public.admin_reset_password(target uuid, new_password text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if target = auth.uid() then raise exception 'use change password for your own account'; end if;
  if length(new_password) < 8 then raise exception 'password must be at least 8 characters'; end if;
  update auth.users
     set encrypted_password = extensions.crypt(new_password, extensions.gen_salt('bf')),
         updated_at = now()
   where id = target;
end;
$$;

-- Corrects a staff member's name (also shown as the assessor in the Google Sheet).
create or replace function public.admin_set_name(target uuid, new_name text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if new_name is null or length(trim(new_name)) not between 1 and 80 then raise exception 'bad name'; end if;
  update public.staff set display_name = trim(new_name) where user_id = target;
  perform private.sheets_send(jsonb_build_object('upsert', jsonb_build_object(
    'assessments', (select coalesce(jsonb_agg(private.sheets_assessment_row(a)), '[]'::jsonb)
                    from public.assessments a where a.created_by = target))));
end;
$$;
revoke all on function public.admin_set_name(uuid, text) from public, anon;
grant execute on function public.admin_set_name(uuid, text) to authenticated;

revoke all on function public.admin_set_status(uuid[], text) from public, anon;
revoke all on function public.admin_set_role(uuid, text) from public, anon;
revoke all on function public.admin_reset_password(uuid, text) from public, anon;
grant execute on function public.admin_set_status(uuid[], text) to authenticated;
grant execute on function public.admin_set_role(uuid, text) to authenticated;
grant execute on function public.admin_reset_password(uuid, text) to authenticated;
revoke all on function public.handle_new_user() from public, anon, authenticated;

-- Patients ------------------------------------------------------------------

create table if not exists public.patients (
  id           uuid primary key default gen_random_uuid(),
  code         text not null unique check (length(trim(code)) > 0),  -- HN or study code
  display_name text,                                                  -- initials or nickname
  sex          text not null check (sex in ('M', 'F')),
  birth_date   date,
  phone        text,
  notes        text,
  created_by   uuid default auth.uid() references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- PM&R physicians, managed by admins and picked on the patient form.
create table if not exists public.physicians (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique check (length(trim(name)) > 0),
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

-- Initial PM&R physician list. Inserted only while the table is empty, so renames and
-- hides made later in the app are never overwritten when this file is run again.
insert into public.physicians (name)
select v.name from (values
  ('นพ.ประวิทย์ จำรูญธเนศกุล'),
  ('พญ.ศิดิภา โชติชัยสถิตย์'),
  ('นพ.พิพัฒน์ ชุมเกษียร'),
  ('พญ.นันท์ชญาน์ ฉายะโอภาส'),
  ('พญ.ธันยาภรณ์ ต้นสกุล'),
  ('นพ.สุวิทย์ ลิ้มประเสริฐ'),
  ('พญ.กมลวรรณ เฉลิมโชคชัย'),
  ('พญ.สุภัค กาญจนาภรณ์'),
  ('พญ.ปราณิศา เหลืองรัศมีรุ่ง'),
  ('พญ.สุจิรา รุ่งศิริแสงรัตน์'),
  ('พญ.ประภาภรณ์ ปราชญ์พยนต์'),
  ('นพ.พิเชษฐ์ เยี่ยมศิริ'),
  ('นพ.ธวัชชัย เพ็ชรน้ำสิน'),
  ('พ.ต.นพ.อนุวัฒน์ วัลลภาพันธุ์'),
  ('นพ.ประวิทย์ รุ่งเจริญศักดิ์'),
  ('พญ.ชมพูนุช พงษ์อัคคศิรา'),
  ('นพ.คณิต ออตยะกุล'),
  ('นพ.นราทร โสภณประภากรณ์'),
  ('นพ.จักรี ฝ้ายเทศ'),
  ('พญ.ชื่นชม ชื่อลือชา'),
  ('พ.ท.นพ.ธง พงษ์หาญยุทธ'),
  ('ผศ.(พิเศษ) พญ.ณิศรา บัตตพงศ์'),
  ('นพ.วรธีร์ เดชารักษ์'),
  ('นพ.ภัทรพล ยศเนืองนิตย์'),
  ('พญ.พรภินันท์ ศิวัฒนโรจน์'),
  ('พญ.ฐิติรัตน์ รักษ์วิทย์'),
  ('พญ.อนมล ตั้งเจตน์'),
  ('พญ.วรรณวดี ลักษณ์สุรพันธุ์'),
  ('พญ.ศิรประภา ลิ้มประเสริฐ')
) as v(name)
where not exists (select 1 from public.physicians);

-- Patient registration fields. display_name holds the full name. Age is entered as a
-- number; the app adds the years elapsed since age_recorded_on (birth_date is legacy).
alter table public.patients add column if not exists age_years smallint check (age_years between 0 and 130);
alter table public.patients add column if not exists age_recorded_on date;
alter table public.patients add column if not exists nationality text;
alter table public.patients add column if not exists diagnosis text;
alter table public.patients add column if not exists physician_id uuid references public.physicians (id) on delete set null;

-- Physician typed by hand when "Other" is chosen instead of one from the list.
alter table public.patients add column if not exists physician_other text;

-- First and last name in separate fields; display_name keeps "first last" for lists and search.
alter table public.patients add column if not exists first_name text;
alter table public.patients add column if not exists last_name text;
update public.patients
   set first_name = split_part(trim(display_name), ' ', 1),
       last_name  = nullif(trim(substr(trim(display_name), length(split_part(trim(display_name), ' ', 1)) + 1)), '')
 where first_name is null and display_name is not null;

-- HN is 10 digits written xx-xx-xxxxxx. NOT VALID: checked on new and edited rows only,
-- so older test records with another format do not block this script.
alter table public.patients drop constraint if exists patients_hn_format;
alter table public.patients add constraint patients_hn_format
  check (code ~ '^[0-9]{2}-[0-9]{2}-[0-9]{6}$') not valid;

-- Nationality is a choice: 'thai' or 'foreign' (older rows held free text).
update public.patients set nationality = null where trim(nationality) = '';
update public.patients
   set nationality = case when lower(trim(nationality)) in ('ไทย', 'thai', 'th', 'thailand', 'สัญชาติไทย') then 'thai' else 'foreign' end
 where nationality is not null and nationality not in ('thai', 'foreign');
alter table public.patients drop constraint if exists patients_nationality_choice;
alter table public.patients add constraint patients_nationality_choice
  check (nationality in ('thai', 'foreign'));

-- Outpatient or inpatient, chosen when the patient is added.
alter table public.patients add column if not exists care_setting text check (care_setting in ('opd', 'ipd'));

-- Assessments ---------------------------------------------------------------

create table if not exists public.assessments (
  id              uuid primary key default gen_random_uuid(),
  patient_id      uuid not null references public.patients (id) on delete cascade,
  assessed_on     date not null default current_date,
  weight_kg       numeric(5, 1) check (weight_kg between 10 and 300),
  height_cm       numeric(5, 1) check (height_cm between 80 and 250),
  -- SARC-F items, each scored 0-2
  sarcf_strength  smallint check (sarcf_strength between 0 and 2),
  sarcf_assist    smallint check (sarcf_assist between 0 and 2),
  sarcf_rise      smallint check (sarcf_rise between 0 and 2),
  sarcf_climb     smallint check (sarcf_climb between 0 and 2),
  sarcf_falls     smallint check (sarcf_falls between 0 and 2),
  calf_cm         numeric(4, 1) check (calf_cm between 10 and 80),
  grip_kg         numeric(4, 1) check (grip_kg between 0 and 100),
  chair_stand_s   numeric(4, 1) check (chair_stand_s between 0 and 120),
  gait_speed_ms   numeric(3, 2) check (gait_speed_ms between 0 and 5),
  sppb            smallint check (sppb between 0 and 12),
  asm_method      text check (asm_method in ('DXA', 'BIA')),
  asmi            numeric(4, 2) check (asmi between 1 and 20),
  -- AWGS result computed by the app at save time (see js/awgs.js); allowed values are set below
  result          text not null check (result in (
                    'incomplete', 'case_negative', 'needs_assessment', 'no_sarcopenia',
                    'possible', 'low_mass_only', 'sarcopenia', 'severe')),
  notes           text,
  created_by      uuid default auth.uid() references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  check ((asm_method is null) = (asmi is null))
);

-- AWGS 2025 update: finger-ring test, ASM in kg (for ASM/BMI), criteria version, new result codes.
alter table public.assessments add column if not exists finger_ring_gap boolean;
alter table public.assessments add column if not exists asm_kg numeric(4, 1) check (asm_kg between 1 and 60);
alter table public.assessments add column if not exists criteria text not null default 'AWGS2025'
  check (criteria in ('AWGS2019', 'AWGS2025'));

-- Handgrip per hand (grip_kg holds the best of the two) and the three SPPB parts
-- (sppb holds the total the app calculates from them).
alter table public.assessments add column if not exists grip_right_kg numeric(4, 1) check (grip_right_kg between 0 and 100);
alter table public.assessments add column if not exists grip_left_kg numeric(4, 1) check (grip_left_kg between 0 and 100);
alter table public.assessments add column if not exists sppb_side_by_side boolean;
alter table public.assessments add column if not exists sppb_semi_tandem boolean;
alter table public.assessments add column if not exists sppb_tandem_s numeric(4, 2) check (sppb_tandem_s between 0 and 10);
alter table public.assessments add column if not exists sppb_gait_s numeric(5, 2) check (sppb_gait_s between 0 and 120);
alter table public.assessments add column if not exists sppb_gait_unable boolean;
alter table public.assessments add column if not exists sppb_chair_s numeric(5, 2) check (sppb_chair_s between 0 and 300);
alter table public.assessments add column if not exists sppb_chair_unable boolean;

-- BIA as reported by InBody, plus the optional 6-minute walk test. asm_kg / asmi are
-- derived by the app from the four limb values (arms + legs) of Segmental Lean Analysis.
alter table public.assessments add column if not exists bmi numeric(4, 1) check (bmi between 5 and 80);
alter table public.assessments add column if not exists smm_kg numeric(4, 1) check (smm_kg between 1 and 100);
alter table public.assessments add column if not exists fat_mass_kg numeric(4, 1) check (fat_mass_kg between 0 and 200);
alter table public.assessments add column if not exists lean_right_arm_kg numeric(5, 2) check (lean_right_arm_kg between 0 and 30);
alter table public.assessments add column if not exists lean_left_arm_kg numeric(5, 2) check (lean_left_arm_kg between 0 and 30);
alter table public.assessments add column if not exists lean_trunk_kg numeric(5, 2) check (lean_trunk_kg between 0 and 100);
alter table public.assessments add column if not exists lean_right_leg_kg numeric(5, 2) check (lean_right_leg_kg between 0 and 50);
alter table public.assessments add column if not exists lean_left_leg_kg numeric(5, 2) check (lean_left_leg_kg between 0 and 50);
alter table public.assessments add column if not exists balance_upper text check (balance_upper in ('balanced', 'slightly', 'extremely'));
alter table public.assessments add column if not exists balance_lower text check (balance_lower in ('balanced', 'slightly', 'extremely'));
alter table public.assessments add column if not exists balance_upper_lower text check (balance_upper_lower in ('balanced', 'slightly', 'extremely'));
alter table public.assessments add column if not exists sixmwt_m numeric(5, 1) check (sixmwt_m between 0 and 1500);

-- Why a test could not be assessed; a reason means the test was marked "unable" and has no values.
alter table public.assessments add column if not exists sarcf_unable_reason text;
alter table public.assessments add column if not exists grip_unable_reason text;
alter table public.assessments add column if not exists inbody_unable_reason text;
alter table public.assessments add column if not exists sppb_unable_reason text;
alter table public.assessments add column if not exists sixmwt_unable_reason text;

-- Initial assessment (with SARC-F, InBody required) or reassessment (no SARC-F, InBody optional).
alter table public.assessments add column if not exists visit_type text not null default 'initial'
  check (visit_type in ('initial', 'reassessment'));

alter table public.assessments drop constraint if exists assessments_result_check;
alter table public.assessments add constraint assessments_result_check check (result in (
  'incomplete', 'not_applicable', 'case_negative', 'needs_assessment', 'no_sarcopenia', 'at_risk',
  'possible', 'low_strength_only', 'low_mass_only', 'sarcopenia',
  'severe'));  -- 'severe' only on AWGS 2019 records

alter table public.assessments drop constraint if exists assessments_check;
alter table public.assessments drop constraint if exists assessments_asm_check;
alter table public.assessments add constraint assessments_asm_check
  check ((asm_method is null) = (asmi is null and asm_kg is null));

create index if not exists assessments_patient_idx on public.assessments (patient_id, assessed_on desc);

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists patients_touch on public.patients;
create trigger patients_touch before update on public.patients
  for each row execute function public.touch_updated_at();

-- API access: signed-in users only (anon gets nothing). Explicit so the schema works
-- whether or not "Grant API access to new tables automatically" was ticked.
revoke all on public.staff, public.patients, public.assessments, public.physicians from anon;
revoke insert, update, delete on public.staff from authenticated;  -- changes go through admin_* functions
grant select on public.staff to authenticated;
grant select, insert, update, delete on public.patients, public.assessments, public.physicians to authenticated;

-- Row level security: staff only ---------------------------------------------

alter table public.patients enable row level security;
alter table public.assessments enable row level security;

drop policy if exists "staff full access" on public.patients;
create policy "staff full access" on public.patients
  for all to authenticated
  using (public.is_staff())
  with check (public.is_staff());

-- Assessments: staff read, add and delete; only admins change a saved one.
drop policy if exists "staff full access" on public.assessments;
drop policy if exists "staff can read" on public.assessments;
create policy "staff can read" on public.assessments
  for select to authenticated using (public.is_staff());
drop policy if exists "staff can add" on public.assessments;
create policy "staff can add" on public.assessments
  for insert to authenticated with check (public.is_staff());
drop policy if exists "staff can delete" on public.assessments;
create policy "staff can delete" on public.assessments
  for delete to authenticated using (public.is_staff());
drop policy if exists "admins can edit" on public.assessments;
create policy "admins can edit" on public.assessments
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- Physicians: every approved staff member can read the list; only admins change it.
alter table public.physicians enable row level security;

drop policy if exists "staff can read" on public.physicians;
create policy "staff can read" on public.physicians
  for select to authenticated
  using (public.is_staff());

drop policy if exists "admins manage" on public.physicians;
create policy "admins manage" on public.physicians
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());


-- Google Sheets sync ---------------------------------------------------------
-- Changes to patients and assessments are sent to a Google Apps Script web app
-- (google-apps-script/Code.gs) that keeps a Google Sheet in step: a Patients tab
-- and an Assessments tab with one readable row per record (names, age, physician
-- and assessor already filled in). Nothing is sent until its URL (with ?token=...)
-- is saved:
--   insert into private.settings (key, value) values ('sheets_webhook_url', 'https://script.google.com/...?token=...')
--   on conflict (key) do update set value = excluded.value;
-- To (re)send everything, e.g. after changing the layout: select private.sheets_resync();
-- private is not exposed through the API, so the URL and token stay server-side.

create extension if not exists pg_net with schema extensions;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.settings (
  key   text primary key,
  value text not null
);
alter table private.settings enable row level security;  -- no policies: only the sync functions (owner) read it
revoke all on private.settings from public, anon, authenticated;

-- Age on a date, the same way the app works it out (js/app.js patientAge).
create or replace function private.sheets_age(p public.patients, on_date date)
returns int
language sql
stable
as $$
  select case
    when p.birth_date is not null then extract(year from age(on_date, p.birth_date))::int
    when p.age_years is null then null
    else p.age_years + extract(year from age(on_date, coalesce(p.age_recorded_on, p.created_at::date)))::int
  end
$$;

create or replace function private.sheets_physician(p public.patients)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select d.name from public.physicians d where d.id = p.physician_id), p.physician_other)
$$;

create or replace function private.sheets_patient_row(p public.patients)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', p.id,
    'hn', p.code,
    'first_name', coalesce(p.first_name, p.display_name),
    'last_name', p.last_name,
    'age', private.sheets_age(p, current_date),
    'sex', case p.sex when 'M' then 'Male' when 'F' then 'Female' end,
    'nationality', initcap(p.nationality),
    'care_setting', upper(p.care_setting),
    'diagnosis', p.diagnosis,
    'physician', private.sheets_physician(p)
  )
$$;

create or replace function private.sheets_assessment_row(a public.assessments)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', a.id,
    'date', a.assessed_on,
    'visit', initcap(a.visit_type),
    'hn', p.code,
    'first_name', coalesce(p.first_name, p.display_name),
    'last_name', p.last_name,
    'age', private.sheets_age(p, a.assessed_on),
    'sex', case p.sex when 'M' then 'Male' when 'F' then 'Female' end,
    'nationality', initcap(p.nationality),
    'care_setting', upper(p.care_setting),
    'diagnosis', p.diagnosis,
    'height_cm', a.height_cm,
    'weight_kg', a.weight_kg,
    'bmi', a.bmi,
    'smm_kg', a.smm_kg,
    'fat_mass_kg', a.fat_mass_kg,
    'lean_right_arm_kg', a.lean_right_arm_kg,
    'lean_left_arm_kg', a.lean_left_arm_kg,
    'lean_trunk_kg', a.lean_trunk_kg,
    'lean_right_leg_kg', a.lean_right_leg_kg,
    'lean_left_leg_kg', a.lean_left_leg_kg,
    'asm_kg', a.asm_kg,
    'asmi', a.asmi,
    'balance_upper', initcap(a.balance_upper),
    'balance_lower', initcap(a.balance_lower),
    'balance_upper_lower', initcap(a.balance_upper_lower),
    'grip_right_kg', a.grip_right_kg,
    'grip_left_kg', a.grip_left_kg,
    'grip_kg', a.grip_kg,
    'sppb_side_by_side', case a.sppb_side_by_side when true then 'Yes' when false then 'No' end,
    'sppb_semi_tandem', case a.sppb_semi_tandem when true then 'Yes' when false then 'No' end,
    'sppb_tandem_s', a.sppb_tandem_s,
    'sppb_gait_s', case when a.sppb_gait_unable then to_jsonb('Unable'::text) else to_jsonb(a.sppb_gait_s) end,
    'sppb_chair_s', case when a.sppb_chair_unable then to_jsonb('Unable'::text) else to_jsonb(a.sppb_chair_s) end,
    'sppb', a.sppb,
    'sixmwt_m', a.sixmwt_m,
    'sarcf_unable_reason', a.sarcf_unable_reason,
    'grip_unable_reason', a.grip_unable_reason,
    'inbody_unable_reason', a.inbody_unable_reason,
    'sppb_unable_reason', a.sppb_unable_reason,
    'sixmwt_unable_reason', a.sixmwt_unable_reason,
    'result', a.result,
    'physician', private.sheets_physician(p),
    'assessor', (select coalesce(nullif(trim(s.display_name), ''), s.email) from public.staff s where s.user_id = a.created_by)
  )
  from public.patients p
  where p.id = a.patient_id
$$;

-- Posts one batch: {"upsert": {"patients": [...], "assessments": [...]}, "delete": {...: [ids]}}.
create or replace function private.sheets_send(payload jsonb)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  target text;
begin
  select value into target from private.settings where key = 'sheets_webhook_url';
  if target is null or target = '' then
    return;
  end if;
  perform net.http_post(url := target, body := payload, timeout_milliseconds := 60000);
end;
$$;

create or replace function private.sheets_sync_assessments()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    perform private.sheets_send(jsonb_build_object('delete', jsonb_build_object('assessments', jsonb_build_array(old.id))));
  else
    perform private.sheets_send(jsonb_build_object('upsert', jsonb_build_object(
      'assessments', jsonb_build_array(private.sheets_assessment_row(new)))));
  end if;
  return null;
end;
$$;

-- A patient change also refreshes that patient's assessment rows (name, age, physician...).
create or replace function private.sheets_sync_patients()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    perform private.sheets_send(jsonb_build_object('delete', jsonb_build_object('patients', jsonb_build_array(old.id))));
  else
    perform private.sheets_send(jsonb_build_object('upsert', jsonb_build_object(
      'patients', jsonb_build_array(private.sheets_patient_row(new)),
      'assessments', (select coalesce(jsonb_agg(private.sheets_assessment_row(a)), '[]'::jsonb)
                      from public.assessments a where a.patient_id = new.id))));
  end if;
  return null;
end;
$$;

-- Renaming a physician refreshes the rows that show that name.
create or replace function private.sheets_sync_physicians()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.name is distinct from old.name then
    perform private.sheets_send(jsonb_build_object('upsert', jsonb_build_object(
      'patients', (select coalesce(jsonb_agg(private.sheets_patient_row(p)), '[]'::jsonb)
                   from public.patients p where p.physician_id = new.id),
      'assessments', (select coalesce(jsonb_agg(private.sheets_assessment_row(a)), '[]'::jsonb)
                      from public.assessments a join public.patients p on p.id = a.patient_id
                      where p.physician_id = new.id))));
  end if;
  return null;
end;
$$;

-- Sends every patient and assessment again, in batches of 200 rows.
create or replace function private.sheets_resync()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  batch jsonb;
begin
  for batch in
    select jsonb_agg(private.sheets_patient_row(x.p))
    from (select p, (row_number() over (order by p.created_at) - 1) / 200 as g from public.patients p) x
    group by x.g order by x.g
  loop
    perform private.sheets_send(jsonb_build_object('upsert', jsonb_build_object('patients', batch)));
  end loop;
  for batch in
    select jsonb_agg(private.sheets_assessment_row(x.a))
    from (select a, (row_number() over (order by a.assessed_on, a.created_at) - 1) / 200 as g from public.assessments a) x
    group by x.g order by x.g
  loop
    perform private.sheets_send(jsonb_build_object('upsert', jsonb_build_object('assessments', batch)));
  end loop;
end;
$$;

drop trigger if exists sheets_sync on public.physicians;
create trigger sheets_sync after update on public.physicians
  for each row execute function private.sheets_sync_physicians();

drop trigger if exists sheets_sync on public.patients;
create trigger sheets_sync after insert or update or delete on public.patients
  for each row execute function private.sheets_sync_patients();

drop trigger if exists sheets_sync on public.assessments;
create trigger sheets_sync after insert or update or delete on public.assessments
  for each row execute function private.sheets_sync_assessments();

drop function if exists private.sheets_sync();

-- Sign-up alerts --------------------------------------------------------------
-- Every 15 minutes, new sign-ups that are still waiting are sent in one batch to the
-- same Apps Script web app, which emails every approved admin. Batching keeps within
-- Gmail's daily limit when many people sign up at once.

create extension if not exists pg_cron;

alter table public.staff add column if not exists admin_notified_at timestamptz;

create or replace function private.notify_signups()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  admins jsonb;
  people jsonb;
begin
  select jsonb_agg(email) into admins
    from public.staff where status = 'approved' and role = 'admin' and email is not null;
  if admins is null or not exists (select 1 from private.settings where key = 'sheets_webhook_url' and value <> '') then
    return;
  end if;
  with fresh as (
    update public.staff set admin_notified_at = now()
     where status = 'pending' and admin_notified_at is null
    returning display_name, email, created_at
  )
  select jsonb_agg(jsonb_build_object('name', display_name, 'email', email) order by created_at) into people from fresh;
  if people is null then
    return;
  end if;
  perform private.sheets_send(jsonb_build_object('signups', jsonb_build_object(
    'to', admins,
    'people', people,
    'waiting', (select count(*) from public.staff where status = 'pending'))));
end;
$$;

select cron.schedule('notify-signups', '*/15 * * * *', 'select private.notify_signups();');
