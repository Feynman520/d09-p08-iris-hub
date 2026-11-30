// IRIS Hub · © 2026 Sejun Ham (함세준) · MIT · https://feynman520.github.io/card/#home
// 허브 백업을 되살려 보는 도구(운영자 전용). 운영 프로젝트에는 아무것도 쓰지 않는다.
//   node server/ops/restore.mjs local --file <백업.irisbak> --pg-bin <PostgreSQL bin 폴더>
//       겹 2 = 이 PC 에 임시 PostgreSQL 을 잠깐 띄워 백업을 전부 되살리고, 표마다 줄 수 · 지문을 백업에 적힌 값과 견준다.
//       임시 서버는 127.0.0.1 의 빈 포트에만 열고, 끝나면(실패해도) 그 서버만 끄고 임시 폴더를 지운다.
//       --work-dir <폴더>   임시 폴더를 만들 자리(기본 = 시스템 임시 폴더)
//   node server/ops/restore.mjs to-project --file <백업.irisbak> --ref <되살릴 프로젝트 번호> [--yes]
//       겹 3 = 다른(빈) Supabase 프로젝트에 실제로 되살린다. --yes 가 없으면 계획만 보여 준다.
//       운영 프로젝트 번호는 거절한다. 되살릴 곳의 public.profiles · auth.users 에 줄이 있어도 거절한다.
//       --service-key-env <이름>   되살릴 프로젝트의 service role 열쇠가 적힌 secrets .env 의 이름(파일을 올릴 때 쓴다)
//       --pat-env <이름>           되살릴 프로젝트를 다룰 Management API 열쇠의 이름(기본 = 배포 도구와 같은 이름)
// 공통: --key-env <이름>(기본 IRIS_HUB_BACKUP_KEY — secrets .env 에서 읽는다)
//       --key-b64-file <파일>  열쇠를 secrets .env 대신 파일에서 읽는다(시험용 — 운영 열쇠를 파일로 꺼내 두지 않는다)
// 열쇠 · 줄 내용은 화면에 찍지 않는다. 이 파일은 import 만으로는 아무 일도 하지 않는다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hubRef, loadEnv } from '../deploy.mjs';
import {
  FORMAT, buildDumpSql, buildLoadSql, buildLocalSchemaSql, buildRestoreSql, checkBundle, loadKey, openBundle, restoreOrder, rowsDigest,
} from './lib/backup.mjs';

const TZ_RE = /^[A-Za-z0-9_+\-/]+$/;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

/** 오류 글에서 값이 묻어 나올 수 있는 부분(따옴표 뒤)을 잘라 한 줄로 줄인다. */
function shortErr(text) {
  const line = String(text || '').split(/\r?\n/).find((l) => /ERROR|FATAL|error/.test(l)) || String(text || '').split(/\r?\n/)[0] || '';
  return line.replace(/^psql:[^ ]*:\d+:\s*/, '').split('"')[0].trim().slice(0, 160) || '알 수 없는 오류';
}

/**
 * 겹 2: 임시 PostgreSQL 에 백업을 전부 되살리고 지문을 견준다.
 * @param {{ file: string, pgBin: string, keyB64: string, workDir?: string }} o
 * @returns {Promise<{ ok: boolean, tables: number, rows: number, problems: string[], perTable: Record<string, { count: number, match: boolean }> }>}
 */
