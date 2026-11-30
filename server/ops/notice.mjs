// IRIS Hub · © 2026 Sejun Ham (함세준) · MIT · https://feynman520.github.io/card/#home
// 공지(0006_checkin 의 notices) 올리기 · 보기 · 내리기 — 운영자 전용. 공지는 모든 사용자의 IRIS 창에 나가는 글이므로
// 건마다 운영자가 글을 정하고 승인한 뒤에만 올린다(에이전트가 스스로 --yes 를 붙이지 않는다).
//   node server/ops/notice.mjs preview <공지.json>            올리지 않고 검사 + 화면에 뜰 모습만(DB 에 닿지 않음)
//   node server/ops/notice.mjs new --file <공지.json>         검사 → 띠로 보일 모습 → 여기서 멈춤
//   node server/ops/notice.mjs new --file <공지.json> --yes   위와 같이 본 뒤 번호를 만들고 서명해 올린다
//   node server/ops/notice.mjs new --file <공지.json> --test  source='test' 로(시험 호출에만 보이는 공지). --yes 와 함께 쓴다
//   node server/ops/notice.mjs list [--all]                    지금 떠 있는 · 예정 · 끝난 공지
//   node server/ops/notice.mjs end <번호>                      오늘(서울 날짜)까지만 내보내고 끝낸다
//   node server/ops/notice.mjs end <번호> --now                지금부터 내보내지 않는다(예정 공지 취소도 이것)
//   --json                                                     사람용 글 대신 JSON(list · new)
// 공지 파일 = { "kind", "title", "body", "link", "starts", "ends", "below" } 를 적은 UTF-8 JSON(한글을 명령 인자로 넘기면
// 윈도 셸에서 깨지므로 파일로 받는다). 계약 · 길이 · 기간 규칙 = server/ops/lib/notice.mjs.
// 서명: 환경 변수 IRIS_SIGNING_KEY(IRIS 공식 서명 개인 열쇠 파일의 경로)로 읽어, 옆 폴더 IRIS 창 저장소의
// daemon/modsign.mjs 가 내보내는 signManifest 로 서명한다(창이 확인하는 것과 같은 코드). 열쇠의 내용은 서명 함수로만 가고 어디에도 찍지 않는다.
// 이 파일은 import 만으로는 아무 일도 하지 않는다. DB 는 Management API(PAT)로만 읽고 쓴다(feedback.mjs 와 같은 길).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runSql } from '../deploy.mjs';
import { ID_RE, MAX_LIVE, makeNoticeId, noticeState, parseSigned, renderBand, signedText, todayKst, validateNotice } from './lib/notice.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
const TODAY_SQL = `(now() at time zone 'Asia/Seoul')::date`;

/** 운영자가 고칠 수 있는 잘못(인자 · 파일 · 환경 변수). 종료 코드 2. */
export class UsageError extends Error {}

/** 옆 폴더(형제)에서 IRIS 창 저장소들의 daemon/modsign.mjs 를 모두 찾는다. 폴더 이름이 아니라 패키지 이름(iris-face)으로 찾는다. */
export function faceModsignPaths(base = path.resolve(root, '..')) {
  let names = [];
  try { names = fs.readdirSync(base); } catch { return []; }
  const found = [];
  for (const n of names.sort()) {
    const dir = path.join(base, n);
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      const p = path.join(dir, 'daemon', 'modsign.mjs');
      if (pkg.name === 'iris-face' && fs.existsSync(p)) found.push(p);
    } catch { /* 저장소가 아니거나 package.json 이 없는 폴더 */ }
  }
  return found;
}

