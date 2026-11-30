// IRIS Hub · © 2026 Sejun Ham (함세준) · MIT · https://feynman520.github.io/card/#home
// 허브 백업(운영자 전용): 운영 DB 의 표와 Storage 파일을 읽어, 잠근 파일 하나(hub-YYYY-MM-DD.irisbak)로 이 PC 에 둔다.
// 운영 프로젝트에는 읽기(select · Storage GET)만 한다 — 쓰는 코드를 여기에 넣지 않는다.
//   node server/ops/backup.mjs key                 열쇠가 secrets .env 에 있는지(값은 보이지 않는다)
//   node server/ops/backup.mjs key --new           없을 때만 새 열쇠를 secrets .env 끝에 덧붙인다(있으면 거절 — 덮어쓰지 않는다)
//   node server/ops/backup.mjs run --out <폴더>    오늘(서울 날짜) 백업을 뜬다. 오늘 것이 이미 있고 멀쩡하면 아무것도 하지 않는다(--force 로 다시 뜬다)
//                                                  뜬 뒤 파일을 다시 열어 줄 수 · 지문을 확인하고(겹 1), 90일 지난 백업 파일을 지운다
//   node server/ops/backup.mjs verify <파일>       파일을 열어 스스로 맞는지 보고, 표 이름과 줄 수만 보여 준다(줄 내용은 보이지 않는다)
//   node server/ops/backup.mjs list --out <폴더>   백업 파일 목록과 크기
//   node server/ops/backup.mjs nightly --out <폴더> [--state <상태 파일>] [--pg-bin <PostgreSQL bin 폴더>]
//                                                  run 을 하고, --pg-bin 이 있고 지난 7일 안에 통과한 복원 시험이 없으면 복원 시험(겹 2)도 한다.
//                                                  결과를 상태 파일(JSON)에 적고, 복원 시험은 <폴더>/복원시험-기록.md 에 한 줄씩 남긴다
// 공통: --key-env <이름>(기본 IRIS_HUB_BACKUP_KEY — 배포 도구와 같은 secrets .env 에서 읽는다)
//       --key-b64-file <파일>  열쇠를 secrets .env 대신 파일에서 읽는다(시험용 — 운영 열쇠를 파일로 꺼내 두지 않는다)
//       --work-dir <폴더>      복원 시험의 임시 폴더를 만들 자리(기본 = 시스템 임시 폴더)
// 열쇠를 잃으면 백업을 열 수 없다 — 열쇠는 다른 곳에도 한 벌 적어 둔다. 열쇠 · 줄 내용은 화면과 상태 파일에 찍지 않는다.
// 이 파일은 import 만으로는 아무 일도 하지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hubRef, loadEnv, runSql } from '../deploy.mjs';
import { loadHub, serviceRoleKey } from '../../scripts/lib/admin.mjs';
import {
  COLUMNS_SQL, CRON_SQL, FILE_RE, KEEP_DAYS, KEY_ENV, LIST_TABLES_SQL, META_SQL, SCHEMA_REF_SQL,
  atomicWrite, backupFileName, buildCountsSql, buildSnapshotSql, checkBundle, compareCounts, keyAppendBytes, loadKey, makeBundle, newKey,
  openBundle, pruneList, sealBundle, stripBom, unsafeNumbers,
} from './lib/backup.mjs';
import { todayKst } from './lib/notice.mjs';
import { localRestoreTest } from './restore.mjs';

const RESTORE_LOG = '복원시험-기록.md';
const RESTORE_EVERY_DAYS = 7;

