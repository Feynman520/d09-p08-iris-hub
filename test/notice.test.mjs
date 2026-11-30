// IRIS Hub · © 2026 Sejun Ham (함세준) · MIT · https://feynman520.github.io/card/#home
// 공지 도구의 순수 함수 시험 — 네트워크 · 진짜 열쇠 없이 돈다. 서명 왕복은 즉석에서 만든 열쇠 쌍으로 본다.
// 실제 허브에 대는 검사는 `npm run verify:rls` 이다(이 시험이 그것을 대신하지 않는다).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ID_RE, INPUT_KEYS, MAX_BODY, MAX_SIGNED, MAX_TITLE, NOTICE_KEYS, addDays, daysBetween, displayWidth, makeNoticeId,
  noticeState, parseSigned, renderBand, signedText, todayKst, validateNotice, wrapLine,
} from '../server/ops/lib/notice.mjs';
import { UsageError, faceModsignPath, faceModsignPaths, readNoticeFile, signAndCheck, signingKeyPath } from '../server/ops/notice.mjs';

const TODAY = '2026-12-01';
const good = () => ({
  kind: 'info', title: '새 판 2.108.0 이 나왔습니다', body: '설정 → 업데이트·정보에서 받을 수 있습니다.\n고친 점은 홈페이지에 있습니다.',
  link: 'https://iris-workspace.com/install', starts: '2026-12-01', ends: '2026-12-08', below: '2.108.0',
});
const errs = (patch) => validateNotice({ ...good(), ...patch }, { today: TODAY }).errors.join(' | ');

// IRIS 창 저장소가 옆에 없을 때 쓰는 같은 꼴의 서명 함수(Ed25519, base64) — 창의 daemon/modsign.mjs 와 같은 방식이다.
const fallbackModsign = {
  signManifest: (text, pem) => crypto.sign(null, Buffer.from(text, 'utf8'), pem).toString('base64'),
  verifyManifest: (text, sig, keys) => {
    for (const k of keys) { try { if (crypto.verify(null, Buffer.from(text, 'utf8'), k.pem, Buffer.from(String(sig), 'base64'))) return { ok: true, keyId: k.id, revoked: false }; } catch { /* 다음 열쇠 */ } }
    return { ok: false };
  },
};
const newKeyPair = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { publicPem: publicKey.export({ type: 'spki', format: 'pem' }), privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
};

test('validateNotice: 올바른 공지는 통과하고 다듬은 값을 돌려준다', () => {
  const v = validateNotice({ ...good(), title: '  새 판 안내  ', body: '첫 줄\r\n둘째 줄' }, { today: TODAY });
  assert.deepEqual(v.errors, []);
  assert.equal(v.ok, true);
  assert.equal(v.notice.title, '새 판 안내');
  assert.equal(v.notice.body, '첫 줄\n둘째 줄');
  assert.deepEqual(Object.keys(v.notice), INPUT_KEYS);
  // link · below 는 비울 수 있다
  assert.equal(validateNotice({ ...good(), link: '', below: '' }, { today: TODAY }).ok, true);
  const noOpt = good(); delete noOpt.link; delete noOpt.below;
  const w = validateNotice(noOpt, { today: TODAY });
  assert.equal(w.ok, true); assert.equal(w.notice.link, ''); assert.equal(w.notice.below, '');
});

test('validateNotice: 길이 넘침 — 제목 40자 · 본문 300자 · 줄바꿈 두 번', () => {
  assert.equal(validateNotice({ ...good(), title: '가'.repeat(MAX_TITLE) }, { today: TODAY }).ok, true);
  assert.match(errs({ title: '가'.repeat(MAX_TITLE + 1) }), /title: 41자/);
  assert.equal(validateNotice({ ...good(), body: '나'.repeat(MAX_BODY) }, { today: TODAY }).ok, true);
  assert.match(errs({ body: '나'.repeat(MAX_BODY + 1) }), /body: 301자/);
  assert.equal(validateNotice({ ...good(), body: 'a\nb\nc' }, { today: TODAY }).ok, true);
  assert.match(errs({ body: 'a\nb\nc\nd' }), /줄바꿈 3번/);
  assert.match(errs({ title: '' }), /title: 비어/);
  assert.match(errs({ body: '   ' }), /body: 비어/);
  assert.match(errs({ title: '두 줄\n제목' }), /title: 줄바꿈/);
  assert.match(errs({ body: `탭${String.fromCharCode(9)}글자` }), /body: 글자와 줄바꿈만/);
});

