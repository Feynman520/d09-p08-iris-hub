// IRIS Hub · © 2026 Sejun Ham (함세준) · MIT · https://feynman520.github.io/card/#home
// 허브 백업 봉투(.irisbak)를 만들고 · 열고 · 스스로 점검하는 순수 함수와, 백업 · 복원 시험에 쓰는 SQL 글을 만드는 함수.
// 네트워크를 건드리지 않는다. 파일을 건드리는 것은 맨 아래 「파일 도우미」 셋(atomicWrite · loadKey · keyAppendBytes 는 순수)뿐이다.
// 쓰는 곳 = server/ops/backup.mjs(백업) · server/ops/restore.mjs(복원 시험 · 다른 프로젝트로 되살리기). 시험 = test/backup.test.mjs.
//
// 봉투 파일의 모양: 'IRISHUB1'(8바이트) + IV(12) + 인증표(16) + 암호문. 암호문 = AES-256-GCM( gzip( JSON ) ), 머리표는 AAD 로도 넣는다.
// 지문(digest): 표의 줄들을 각각 키 순서를 고정한 JSON 글로 바꾸고 → 그 글들을 정렬해 → sha256. 줄 순서 · 키 순서와 상관없이 같은 내용이면 같은 값이 나온다.
// 숫자는 JSON 숫자(자바스크립트 배정밀도)로 견준다 — 2^53 이상의 정수는 정확히 담지 못하므로 unsafeNumbers 가 찾아내 백업을 멈춘다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { dayNumber, todayKst } from './notice.mjs';

export const MAGIC = 'IRISHUB1';
export const FORMAT = 'iris-hub-backup/1';
export const KEY_ENV = 'IRIS_HUB_BACKUP_KEY';
export const KEEP_DAYS = 90;
export const FILE_RE = /^hub-([0-9]{4}-[0-9]{2}-[0-9]{2})\.irisbak$/;
/** public 말고 함께 뜨는 표(이름이 정확히 이 넷). */
export const EXTRA_TABLES = Object.freeze([['auth', 'users'], ['auth', 'identities'], ['storage', 'buckets'], ['storage', 'objects']]);

const MAGIC_BUF = Buffer.from(MAGIC, 'ascii');
const HEAD = 8 + 12 + 16;
const IDENT_RE = /^[a-z_][a-z0-9_]*$/;
const TYPE_RE = /^[A-Za-z0-9_ ,()"[\]]+$/;      // format_type 이 내는 글(예: character varying(255), text[], "char")
const REG_TYPE_RE = /^reg[a-z]+(\[\])?$/;         // regclass 같은 OID 별명 — 값이 원래 DB 안에서만 뜻이 있어 글로 받는다

// ---------- 열쇠 · 봉투 ----------

function keyBytes(keyB64) {
  const s = typeof keyB64 === 'string' ? keyB64.trim() : '';
  const buf = /^[A-Za-z0-9+/]+={0,2}$/.test(s) ? Buffer.from(s, 'base64') : Buffer.alloc(0);
  if (buf.length !== 32) throw new Error('백업 열쇠의 모양이 맞지 않습니다(무작위 32바이트를 base64 로 적은 글이어야 합니다)');
  return buf;
}

/** 새 열쇠(무작위 32바이트의 base64). */
export function newKey() { return crypto.randomBytes(32).toString('base64'); }

/** 객체 → 봉투(Buffer). */
export function sealBundle(obj, keyB64) {
  const key = keyBytes(keyB64);
  const plain = zlib.gzipSync(Buffer.from(JSON.stringify(obj), 'utf8'));
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(MAGIC_BUF);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC_BUF, iv, c.getAuthTag(), body]);
}

/** 봉투(Buffer) → 객체. 머리표가 다르거나 · 열쇠가 다르거나 · 한 바이트라도 바뀌었으면 멈춘다. */
export function openBundle(buf, keyB64) {
  const key = keyBytes(keyB64);
  if (!Buffer.isBuffer(buf) || buf.length < HEAD || !buf.subarray(0, 8).equals(MAGIC_BUF)) {
    throw new Error('IRIS 허브 백업 파일이 아닙니다(머리표가 다릅니다)');
  }
  const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(8, 20));
  d.setAAD(MAGIC_BUF);
  d.setAuthTag(buf.subarray(20, HEAD));
  let plain;
  try { plain = Buffer.concat([d.update(buf.subarray(HEAD)), d.final()]); }
  catch { throw new Error('백업 파일을 열지 못했습니다(열쇠가 다르거나 파일이 바뀌었습니다)'); }
  try { return JSON.parse(zlib.gunzipSync(plain).toString('utf8')); }
  catch { throw new Error('백업 파일의 속 내용을 읽지 못했습니다'); }
}

