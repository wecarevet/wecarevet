-- ============================================================================
-- 마이 위케어 (보호자용 앱) 1단계 — 2026-12-28
-- 운영 Supabase 프로젝트 jalkyairkabcnkovpgrb · 신규 guardian_* 테이블만 추가한다.
-- 기존 테이블은 읽지도 쓰지도 변경하지 않는다(순수 CREATE IF NOT EXISTS / 신규 RPC).
--
-- 보안 원칙
--  · guardian_* 5개 테이블 모두 RLS ENABLE.
--  · anon: 테이블 권한 0 (GRANT 없음 · REVOKE ALL) → 직접 SELECT/INSERT/UPDATE/DELETE 불가.
--  · authenticated(직원): public.is_staff() 인 활성 직원만 접근. 비직원은 0행/거부.
--  · 보호자는 테이블에 직접 닿지 못하고 SECURITY DEFINER RPC 5개로만 자기 데이터를 읽는다.
--    - guardian_verify(토큰, 뒤4자리) → 30일 세션 토큰 발급 (5회 오입력 시 15분 잠금)
--    - guardian_portal_load(세션) → 프로필 + 보고서/접종/보험서류 메타 목록
--    - guardian_get_report(세션, 보고서 id) → 본인 반려동물 보고서만(HTML 또는 PDF base64)
--    - guardian_get_doc(세션, 서류 id) → 본인 반려동물 보험서류만(base64)
--    - guardian_logout(세션) → 세션 폐기
--  · 파일은 private bucket 대신 DB base64 컬럼(file_b64 / content_b64)에 저장한다.
--    (보호자 열람은 세션 검증 RPC 한 길목으로만 가능하고, 직원 세션 없이 Storage 에 닿을 길을 만들지 않는다.
--     최대 10MB 파일 = base64 약 13.3MB 응답을 실서버에서 검증한다.)
--  · access_token(48자 hex) / pin_hash(bcrypt) 는 authenticated 에게 SELECT 만 열고
--    직접 UPDATE 권한은 주지 않는다 — 발급·재발급·뒤4자리 변경·비활성화는 staff 전용 RPC 로만.
--  · 세션은 평문을 저장하지 않는다(sha256 hex 해시만 guardian_sessions.session_hash 에 저장, 30일).
-- ============================================================================

begin;

create extension if not exists pgcrypto with schema extensions;

