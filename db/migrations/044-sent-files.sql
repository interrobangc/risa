-- The files agents sent the user with their program's send-a-file tool (files-in-chat, RISA-6387), as each machine's
-- courier copies them: written only by loops/messaging/hub-sent-files.ts, and only for the projects of
-- console_projects. Add-only.

-- One row a file, kept 30 days from AT. ID is the first 32 hex characters of the SHA-256 of the JSON array of project,
-- session, ENTRY (the program's own id for the message that sent it) and N, its place in that call from 0. NAME is its
-- base name alone, TYPE one of four picture types as its bytes tell, else null, CAPTION what the agent wrote of it.
-- STATE: kept, its copy was stored; too-big and no-room, over a limit; unreadable, it was gone, changed or not a file.
create table if not exists sent_files (
  id text primary key,
  project text not null,
  session text not null,
  conversation text not null,
  entry text not null,
  n int not null,
  at timestamptz not null,
  machine text not null,
  name text not null,
  type text,
  size bigint,
  caption text,
  state text not null check (state in ('kept', 'too-big', 'no-room', 'unreadable')),
  added_at timestamptz not null default now()
);

create index if not exists sent_files_conversation on sent_files (conversation, at);
create index if not exists sent_files_age on sent_files (at);

-- A kept file's copy, 14 days from its AT. Unlogged on purpose: the nightly dump leaves its rows out, and a crash of the
-- database empties it, after which the file reads `lost`.
create unlogged table if not exists sent_file_bytes (
  id text primary key,
  data bytea not null
);
-- Read in pieces, each without the whole being unpacked.
alter table sent_file_bytes alter column data set storage external;

create schema if not exists fleet_read;

create or replace view fleet_read.sent_files as
select f.id, f.project, f.session, f.conversation, f.entry, f.n, f.at, f.machine, f.name, f.type, f.size, f.caption,
  case
    when f.state <> 'kept' then f.state
    when f.at < now() - interval '14 days' then 'expired'
    when not exists (select 1 from public.sent_file_bytes b where b.id = f.id) then 'lost'
    else f.state
  end as state,
  f.added_at
from public.sent_files f;

create or replace view fleet_read.sent_file_bytes as
select b.id, b.data as bytes
from public.sent_file_bytes b join public.sent_files f on f.id = b.id
where f.state = 'kept' and f.at >= now() - interval '14 days';
