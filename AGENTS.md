---
id: iris:ltqwdrg0
type: project
code: P08
status_scheme: task5
lifecycle: active
tags:
- {kind: 소프트웨어/산출물 종류, value: Web}
created: '2026-11-06'
---
# P08-아이리스 허브(IRIS Hub) 〖Web〗

아이리스 제품들이 함께 쓰는 공용 서버(우체국) — 지금은 IRIS Cowork의 계정·친구 관계·종단간 암호문 중계와 의견함을 맡고, 앞으로 기기 등록·팀 구성원·푸시 전달을 더한다. 작업 내용은 받지 않는다. **IRIS 공용 DB(Supabase `bgintjgktcajltvmtpia`)의 표·RLS 정의와 운영 절차의 정본이 이 폴더다**(2026-11-13 IRIS Cowork P03 `hub\server\`에서 옮겨 옴 — 그 전 이력은 IRIS Cowork 저장소 커밋 기록).

- 구조: `server\`(`migrations\` 표·RLS·함수 · `deploy.mjs` 배포 · `ops\` 한도 점검·의견 읽기 · `운영.md` · `처리방침.md` 정본 · 셋업 `README.md` · `hub-ref.json`) · `scripts\`(`verify-rls.mjs` 실제 허브 검사 · `sql.mjs` · `lib\admin.mjs`) · `hub.json`(클라이언트가 붙을 주소·anon 열쇠의 정본) · `test\`(네트워크 없는 구조 시험) · `.github\`(keepalive).
- 검사 두 가지: `npm test`(구조) · `npm run verify:rls`(RLS·속도 제한·Storage·연락처·의견함 정책을 실제 허브에 대고 확인 — 살아 있는 허브와 운영자 열쇠가 필요하며 코드만 읽어서는 대체할 수 없다). 정책·함수를 바꾸면 `verify:rls`를 다시 통과시키고, IRIS Cowork(P03)의 `npm test`·`npm run verify:e2e`도 다시 돌린다(IRIS Cowork 무회귀).
- 쓰는 쪽(함수 인자·값 목록을 바꾸면 같은 턴에 함께 고침): IRIS Cowork P03 `hub\client\`(연결 라이브러리 — 모듈 zip에 실려 나가므로 IRIS Cowork 저장소에 둔다) · 홈페이지 P07 `site\feedback.js` · 창 P01 `daemon\feedback.mjs`.
- **새 판 · 공지 확인(`0006_checkin`):** IRIS 창이 하루 한 번 `check_in()` 으로 무작위 설치 번호와 판 번호만 보낸다 — **대화에 관한 것(내용 · 횟수 · 있었는지) · 접속지 주소 원본 · 이메일 · 이름은 받지 않으며 그런 칸을 만들지 않는다**(`installs_daily` 는 설치 번호 · 날짜 · 판 둘 · 구분 다섯 칸뿐 — 받은 시각도 적지 않는다, `npm test` · `verify:rls` 가 대조. 막이에 걸려도 오류 없이 공지는 돌려준다). `check_in` · `forget_install` 의 인자와 공지의 계약(`signed` 의 키 순서 · `sig`)을 바꾸면 창 P01 을 같은 차례에 고친다. **공지 올리기(`npm run ops:notice -- new … --yes`)는 모든 사용자에게 나가는 일이라 건마다 운영자가 글을 정하고 승인한 뒤에만 한다**(에이전트가 스스로 `--yes` 를 붙이지 않는다). 절차 = `server\운영.md` ②-2.
- **관리 화면(`0007_admin` · `server\ops\admin.mjs`, 2026-11-30):** 홈페이지 P07 `/admin` 이 `admin_dashboard()` 하나로 수를 읽는다(관리자 명단에 있는 계정만). **누가 관리자인지(이메일)를 이 저장소의 코드 · 문서 · 커밋 글 · 기록에 적지 않는다** — 명단에는 계정 번호만 있고, 넣고 빼기는 `ops:admin` 에 이메일을 명령줄로 준다. **`admin_dashboard()` 가 돌려주는 것은 수와 날짜뿐이다** — 이메일 · 이름 · 의견 글 · 메시지 · 설치 번호 같은 내용을 더하지 않는다(`npm test` · `verify:rls` 가 대조. 내용을 싣게 되면 그 전에 2단계 인증부터 건다). 돌려주는 묶음의 칸 이름을 바꾸면 홈페이지 `site\admin.js` 와 운영자 PC 의 요약 도구(D09 `_admin-dashboard\build.py`)를 같은 차례에 고친다. 절차 = `server\운영.md` ②-3.
- **협업 편지(`0008_cowork`, 2026-12-11):** `messages` 의 편지 종류가 글 `text` · 파일 `file` · 협업 `cowork` 셋이 됐다(협업 = IRIS Cowork 의 Agent Cowork — 각자의 아이리스끼리 주고받는 편지. 내용은 다른 편지와 똑같이 암호문이고 파일 자리는 비어 있어야 한다). 서버가 아는 것은 "종류"뿐이며 처리방침에 한 줄 적었다. **허브 판(`meta.schema_version`)이 2 로 올랐다** — 판 1 까지만 아는 옛 모듈(0.4.x)은 "판이 맞지 않는다"고 알리고 멈춘다(협업 줄을 모르는 종류로 받아 "받았다"고 표시해 버리지 않게 일부러 올렸다). 허브 판을 또 올리면 IRIS Cowork `module\module.json` 의 `hub` 범위와 새 판 내기를 같은 날 맞춘다. 꺼 둔 사람에게 온 오래된 협업 줄을 허브가 지우는 장치는 만들지 않았다(기한은 받는 쪽 모듈이 본다 — 필요해지면 다음 순번 파일로). `hub.json` 의 `schema` 는 그 파일 자체의 모양 번호라 1 그대로다.
- **백업(`server\ops\backup.mjs` · `restore.mjs`, 2026-11-30):** 무료 요금제에는 자동 백업이 없어 운영자 PC 가 하루 한 번 받아 잠가 둔다(절차 = `server\운영.md` ④, 되살리기 = `server\복구절차.md`). 받는 길은 Management API 의 **읽기뿐**이다 — 백업 도구에 운영 DB 로 쓰는 코드를 넣지 않는다. `public` 의 표는 스스로 다 받으므로 새 마이그레이션을 더해도 도구를 고칠 필요가 없다(받지 않을 표를 만들 때만 고친다). 되살리는 `to-project` 는 운영 프로젝트 번호를 거절한다 — 그 막이를 빼지 않는다. **보관 90일은 처리방침 「백업」 절(이 저장소 `server\처리방침.md` · 홈페이지 P07)과 같은 값**이라 바꾸려면 세 곳을 함께 고친다. 백업 파일 · 열쇠 · 풀어 낸 내용을 이 저장소(공개)에 넣지 않는다. 묶음의 모양(`iris-hub-backup/1`)을 바꾸면 옛 파일이 열리는지 시험을 더한다. `npm test` 의 넣어 보기 통합 시험 둘은 PostgreSQL 실행 파일이 있을 때만 돈다(환경 변수 `IRIS_HUB_PG_BIN` = bin 폴더 — 없으면 건너뜀으로 나온다). 백업 도구를 고쳤으면 그 변수를 주고 돌려 건너뜀 0 을 확인한다.
- `hub.json`을 바꾸는 것은 `npm run deploy:hub`뿐이다. 이 명령이 옆 폴더의 IRIS Cowork 저장소 `module\hub.json`도 같은 내용으로 맞춘다(폴더 번호가 아니라 패키지 이름 `iris-cowork`로 찾는다 — 후보가 둘 이상이면 아무것도 쓰지 않고 멈추며 `--cowork <폴더>`로 정해 준다. 두 파일이 같은지는 `npm test`가 본다).
- **IRIS Cowork가 이 저장소를 링크한다:** IRIS Cowork README·처리방침 안내 한 장(`hub\server\처리방침.md` 자리)이 이 저장소의 주소·`server/처리방침.md` 를 가리킨다 — 저장소 이름·그 파일 경로를 바꾸면 IRIS Cowork 쪽을 같은 차례에 고친다(첫 공개 때는 이 저장소를 먼저 올린 뒤 IRIS Cowork를 올렸다, 2026-11-13).
- keepalive(무료 Supabase 7일 정지 방지)는 이 저장소와 IRIS Cowork 저장소 양쪽에 있다. 이 저장소의 손 실행은 2026-11-13 성공했다. **예약 실행(3일마다)이 실제로 도는 것을 확인한 뒤에** IRIS Cowork 쪽을 지울지 정한다 — 그 전에는 지우지 않는다.
- 공개: MIT, 공개 저장소 `https://github.com/Feynman520/d09-p08-iris-hub`(public·`.stack=A`·remote `git@gh-A:`·기본 브랜치 main — 2026-11-13 22:52 만들기·첫 푸시, keepalive 손 실행 성공 확인). 릴리스·태그는 없다(서버 프로그램이 아니라 Supabase 에 올리는 정의). `service role key`는 어디에도 넣지 않는다.
- 구상 정본 = D09 `확장계획-아이리스(IRIS Expansion Plan)-2026-11-06.md` 5절(통합 허브). IRIS Cowork 설계 조각 2·9(허브·운영)의 원문은 P03 `docs\설계.md`.

<!-- 상위(루트/R07/D09) AGENTS.md 규칙 재서술 금지 -->