// ---------- 지문 ----------

/** 키 순서를 고정한 JSON 글(객체의 키를 깊이 끝까지 정렬). */
export function canonical(value) {
  if (value === null || value === undefined || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

/** 줄들의 지문(sha256 hex). 줄 순서와 상관없다. */
export function rowsDigest(rows) {
  const h = crypto.createHash('sha256');
  for (const line of rows.map(canonical).sort()) { h.update(line, 'utf8'); h.update('\n'); }
  return h.digest('hex');
}

// ---------- 이름 다루기 ----------

function ident(s) {
  if (typeof s !== 'string' || !IDENT_RE.test(s)) throw new Error(`표 이름으로 쓸 수 없는 글자가 있습니다: ${JSON.stringify(s)}`);
  return `"${s}"`;
}
const tableKey = (t) => `${t.schema}.${t.name}`;
/** 'schema.name' → { schema, name, sql: '"schema"."name"' } */
function parseKey(key) {
  const parts = typeof key === 'string' ? key.split('.') : [];
  if (parts.length !== 2) throw new Error(`표 이름 모양이 아닙니다: ${JSON.stringify(key)}`);
  return { schema: parts[0], name: parts[1], sql: `${ident(parts[0])}.${ident(parts[1])}` };
}
const qcol = (name) => `"${String(name).replace(/"/g, '""')}"`;
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
function checkedTables(tables) {
  if (!Array.isArray(tables) || !tables.length) throw new Error('표 목록이 비어 있습니다');
  return tables.map((t) => ({ key: tableKey(t), sql: `${ident(t.schema)}.${ident(t.name)}` }));
}

// ---------- 운영 허브에서 읽는 SQL(전부 select 하나씩, 읽기만 한다) ----------

/** 서버 판 · 시간대 · pg_cron 이 있는지. */
export const META_SQL = "select current_setting('server_version') as version, current_setting('TimeZone') as timezone, to_regclass('cron.job') is not null as has_cron";

/** 뜰 표의 목록: public 의 보통 표 전부(나중에 생기는 표도 저절로 들어온다) + auth.users · auth.identities · storage.buckets · storage.objects. */
export const LIST_TABLES_SQL = `select n.nspname as schema, c.relname as name
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind = 'r'
  and (n.nspname = 'public' or (n.nspname, c.relname) in (${EXTRA_TABLES.map(([s, t]) => `('${s}', '${t}')`).join(', ')}))
order by 1, 2`;

/** 표마다 칸(순서대로: 이름 · 형 · 형이 사는 스키마 · not null · 생성 칸 표시 · identity 표시 · 기본값 글)과 기본 키 칸 이름. 결과 = 한 줄, jsonb 칸 cols. */
export function COLUMNS_SQL(tables) {
  const list = (Array.isArray(tables) ? tables : []).map((t) => { ident(t.schema); ident(t.name); return `('${t.schema}', '${t.name}')`; });
  if (!list.length) throw new Error('표 목록이 비어 있습니다');
  return `select coalesce(jsonb_object_agg(x.key, jsonb_build_object('columns', x.columns, 'pk', x.pk)), '{}'::jsonb) as cols
from (
  select n.nspname || '.' || c.relname as key,
    (select coalesce(jsonb_agg(jsonb_build_object(
        'name', a.attname,
        'type', format_type(a.atttypid, a.atttypmod),
        'typeSchema', tn.nspname,
        'notnull', a.attnotnull,
        'generated', a.attgenerated::text,
        'identity', a.attidentity::text,
        'default', pg_get_expr(d.adbin, d.adrelid)) order by a.attnum), '[]'::jsonb)
     from pg_attribute a
     join pg_type ty on ty.oid = a.atttypid
     join pg_namespace tn on tn.oid = ty.typnamespace
     left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
     where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as columns,
    (select coalesce(jsonb_agg(a.attname order by k.ord), '[]'::jsonb)
     from pg_index i
     cross join lateral unnest(i.indkey::int2[]) with ordinality as k(attnum, ord)
     join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
     where i.indrelid = c.oid and i.indisprimary) as pk
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind = 'r' and (n.nspname, c.relname) in (${list.join(', ')})
) x`;
}

/** 모든 표를 문장 하나(= 스냅샷 하나)로 읽는다. 결과 = 한 줄, jsonb 칸 snap: { "schema.name": [줄(to_jsonb)], ... } */
export function buildSnapshotSql(tables) {
  const list = checkedTables(tables);
  return `select coalesce(jsonb_object_agg(x.k, x.v), '{}'::jsonb) as snap
from (values
${list.map((t) => `  ('${t.key}', (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from ${t.sql} t))`).join(',\n')}
) as x(k, v)`;
}

/** 모든 표의 줄 수를 문장 하나로 센다. 결과 = 한 줄, jsonb 칸 counts: { "schema.name": n, ... } */
export function buildCountsSql(tables) {
  const list = checkedTables(tables);
  return `select coalesce(jsonb_object_agg(x.k, x.n), '{}'::jsonb) as counts
from (values
${list.map((t) => `  ('${t.key}', (select count(*) from ${t.sql}))`).join(',\n')}
) as x(k, n)`;
}

/** 그날의 실제 모양(참고용 — 되살릴 때 쓰지 않는다): public 함수 정의 · 정책 · 색인 · 트리거. 결과 = 한 줄, jsonb 칸 ref. */
export const SCHEMA_REF_SQL = `select jsonb_build_object(
  'functions', (select coalesce(jsonb_agg(jsonb_build_object('name', p.proname, 'args', pg_get_function_identity_arguments(p.oid), 'def', pg_get_functiondef(p.oid)) order by p.proname, pg_get_function_identity_arguments(p.oid)), '[]'::jsonb)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prokind in ('f', 'p')),
  'policies', (select coalesce(jsonb_agg(to_jsonb(pp) order by pp.schemaname, pp.tablename, pp.policyname), '[]'::jsonb)
     from pg_policies pp where pp.schemaname in ('public', 'storage')),
  'indexes', (select coalesce(jsonb_agg(to_jsonb(ix) order by ix.tablename, ix.indexname), '[]'::jsonb)
     from pg_indexes ix where ix.schemaname = 'public'),
  'triggers', (select coalesce(jsonb_agg(jsonb_build_object('schema', n.nspname, 'table', c.relname, 'name', tg.tgname, 'def', pg_get_triggerdef(tg.oid)) order by n.nspname, c.relname, tg.tgname), '[]'::jsonb)
     from pg_trigger tg join pg_class c on c.oid = tg.tgrelid join pg_namespace n on n.oid = c.relnamespace
     where not tg.tgisinternal and (n.nspname = 'public' or (n.nspname = 'auth' and c.relname = 'users')))
) as ref`;

/** 예약 작업(pg_cron). cron.job 이 없는 서버에서는 문장 자체가 실패하므로 META_SQL 의 has_cron 이 참일 때만 부른다. */
export const CRON_SQL = 'select jobname, schedule, command from cron.job order by jobname, schedule';

// ---------- 봉투 만들기 · 점검 ----------

/**
 * 읽어 온 것들을 봉투 객체 하나로 묶는다.
 * @param {{ takenAt: string, ref: string, serverVersion: string, timezone: string, tables: {schema:string,name:string}[],
 *   columns: Record<string, {columns: object[], pk: string[]}>, snap: Record<string, object[]>, schemaRef?: object,
 *   files?: { bucket: string, name: string, contentType?: string, data: Buffer }[] }} o
 */
export function makeBundle({ takenAt, ref, serverVersion, timezone, tables, columns, snap, schemaRef = null, files = [] }) {
  const out = { format: FORMAT, takenAt, ref, serverVersion, timezone, tables: {}, schemaRef, files: [] };
  for (const t of checkedTables(tables)) {
    const rows = snap?.[t.key];
    if (!Array.isArray(rows)) throw new Error(`읽어 온 것에 이 표가 없습니다: ${t.key}`);
    const info = columns?.[t.key];
    if (!info || !Array.isArray(info.columns) || !info.columns.length) throw new Error(`칸 정보를 읽지 못한 표가 있습니다: ${t.key}`);
    out.tables[t.key] = { columns: info.columns, pk: Array.isArray(info.pk) ? info.pk : [], count: rows.length, digest: rowsDigest(rows), rows };
  }
  for (const f of files) {
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.b64 ?? ''), 'base64');
    out.files.push({ bucket: f.bucket, name: f.name, size: data.length, sha256: sha256(data), contentType: f.contentType || 'application/octet-stream', b64: data.toString('base64') });
  }
  return out;
}

