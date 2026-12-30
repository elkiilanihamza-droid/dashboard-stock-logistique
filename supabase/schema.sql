-- SCHÉMA HISTORIQUE NON COMPATIBLE avec la version actuelle de l’application.
-- Il utilise extraction_rows, tandis que le backend actuel attend stock_details
-- et le schéma existant des extractions. Ne pas exécuter sur le projet en production.
-- Pour le projet existant, utiliser 01_migration_existing_project.sql puis
-- 02_migration_private_histories.sql après sauvegarde et configuration de l’Admin.
-- Le reste de ce fichier est conservé uniquement pour les anciennes installations.
-- Rôles : 'admin' (import, paramètres, suppression, restauration, journal d'audit) et 'viewer' (consultation).

create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text,
  full_name   text,
  role        text not null default 'viewer' check (role in ('admin', 'viewer')),
  created_at  timestamptz not null default now()
);

-- Le premier compte créé devient administrateur ; les suivants sont en consultation.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, role)
  values (new.id, new.email, case when exists (select 1 from public.profiles) then 'viewer' else 'admin' end);
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.is_member()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid());
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

create table if not exists public.extractions (
  id          text primary key,
  created     bigint not null,
  summary     jsonb  not null,
  mapping     jsonb  not null,
  config      jsonb,
  ref_date    text,
  first_row   integer,
  chunks      integer not null default 0,
  created_at  timestamptz not null default now()
);

create table if not exists public.extraction_rows (
  extraction_id text not null references public.extractions(id) on delete cascade,
  chunk         integer not null,
  rows          jsonb not null,
  primary key (extraction_id, chunk)
);

create table if not exists public.settings (
  key         text primary key,
  value       jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  uuid default auth.uid()
);

create table if not exists public.audit_log (
  id          bigint generated always as identity primary key,
  ts          timestamptz not null default now(),
  user_id     uuid not null default auth.uid(),
  user_email  text,
  op          text not null,
  detail      text,
  result      text
);
create index if not exists audit_log_ts_idx on public.audit_log (ts desc);

-- ---------- Sécurité par ligne ----------
alter table public.profiles        enable row level security;
alter table public.extractions     enable row level security;
alter table public.extraction_rows enable row level security;
alter table public.settings        enable row level security;
alter table public.audit_log       enable row level security;

-- profils : chacun lit le sien, l'administrateur lit et modifie tous les profils
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated using (id = auth.uid() or public.is_admin());
drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- données de stock : lecture pour tout membre, écriture réservée à l'administrateur
drop policy if exists extractions_select on public.extractions;
create policy extractions_select on public.extractions for select to authenticated using (public.is_member());
drop policy if exists extractions_write on public.extractions;
create policy extractions_write on public.extractions for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists rows_select on public.extraction_rows;
create policy rows_select on public.extraction_rows for select to authenticated using (public.is_member());
drop policy if exists rows_write on public.extraction_rows;
create policy rows_write on public.extraction_rows for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists settings_select on public.settings;
create policy settings_select on public.settings for select to authenticated using (public.is_member());
drop policy if exists settings_write on public.settings;
create policy settings_write on public.settings for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- journal d'audit : tout membre peut ajouter une ligne à son nom (y compris les exports en consultation),
-- seul l'administrateur peut le lire ; aucune policy de modification ni de suppression = journal en ajout seul.
drop policy if exists audit_insert on public.audit_log;
create policy audit_insert on public.audit_log for insert to authenticated with check (public.is_member() and user_id = auth.uid());
drop policy if exists audit_select on public.audit_log;
create policy audit_select on public.audit_log for select to authenticated using (public.is_admin());

-- Aucun accès pour les visiteurs non connectés (rôle anon) : on retire explicitement les droits.
revoke all on public.profiles, public.extractions, public.extraction_rows, public.settings, public.audit_log from anon;
revoke update, delete, truncate on public.audit_log from authenticated;
grant select, update on public.profiles to authenticated;
grant select, insert, update, delete on public.extractions, public.extraction_rows, public.settings to authenticated;
grant select, insert on public.audit_log to authenticated;
