-- Session requests (fleet-state-4, RISA-1532): one row per request a hub-backed project files
-- (`session request`), written only through loops/store/hub-requests.ts (requests.create, list,
-- change, prune) by loops/sessions/session-requests.ts. ID is r<n>, n from session_request_ids;
-- MACHINE the machine that filed it (the one that opens it); STATE the record's state (pending,
-- opened, refused, failed, cancelled); RECORD the request's document, the brief's text in it;
-- CHANGED_AT when it last changed, the compare-and-set's mark. A settled row goes a day after.
create table if not exists session_requests (
  project text not null,
  id text not null,
  machine text not null,
  state text not null,
  record jsonb not null,
  changed_at timestamptz not null default clock_timestamp(),
  primary key (project, id)
);

create sequence if not exists session_request_ids;
