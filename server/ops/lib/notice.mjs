// IRIS Hub · © 2026 Sejun Ham (함세준) · MIT · https://feynman520.github.io/card/#home
// 공지(0006_checkin 의 notices)의 순수 함수: 검사 · 서명될 글 만들기 · 터미널에 "띠로 보일 모습" 그리기.
// 네트워크 · 파일 · 열쇠를 건드리지 않는다(시험 = test/notice.test.mjs). 쓰는 곳 = server/ops/notice.mjs · scripts/verify-rls.mjs.
// 공지의 계약(IRIS 창과 맞춘 약속 — 바꾸려면 창과 같은 차례에):
//   signed = 아래 키를 이 순서로 가진 JSON 한 줄(JSON.stringify, 공백 없음), sig = 그 글의 Ed25519 서명(base64).
import crypto from 'node:crypto';

/** signed 글의 키와 그 순서. 순서가 바뀌면 서명이 달라지므로 바꾸지 않는다. */
export const NOTICE_KEYS = Object.freeze(['id', 'kind', 'title', 'body', 'link', 'starts', 'ends', 'below']);
/** 운영자가 파일에 적는 키(id 는 도구가 만든다). */
export const INPUT_KEYS = Object.freeze(['kind', 'title', 'body', 'link', 'starts', 'ends', 'below']);
export const KINDS = Object.freeze(['info', 'important']);
export const LINK_PREFIX = 'https://iris-workspace.com/';
export const MAX_TITLE = 40;
export const MAX_BODY = 300;
export const MAX_BODY_NEWLINES = 2;
export const MAX_LINK = 200;
export const MAX_SPAN_DAYS = 60;   // 표의 check 와 같다: ends - starts <= 60
export const MAX_SIGNED = 2000;    // 표의 check 와 같다: char_length(signed) <= 2000
export const MAX_LIVE = 3;         // check_in 이 한 번에 돌려주는 공지 수
export const ID_RE = /^N-[0-9]{8}-[0-9a-f]{6}$/;
const DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const VERSION_RE = /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,5}$/;
const KIND_LABEL = { info: '알림', important: '중요' };