const jsonCol = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const kb = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(2)} MB` : `${(n / 1024).toFixed(1)} KB`);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
const sum = (bundle) => ({
  tables: Object.fromEntries(Object.entries(bundle.tables).map(([k, t]) => [k, t.count])),
  rows: Object.values(bundle.tables).reduce((a, t) => a + t.count, 0),
  files: bundle.files.length,
  fileBytes: bundle.files.reduce((a, f) => a + f.size, 0),
});

/** Storage 파일 하나를 받는다(운영 프로젝트에는 GET 만 한다). */
async function download(hubUrl, key, bucket, name) {
  const url = `${hubUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${String(name).split('/').map(encodeURIComponent).join('/')}`;
  const r = await fetch(url, { method: 'GET', headers: { apikey: key, Authorization: `Bearer ${key}` } });
  if (!r.ok) throw new Error(`Storage 파일을 받지 못했습니다(${bucket} 버킷) → ${r.status}`);
  return { data: Buffer.from(await r.arrayBuffer()), contentType: r.headers.get('content-type') };
}

/** 운영 허브를 읽어 묶음 객체를 만든다(읽기만 한다). */
async function readLive(now) {
  const [meta] = await runSql(META_SQL);
  const tables = await runSql(LIST_TABLES_SQL);
  if (!tables?.length) throw new Error('뜰 표를 찾지 못했습니다');
  const columns = jsonCol((await runSql(COLUMNS_SQL(tables)))[0].cols);
  const snap = jsonCol((await runSql(buildSnapshotSql(tables)))[0].snap);       // 문장 하나 = 같은 순간의 모습
  const liveCounts = jsonCol((await runSql(buildCountsSql(tables)))[0].counts); // 따로 한 번 더 센 값(알림용)
  const schemaRef = jsonCol((await runSql(SCHEMA_REF_SQL))[0].ref);
  schemaRef.cron = meta.has_cron ? await runSql(CRON_SQL) : null;
  const objects = snap['storage.objects'] || [];
  const files = [];
  if (objects.length) {
    const hub = loadHub();
    const key = serviceRoleKey();
    for (const o of objects) {
      const got = await download(hub.url, key, o.bucket_id, o.name);
      const want = Number(o.metadata?.size);
      if (Number.isFinite(want) && want !== got.data.length) throw new Error(`Storage 파일의 크기가 서버에 적힌 값과 다릅니다(${o.bucket_id} 버킷: 받은 ${got.data.length} · 적힌 ${want})`);
      files.push({ bucket: o.bucket_id, name: o.name, contentType: o.metadata?.mimetype || got.contentType || 'application/octet-stream', data: got.data });
    }
  }
  const bundle = makeBundle({ takenAt: now.toISOString(), ref: hubRef().ref, serverVersion: meta.version, timezone: meta.timezone, tables, columns, snap, schemaRef, files });
  return { bundle, liveCounts };
}

/**
 * 오늘 백업을 뜬다. 실패하면 던진다.
 * @returns {Promise<{ skipped: boolean, name: string, file: string, bytes: number, tables: Record<string, number>, rows: number, files: number, fileBytes: number, pruned: string[], warnings: string[] }>}
 */
export async function runBackup({ out, keyB64, force = false, now = new Date() }) {
  if (!out) throw new Error('--out <백업을 둘 폴더> 가 필요합니다');
  fs.mkdirSync(out, { recursive: true });
  const name = backupFileName(now);
  const file = path.join(out, name);
  if (!force && fs.existsSync(file)) {
    try {
      const old = openBundle(fs.readFileSync(file), keyB64);
      if (checkBundle(old).ok) return { skipped: true, name, file, bytes: fs.statSync(file).size, ...sum(old), pruned: [], warnings: [] };
    } catch { /* 오늘 파일이 열리지 않으면 다시 뜬다 */ }
  }
  const { bundle, liveCounts } = await readLive(now);
  const first = checkBundle(bundle);
  if (!first.ok) throw new Error(`묶음이 스스로 맞지 않습니다: ${first.problems[0]}`);
  const unsafe = unsafeNumbers(bundle);
  if (unsafe.length) throw new Error(`정확히 담지 못하는 값이 있어 백업을 멈춥니다: ${unsafe[0]}`);
  // 임시 이름으로 쓰고 → 다시 읽어 확인한 뒤(겹 1) → 진짜 이름으로 바꾼다. 확인에 실패한 파일은 그 이름으로 남지 않는다.
  const tmp = `${file}.new`;
  atomicWrite(tmp, sealBundle(bundle, keyB64));
  let again;
  try {
    again = openBundle(fs.readFileSync(tmp), keyB64);
    const second = checkBundle(again);
    if (!second.ok) throw new Error(`쓴 파일을 다시 열어 보니 맞지 않습니다: ${second.problems[0]}`);
    for (const [k, t] of Object.entries(bundle.tables)) {
      if (again.tables[k]?.digest !== t.digest || again.tables[k]?.count !== t.count) throw new Error(`쓴 파일을 다시 열어 보니 맞지 않습니다: ${k}`);
    }
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 없으면 그만 */ }
    throw e;
  }
  const warnings = compareCounts(again, liveCounts);
  const pruned = [];
  for (const old of pruneList(fs.readdirSync(out), now, KEEP_DAYS)) {
    if (old === name) continue;
    try { fs.unlinkSync(path.join(out, old)); pruned.push(old); } catch { warnings.push(`오래된 백업을 지우지 못했습니다: ${old}`); }
  }
  return { skipped: false, name, file, bytes: fs.statSync(file).size, ...sum(again), pruned, warnings };
}

function printRun(r) {
  if (r.skipped) console.log(`오늘 백업이 이미 있습니다: ${r.name} (${kb(r.bytes)}) · 표 ${Object.keys(r.tables).length}개 · 줄 ${r.rows}개 · 파일 ${r.files}개`);
  else {
    console.log(`백업을 떴습니다: ${r.name} (${kb(r.bytes)})`);
    console.log(`  표 ${Object.keys(r.tables).length}개 · 줄 ${r.rows}개 · 파일 ${r.files}개(${kb(r.fileBytes)}) · 지운 옛 백업 ${r.pruned.length}개`);
    console.log('  겹 1 통과 — 쓴 파일을 다시 열어 줄 수와 지문을 확인했습니다');
  }
  for (const w of r.warnings) console.log(`  참고: ${w}`);
}

// ---------- nightly: 상태 파일 · 복원 시험 기록 ----------

function readState(file) {
  const blank = { lastOk: null, lastFile: null, bytes: 0, tables: {}, files: 0, lastError: null, lastErrorAt: null, lastTry: null, localRestore: { lastOk: null, lastError: null, lastTry: null } };
  if (!file) return blank;
  let prev = {};
  try { prev = JSON.parse(stripBom(fs.readFileSync(file, 'utf8'))); } catch { prev = {}; }
  if (!prev || typeof prev !== 'object' || Array.isArray(prev)) prev = {};
  return { ...blank, ...prev, localRestore: { ...blank.localRestore, ...(prev.localRestore && typeof prev.localRestore === 'object' ? prev.localRestore : {}) } };
}
function writeState(file, state) {
  if (!file) return;
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  atomicWrite(file, Buffer.from(`${JSON.stringify(state, null, 2)}\n`, 'utf8'));
}
/** <폴더>/복원시험-기록.md 에 한 줄 덧붙인다(없으면 머리 3줄과 함께 만든다). */
function appendRestoreLog(out, { now, ok, name, tables, rows, reason }) {
  const p = path.join(out, RESTORE_LOG);
  const stamp = `${todayKst(now)} ${new Date(now.getTime() + 9 * 3600 * 1000).toISOString().slice(11, 16)}`;
  const line = `- ${stamp} · 겹 2 · ${ok ? '통과' : '실패'} · ${name} · 표 ${tables}개 · 줄 ${rows}개${ok || !reason ? '' : ` · ${oneLine(reason)}`}\n`;
  const head = '# IRIS 허브 복원 시험 기록\n백업 파일을 실제로 되살려 본 결과를 한 줄씩 적는다(겹 2 = 이 PC 의 임시 PostgreSQL 에 되살려 지문을 견줌, 시각은 서울 시각).\n\n';
  if (!fs.existsSync(p)) fs.writeFileSync(p, head + line, 'utf8'); else fs.appendFileSync(p, line, 'utf8');
}

async function nightly({ out, stateFile, pgBin, workDir, force, getKey }) {
  const now = new Date();
  const state = readState(stateFile);
  state.lastTry = now.toISOString();
  let res;
  let keyB64;
  try {
    keyB64 = getKey();
    res = await runBackup({ out, keyB64, force, now });
  } catch (e) {
    state.lastError = oneLine(e.message);
    state.lastErrorAt = new Date().toISOString();
    writeState(stateFile, state);
    throw e;
  }
  if (!res.skipped || state.lastFile !== res.name || !state.lastOk) state.lastOk = new Date().toISOString();
  Object.assign(state, { lastFile: res.name, bytes: res.bytes, tables: res.tables, files: res.files, lastError: null, lastErrorAt: null });
  printRun(res);

  let restoreFailed = false;
  const last = Date.parse(state.localRestore.lastOk || '');
  const due = !Number.isFinite(last) || now.getTime() - last >= RESTORE_EVERY_DAYS * 86400000;
  if (pgBin && !fs.existsSync(pgBin)) console.log('  복원 시험은 건너뜁니다(--pg-bin 폴더가 없습니다)');
  else if (pgBin && due) {
    state.localRestore.lastTry = new Date().toISOString();
    let r;
    try { r = await localRestoreTest({ file: res.file, pgBin, keyB64, workDir }); }
    catch (e) { r = { ok: false, tables: Object.keys(res.tables).length, rows: 0, problems: [e.message] }; }
    if (r.ok) { state.localRestore.lastOk = new Date().toISOString(); state.localRestore.lastError = null; }
    else { state.localRestore.lastError = oneLine(r.problems[0]); restoreFailed = true; }
    appendRestoreLog(out, { now: new Date(), ok: r.ok, name: res.name, tables: r.tables, rows: r.rows, reason: r.problems[0] });
    console.log(r.ok ? `  겹 2 통과 — 임시 PostgreSQL 에 되살린 표 ${r.tables}개 · 줄 ${r.rows}개가 백업과 같습니다` : `  겹 2 실패 — ${r.problems.join(' / ')}`);
  }
  writeState(stateFile, state);
  if (restoreFailed) throw new Error('백업은 떴지만 복원 시험(겹 2)이 실패했습니다');
}

// ---------- 명령줄 ----------

function keyCommand({ keyEnv, makeNew }) {
  const { env, file } = loadEnv();
  if (!/^[A-Z0-9_]+$/.test(keyEnv)) throw new Error(`열쇠 이름으로 쓸 수 없습니다: ${keyEnv}`);
  if (env[keyEnv]) {
    if (makeNew) throw new Error(`열쇠(${keyEnv})가 이미 있습니다 — 덮어쓰지 않습니다. 열쇠를 바꾸면 옛 백업을 열 수 없습니다`);
    let fine = true;
    try { loadKey({ env, keyEnv }); } catch { fine = false; }
    console.log(fine ? `열쇠가 있습니다 (${keyEnv} — ${file})` : `열쇠가 있지만 모양이 맞지 않습니다 (${keyEnv} — ${file})`);
    if (!fine) process.exitCode = 1;
    return;
  }
  if (!makeNew) { console.log(`열쇠가 없습니다 (${keyEnv} — ${file}). \`npm run ops:backup -- key --new\` 로 만듭니다`); return; }
  let old = Buffer.alloc(0);
  try { old = fs.readFileSync(file); } catch { fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true }); }
  fs.appendFileSync(file, keyAppendBytes(old, keyEnv, newKey(), todayKst())); // 원래 바이트는 건드리지 않고 끝에만 덧붙인다
  if (!loadEnv().env[keyEnv]) throw new Error('열쇠를 적었지만 다시 읽히지 않습니다 — secrets .env 를 확인하세요');
  console.log('열쇠를 만들었습니다 (값은 화면에 보이지 않습니다)'); // 이 한 줄만 찍는다 — 적은 곳은 `key` 로 본다
}

