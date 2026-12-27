-- Atomic workspace updates with optimistic concurrency.
begin;

create function public.logistics_workspace_save(expected_revision bigint, patch jsonb)
returns bigint
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  current_owner uuid := auth.uid();
  current_revision bigint;
  section text;
begin
  if current_owner is null then
    raise exception 'Authentification requise';
  end if;
  if expected_revision is null or expected_revision < 0 or jsonb_typeof(patch) is distinct from 'object' then
    raise exception 'Révision ou données de sauvegarde invalides';
  end if;
  foreach section in array array['clients', 'articles', 'imports', 'rows', 'snapshots',
      'results', 'result_rows', 'delete_rows', 'delete_result_rows', 'delete_results', 'delete_snapshots'] loop
    if jsonb_typeof(coalesce(patch -> section, '[]'::jsonb)) is distinct from 'array' then
      raise exception 'Section invalide : %', section;
    end if;
  end loop;
  if patch ? 'settings' and jsonb_typeof(patch -> 'settings') is distinct from 'object' then
    raise exception 'Paramètres invalides';
  end if;

  insert into public.logistics_workspace_settings(owner_id) values (current_owner)
    on conflict (owner_id) do nothing;
  select revision into current_revision from public.logistics_workspace_settings
    where owner_id = current_owner for update;
  if current_revision is distinct from expected_revision then
    raise exception 'Conflit de modification : rechargez les données avant de recommencer';
  end if;

  delete from public.logistics_workspace_result_rows r
  using jsonb_to_recordset(coalesce(patch -> 'delete_result_rows', '[]')) as x(import_id text, client_id text, article_code text)
  where r.owner_id = current_owner and r.import_id = x.import_id
    and r.client_id = x.client_id and r.article_code = x.article_code;

  delete from public.logistics_workspace_results r
  using jsonb_to_recordset(coalesce(patch -> 'delete_results', '[]')) as x(import_id text, client_id text)
  where r.owner_id = current_owner and r.import_id = x.import_id and r.client_id = x.client_id;

  delete from public.logistics_workspace_snapshots r
  using jsonb_to_recordset(coalesce(patch -> 'delete_snapshots', '[]')) as x(import_id text, client_id text)
  where r.owner_id = current_owner and r.import_id = x.import_id and r.client_id = x.client_id;

  delete from public.logistics_workspace_rows r
  using jsonb_to_recordset(coalesce(patch -> 'delete_rows', '[]')) as x(import_id text, row_type text, row_id text)
  where r.owner_id = current_owner and r.import_id = x.import_id
    and r.row_type = x.row_type and r.row_id = x.row_id;

  insert into public.logistics_workspace_clients(owner_id, client_id, name, payload)
  select current_owner, x.client_id, x.name, x.payload
  from jsonb_to_recordset(coalesce(patch -> 'clients', '[]')) as x(client_id text, name text, payload jsonb)
  on conflict (owner_id, client_id) do update set name = excluded.name, payload = excluded.payload;

  insert into public.logistics_workspace_articles(owner_id, client_id, article_code, payload)
  select current_owner, x.client_id, x.article_code, x.payload
  from jsonb_to_recordset(coalesce(patch -> 'articles', '[]')) as x(client_id text, article_code text, payload jsonb)
  on conflict (owner_id, client_id, article_code) do update set payload = excluded.payload;

  insert into public.logistics_workspace_imports(owner_id, import_id, import_type, file_hash, imported_at, payload)
  select current_owner, x.import_id, x.import_type, x.file_hash, x.imported_at, x.payload
  from jsonb_to_recordset(coalesce(patch -> 'imports', '[]')) as x(
    import_id text, import_type text, file_hash text, imported_at timestamptz, payload jsonb)
  on conflict (owner_id, import_id) do update set
    import_type = excluded.import_type, file_hash = excluded.file_hash,
    imported_at = excluded.imported_at, payload = excluded.payload;

  insert into public.logistics_workspace_rows(owner_id, import_id, row_type, row_id, client_id, event_date, payload)
  select current_owner, x.import_id, x.row_type, x.row_id, x.client_id, x.event_date, x.payload
  from jsonb_to_recordset(coalesce(patch -> 'rows', '[]')) as x(
    import_id text, row_type text, row_id text, client_id text, event_date date, payload jsonb)
  on conflict (owner_id, import_id, row_type, row_id) do update set
    client_id = excluded.client_id, event_date = excluded.event_date, payload = excluded.payload;

  insert into public.logistics_workspace_snapshots(owner_id, import_id, client_id, payload)
  select current_owner, x.import_id, x.client_id, x.payload
  from jsonb_to_recordset(coalesce(patch -> 'snapshots', '[]')) as x(import_id text, client_id text, payload jsonb)
  on conflict (owner_id, import_id, client_id) do update set payload = excluded.payload;

  insert into public.logistics_workspace_results(owner_id, import_id, client_id, payload)
  select current_owner, x.import_id, x.client_id, x.payload
  from jsonb_to_recordset(coalesce(patch -> 'results', '[]')) as x(import_id text, client_id text, payload jsonb)
  on conflict (owner_id, import_id, client_id) do update set payload = excluded.payload;

  insert into public.logistics_workspace_result_rows(owner_id, import_id, client_id, article_code, payload)
  select current_owner, x.import_id, x.client_id, x.article_code, x.payload
  from jsonb_to_recordset(coalesce(patch -> 'result_rows', '[]')) as x(
    import_id text, client_id text, article_code text, payload jsonb)
  on conflict (owner_id, import_id, client_id, article_code) do update set payload = excluded.payload;

  update public.logistics_workspace_settings
  set settings = case when patch ? 'settings' then patch -> 'settings' else settings end,
      revision = current_revision + 1, updated_at = now()
  where owner_id = current_owner;
  return current_revision + 1;
end
$$;

revoke all on function public.logistics_workspace_save(bigint, jsonb) from public, anon;
grant execute on function public.logistics_workspace_save(bigint, jsonb) to authenticated;

commit;
