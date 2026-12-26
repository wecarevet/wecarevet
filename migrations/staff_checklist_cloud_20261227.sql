-- Applied to the wecare-emr production project on 2026-12-27.
create table if not exists public.checklist_daily (
  day date primary key,
  revision bigint not null default 1 check (revision > 0),
  payload jsonb not null check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 262144),
  updated_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now()
);

alter table public.checklist_daily enable row level security;
revoke all on public.checklist_daily from anon, authenticated;
grant select on public.checklist_daily to authenticated;
drop policy if exists checklist_active_staff_read on public.checklist_daily;
create policy checklist_active_staff_read on public.checklist_daily
  for select to authenticated using (public.is_staff());

create or replace function public.save_staff_checklist(
  p_day date, p_payload jsonb, p_expected_revision bigint
) returns table(day date, revision bigint, payload jsonb, updated_at timestamptz, updated_by uuid)
language plpgsql security definer set search_path = public, auth
as $$
declare current_revision bigint;
begin
  if auth.uid() is null or not public.is_staff() then
    raise exception 'staff_required' using errcode = '42501';
  end if;
  if p_day is null or jsonb_typeof(p_payload) <> 'object' or octet_length(p_payload::text) > 262144 then
    raise exception 'invalid_checklist_payload' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_day::text, 0));
  select c.revision into current_revision from public.checklist_daily c where c.day = p_day for update;
  if not found then
    if p_expected_revision is distinct from 0 then raise exception 'checklist_conflict' using errcode = '40001'; end if;
    insert into public.checklist_daily(day, revision, payload, updated_by)
      values (p_day, 1, p_payload, auth.uid()) returning * into day, revision, payload, updated_at, updated_by;
  else
    if current_revision is distinct from p_expected_revision then raise exception 'checklist_conflict' using errcode = '40001'; end if;
    update public.checklist_daily c set revision = c.revision + 1, payload = p_payload,
      updated_by = auth.uid(), updated_at = now()
      where c.day = p_day returning c.day, c.revision, c.payload, c.updated_at, c.updated_by
      into day, revision, payload, updated_at, updated_by;
  end if;
  return next;
end;
$$;
revoke all on function public.save_staff_checklist(date, jsonb, bigint) from public, anon;
grant execute on function public.save_staff_checklist(date, jsonb, bigint) to authenticated;

-- Realtime publication lets other staff clients receive updates immediately.
do $$ begin
  execute 'alter publication supabase_realtime add table public.checklist_daily';
exception when duplicate_object then null;
end $$;
