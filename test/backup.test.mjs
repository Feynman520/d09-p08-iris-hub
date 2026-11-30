// IRIS Hub · © 2026 Sejun Ham (함세준) · MIT · https://feynman520.github.io/card/#home
// 백업 봉투(.irisbak) · 지문 · 되살리는 SQL 글의 시험. 네트워크도 운영 DB 도 건드리지 않는다(열쇠는 시험 안에서 무작위로 만든다).
// 맨 아래 두 개는 이 PC 에 PostgreSQL 실행 파일이 있을 때만 돈다(없으면 건너뜀): 임시 서버에 실제로 되살려 지문을 견준다.
//   실행 파일 자리 = 환경 변수 IRIS_HUB_PG_BIN, 없으면 <시스템 임시 폴더>/irispg/x/pgsql/bin
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  COLUMNS_SQL, CRON_SQL, FORMAT, LIST_TABLES_SQL, META_SQL, SCHEMA_REF_SQL,
  backupFileName, buildCountsSql, buildDumpSql, buildLoadSql, buildLocalSchemaSql, buildRestoreSql, buildSeqFixSql, buildSnapshotSql,
  canonical, checkBundle, compareCounts, keyAppendBytes, loadKey, makeBundle, newKey, openBundle, pruneList, restoreOrder, rowsDigest,
  sealBundle, unsafeNumbers,
} from '../server/ops/lib/backup.mjs';

const col = (name, type, extra = {}) => ({ name, type, typeSchema: 'pg_catalog', notnull: false, generated: '', identity: '', default: null, ...extra });
const clone = (v) => JSON.parse(JSON.stringify(v));

