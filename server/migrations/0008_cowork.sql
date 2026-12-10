-- IRIS Hub · © 2026 Sejun Ham (함세준) · MIT · https://feynman520.github.io/card/#home
-- 0008: 협업 편지(Agent Cowork — 각자의 아이리스끼리 주고받는 편지)를 messages 표가 받게 한다.
--   · 편지 종류에 cowork 를 더한다(글 text · 파일 file · 협업 cowork).
--   · 협업 편지는 글과 같이 파일 자리(file_path)가 비어 있어야 한다.
--   · 허브 판(meta.schema_version)을 2 로 올린다 — 협업 줄을 모르는 옛 모듈(hub.max = 1)은 "판이 맞지 않는다"고 알리고 멈춘다.
--     (옛 모듈이 그대로 붙으면 협업 줄을 "모르는 종류"로 받아 "받았다"고 표시해 버려 협업 편지가 사라진다.)
-- 내용은 다른 편지와 똑같이 암호문이고 길이 한도(40000자)도 그대로다. 서버는 읽지 못한다.
-- 적용 전 확인(2026-12-11): 검사 이름 = messages_kind_check · messages_kind_file_path, messages 0줄.

begin;

alter table public.messages drop constraint if exists messages_kind_check;
alter table public.messages add constraint messages_kind_check
  check (kind in ('text', 'file', 'cowork'));

alter table public.messages drop constraint if exists messages_kind_file_path;
alter table public.messages add constraint messages_kind_file_path
  check ((kind in ('text', 'cowork') and file_path is null) or (kind = 'file' and file_path is not null));

insert into public.meta(key, value) values ('schema_version', '2') on conflict (key) do update set value = excluded.value;
insert into public.meta(key, value) values ('cowork', '0008') on conflict (key) do update set value = excluded.value;

commit;