/** 봉투가 스스로 맞는지: 표마다 줄 수 · 지문을 다시 계산하고, 파일마다 크기 · sha256 을 다시 계산해 적힌 값과 견준다. */
export function checkBundle(bundle) {
  const problems = [];
  if (!bundle || bundle.format !== FORMAT) problems.push(`봉투 형식이 다릅니다(${JSON.stringify(bundle?.format)})`);
  const tables = bundle && bundle.tables && typeof bundle.tables === 'object' ? bundle.tables : {};
  if (!Object.keys(tables).length) problems.push('봉투에 표가 하나도 없습니다');
  for (const [key, t] of Object.entries(tables)) {
    if (!Array.isArray(t?.rows)) { problems.push(`${key}: 줄 목록이 없습니다`); continue; }
    if (t.rows.length !== t.count) problems.push(`${key}: 줄 수가 다릅니다(적힌 값 ${t.count} · 실제 ${t.rows.length})`);
    if (rowsDigest(t.rows) !== t.digest) problems.push(`${key}: 지문이 다릅니다(줄 내용이 바뀌었습니다)`);
  }
  const files = Array.isArray(bundle?.files) ? bundle.files : [];
  const have = new Set();
  files.forEach((f, i) => {
    const label = `파일 ${i + 1}(${f?.bucket} 버킷)`;
    const data = Buffer.from(String(f?.b64 ?? ''), 'base64');
    if (data.length !== f?.size) problems.push(`${label}: 크기가 다릅니다(적힌 값 ${f?.size} · 실제 ${data.length})`);
    if (sha256(data) !== f?.sha256) problems.push(`${label}: sha256 이 다릅니다(파일 내용이 바뀌었습니다)`);
    have.add(`${f?.bucket}\n${f?.name}`);
  });
  // storage.objects 에 적힌 파일은 봉투에 모두 들어 있어야 한다.
  const objects = tables['storage.objects'];
  if (objects && Array.isArray(objects.rows)) {
    const missing = objects.rows.filter((r) => !have.has(`${r.bucket_id}\n${r.name}`)).length;
    if (missing) problems.push(`storage.objects: 봉투에 들어 있지 않은 파일이 ${missing}개 있습니다`);
  }
  return { ok: problems.length === 0, problems };
}

