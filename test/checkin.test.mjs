// IRIS Hub · © 2026 Sejun Ham (함세준) · MIT · https://feynman520.github.io/card/#home
// 「하루 한 번 새 판 · 공지 확인」(0006_checkin)의 네트워크 없는 시험: 마이그레이션 글의 구조(칸 이름 · 권한 줄 · 다시 돌려도 안전)와
// 주간 숫자 SQL 이 글자로 만들어지는지를 본다. SQL 을 실행하지는 않는다 — 실제 동작은 `npm run verify:rls` 가 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildInstallsSql, formatInstalls, mondayOf, parseExcludeList, sortFaces, weekRange } from '../server/ops/lib/installs.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const raw = fs.readFileSync(path.join(root, 'server', 'migrations', '0006_checkin.sql'), 'utf8');
const code = raw.split('\n').map((l) => l.replace(/--.*$/, '')).join('\n'); // 주석을 뺀 글

/** 표 정의에서 칸 이름만 뽑는다(primary key · constraint 줄은 뺀다). */
function columnsOf(table) {
  const m = code.match(new RegExp(`create table if not exists public\\.${table} \\(([\\s\\S]*?)\\n\\);`));
  assert.ok(m, `표 정의를 찾지 못함: ${table}`);
  return m[1].split('\n').map((l) => l.trim()).filter(Boolean)
    .filter((l) => !/^(primary key|constraint|check|unique|foreign key)\b/.test(l))
    .map((l) => l.split(/\s+/)[0]);
}

test('0006: 표 넷의 칸 이름이 약속과 같다 — installs_daily 에 대화에 관한 칸이 없다', () => {
  assert.deepEqual(columnsOf('installs'), ['install_id', 'first_day', 'source']);
  assert.deepEqual(columnsOf('installs_daily'), ['install_id', 'day', 'face', 'pkg', 'source'], '받은 시각도 적지 않는다(날짜만)');
  assert.deepEqual(columnsOf('checkin_hits'), ['ip_hash', 'at'], '접속지 표에는 설치 번호와 이을 칸이 없어야 한다');
  assert.deepEqual(columnsOf('notices'), ['id', 'signed', 'sig', 'kind', 'below', 'starts', 'ends', 'created_at', 'source']);
  const tables = [...code.matchAll(/create table if not exists public\.(\w+)/g)].map((m) => m[1]);
  assert.deepEqual(tables, ['installs', 'installs_daily', 'checkin_hits', 'notices']);
});

test('0006: 표마다 RLS 를 켜고 권한을 회수하며, 정책(policy)은 하나도 만들지 않는다', () => {
  for (const t of ['installs', 'installs_daily', 'checkin_hits', 'notices']) {
    assert.ok(code.includes(`alter table public.${t} enable row level security;`), `${t}: RLS`);
    assert.ok(code.includes(`revoke all on public.${t} from public, anon, authenticated;`), `${t}: revoke`);
  }
  assert.ok(!/create\s+policy/i.test(code), '정책이 없어야 아무도 직접 읽고 쓸 수 없다');
  assert.ok(!/grant\s+(select|insert|update|delete|all)/i.test(code), '표 권한을 주지 않는다');
});

test('0006: 함수 둘의 인자 목록이 권한 줄과 같고, 실행 권한은 anon · authenticated 에게만', () => {
  const sig = (name) => {
    const m = code.match(new RegExp(`create or replace function public\\.${name}\\(([\\s\\S]*?)\\) returns (\\w+)`));
    assert.ok(m, `함수 정의를 찾지 못함: ${name}`);
    const types = m[1].split(',').map((a) => a.trim().split(/\s+/)[1]);
    return { types: types.join(', '), returns: m[2], args: m[1].replace(/\s+/g, ' ').trim() };
  };
  const ci = sig('check_in'), fi = sig('forget_install');
  assert.equal(ci.args, "p_install uuid, p_face text, p_pkg text default null, p_source text default 'app'");
  assert.equal(ci.types, 'uuid, text, text, text'); assert.equal(ci.returns, 'jsonb');
  assert.equal(fi.args, "p_install uuid, p_source text default 'app'");
  assert.equal(fi.types, 'uuid, text'); assert.equal(fi.returns, 'integer');
  for (const [name, s] of [['check_in', ci], ['forget_install', fi]]) {
    assert.ok(code.includes(`revoke all on function public.${name}(${s.types}) from public, anon, authenticated;`), `${name}: revoke`);
    assert.ok(code.includes(`grant execute on function public.${name}(${s.types}) to anon, authenticated;`), `${name}: grant`);
  }
  assert.equal([...code.matchAll(/create or replace function/g)].length, 2);
  assert.equal([...code.matchAll(/language plpgsql security definer set search_path = public as \$\$/g)].length, 2);
  assert.equal([...code.matchAll(/\nend \$\$;/g)].length, 2);
});