export async function localRestoreTest({ file, pgBin, keyB64, workDir }) {
  const bundle = openBundle(fs.readFileSync(file), keyB64);
  if (bundle?.format !== FORMAT || !bundle.tables || typeof bundle.tables !== 'object') throw new Error('IRIS 허브 백업 묶음의 모양이 아닙니다');
  const exe = (n) => path.join(pgBin || '', process.platform === 'win32' ? `${n}.exe` : n);
  for (const n of ['initdb', 'pg_ctl', 'psql', 'postgres']) if (!fs.existsSync(exe(n))) throw new Error(`PostgreSQL 실행 파일이 없습니다: ${n} (${pgBin})`);
  const tz = String(bundle.timezone || 'UTC');
  if (!TZ_RE.test(tz)) throw new Error('백업에 적힌 시간대 이름이 이상합니다');

  const base = workDir || os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  const dir = path.join(base, `irishub-restore-${crypto.randomBytes(6).toString('hex')}`);
  const data = path.join(dir, 'data');
  fs.mkdirSync(dir);
  const run = (name, argv, opts = {}) => {
    const r = spawnSync(exe(name), argv, { encoding: 'utf8', windowsHide: true, timeout: 180000, maxBuffer: 64 * 1024 * 1024, ...opts });
    if (r.error || r.status !== 0) throw new Error(`${name} 가 실패했습니다: ${shortErr(r.error?.message || r.stderr || r.stdout)}`);
    return r;
  };

  const keys = Object.keys(bundle.tables).sort();
  const problems = [];
  const perTable = {};
  let rows = 0;
  try {
    run('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C', '--no-sync']);
    const port = await freePort();
    // 운영 서버와 같은 시간대로 띄운다 — timestamptz 가 JSON 글로 바뀔 때 시간대 꼬리(+00:00)까지 같아야 지문이 같다.
    // stdio 는 버린다: 윈도에서 서버가 파이프를 물려받으면 pg_ctl 이 끝나도 부르는 쪽이 기다리게 된다.
    run('pg_ctl', ['-D', data, '-l', path.join(dir, 'server.log'), '-o', `-p ${port} -c listen_addresses=127.0.0.1 -c timezone=${tz} -c fsync=off`, '-w', 'start'], { stdio: 'ignore' });
    const psqlEnv = { ...process.env, PGCLIENTENCODING: 'UTF8' };
    const psql = (extra) => spawnSync(exe('psql'), ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', '-d', 'postgres', '-w', '-X', '-v', 'ON_ERROR_STOP=1', '-q', ...extra],
      { env: psqlEnv, encoding: 'utf8', windowsHide: true, timeout: 180000, maxBuffer: 64 * 1024 * 1024 });
    const sqlFile = (name, sql) => { const p = path.join(dir, name); fs.writeFileSync(p, sql, 'utf8'); return p; };

    const made = psql(['-f', sqlFile('schema.sql', buildLocalSchemaSql(bundle))]);
    if (made.error || made.status !== 0) throw new Error(`시험용 표를 만들지 못했습니다: ${shortErr(made.error?.message || made.stderr)}`);

    keys.forEach((key, i) => {
      const stored = bundle.tables[key];
      perTable[key] = { count: stored.count, match: false };
      const loaded = psql(['-f', sqlFile(`load-${i}.sql`, `${buildLoadSql(bundle, key, { skipGenerated: false })}\n`)]);
      if (loaded.error || loaded.status !== 0) { problems.push(`${key}: 되살리지 못했습니다 — ${shortErr(loaded.error?.message || loaded.stderr)}`); return; }
      const outFile = path.join(dir, `dump-${i}.json`);
      const dumped = psql(['-At', '-o', outFile, '-f', sqlFile(`dump-${i}.sql`, `${buildDumpSql(key)};\n`)]);
      if (dumped.error || dumped.status !== 0) { problems.push(`${key}: 되살린 줄을 읽지 못했습니다 — ${shortErr(dumped.error?.message || dumped.stderr)}`); return; }
      let got;
      try { got = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch { problems.push(`${key}: 되살린 줄을 읽지 못했습니다(JSON 이 아님)`); return; }
      rows += got.length;
      const countOk = got.length === stored.count;
      const digestOk = rowsDigest(got) === stored.digest;
      if (!countOk) problems.push(`${key}: 줄 수가 다릅니다(백업 ${stored.count} · 되살린 것 ${got.length})`);
      if (!digestOk) problems.push(`${key}: 지문이 다릅니다(되살린 줄이 백업에 적힌 지문과 같지 않습니다)`);
      perTable[key].match = countOk && digestOk;
    });
  } finally {
    // 내가 띄운 그 서버만(자료 폴더로 가리켜) 끈다. 이름으로 프로세스를 죽이지 않는다.
    if (fs.existsSync(path.join(data, 'postmaster.pid'))) {
      spawnSync(exe('pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore', windowsHide: true, timeout: 120000 });
    }
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch { /* 지우지 못한 임시 폴더는 다음 실행과 겹치지 않는다(이름이 무작위) */ }
  }
  return { ok: problems.length === 0, tables: keys.length, rows, problems, perTable };
}

