// IRIS Hub · © 2026 Sejun Ham (함세준) · MIT · https://feynman520.github.io/card/#home
// 0008_cowork(협업 편지)의 구조 시험 — 네트워크 · DB 없이. 실제 동작은 npm run verify:rls 가 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sql = fs.readFileSync(path.join(root, 'server', 'migrations', '0008_cowork.sql'), 'utf8');
const code = sql.split(/\r?\n/).filter((l) => !l.trim().startsWith('--')).join('\n');

test('0008: 편지 종류는 글 · 파일 · 협업 셋이고, 협업 편지는 글처럼 파일 자리가 비어 있어야 한다', () => {
  assert.match(code, /add constraint messages_kind_check\s+check \(kind in \('text', 'file', 'cowork'\)\)/);
  assert.match(code, /add constraint messages_kind_file_path\s+check \(\(kind in \('text', 'cowork'\) and file_path is null\) or \(kind = 'file' and file_path is not null\)\)/);
});

test('0008: 허브 판을 2 로 올리고 적용 표시를 남긴다', () => {
  assert.match(code, /insert into public\.meta\(key, value\) values \('schema_version', '2'\) on conflict/);
  assert.match(code, /insert into public\.meta\(key, value\) values \('cowork', '0008'\) on conflict/);
});

test('0008: 다시 돌려도 된다 · 한 번에 적용된다 · messages 의 검사 둘과 meta 말고는 건드리지 않는다', () => {
  assert.match(code, /^\s*begin;/m);
  assert.match(code, /^\s*commit;/m);
  const drops = code.match(/drop constraint[^;]*;/g) || [];
  assert.equal(drops.length, 2);
  for (const d of drops) assert.match(d, /drop constraint if exists messages_kind_(check|file_path);/);
  assert.doesNotMatch(code, /\b(drop table|truncate|delete from|create table|alter table public\.(?!messages\b)|grant |revoke |create policy|drop policy|create (or replace )?function)/i);
});

test('0008: 처리방침이 "서버가 편지의 종류를 안다"는 것을 알린다', () => {
  const policy = fs.readFileSync(path.join(root, 'server', '처리방침.md'), 'utf8');
  assert.match(policy, /메시지의 종류/);
  assert.match(policy, /협업 편지/);
});