/** 서명 모듈의 자리: IRIS_FACE_DIR 이 먼저, 없으면 옆 폴더에서 하나. 못 찾거나 둘 이상이면 무엇을 주면 되는지 알리고 멈춘다. */
export function faceModsignPath({ base = path.resolve(root, '..'), env = process.env } = {}) {
  if (env.IRIS_FACE_DIR) {
    const p = path.join(path.resolve(env.IRIS_FACE_DIR), 'daemon', 'modsign.mjs');
    if (!fs.existsSync(p)) throw new UsageError(`IRIS_FACE_DIR 에 daemon/modsign.mjs 가 없습니다 — IRIS 창 저장소의 폴더를 주세요`);
    return p;
  }
  const found = faceModsignPaths(base);
  if (found.length === 1) return found[0];
  if (!found.length) throw new UsageError('옆 폴더에서 IRIS 창 저장소(패키지 이름 iris-face)를 찾지 못했습니다 — 환경 변수 IRIS_FACE_DIR 에 그 저장소의 폴더를 주세요');
  throw new UsageError(`옆 폴더에 IRIS 창 저장소가 둘 이상입니다 — 환경 변수 IRIS_FACE_DIR 로 하나를 정해 주세요:\n  ${found.map((p) => path.dirname(path.dirname(p))).join('\n  ')}`);
}

/** 서명 개인 열쇠 파일의 자리. 환경 변수로만 받는다(이 저장소의 코드에 PC 경로를 적지 않는다). */
export function signingKeyPath(env = process.env) {
  const p = env.IRIS_SIGNING_KEY;
  if (!p) throw new UsageError('환경 변수 IRIS_SIGNING_KEY 가 없습니다 — IRIS 공식 서명 개인 열쇠 파일의 경로를 그 변수에 준 뒤 다시 실행하세요');
  if (!fs.existsSync(p)) throw new UsageError('IRIS_SIGNING_KEY 가 가리키는 파일이 없습니다 — 경로를 확인하세요');
  return p;
}

/** 공지 파일(UTF-8 JSON, BOM 허용)을 읽는다. */
export function readNoticeFile(file) {
  if (!file) throw new UsageError('공지 파일이 없습니다 — new --file <공지.json> 또는 preview <공지.json>');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { throw new UsageError(`공지 파일을 읽지 못했습니다: ${file}`); }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  try { return JSON.parse(text); } catch (e) { throw new UsageError(`공지 파일이 JSON 이 아닙니다: ${e.message}`); }
}

/**
 * 글을 서명하고, 올리기 전에 IRIS 창이 쓰는 공식 공개 열쇠로 스스로 확인한다(창이 버릴 공지를 올리지 않게).
 * modsign = IRIS 창 저장소 daemon/modsign.mjs 가 내보내는 것, privatePem 은 서명 함수로만 간다.
 */
export function signAndCheck(text, privatePem, modsign, keys = modsign.OFFICIAL_PUBLIC_KEYS) {
  const sig = modsign.signManifest(text, privatePem);
  const chk = modsign.verifyManifest(text, sig, keys);
  if (!chk.ok) throw new UsageError('서명이 IRIS 공식 공개 열쇠로 확인되지 않습니다 — IRIS_SIGNING_KEY 가 공식 서명 열쇠가 맞는지 확인하세요(올리지 않았습니다)');
  if (chk.revoked) throw new UsageError('폐기된 열쇠로 서명됐습니다 — 새 서명 열쇠를 쓰세요(올리지 않았습니다)');
  return { sig, keyId: chk.keyId };
}

function checked(input, today) {
  const v = validateNotice(input, { today });
  if (!v.ok) throw new UsageError(`공지를 올릴 수 없습니다:\n${v.errors.map((e) => `  - ${e}`).join('\n')}`);
  return v.notice;
}

async function cmdPreview({ file }) {
  const today = todayKst();
  const notice = checked(readNoticeFile(file), today);
  console.log('검사 통과 — IRIS 창에 띠로 보일 모습(올리지 않았습니다, DB 에 닿지 않았습니다):\n');
  console.log(renderBand(notice, { today }));
}