/** 서울 날짜(YYYY-MM-DD). 서버의 "받은 날"과 같은 기준이다. */
export function todayKst(now = new Date()) {
  return new Date(now.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

/** YYYY-MM-DD 가 달력에 있는 날이면 그 날의 UTC 자정(ms), 아니면 null. */
export function dayNumber(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return null;
  const t = Date.parse(`${s}T00:00:00Z`);
  if (Number.isNaN(t)) return null;
  return new Date(t).toISOString().slice(0, 10) === s ? t : null; // 2026-02-30 같은 날짜를 거른다
}
export function addDays(s, n) {
  const t = dayNumber(s);
  if (t == null) throw new Error(`bad date: ${s}`);
  return new Date(t + n * 86400000).toISOString().slice(0, 10);
}
/** b - a (일). */
export function daysBetween(a, b) { return Math.round((dayNumber(b) - dayNumber(a)) / 86400000); }

/** 보이지 않는 글자(줄바꿈 말고의 제어 문자 · 줄 구분 문자 · 방향 바꿈 문자)가 있으면 true. */
function hasHiddenChar(s, { allowNewline = false } = {}) {
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (c === 10 && allowNewline) continue;
    if (c < 32 || c === 127) return true;
    if (c === 0x2028 || c === 0x2029) return true;
    if ((c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0xfeff) return true;
  }
  return false;
}

/**
 * 운영자가 쓴 공지(파일 내용)를 검사한다. 서버 표의 check 와 창의 계약을 올리기 전에 미리 본다.
 * @returns {{ ok: boolean, errors: string[], notice: object|null }} notice = 다듬은 값(id 없음)
 */
export function validateNotice(input, { today = todayKst() } = {}) {
  const errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['공지 파일은 JSON 객체여야 합니다'], notice: null };
  for (const k of Object.keys(input)) if (!INPUT_KEYS.includes(k)) errors.push(`모르는 키: ${k} (쓸 수 있는 키 = ${INPUT_KEYS.join(', ')})`);
  const str = (k) => {
    const v = input[k];
    if (v == null) return '';
    if (typeof v !== 'string') { errors.push(`${k}: 글자여야 합니다`); return ''; }
    return v;
  };
  const kind = str('kind').trim();
  const title = str('title').trim();
  const body = str('body').replace(/\r\n?/g, '\n').trim();
  const link = str('link').trim();
  const starts = str('starts').trim();
  const ends = str('ends').trim();
  const below = str('below').trim();

  if (!KINDS.includes(kind)) errors.push(`kind: ${KINDS.join(' 또는 ')} 가운데 하나여야 합니다`);

  if (!title) errors.push('title: 비어 있습니다');
  else {
    if (title.length > MAX_TITLE) errors.push(`title: ${title.length}자 — ${MAX_TITLE}자 안이어야 합니다`);
    if (hasHiddenChar(title)) errors.push('title: 줄바꿈 · 보이지 않는 글자를 넣을 수 없습니다');
  }

  if (!body) errors.push('body: 비어 있습니다');
  else {
    if (body.length > MAX_BODY) errors.push(`body: ${body.length}자 — ${MAX_BODY}자 안이어야 합니다`);
    if (hasHiddenChar(body, { allowNewline: true })) errors.push('body: 글자와 줄바꿈만 넣을 수 있습니다(보이지 않는 글자가 있음)');
    const nl = body.split('\n').length - 1;
    if (nl > MAX_BODY_NEWLINES) errors.push(`body: 줄바꿈 ${nl}번 — ${MAX_BODY_NEWLINES}번까지입니다`);
  }

  if (link) {
    let host = null;
    try { const u = new URL(link); host = u.protocol === 'https:' && !u.username && !u.password && !u.port ? u.hostname : null; } catch { host = null; }
    if (!link.startsWith(LINK_PREFIX) || host !== 'iris-workspace.com') errors.push(`link: 비우거나 ${LINK_PREFIX} 로 시작하는 주소여야 합니다`);
    else if (link.length > MAX_LINK) errors.push(`link: ${link.length}자 — ${MAX_LINK}자 안이어야 합니다`);
    else if (hasHiddenChar(link) || /\s/.test(link)) errors.push('link: 빈칸 · 보이지 않는 글자를 넣을 수 없습니다');
  }

  const s = dayNumber(starts), e = dayNumber(ends);
  if (s == null) errors.push('starts: YYYY-MM-DD 모양의 실제 날짜여야 합니다');
  if (e == null) errors.push('ends: YYYY-MM-DD 모양의 실제 날짜여야 합니다');
  if (s != null && e != null) {
    const span = daysBetween(starts, ends);
    if (span < 0) errors.push('기간: 끝나는 날이 시작하는 날보다 앞입니다');
    else if (span > MAX_SPAN_DAYS) errors.push(`기간: 시작부터 끝까지 ${span}일 — ${MAX_SPAN_DAYS}일까지입니다`);
    if (today && dayNumber(today) != null && e < dayNumber(today)) errors.push(`기간: 이미 끝난 날짜입니다(오늘 ${today})`);
  }

  if (below && !VERSION_RE.test(below)) errors.push('below: 비우거나 숫자.숫자.숫자 모양이어야 합니다(예: 2.108.0)');

  const notice = { kind, title, body, link, starts, ends, below };
  if (!errors.length) {
    // id 자리에 실제와 같은 길이의 값을 넣어 서명될 글의 길이를 미리 잰다.
    const len = signedText({ id: 'N-00000000-000000', ...notice }).length;
    if (len > MAX_SIGNED) errors.push(`서명될 글이 ${len}자 — ${MAX_SIGNED}자 안이어야 합니다`);
  }
  return { ok: errors.length === 0, errors, notice: errors.length ? null : notice };
}

/** 공지 번호: N-YYYYMMDD-xxxxxx (날짜 = 만든 날의 서울 날짜, 뒤 = 무작위 16진수 6자). */
export function makeNoticeId(now = new Date(), rand = crypto.randomBytes(3)) {
  return `N-${todayKst(now).replace(/-/g, '')}-${Buffer.from(rand).toString('hex').slice(0, 6).padEnd(6, '0')}`;
}

/** 서명될 글. 키 순서 = NOTICE_KEYS, 공백 없는 JSON 한 줄. 빠진 값은 ''(계약: link · below 는 '' 일 수 있다). */
export function signedText(notice) {
  if (!ID_RE.test(String(notice?.id || ''))) throw new Error('signedText: id 모양이 N-YYYYMMDD-xxxxxx 가 아닙니다');
  const o = {};
  for (const k of NOTICE_KEYS) o[k] = notice[k] == null ? '' : String(notice[k]);
  return JSON.stringify(o);
}

/** signed 글을 다시 객체로. 키와 순서가 계약과 다르면 null. */
export function parseSigned(text) {
  let o; try { o = JSON.parse(text); } catch { return null; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const keys = Object.keys(o);
  if (keys.length !== NOTICE_KEYS.length || keys.some((k, i) => k !== NOTICE_KEYS[i])) return null;
  return o;
}

/** 오늘 기준 상태: live(지금 떠 있음) · upcoming(예정) · ended(끝남). */
export function noticeState(n, today = todayKst()) {
  if (today < n.starts) return 'upcoming';
  if (today > n.ends) return 'ended';
  return 'live';
}

/** 터미널에서 차지하는 칸 수(한글 · 한자 · 전각 = 2칸). */
export function displayWidth(s) {
  let w = 0;
  for (const ch of String(s)) {
    const c = ch.codePointAt(0);
    const wide = (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3)
      || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60)
      || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) || (c >= 0x20000 && c <= 0x3fffd);
    w += wide ? 2 : 1;
  }
  return w;
}

