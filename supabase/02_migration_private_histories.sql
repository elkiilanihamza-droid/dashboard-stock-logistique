-- Add per-user ownership and RLS to the existing project.
-- Run only after 01_migration_existing_project.sql and after verifying that
-- exactly one Admin exists. This migration preserves all existing rows.

begin;

do $$
declare
  v_admin_id uuid;
  v_admin_count integer;
begin
  select count(*) into v_admin_count from public.profiles where role = 'admin';
  if v_admin_count <> 1 then
    raise exception 'Expected exactly one Admin before assigning legacy extraction ownership; found %.', v_admin_count;
  end if;

  select id into v_admin_id from public.profiles where role = 'admin';
  alter table public.profiles drop constraint if exists profiles_role_check;
  update public.profiles set role = 'user' where role <> 'admin';
  alter table public.profiles alter column role set default 'user';
  alter table public.profiles add constraint profiles_role_check check (role in ('admin', 'user'));

  alter table public.extractions
    add column if not exists owner_id uuid references public.profiles(id);
  update public.extractions set owner_id = v_admin_id where owner_id is null;
  alter table public.extractions alter column owner_id set not null;
end
$$;

create index if not exists extractions_owner_date_idx
  on public.extractions (owner_id, extraction_date desc);

-- New accounts receive User permissions; the legacy trigger must not promote
-- the first account or create a second profile.
create or replace function public.handle_dashboard_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles(id, email, full_name, role)
  values (new.id, new.email, new.raw_user_meta_data ->> 'full_name', 'user')
  on conflict (id) do update set email = excluded.email;
  return new;
end $$;
drop trigger if exists dashboard_user_created on auth.users;
drop trigger if exists on_auth_user_created on auth.users;
create trigger dashboard_user_created after insert on auth.users
  for each row execute function public.handle_dashboard_user();

create table if not exists public.logistics_imports (
  id bigint generated always as identity primary key,
  owner_id uuid not null references public.profiles(id),
  import_key text not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  unique (owner_id, import_key)
);
create index if not exists logistics_imports_owner_date_idx
  on public.logistics_imports (owner_id, created_at desc);
create index if not exists audit_log_ts_idx
  on public.audit_log (ts desc);

create or replace function public.protect_audit_log()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if current_user not in ('postgres', 'service_role') then
    raise exception 'Audit log entries are append-only.';
  end;
  if tg_op = 'DELETE' then
    return old;
  end;
  return new;
end $$;
drop trigger if exists protect_audit_log_update on public.audit_log;
drop trigger if exists protect_audit_log_delete on public.audit_log;
create trigger protect_audit_log_update before update on public.audit_log
  for each row execute function public.protect_audit_log();
create trigger protect_audit_log_delete before delete on public.audit_log
  for each row execute function public.protect_audit_log();

create or replace function public.protect_admin_role()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.id = auth.uid() and new.role <> old.role then
    raise exception 'Administrators cannot change their own role.';
  end if;
  if old.role = 'admin' and new.role <> 'admin' then
    perform pg_advisory_xact_lock(918273);
    if (select count(*) from public.profiles where role = 'admin') <= 1 then
      raise exception 'At least one Admin account must remain.';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists protect_admin_role on public.profiles;
create trigger protect_admin_role before update of role on public.profiles
  for each row execute function public.protect_admin_role();

alter table public.profiles enable row level security;
alter table public.extractions enable row level security;
alter table public.stock_details enable row level security;
alter table public.settings enable row level security;
alter table public.audit_log enable row level security;
alter table public.logistics_imports enable row level security;

drop policy if exists extractions_read on public.extractions;
drop policy if exists extractions_admin on public.extractions;
drop policy if exists extractions_select on public.extractions;
drop policy if exists extractions_write on public.extractions;
drop policy if exists admin_full_extractions on public.extractions;
drop policy if exists extractions_owner_read on public.extractions;
drop policy if exists extractions_owner_insert on public.extractions;
drop policy if exists extractions_owner_update on public.extractions;
drop policy if exists extractions_admin_all on public.extractions;
create policy extractions_owner_read on public.extractions
  for select to authenticated using (owner_id = auth.uid());