/** 작은 본보기 묶음: public 표 둘 + auth.users + storage 표 둘 + 파일 하나. */
function sample() {
  const tables = [
    { schema: 'auth', name: 'users' }, { schema: 'public', name: 'notes' }, { schema: 'public', name: 'tickets' },
    { schema: 'storage', name: 'buckets' }, { schema: 'storage', name: 'objects' },
  ];
  const columns = {
    'auth.users': { columns: [col('id', 'uuid'), col('email', 'character varying(255)'), col('confirmed_at', 'timestamp with time zone', { generated: 's', default: 'LEAST(a, b)' })], pk: ['id'] },
    'public.notes': { columns: [col('id', 'uuid'), col('body', 'text'), col('meta', 'jsonb')], pk: ['id'] },
    'public.tickets': { columns: [col('id', 'bigint', { default: "nextval('tickets_id_seq'::regclass)" }), col('kind', 'public.ticket_kind', { typeSchema: 'public' }), col('tags', 'public.ticket_kind[]', { typeSchema: 'public' })], pk: ['id'] },
    'storage.buckets': { columns: [col('id', 'text'), col('type', 'storage.buckettype', { typeSchema: 'storage' })], pk: ['id'] },
    'storage.objects': { columns: [col('bucket_id', 'text'), col('name', 'text'), col('path_tokens', 'text[]', { generated: 's' })], pk: [] },
  };
  const snap = {
    'auth.users': [{ id: '11111111-2222-4333-8444-555555555555', email: 'a@example.com', confirmed_at: '2026-11-30T05:00:00+00:00' }],
    'public.notes': [
      { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', body: '첫 줄', meta: { b: 1, a: [1, 2] } },
      { id: 'aaaaaaaa-bbbb-4ccc-8ddd-ffffffffffff', body: "따옴표 ' 와 $$ 와 $irisb$ 가 든 글", meta: null },
    ],
    'public.tickets': [{ id: 7, kind: 'bug', tags: ['bug', 'idea'] }],
    'storage.buckets': [{ id: 'files', type: 'STANDARD' }],
    'storage.objects': [{ bucket_id: 'files', name: 'u1/a.bin', path_tokens: ['u1', 'a.bin'] }],
  };
  const files = [{ bucket: 'files', name: 'u1/a.bin', contentType: 'application/octet-stream', data: Buffer.from([0, 1, 2, 3, 250, 251]) }];
  return makeBundle({ takenAt: '2026-11-30T16:00:00.000Z', ref: 'sampleprojectref', serverVersion: '17.6', timezone: 'UTC', tables, columns, snap, schemaRef: { functions: [] }, files });
}

test('봉투: 잠갔다가 열면 그대로 돌아오고, 파일은 머리표 · IV · 인증표 · 암호문 순서다', () => {
  const key = newKey();
  const obj = { format: FORMAT, 글: '한글 값', n: [1, 2.5, null, true], nested: { b: 1, a: 2 } };
  const buf = sealBundle(obj, key);
  assert.equal(buf.subarray(0, 8).toString('ascii'), 'IRISHUB1');
  assert.ok(buf.length > 8 + 12 + 16);
  assert.deepEqual(openBundle(buf, key), obj);
  assert.ok(!buf.includes(Buffer.from('한글 값', 'utf8')), '속 내용이 그대로 보이면 안 된다');
  assert.notDeepEqual(sealBundle(obj, key).subarray(8, 20), buf.subarray(8, 20), 'IV 는 매번 새로 뽑는다');
});

test('봉투: 다른 열쇠 · 바뀐 한 바이트 · 다른 머리표는 열리지 않는다', () => {
  const key = newKey();
  const buf = sealBundle({ a: 1 }, key);
  assert.throws(() => openBundle(buf, newKey()), /열쇠가 다르거나 파일이 바뀌었습니다/);
  for (const at of [8, 20, 36, buf.length - 1]) { // IV · 인증표 · 암호문의 처음과 끝
    const bad = Buffer.from(buf); bad[at] ^= 0x01;
    assert.throws(() => openBundle(bad, key), /열쇠가 다르거나 파일이 바뀌었습니다/, `바이트 ${at}`);
  }
  const wrongMagic = Buffer.from(buf); wrongMagic[0] = 0x58;
  assert.throws(() => openBundle(wrongMagic, key), /머리표가 다릅니다/);
  assert.throws(() => openBundle(Buffer.from('IRISHUB1'), key), /머리표가 다릅니다/, '너무 짧은 파일');
  assert.throws(() => openBundle(Buffer.alloc(100), key), /머리표가 다릅니다/);
});

test('열쇠: 32바이트의 base64 만 받는다', () => {
  assert.equal(Buffer.from(newKey(), 'base64').length, 32);
  assert.notEqual(newKey(), newKey());
  const short = crypto.randomBytes(16).toString('base64'), long = crypto.randomBytes(33).toString('base64');
  for (const bad of [short, long, '', null, undefined, 'not base64 !!', 12345]) {
    assert.throws(() => sealBundle({}, bad), /열쇠의 모양이 맞지 않습니다/);
    assert.throws(() => openBundle(Buffer.alloc(64), bad), /열쇠의 모양이 맞지 않습니다/);
  }
  // loadKey: 없으면 만드는 법을 알려 주고, 값은 오류 글에 싣지 않는다
  assert.throws(() => loadKey({ env: {} }), /IRIS_HUB_BACKUP_KEY.*key --new/);
  const k = newKey();
  assert.equal(loadKey({ env: { MY_KEY: k }, keyEnv: 'MY_KEY' }), k);
  try { loadKey({ env: { IRIS_HUB_BACKUP_KEY: short } }); assert.fail('던져야 한다'); } catch (e) { assert.ok(!e.message.includes(short)); }
});

test('canonical · rowsDigest: 키 순서 · 줄 순서와 상관없이 같은 내용이면 같은 지문', () => {
  assert.equal(canonical({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: null } }), '{"a":{"c":null,"d":[3,{"y":2,"z":1}]},"b":1}');
  assert.equal(canonical('글'), '"글"');
  assert.equal(canonical([1, 'a', null, true]), '[1,"a",null,true]');
  const a = [{ id: 1, v: { x: 1, y: 2 } }, { id: 2, v: '둘' }, { id: 3, v: null }];
  const b = [{ v: null, id: 3 }, { v: { y: 2, x: 1 }, id: 1 }, { v: '둘', id: 2 }];
  assert.equal(rowsDigest(a), rowsDigest(b));
  assert.match(rowsDigest(a), /^[0-9a-f]{64}$/);
  assert.notEqual(rowsDigest(a), rowsDigest(a.slice(0, 2)), '줄이 빠지면 달라진다');
  assert.notEqual(rowsDigest(a), rowsDigest([{ id: 1, v: { x: 1, y: 3 } }, a[1], a[2]]), '값이 바뀌면 달라진다');
  assert.notEqual(rowsDigest([{ a: [1, 2] }]), rowsDigest([{ a: [2, 1] }]), '배열 안의 순서는 내용이다');
  assert.notEqual(rowsDigest([{ a: 1 }, { a: 1 }]), rowsDigest([{ a: 1 }]), '같은 줄 두 개와 한 개는 다르다');
  assert.equal(rowsDigest([]), crypto.createHash('sha256').digest('hex'));
});

