// IRIS Hub · © 2026 Sejun Ham (함세준) · MIT · https://feynman520.github.io/card/#home
// 관리자 화면(0007_admin)의 운영 도구가 쓰는 순수 함수 — 네트워크 · 파일을 건드리지 않는다. 쓰는 곳 = server/ops/admin.mjs, 시험 = test/admin.test.mjs.

export const SNAPSHOT_KINDS = Object.freeze(['laptop', 'ledger']);
export const SNAPSHOT_MAX_BYTES = 250000; // 표의 상한(300,000)보다 조금 작게 — 넘으면 올리기 전에 멈춘다
const EMAIL_RE = /^[^\s@'"\\]{1,64}@[A-Za-z0-9.-]{1,180}\.[A-Za-z]{2,24}$/;
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** 이메일 모양을 확인하고 소문자로. 틀리면 멈춘다. */
export function cleanEmail(email) {
  const e = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!EMAIL_RE.test(e)) throw new Error('--email <관리자로 둘 계정의 이메일> 이 필요합니다(모양이 맞지 않습니다)');
  return e;
}

/** 화면 · 기록에 적을 때 쓰는 가린 이메일(se***@gm***.com). */
export function maskEmail(email) {
  const [name, domain = ''] = String(email || '').split('@');
  const dot = domain.lastIndexOf('.');
  const host = dot > 0 ? domain.slice(0, dot) : domain, tld = dot > 0 ? domain.slice(dot) : '';
  return `${name.slice(0, 2)}***@${host.slice(0, 2)}***${tld}`;
}

/** 그 이메일의 계정을 관리자 명단에 넣는다(계정이 없으면 0줄). 돌려주는 값 = 넣은(또는 이미 있던) 줄 수. */
export function buildAddSql(email) {
  const e = cleanEmail(email);
  return `with u as (select id from auth.users where lower(email) = ${lit(e)}),
ins as (insert into public.admins(user_id) select id from u on conflict (user_id) do nothing returning 1)
select (select count(*) from u)::int as accounts, (select count(*) from ins)::int as added`;
}

export function buildRemoveSql(email) {
  const e = cleanEmail(email);
  return `with del as (delete from public.admins a using auth.users u where u.id = a.user_id and lower(u.email) = ${lit(e)} returning 1)
select count(*)::int as removed from del`;
}

/** 명단 보기 — 이메일은 SQL 이 돌려주고, 화면에 찍을 때 maskEmail 로 가린다. */
export const LIST_SQL = 'select u.email, a.added_at from public.admins a join auth.users u on u.id = a.user_id order by a.added_at';

/** 요약에 실으면 안 되는 것(이메일 · 열쇠 모양)을 찾는다. 있으면 그 자리의 이름들을 돌려준다. */
export function findSensitive(value, path = '$') {
  const found = [];
  const walk = (v, p) => {
    if (typeof v === 'string') {
      if (/[^\s@]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/.test(v)) found.push(`${p}: 이메일 모양`);
      else if (/\beyJ[A-Za-z0-9_-]{10,}\./.test(v) || /\bsb_(secret|publishable)_/.test(v) || /\bsbp_[0-9a-f]{20,}/.test(v)) found.push(`${p}: 열쇠 모양`);
      else if (/[A-Za-z0-9+/=_-]{48,}/.test(v)) found.push(`${p}: 긴 무작위 글(열쇠일 수 있음)`);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${p}.${k}`);
  };
  walk(value, path);
  return found;
}

/** 요약 한 건을 올리는 SQL(있으면 바꾼다). 종류 · 크기 · 실으면 안 되는 것을 먼저 본다. */
export function buildPushSql(kind, body) {
  if (!SNAPSHOT_KINDS.includes(kind)) throw new Error(`--kind 는 ${SNAPSHOT_KINDS.join(' · ')} 가운데 하나입니다`);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('요약은 JSON 객체여야 합니다');
  const bad = findSensitive(body);
  if (bad.length) throw new Error(`요약에 실으면 안 되는 것이 있어 올리지 않습니다: ${bad.slice(0, 3).join(' / ')}`);
  const json = JSON.stringify(body);
  if (Buffer.byteLength(json, 'utf8') > SNAPSHOT_MAX_BYTES) throw new Error(`요약이 너무 큽니다(${Buffer.byteLength(json, 'utf8')}바이트 — 상한 ${SNAPSHOT_MAX_BYTES})`);
  let tag = 'irisad';
  for (let i = 1; json.includes(`$${tag}$`); i += 1) tag = `irisad${i}`;
  return `insert into public.admin_snapshots(kind, body, updated_at) values (${lit(kind)}, $${tag}$${json}$${tag}$::jsonb, now())
on conflict (kind) do update set body = excluded.body, updated_at = excluded.updated_at
returning kind, pg_column_size(body) as bytes`;
}
