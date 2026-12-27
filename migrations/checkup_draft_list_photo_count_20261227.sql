-- Applied to Supabase project jalkyairkabcnkovpgrb (wecare-emr attachments) on 2026-12-27.
-- checkup_draft_list: 경량 목록 RPC 에 photo_count(memo->payload->photos 배열 길이, 안전한 0 처리) 추가.
-- 반환 컬럼(OUT 목록)이 바뀌므로 DROP 후 CREATE — SECURITY INVOKER + PUBLIC/anon revoke + authenticated grant 유지.
begin;

drop function if exists public.checkup_draft_list(integer);

create function public.checkup_draft_list(p_limit integer default 200)
returns table(
  id text,
  row_name text,
  draft_name text,
  age text,
  date_key text,
  chart_no text,
  at_ms bigint,
  photos_skipped boolean,
  updated_at timestamptz,
  taken_at timestamptz,
  photo_count integer
)
language sql
stable
security invoker
set search_path to 'public'
as $function$
  SELECT
    a.id,
    a.name AS row_name,
    coalesce((a.memo::jsonb)->>'name', '') AS draft_name,
    coalesce((a.memo::jsonb)->>'age', '') AS age,
    coalesce((a.memo::jsonb)->>'dateKey', '') AS date_key,
    coalesce((a.memo::jsonb)->'payload'->'fields'->>'pt_chart', (a.memo::jsonb)->'payload'->>'chartNo', (a.memo::jsonb)->'payload'->>'chart', '') AS chart_no,
    CASE
      WHEN ((a.memo::jsonb)->>'at') ~ '^[0-9]+$' THEN ((a.memo::jsonb)->>'at')::bigint
      ELSE NULL
    END AS at_ms,
    coalesce(
      ((a.memo::jsonb)->>'photosSkipped')::boolean,
      ((a.memo::jsonb)->'payload'->>'photosSkipped')::boolean,
      false
    ) AS photos_skipped,
    a.updated_at,
    a.taken_at,
    CASE
      WHEN jsonb_typeof((a.memo::jsonb)->'payload'->'photos') = 'array'
        THEN jsonb_array_length((a.memo::jsonb)->'payload'->'photos')
      ELSE 0
    END AS photo_count
  FROM public.attachments a
  WHERE a.mime = 'application/vnd.wecare.checkup-draft+json'
    AND a.memo IS NOT NULL
    AND left(a.memo, 1) = '{'
    AND pg_input_is_valid(a.memo, 'jsonb')
  ORDER BY a.updated_at DESC
  LIMIT least(greatest(coalesce(p_limit, 200), 1), 200);
$function$;

revoke all on function public.checkup_draft_list(integer) from public;
revoke all on function public.checkup_draft_list(integer) from anon;
grant execute on function public.checkup_draft_list(integer) to authenticated;

commit;