test('validateNotice: 링크는 비우거나 https://iris-workspace.com/ 로 시작하는 주소만', () => {
  for (const link of [
    'https://example.com/', 'http://iris-workspace.com/install', 'https://iris-workspace.com.evil.example/x',
    'https://iris-workspace.com@evil.example/', 'https://iris-workspace.com', 'https://evil.example/https://iris-workspace.com/',
    'javascript:alert(1)', 'iris-workspace.com/install', 'https://iris-workspace.com:8443/x', 'https://iris-workspace.com/a b',
  ]) assert.match(errs({ link }), /link:/, link);
  for (const link of ['https://iris-workspace.com/', 'https://iris-workspace.com/install', 'https://iris-workspace.com/notes/2.108.0#fix']) {
    assert.equal(validateNotice({ ...good(), link }, { today: TODAY }).ok, true, link);
  }
});

test('validateNotice: 기간 — 61일은 거절 · 60일은 통과 · 날짜 모양 · 순서 · 이미 끝난 기간', () => {
  assert.equal(daysBetween('2026-12-01', addDays('2026-12-01', 60)), 60);
  assert.equal(validateNotice({ ...good(), ends: addDays('2026-12-01', 60) }, { today: TODAY }).ok, true);
  assert.match(errs({ ends: addDays('2026-12-01', 61) }), /기간: 시작부터 끝까지 61일/);
  assert.match(errs({ starts: '2026-12-09' }), /끝나는 날이 시작하는 날보다 앞/);
  assert.match(errs({ starts: '2026-12-1' }), /starts: YYYY-MM-DD/);
  assert.match(errs({ ends: '2026/12/08' }), /ends: YYYY-MM-DD/);
  assert.match(errs({ starts: '2026-02-30', ends: '2026-03-05' }), /starts: YYYY-MM-DD/);
  assert.match(errs({ starts: '2026-11-01', ends: '2026-11-30' }), /이미 끝난/);
  // 하루짜리(시작 = 끝) · 오늘 끝나는 공지는 된다
  assert.equal(validateNotice({ ...good(), starts: TODAY, ends: TODAY }, { today: TODAY }).ok, true);
});

test('validateNotice: kind · below · 모르는 키 · 객체가 아닌 값', () => {
  assert.match(errs({ kind: 'urgent' }), /kind:/);
  assert.equal(validateNotice({ ...good(), kind: 'important' }, { today: TODAY }).ok, true);
  for (const below of ['2.108', 'v2.108.0', '2.108.0.1', '2.108.x', '12345.1.1']) assert.match(errs({ below }), /below:/, below);
  assert.match(errs({ id: 'N-20261201-abcdef' }), /모르는 키: id/);
  assert.match(errs({ html: '<b>' }), /모르는 키: html/);
  assert.match(errs({ title: 123 }), /title: 글자여야/);
  assert.equal(validateNotice(null).ok, false);
  assert.equal(validateNotice([good()]).ok, false);
});

test('signedText: 키 순서가 계약과 같고, 공백 없는 JSON 한 줄이다', () => {
  assert.deepEqual([...NOTICE_KEYS], ['id', 'kind', 'title', 'body', 'link', 'starts', 'ends', 'below']);
  const id = 'N-20261201-0a1b2c';
  // 넣는 순서를 뒤섞어도 나오는 순서는 계약대로다.
  const shuffled = { below: '', ends: '2026-12-08', starts: '2026-12-01', link: '', body: '본문\n둘째 줄', title: '제목', kind: 'info', id };
  const text = signedText(shuffled);
  assert.equal(text, '{"id":"N-20261201-0a1b2c","kind":"info","title":"제목","body":"본문\\n둘째 줄","link":"","starts":"2026-12-01","ends":"2026-12-08","below":""}');
  assert.deepEqual(Object.keys(JSON.parse(text)), [...NOTICE_KEYS]);
  assert.ok(!text.includes('\n'), '한 줄이어야 한다');
  assert.equal(text, JSON.stringify(JSON.parse(text)), '다시 만들어도 글자까지 같다');
  // 계약에 없는 키는 실리지 않고, 빠진 값은 '' 로 실린다.
  const t2 = signedText({ id, kind: 'important', title: 't', body: 'b', starts: '2026-12-01', ends: '2026-12-02', extra: 'x' });
  assert.deepEqual(JSON.parse(t2), { id, kind: 'important', title: 't', body: 'b', link: '', starts: '2026-12-01', ends: '2026-12-02', below: '' });
  assert.throws(() => signedText({ ...shuffled, id: 'bad' }), /id 모양/);
  assert.deepEqual(parseSigned(text), JSON.parse(text));
  assert.equal(parseSigned('{"kind":"info","id":"x"}'), null, '키가 모자라거나 순서가 다르면 null');
  assert.equal(parseSigned('not json'), null);
  // 가장 긴 공지도 표의 한도(2,000자) 안이다.
  const longest = validateNotice({ kind: 'important', title: '가'.repeat(40), body: '나'.repeat(300), link: `https://iris-workspace.com/${'a'.repeat(173)}`, starts: TODAY, ends: addDays(TODAY, 60), below: '9999.9999.99999' }, { today: TODAY });
  assert.equal(longest.ok, true);
  assert.ok(signedText({ id, ...longest.notice }).length <= MAX_SIGNED);
});