async function main() {
  if (process.stdout.reconfigure) try { process.stdout.reconfigure({ encoding: 'utf8' }); } catch { /* 옛 콘솔 */ }
  const args = process.argv.slice(2);
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
  const cmd = args[0];
  const keyEnv = opt('--key-env') || KEY_ENV;
  const getKey = () => { const { env, file } = loadEnv(); return loadKey({ env, keyEnv, keyFile: opt('--key-b64-file'), envFile: file }); };
  const out = opt('--out');
  const needOut = () => { if (!out) throw new Error('--out <백업을 둘 폴더> 가 필요합니다'); fs.mkdirSync(out, { recursive: true }); return out; };

  if (cmd === 'key') return keyCommand({ keyEnv, makeNew: args.includes('--new') });
  if (cmd === 'run') return printRun(await runBackup({ out: needOut(), keyB64: getKey(), force: args.includes('--force') }));
  if (cmd === 'nightly') {
    if (!out) throw new Error('--out <백업을 둘 폴더> 가 필요합니다');
    return nightly({ out, stateFile: opt('--state'), pgBin: opt('--pg-bin'), workDir: opt('--work-dir') || undefined, force: args.includes('--force'), getKey });
  }
  if (cmd === 'verify') {
    const file = args[1] && !args[1].startsWith('--') ? args[1] : opt('--file');
    if (!file || !fs.existsSync(file)) throw new Error('verify <백업 파일> — 파일이 없습니다');
    const bundle = openBundle(fs.readFileSync(file), getKey());
    const chk = checkBundle(bundle);
    console.log(`${path.basename(file)} (${kb(fs.statSync(file).size)}) · 뜬 때 ${bundle.takenAt} · 서버 ${bundle.serverVersion} · 시간대 ${bundle.timezone}`);
    for (const [k, t] of Object.entries(bundle.tables || {})) console.log(`  ${k.padEnd(28)} ${String(t.count).padStart(6)}줄`);
    console.log(`  파일 ${bundle.files?.length ?? 0}개(${kb((bundle.files || []).reduce((a, f) => a + (f.size || 0), 0))})`);
    if (!chk.ok) throw new Error(`맞지 않는 곳이 있습니다\n  ${chk.problems.join('\n  ')}`);
    console.log('확인 통과 — 줄 수 · 지문 · 파일 크기와 sha256 이 적힌 값과 같습니다');
    return;
  }
  if (cmd === 'list') {
    const names = fs.readdirSync(needOut()).filter((n) => FILE_RE.test(n)).sort();
    if (!names.length) console.log('백업 파일이 없습니다');
    for (const n of names) console.log(`${n}  ${kb(fs.statSync(path.join(out, n)).size)}`);
    return;
  }
  console.log('사용: node server/ops/backup.mjs <key [--new] | run --out <폴더> | verify <파일> | list --out <폴더> | nightly --out <폴더> [--state <파일>] [--pg-bin <폴더>]>');
  process.exitCode = 2;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e.message); process.exit(1); });
