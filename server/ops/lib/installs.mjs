// IRIS Hub · © 2026 Sejun Ham (함세준) · MIT · https://feynman520.github.io/card/#home
// 주간 설치 숫자(0006_checkin 의 installs · installs_daily)를 읽는 SQL 을 만드는 순수 함수.
// 네트워크를 건드리지 않는다(시험 = test/installs.test.mjs 는 글자가 만들어지는지만 본다). 쓰는 곳 = server/ops/installs.mjs.
import { addDays, dayNumber, todayKst } from './notice.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 그 날이 든 주의 월요일(YYYY-MM-DD). */
export function mondayOf(day) {
  const t = dayNumber(day);
  if (t == null) throw new Error(`날짜 모양이 아닙니다: ${day}`);
  const dow = new Date(t).getUTCDay(); // 0 = 일요일
  return addDays(day, -((dow + 6) % 7));
}

/** --week 인자를 주(월요일 ~ 일요일)로 바꾼다. 없으면 지난주(서울 날짜 기준). 월요일이 아니면 멈춘다. */
export function weekRange(weekArg, now = new Date()) {
  let start;
  if (weekArg == null || weekArg === '') start = addDays(mondayOf(todayKst(now)), -7);
  else {
    if (dayNumber(weekArg) == null) throw new Error(`--week 는 YYYY-MM-DD 모양의 월요일이어야 합니다: ${weekArg}`);
    if (mondayOf(weekArg) !== weekArg) throw new Error(`--week ${weekArg} 는 월요일이 아닙니다(그 주의 월요일 = ${mondayOf(weekArg)})`);
    start = weekArg;
  }
  return { start, end: addDays(start, 6) };
}

/** 제외 목록 파일의 글 → 설치 번호 배열. 한 줄에 하나, # 뒤는 설명. 모양이 틀린 줄이 있으면 멈춘다. */
export function parseExcludeList(text) {
  const out = [];
  String(text).split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/#.*$/, '').trim().toLowerCase();
    if (!line) return;
    if (!UUID_RE.test(line)) throw new Error(`제외 목록 ${i + 1}번째 줄이 설치 번호(uuid) 모양이 아닙니다`);
    if (!out.includes(line)) out.push(line);
  });
  return out;
}

/**
 * 주간 숫자를 한 줄로 돌려주는 SQL 한 벌. 읽기만 하며 source='app' 만 센다(시험 줄 · 제외 목록은 뺀다).
 * @param {{ start: string, exclude?: string[] }} o start = 그 주의 월요일
 */
export function buildInstallsSql({ start, exclude = [] }) {
  if (dayNumber(start) == null || mondayOf(start) !== start) throw new Error(`start 는 월요일(YYYY-MM-DD)이어야 합니다: ${start}`);
  for (const id of exclude) if (!UUID_RE.test(id)) throw new Error('exclude 에 설치 번호(uuid) 모양이 아닌 값이 있습니다');
  const ex = exclude.length
    ? `select unnest(array[${exclude.map((id) => `'${id}'`).join(', ')}]::uuid[]) as install_id`
    : 'select null::uuid as install_id where false';
  return `-- 주간 설치 숫자: ${start} (월) ~ ${addDays(start, 6)} (일). 날짜는 서버가 적은 서울 날짜다.
with p as (select date '${start}' as w0, date '${start}' + 6 as w1),
ex as (${ex}),
-- 셈에 넣는 줄: 앱이 보낸 것만(시험 줄 제외), 제외 목록의 설치 번호는 뺀다.
d as (select install_id, day, face from public.installs_daily
      where source = 'app' and install_id not in (select install_id from ex)),
i as (select install_id, first_day from public.installs
      where source = 'app' and install_id not in (select install_id from ex)),
-- 그 주에 하루라도 켠 설치: 켠 일수와 그 주에 마지막으로 보고한 판.
act as (select d.install_id, count(*)::int as days, (array_agg(d.face order by d.day desc))[1] as face
        from d, p where d.day between p.w0 and p.w1 group by d.install_id),
-- 그 주에 처음 관측된 설치.
neu as (select i.install_id, i.first_day from i, p where i.first_day between p.w0 and p.w1),
-- 그 가운데 처음 본 뒤 7일 안(다음 날 ~ 7일째)에 다른 날 다시 켠 설치.
neu_back as (select n.install_id from neu n where exists (
        select 1 from d where d.install_id = n.install_id and d.day > n.first_day and d.day <= n.first_day + 7)),
-- 4주 전 주에 처음 관측된 설치와, 그 가운데 이번 주에도 켠 설치.
coh as (select i.install_id from i, p where i.first_day between p.w0 - 28 and p.w1 - 28),
coh_kept as (select c.install_id from coh c where exists (select 1 from act a where a.install_id = c.install_id))
select
  (select w0 from p)::text as week_start,
  (select w1 from p)::text as week_end,
  ((now() at time zone 'Asia/Seoul')::date)::text as today,
  (select count(*) from ex)::int as excluded,
  (select count(*) from act)::int as active,                                  -- (1) 주간 활성 설치
  (select count(*) from neu)::int as new_installs,                            -- (2) 새로 관측된 설치
  (select count(*) from neu_back)::int as new_returned,                       -- (3) 분자
  (select round(100.0 * (select count(*) from neu_back) / nullif((select count(*) from neu), 0), 1))::float8 as new_returned_pct,
  (select count(*) from coh)::int as cohort_4w,                               -- (4) 분모
  (select count(*) from coh_kept)::int as cohort_4w_kept,                     -- (4) 분자
  (select round(100.0 * (select count(*) from coh_kept) / nullif((select count(*) from coh), 0), 1))::float8 as cohort_4w_kept_pct,
  (select round(avg(days), 2) from act)::float8 as avg_days,                  -- (5) 활성 설치의 한 주 평균 켠 일수
  (select coalesce(jsonb_object_agg(v.face, v.n), '{}'::jsonb)
     from (select face, count(*)::int as n from act group by face) v) as by_face  -- (6) 판별 설치 수
`;
}

