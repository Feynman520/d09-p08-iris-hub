-- IRIS Hub · © 2026 Sejun Ham (함세준) · MIT · https://feynman520.github.io/card/#home
-- 0006_checkin: 「하루 한 번 새 판 · 공지 확인」의 받는 쪽. IRIS 창이 하루에 한 번 check_in() 하나만 부른다.
-- 로그인 없이(anon) 넣기 전용 함수 한 길로만 들어오고, 표 넷은 아무도 직접 읽거나 고칠 수 없다(의견함 0005 와 같은 꼴).
-- 받는 것: 무작위 설치 번호(uuid) · IRIS 창의 판 번호 · 설치 패키지의 판 번호(있을 때). 받은 날(서울 날짜)은 서버가 적는다.
-- 받지 않는 것(칸 자체가 없다): 대화에 관한 것 전부(내용 · 횟수 · 있었는지) · 접속지 주소(IP) 원본 · 이메일 · 이름 ·
--   계정 · PC 이름 · 파일 · 폴더 이름. 설치 번호는 이름 · 계정 · 이메일과 이어져 있지 않다.
-- 접속지: (주소 + 날짜)를 섞은 md5 만 checkin_hits 에 하루 두었다 지운다. 그 표에는 설치 번호와 이을 칸이 없고,
--   의견함의 해시와 값이 겹치지 않게 앞에 'checkin:' 을 붙여 섞으며, 시각은 시간 단위로 내려 적는다(설치 기록의 시각과 맞대지 못하게).
-- 막이(새 줄을 만들 때만 센다): 같은 접속지 24시간 300건 · 하루에 처음 보는 설치 번호 3,000건 · installs_daily 100MB 넘으면 적지 않음.
--   막이에 걸리면 적지 않을 뿐 오류를 내지 않는다 — 공지는 그대로 돌려준다(stored=false). 도배가 다른 사람의 공지를 막지 못하게.
--   이미 오늘 줄이 있는 설치 번호의 두 번째 보고는 막이에 걸리지 않고 그 줄의 판만 고친다. 받은 시각은 적지 않는다(날짜만).
-- 보관: 날짜별 줄은 2년(730일) 뒤 지운다(호출 100번에 한 번꼴로 청소). forget_install() 로 그 설치 번호의 기록을 바로 지울 수 있다.
-- 공지: notices 의 signed(서명된 글) · sig(서명)를 그대로 돌려준다. 서명 확인은 창이 한다(서버는 글을 고치지 않는다).
--   공지 올리기 = server/ops/notice.mjs(운영자 승인 뒤). 재실행 가능(idempotent). 메신저 · 의견함의 표 · 함수 · 정책은 건드리지 않는다.

-- 설치 번호를 처음 본 날.
create table if not exists public.installs (
  install_id uuid primary key,
  first_day date not null,
  source text not null check (source in ('app', 'test'))
);
create index if not exists installs_first_day_idx on public.installs(first_day);
alter table public.installs enable row level security;
revoke all on public.installs from public, anon, authenticated;

-- 한 줄 = (설치 번호, 받은 날). 칸은 이 다섯뿐이다 — 대화에 관한 칸을 더하지 않는다(verify-rls 가 칸 이름을 대조한다).
-- 받은 시각은 적지 않는다(날짜만) — 하루 가운데 언제 IRIS 를 켰는지는 셈에 필요 없고, 사용자에게도 "받은 날짜"만 적는다고 알린다.
create table if not exists public.installs_daily (
  install_id uuid not null,
  day date not null,
  face text not null,
  pkg text,
  source text not null check (source in ('app', 'test')),
  primary key (install_id, day)
);
create index if not exists installs_daily_day_idx on public.installs_daily(day);
alter table public.installs_daily enable row level security;
revoke all on public.installs_daily from public, anon, authenticated;

-- 접속지 횟수 세기 전용. 원래 주소는 두지 않고 해시만, 하루 뒤 지운다. 설치 번호와 이을 칸을 두지 않는다.
create table if not exists public.checkin_hits (
  ip_hash text,
  at timestamptz not null default now()
);
create index if not exists checkin_hits_idx on public.checkin_hits(ip_hash, at);
create index if not exists checkin_hits_at_idx on public.checkin_hits(at);
alter table public.checkin_hits enable row level security;
revoke all on public.checkin_hits from public, anon, authenticated;

-- 공지. signed = 서명된 글 그대로(JSON 한 줄), sig = 그 글의 서명(base64). kind · below · starts · ends 는 서버가 고르는 데 쓰는 사본이다.
-- below 가 비어 있지 않으면 "창의 판이 이 판보다 낮은 PC 에만". source='test' 공지는 시험 호출에만 보인다.
create table if not exists public.notices (
  id text primary key check (id ~ '^N-[0-9]{8}-[0-9a-f]{6}$'),
  signed text not null check (char_length(signed) <= 2000),
  sig text not null,
  kind text not null check (kind in ('info', 'important')),
  below text check (below is null or below = '' or below ~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,5}$'),
  starts date not null,
  ends date not null,
  created_at timestamptz not null default now(),
  source text not null default 'app' check (source in ('app', 'test')),
  constraint notices_period check (ends >= starts and ends - starts <= 60)
);
create index if not exists notices_period_idx on public.notices(starts, ends);
alter table public.notices enable row level security;
revoke all on public.notices from public, anon, authenticated;