/** 서버에서 따로 센 줄 수와 견준다(백업을 뜨는 사이에 줄이 늘거나 줄면 다를 수 있다 — 알림용). */
export function compareCounts(bundle, liveCounts) {
  const problems = [];
  for (const [key, t] of Object.entries(bundle?.tables || {})) {
    const live = liveCounts?.[key];
    if (live === undefined || live === null) problems.push(`${key}: 서버에서 센 값이 없습니다`);
    else if (Number(live) !== t.count) problems.push(`${key}: 줄 수가 다릅니다(백업 ${t.count} · 서버 ${Number(live)})`);
  }
  return problems;
}

/** 자바스크립트 숫자로 정확히 담지 못하는 큰 정수(2^53 이상)가 든 칸을 찾는다. 있으면 그 백업은 믿을 수 없으므로 멈춘다. */
export function unsafeNumbers(bundle) {
  const problems = [];
  const bad = (v) => {
    if (typeof v === 'number') return Number.isInteger(v) && !Number.isSafeInteger(v);
    if (Array.isArray(v)) return v.some(bad);
    if (v && typeof v === 'object') return Object.values(v).some(bad);
    return false;
  };
  for (const [key, t] of Object.entries(bundle?.tables || {})) {
    const cols = new Set();
    for (const row of t.rows || []) for (const [c, v] of Object.entries(row || {})) if (bad(v)) cols.add(c);
    for (const c of cols) problems.push(`${key}.${c}: 정확히 담을 수 없는 큰 숫자가 있습니다(2^53 이상)`);
  }
  return problems;
}

// ---------- 파일 이름 · 보관 기간 ----------