test('0006: 다시 돌려도 안전하고, IRIS Cowork · 의견함의 표 · 함수 · 정책을 건드리지 않는다', () => {
  assert.equal([...code.matchAll(/create table(?! if not exists)/g)].length, 0);
  assert.equal([...code.matchAll(/create index(?! if not exists)/g)].length, 0);
  assert.equal([...code.matchAll(/create function/g)].length, 0, 'create or replace 만 쓴다');
  assert.ok(!/\bdrop\b/i.test(code), 'drop 없음');
  assert.ok(!/\btruncate\b/i.test(code), 'truncate 없음');
  for (const t of ['profiles', 'invites', 'contacts', 'messages', 'invite_attempts', 'feedback', 'feedback_hits']) {
    assert.ok(!new RegExp(`public\\.${t}\\b`).test(code), `기존 표 public.${t} 를 건드리지 않는다`);
  }
  for (const f of ['submit_feedback', 'cleanup', 'delete_me', 'respond_contact', 'accept_invite', 'lookup_invite', 'create_invite', 'mark_delivered', 'pair_status']) {
    assert.ok(!code.includes(f), `기존 함수 ${f} 를 건드리지 않는다`);
  }
  // meta 에는 표식 한 줄만 더한다(0005 끝줄과 같은 꼴).
  assert.ok(code.trimEnd().endsWith("insert into public.meta(key, value) values ('checkin', '0006') on conflict (key) do update set value = excluded.value;"));
  assert.equal([...code.matchAll(/public\.meta\b/g)].length, 1);
});

test('0006: 막이 숫자 · 보관 기간 · 서울 날짜 · 접속지 원본을 저장하지 않음', () => {
  // 막이에 걸리면 적지 않을 뿐 오류를 내지 않는다 — 공지는 그대로 돌려준다(도배가 다른 사람의 공지를 막지 못하게)
  assert.match(code, /v_n >= 300 then v_store := false/);
  assert.match(code, /v_n >= 3000 then v_store := false/);
  assert.match(code, /pg_total_relation_size\('public\.installs_daily'\) > 100 \* 1024 \* 1024 then v_store := false/);
  assert.doesNotMatch(code.slice(code.indexOf('function public.check_in'), code.indexOf('function public.forget_install')), /rate_limited|'full'/);
  assert.match(code, /'stored', v_store, 'notices', v_notices/);
  assert.match(code, /pkg = coalesce\(excluded\.pkg, public\.installs_daily\.pkg\)/);
  assert.match(code, /random\(\) < 0\.01/);
  assert.match(code, /d\.day < v_today - 730/);
  assert.match(code, /now\(\) at time zone 'Asia\/Seoul'\)::date/);
  assert.match(code, /limit 3/);
  // v_ip(원래 주소)는 해시를 만드는 데만 쓰이고 insert 문에 들어가지 않는다.
  for (const stmt of code.split(';').filter((s) => /\binsert into\b/.test(s))) assert.ok(!/v_ip\b/.test(stmt), '원래 주소를 저장하는 insert 가 있으면 안 된다');
  assert.match(code, /insert into public\.checkin_hits\(ip_hash, at\) values \(v_hash, /);
  // 괄호 짝이 맞는다(글자 수준의 가장 단순한 문법 점검).
  const strip = code.replace(/'(?:[^']|'')*'/g, "''");
  assert.equal((strip.match(/\(/g) || []).length, (strip.match(/\)/g) || []).length, '괄호 짝');
});

test('mondayOf · weekRange: 기본은 지난주(서울 날짜), --week 는 월요일만 받는다', () => {
  assert.equal(mondayOf('2026-12-02'), '2026-11-30'); // 수요일
  assert.equal(mondayOf('2026-11-30'), '2026-11-30'); // 월요일
  assert.equal(mondayOf('2026-12-06'), '2026-11-30'); // 일요일
  assert.deepEqual(weekRange(null, new Date('2026-12-02T03:00:00Z')), { start: '2026-11-23', end: '2026-11-29' });
  // 서울은 이미 월요일(12/7 00:30)인 시각 — 지난주는 11/30 주다.
  assert.deepEqual(weekRange(undefined, new Date('2026-12-06T15:30:00Z')), { start: '2026-11-30', end: '2026-12-06' });
  assert.deepEqual(weekRange('2026-12-07'), { start: '2026-12-07', end: '2026-12-13' });
  assert.throws(() => weekRange('2026-12-01'), /월요일이 아닙니다.*2026-11-30/);
  assert.throws(() => weekRange('12/07'), /YYYY-MM-DD/);
});