create or replace function public.check_in(
  p_install uuid, p_face text, p_pkg text default null, p_source text default 'app'
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c_ver constant text := '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,5}$';
  v_today date := (now() at time zone 'Asia/Seoul')::date;  -- 받은 날 = 서버 시각의 서울 날짜(창은 날짜를 보내지 않는다)
  v_ip text := ''; v_hash text; v_n int; v_seen boolean; v_known boolean; v_notices jsonb;
  v_store boolean := true;  -- 막이에 걸리면 적지 않는다. 그래도 공지는 돌려준다(도배가 공지까지 막지 못하게)
begin
  -- 거르기
  if p_install is null then raise exception 'bad' using errcode = '22023'; end if;
  if p_face is null or p_face !~ c_ver then raise exception 'bad' using errcode = '22023'; end if;
  p_pkg := nullif(p_pkg, '');
  if p_pkg is not null and p_pkg !~ c_ver then raise exception 'bad' using errcode = '22023'; end if;
  if coalesce(p_source, '') not in ('app', 'test') then raise exception 'bad' using errcode = '22023'; end if;

  -- 접속지: 원래 주소는 이 함수 밖으로 나가지 않는다. (주소 + 날짜) md5 만 만든다.
  begin
    v_ip := btrim(split_part(coalesce(current_setting('request.headers', true)::json ->> 'x-forwarded-for', ''), ',', 1));
  exception when others then v_ip := '';
  end;
  v_hash := case when v_ip = '' then null else md5('checkin:' || v_ip || ':' || v_today::text) end;
  delete from public.checkin_hits where at < now() - interval '1 day';

  -- 막이: 이 설치 번호의 오늘 줄이 아직 없을 때만(= 새 줄을 만들 때만) 센다.
  select exists(select 1 from public.installs_daily d where d.install_id = p_install and d.day = v_today) into v_seen;
  if not v_seen then
    if v_hash is not null then
      select count(*) into v_n from public.checkin_hits h where h.ip_hash = v_hash and h.at > now() - interval '24 hours';
      if v_n >= 300 then v_store := false; end if;
    end if;
    select exists(select 1 from public.installs i where i.install_id = p_install) into v_known;
    if not v_known then
      select count(*) into v_n from public.installs i where i.first_day = v_today;
      if v_n >= 3000 then v_store := false; end if;
    end if;
    if pg_total_relation_size('public.installs_daily') > 100 * 1024 * 1024 then v_store := false; end if;
  end if;

  -- 저장: 처음 본 날은 그대로 두고, 오늘 줄은 판만 나중 것으로 고친다(설치 패키지의 판이 비어 오면 적어 둔 값을 지우지 않는다).
  if v_store then
    insert into public.installs(install_id, first_day, source) values (p_install, v_today, p_source)
      on conflict (install_id) do nothing;
    insert into public.installs_daily(install_id, day, face, pkg, source) values (p_install, v_today, p_face, p_pkg, p_source)
      on conflict (install_id, day) do update set face = excluded.face, pkg = coalesce(excluded.pkg, public.installs_daily.pkg);
    if not v_seen then
      insert into public.checkin_hits(ip_hash, at) values (v_hash, date_trunc('hour', now()));
    end if;
  end if;

  -- 가끔 청소(호출 100번에 한 번꼴): 2년 지난 날짜별 줄과, 날짜별 줄이 하나도 안 남은 설치 번호.
  if random() < 0.01 then
    delete from public.installs_daily d where d.day < v_today - 730;
    delete from public.installs i where i.first_day < v_today - 730
      and not exists (select 1 from public.installs_daily d where d.install_id = i.install_id);
  end if;

  -- 공지: 오늘이 기간 안 · 같은 source · below 가 비었거나 창의 판이 below 보다 낮음. 중요 먼저 → 최신순 → 많아야 3건.
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'text', t.signed, 'sig', t.sig) order by t.rk), '[]'::jsonb)
    into v_notices
  from (
    select nt.id, nt.signed, nt.sig,
           row_number() over (order by (nt.kind = 'important') desc, nt.created_at desc, nt.id) as rk
    from public.notices nt
    where v_today between nt.starts and nt.ends
      and nt.source = p_source
      and (coalesce(nt.below, '') = ''
           or string_to_array(p_face, '.')::int[] < string_to_array(nt.below, '.')::int[])
    order by (nt.kind = 'important') desc, nt.created_at desc, nt.id
    limit 3
  ) t;

  return jsonb_build_object('ok', true, 'stored', v_store, 'notices', v_notices);
end $$;
revoke all on function public.check_in(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.check_in(uuid, text, text, text) to anon, authenticated;

-- 그 설치 번호의 기록을 지운다(창에서 확인을 끌 때 · 시험 줄 정리). 지운 날짜별 줄 수를 돌려준다.
-- 설치 번호는 122비트 무작위라 그 번호를 아는 것이 곧 그 PC 라는 증거다(따로 로그인을 두지 않는다).
create or replace function public.forget_install(
  p_install uuid, p_source text default 'app'
) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_n integer := 0;
begin
  if p_install is null then raise exception 'bad' using errcode = '22023'; end if;
  if coalesce(p_source, '') not in ('app', 'test') then raise exception 'bad' using errcode = '22023'; end if;
  delete from public.installs_daily d where d.install_id = p_install and d.source = p_source;
  get diagnostics v_n = row_count;
  delete from public.installs i where i.install_id = p_install
    and not exists (select 1 from public.installs_daily d where d.install_id = i.install_id);
  return v_n;
end $$;
revoke all on function public.forget_install(uuid, text) from public, anon, authenticated;
grant execute on function public.forget_install(uuid, text) to anon, authenticated;

insert into public.meta(key, value) values ('checkin', '0006') on conflict (key) do update set value = excluded.value;