create policy extractions_owner_insert on public.extractions
  for insert to authenticated with check (owner_id = auth.uid());
create policy extractions_owner_update on public.extractions
  for update to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy extractions_admin_all on public.extractions
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists stock_details_read on public.stock_details;
drop policy if exists stock_details_admin on public.stock_details;
drop policy if exists stock_select on public.stock_details;
drop policy if exists stock_write on public.stock_details;
drop policy if exists admin_full_stock_details on public.stock_details;
drop policy if exists stock_details_owner_read on public.stock_details;
drop policy if exists stock_details_owner_insert on public.stock_details;
drop policy if exists stock_details_owner_update on public.stock_details;
drop policy if exists stock_details_owner_delete on public.stock_details;
drop policy if exists stock_details_admin_all on public.stock_details;
create policy stock_details_owner_read on public.stock_details
  for select to authenticated using (
    exists (select 1 from public.extractions e
      where e.id = stock_details.extraction_id and e.owner_id = auth.uid())
  );
create policy stock_details_owner_insert on public.stock_details
  for insert to authenticated with check (
    exists (select 1 from public.extractions e
      where e.id = stock_details.extraction_id and e.owner_id = auth.uid())
  );
create policy stock_details_owner_update on public.stock_details
  for update to authenticated using (
    exists (select 1 from public.extractions e
      where e.id = stock_details.extraction_id and e.owner_id = auth.uid())
  ) with check (
    exists (select 1 from public.extractions e
      where e.id = stock_details.extraction_id and e.owner_id = auth.uid())
  );
create policy stock_details_owner_delete on public.stock_details
  for delete to authenticated using (
    exists (select 1 from public.extractions e
      where e.id = stock_details.extraction_id and e.owner_id = auth.uid())
  );
create policy stock_details_admin_all on public.stock_details
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists profiles_select on public.profiles;
drop policy if exists profiles_update on public.profiles;
drop policy if exists profiles_admin_update on public.profiles;
create policy profiles_select on public.profiles
  for select to authenticated using (id = auth.uid() or public.is_admin());
create policy profiles_admin_update on public.profiles
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists settings_read on public.settings;
drop policy if exists settings_admin on public.settings;
drop policy if exists settings_select on public.settings;
drop policy if exists settings_write on public.settings;
create policy settings_read on public.settings
  for select to authenticated using (
    public.is_member() and (key = 'config' or public.is_admin())
  );
create policy settings_admin on public.settings
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists logistics_imports_owner_read on public.logistics_imports;
drop policy if exists logistics_imports_owner_insert on public.logistics_imports;
drop policy if exists logistics_imports_owner_update on public.logistics_imports;
drop policy if exists logistics_imports_admin_all on public.logistics_imports;
create policy logistics_imports_owner_read on public.logistics_imports
  for select to authenticated using (owner_id = auth.uid());
create policy logistics_imports_owner_insert on public.logistics_imports
  for insert to authenticated with check (owner_id = auth.uid());
create policy logistics_imports_owner_update on public.logistics_imports
  for update to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy logistics_imports_admin_all on public.logistics_imports
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists audit_admin_read on public.audit_log;
drop policy if exists audit_member_insert on public.audit_log;
drop policy if exists audit_insert on public.audit_log;
drop policy if exists audit_select on public.audit_log;
create policy audit_admin_read on public.audit_log
  for select to authenticated using (public.is_admin());
create policy audit_member_insert on public.audit_log
  for insert to authenticated with check (public.is_member() and user_id = auth.uid());

revoke all on public.profiles, public.extractions, public.stock_details,
  public.settings, public.audit_log, public.logistics_imports from anon;
revoke update, delete, truncate on public.audit_log from authenticated;
grant select, update on public.profiles to authenticated;
grant select, insert, update, delete on public.extractions, public.stock_details,
  public.settings, public.logistics_imports to authenticated;
grant select, insert on public.audit_log to authenticated;

commit;