-- ── 1. 보호자·반려동물 ────────────────────────────────────────────────────────
create table if not exists public.guardian_pets (
  id uuid primary key default gen_random_uuid(),
  access_token text not null unique check (access_token ~ '^[a-f0-9]{32,128}$'),
  pin_hash text not null,
  guardian_label text not null default '',
  pet_name text not null check (char_length(pet_name) between 1 and 80),
  species text not null check (species in ('dog', 'cat')),
  breed text not null default '',
  birth_year text not null default '',
  sex text not null default '',
  chart_no text not null default '',
  active boolean not null default true,
  failed_attempts integer not null default 0 check (failed_attempts >= 0),
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.guardian_pets is '마이 위케어 보호자·반려동물 (직원 전용 RLS · 보호자는 RPC 로만)';

-- ── 2. 보호자 세션 (30일) ────────────────────────────────────────────────────
create table if not exists public.guardian_sessions (
  session_hash text primary key check (session_hash ~ '^[a-f0-9]{64}$'),
  pet_id uuid not null references public.guardian_pets(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists guardian_sessions_pet_idx on public.guardian_sessions(pet_id, created_at desc);

-- ── 3. 보고서 (심장보고서 · 건강검진 · 기타) ─────────────────────────────────
create table if not exists public.guardian_reports (
  id uuid primary key default gen_random_uuid(),
  pet_id uuid not null references public.guardian_pets(id) on delete cascade,
  kind text not null check (kind in ('heart', 'checkup', 'other')),
  title text not null check (char_length(title) between 1 and 160),
  summary text not null default '',
  exam_date date,
  content_type text not null default 'html' check (content_type in ('html', 'pdf')),
  html_content text,
  file_b64 text,
  file_name text not null default '',
  mime_type text not null default '',
  file_size integer not null default 0 check (file_size >= 0 and file_size <= 10485760),
  source_ref text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint guardian_reports_content_chk check (
    (content_type = 'html' and html_content is not null and char_length(html_content) > 0)
    or (content_type = 'pdf' and file_b64 is not null and char_length(file_b64) > 0
        and file_size > 0 and file_size <= 10485760 and octet_length(file_b64) <= 14000000)
  )
);
create index if not exists guardian_reports_pet_idx on public.guardian_reports(pet_id, exam_date desc nulls last, created_at desc);

-- ── 4. 접종 · 심장사상충 · 내원 기록 ─────────────────────────────────────────
create table if not exists public.guardian_records (
  id uuid primary key default gen_random_uuid(),
  pet_id uuid not null references public.guardian_pets(id) on delete cascade,
  kind text not null check (kind in ('vaccine', 'heartworm', 'visit')),
  title text not null check (char_length(title) between 1 and 120),
  record_date date not null,
  next_due date,
  memo text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists guardian_records_pet_idx on public.guardian_records(pet_id, record_date desc, created_at desc);

-- ── 5. 보험 서류 (영수증 · 세부내역서 · 소견서 · 진단서 · 기타) ───────────────
create table if not exists public.guardian_docs (
  id uuid primary key default gen_random_uuid(),
  pet_id uuid not null references public.guardian_pets(id) on delete cascade,
  doc_type text not null check (doc_type in ('receipt', 'detail', 'opinion', 'diagnosis', 'other')),
  title text not null check (char_length(title) between 1 and 160),
  doc_date date,
  file_name text not null check (char_length(file_name) between 1 and 200),
  mime_type text not null check (mime_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  file_size integer not null check (file_size > 0 and file_size <= 10485760),
  content_b64 text not null check (octet_length(content_b64) <= 14000000),
  memo text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists guardian_docs_pet_idx on public.guardian_docs(pet_id, doc_date desc nulls last, created_at desc);

-- ── updated_at 자동 갱신 ────────────────────────────────────────────────────
create or replace function public.guardian_touch_updated_at()
returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists guardian_pets_touch on public.guardian_pets;
create trigger guardian_pets_touch before update on public.guardian_pets
  for each row execute function public.guardian_touch_updated_at();
drop trigger if exists guardian_reports_touch on public.guardian_reports;
create trigger guardian_reports_touch before update on public.guardian_reports
  for each row execute function public.guardian_touch_updated_at();
drop trigger if exists guardian_records_touch on public.guardian_records;
create trigger guardian_records_touch before update on public.guardian_records
  for each row execute function public.guardian_touch_updated_at();

-- ── RLS · 권한 ──────────────────────────────────────────────────────────────
alter table public.guardian_pets     enable row level security;
alter table public.guardian_sessions enable row level security;
alter table public.guardian_reports  enable row level security;
alter table public.guardian_records  enable row level security;
alter table public.guardian_docs     enable row level security;

-- Supabase 기본 부여(anon/authenticated ALL)부터 전부 회수한다.
revoke all on public.guardian_pets, public.guardian_sessions, public.guardian_reports,
  public.guardian_records, public.guardian_docs from public, anon, authenticated;

-- 직원(authenticated + is_staff())만. anon 은 어떤 테이블 권한도 없다.
grant select on public.guardian_pets to authenticated;
grant update (guardian_label, pet_name, species, breed, birth_year, sex, chart_no)
  on public.guardian_pets to authenticated;
grant select, delete on public.guardian_sessions to authenticated;
grant select, insert, update, delete on public.guardian_reports to authenticated;
grant select, insert, update, delete on public.guardian_records to authenticated;
grant select, insert, delete on public.guardian_docs to authenticated;

drop policy if exists guardian_pets_staff on public.guardian_pets;
create policy guardian_pets_staff on public.guardian_pets
  for select to authenticated using (public.is_staff());
drop policy if exists guardian_pets_staff_update on public.guardian_pets;
create policy guardian_pets_staff_update on public.guardian_pets
  for update to authenticated using (public.is_staff()) with check (public.is_staff());

drop policy if exists guardian_sessions_staff on public.guardian_sessions;
create policy guardian_sessions_staff on public.guardian_sessions
  for select to authenticated using (public.is_staff());
drop policy if exists guardian_sessions_staff_delete on public.guardian_sessions;
create policy guardian_sessions_staff_delete on public.guardian_sessions
  for delete to authenticated using (public.is_staff());

drop policy if exists guardian_reports_staff on public.guardian_reports;
create policy guardian_reports_staff on public.guardian_reports
  for all to authenticated using (public.is_staff()) with check (public.is_staff());

drop policy if exists guardian_records_staff on public.guardian_records;
create policy guardian_records_staff on public.guardian_records
  for all to authenticated using (public.is_staff()) with check (public.is_staff());

drop policy if exists guardian_docs_staff on public.guardian_docs;
create policy guardian_docs_staff on public.guardian_docs
  for all to authenticated using (public.is_staff()) with check (public.is_staff());

-- ── 내부 도우미 (권한 없음) ─────────────────────────────────────────────────
create or replace function public.guardian_session_pet(p_session text)
returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare v_pet uuid;
begin
  if p_session is null or p_session !~ '^[a-f0-9]{32,128}$' then
    return null;
  end if;
  select s.pet_id into v_pet
    from public.guardian_sessions s
    join public.guardian_pets p on p.id = s.pet_id and p.active is true
   where s.session_hash = encode(extensions.digest(p_session, 'sha256'), 'hex')
     and s.expires_at > now()
   limit 1;
  return v_pet;
end;
$$;
revoke all on function public.guardian_session_pet(text) from public, anon, authenticated;

create or replace function public.guardian_pet_json(p public.guardian_pets)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'id', p.id,
    'pet_name', p.pet_name,
    'species', p.species,
    'breed', p.breed,
    'birth_year', p.birth_year,
    'sex', p.sex,
    'guardian_label', p.guardian_label,
    'created_at', p.created_at
  );
$$;
revoke all on function public.guardian_pet_json(public.guardian_pets) from public, anon, authenticated;

-- ── 보호자 RPC 1: 로그인 (토큰 + 뒤 4자리) ───────────────────────────────────
create or replace function public.guardian_verify(p_token text, p_last4 text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_pet public.guardian_pets%rowtype;
  v_now timestamptz := now();
  v_session text;
  v_hash text;
  v_expires timestamptz;
begin
  -- 형식이 틀리거나 없는 토큰 · 비활성 모두 똑같은 일반 오류 (bcrypt 시간도 맞춘다)
  if p_token is null or p_token !~ '^[a-f0-9]{32,128}$' or p_last4 is null or p_last4 !~ '^[0-9]{4}$' then
    perform extensions.crypt(coalesce(p_last4, '0000'), extensions.gen_salt('bf', 8));
    return jsonb_build_object('ok', false, 'error', 'invalid');
  end if;

  select * into v_pet from public.guardian_pets where access_token = p_token for update;
  if not found or v_pet.active is not true then
    perform extensions.crypt(p_last4, extensions.gen_salt('bf', 8));
    return jsonb_build_object('ok', false, 'error', 'invalid');
  end if;

  -- 잠김 상태
  if v_pet.locked_until is not null and v_pet.locked_until > v_now then
    return jsonb_build_object('ok', false, 'error', 'locked',
      'retry_after', greatest(1, ceil(extract(epoch from (v_pet.locked_until - v_now)))::int));
  end if;
  if v_pet.locked_until is not null and v_pet.locked_until <= v_now then
    update public.guardian_pets set locked_until = null, failed_attempts = 0 where id = v_pet.id;
    v_pet.failed_attempts := 0;
    v_pet.locked_until := null;
  end if;

  if v_pet.pin_hash is null or extensions.crypt(p_last4, v_pet.pin_hash) <> v_pet.pin_hash then
    if v_pet.failed_attempts + 1 >= 5 then
      update public.guardian_pets
         set failed_attempts = 0, locked_until = v_now + interval '15 minutes'
       where id = v_pet.id;
      return jsonb_build_object('ok', false, 'error', 'locked', 'retry_after', 900);
    end if;
    update public.guardian_pets set failed_attempts = v_pet.failed_attempts + 1 where id = v_pet.id;
    return jsonb_build_object('ok', false, 'error', 'invalid',
      'attempts_left', 5 - (v_pet.failed_attempts + 1));
  end if;

  -- 성공 — 세션 발급 (평문은 응답으로만, DB 에는 sha256 만)
  update public.guardian_pets set failed_attempts = 0, locked_until = null where id = v_pet.id;
  v_session := encode(extensions.gen_random_bytes(32), 'hex');
  v_hash := encode(extensions.digest(v_session, 'sha256'), 'hex');
  v_expires := v_now + interval '30 days';
  insert into public.guardian_sessions(session_hash, pet_id, expires_at)
    values (v_hash, v_pet.id, v_expires);
  -- 한 반려동물당 최근 10세션만 남기고 만료 세션은 정리
  delete from public.guardian_sessions s
   where s.pet_id = v_pet.id
     and (s.expires_at <= v_now
          or s.session_hash not in (
            select k.session_hash from public.guardian_sessions k
             where k.pet_id = v_pet.id
             order by k.created_at desc limit 10));
  return jsonb_build_object(
    'ok', true,
    'session_token', v_session,
    'expires_at', v_expires,
    'pet', public.guardian_pet_json(v_pet)
  );
end;
$$;
revoke all on function public.guardian_verify(text, text) from public;
grant execute on function public.guardian_verify(text, text) to anon, authenticated;

-- ── 보호자 RPC 2: 포털 전체 (프로필 + 메타 목록, 본문·파일 없음) ─────────────
create or replace function public.guardian_portal_load(p_session text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_pet_id uuid;
  v_pet public.guardian_pets%rowtype;
  v_expires timestamptz;
begin
  v_pet_id := public.guardian_session_pet(p_session);
  if v_pet_id is null then
    return jsonb_build_object('ok', false, 'error', 'session');
  end if;
  select * into v_pet from public.guardian_pets where id = v_pet_id and active is true;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'session');
  end if;
  select s.expires_at into v_expires from public.guardian_sessions s
   where s.session_hash = encode(extensions.digest(p_session, 'sha256'), 'hex');
  return jsonb_build_object(
    'ok', true,
    'server_time', now(),
    'session_expires_at', v_expires,
    'pet', public.guardian_pet_json(v_pet),
    'reports', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id, 'kind', r.kind, 'title', r.title, 'summary', r.summary,
        'exam_date', r.exam_date, 'content_type', r.content_type,
        'file_name', r.file_name, 'mime_type', r.mime_type, 'file_size', r.file_size,
        'created_at', r.created_at
      ) order by r.exam_date desc nulls last, r.created_at desc)
      from public.guardian_reports r where r.pet_id = v_pet_id
    ), '[]'::jsonb),
    'records', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', x.id, 'kind', x.kind, 'title', x.title, 'record_date', x.record_date,
        'next_due', x.next_due, 'memo', x.memo, 'created_at', x.created_at
      ) order by x.record_date desc, x.created_at desc)
      from public.guardian_records x where x.pet_id = v_pet_id
    ), '[]'::jsonb),
    'docs', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', d.id, 'doc_type', d.doc_type, 'title', d.title, 'doc_date', d.doc_date,
        'file_name', d.file_name, 'mime_type', d.mime_type, 'file_size', d.file_size,
        'memo', d.memo, 'created_at', d.created_at
      ) order by d.doc_date desc nulls last, d.created_at desc)
      from public.guardian_docs d where d.pet_id = v_pet_id
    ), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.guardian_portal_load(text) from public;
