-- Migration adaptée au projet existant. À exécuter une seule fois dans Supabase SQL Editor.
-- Elle ne supprime aucune table ni aucune donnée existante.

-- Métadonnées nécessaires pour reconstruire l'analyse et les lignes Excel originales.
alter table public.extractions add column if not exists metadata jsonb not null default '{}'::jsonb;
alter table public.stock_details add column if not exists raw_data jsonb;

-- Profils et rôles
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  full_name text,
  role text not null default 'viewer' check (role in ('admin','viewer')),
  created_at timestamptz not null default now()
);
insert into public.profiles (id,email,role)
select id,email,'viewer' from auth.users
on conflict (id) do update set email=excluded.email;

create or replace function public.is_member()
returns boolean language sql stable security definer set search_path=public as $$
  select exists(select 1 from public.profiles where id=auth.uid());
$$;
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path=public as $$
  select exists(select 1 from public.profiles where id=auth.uid() and role='admin');
$$;

-- Nouveaux comptes : consultation par défaut.
create or replace function public.handle_dashboard_user()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  insert into public.profiles(id,email,role) values(new.id,new.email,'viewer') on conflict(id) do nothing;
  return new;
end $$;
drop trigger if exists dashboard_user_created on auth.users;
create trigger dashboard_user_created after insert on auth.users for each row execute function public.handle_dashboard_user();

create table if not exists public.settings (
  key text primary key, value jsonb not null, updated_at timestamptz not null default now(), updated_by uuid default auth.uid()
);
create table if not exists public.audit_log (
  id bigint generated always as identity primary key, ts timestamptz not null default now(), user_id uuid not null default auth.uid(),
  user_email text, op text not null, detail text, result text
);

alter table public.profiles enable row level security;
alter table public.extractions enable row level security;
alter table public.stock_details enable row level security;
alter table public.settings enable row level security;
alter table public.audit_log enable row level security;

-- Retirer les deux anciennes policies limitées à un seul UUID.
drop policy if exists admin_full_extractions on public.extractions;
drop policy if exists admin_full_stock_details on public.stock_details;
drop policy if exists extractions_select on public.extractions;
drop policy if exists extractions_write on public.extractions;
drop policy if exists stock_select on public.stock_details;
drop policy if exists stock_write on public.stock_details;
drop policy if exists profiles_select on public.profiles;
drop policy if exists profiles_update on public.profiles;
drop policy if exists settings_select on public.settings;
drop policy if exists settings_write on public.settings;
drop policy if exists audit_insert on public.audit_log;
drop policy if exists audit_select on public.audit_log;

create policy profiles_select on public.profiles for select to authenticated using (id=auth.uid() or public.is_admin());
create policy profiles_admin_update on public.profiles for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy extractions_read on public.extractions for select to authenticated using (public.is_member());
create policy extractions_admin on public.extractions for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy stock_details_read on public.stock_details for select to authenticated using (public.is_member());
create policy stock_details_admin on public.stock_details for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy settings_read on public.settings for select to authenticated using (public.is_member());
create policy settings_admin on public.settings for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy audit_admin_read on public.audit_log for select to authenticated using (public.is_admin());
create policy audit_member_insert on public.audit_log for insert to authenticated with check (public.is_member() and user_id=auth.uid());

revoke all on public.profiles,public.extractions,public.stock_details,public.settings,public.audit_log from anon;
grant select,update on public.profiles to authenticated;
grant select,insert,update,delete on public.extractions,public.stock_details,public.settings to authenticated;
grant select,insert on public.audit_log to authenticated;