/** 그 시각의 서울 날짜로 지은 백업 파일 이름. */
export function backupFileName(date = new Date()) { return `hub-${todayKst(date)}.irisbak`; }

/** 보관 기간(keepDays 일)보다 오래된 백업 파일 이름들. 이름이 백업 모양이 아닌 것은 건드리지 않는다. today = Date 또는 'YYYY-MM-DD'(서울 날짜). */
export function pruneList(fileNames, today = new Date(), keepDays = KEEP_DAYS) {
  const t0 = dayNumber(typeof today === 'string' ? today : todayKst(today));
  if (t0 == null) throw new Error(`날짜 모양이 아닙니다: ${today}`);
  return fileNames.filter((n) => {
    const m = typeof n === 'string' ? FILE_RE.exec(n) : null;
    const d = m ? dayNumber(m[1]) : null;
    return d != null && (t0 - d) / 86400000 > keepDays;
  });
}

// ---------- 되살리는 SQL ----------

function tableIn(bundle, key) {
  const t = bundle?.tables?.[key];
  if (!t || !Array.isArray(t.columns) || !Array.isArray(t.rows)) throw new Error(`봉투에 이 표가 없습니다: ${key}`);
  return t;
}

/** 시험용 보통 PostgreSQL 에서 쓸 칸 형: pg_catalog 의 형은 그대로, 그 밖(enum · domain · 확장 형)은 text(배열이면 text[]). */
function localType(col) {
  const type = String(col?.type ?? '');
  if (col?.typeSchema !== 'pg_catalog' || REG_TYPE_RE.test(type)) return type.endsWith('[]') ? 'text[]' : 'text';
  if (!TYPE_RE.test(type)) throw new Error(`칸 형으로 쓸 수 없는 글입니다: ${JSON.stringify(type)}`);
  return type;
}