test('makeNoticeId · todayKst · noticeState', () => {
  const id = makeNoticeId(new Date('2026-12-01T16:00:00Z'), Buffer.from([0xab, 0xcd, 0xef])); // 서울은 이미 12월 2일
  assert.equal(id, 'N-20261202-abcdef');
  assert.match(makeNoticeId(), ID_RE);
  assert.notEqual(makeNoticeId(), makeNoticeId());
  assert.equal(todayKst(new Date('2026-12-01T14:59:59Z')), '2026-12-01');
  assert.equal(todayKst(new Date('2026-12-01T15:00:00Z')), '2026-12-02');
  const n = { starts: '2026-12-01', ends: '2026-12-08' };
  assert.equal(noticeState(n, '2026-11-30'), 'upcoming');
  assert.equal(noticeState(n, '2026-12-01'), 'live');
  assert.equal(noticeState(n, '2026-12-08'), 'live');
  assert.equal(noticeState(n, '2026-12-09'), 'ended');
});

test('서명 왕복: 즉석에서 만든 열쇠 쌍으로 서명 → 확인, 글이 한 글자라도 바뀌면 실패', async (t) => {
  const { publicPem, privatePem } = newKeyPair();
  const keys = [{ id: 'test', pem: publicPem }];
  const v = validateNotice(good(), { today: TODAY });
  const text = signedText({ id: makeNoticeId(), ...v.notice });
  const mods = [['같은 꼴의 대역', fallbackModsign]];
  const real = faceModsignPaths();
  if (real.length) mods.push(['IRIS 창 저장소의 modsign.mjs', await import(pathToFileURL(real[0]).href)]);
  else t.diagnostic('옆 폴더에 IRIS 창 저장소 없음 — 같은 방식(Ed25519 · base64)의 대역으로만 본다');
  for (const [name, m] of mods) {
    const { sig, keyId } = signAndCheck(text, privatePem, m, keys);
    assert.equal(keyId, 'test', name);
    assert.equal(m.verifyManifest(text, sig, keys).ok, true, name);
    assert.equal(m.verifyManifest(text.replace('새 판', '헌 판'), sig, keys).ok, false, `${name}: 글이 바뀌면 실패`);
    assert.equal(m.verifyManifest(text, sig, [{ id: 'other', pem: newKeyPair().publicPem }]).ok, false, `${name}: 다른 열쇠로는 실패`);
    // 공식 열쇠가 아닌 열쇠로 서명한 공지는 올리기 전에 막는다.
    assert.throws(() => signAndCheck(text, privatePem, m, [{ id: 'other', pem: newKeyPair().publicPem }]), UsageError, name);
    // 대역과 진짜가 같은 서명을 낸다(Ed25519 는 같은 글 · 같은 열쇠면 서명이 같다) — 방식이 어긋나지 않았다는 증거.
    assert.equal(sig, fallbackModsign.signManifest(text, privatePem), name);
  }
  if (real.length) {
    const m = mods[1][1];
    assert.throws(() => signAndCheck(text, privatePem, m), UsageError, '시험 열쇠의 서명은 공식 공개 열쇠로 확인되지 않아야 한다');
  }
});

