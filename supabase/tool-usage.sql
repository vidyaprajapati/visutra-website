-- VISUTRA — tool usage log (run once in Supabase → SQL Editor). Safe to run again.
-- Each search on a free tool adds a row. People can add rows only for themselves and can read only their own;
-- store admins (public.store_admins) can read everything, for the admin page. Nobody can change or delete rows.
create table if not exists public.tool_usage (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  tool text not null check (char_length(tool) between 1 and 40),
  mode text not null default '' check (char_length(mode) <= 40),
  count integer not null default 1 check (count between 0 and 10000),
  created_at timestamptz not null default now()
);
create index if not exists tool_usage_tool_time on public.tool_usage (tool, created_at desc);
create index if not exists tool_usage_user on public.tool_usage (user_id, created_at desc);
alter table public.tool_usage enable row level security;

drop policy if exists tool_usage_insert_own on public.tool_usage;
create policy tool_usage_insert_own on public.tool_usage for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists tool_usage_read on public.tool_usage;
create policy tool_usage_read on public.tool_usage for select to authenticated
  using (user_id = auth.uid() or public.vt_is_store_admin());
-- no update / delete policies: the log can't be edited
revoke update, delete on public.tool_usage from anon, authenticated;
grant select, insert on public.tool_usage to authenticated;

-- usage per tool and mode for the last N days (admins only)
create or replace function public.vt_tool_usage_summary(p_days integer default 30)
returns table (tool text, mode text, searches bigint, items bigint, users bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.vt_is_store_admin() then raise exception 'VT_DENIED: admins only'; end if;
  return query select u.tool, u.mode, count(*)::bigint, coalesce(sum(u.count), 0)::bigint, count(distinct u.user_id)::bigint
    from public.tool_usage u where u.created_at >= now() - make_interval(days => greatest(1, least(p_days, 3650)))
    group by u.tool, u.mode order by 3 desc;
end $$;
grant execute on function public.vt_tool_usage_summary(integer) to authenticated;
