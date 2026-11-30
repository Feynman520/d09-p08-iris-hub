// IRIS Hub · © 2026 Sejun Ham (함세준) · MIT · https://feynman520.github.io/card/#home
// 주간 설치 숫자(0006_checkin) 읽기 — 성장 장부에 옮길 숫자를 꺼낸다. 읽기만 하며 source='app' 만 센다.
//   node server/ops/installs.mjs                       지난주(월 ~ 일, 서울 날짜)
//   node server/ops/installs.mjs --week 2026-12-07     그 주(월요일 날짜로 준다)
//   --exclude <파일>                                   셈에서 뺄 설치 번호 목록(개발용 PC — 한 줄에 하나, # 뒤는 설명)
//   --json                                             사람용 글 대신 JSON(숫자 + 계산식)
//   --no-sql                                           계산식(SQL)을 출력에 싣지 않는다
// 나오는 것: (1) 주간 활성 설치 (2) 새로 관측된 설치 (3) 그 가운데 7일 안에 다른 날 다시 켠 비율
//            (4) 4주 전 주에 처음 관측된 설치가 이번 주에도 켠 비율 (5) 활성 설치의 한 주 평균 켠 일수 (6) 판별 설치 수.
// 숫자는 SQL 한 벌(server/ops/lib/installs.mjs 의 buildInstallsSql)로 계산하고, 그 SQL 을 출력에 함께 싣는다.
// 설치 번호는 PC 한 대의 한 번 설치를 뜻한다(사람 수가 아니다). 대화에 관한 값은 서버에 없으므로 여기에도 없다.
// Management API(PAT)로만 읽으며 열쇠는 secrets .env 에서만 읽는다.
import fs from 'node:fs';
import { runSql } from '../deploy.mjs';
import { buildInstallsSql, formatInstalls, parseExcludeList, weekRange } from './lib/installs.mjs';

if (process.stdout.reconfigure) try { process.stdout.reconfigure({ encoding: 'utf8' }); } catch {}
const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };

async function main() {
  const { start } = weekRange(opt('--week'));
  let exclude = [];
  const exFile = opt('--exclude');
  if (exFile) {
    let text;
    try { text = fs.readFileSync(exFile, 'utf8'); } catch { throw new Error(`제외 목록 파일을 읽지 못했습니다: ${exFile}`); }
    exclude = parseExcludeList(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  }
  const sql = buildInstallsSql({ start, exclude });
  const rows = await runSql(sql);
  if (!rows?.length) throw new Error('숫자를 읽지 못했습니다(빈 결과)');
  const row = rows[0];
  // 출력에 싣는 계산식에서는 제외한 설치 번호를 가린다(장부 · 보고에 그대로 옮겨도 번호가 따라가지 않게).
  const shown = sql.replace(/'[0-9a-f]{8}-[0-9a-f-]{27}'/g, "'(제외한 설치 번호)'");
  if (args.includes('--json')) return console.log(JSON.stringify({ ...row, sql: shown }, null, 2));
  console.log(formatInstalls(row));
  if (!args.includes('--no-sql')) console.log(`\n계산식(SQL)\n${shown}`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