async function cmdNew({ file, yes, test, json }) {
  const source = test ? 'test' : 'app';
  // --yes 면 DB 에 닿기 전에 서명에 필요한 것부터 본다(없으면 여기서 멈춘다).
  let keyPath = null, modsignPath = null;
  if (yes) { keyPath = signingKeyPath(); modsignPath = faceModsignPath(); }
  const input = readNoticeFile(file);
  let notice = checked(input, todayKst());
  const [c] = await runSql(`select ${TODAY_SQL}::text as today,
    count(*) filter (where ${TODAY_SQL} between starts and ends)::int as live,
    count(*) filter (where starts <= ${lit(notice.ends)}::date and ends >= ${lit(notice.starts)}::date and ends >= ${TODAY_SQL})::int as overlap
    from public.notices where source = ${lit(source)}`);
  notice = checked(input, c.today); // 날짜 판정은 서버의 서울 날짜로 한 번 더
  if (c.live >= MAX_LIVE) throw new UsageError(`지금 떠 있는 공지가 이미 ${c.live}건입니다(한 번에 ${MAX_LIVE}건까지만 나갑니다) — 먼저 하나를 끝내세요: end <번호>`);
  console.log(`IRIS 창에 띠로 보일 모습${test ? ' (시험 공지 — 시험 호출에만 보입니다)' : ''}:\n`);
  console.log(renderBand(notice, { today: c.today }));
  console.log(`\n  지금 떠 있는 공지 ${c.live}건 · 이 기간과 겹치는 공지 ${c.overlap}건(한 번에 ${MAX_LIVE}건까지 — 중요 먼저, 그다음 최신순)`);
  if (!yes) {
    console.log('\n아직 올리지 않았습니다. 이 공지는 모든 사용자의 IRIS 창에 나갑니다 — 운영자가 글을 확인한 뒤, 올리려면 같은 명령에 --yes 를 붙이세요.');
    return;
  }
  const modsign = await import(pathToFileURL(modsignPath).href);
  const id = makeNoticeId();
  const signed = signedText({ id, ...notice });
  const { sig, keyId } = signAndCheck(signed, fs.readFileSync(keyPath, 'utf8'), modsign); // 열쇠의 내용은 서명 함수로만 간다
  const r = await runSql(`insert into public.notices(id, signed, sig, kind, below, starts, ends, source)
    values (${lit(id)}, ${lit(signed)}, ${lit(sig)}, ${lit(notice.kind)}, ${lit(notice.below)}, ${lit(notice.starts)}::date, ${lit(notice.ends)}::date, ${lit(source)})
    returning id, starts::text as starts, ends::text as ends, source`);
  if (json) return console.log(JSON.stringify({ ...r[0], keyId }, null, 2));
  console.log(`\n올렸습니다: ${r[0].id} (${r[0].starts} ~ ${r[0].ends}${source === 'test' ? ' · 시험' : ''} · 서명 열쇠 ${keyId})`);
  console.log(`내리려면: node server/ops/notice.mjs end ${r[0].id}`);
}

async function cmdList({ all, json }) {
  const rows = await runSql(`select id, kind, coalesce(below, '') as below, starts::text as starts, ends::text as ends, source,
    created_at, signed, ${TODAY_SQL}::text as today from public.notices order by starts desc, created_at desc limit 300`);
  const today = rows[0]?.today || todayKst();
  const groups = { live: [], upcoming: [], ended: [] };
  for (const n of rows) groups[noticeState(n, today)].push(n);
  if (json) return console.log(JSON.stringify({ today, ...groups }, null, 2));
  const line = (n) => {
    const s = parseSigned(n.signed);
    return `  ${n.id}  ${n.starts} ~ ${n.ends}  [${n.kind === 'important' ? '중요' : '알림'}]${n.source === 'test' ? '[시험]' : ''}${n.below ? ` (${n.below} 보다 낮은 판만)` : ''}  ${s ? s.title : '(서명된 글을 읽지 못함)'}`;
  };
  console.log(`공지 (오늘 ${today}, 서울 날짜)`);
  console.log(`지금 떠 있는 공지 ${groups.live.length}건`); groups.live.forEach((n) => console.log(line(n)));
  console.log(`예정 ${groups.upcoming.length}건`); groups.upcoming.forEach((n) => console.log(line(n)));
  const ended = all ? groups.ended : groups.ended.slice(0, 10);
  console.log(`끝난 공지 ${groups.ended.length}건${!all && groups.ended.length > ended.length ? ` (최근 ${ended.length}건만 — 전부는 --all)` : ''}`); ended.forEach((n) => console.log(line(n)));
}