test('makeBundle · checkBundle: 멀쩡한 묶음은 통과하고, 바뀐 줄 · 빠진 줄 · 바뀐 파일 바이트를 잡는다', () => {
  const b = sample();
  assert.equal(b.format, 'iris-hub-backup/1');
  assert.deepEqual(Object.keys(b.tables), ['auth.users', 'public.notes', 'public.tickets', 'storage.buckets', 'storage.objects']);
  assert.equal(b.tables['public.notes'].count, 2);
  assert.deepEqual(b.tables['public.notes'].pk, ['id']);
  assert.deepEqual(b.files.map((f) => [f.bucket, f.name, f.size, f.contentType]), [['files', 'u1/a.bin', 6, 'application/octet-stream']]);
  assert.equal(b.files[0].sha256, crypto.createHash('sha256').update(Buffer.from([0, 1, 2, 3, 250, 251])).digest('hex'));
  assert.deepEqual(checkBundle(b), { ok: true, problems: [] });
  // 잠갔다 열어도 통과
  const key = newKey();
  assert.deepEqual(checkBundle(openBundle(sealBundle(b, key), key)), { ok: true, problems: [] });

  const changed = clone(b); changed.tables['public.notes'].rows[0].body = '바뀐 줄';
  const r1 = checkBundle(changed);
  assert.equal(r1.ok, false);
  assert.deepEqual(r1.problems.map((p) => p.split(':')[0]), ['public.notes']);
  assert.match(r1.problems[0], /지문이 다릅니다/);

  const removed = clone(b); removed.tables['public.notes'].rows.pop();
  const r2 = checkBundle(removed);
  assert.equal(r2.ok, false);
  assert.ok(r2.problems.some((p) => /^public\.notes: 줄 수가 다릅니다\(적힌 값 2 · 실제 1\)/.test(p)));
  assert.ok(r2.problems.some((p) => /^public\.notes: 지문이 다릅니다/.test(p)));

  const fileByte = clone(b);
  const bytes = Buffer.from(fileByte.files[0].b64, 'base64'); bytes[2] ^= 0xff; fileByte.files[0].b64 = bytes.toString('base64');
  const r3 = checkBundle(fileByte);
  assert.equal(r3.ok, false);
  assert.ok(r3.problems.some((p) => /sha256 이 다릅니다/.test(p)));
  const fileShort = clone(b); fileShort.files[0].b64 = Buffer.from([0, 1]).toString('base64');
  assert.ok(checkBundle(fileShort).problems.some((p) => /크기가 다릅니다\(적힌 값 6 · 실제 2\)/.test(p)));

  const noFile = clone(b); noFile.files = [];
  assert.ok(checkBundle(noFile).problems.some((p) => /storage\.objects: 봉투에 들어 있지 않은 파일이 1개/.test(p)));
  assert.equal(checkBundle({ ...clone(b), format: 'other/9' }).ok, false);
  assert.equal(checkBundle(null).ok, false);
  // 문제 글에 줄 내용이 묻어 나오지 않는다
  assert.ok(!JSON.stringify([r1, r2, r3]).includes('바뀐 줄') && !JSON.stringify([r1, r2, r3]).includes('example.com'));
  // 읽어 온 것에 표가 없거나 칸 정보가 없으면 묶지 않는다
  assert.throws(() => makeBundle({ tables: [{ schema: 'public', name: 'x' }], columns: {}, snap: {} }), /이 표가 없습니다: public\.x/);
  assert.throws(() => makeBundle({ tables: [{ schema: 'public', name: 'x' }], columns: {}, snap: { 'public.x': [] } }), /칸 정보를 읽지 못한/);
});

test('compareCounts · unsafeNumbers', () => {
  const b = sample();
  const live = Object.fromEntries(Object.entries(b.tables).map(([k, t]) => [k, t.count]));
  assert.deepEqual(compareCounts(b, live), []);
  assert.deepEqual(compareCounts(b, { ...live, 'public.notes': '2' }), [], '숫자가 글로 와도 같다고 본다');
  assert.deepEqual(compareCounts(b, { ...live, 'public.notes': 3 }), ['public.notes: 줄 수가 다릅니다(백업 2 · 서버 3)']);
  const { 'auth.users': _gone, ...rest } = live;
  assert.deepEqual(compareCounts(b, rest), ['auth.users: 서버에서 센 값이 없습니다']);

  assert.deepEqual(unsafeNumbers(b), []);
  const big = clone(b);
  big.tables['public.tickets'].rows[0].id = 2 ** 53;                 // 정확히 담지 못하는 정수
  big.tables['public.notes'].rows[0].meta = { deep: [1, { n: 1e20 }] };
  assert.deepEqual(unsafeNumbers(big), [
    'public.notes.meta: 정확히 담을 수 없는 큰 숫자가 있습니다(2^53 이상)',
    'public.tickets.id: 정확히 담을 수 없는 큰 숫자가 있습니다(2^53 이상)',
  ]);
  const fine = clone(b); fine.tables['public.tickets'].rows[0].id = Number.MAX_SAFE_INTEGER; fine.tables['public.notes'].rows[0].meta = { f: 0.1, g: -1.5e-7 };
  assert.deepEqual(unsafeNumbers(fine), []);
});