/** 판 번호 내림차순(숫자로 비교). */
export function sortFaces(byFace) {
  const key = (v) => String(v).split('.').map((x) => Number(x) || 0);
  return Object.entries(byFace || {}).sort((a, b) => {
    const x = key(a[0]), y = key(b[0]);
    for (let k = 0; k < Math.max(x.length, y.length); k++) if ((x[k] || 0) !== (y[k] || 0)) return (y[k] || 0) - (x[k] || 0);
    return 0;
  });
}

/** SQL 이 돌려준 한 줄을 사람이 읽는 글로. 비율의 분모가 0 이면 "해당 없음", 아직 날이 덜 지났으면 "잠정"을 붙인다. */
export function formatInstalls(row) {
  const pct = (v) => (v == null ? '해당 없음(분모 0)' : `${Number(v).toFixed(1)}%`);
  const today = String(row.today || '').slice(0, 10), w0 = String(row.week_start).slice(0, 10), w1 = String(row.week_end).slice(0, 10);
  const weekOpen = today && today <= w1;                    // 그 주가 아직 안 끝남
  const returnOpen = today && today <= addDays(w1, 7);      // 마지막 날에 처음 본 설치의 7일이 아직 안 참
  const lines = [
    `IRIS 주간 설치 숫자 — ${w0} (월) ~ ${w1} (일)${weekOpen ? '  ※ 이 주는 아직 끝나지 않았습니다(잠정)' : ''}`,
    `  (1) 주간 활성 설치            ${row.active}`,
    `  (2) 새로 관측된 설치          ${row.new_installs}`,
    `  (3) 7일 안에 다른 날 다시 켬   ${pct(row.new_returned_pct)}  (${row.new_returned}/${row.new_installs})${returnOpen ? '  ※ 7일이 다 차지 않았습니다(잠정)' : ''}`,
    `  (4) 4주 전 첫 관측 → 이번 주   ${pct(row.cohort_4w_kept_pct)}  (${row.cohort_4w_kept}/${row.cohort_4w})`,
    `  (5) 활성 설치의 평균 켠 일수   ${row.avg_days == null ? '해당 없음(활성 0)' : `${Number(row.avg_days).toFixed(2)}일`}`,
    '  (6) 판별 설치 수(그 주에 마지막으로 보고한 IRIS 창의 판)',
  ];
  const faces = sortFaces(typeof row.by_face === 'string' ? JSON.parse(row.by_face) : row.by_face);
  if (!faces.length) lines.push('        (없음)');
  for (const [face, n] of faces) lines.push(`        ${face.padEnd(12)} ${n}`);
  lines.push(`  세는 범위: source='app' 만${row.excluded ? ` · 제외 목록 ${row.excluded}개 뺌` : ''}`);
  return lines.join('\n');
}
