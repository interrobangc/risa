-- A reply's text so far (offload-hub-turns-3): one row per session while a Codex session's
-- reply streams. MACHINE, PROJECT and SESSION (the Risa session name) are the key; RUN the
-- tool's own thread id, N the turn number the finished item will take; TEXT at most 64 KB (cut
-- with a marker, as turns are); UPDATED_AT when the hub last took it. Written only by
-- loops/store/hub-turns.ts (turns.draft; turns.append deletes a draft its turns overtake; rows
-- not updated for a day are deleted); fleet_read.session_drafts is its read view. Add-only.
create table if not exists session_drafts (
  machine text not null,
  project text not null,
  session text not null,
  run text not null,
  n int not null,
  text text not null,
  updated_at timestamptz not null default now(),
  primary key (machine, project, session)
);

create schema if not exists fleet_read;

create or replace view fleet_read.session_drafts as
select machine, project, session, run, n, text, updated_at
from public.session_drafts;
