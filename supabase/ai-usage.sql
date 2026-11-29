-- Daily AI usage counter (per user) used by the vt-ai Edge Function. Additive, safe to run twice.
create table if not exists public.ai_usage (
  uid uuid not null,
  day date not null default current_date,
  n integer not null default 0,
  primary key (uid, day)
);
alter table public.ai_usage enable row level security;   -- no policies: only the service role (Edge Function) can touch it
create or replace function public.vt_ai_bump(p_uid uuid, p_limit integer)
returns integer language plpgsql security definer set search_path = public as $$
declare v integer;
begin
  insert into public.ai_usage(uid, day, n) values (p_uid, current_date, 1)
  on conflict (uid, day) do update set n = public.ai_usage.n + 1
  returning n into v;
  if v > p_limit then
    update public.ai_usage set n = n - 1 where uid = p_uid and day = current_date;
    return -1;
  end if;
  return v;
end $$;
revoke all on function public.vt_ai_bump(uuid, integer) from public, anon, authenticated;
grant execute on function public.vt_ai_bump(uuid, integer) to service_role;
