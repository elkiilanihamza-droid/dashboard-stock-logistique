-- Local/staging only: apply after 04 and 05, never directly to production.
-- Cross-owner writes bypass the revision-based save RPC, so they are not allowed.
begin;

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
    execute format('drop policy if exists admin_all on public.%I', table_name);
    execute format('drop policy if exists admin_read on public.%I', table_name);
    execute format('drop policy if exists admin_own_delete on public.%I', table_name);
    execute format('create policy admin_read on public.%I for select to authenticated using ((select public.is_admin()))', table_name);
    -- Preserve the administrator's prior ability to delete their own records.
    execute format('create policy admin_own_delete on public.%I for delete to authenticated using (owner_id = (select auth.uid()) and (select public.is_admin()))', table_name);
  end loop;
end $$;

commit;