test('읽는 SQL: 표 이름을 검사하고 따옴표로 감싸며, 문장 하나로 읽기만 한다', () => {
  const tables = [{ schema: 'public', name: 'profiles' }, { schema: 'auth', name: 'users' }, { schema: 'public', name: '_t9' }];
  const snap = buildSnapshotSql(tables);
  assert.match(snap, /as snap\b/);
  assert.ok(snap.includes(`('public.profiles', (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from "public"."profiles" t))`));
  assert.ok(snap.includes('from "auth"."users" t'));
  assert.equal((snap.match(/to_jsonb\(t\)/g) || []).length, 3);
  const counts = buildCountsSql(tables);
  assert.ok(counts.includes(`('auth.users', (select count(*) from "auth"."users"))`));
  assert.match(counts, /as counts\b/);
  const cols = COLUMNS_SQL(tables);
  assert.ok(cols.includes("('public', 'profiles'), ('auth', 'users'), ('public', '_t9')"));
  for (const word of ['format_type(a.atttypid, a.atttypmod)', 'tn.nspname', 'a.attnotnull', 'a.attgenerated', 'a.attidentity', 'pg_get_expr(d.adbin, d.adrelid)', 'i.indisprimary']) assert.ok(cols.includes(word), word);

  for (const bad of ['a"b', 'x;drop', 'Profiles', '', 'a b', "a'b", 'a.b', '1a', null, undefined, 5]) {
    assert.throws(() => buildSnapshotSql([{ schema: 'public', name: bad }]), /쓸 수 없는 글자/, String(bad));
    assert.throws(() => buildSnapshotSql([{ schema: bad, name: 'profiles' }]), /쓸 수 없는 글자/, String(bad));
    assert.throws(() => buildCountsSql([{ schema: 'public', name: bad }]), /쓸 수 없는 글자/);
    assert.throws(() => COLUMNS_SQL([{ schema: 'public', name: bad }]), /쓸 수 없는 글자/);
  }
  assert.throws(() => buildSnapshotSql([]), /비어 있습니다/);
  assert.throws(() => COLUMNS_SQL([]), /비어 있습니다/);
  assert.throws(() => buildDumpSql('public.a"b'), /쓸 수 없는 글자/);
  assert.throws(() => buildDumpSql('profiles'), /표 이름 모양이 아닙니다/);
  assert.equal(buildDumpSql('auth.users'), `select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) as rows from "auth"."users" t`);

  // 표 목록: public 의 보통 표 전부 + 정확히 네 표
  assert.match(LIST_TABLES_SQL, /c\.relkind = 'r'/);
  assert.match(LIST_TABLES_SQL, /n\.nspname = 'public' or \(n\.nspname, c\.relname\) in \(\('auth', 'users'\), \('auth', 'identities'\), \('storage', 'buckets'\), \('storage', 'objects'\)\)/);
  // 참고용 모양: 함수 · 정책 · 색인 · 트리거, 예약 작업은 따로(없는 서버에서 문장이 깨지지 않게)
  for (const word of ['pg_get_functiondef', 'pg_policies', "in ('public', 'storage')", 'pg_indexes', 'pg_get_triggerdef', "n.nspname = 'auth' and c.relname = 'users'"]) assert.ok(SCHEMA_REF_SQL.includes(word), word);
  assert.ok(!SCHEMA_REF_SQL.includes('cron.'));
  assert.match(META_SQL, /to_regclass\('cron\.job'\) is not null as has_cron/);
  assert.match(CRON_SQL, /^select jobname, schedule, command from cron\.job/);
  // 운영 DB 에 보내는 글은 전부 select 하나 — 쓰는 말이 없다
  for (const sql of [META_SQL, LIST_TABLES_SQL, SCHEMA_REF_SQL, CRON_SQL, snap, counts, cols, buildDumpSql('public.profiles')]) {
    assert.match(sql.trimStart(), /^select\b/);
    assert.ok(!sql.includes(';'), '문장 하나');
    assert.ok(!/\b(insert|update|delete|drop|alter|truncate|grant|revoke|create|copy|call|do|set)\b/i.test(sql), '읽기만 한다');
    assert.equal((sql.match(/\(/g) || []).length, (sql.match(/\)/g) || []).length, '괄호 짝');
  }
});