test('parseExcludeList: 한 줄에 하나, # 뒤는 설명, 모양이 틀리면 멈춘다', () => {
  const a = '11111111-2222-4333-8444-555555555555', b = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  assert.deepEqual(parseExcludeList(`# 개발용 PC\n${a}  # 노트북\r\n\n${b.toUpperCase()}\n${a}\n`), [a, b]);
  assert.deepEqual(parseExcludeList(''), []);
  assert.throws(() => parseExcludeList(`${a}\nnot-a-uuid\n`), /2번째 줄/);
  assert.throws(() => parseExcludeList("x'; drop table installs; --"), /1번째 줄/);
});

test('buildInstallsSql: 읽기 전용 SQL 한 벌이 글자로 만들어진다(실행하지 않는다)', () => {
  const sql = buildInstallsSql({ start: '2026-11-23' });
  assert.match(sql, /date '2026-11-23' as w0, date '2026-11-23' \+ 6 as w1/);
  assert.match(sql, /select null::uuid as install_id where false/);
  assert.equal([...sql.matchAll(/source = 'app'/g)].length, 2, '날짜별 줄과 설치 줄 양쪽에서 app 만');
  for (const col of ['week_start', 'week_end', 'today', 'excluded', 'active', 'new_installs', 'new_returned', 'new_returned_pct', 'cohort_4w', 'cohort_4w_kept', 'cohort_4w_kept_pct', 'avg_days', 'by_face']) {
    assert.match(sql, new RegExp(`\\bas ${col}\\b`), col);
  }
  assert.match(sql, /d\.day > n\.first_day and d\.day <= n\.first_day \+ 7/, '(3) 처음 본 날 말고 다른 날, 7일 안');
  assert.match(sql, /i\.first_day between p\.w0 - 28 and p\.w1 - 28/, '(4) 4주 전 주');
  const body = sql.split('\n').map((l) => l.replace(/--.*$/, '')).join('\n');
  assert.ok(!/\b(insert|update|delete|drop|alter|truncate|grant|create)\b/i.test(body), '읽기만 한다');
  assert.ok(!body.includes(';'), '문장 하나');
  assert.equal((body.match(/\(/g) || []).length, (body.match(/\)/g) || []).length, '괄호 짝');
  // 제외 목록
  const a = '11111111-2222-4333-8444-555555555555', b = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const withEx = buildInstallsSql({ start: '2026-11-23', exclude: [a, b] });
  assert.match(withEx, new RegExp(`select unnest\\(array\\['${a}', '${b}'\\]::uuid\\[\\]\\) as install_id`));
  assert.equal([...withEx.matchAll(/install_id not in \(select install_id from ex\)/g)].length, 2);
  assert.throws(() => buildInstallsSql({ start: '2026-11-23', exclude: ["x' or '1'='1"] }), /uuid/);
  assert.throws(() => buildInstallsSql({ start: '2026-11-24' }), /월요일/);
  assert.throws(() => buildInstallsSql({ start: "2026-11-23'; drop table x; --" }), /월요일/);
});

test('formatInstalls · sortFaces: 분모가 0 이면 해당 없음, 덜 지난 주는 잠정이라고 밝힌다', () => {
  const row = {
    week_start: '2026-11-23', week_end: '2026-11-29', today: '2026-12-08', excluded: 2, active: 40, new_installs: 10, new_returned: 6,
    new_returned_pct: 60, cohort_4w: 8, cohort_4w_kept: 2, cohort_4w_kept_pct: 25, avg_days: 3.25, by_face: { '2.99.0': 5, '2.107.0': 30, '2.102.0': 5 },
  };
  const out = formatInstalls(row);
  assert.match(out, /2026-11-23 \(월\) ~ 2026-11-29 \(일\)/);
  assert.match(out, /\(1\) 주간 활성 설치\s+40/);
  assert.match(out, /\(3\).*60\.0%\s+\(6\/10\)/);
  assert.match(out, /\(4\).*25\.0%\s+\(2\/8\)/);
  assert.match(out, /\(5\).*3\.25일/);
  assert.ok(!/잠정/.test(out));
  assert.match(out, /제외 목록 2개 뺌/);
  assert.deepEqual(sortFaces(row.by_face).map((x) => x[0]), ['2.107.0', '2.102.0', '2.99.0'], '판은 글자가 아니라 숫자로 견준다');
  const early = formatInstalls({ ...row, today: '2026-11-27', new_installs: 0, new_returned: 0, new_returned_pct: null, cohort_4w: 0, cohort_4w_kept: 0, cohort_4w_kept_pct: null, active: 0, avg_days: null, by_face: '{}', excluded: 0 });
  assert.match(early, /아직 끝나지 않았습니다\(잠정\)/);
  assert.match(early, /\(3\).*해당 없음\(분모 0\).*7일이 다 차지 않았습니다\(잠정\)/);
  assert.match(early, /\(5\).*해당 없음\(활성 0\)/);
  assert.match(early, /\(없음\)/);
  assert.match(formatInstalls({ ...row, today: '2026-12-03' }), /7일이 다 차지 않았습니다\(잠정\)/);
});
