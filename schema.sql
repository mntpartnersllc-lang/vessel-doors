-- Vessel Doors — Supabase schema
-- Already applied to the vessel-doors Supabase project on 2026-11-30. Kept here for reference / rebuilds.

-- 1. Team list: only emails in this table can see or log doors.
create table if not exists public.team_members (
  email        text primary key,
  display_name text not null,
  is_admin     boolean not null default false
);

-- EDIT THESE before running: one row per rep, use the email they log in with.
insert into public.team_members (email, display_name, is_admin) values
  ('tobin@example.com',  'Tobin',  true),
  ('mason@example.com',  'Mason',  false),
  ('austin@example.com', 'Austin', false),
  ('tyler@example.com',  'Tyler',  false)
on conflict (email) do nothing;

-- 2. Helper checks used by the security rules below (private schema = not callable from the web API).
create schema if not exists private;
grant usage on schema private to authenticated;

create or replace function private.is_team() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.team_members
                 where lower(email) = lower(auth.jwt() ->> 'email'));
$$;

create or replace function private.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.team_members
                 where lower(email) = lower(auth.jwt() ->> 'email') and is_admin);
$$;

revoke all on function private.is_team() from public, anon;
revoke all on function private.is_admin() from public, anon;
grant execute on function private.is_team() to authenticated;
grant execute on function private.is_admin() to authenticated;

-- 3. Doors: one row per house.
create table if not exists public.doors (
  id          uuid primary key default gen_random_uuid(),
  lat         double precision not null,
  lng         double precision not null,
  address     text,
  status      text not null default 'no_answer'
              check (status in ('no_answer','not_interested','callback','appointment','sold','dnk')),
  homeowner   text,
  phone       text,
  email       text,
  follow_up   timestamptz,
  created_by  text not null default (auth.jwt() ->> 'email'),
  updated_by  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- 4. Visits: every knock / note, so you keep the full history per house.
create table if not exists public.visits (
  id          uuid primary key default gen_random_uuid(),
  door_id     uuid not null references public.doors(id) on delete cascade,
  status      text not null,
  note        text,
  rep         text not null default (auth.jwt() ->> 'email'),
  created_at  timestamptz not null default now()
);
create index if not exists visits_door_idx on public.visits(door_id, created_at desc);
create index if not exists visits_time_idx on public.visits(created_at desc);

create or replace function public.touch_door() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  new.updated_by := auth.jwt() ->> 'email';
  return new;
end $$;
drop trigger if exists doors_touch on public.doors;
create trigger doors_touch before update on public.doors
  for each row execute function public.touch_door();

-- 5. Security: team reads/writes everything; only admins delete.
alter table public.team_members enable row level security;
alter table public.doors        enable row level security;
alter table public.visits       enable row level security;

drop policy if exists team_read on public.team_members;
create policy team_read on public.team_members for select using (private.is_team());

drop policy if exists doors_read   on public.doors;
drop policy if exists doors_insert on public.doors;
drop policy if exists doors_update on public.doors;
drop policy if exists doors_delete on public.doors;
create policy doors_read   on public.doors for select using (private.is_team());
create policy doors_insert on public.doors for insert with check (private.is_team());
create policy doors_update on public.doors for update using (private.is_team()) with check (private.is_team());
create policy doors_delete on public.doors for delete using (private.is_admin());

drop policy if exists visits_read   on public.visits;
drop policy if exists visits_insert on public.visits;
drop policy if exists visits_delete on public.visits;
create policy visits_read   on public.visits for select using (private.is_team());
create policy visits_insert on public.visits for insert with check (private.is_team());
create policy visits_delete on public.visits for delete using (private.is_admin());

-- 6. Live updates: pins appear on everyone's map without refreshing.
do $$ begin
  alter publication supabase_realtime add table public.doors;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.visits;
exception when duplicate_object then null; end $$;