async function cmdEnd({ id, now }) {
  if (!ID_RE.test(id || '')) throw new UsageError('사용: end <번호> [--now] — 번호 모양 N-YYYYMMDD-xxxxxx');
  const found = await runSql(`select id, starts::text as starts, ends::text as ends, ${TODAY_SQL}::text as today from public.notices where id = ${lit(id)}`);
  if (!found.length) throw new UsageError(`${id} 없음`);
  const n = found[0];
  const state = noticeState(n, n.today);
  if (state === 'ended') return console.log(`${id} 는 이미 끝난 공지입니다(${n.ends} 까지).`);
  if (now) {
    // 줄은 지우지 않고(기록으로 남김) 기간을 어제까지로 당긴다. 표의 check(ends >= starts) 때문에 시작일도 함께 당길 수 있다.
    const r = await runSql(`update public.notices set starts = least(starts, ${TODAY_SQL} - 1), ends = ${TODAY_SQL} - 1 where id = ${lit(id)} returning id, ends::text as ends`);
    console.log(`${r[0].id} → 지금부터 내보내지 않습니다(끝나는 날을 ${r[0].ends} 로 고침).`);
    console.log('이미 이 공지를 받아 간 IRIS 창에서 언제 사라지는지는 창의 동작에 달려 있습니다(서명된 글 안의 끝나는 날은 바뀌지 않습니다).');
    return;
  }
  if (state === 'upcoming') return console.log(`${id} 는 아직 시작 전(${n.starts} 부터)입니다 — 취소하려면 --now 를 붙이세요.`);
  if (n.ends === n.today) return console.log(`${id} 는 이미 오늘(${n.today})까지입니다 — 지금 바로 내리려면 --now 를 붙이세요.`);
  const r = await runSql(`update public.notices set ends = ${TODAY_SQL} where id = ${lit(id)} and starts <= ${TODAY_SQL} returning id, ends::text as ends`);
  if (!r.length) throw new Error(`${id} 를 고치지 못했습니다`);
  console.log(`${r[0].id} → 오늘(${r[0].ends}, 서울 날짜)까지만 내보냅니다. 지금 바로 내리려면 --now 를 붙이세요.`);
}

async function main() {
  if (process.stdout.reconfigure) try { process.stdout.reconfigure({ encoding: 'utf8' }); } catch {}
  const args = process.argv.slice(2);
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
  const has = (k) => args.includes(k);
  const pos = args.filter((x, i) => !x.startsWith('--') && args[i - 1] !== '--file');
  const [cmd, a1] = pos;
  if (cmd === 'preview') return cmdPreview({ file: a1 || opt('--file') });
  if (cmd === 'new') return cmdNew({ file: opt('--file') || a1, yes: has('--yes'), test: has('--test'), json: has('--json') });
  if (cmd === 'list') return cmdList({ all: has('--all'), json: has('--json') });
  if (cmd === 'end') return cmdEnd({ id: a1, now: has('--now') });
  throw new UsageError('사용: notice.mjs <preview <파일> | new --file <파일> [--yes] [--test] | list [--all] | end <번호> [--now]>');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exit(e instanceof UsageError ? 2 : 1); });
}
