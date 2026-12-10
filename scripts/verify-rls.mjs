// IRIS Hub · © 2026 Sejun Ham (함세준) · MIT · https://feynman520.github.io/card/#home
// V3 verify-rls: 가짜 사용자 A·B·C 로 RLS·함수 경계를 확인한다. 정책을 바꿀 때마다 실행. 사용: npm run verify:rls
import { adminCreateUser, adminDeleteUser, adminSignIn, asUser, loadHub, serviceRoleKey } from './lib/admin.mjs';
import { addDays, makeNoticeId, signedText, todayKst } from '../server/ops/lib/notice.mjs';
let pass = 0, fail = 0;
const ok = (c, name, extra = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); };
const ts = Date.now(); const users = []; const objects = [];
const pk = (ch) => Buffer.alloc(32, ch).toString('base64'); // 44자 base64 (형식만)
const hub = loadHub();

// 검사가 올린 Storage 객체를 서비스 롤로 지운다(e2e-live.mjs 와 같은 길). 열쇠는 어디에도 찍지 않는다.
async function adminDeleteObjects(prefixes) {
  if (!prefixes.length) return 0;
  const key = serviceRoleKey();
  const r = await fetch(`${hub.url}/storage/v1/object/files`, {
    method: 'DELETE',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefixes }),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`storage delete → ${r.status} ${t.slice(0, 200)}`);
  return prefixes.length;
}