grant execute on function public.guardian_portal_load(text) to anon, authenticated;

-- ── 보호자 RPC 3: 보고서 본문 (소유 pet_id 일치 필수) ────────────────────────
create or replace function public.guardian_get_report(p_session text, p_report_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_pet_id uuid;
  v_row public.guardian_reports%rowtype;
begin
  v_pet_id := public.guardian_session_pet(p_session);
  if v_pet_id is null or p_report_id is null then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  select * into v_row from public.guardian_reports r
   where r.id = p_report_id and r.pet_id = v_pet_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  return jsonb_build_object(
    'ok', true,
    'id', v_row.id, 'kind', v_row.kind, 'title', v_row.title, 'summary', v_row.summary,
    'exam_date', v_row.exam_date, 'content_type', v_row.content_type,
    'html_content', v_row.html_content, 'file_b64', v_row.file_b64,
    'file_name', v_row.file_name, 'mime_type', v_row.mime_type, 'file_size', v_row.file_size
  );
end;
$$;
revoke all on function public.guardian_get_report(text, uuid) from public;
grant execute on function public.guardian_get_report(text, uuid) to anon, authenticated;

-- ── 보호자 RPC 4: 보험 서류 파일 (소유 pet_id 일치 필수) ────────────────────
create or replace function public.guardian_get_doc(p_session text, p_doc_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_pet_id uuid;
  v_row public.guardian_docs%rowtype;
begin
  v_pet_id := public.guardian_session_pet(p_session);
  if v_pet_id is null or p_doc_id is null then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  select * into v_row from public.guardian_docs d
   where d.id = p_doc_id and d.pet_id = v_pet_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  return jsonb_build_object(
    'ok', true,
    'id', v_row.id, 'doc_type', v_row.doc_type, 'title', v_row.title,
    'doc_date', v_row.doc_date, 'file_name', v_row.file_name, 'mime_type', v_row.mime_type,
    'file_size', v_row.file_size, 'memo', v_row.memo, 'content_b64', v_row.content_b64
  );
end;
$$;
revoke all on function public.guardian_get_doc(text, uuid) from public;
grant execute on function public.guardian_get_doc(text, uuid) to anon, authenticated;

-- ── 보호자 RPC 5: 로그아웃 ──────────────────────────────────────────────────
create or replace function public.guardian_logout(p_session text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if p_session is not null and p_session ~ '^[a-f0-9]{32,128}$' then
    delete from public.guardian_sessions
     where session_hash = encode(extensions.digest(p_session, 'sha256'), 'hex');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.guardian_logout(text) from public;
grant execute on function public.guardian_logout(text) to anon, authenticated;

-- ── 직원 전용 RPC (authenticated + is_staff() 만) ───────────────────────────
create or replace function public.guardian_staff_create_pet(
  p_guardian_label text,
  p_last4 text,
  p_pet_name text,
  p_species text,
  p_breed text,
  p_birth_year text,
  p_sex text,
  p_chart_no text
) returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text;
  v_row public.guardian_pets%rowtype;
begin
  if auth.uid() is null or not public.is_staff() then
    raise exception 'staff_required' using errcode = '42501';
  end if;
  if p_last4 is null or p_last4 !~ '^[0-9]{4}$' then
    raise exception 'invalid_last4' using errcode = '22023';
  end if;
  if p_pet_name is null or char_length(btrim(p_pet_name)) = 0 then
    raise exception 'pet_name_required' using errcode = '22023';
  end if;
  if p_species not in ('dog', 'cat') then
    raise exception 'invalid_species' using errcode = '22023';
  end if;

  v_token := encode(extensions.gen_random_bytes(24), 'hex');
  insert into public.guardian_pets(
    access_token, pin_hash, guardian_label, pet_name, species, breed, birth_year, sex, chart_no
  ) values (
    v_token,
    extensions.crypt(p_last4, extensions.gen_salt('bf', 8)),
    left(btrim(coalesce(p_guardian_label, '')), 60),
    left(btrim(p_pet_name), 80),
    p_species,
    left(btrim(coalesce(p_breed, '')), 60),
    left(btrim(coalesce(p_birth_year, '')), 10),
    left(btrim(coalesce(p_sex, '')), 20),
    left(btrim(coalesce(p_chart_no, '')), 40)
  ) returning * into v_row;

  return jsonb_build_object('ok', true, 'access_token', v_row.access_token,
    'pet', public.guardian_pet_json(v_row));
end;
$$;
revoke all on function public.guardian_staff_create_pet(text, text, text, text, text, text, text, text) from public, anon;
grant execute on function public.guardian_staff_create_pet(text, text, text, text, text, text, text, text) to authenticated;

create or replace function public.guardian_staff_rotate_token(p_pet_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text;
begin
  if auth.uid() is null or not public.is_staff() then
    raise exception 'staff_required' using errcode = '42501';
  end if;
  v_token := encode(extensions.gen_random_bytes(24), 'hex');
  update public.guardian_pets set access_token = v_token where id = p_pet_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  delete from public.guardian_sessions where pet_id = p_pet_id;
  return jsonb_build_object('ok', true, 'id', p_pet_id, 'access_token', v_token);
end;
$$;
revoke all on function public.guardian_staff_rotate_token(uuid) from public, anon;
grant execute on function public.guardian_staff_rotate_token(uuid) to authenticated;

create or replace function public.guardian_staff_set_pin(p_pet_id uuid, p_last4 text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if auth.uid() is null or not public.is_staff() then
    raise exception 'staff_required' using errcode = '42501';
  end if;
  if p_last4 is null or p_last4 !~ '^[0-9]{4}$' then
    raise exception 'invalid_last4' using errcode = '22023';
  end if;
  update public.guardian_pets
     set pin_hash = extensions.crypt(p_last4, extensions.gen_salt('bf', 8)),
         failed_attempts = 0, locked_until = null
   where id = p_pet_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  delete from public.guardian_sessions where pet_id = p_pet_id;
  return jsonb_build_object('ok', true, 'id', p_pet_id);
end;
$$;
revoke all on function public.guardian_staff_set_pin(uuid, text) from public, anon;
grant execute on function public.guardian_staff_set_pin(uuid, text) to authenticated;

create or replace function public.guardian_staff_set_active(p_pet_id uuid, p_active boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if auth.uid() is null or not public.is_staff() then
    raise exception 'staff_required' using errcode = '42501';
  end if;
  update public.guardian_pets set active = coalesce(p_active, false) where id = p_pet_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if coalesce(p_active, false) is not true then
    delete from public.guardian_sessions where pet_id = p_pet_id;
  end if;
  return jsonb_build_object('ok', true, 'id', p_pet_id, 'active', coalesce(p_active, false));
end;
$$;
revoke all on function public.guardian_staff_set_active(uuid, boolean) from public, anon;
grant execute on function public.guardian_staff_set_active(uuid, boolean) to authenticated;

commit;
