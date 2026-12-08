-- Sarcopenia Service: database schema for Supabase (PostgreSQL).
-- Run the whole file once in Supabase > SQL Editor > New query > Run.
--
-- Access model: only accounts listed in public.staff can read or write patient data.
-- Turn off public sign-ups (Authentication > Sign In / Providers > "Allow new users to sign up")
-- and add each staff member by hand; see README.md.

-- Staff allow-list ----------------------------------------------------------

create table if not exists public.staff (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  created_at   timestamptz not null default now()
);

alter table public.staff enable row level security;

drop policy if exists "staff can read own row" on public.staff;
create policy "staff can read own row" on public.staff
  for select to authenticated
  using (user_id = auth.uid());

create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.staff where user_id = auth.uid());
$$;

revoke all on function public.is_staff() from public, anon;
grant execute on function public.is_staff() to authenticated;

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
  -- AWGS 2019 result computed by the app at save time (see js/awgs.js)
  result          text not null check (result in (
                    'incomplete', 'case_negative', 'needs_assessment', 'no_sarcopenia',
                    'possible', 'low_mass_only', 'sarcopenia', 'severe')),
  notes           text,
  created_by      uuid default auth.uid() references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  check ((asm_method is null) = (asmi is null))
);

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
revoke all on public.staff, public.patients, public.assessments from anon;
grant select on public.staff to authenticated;
grant select, insert, update, delete on public.patients, public.assessments to authenticated;

-- Row level security: staff only ---------------------------------------------

alter table public.patients enable row level security;
alter table public.assessments enable row level security;

drop policy if exists "staff full access" on public.patients;
create policy "staff full access" on public.patients
  for all to authenticated
  using (public.is_staff())
  with check (public.is_staff());

drop policy if exists "staff full access" on public.assessments;
create policy "staff full access" on public.assessments
  for all to authenticated
  using (public.is_staff())
  with check (public.is_staff());
