-- The turn log (offload-hub-turns-2): one row per turn of a session's run. SEQ is the reader's
-- cursor; MACHINE, PROJECT and SESSION (the Risa session name) name the session, RUN the tool's
-- own session or thread id, N the turn's order within its run from 0; ROLE user or assistant;
-- TEXT at most 64 KB (cut with a marker); AT the transcript's time, null when it has none;
-- ADDED_AT when the hub took it. Written only by loops/store/hub-turns.ts (turns.append, which
-- also trims rows past 30 days); fleet_read.session_turns is its read view. Add-only.
create table if not exists session_turns (
  seq bigserial primary key,
  machine text not null,
  project text not null,
  session text not null,
  run text not null,
  n int not null,
  role text not null,
  text text not null,
  at timestamptz,
  added_at timestamptz not null default now(),
  unique (machine, project, session, run, n)
);

create index if not exists session_turns_paging on session_turns (project, session, seq);

create index if not exists session_turns_added on session_turns (added_at);

create schema if not exists fleet_read;

create or replace view fleet_read.session_turns as
select seq, machine, project, session, run, n, role, text, at, added_at
from public.session_turns;
