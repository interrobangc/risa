-- What an agent's conversation holds, as the machine's courier reads it from the program's own file
-- (realtime-chat-turns-2, RISA-5549): written only by loops/messaging/hub-run-turns.ts, and only for the projects of
-- console_projects. The tender's session_turns stays beside it. Add-only.

-- One row per text of a CONVERSATION, in the order of SEQ. ENTRY is the program's own id for the message and BLOCK the
-- text's place in it; TEXT_HASH, of the whole text, keeps two texts under one id apart. RUN is the launch's id.
-- ROLE: user and assistant; mail, a phone message that entered here, TEXT its ids and never its words; unreadable, a
-- line that couldn't be read; uncaptured, a finished answer that never reached the file. The last two have no TEXT.
-- AT is the file's own time, null when it gives none.
create table if not exists run_turns (
  seq bigserial primary key,
  project text not null,
  session text not null,
  conversation text not null,
  machine text not null,
  run text not null,
  entry text not null,
  block int not null,
  role text not null check (role in ('user', 'assistant', 'mail', 'unreadable', 'uncaptured')),
  text text,
  text_hash text not null,
  at timestamptz,
  added_at timestamptz not null default now(),
  unique (project, session, entry, block, text_hash)
);

create index if not exists run_turns_conversation on run_turns (conversation, seq);
create index if not exists run_turns_age on run_turns ((coalesce(at, added_at)));

-- How far each conversation's file is stored: POSITION, a byte offset, moves in the transaction that stores the turns
-- before it. CAUGHT_UP_AT: when its end was first reached. CLOSED_AT: the file's last write, once its run was over and
-- it was read to the end; null while a run holds it. PUBLISHED_AT: the last append.
create table if not exists run_logs (
  conversation text primary key,
  project text not null,
  session text not null,
  machine text not null,
  run text not null,
  position bigint not null default 0,
  caught_up_at timestamptz,
  closed_at timestamptz,
  published_at timestamptz not null default now()
);

create schema if not exists fleet_read;

create or replace view fleet_read.run_turns as
select seq, project, session, conversation, machine, run, entry, block, role, text, at, added_at
from public.run_turns;

create or replace view fleet_read.run_logs as
select conversation, project, session, machine, run, caught_up_at, closed_at, published_at
from public.run_logs;