test('buildLoadSql: 줄에 없는 달러 꼬리표를 고르고, 생성 칸은 skipGenerated 일 때만 뺀다', () => {
  const b = sample();
  const plain = buildLoadSql(b, 'public.tickets');
  assert.ok(plain.startsWith('insert into "public"."tickets" ("id", "kind", "tags") select "id", "kind", "tags" from jsonb_populate_recordset(null::"public"."tickets", $irisb$[{'));
  assert.ok(plain.endsWith('}]$irisb$::jsonb);'));
  // 줄 안에 $irisb$ 가 있으면 다른 꼬리표
  const notes = buildLoadSql(b, 'public.notes');
  const tag = notes.match(/jsonb_populate_recordset\(null::"public"\."notes", (\$[a-z0-9]+\$)/)[1];
  assert.equal(tag, '$irisb1$');
  const json = JSON.stringify(b.tables['public.notes'].rows);
  assert.ok(json.includes('$irisb$') && !json.includes(tag));
  assert.ok(notes.includes(`${tag}${json}${tag}::jsonb`), '줄은 JSON 글 그대로 들어간다');
  const twice = clone(b); twice.tables['public.notes'].rows[0].body = '$irisb$ $irisb1$ $irisb2$';
  assert.match(buildLoadSql(twice, 'public.notes'), /, \$irisb3\$\[/);
  // 생성 칸
  const full = buildLoadSql(b, 'auth.users', { skipGenerated: false });
  assert.ok(full.startsWith('insert into "auth"."users" ("id", "email", "confirmed_at") select "id", "email", "confirmed_at" from '));
  const real = buildLoadSql(b, 'auth.users', { skipGenerated: true });
  assert.ok(real.startsWith('insert into "auth"."users" ("id", "email") select "id", "email" from jsonb_populate_recordset(null::"auth"."users", '));
  assert.ok(!real.includes('on conflict') && !real.includes('overriding'));
  assert.ok(buildLoadSql(b, 'auth.users', { skipGenerated: true, onConflict: 'nothing' }).endsWith('::jsonb) on conflict do nothing;'));
  // identity(always) 칸은 진짜 표에 넣을 때만 overriding system value
  const ident = clone(b); ident.tables['public.tickets'].columns[0].identity = 'a';
  assert.match(buildLoadSql(ident, 'public.tickets', { skipGenerated: true }), /\("id", "kind", "tags"\) overriding system value select /);
  assert.ok(!buildLoadSql(ident, 'public.tickets').includes('overriding'));
  // 칸 이름의 따옴표는 겹쳐 적는다 · 빈 표도 문장이 된다 · 없는 표는 멈춘다
  const odd = clone(b); odd.tables['public.notes'].columns[1].name = 'we"ird'; odd.tables['public.notes'].rows = [];
  assert.ok(buildLoadSql(odd, 'public.notes').includes('("id", "we""ird", "meta")'));
  assert.ok(buildLoadSql(odd, 'public.notes').includes('$irisb$[]$irisb$::jsonb'));
  assert.throws(() => buildLoadSql(b, 'public.nope'), /봉투에 이 표가 없습니다/);
});

test('buildLocalSchemaSql: pg_catalog 가 아닌 형은 text / text[] 로, 제약 · 기본값 없이', () => {
  const sql = buildLocalSchemaSql(sample());
  assert.deepEqual(sql.split('\n').filter((l) => l.startsWith('create schema')), ['create schema if not exists "auth";', 'create schema if not exists "public";', 'create schema if not exists "storage";']);
  assert.ok(sql.includes('create table "auth"."users" (\n  "id" uuid,\n  "email" character varying(255),\n  "confirmed_at" timestamp with time zone\n);'), '생성 칸은 보통 칸이 된다');
  assert.ok(sql.includes('create table "public"."tickets" (\n  "id" bigint,\n  "kind" text,\n  "tags" text[]\n);'));
  assert.ok(sql.includes('create table "storage"."buckets" (\n  "id" text,\n  "type" text\n);'));
  assert.ok(sql.includes('  "path_tokens" text[]\n'));
  assert.ok(!/\b(primary key|not null|default|references|generated|nextval|check)\b/i.test(sql));
  assert.ok(!sql.includes('ticket_kind') && !sql.includes('buckettype'));
  // OID 별명(regclass 등)은 원래 DB 밖에서는 뜻이 없어 글로 받는다
  const reg = sample(); reg.tables['public.notes'].columns.push(col('rel', 'regclass'), col('rels', 'regclass[]'));
  assert.ok(buildLocalSchemaSql(reg).includes('  "rel" text,\n  "rels" text[]\n'));
  // 형 글에 엉뚱한 글자가 있으면 만들지 않는다
  const evil = sample(); evil.tables['public.notes'].columns[1].type = 'text); drop table x; --';
  assert.throws(() => buildLocalSchemaSql(evil), /칸 형으로 쓸 수 없는 글/);
  const evilKey = sample(); evilKey.tables['public.a"b'] = evilKey.tables['public.notes'];
  assert.throws(() => buildLocalSchemaSql(evilKey), /쓸 수 없는 글자/);
});

test('다른 프로젝트에 되살리는 글: auth 먼저 · storage 표는 빼고 · 트랜잭션 하나 · 번호 맞추기', () => {
  const b = sample();
  assert.deepEqual(restoreOrder(b), ['auth.users', 'public.notes', 'public.tickets']);
  const sql = buildRestoreSql(b);
  const lines = sql.split('\n');
  assert.equal(lines[0], 'begin;');
  assert.equal(lines[1], 'set local session_replication_role = replica;');
  assert.equal(lines.at(-1), 'commit;');
  assert.deepEqual(lines.filter((l) => l.startsWith('insert into ')).map((l) => l.match(/^insert into ("[a-z]+"\."[a-z]+")/)[1]), ['"auth"."users"', '"public"."notes"', '"public"."tickets"']);
  assert.ok(lines.filter((l) => l.startsWith('insert into ')).every((l) => l.endsWith(' on conflict do nothing;')));
  assert.ok(!sql.includes('"storage".'), 'storage 표의 줄은 넣지 않는다');
  assert.ok(sql.includes('insert into "auth"."users" ("id", "email") select'), '생성 칸은 뺀다');
  assert.equal(buildSeqFixSql(b, 'public.notes'), '');
  assert.equal(buildSeqFixSql(b, 'public.tickets'),
    `select setval(pg_get_serial_sequence('"public"."tickets"', 'id'), m.v) from (select max("id") as v from "public"."tickets") m where m.v is not null and pg_get_serial_sequence('"public"."tickets"', 'id') is not null;`);
  assert.ok(sql.includes(buildSeqFixSql(b, 'public.tickets')));
  assert.ok(!/\b(drop|truncate|delete|alter)\b/i.test(sql.replace(/\$irisb\d*\$[\s\S]*?\$irisb\d*\$/g, '')), '지우거나 고치는 말이 없다');
});

test('restoreToProject: 운영 프로젝트 번호는 파일을 열기도 전에 거절한다', async () => {
  const { restoreToProject } = await import('../server/ops/restore.mjs');
  const { hubRef } = await import('../server/deploy.mjs');
  await assert.rejects(restoreToProject({ file: 'no-such-file.irisbak', keyB64: newKey(), ref: hubRef().ref, yes: true }), /운영 프로젝트에는 되살리지 않습니다/);
  await assert.rejects(restoreToProject({ file: 'no-such-file.irisbak', keyB64: newKey(), ref: '', yes: true }), /--ref/);
  await assert.rejects(restoreToProject({ file: 'no-such-file.irisbak', keyB64: newKey(), ref: 'bad ref;', yes: true }), /--ref/);
  // 백업을 뜬 프로젝트로도 되살리지 않고, --yes 가 없으면 계획만 보인다(네트워크를 쓰지 않는다)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irishub-test-'));
  try {
    const key = newKey(), file = path.join(dir, 'hub-2026-11-30.irisbak');
    fs.writeFileSync(file, sealBundle(sample(), key));
    await assert.rejects(restoreToProject({ file, keyB64: key, ref: 'sampleprojectref', yes: true }), /운영 프로젝트에는 되살리지 않습니다/);
    // --rebuild(사라진 허브를 새 프로젝트에 다시 세우는 중): hub-ref 가 가리키는 프로젝트도 열리지만, 백업을 뜬 그 프로젝트는 여전히 거절한다
    await assert.rejects(restoreToProject({ file, keyB64: key, ref: 'sampleprojectref', yes: true, rebuild: true }), /이 백업을 뜬 프로젝트/);
    const viaRebuild = [];
    const rr = await restoreToProject({ file, keyB64: key, ref: hubRef().ref, rebuild: true, log: (s) => viaRebuild.push(s) }); // --yes 없음 = 계획만(네트워크 없음)
    assert.equal(rr.planned, true);
    await assert.rejects(restoreToProject({ file, keyB64: key, ref: hubRef().ref }), /--rebuild/);
    const said = [];
    const r = await restoreToProject({ file, keyB64: key, ref: 'someotherprojectref', log: (s) => said.push(s) });
    assert.deepEqual(r, { planned: true, ok: true, problems: [] });
    assert.ok(said.some((s) => /public\.notes\s+2줄/.test(s)));
    assert.ok(said.some((s) => /파일 1개/.test(s)));
    assert.ok(said.at(-1).includes('--yes'));
    assert.ok(!said.join('\n').includes('example.com'), '계획에 줄 내용을 싣지 않는다');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('backupFileName: 서울 날짜로 짓는다', () => {
  assert.equal(backupFileName(new Date('2026-11-30T16:00:00Z')), 'hub-2026-12-01.irisbak'); // 서울은 12/1 01:00
  assert.equal(backupFileName(new Date('2026-11-30T14:59:59Z')), 'hub-2026-11-30.irisbak');
  assert.equal(backupFileName(new Date('2026-11-30T15:00:00Z')), 'hub-2026-12-01.irisbak');
  assert.equal(backupFileName(new Date('2026-12-31T15:00:00Z')), 'hub-2027-01-01.irisbak');
});

test('pruneList: 90일까지는 두고 91일째부터 지운다 — 백업 이름이 아닌 것은 건드리지 않는다', () => {
  const today = '2026-11-30';
  const names = [
    'hub-2026-11-30.irisbak',  // 오늘
    'hub-2026-09-02.irisbak',  // 89일 전
    'hub-2026-09-01.irisbak',  // 90일 전
    'hub-2026-08-31.irisbak',  // 91일 전
    'hub-2025-01-01.irisbak',
    'hub-2026-12-05.irisbak',  // 앞날(시계가 틀린 PC) — 두기
    '복원시험-기록.md', 'hub-2020-01-01.irisbak.new', 'hub-2020-01-01.txt', 'other-2020-01-01.irisbak', 'hub-2020-13-45.irisbak', 'HUB-2020-01-01.IRISBAK', 'state.json',
  ];
  assert.deepEqual(pruneList(names, today), ['hub-2026-08-31.irisbak', 'hub-2025-01-01.irisbak']);
  assert.deepEqual(pruneList(names, new Date('2026-11-30T03:00:00Z')), ['hub-2026-08-31.irisbak', 'hub-2025-01-01.irisbak']);
  assert.deepEqual(pruneList(names, new Date('2026-11-30T15:00:00Z')), ['hub-2026-09-01.irisbak', 'hub-2026-08-31.irisbak', 'hub-2025-01-01.irisbak'], '서울 날짜가 넘어가면 하루 더 지난다');
  assert.deepEqual(pruneList(names, today, 89), ['hub-2026-09-01.irisbak', 'hub-2026-08-31.irisbak', 'hub-2025-01-01.irisbak']);
  assert.deepEqual(pruneList([], today), []);
  assert.throws(() => pruneList(names, 'yesterday'), /날짜 모양이 아닙니다/);
});

test('keyAppendBytes: 원래 파일의 줄바꿈을 따르고, 끝에만 덧붙일 글을 만든다', () => {
  const key = newKey();
  const lf = keyAppendBytes(Buffer.from('A=1\nB=2\n'), 'IRIS_HUB_BACKUP_KEY', key, '2026-11-30').toString('utf8');
  assert.equal(lf, `# IRIS Hub backup key (2026-11-30) - keep a copy elsewhere\nIRIS_HUB_BACKUP_KEY=${key}\n`);
  const crlf = keyAppendBytes(Buffer.from('A=1\r\nB=2\r\n'), 'IRIS_HUB_BACKUP_KEY', key, '2026-11-30').toString('utf8');
  assert.equal(crlf, `# IRIS Hub backup key (2026-11-30) - keep a copy elsewhere\r\nIRIS_HUB_BACKUP_KEY=${key}\r\n`);
  const noEnd = keyAppendBytes(Buffer.from('A=1\r\nB=2'), 'X_KEY', key, '2026-11-30').toString('utf8');
  assert.ok(noEnd.startsWith('\r\n# IRIS Hub backup key'), '끝에 줄바꿈이 없으면 먼저 하나 넣는다');
  assert.ok(keyAppendBytes(Buffer.alloc(0), 'X_KEY', key, '2026-11-30').toString('utf8').startsWith('# IRIS Hub'));
  assert.ok(/^[\x20-\x7e\r\n]+$/.test(crlf), '덧붙이는 글은 ASCII 뿐');
  assert.throws(() => keyAppendBytes(Buffer.alloc(0), 'bad name', key, '2026-11-30'), /열쇠 이름/);
  assert.throws(() => keyAppendBytes(Buffer.alloc(0), 'X_KEY', 'short', '2026-11-30'), /열쇠의 모양/);
});

test('명령줄 도구는 import 만으로는 아무 일도 하지 않는다', async () => {
  const backup = await import('../server/ops/backup.mjs');
  const restore = await import('../server/ops/restore.mjs');
  assert.equal(typeof backup.runBackup, 'function');
  assert.equal(typeof restore.localRestoreTest, 'function');
  assert.equal(typeof restore.restoreToProject, 'function');
});

// ---------- 실제로 되살려 보는 시험(PostgreSQL 실행 파일이 있을 때만) ----------

const pgBin = process.env.IRIS_HUB_PG_BIN || path.join(os.tmpdir(), 'irispg', 'x', 'pgsql', 'bin');
const hasPg = ['initdb', 'pg_ctl', 'psql', 'postgres'].every((n) => fs.existsSync(path.join(pgBin, process.platform === 'win32' ? `${n}.exe` : n)));
const skip = hasPg ? false : 'PostgreSQL 실행 파일이 없습니다(IRIS_HUB_PG_BIN)';

/** 여러 칸 형을 섞은 묶음. 값은 PostgreSQL 의 to_jsonb 가 내는 모양으로 적는다(시간대 = Asia/Seoul). */
function richBundle() {
  const tables = [{ schema: 'public', name: 'things' }, { schema: 'auth', name: 'users' }, { schema: 'storage', name: 'buckets' }, { schema: 'public', name: 'empty_one' }];
  const columns = {
    'public.things': {
      columns: [
        col('id', 'uuid', { notnull: true, default: 'gen_random_uuid()' }), col('name', 'text'), col('at', 'timestamp with time zone'), col('day', 'date'),
        col('doc', 'jsonb'), col('raw', 'bytea'), col('n', 'integer'), col('big', 'bigint', { default: "nextval('things_big_seq'::regclass)" }),
        col('amount', 'numeric'), col('ratio', 'double precision'), col('ok', 'boolean'), col('tags', 'text[]'), col('maybe', 'text'),
        col('code', 'character varying(255)'), col('name_len', 'integer', { generated: 's', default: 'length(name)' }),
        col('mood', 'public.mood', { typeSchema: 'public' }), col('moods', 'public.mood[]', { typeSchema: 'public' }),
      ],
      pk: ['id'],
    },
    'auth.users': { columns: [col('id', 'uuid'), col('email', 'character varying(255)'), col('raw_user_meta_data', 'jsonb'), col('confirmed_at', 'timestamp with time zone', { generated: 's' })], pk: ['id'] },
    'storage.buckets': { columns: [col('id', 'text'), col('public', 'boolean'), col('type', 'storage.buckettype', { typeSchema: 'storage' }), col('allowed_mime_types', 'text[]')], pk: ['id'] },
    'public.empty_one': { columns: [col('k', 'text'), col('v', 'smallint')], pk: [] },
  };
  const snap = {
    'public.things': [
      {
        id: '11111111-2222-4333-8444-555555555555', name: '한글 이름 — 가나다', at: '2026-11-30T14:00:00.123456+09:00', day: '2026-11-30',
        doc: { b: 1, a: [1, 2, { c: null }], 한글키: '값', nested: { z: true, y: 0.5 } }, raw: '\\x00ff10', n: 42, big: 9007199254740991,
        amount: 12345.678, ratio: 0.1, ok: true, tags: ['a', '둘', null, 'with "quote"'], maybe: null,
        code: 'abc', name_len: 11, mood: 'happy', moods: ['happy', 'sad'],
      },
      {
        id: '11111111-2222-4333-8444-666666666666', name: "작은따옴표 ' 와 $$ 와 $irisb$ 와 역슬래시 \\ 와 :변수 가 든 글\n둘째 줄\t탭", at: '2026-01-01T00:00:00+09:00', day: '2024-02-29',
        doc: [], raw: '\\x', n: -7, big: 1, amount: -0.5, ratio: 1e-7, ok: false, tags: [], maybe: '',
        code: '', name_len: 0, mood: 'sad', moods: [],
      },
      {
        id: '11111111-2222-4333-8444-777777777777', name: null, at: null, day: null,
        doc: null, raw: null, n: null, big: null, amount: null, ratio: null, ok: null, tags: null, maybe: 'x',
        code: null, name_len: null, mood: null, moods: null,
      },
    ],
    'auth.users': [
      { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', email: 'one@example.com', raw_user_meta_data: { name: '하나', n: 1 }, confirmed_at: '2026-11-01T09:30:00.5+09:00' },
      { id: 'aaaaaaaa-bbbb-4ccc-8ddd-ffffffffffff', email: 'two@example.com', raw_user_meta_data: {}, confirmed_at: null },
    ],
    'storage.buckets': [{ id: 'files', public: false, type: 'STANDARD', allowed_mime_types: null }],
    'public.empty_one': [],
  };
  return makeBundle({ takenAt: '2026-11-30T05:00:00.000Z', ref: 'sampleprojectref', serverVersion: '17.6', timezone: 'Asia/Seoul', tables, columns, snap, schemaRef: null, files: [] });
}

test('겹 2(실제): 여러 형이 섞인 묶음을 임시 PostgreSQL 에 되살리면 표마다 지문이 같다', { skip }, async () => {
  const { localRestoreTest } = await import('../server/ops/restore.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irishub-test-'));
  try {
    const key = newKey(), file = path.join(dir, 'hub-2026-11-30.irisbak');
    const bundle = richBundle();
    assert.deepEqual(checkBundle(bundle), { ok: true, problems: [] });
    fs.writeFileSync(file, sealBundle(bundle, key));
    const r = await localRestoreTest({ file, pgBin, keyB64: key, workDir: dir });
    assert.deepEqual(r.problems, []);
    assert.equal(r.ok, true);
    assert.equal(r.tables, 4);
    assert.equal(r.rows, 6);
    assert.deepEqual(r.perTable, {
      'auth.users': { count: 2, match: true }, 'public.empty_one': { count: 0, match: true },
      'public.things': { count: 3, match: true }, 'storage.buckets': { count: 1, match: true },
    });
    assert.deepEqual(fs.readdirSync(dir), ['hub-2026-11-30.irisbak'], '임시 서버 폴더를 남기지 않는다');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('겹 2(실제): 지문을 적은 뒤 줄 하나가 바뀐 묶음은 그 표 이름과 함께 실패한다', { skip }, async () => {
  const { localRestoreTest } = await import('../server/ops/restore.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'irishub-test-'));
  try {
    const key = newKey(), file = path.join(dir, 'hub-2026-11-30.irisbak');
    const bundle = richBundle();
    bundle.tables['public.things'].rows[0].n = 43; // 지문은 그대로 두고 줄만 바꾼다
    fs.writeFileSync(file, sealBundle(bundle, key));
    const r = await localRestoreTest({ file, pgBin, keyB64: key, workDir: dir });
    assert.equal(r.ok, false);
    assert.deepEqual(r.problems, ['public.things: 지문이 다릅니다(되살린 줄이 백업에 적힌 지문과 같지 않습니다)']);
    assert.equal(r.perTable['public.things'].match, false);
    assert.equal(r.perTable['auth.users'].match, true);
    assert.deepEqual(fs.readdirSync(dir), ['hub-2026-11-30.irisbak']);
    // 다른 열쇠로는 시작도 하지 않는다
    await assert.rejects(localRestoreTest({ file, pgBin, keyB64: newKey(), workDir: dir }), /열쇠가 다르거나 파일이 바뀌었습니다/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
