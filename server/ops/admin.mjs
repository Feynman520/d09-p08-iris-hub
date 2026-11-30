// IRIS Hub · © 2026 Sejun Ham (함세준) · MIT · https://feynman520.github.io/card/#home
// 관리자 화면(홈페이지 /admin · 0007_admin)의 운영 도구 — 관리자 명단과 운영자 PC 의 요약 올리기.
//   node server/ops/admin.mjs list                          관리자 명단(이메일은 가려서 보인다)
//   node server/ops/admin.mjs add --email <이메일> [--yes]    그 계정을 관리자로(--yes 없이는 무엇을 할지만 보인다)
//   node server/ops/admin.mjs remove --email <이메일> [--yes]
//   node server/ops/admin.mjs push --kind <laptop|ledger> --file <요약.json>   요약 한 건을 올린다(있으면 바꾼다)
// 이메일은 명령줄로만 받는다 — 이 저장소(공개)의 코드 · 문서 · 기록에 적지 않는다. 화면에는 가려서 찍는다.
// 요약에는 수와 상태만 싣는다. 이메일 · 열쇠 모양이 보이면 올리지 않는다(lib/admin.mjs findSensitive).
// Management API(PAT)로만 부르며 열쇠는 secrets .env 에서만 읽는다. 관리자 명단을 바꾸는 것은 운영자가 정한 때에만 한다.
import fs from 'node:fs';
import { runSql } from '../deploy.mjs';
import { LIST_SQL, buildAddSql, buildPushSql, buildRemoveSql, cleanEmail, maskEmail } from './lib/admin.mjs';

if (process.stdout.reconfigure) try { process.stdout.reconfigure({ encoding: 'utf8' }); } catch { /* 옛 콘솔 */ }
const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const yes = args.includes('--yes');

async function main() {
  const cmd = args[0];
  if (cmd === 'list') {
    const rows = await runSql(LIST_SQL);
    if (!rows.length) return console.log('관리자가 없습니다');
    for (const r of rows) console.log(`${maskEmail(r.email)}  (넣은 날 ${String(r.added_at).slice(0, 10)})`);
    return;
  }
  if (cmd === 'add' || cmd === 'remove') {
    const email = cleanEmail(opt('--email'));
    if (!yes) return console.log(`${maskEmail(email)} 계정을 관리자 명단${cmd === 'add' ? '에 넣습니다' : '에서 뺍니다'}. 실제로 하려면 --yes 를 붙입니다.`);
    const [r] = await runSql(cmd === 'add' ? buildAddSql(email) : buildRemoveSql(email));
    if (cmd === 'add') {
      if (!r.accounts) throw new Error(`${maskEmail(email)} 계정이 허브에 없습니다 — 먼저 그 이메일로 한 번 로그인(가입)해야 합니다`);
      console.log(r.added ? `${maskEmail(email)} 을 관리자로 넣었습니다` : `${maskEmail(email)} 은 이미 관리자입니다`);
    } else console.log(r.removed ? `${maskEmail(email)} 을 관리자 명단에서 뺐습니다` : `${maskEmail(email)} 은 관리자 명단에 없습니다`);
    return;
  }
  if (cmd === 'push') {
    const file = opt('--file');
    if (!file || !fs.existsSync(file)) throw new Error('--file <요약.json> 이 필요합니다(파일이 없습니다)');
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    let body;
    try { body = JSON.parse(text); } catch { throw new Error('요약 파일이 JSON 이 아닙니다'); }
    const [r] = await runSql(buildPushSql(opt('--kind'), body));
    console.log(`요약을 올렸습니다: ${r.kind} (${r.bytes}바이트)`);
    return;
  }
  console.log('사용: node server/ops/admin.mjs <list | add --email <이메일> [--yes] | remove --email <이메일> [--yes] | push --kind <laptop|ledger> --file <요약.json>>');
  process.exitCode = 2;
}
main().catch((e) => { console.error(e.message); process.exit(1); });