test('renderBand: 제목 · 본문 · 링크 · 기간 · 대상이 보이고 상자 줄 폭이 모두 같다', () => {
  const v = validateNotice({ ...good(), kind: 'important', body: `${'긴 본문 '.repeat(30).trim()}\n둘째 문단` }, { today: TODAY });
  assert.equal(v.ok, true);
  const out = renderBand(v.notice, { today: TODAY, width: 60 });
  const lines = out.split('\n');
  const box = lines.filter((l) => l.startsWith('|') || l.startsWith('+'));
  assert.ok(box.length >= 6);
  for (const l of box) assert.equal(displayWidth(l), 60, l);
  assert.match(out, /\[중요\] 새 판 2\.108\.0 이 나왔습니다/);
  assert.match(out, /자세히 보기 -> https:\/\/iris-workspace\.com\/install/);
  assert.match(out, /2026-12-01 ~ 2026-12-08 \(8일\)/);
  assert.match(out, /2\.108\.0 보다 낮은 PC 만/);
  assert.match(renderBand({ ...v.notice, below: '', kind: 'info' }, { today: TODAY }), /\[알림\][\s\S]*모든 PC/);
  assert.match(renderBand({ ...v.notice, starts: '2026-12-05' }, { today: TODAY }), /2026-12-05 부터 나갑니다/);
  assert.equal(displayWidth('가a'), 3);
  for (const l of wrapLine('가나다라마바사 abc def', 8)) assert.ok(displayWidth(l) <= 8, l);
  assert.deepEqual(wrapLine('abc def ghi', 7), ['abc def', 'ghi']);
});

test('faceModsignPath: 폴더 이름이 아니라 패키지 이름(iris-face)으로 찾고, 없거나 둘이면 무엇을 주면 되는지 알린다', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'iris-hub-face-'));
  const mk = (name, pkg, withModsign = true) => {
    fs.mkdirSync(path.join(base, name, 'daemon'), { recursive: true });
    fs.writeFileSync(path.join(base, name, 'package.json'), JSON.stringify({ name: pkg }));
    if (withModsign) fs.writeFileSync(path.join(base, name, 'daemon', 'modsign.mjs'), 'export const x = 1;\n');
  };
  try {
    assert.throws(() => faceModsignPath({ base, env: {} }), /IRIS_FACE_DIR/);
    mk('P99-other', 'something-else');
    mk('no-modsign', 'iris-face', false);
    assert.deepEqual(faceModsignPaths(base), []);
    mk('any-name', 'iris-face');
    assert.equal(faceModsignPath({ base, env: {} }), path.join(base, 'any-name', 'daemon', 'modsign.mjs'));
    mk('second-copy', 'iris-face');
    assert.throws(() => faceModsignPath({ base, env: {} }), /둘 이상/);
    // 환경 변수가 있으면 그것이 먼저다.
    assert.equal(faceModsignPath({ base, env: { IRIS_FACE_DIR: path.join(base, 'second-copy') } }), path.join(base, 'second-copy', 'daemon', 'modsign.mjs'));
    assert.throws(() => faceModsignPath({ base, env: { IRIS_FACE_DIR: path.join(base, 'no-modsign') } }), UsageError);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('signingKeyPath · readNoticeFile: 열쇠 자리는 환경 변수로만 받고, 공지 파일은 BOM 이 있어도 읽는다', () => {
  assert.throws(() => signingKeyPath({}), /IRIS_SIGNING_KEY/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iris-hub-notice-'));
  try {
    assert.throws(() => signingKeyPath({ IRIS_SIGNING_KEY: path.join(dir, 'missing.key') }), UsageError);
    const key = path.join(dir, 'k.key'); fs.writeFileSync(key, 'x');
    assert.equal(signingKeyPath({ IRIS_SIGNING_KEY: key }), key);
    const f = path.join(dir, 'n.json');
    fs.writeFileSync(f, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(good()), 'utf8')]));
    assert.deepEqual(readNoticeFile(f), good());
    fs.writeFileSync(f, '{ not json');
    assert.throws(() => readNoticeFile(f), UsageError);
    assert.throws(() => readNoticeFile(path.join(dir, 'none.json')), UsageError);
    assert.throws(() => readNoticeFile(null), UsageError);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('공지 도구의 코드에 PC 경로 · 열쇠 파일 이름이 박혀 있지 않다', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  for (const f of ['server/ops/notice.mjs', 'server/ops/lib/notice.mjs', 'server/ops/installs.mjs', 'server/ops/lib/installs.mjs']) {
    const text = fs.readFileSync(path.join(root, ...f.split('/')), 'utf8');
    assert.ok(!/\b[A-Za-z]:[\\/]/.test(text), `${f}: 드라이브 경로`); // https:// 는 걸리지 않는다(낱글자 드라이브만)
    assert.ok(!/iris-module-signing|\.key['"`]/.test(text), `${f}: 열쇠 파일 이름`);
    assert.ok(!/BEGIN (PRIVATE|PUBLIC) KEY/.test(text), `${f}: 열쇠 글`);
  }
});