/** 복원 시험용: 보통 PostgreSQL 에 스키마와 표를 만든다. 제약 · 기본값 없음, 생성 칸은 보통 칸으로. */
export function buildLocalSchemaSql(bundle) {
  const keys = Object.keys(bundle?.tables || {}).sort();
  const parsed = keys.map((k) => ({ key: k, ...parseKey(k) }));
  const schemas = [...new Set(parsed.map((p) => p.schema))];
  const lines = schemas.map((s) => `create schema if not exists ${ident(s)};`);
  for (const p of parsed) {
    const cols = tableIn(bundle, p.key).columns.map((c) => `  ${qcol(c.name)} ${localType(c)}`);
    if (!cols.length) throw new Error(`칸이 없는 표입니다: ${p.key}`);
    lines.push(`create table ${p.sql} (\n${cols.join(',\n')}\n);`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * 표 하나를 채우는 insert 문장. 줄들은 JSON 글 그대로 달러 따옴표 안에 넣는다(줄 안에 없는 꼬리표를 고른다).
 * skipGenerated: 생성 칸을 칸 목록에서 뺀다(진짜 Supabase 에 되살릴 때 — 생성 칸에는 값을 넣을 수 없다).
 * onConflict: 'nothing' 이면 이미 있는 줄은 건드리지 않는다(마이그레이션이 먼저 넣어 둔 줄).
 */
export function buildLoadSql(bundle, key, { skipGenerated = false, onConflict = null } = {}) {
  const t = tableIn(bundle, key);
  const full = parseKey(key).sql;
  const use = t.columns.filter((c) => !(skipGenerated && c.generated));
  if (!use.length) throw new Error(`채울 칸이 없는 표입니다: ${key}`);
  const cols = use.map((c) => qcol(c.name)).join(', ');
  const json = JSON.stringify(t.rows);
  let tag = 'irisb';
  for (let i = 1; json.includes(`$${tag}$`); i += 1) tag = `irisb${i}`;
  // identity(always) 칸에 원래 값을 그대로 넣으려면 이 말이 있어야 한다(진짜 표에 넣을 때만).
  const overriding = skipGenerated && use.some((c) => c.identity === 'a') ? ' overriding system value' : '';
  const tail = onConflict === 'nothing' ? ' on conflict do nothing' : '';
  return `insert into ${full} (${cols})${overriding} select ${cols} from jsonb_populate_recordset(null::${full}, $${tag}$${json}$${tag}$::jsonb)${tail};`;
}

/** 표 하나의 줄을 전부 jsonb 배열 하나로 꺼낸다(되살린 뒤 지문을 견주는 데 쓴다). */
export function buildDumpSql(key) {
  return `select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) as rows from ${parseKey(key).sql} t`;
}

/** 번호를 자동으로 매기는 칸(serial · identity)의 다음 번호를 되살린 줄의 가장 큰 값 뒤로 맞춘다. 그런 칸이 없으면 빈 글. */
export function buildSeqFixSql(bundle, key) {
  const t = tableIn(bundle, key);
  const full = parseKey(key).sql;
  return t.columns
    .filter((c) => !c.generated && (c.identity || /^nextval\(/.test(String(c.default ?? ''))))
    .map((c) => `select setval(pg_get_serial_sequence(${lit(full)}, ${lit(c.name)}), m.v) from (select max(${qcol(c.name)}) as v from ${full}) m where m.v is not null and pg_get_serial_sequence(${lit(full)}, ${lit(c.name)}) is not null;`)
    .join('\n');
}

/** 다른 Supabase 프로젝트에 되살릴 표의 순서: auth.users → auth.identities → public 전부. storage 표는 뺀다(버킷은 마이그레이션이, 파일 줄은 올리기가 만든다). */
export function restoreOrder(bundle) {
  const keys = Object.keys(bundle?.tables || {});
  return [...['auth.users', 'auth.identities'].filter((k) => keys.includes(k)), ...keys.filter((k) => k.startsWith('public.')).sort()];
}

/** 다른 Supabase 프로젝트에 되살리는 문장 묶음 하나(트랜잭션 하나). 트리거 · 외래 키 검사는 그 트랜잭션 안에서만 끈다. */
export function buildRestoreSql(bundle) {
  const order = restoreOrder(bundle);
  const fixes = order.map((k) => buildSeqFixSql(bundle, k)).filter(Boolean);
  return [
    'begin;',
    'set local session_replication_role = replica;',
    ...order.map((k) => buildLoadSql(bundle, k, { skipGenerated: true, onConflict: 'nothing' })),
    ...fixes,
    'commit;',
  ].join('\n');
}

// ---------- 파일 도우미 ----------

/** 글 맨 앞의 BOM(메모장이 붙이는 보이지 않는 표식)을 뗀다. */
export function stripBom(text) { return typeof text === 'string' && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text; }

/** 임시 파일에 쓴 뒤 이름을 바꾼다(쓰다 만 파일이 그 이름으로 남지 않게). */
export function atomicWrite(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 임시 파일이 없으면 그만 */ }
    throw e;
  }
}

/** 열쇠를 읽는다: keyFile 이 있으면 그 파일의 글, 없으면 env[keyEnv]. 값은 돌려주기만 하고 어디에도 찍지 않는다. */
export function loadKey({ env = {}, keyEnv = KEY_ENV, keyFile = null, envFile = '' } = {}) {
  let key;
  if (keyFile) {
    try { key = stripBom(fs.readFileSync(keyFile, 'utf8')).trim(); }
    catch { throw new Error(`열쇠 파일을 읽지 못했습니다: ${keyFile}`); }
  } else key = env[keyEnv];
  if (!key) throw new Error(`백업 열쇠(${keyEnv})가 없습니다${envFile ? ` — ${envFile}` : ''}. 먼저 \`npm run ops:backup -- key --new\` 로 만듭니다`);
  keyBytes(key);
  return key;
}

/** secrets .env 끝에 덧붙일 바이트(설명 한 줄 + 열쇠 한 줄). 원래 파일의 줄바꿈(CRLF · LF)을 따르고, 끝에 줄바꿈이 없으면 먼저 하나 넣는다. */
export function keyAppendBytes(existing, name, key, day) {
  if (!/^[A-Z0-9_]+$/.test(String(name))) throw new Error(`열쇠 이름으로 쓸 수 없습니다: ${name}`);
  keyBytes(key);
  const old = Buffer.isBuffer(existing) ? existing : Buffer.alloc(0);
  const eol = old.includes('\r\n') ? '\r\n' : '\n';
  const last = old.length ? old[old.length - 1] : 0x0a;
  const lead = last === 0x0a ? '' : eol;
  return Buffer.from(`${lead}# IRIS Hub backup key (${day}) - keep a copy elsewhere${eol}${name}=${key}${eol}`, 'utf8');
}