/** 한 줄을 칸 수에 맞춰 여러 줄로 나눈다(빈칸에서 먼저, 없으면 글자 사이에서). */
export function wrapLine(line, width) {
  const out = [];
  let cur = '', curW = 0, lastSpace = -1;
  for (const ch of String(line)) {
    const w = displayWidth(ch);
    if (curW + w > width && cur) {
      if (ch !== ' ' && lastSpace > 0) { out.push(cur.slice(0, lastSpace)); cur = cur.slice(lastSpace + 1); curW = displayWidth(cur); }
      else { out.push(cur); cur = ''; curW = 0; }
      lastSpace = -1;
      if (ch === ' ') continue;
    }
    if (ch === ' ') lastSpace = cur.length;
    cur += ch; curW += w;
  }
  out.push(cur);
  return out;
}

/**
 * IRIS 창 위쪽에 띠로 보일 모습을 글자로 그린다(실제 색 · 글꼴은 창이 정한다 — 여기서는 글의 배치와 길이만 본다).
 * 여러 줄 문자열을 돌려준다. 상자는 어느 콘솔에서나 줄이 맞게 ASCII 로만 그린다.
 */
export function renderBand(notice, { width = 64, today = todayKst() } = {}) {
  const inner = Math.max(24, width - 4);
  const lines = [];
  for (const l of wrapLine(`[${KIND_LABEL[notice.kind] || notice.kind}] ${notice.title}`, inner)) lines.push(l);
  lines.push('');
  for (const para of String(notice.body).split('\n')) for (const l of wrapLine(para, inner)) lines.push(l);
  if (notice.link) { lines.push(''); for (const l of wrapLine(`자세히 보기 -> ${notice.link}`, inner)) lines.push(l); }
  const bar = `+${'-'.repeat(inner + 2)}+`;
  const box = [bar, ...lines.map((l) => `| ${l}${' '.repeat(Math.max(0, inner - displayWidth(l)))} |`), bar];
  const span = daysBetween(notice.starts, notice.ends) + 1;
  const state = { live: '지금 올리면 바로 나갑니다', upcoming: `${notice.starts} 부터 나갑니다`, ended: '이미 끝난 기간입니다' }[noticeState(notice, today)];
  const foot = [
    `  기간  ${notice.starts} ~ ${notice.ends} (${span}일) — ${state}`,
    `  대상  ${notice.below ? `IRIS 창의 판이 ${notice.below} 보다 낮은 PC 만` : '모든 PC'}`,
    `  길이  제목 ${notice.title.length}/${MAX_TITLE}자 · 본문 ${notice.body.length}/${MAX_BODY}자`,
  ];
  return [...box, ...foot].join('\n');
}
