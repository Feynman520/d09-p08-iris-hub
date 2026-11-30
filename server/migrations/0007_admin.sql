-- IRIS Hub · © 2026 Sejun Ham (함세준) · MIT · https://feynman520.github.io/card/#home
-- 0007_admin: 관리자 화면(홈페이지 /admin)이 읽는 한 길. 로그인한 계정이 관리자 명단에 있을 때만 admin_dashboard() 가 숫자를 돌려준다.
-- 관리자 명단(admins)에는 계정 번호(uuid)만 둔다 — 이메일 · 이름을 이 저장소(공개)와 이 파일에 적지 않는다.
--   명단에 넣고 빼기 = server/ops/admin.mjs(운영자가 자기 PC 에서, Management API 로). 표를 직접 읽거나 고칠 길은 없다.
-- 돌려주는 것은 수와 날짜뿐이다 — 이메일 · 이름 · 의견 글 · 메시지 · 설치 번호 · 접속지 값은 싣지 않는다(verify-rls 가 대조).
-- admin_snapshots: 운영자 PC 가 하루 한 번 올리는 요약(백업 상태 · 아직 올리지 않은 커밋 수 · 할 일 · 주간 숫자). 운영자만 쓰고 관리자만 읽는다.
--   여기에도 개인정보 · 열쇠 · 대화에 관한 것을 올리지 않는다(올리는 쪽 = 운영자 PC 의 도구).
-- 재실행 가능(idempotent). 메신저 · 의견함 · 새 판 확인의 표 · 함수 · 정책은 건드리지 않는다(읽기만 한다).

create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.admins enable row level security;
revoke all on public.admins from public, anon, authenticated;

create table if not exists public.admin_snapshots (
  kind text primary key check (kind in ('laptop', 'ledger')),
  body jsonb not null check (pg_column_size(body) <= 300000),
  updated_at timestamptz not null default now()
);
alter table public.admin_snapshots enable row level security;
revoke all on public.admin_snapshots from public, anon, authenticated;

-- 지금 로그인한 계정이 관리자인가. 로그인하지 않았으면 거짓.
create or replace function public.is_admin()
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins a where a.user_id = auth.uid());
$$;
revoke all on function public.is_admin() from public, anon, authenticated;
grant execute on function public.is_admin() to authenticated;

-- 관리자 화면의 숫자 전부를 한 번에. 관리자가 아니면 not_admin(42501).
create or replace function public.admin_dashboard()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v jsonb;
begin
  if not public.is_admin() then
    raise exception 'not_admin' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'schema', 1,
    'today', v_today,
    'accounts', (
      select jsonb_build_object(
        'total', count(*),
        'month_active', count(*) filter (where (u.last_sign_in_at at time zone 'Asia/Seoul')::date >= date_trunc('month', v_today)::date),
        'new_30d', count(*) filter (where (u.created_at at time zone 'Asia/Seoul')::date > v_today - 30))
      from auth.users u),
    'feedback', (
      select jsonb_build_object(
        'total', count(*),
        'open', count(*) filter (where f.status <> 'done'),
        'in_7d', count(*) filter (where (f.created_at at time zone 'Asia/Seoul')::date > v_today - 7))
      from public.feedback f where f.source <> 'test'),
    'installs', jsonb_build_object(
      'total', (select count(*) from public.installs i where i.source = 'app'),
      'new_7d', (select count(*) from public.installs i where i.source = 'app' and i.first_day > v_today - 7),
      'active_today', (select count(*) from public.installs_daily d where d.source = 'app' and d.day = v_today),
      'active_7d', (select count(distinct d.install_id) from public.installs_daily d where d.source = 'app' and d.day > v_today - 7),
      'active_30d', (select count(distinct d.install_id) from public.installs_daily d where d.source = 'app' and d.day > v_today - 30),
      'daily', (
        select coalesce(jsonb_agg(jsonb_build_object(
            'day', g.day,
            'active', (select count(*) from public.installs_daily d where d.source = 'app' and d.day = g.day),
            'new', (select count(*) from public.installs i where i.source = 'app' and i.first_day = g.day)) order by g.day), '[]'::jsonb)
        from (select generate_series(v_today - 29, v_today, interval '1 day')::date as day) g),
      'by_face', (
        select coalesce(jsonb_object_agg(y.face, y.n), '{}'::jsonb)
        from (select x.face, count(*) as n
              from (select distinct on (d.install_id) d.install_id, d.face
                    from public.installs_daily d where d.source = 'app' and d.day > v_today - 7
                    order by d.install_id, d.day desc) x
              group by x.face) y)),
    'notices', (
      select jsonb_build_object(
        'live', count(*) filter (where n.starts <= v_today and n.ends >= v_today),
        'total', count(*))
      from public.notices n where n.source = 'app'),
    'messenger', jsonb_build_object(
      'contacts', (select count(*) from public.contacts),
      'waiting_messages', (select count(*) from public.messages)),
    'db_bytes', pg_database_size(current_database()),
    'snapshots', (
      select coalesce(jsonb_object_agg(s.kind, jsonb_build_object('updated_at', s.updated_at, 'body', s.body)), '{}'::jsonb)
      from public.admin_snapshots s)
  ) into v;
  return v;
end $$;
revoke all on function public.admin_dashboard() from public, anon, authenticated;
grant execute on function public.admin_dashboard() to authenticated;

insert into public.meta(key, value) values ('admin', '0007') on conflict (key) do update set value = excluded.value;