// 서비스 롤 REST(검사 확인·정리 전용). 열쇠는 어디에도 찍지 않는다.
let fbStart = null;
const ciInstalls = []; const ciNotices = []; // 0006 검사가 만든 시험 설치 번호 · 시험 공지(끝에 지운다)
const adminTest = []; // 0007 검사가 관리자 명단에 넣은 시험 사용자(끝에 뺀다)
async function svc(method, p, body) {
  const key = serviceRoleKey();
  const rr = await fetch(`${hub.url}${p}`, { method, headers: { apikey: key, Authorization: `Bearer ${key}`, Prefer: 'return=representation', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await rr.text();
  if (!rr.ok) throw new Error(`${method} ${p.split('?')[0]} → ${rr.status} ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : [];
}

try {
  // 만들자마자 정리 목록에 올린다 — 로그인(adminSignIn)이 실패해도 계정이 남지 않게.
  const mk = async (n) => {
    const email = `rls-${n}-${ts}@example.com`;
    const { id } = await adminCreateUser(email);
    const u = { id, email, n, token: null };
    users.push(u);
    const s = await adminSignIn(email);
    u.token = s.access_token;
    return u;
  };
  const A = await mk('a'), B = await mk('b'), C = await mk('c');
  const rpc = (u, fn, args) => asUser(u.token, 'POST', `/rest/v1/rpc/${fn}`, args || {});
  for (const u of [A, B, C]) { const r = await asUser(u.token, 'POST', '/rest/v1/profiles', { id: u.id, display_name: `User ${u.n}`, public_key: pk(u.n.charCodeAt(0)) }); ok(r.status === 201, `profiles insert self (${u.n})`); }
  let r = await asUser(A.token, 'POST', '/rest/v1/profiles', { id: B.id, display_name: 'x', public_key: pk(1) }); ok(r.status >= 400, 'profiles insert as other → rejected');
  r = await asUser(A.token, 'GET', `/rest/v1/profiles?id=eq.${B.id}`); ok(r.status === 200 && r.body.length === 0, 'profiles: stranger not visible (0 rows)');
  r = await asUser(A.token, 'POST', '/rest/v1/messages', { client_id: crypto.randomUUID(), sender: A.id, recipient: B.id, kind: 'text', body: 'x' }); ok(r.status >= 400, 'messages insert to non-contact → rejected');
  r = await rpc(A, 'create_invite'); ok(r.status === 200 && /^[A-HJ-NP-Z2-9]{8}$/.test(r.body), 'create_invite → 8 chars'); const code = r.body;
  r = await rpc(A, 'lookup_invite', { p_code: code }); ok(r.status === 200 && r.body.length === 0, 'lookup_invite: owner cannot look up own code');
  r = await rpc(B, 'lookup_invite', { p_code: code.toLowerCase() }); ok(r.status === 200 && r.body[0]?.display_name === 'User a' && r.body[0]?.public_key === pk(97), 'lookup_invite: B sees A name+key (case-insensitive)');
  r = await rpc(B, 'accept_invite', { p_code: code }); ok(r.status === 200 && r.body[0]?.status === 'pending', 'accept_invite → pending');
  r = await rpc(C, 'accept_invite', { p_code: code }); ok(r.status === 200 && r.body[0]?.status === 'invalid', 'accept_invite: used code rejected');
  // rate limit (0002): lookup_invite·accept_invite 는 합쳐서 분당 10회. C 를 이 검사 뒤로는 다른 초대 검사에 쓰지 않는다.
  for (let i = 0; i < 10; i++) await rpc(C, 'lookup_invite', { p_code: 'ZZZZZZZZ' });
  r = await rpc(C, 'lookup_invite', { p_code: 'ZZZZZZZZ' }); ok(r.status >= 400, 'lookup_invite: rate limited after 10+ attempts/min');
  r = await rpc(C, 'accept_invite', { p_code: 'ZZZZZZZZ' }); ok(r.status === 200 && r.body[0]?.status === 'rate_limited', 'accept_invite: rate limited');
  r = await asUser(A.token, 'GET', `/rest/v1/profiles?id=eq.${B.id}`); ok(r.status === 200 && r.body.length === 1, 'profiles: pending contact visible to owner');
  r = await asUser(B.token, 'POST', '/rest/v1/messages', { client_id: crypto.randomUUID(), sender: B.id, recipient: A.id, kind: 'text', body: 'x' }); ok(r.status >= 400, 'messages: pending contact cannot send');
  r = await rpc(B, 'respond_contact', { p_other: A.id, p_action: 'accept' }); ok(r.status >= 400, 'respond_contact: requester cannot self-accept');
  r = await rpc(A, 'respond_contact', { p_other: B.id, p_action: 'accept' }); ok(r.status === 200 && r.body === 'accepted', 'respond_contact: owner accepts');
  const cid = crypto.randomUUID();
  r = await asUser(A.token, 'POST', '/rest/v1/messages', { client_id: cid, sender: A.id, recipient: B.id, kind: 'text', body: 'ciphertext' }); ok(r.status === 201, 'messages: accepted contact can send');
  r = await asUser(A.token, 'POST', '/rest/v1/messages', { client_id: cid, sender: A.id, recipient: B.id, kind: 'text', body: 'ciphertext' }); ok(r.status === 409, 'messages: duplicate client_id → 409 (V7)');
  r = await asUser(A.token, 'POST', '/rest/v1/messages', { client_id: crypto.randomUUID(), sender: B.id, recipient: A.id, kind: 'text', body: 'x' }); ok(r.status >= 400, 'messages: cannot forge sender');
  r = await asUser(C.token, 'GET', `/rest/v1/messages?recipient=eq.${B.id}`); ok(r.status === 200 && r.body.length === 0, 'messages: third party sees 0 rows');
  r = await asUser(B.token, 'GET', `/rest/v1/messages?recipient=eq.${B.id}&delivered_at=is.null`); ok(r.status === 200 && r.body.length === 1, 'messages: recipient sees undelivered 1 row');
  const mid = r.body[0]?.id;
  r = await asUser(A.token, 'PATCH', `/rest/v1/messages?id=eq.${mid}`, { delivered_at: new Date().toISOString() }); ok(r.status >= 400 || (Array.isArray(r.body) && r.body.length === 0), 'messages: direct PATCH not allowed');
  r = await rpc(B, 'mark_delivered', { p_ids: [mid] }); ok(r.status === 200 && r.body === 1, 'mark_delivered → 1');
  r = await rpc(A, 'mark_delivered', { p_ids: [mid] }); ok(r.status === 200 && r.body === 0, 'mark_delivered by sender → 0');
  r = await asUser(C.token, 'GET', `/rest/v1/contacts`); ok(r.status === 200 && r.body.length === 0, 'contacts: third party 0 rows');
  r = await rpc(B, 'respond_contact', { p_other: A.id, p_action: 'block' }); ok(r.status === 200 && r.body === 'blocked', 'block');
  r = await rpc(A, 'respond_contact', { p_other: B.id, p_action: 'block' }); ok(r.status >= 400, 'respond_contact: block bypass by the blocked party rejected');
  r = await asUser(A.token, 'POST', '/rest/v1/messages', { client_id: crypto.randomUUID(), sender: A.id, recipient: B.id, kind: 'text', body: 'x' }); ok(r.status >= 400, 'messages: blocked → rejected');
  r = await rpc(A, 'respond_contact', { p_other: B.id, p_action: 'unblock' }); ok(r.status >= 400, 'unblock by the other side → rejected');
  r = await rpc(B, 'respond_contact', { p_other: A.id, p_action: 'unblock' }); ok(r.status === 200 && r.body === 'accepted', 'unblock by blocker → accepted');
  // file_path 소유 검사 (0002): 남의 폴더 지정, file 인데 file_path 없음, text 인데 file_path 있음 — 전부 거부
  r = await asUser(A.token, 'POST', '/rest/v1/messages', { client_id: crypto.randomUUID(), sender: A.id, recipient: B.id, kind: 'file', body: 'c', file_path: `${B.id}/${crypto.randomUUID()}` }); ok(r.status >= 400, 'messages: file_path in other user folder rejected');
  r = await asUser(A.token, 'POST', '/rest/v1/messages', { client_id: crypto.randomUUID(), sender: A.id, recipient: B.id, kind: 'file', body: 'c' }); ok(r.status >= 400, 'messages: file kind without file_path rejected (constraint)');
  r = await asUser(A.token, 'POST', '/rest/v1/messages', { client_id: crypto.randomUUID(), sender: A.id, recipient: B.id, kind: 'text', body: 'c', file_path: `${A.id}/${crypto.randomUUID()}` }); ok(r.status >= 400, 'messages: text kind with file_path rejected (constraint)');
  // 협업 편지(0008): 종류 cowork 는 글과 같이 파일 자리가 비어 있어야 하고, 받는 쪽은 "협업 편지는 빼고"·"협업 편지만"으로 가려 읽는다.
  const cwid = crypto.randomUUID();
  r = await asUser(A.token, 'POST', '/rest/v1/messages', { client_id: cwid, sender: A.id, recipient: B.id, kind: 'cowork', body: 'ciphertext' }); ok(r.status === 201, 'messages: cowork kind accepted', `status ${r.status}`);
  r = await asUser(A.token, 'POST', '/rest/v1/messages', { client_id: crypto.randomUUID(), sender: A.id, recipient: B.id, kind: 'cowork', body: 'c', file_path: `${A.id}/${crypto.randomUUID()}` }); ok(r.status >= 400, 'messages: cowork kind with file_path rejected (constraint)');
  r = await asUser(A.token, 'POST', '/rest/v1/messages', { client_id: crypto.randomUUID(), sender: A.id, recipient: B.id, kind: 'other', body: 'c' }); ok(r.status >= 400, 'messages: unknown kind rejected (constraint)');
  r = await asUser(B.token, 'GET', `/rest/v1/messages?recipient=eq.${B.id}&kind=neq.cowork&select=client_id,kind`); ok(r.status === 200 && Array.isArray(r.body) && r.body.every((m) => m.kind !== 'cowork') && !r.body.some((m) => m.client_id === cwid), 'messages: kind=neq.cowork leaves cowork rows out', `status ${r.status}`);
  r = await asUser(B.token, 'GET', `/rest/v1/messages?recipient=eq.${B.id}&kind=eq.cowork&select=client_id,kind`); ok(r.status === 200 && r.body.some((m) => m.client_id === cwid), 'messages: kind=eq.cowork returns the cowork row');
  r = await asUser(C.token, 'GET', `/rest/v1/messages?client_id=eq.${cwid}&select=client_id`); ok(r.status === 200 && r.body.length === 0, 'messages: third party cannot read a cowork row');
  // storage: A 가 자기 폴더에만 올릴 수 있고, B 는 메시지가 가리키는 파일만 읽는다
  const up = async (u, p) => { const rr = await fetch(`${hub.url}/storage/v1/object/files/${p}`, { method: 'POST', headers: { apikey: hub.anonKey, Authorization: `Bearer ${u.token}`, 'Content-Type': 'application/octet-stream' }, body: Buffer.from('blob') }); return rr.status; };
  const fid = crypto.randomUUID();
  objects.push(`${A.id}/${fid}`); // 올라갔든 아니든 정리 목록에 둔다(없는 객체 삭제는 조용히 지나간다)
  ok((await up(A, `${A.id}/${fid}`)) === 200, 'storage: upload to own folder');
  ok((await up(A, `${B.id}/${fid}`)) >= 400, 'storage: upload to other folder rejected');
  const dl = async (u, p) => { const rr = await fetch(`${hub.url}/storage/v1/object/files/${p}`, { headers: { apikey: hub.anonKey, Authorization: `Bearer ${u.token}` } }); return rr.status; };
  ok((await dl(B, `${A.id}/${fid}`)) >= 400, 'storage: recipient cannot read before message row');
  r = await asUser(A.token, 'POST', '/rest/v1/messages', { client_id: fid, sender: A.id, recipient: B.id, kind: 'file', body: 'c', file_path: `${A.id}/${fid}` }); ok(r.status === 201, 'messages: file row');
  ok((await dl(B, `${A.id}/${fid}`)) === 200, 'storage: recipient reads after message row');
  ok((await dl(C, `${A.id}/${fid}`)) >= 400, 'storage: third party cannot read');
  r = await rpc(C, 'delete_me'); ok(r.status === 200 || r.status === 204, 'delete_me (C)'); users.splice(users.findIndex(u => u.n === 'c'), 1);
  // 0003: 내부 전용 함수는 로그인한 사용자가 부를 수 없다(Supabase 기본 EXECUTE 권한 회수).
  // v_me 에 진짜 사용자 번호를 넣는다 — 회수가 안 됐다면 함수가 실제로 성공해 이 검사가 제대로 터진다.
  r = await rpc(A, 'cleanup'); ok(r.status >= 400, 'rpc cleanup: authenticated 거부 (0003)', `status=${r.status}`);
  r = await rpc(A, 'note_invite_attempt', { v_me: A.id }); ok(r.status >= 400, 'rpc note_invite_attempt: authenticated 거부 (0003)', `status=${r.status}`);
  r = await asUser(A.token, 'GET', '/rest/v1/invite_attempts'); ok(r.status >= 400 || (Array.isArray(r.body) && r.body.length === 0), 'invite_attempts: 사용자에게 보이지 않는다');
  // contacts 는 읽기만 열려 있다 — 쓰기·고치기·지우기는 전부 rpc(respond_contact)를 거쳐야 한다.
  r = await asUser(A.token, 'POST', '/rest/v1/contacts', { user_a: A.id, user_b: B.id, status: 'accepted', requested_by: A.id }); ok(r.status >= 400, 'contacts: 직접 insert → 거부');
  r = await asUser(A.token, 'PATCH', '/rest/v1/contacts?status=eq.accepted', { status: 'blocked' }); ok(r.status >= 400 || (Array.isArray(r.body) && r.body.length === 0), 'contacts: 직접 PATCH → 0행');
  r = await asUser(A.token, 'DELETE', '/rest/v1/contacts?status=eq.accepted'); ok(r.status >= 400 || (Array.isArray(r.body) && r.body.length === 0), 'contacts: 직접 DELETE → 0행');
  // 1차 범위에는 삭제 기능이 없다 — 보낸 사람도 자기 편지를 지울 수 없다(messages_delete 정책 제거).
  r = await asUser(A.token, 'DELETE', `/rest/v1/messages?id=eq.${mid}`); ok(r.status >= 400 || (Array.isArray(r.body) && r.body.length === 0), 'messages: 보낸 사람의 DELETE → 0행 (0003)', `status=${r.status}`);
  r = await asUser(A.token, 'GET', '/rest/v1/meta?key=eq.schema_version'); ok(r.status === 200 && r.body[0]?.value === '2', 'meta readable (schema_version = 2 — 0008 협업 편지)');
  r = await asUser(A.token, 'GET', '/rest/v1/meta?key=eq.hardening'); ok(r.status === 200 && r.body[0]?.value === '0003', 'meta: hardening = 0003');

  // 0005 의견함: 로그인 없이(anon) 넣기만 된다. 표는 직접 읽기·쓰기·고치기·지우기 전부 막힘. source='test' 는 알림 메일을 보내지 않는다.
  fbStart = new Date(Date.now() - 2000).toISOString();
  const anon = hub.anonKey;
  const fb = (args) => asUser(anon, 'POST', '/rest/v1/rpc/submit_feedback', { p_kind: 'bug', p_place: 'site', p_source: 'test', ...args });
  r = await fb({ p_body: `[시험] verify-rls ${ts}\n내용` }); ok(r.status === 200 && /^F-\d{8}-[0-9a-f]{6}$/.test(r.body), 'feedback: anon 넣기 → 접수 번호', `status=${r.status} ${JSON.stringify(r.body).slice(0, 80)}`);
  r = await asUser(anon, 'GET', '/rest/v1/feedback?select=id'); ok(r.status >= 400 || (Array.isArray(r.body) && r.body.length === 0), 'feedback: anon 읽기 → 거부', `status=${r.status}`);
  r = await asUser(A.token, 'GET', '/rest/v1/feedback?select=id'); ok(r.status >= 400 || (Array.isArray(r.body) && r.body.length === 0), 'feedback: 로그인 사용자 읽기 → 거부', `status=${r.status}`);
  r = await asUser(anon, 'POST', '/rest/v1/feedback', { receipt: `F-x-${ts}`, source: 'test', kind: 'bug', place: 'site', body: 'x' }); ok(r.status >= 400, 'feedback: 표 직접 insert → 거부', `status=${r.status}`);
  r = await asUser(anon, 'PATCH', '/rest/v1/feedback?source=eq.test', { status: 'done' }); ok(r.status >= 400 || (Array.isArray(r.body) && r.body.length === 0), 'feedback: 직접 PATCH → 거부', `status=${r.status}`);
  r = await asUser(anon, 'DELETE', '/rest/v1/feedback?source=eq.test'); ok(r.status >= 400 || (Array.isArray(r.body) && r.body.length === 0), 'feedback: 직접 DELETE → 거부', `status=${r.status}`);
  r = await asUser(anon, 'GET', '/rest/v1/feedback_hits'); ok(r.status >= 400 || (Array.isArray(r.body) && r.body.length === 0), 'feedback_hits: anon 에게 보이지 않음', `status=${r.status}`);
  r = await fb({ p_body: 'x'.repeat(4001) }); ok(r.status >= 400, 'feedback: 4,001자 → 거부', `status=${r.status}`);
  r = await fb({ p_body: '   ' }); ok(r.status >= 400, 'feedback: 빈 내용 → 거부', `status=${r.status}`);
  r = await fb({ p_body: 'x', p_kind: 'spam' }); ok(r.status >= 400, 'feedback: 없는 종류 → 거부', `status=${r.status}`);
  r = await fb({ p_body: 'x', p_email: 'not-an-email' }); ok(r.status >= 400, 'feedback: 이메일 형식 틀림 → 거부', `status=${r.status}`);
  r = await fb({ p_body: 'x', p_source: 'admin' }); ok(r.status >= 400, 'feedback: 없는 source → 거부', `status=${r.status}`);
  r = await fb({ p_body: `[시험] trap ${ts}`, p_trap: 'bot' }); ok(r.status === 200 && r.body === 'F-00000000-000000', 'feedback: 봇 덫 → 가짜 성공');
  let rows = await svc('GET', `/rest/v1/feedback?select=receipt,body,mailed,source&created_at=gte.${fbStart}&source=eq.test`);
  ok(rows.length === 1 && !rows.some(x => x.body.includes('trap')), 'feedback: 봇 덫은 저장 안 됨, 진짜 1통만 저장', `rows=${rows.length}`);
  ok(rows.every(x => x.mailed === false), 'feedback: source=test 는 알림 메일 안 보냄');
  const hits = await svc('GET', `/rest/v1/feedback_hits?select=ip_hash&at=gte.${fbStart}`);
  const ipOk = hits.length === 1 && !!hits[0].ip_hash;
  ok(ipOk, 'feedback: 접속지 해시 기록됨(접속지별 횟수 제한 작동)', `hits=${hits.length} hash=${hits[0]?.ip_hash ? 'yes' : 'no'}`);
  if (ipOk) {
    for (let i = 0; i < 4; i++) { r = await fb({ p_body: `[시험] rate ${i} ${ts}` }); if (r.status !== 200) break; }
    ok(r.status === 200, 'feedback: 10분에 5통까지는 받음', `status=${r.status}`);
    r = await fb({ p_body: `[시험] rate 6th ${ts}` }); ok(r.status >= 400 && /rate_limited/.test(JSON.stringify(r.body)), 'feedback: 같은 접속지 6통째 → rate_limited', `status=${r.status}`);
  }
  r = await asUser(A.token, 'GET', '/rest/v1/meta?key=eq.feedback'); ok(r.status === 200 && r.body[0]?.value === '0005', 'meta: feedback = 0005');

  // 0006 새 판·공지 확인: 로그인 없이(anon) check_in() 한 길로만 들어온다. 표 넷은 직접 읽기·쓰기·고치기·지우기 전부 막힘.
  // 줄은 p_source='test' 로만 만든다(진짜 숫자에 섞이지 않고, 시험 공지는 시험 호출에만 보인다). 끝에 forget_install·공지 삭제로 치운다.
  // 막이 숫자(같은 접속지 300건·하루 새 설치 3,000건·100MB)는 여기서 채워 보지 않는다 — 마이그레이션 글의 숫자는 npm test 가 본다.
  // 시험이 남기는 것: checkin_hits 의 해시 두세 줄(어느 줄이 시험 것인지 가릴 칸이 없어 지우지 않는다 — 하루 뒤 저절로 지워진다).
  const ci = (args) => asUser(anon, 'POST', '/rest/v1/rpc/check_in', { p_source: 'test', ...args });
  const forget = (id, source = 'test') => asUser(anon, 'POST', '/rest/v1/rpc/forget_install', { p_install: id, p_source: source });
  const denied = (x) => x.status >= 400 || (Array.isArray(x.body) && x.body.length === 0);
  const sameKeys = (o, keys) => JSON.stringify(Object.keys(o || {}).sort()) === JSON.stringify([...keys].sort());
  const bad = (x) => x.status >= 400 && /bad/.test(JSON.stringify(x.body));
  const I1 = crypto.randomUUID(), I2 = crypto.randomUUID(); ciInstalls.push(I1, I2);
  const d0 = todayKst();
  r = await ci({ p_install: I1, p_face: '2.8.5', p_pkg: '2.0.1' });
  ok(r.status === 200 && r.body?.ok === true && Array.isArray(r.body?.notices), 'check_in: anon 보고 → {ok:true, notices:[…]}', `status=${r.status} ${JSON.stringify(r.body).slice(0, 80)}`);
  r = await ci({ p_install: I1, p_face: '2.8.6', p_pkg: '2.0.2' }); ok(r.status === 200 && r.body?.ok === true, 'check_in: 같은 번호의 두 번째 보고도 받음', `status=${r.status}`);
  rows = await svc('GET', `/rest/v1/installs_daily?select=*&install_id=eq.${I1}`);
  ok(rows.length === 1, 'check_in: 같은 번호를 두 번 보내도 날짜별 줄은 하나', `rows=${rows.length}`);
  ok(rows[0]?.face === '2.8.6' && rows[0]?.pkg === '2.0.2' && rows[0]?.source === 'test', 'check_in: 두 번째 보고가 그 줄의 판을 고침(나중 것)');
  ok([d0, todayKst()].includes(rows[0]?.day), 'check_in: 받은 날 = 서버가 적은 서울 날짜', `day=${rows[0]?.day}`);
  ok(sameKeys(rows[0], ['install_id', 'day', 'face', 'pkg', 'source']), 'installs_daily: 칸은 다섯뿐 — 대화에 관한 칸도 받은 시각도 없다', Object.keys(rows[0] || {}).join(','));
  r = await ci({ p_install: I1, p_face: '2.8.6' }); rows = await svc('GET', `/rest/v1/installs_daily?select=pkg&install_id=eq.${I1}`);
  ok(r.status === 200 && r.body?.stored === true && rows[0]?.pkg === '2.0.2', 'check_in: 설치 패키지 판 없이 다시 보고해도 적어 둔 값은 남음 · stored=true');
  const day = rows[0]?.day || d0; // 아래 공지 기간은 서버가 적은 날을 기준으로 잡는다(자정 근처에도 흔들리지 않게 ±2일 여유)
  rows = await svc('GET', `/rest/v1/installs?select=*&install_id=eq.${I1}`);
  ok(rows.length === 1 && rows[0].first_day === day && rows[0].source === 'test' && sameKeys(rows[0], ['install_id', 'first_day', 'source']), 'installs: 처음 본 날 한 줄(칸은 셋뿐)', `rows=${rows.length}`);
  const hourAgo = new Date(Date.now() - 3600 * 1000).toISOString();
  const ciHits = await svc('GET', `/rest/v1/checkin_hits?select=*&at=gte.${hourAgo}`);
  ok(ciHits.length >= 1 && ciHits.every(h => sameKeys(h, ['ip_hash', 'at'])), 'checkin_hits: 칸은 ip_hash·at 뿐 — 설치 번호와 이을 칸이 없다', `hits=${ciHits.length}`);
  ok(ciHits.some(h => /^[0-9a-f]{32}$/.test(h.ip_hash || '')), 'checkin_hits: 접속지는 해시로만 기록됨(접속지별 횟수 제한 작동)');
  ok(ciHits.every(h => new Date(h.at).getTime() % 3600000 === 0), 'checkin_hits: 시각은 시간 단위로만 적힘(설치 기록의 시각과 맞댈 수 없게)');
  // 거르기: 판 모양·source·null 번호
  for (const face of ['2.8', 'v2.8.5', '2.8.5-beta', '2.8.5.1', '']) { r = await ci({ p_install: I2, p_face: face }); ok(bad(r), `check_in: 판 모양 틀림(${JSON.stringify(face)}) → 거절`, `status=${r.status}`); }
  r = await ci({ p_install: I2, p_face: '2.8.5', p_pkg: 'latest' }); ok(bad(r), 'check_in: 설치 패키지 판 모양 틀림 → 거절', `status=${r.status}`);
  r = await ci({ p_install: I2, p_face: '2.8.5', p_source: 'admin' }); ok(bad(r), 'check_in: 없는 source → 거절', `status=${r.status}`);
  r = await ci({ p_install: null, p_face: '2.8.5' }); ok(bad(r), 'check_in: null 설치 번호 → 거절', `status=${r.status}`);
  r = await ci({ p_install: 'not-a-uuid', p_face: '2.8.5' }); ok(r.status >= 400, 'check_in: uuid 가 아닌 설치 번호 → 거절', `status=${r.status}`);
  rows = await svc('GET', `/rest/v1/installs?select=install_id&install_id=eq.${I2}`); ok(rows.length === 0, 'check_in: 거절된 보고는 줄을 만들지 않음', `rows=${rows.length}`);
  // 공지: 시험 공지(source=test)를 서비스 롤로 넣는다. 서명 확인은 창이 하므로 여기 sig 는 자리만 채운 값이다.
  const mkNotice = async (o) => {
    const id = makeNoticeId(); ciNotices.push(id);
    const n = { id, kind: 'info', title: `[시험] verify-rls ${ts}`, body: '시험 공지', link: '', starts: addDays(day, -2), ends: addDays(day, 2), below: '', ...o };
    const signed = signedText(n);
    await svc('POST', '/rest/v1/notices', { id, signed, sig: 'verify-rls-not-a-signature', kind: n.kind, below: n.below, starts: n.starts, ends: n.ends, source: 'test' });
    return { id, signed };
  };
  const nEnded = await mkNotice({ starts: addDays(day, -10), ends: addDays(day, -2) });
  const nNext = await mkNotice({ starts: addDays(day, 2), ends: addDays(day, 10) });
  const nAll = await mkNotice({});
  const nLow = await mkNotice({ kind: 'important', below: '2.9.0' });
  const seen = async (install, face, source = 'test') => { const x = await ci({ p_install: install, p_face: face, p_source: source }); return x.status === 200 && Array.isArray(x.body?.notices) ? x.body.notices : null; };
  let ns = await seen(I1, '2.8.6');
  ok(ns?.length === 2 && ns[0].id === nLow.id && ns[1].id === nAll.id, 'notices: 기간 안의 공지만, 중요 먼저', `ids=${(ns || []).map(x => x.id).join(',')}`);
  ok(!!ns && !ns.some(x => x.id === nEnded.id || x.id === nNext.id), 'notices: 기간이 지난 공지·아직 시작 전 공지는 안 보임');
  ok(!!ns?.[0] && sameKeys(ns[0], ['id', 'text', 'sig']) && ns[0].text === nLow.signed && ns[0].sig === 'verify-rls-not-a-signature', 'notices: 원소 = {id, text(서명된 글 그대로), sig}');
  ok(!!ns && ns.every(x => ciNotices.includes(x.id)), 'notices: 시험 호출에는 시험 공지만 온다(source 가 같은 것만)');
  // 시험 공지가 앱 호출에 안 보이는지: 오늘 줄이 이미 있는 시험 번호(I1)로 p_source='app' 을 한 번 부른다 —
  // 이미 있는 줄의 판·시각만 고치고 새 줄을 만들지 않으므로(막이도 세지 않음) 앱 쪽 숫자에 섞이지 않는다. 바로 아래에서 그것을 확인한다.
  ns = await seen(I1, '2.8.6', 'app');
  ok(!!ns && !ns.some(x => ciNotices.includes(x.id)), 'notices: 시험 공지는 앱 호출에 보이지 않음');
  rows = await svc('GET', `/rest/v1/installs_daily?select=source&install_id=eq.${I1}`);
  ok(rows.length === 1 && rows[0].source === 'test', 'check_in: 위 호출이 앱 줄을 만들지 않았음(시험 줄 하나 그대로)', `rows=${rows.length}`);
  ns = await seen(I2, '2.9.0'); ok(ns?.length === 1 && ns[0].id === nAll.id, 'notices: below 와 같은 판에는 안 보임(낮은 판에만)', `ids=${(ns || []).map(x => x.id).join(',')}`);
  ns = await seen(I2, '2.10.0'); ok(ns?.length === 1 && ns[0].id === nAll.id, 'notices: 판은 숫자로 견준다(2.10.0 은 2.9.0 보다 낮지 않다)', `ids=${(ns || []).map(x => x.id).join(',')}`);
  ns = await seen(I2, '1.99.99'); ok(ns?.length === 2 && ns[0].id === nLow.id, 'notices: below 보다 낮은 판에는 보임', `ids=${(ns || []).map(x => x.id).join(',')}`);
  const nB = await mkNotice({}); const nC = await mkNotice({});
  ns = await seen(I1, '2.8.6');
  ok(ns?.length === 3 && ns[0].id === nLow.id && ns[1].id === nC.id && ns[2].id === nB.id, 'notices: 많아야 3건 — 중요 먼저, 그다음 최신순', `ids=${(ns || []).map(x => x.id).join(',')}`);
  // 표 넷: anon·로그인 사용자 모두 직접 읽기·쓰기·고치기·지우기 못 함(이 시점에 네 표 모두 줄이 있다)
  const stray = crypto.randomUUID(); ciInstalls.push(stray); const strayNotice = makeNoticeId(); ciNotices.push(strayNotice);
  const direct = [
    ['installs', 'source=eq.test', { install_id: stray, first_day: day, source: 'test' }, { first_day: '2000-01-01' }],
    ['installs_daily', 'source=eq.test', { install_id: stray, day, face: '0.0.0', source: 'test' }, { face: '0.0.0' }],
    ['checkin_hits', `at=gte.${hourAgo}`, { ip_hash: 'x' }, { ip_hash: 'x' }],
    ['notices', 'source=eq.test', { id: strayNotice, signed: '{}', sig: 'x', kind: 'info', starts: day, ends: day, source: 'test' }, { ends: addDays(day, 30) }],
  ];
  for (const [t, filter, row, patch] of direct) {
    r = await asUser(anon, 'GET', `/rest/v1/${t}?select=*`); ok(denied(r), `${t}: anon 읽기 → 거부`, `status=${r.status}`);
    r = await asUser(A.token, 'GET', `/rest/v1/${t}?select=*`); ok(denied(r), `${t}: 로그인 사용자 읽기 → 거부`, `status=${r.status}`);
    r = await asUser(anon, 'POST', `/rest/v1/${t}`, row); ok(r.status >= 400, `${t}: 표 직접 insert → 거부`, `status=${r.status}`);
    r = await asUser(anon, 'PATCH', `/rest/v1/${t}?${filter}`, patch); ok(denied(r), `${t}: 직접 PATCH → 거부`, `status=${r.status}`);
    r = await asUser(anon, 'DELETE', `/rest/v1/${t}?${filter}`); ok(denied(r), `${t}: 직접 DELETE → 거부`, `status=${r.status}`);
  }
  rows = await svc('GET', `/rest/v1/installs_daily?select=face&install_id=eq.${I1}`); ok(rows.length === 1 && rows[0].face === '2.8.6', '직접 PATCH·DELETE 시도 뒤에도 줄이 그대로', `rows=${rows.length}`);
  rows = await svc('GET', `/rest/v1/notices?select=id&source=eq.test&id=in.(${ciNotices.join(',')})`); ok(rows.length === 6, '직접 insert·DELETE 시도 뒤에도 시험 공지 여섯 건 그대로', `rows=${rows.length}`);
  // forget_install: 그 번호의 줄을 지운다(source 가 맞을 때만)
  r = await forget(null); ok(bad(r), 'forget_install: null 설치 번호 → 거절', `status=${r.status}`);
  r = await forget(I1, 'admin'); ok(bad(r), 'forget_install: 없는 source → 거절', `status=${r.status}`);
  r = await forget(I1, 'app'); ok(r.status === 200 && r.body === 0, 'forget_install: source 가 다르면 지우지 않음(0)', `status=${r.status} body=${JSON.stringify(r.body)}`);
  r = await forget(I1); ok(r.status === 200 && r.body === 1, 'forget_install: 날짜별 줄 1개를 지움', `status=${r.status} body=${JSON.stringify(r.body)}`);
  rows = await svc('GET', `/rest/v1/installs_daily?select=day&install_id=eq.${I1}`); const left = await svc('GET', `/rest/v1/installs?select=install_id&install_id=eq.${I1}`);
  ok(rows.length === 0 && left.length === 0, 'forget_install: 날짜별 줄과 처음 본 날 줄이 모두 사라짐', `daily=${rows.length} installs=${left.length}`);
  r = await forget(I1); ok(r.status === 200 && r.body === 0, 'forget_install: 다시 불러도 0(이미 없음)');
  r = await asUser(A.token, 'GET', '/rest/v1/meta?key=eq.checkin'); ok(r.status === 200 && r.body[0]?.value === '0006', 'meta: checkin = 0006');

  // 0007 관리자 화면: 명단에 있는 계정만 admin_dashboard() 로 수를 읽는다. 표 둘은 누구도 직접 읽거나 고치지 못한다.
  // 시험 관리자는 가짜 사용자 A 다(서비스 롤로 명단에 넣었다가 끝에 뺀다 — 진짜 관리자 줄은 건드리지 않는다).
  // 요약 표는 kind 가 둘뿐(laptop · ledger)이라 시험 줄을 따로 만들 수 없다 → 직접 쓰기가 막히는지만 보고 요약은 넣지 않는다.
  r = await asUser(anon, 'POST', '/rest/v1/rpc/admin_dashboard', {}); ok(r.status >= 400, 'admin_dashboard: 로그인 없이(anon) → 거부', `status=${r.status}`);
  r = await asUser(anon, 'POST', '/rest/v1/rpc/is_admin', {}); ok(r.status >= 400, 'is_admin: 로그인 없이(anon) → 거부', `status=${r.status}`);
  r = await rpc(A, 'is_admin'); ok(r.status === 200 && r.body === false, 'is_admin: 명단에 없는 로그인 사용자 → false', `status=${r.status} body=${JSON.stringify(r.body)}`);
  r = await rpc(A, 'admin_dashboard'); ok(r.status >= 400 && /not_admin/.test(JSON.stringify(r.body)), 'admin_dashboard: 명단에 없는 로그인 사용자 → not_admin', `status=${r.status}`);
  for (const t of ['admins', 'admin_snapshots']) {
    r = await asUser(anon, 'GET', `/rest/v1/${t}?select=*`); ok(denied(r), `${t}: anon 읽기 → 거부`, `status=${r.status}`);
    r = await asUser(A.token, 'GET', `/rest/v1/${t}?select=*`); ok(denied(r), `${t}: 로그인 사용자 읽기 → 거부`, `status=${r.status}`);
  }
  r = await asUser(A.token, 'POST', '/rest/v1/admins', { user_id: A.id }); ok(r.status >= 400, 'admins: 스스로 명단에 넣기 → 거부', `status=${r.status}`);
  r = await asUser(A.token, 'POST', '/rest/v1/admin_snapshots', { kind: 'laptop', body: { x: 1 } }); ok(r.status >= 400, 'admin_snapshots: 직접 쓰기 → 거부', `status=${r.status}`);
  r = await rpc(A, 'is_admin'); ok(r.status === 200 && r.body === false, 'admins: 직접 넣기 시도 뒤에도 관리자가 아님');
  await svc('POST', '/rest/v1/admins', { user_id: A.id }); adminTest.push(A.id);
  r = await rpc(A, 'is_admin'); ok(r.status === 200 && r.body === true, 'is_admin: 명단에 넣은 뒤 → true');
  r = await rpc(B, 'admin_dashboard'); ok(r.status >= 400, 'admin_dashboard: 다른 사용자는 여전히 거부', `status=${r.status}`);
  r = await rpc(A, 'admin_dashboard');
  const dash = r.body || {};
  ok(r.status === 200 && dash.schema === 1 && typeof dash.today === 'string', 'admin_dashboard: 관리자 → 숫자 묶음', `status=${r.status}`);
  ok(['accounts', 'feedback', 'installs', 'notices', 'messenger', 'db_bytes', 'snapshots'].every(k => k in dash), 'admin_dashboard: 묶음의 칸 일곱이 다 있다', Object.keys(dash).join(','));
  // 계정 수의 아래쪽 = 1(관리자로 넣은 A 자신). 앞의 검사가 시험 사용자를 지웠을 수 있어 셋이라고 보지 않는다.
  ok(Number.isInteger(dash.accounts?.total) && dash.accounts.total >= 1 && Number.isInteger(dash.feedback?.total) && Number.isInteger(dash.db_bytes), 'admin_dashboard: 수는 정수(계정은 하나 이상)', `accounts=${dash.accounts?.total} feedback=${dash.feedback?.total} db=${dash.db_bytes}`);
  ok(Array.isArray(dash.installs?.daily) && dash.installs.daily.length === 30 && dash.installs.daily.every(d => /^\d{4}-\d{2}-\d{2}$/.test(d.day) && Number.isInteger(d.active) && Number.isInteger(d.new)), 'admin_dashboard: 날짜별 30일(날짜 · 켠 설치 · 새 설치)');
  // 개인정보가 실려 나가지 않는다: 요약(snapshots)을 뺀 나머지에 이메일 모양 · 시험 사용자의 번호 · 시험 설치 번호가 없다
  const flat = JSON.stringify({ ...dash, snapshots: null });
  ok(!/@/.test(flat) && !users.some(u => flat.includes(u.id)) && !ciInstalls.some(id => flat.includes(id)), 'admin_dashboard: 이메일 · 계정 번호 · 설치 번호가 실리지 않는다');
  // 시험 줄(source=test)은 세지 않는다: 위 0006 검사가 만든 시험 설치가 오늘 줄에 있어도 app 숫자에 섞이지 않는다
  rows = await svc('GET', '/rest/v1/installs?select=install_id&source=eq.app');
  ok(dash.installs.total === rows.length, 'admin_dashboard: 설치 수는 source=app 만 센다', `dash=${dash.installs.total} app=${rows.length}`);
  await svc('DELETE', `/rest/v1/admins?user_id=eq.${A.id}`);
  r = await rpc(A, 'admin_dashboard'); ok(r.status >= 400, 'admin_dashboard: 명단에서 빼면 다시 거부', `status=${r.status}`);
  r = await asUser(A.token, 'GET', '/rest/v1/meta?key=eq.admin'); ok(r.status === 200 && r.body[0]?.value === '0007', 'meta: admin = 0007');
} catch (e) {
  // 검사 도중 어디서든 터져도 셈은 남긴다 — 한 줄 요약 없이 끝나면 "몇 개가 통과했나"를 알 수 없다.
  fail += 1;
  console.log(`FAIL unexpected error — ${e?.message || e}`);
  if (e?.stack) console.log(String(e.stack).split('\n').slice(1, 5).join('\n'));
} finally {
  // 검사가 넣은 의견(source=test)과 접속지 기록을 지운다 — 다음 실제 의견·재검사가 횟수 제한에 걸리지 않게.
  if (fbStart) {
    try { await svc('DELETE', `/rest/v1/feedback?source=eq.test&created_at=gte.${fbStart}`); await svc('DELETE', `/rest/v1/feedback_hits?at=gte.${fbStart}`); } catch (e) { console.log(`cleanup feedback: ${e.message}`); }
  }
  // 0006 검사가 만든 시험 설치 번호의 줄과 시험 공지를 지운다(무작위 시험 번호만 대상 — 진짜 줄은 건드리지 않는다).
  for (const id of ciInstalls) for (const s of ['test', 'app']) {
    try { await asUser(hub.anonKey, 'POST', '/rest/v1/rpc/forget_install', { p_install: id, p_source: s }); } catch (e) { console.log(`cleanup install: ${e.message}`); }
  }
  if (ciNotices.length) {
    try { await svc('DELETE', `/rest/v1/notices?source=eq.test&id=in.(${ciNotices.join(',')})`); } catch (e) { console.log(`cleanup notices: ${e.message}`); }
  }
  // 0007 검사가 넣은 시험 관리자 줄을 뺀다(시험 사용자의 번호만 대상).
  for (const id of adminTest) { try { await svc('DELETE', `/rest/v1/admins?user_id=eq.${id}`); } catch (e) { console.log(`cleanup admin: ${e.message}`); } }
  try { await adminDeleteObjects(objects); } catch (e) { console.log(`cleanup storage: ${e.message}`); }
  for (const u of users) { try { await adminDeleteUser(u.id); } catch (e) { console.log(`cleanup ${u.email}: ${e.message}`); } }
}
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
