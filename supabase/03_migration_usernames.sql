-- Add unique usernames without changing existing accounts, roles, emails, or data.
-- Existing usernames are intentionally left NULL until an Admin assigns them.
begin;

alter table public.profiles
  add column if not exists username text;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and conname = 'profiles_username_format_check'
  ) then
    alter table public.profiles
      add constraint profiles_username_format_check
      check (
        username is null
        or (
          username = btrim(username)
          and username ~ '^[A-Za-z0-9][A-Za-z0-9.-]{2,31}$'
        )
      );
  end if;
end
$$;

create unique index if not exists profiles_username_normalized_uidx
  on public.profiles (lower(btrim(username)))
  where username is not null;

create or replace function public.handle_dashboard_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles(id, email, full_name, role, username)
  values (
    new.id,
    new.email,
    new.raw_user_meta_data ->> 'full_name',
    'user',
    nullif(btrim(new.raw_user_meta_data ->> 'username'), '')
  )
  on conflict (id) do update set email = excluded.email;
  return new;
end
$$;

commit;
