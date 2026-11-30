// IRIS Hub · © 2026 Sejun Ham (함세준) · MIT · https://feynman520.github.io/card/#home
// 0007_admin(관리자 화면)의 구조 시험 — 네트워크 · DB 없이. 실제 권한은 npm run verify:rls 가 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIST_SQL, SNAPSHOT_MAX_BYTES, buildAddSql, buildPushSql, buildRemoveSql, cleanEmail, findSensitive, maskEmail } from '../server/ops/lib/admin.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sql = fs.readFileSync(path.join(root, 'server', 'migrations', '0007_admin.sql'), 'utf8');
const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

test('0007: 두 표는 RLS 를 켜고 아무에게도 직접 권한을 주지 않는다', () => {
  for (const t of ['admins', 'admin_snapshots']) {
    assert.match(code, new RegExp(`alter table public\\.${t} enable row level security`));
    assert.match(code, new RegExp(`revoke all on public\\.${t} from public, anon, authenticated`));
  }
  assert.ok(!/create policy/i.test(code), '정책을 만들지 않는다(직접 읽고 쓰는 길이 없다)');
  assert.ok(!/grant\s+(select|insert|update|delete|all)\b/i.test(code), '표에 주는 권한이 없다');
});

test('0007: 함수 둘은 로그인한 사용자만 부를 수 있고(anon 아님) 관리자가 아니면 멈춘다', () => {
  for (const f of ['is_admin\\(\\)', 'admin_dashboard\\(\\)']) {
    assert.match(code, new RegExp(`revoke all on function public\\.${f} from public, anon, authenticated`));
    assert.match(code, new RegExp(`grant execute on function public\\.${f} to authenticated;`));
  }
  assert.ok(!/to anon/.test(code), 'anon 에게 주는 실행 권한이 없다');
  const body = code.slice(code.indexOf('function public.admin_dashboard'));
  const guard = body.indexOf("raise exception 'not_admin'"), first = body.indexOf('select jsonb_build_object');
  assert.ok(guard > 0 && guard < first, '관리자 확인이 숫자를 읽기 전에 있다');
  assert.equal((code.match(/security definer set search_path = public/g) || []).length, 2);
});

test('0007: 관리자 명단에는 계정 번호만 — 이메일 · 이름 칸이 없고, 파일에 이메일이 적혀 있지 않다', () => {
  const admins = code.slice(code.indexOf('create table if not exists public.admins'), code.indexOf('alter table public.admins'));
  assert.ok(/user_id uuid primary key/.test(admins) && !/email|name/.test(admins));
  assert.ok(!/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/.test(sql), '마이그레이션에 이메일 주소가 없다');
});

test('0007: 돌려주는 것에 개인정보 칸이 없다(이메일 · 본문 · 설치 번호 · 표시 이름을 고르지 않는다)', () => {
  const body = code.slice(code.indexOf('function public.admin_dashboard'), code.indexOf('revoke all on function public.admin_dashboard'));
  for (const banned of [/\bemail\b/, /\bf\.body\b/, /display_name/, /\breceipt\b/, /ip_hash/, /\bsigned\b/, /encrypted/, /raw_user_meta/]) assert.ok(!banned.test(body), String(banned));
  // install_id 는 세는 데만 쓴다(count(distinct …) · distinct on) — 값 그대로 실어 보내지 않는다
  assert.ok(!/'install_id'\s*,/.test(body));
  assert.ok(/source = 'app'/.test(body) && /f\.source <> 'test'/.test(body), '시험 줄은 세지 않는다');
});

test('0007: 다른 마이그레이션의 표를 고치지 않는다(읽기만) · 재실행할 수 있다', () => {
  assert.ok(!/\b(drop|truncate|alter table public\.(?!admins|admin_snapshots))/i.test(code));
  assert.ok(!/\b(insert into|update|delete from) public\.(?!meta|admins|admin_snapshots)/i.test(code));
  assert.match(code, /create table if not exists public\.admins/);
  assert.match(code, /create or replace function public\.admin_dashboard/);
  assert.match(code, /insert into public\.meta\(key, value\) values \('admin', '0007'\) on conflict/);
});

test('cleanEmail · maskEmail: 모양을 확인하고, 화면에는 가려서', () => {
  assert.equal(cleanEmail('  Someone@Example.com '), 'someone@example.com');
  for (const bad of ['', 'no-at', "a'b@example.com", 'a@b', 'a b@example.com', null]) assert.throws(() => cleanEmail(bad), /이메일/);
  assert.equal(maskEmail('someone@example.com'), 'so***@ex***.com');
  assert.ok(!maskEmail('someone@example.com').includes('someone'));
});

test('buildAddSql · buildRemoveSql: 이메일은 따옴표로 감싼 글로만 들어가고 다른 표를 건드리지 않는다', () => {
  const add = buildAddSql('Someone@Example.com'), rm = buildRemoveSql('someone@example.com');
  assert.ok(add.includes("lower(email) = 'someone@example.com'") && /insert into public\.admins\(user_id\)/.test(add) && /on conflict \(user_id\) do nothing/.test(add));
  assert.ok(/delete from public\.admins/.test(rm) && !/delete from auth\./.test(rm));
  assert.throws(() => buildAddSql("x@example.com'; drop table public.admins; --"), /이메일/);
  assert.ok(/from public\.admins a join auth\.users u/.test(LIST_SQL));
});

test('findSensitive: 이메일 · 열쇠 모양을 찾아낸다(평범한 글과 수는 그냥 둔다)', () => {
  assert.deepEqual(findSensitive({ a: 1, b: '백업 좋음', c: ['2026-11-30', 'v2.0.67'], d: { e: '허브 적용(새 판 · 공지 확인 0006)' } }), []);
  assert.equal(findSensitive({ who: 'someone@example.com' }).length, 1);
  assert.equal(findSensitive({ k: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc.def' }).length, 1);
  assert.equal(findSensitive({ list: [{ deep: 'sb_secret_abcdef' }] })[0].startsWith('$.list[0].deep'), true);
  assert.equal(findSensitive({ k: 'A'.repeat(48) }).length, 1);
  assert.deepEqual(findSensitive({ sha: 'c356eefd2e3f' }), []);
});

test('buildPushSql: 종류 · 크기 · 실으면 안 되는 것을 먼저 보고, 겹치지 않는 꼬리표로 감싼다', () => {
  const q = buildPushSql('laptop', { made_at: '2026-11-30T13:00:00Z', note: '값에 $irisad$ 가 들어 있어도' });
  assert.ok(q.includes('$irisad1$') && /on conflict \(kind\) do update/.test(q) && q.includes("values ('laptop',"));
  assert.throws(() => buildPushSql('other', {}), /--kind/);
  assert.throws(() => buildPushSql('laptop', []), /객체/);
  assert.throws(() => buildPushSql('laptop', { who: 'someone@example.com' }), /실으면 안 되는/);
  assert.throws(() => buildPushSql('ledger', { big: 'x '.repeat(SNAPSHOT_MAX_BYTES) }), /너무 큽니다/);
});

test('운영 도구의 코드에 이메일 · PC 경로가 박혀 있지 않다', () => {
  for (const f of ['server/ops/admin.mjs', 'server/ops/lib/admin.mjs']) {
    const text = fs.readFileSync(path.join(root, f), 'utf8');
    assert.ok(!/[A-Za-z0-9._%+-]+@(gmail|naver|daum|kakao|outlook|hanmail)\./i.test(text), f);
    assert.ok(!/C:[\\/](IRIS|Users)/i.test(text), f);
  }
});