// ---------- 겹 3: 다른 Supabase 프로젝트에 실제로 되살리기(여기부터 아래 한 덩어리) ----------

/** 되살릴 프로젝트(운영 프로젝트가 아님)의 Management API 를 부른다. 열쇠 이름 찾기는 배포 도구와 같다. */
async function callRef(ref, method, p, body, patEnv = null) {
  const { env, file } = loadEnv();
  const pat = (patEnv && env[patEnv]) || env.SUPABASE_ACCESS_TOKEN || env[`SUPABASE_ACCESS_TOKEN_${hubRef().account || ''}`];
  if (!pat) throw new Error(`Management API 열쇠(SUPABASE_ACCESS_TOKEN)가 없습니다 — ${file}`);
  const r = await fetch(`https://api.supabase.com/v1/projects/${ref}${p}`, {
    method, headers: { Authorization: `Bearer ${pat}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

/**
 * @param {{ file: string, keyB64: string, ref: string, yes?: boolean, serviceKeyEnv?: string, patEnv?: string, log?: (s: string) => void }} o
 */
export async function restoreToProject({ file, keyB64, ref, yes = false, serviceKeyEnv = null, patEnv = null, rebuild = false, log = console.log }) {
  if (typeof ref !== 'string' || !/^[a-z0-9]{8,40}$/.test(ref)) throw new Error('--ref <되살릴 프로젝트 번호> 가 필요합니다');
  // hub-ref.json 이 가리키는 프로젝트(= 지금 운영 프로젝트)는 거절한다. 운영 프로젝트가 사라져 새 프로젝트로 hub-ref 를 이미 바꾼 뒤(복구절차 ③ 다음)에만
  // --rebuild 로 연다 — 그때도 "백업을 뜬 그 프로젝트"와 "비어 있지 않은 프로젝트"는 아래에서 거절한다.
  if (ref === hubRef().ref && !rebuild) throw new Error('운영 프로젝트에는 되살리지 않습니다(hub-ref.json 이 가리키는 프로젝트입니다 — 사라진 허브를 새 프로젝트에 다시 세우는 중이면 --rebuild)');
  const bundle = openBundle(fs.readFileSync(file), keyB64);
  if (ref === bundle.ref) throw new Error('운영 프로젝트에는 되살리지 않습니다(이 백업을 뜬 프로젝트입니다)');
  const chk = checkBundle(bundle);
  if (!chk.ok) throw new Error(`백업 파일이 스스로 맞지 않아 되살리지 않습니다: ${chk.problems[0]}`);
  const order = restoreOrder(bundle);
  log(`되살릴 곳: ${ref} · 백업을 뜬 때: ${bundle.takenAt}`);
  for (const k of order) log(`  ${k.padEnd(28)} ${bundle.tables[k].count}줄`);
  log(`  파일 ${bundle.files.length}개(올리기) · storage.buckets · storage.objects 표의 줄은 넣지 않습니다`);
  if (!yes) { log('계획만 보였습니다. 실제로 되살리려면 --yes 를 붙입니다.'); return { planned: true, ok: true, problems: [] }; }

  const q = (query) => callRef(ref, 'POST', '/database/query', { query }, patEnv);
  const [t] = await q("select (select count(*) from public.profiles)::int as profiles, (select count(*) from auth.users)::int as users, current_setting('TimeZone') as tz");
  if (t.profiles > 0 || t.users > 0) throw new Error('되살릴 프로젝트가 비어 있지 않습니다(public.profiles 또는 auth.users 에 줄이 있습니다)');
  let serviceKey = null;
  if (bundle.files.length) {
    serviceKey = serviceKeyEnv ? loadEnv().env[serviceKeyEnv] : null;
    if (!serviceKey) throw new Error('파일을 올릴 열쇠가 없습니다 — --service-key-env <되살릴 프로젝트의 service role 열쇠 이름> 을 줍니다');
  }
  await q(buildRestoreSql(bundle)); // 트랜잭션 하나: 실패하면 아무것도 남지 않는다
  log('표를 채웠습니다');
  for (const f of bundle.files) {
    const url = `https://${ref}.supabase.co/storage/v1/object/${encodeURIComponent(f.bucket)}/${String(f.name).split('/').map(encodeURIComponent).join('/')}`;
    const r = await fetch(url, { method: 'POST', headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': f.contentType || 'application/octet-stream' }, body: Buffer.from(f.b64, 'base64') });
    if (!r.ok) throw new Error(`파일을 올리지 못했습니다(${f.bucket} 버킷) → ${r.status}`);
  }
  if (bundle.files.length) log(`파일 ${bundle.files.length}개를 올렸습니다`);
  // 되살린 것을 다시 읽어 지문을 견준다(시간대가 다르면 timestamptz 글이 달라지므로 그때는 견줄 수 없다고 알린다).
  const problems = [];
  if (t.tz !== bundle.timezone) problems.push(`시간대가 달라 지문을 견줄 수 없습니다(백업 ${bundle.timezone} · 되살린 곳 ${t.tz})`);
  else for (const k of order) {
    const [d] = await q(buildDumpSql(k));
    const got = typeof d.rows === 'string' ? JSON.parse(d.rows) : d.rows;
    if (got.length !== bundle.tables[k].count || rowsDigest(got) !== bundle.tables[k].digest) problems.push(`${k}: 백업과 다릅니다(백업 ${bundle.tables[k].count}줄 · 되살린 것 ${got.length}줄)`);
  }
  return { planned: false, ok: problems.length === 0, problems };
}

// ---------- 명령줄 ----------

async function main() {
  if (process.stdout.reconfigure) try { process.stdout.reconfigure({ encoding: 'utf8' }); } catch { /* 옛 콘솔 */ }
  const args = process.argv.slice(2);
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
  const cmd = args[0];
  if (cmd !== 'local' && cmd !== 'to-project') {
    console.log('사용: node server/ops/restore.mjs local --file <백업> --pg-bin <폴더>\n      node server/ops/restore.mjs to-project --file <백업> --ref <되살릴 프로젝트 번호> [--service-key-env <이름>] [--rebuild] [--yes]');
    process.exit(2);
  }
  const file = opt('--file');
  if (!file || !fs.existsSync(file)) throw new Error('--file <백업 파일> 이 필요합니다(파일이 없습니다)');
  const { env, file: envFile } = loadEnv();
  const keyB64 = loadKey({ env, keyEnv: opt('--key-env') || undefined, keyFile: opt('--key-b64-file'), envFile });
  if (cmd === 'local') {
    const pgBin = opt('--pg-bin');
    if (!pgBin) throw new Error('--pg-bin <PostgreSQL bin 폴더> 가 필요합니다');
    const r = await localRestoreTest({ file, pgBin, keyB64, workDir: opt('--work-dir') || undefined });
    for (const [k, v] of Object.entries(r.perTable)) console.log(`  ${k.padEnd(28)} ${String(v.count).padStart(6)}줄  ${v.match ? '같음' : '다름'}`);
    console.log(r.ok ? `복원 시험(겹 2) 통과 — 표 ${r.tables}개 · 줄 ${r.rows}개가 백업과 같습니다` : `복원 시험(겹 2) 실패\n  ${r.problems.join('\n  ')}`);
    if (!r.ok) process.exit(1);
    return;
  }
  const r = await restoreToProject({ file, keyB64, ref: opt('--ref'), yes: args.includes('--yes'), serviceKeyEnv: opt('--service-key-env'), patEnv: opt('--pat-env'), rebuild: args.includes('--rebuild') });
  if (r.planned) return;
  console.log(r.ok ? '되살리기(겹 3) 끝 — 되살린 줄이 백업과 같습니다' : `되살리기(겹 3)는 했지만 다른 곳이 있습니다\n  ${r.problems.join('\n  ')}`);
  if (!r.ok) process.exit(1);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e.message); process.exit(1); });
