-- Additive storage for the experimental logistics modules.
-- Apply only after a recent verified backup and successful staging tests.
begin;

create table public.logistics_workspace_settings (
  owner_id uuid primary key references public.profiles(id),
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  revision bigint not null default 0 check (revision >= 0),
  updated_at timestamptz not null default now()
);

create table public.logistics_workspace_clients (
  owner_id uuid not null references public.profiles(id),
  client_id text not null check (length(btrim(client_id)) > 0),
  name text not null check (length(btrim(name)) > 0),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  primary key (owner_id, client_id)
);

create unique index logistics_workspace_clients_name_idx
  on public.logistics_workspace_clients (owner_id, lower(btrim(name)));

create table public.logistics_workspace_articles (
  owner_id uuid not null,
  client_id text not null,
  article_code text not null check (length(btrim(article_code)) > 0),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  primary key (owner_id, client_id, article_code),
  foreign key (owner_id, client_id)
    references public.logistics_workspace_clients(owner_id, client_id)
);

create table public.logistics_workspace_imports (
  owner_id uuid not null references public.profiles(id),
  import_id text not null check (length(btrim(import_id)) > 0),
  import_type text not null check (length(btrim(import_type)) > 0),
  file_hash text not null check (length(btrim(file_hash)) > 0),
  imported_at timestamptz not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  primary key (owner_id, import_id),
  unique (owner_id, import_type, file_hash)
);

create index logistics_workspace_imports_date_idx
  on public.logistics_workspace_imports (owner_id, imported_at desc);

create table public.logistics_workspace_rows (
  owner_id uuid not null,
  import_id text not null,
  row_type text not null check (row_type in ('operation', 'stock', 'movement')),
  row_id text not null check (length(btrim(row_id)) > 0),
  client_id text not null,
  event_date date,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  primary key (owner_id, import_id, row_type, row_id),
  foreign key (owner_id, import_id)
    references public.logistics_workspace_imports(owner_id, import_id),
  foreign key (owner_id, client_id)
    references public.logistics_workspace_clients(owner_id, client_id)
);

create index logistics_workspace_rows_scope_idx
  on public.logistics_workspace_rows (owner_id, row_type, client_id, event_date);

create table public.logistics_workspace_snapshots (
  owner_id uuid not null,
  import_id text not null,
  client_id text not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  primary key (owner_id, import_id, client_id),
  foreign key (owner_id, import_id)
    references public.logistics_workspace_imports(owner_id, import_id),
  foreign key (owner_id, client_id)
    references public.logistics_workspace_clients(owner_id, client_id)
);

create table public.logistics_workspace_results (
  owner_id uuid not null,
  import_id text not null,
  client_id text not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  primary key (owner_id, import_id, client_id),
  foreign key (owner_id, import_id, client_id)
    references public.logistics_workspace_snapshots(owner_id, import_id, client_id)
);

create table public.logistics_workspace_result_rows (
  owner_id uuid not null,
  import_id text not null,
  client_id text not null,
  article_code text not null check (length(btrim(article_code)) > 0),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  primary key (owner_id, import_id, client_id, article_code),
  foreign key (owner_id, import_id, client_id)
    references public.logistics_workspace_results(owner_id, import_id, client_id)
);

do $$
declare table_name text;
begin
  foreach table_name in array array[
    'logistics_workspace_settings',
    'logistics_workspace_clients',
    'logistics_workspace_articles',
    'logistics_workspace_imports',
    'logistics_workspace_rows',
    'logistics_workspace_snapshots',
    'logistics_workspace_results',
    'logistics_workspace_result_rows'
  ] loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('revoke all on public.%I from anon', table_name);
    execute format('grant select, insert, update, delete on public.%I to authenticated', table_name);
    execute format('create policy owner_read on public.%I for select to authenticated using (owner_id = (select auth.uid()))', table_name);
    execute format('create policy owner_insert on public.%I for insert to authenticated with check (owner_id = (select auth.uid()))', table_name);
    execute format('create policy owner_update on public.%I for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()))', table_name);
    execute format('create policy admin_read on public.%I for select to authenticated using ((select public.is_admin()))', table_name);
    execute format('create policy admin_own_delete on public.%I for delete to authenticated using (owner_id = (select auth.uid()) and (select public.is_admin()))', table_name);
  end loop;
end $$;

create policy owner_delete on public.logistics_workspace_rows
  for delete to authenticated using (owner_id = (select auth.uid()));
create policy owner_delete on public.logistics_workspace_results
  for delete to authenticated using (owner_id = (select auth.uid()));
create policy owner_delete on public.logistics_workspace_result_rows
  for delete to authenticated using (owner_id = (select auth.uid()));
create policy owner_delete on public.logistics_workspace_snapshots
  for delete to authenticated using (owner_id = (select auth.uid()));

commit;
