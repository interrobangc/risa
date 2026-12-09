-- A project's asks on the hub (fleet-state-3): one row per project and id
-- (loops/store/hub-ops.mjs asks.*). ask is the whole ask document as its file holds it (its id
-- included); kind, asked_at and done_at are copied from it for queries; machine is the one
-- that filed or imported it; archived_at is set when the tidy archives it (nothing deletes an
-- ask); rev is raised by each update, which names the rev it read.
create table if not exists asks (
  project text not null,
  id text not null,
  machine text not null,
  kind text not null,
  asked_at timestamptz,
  done_at timestamptz,
  archived_at timestamptz,
  rev integer not null default 1,
  ask jsonb not null,
  primary key (project, id)
);

-- A project's unarchived asks, as asks.list reads them.
create index if not exists asks_open on asks (project) where archived_at is null;

-- ask_seq: the last ask number given out for each project, never reused, as answer_seq is;
-- home_at is when the project's first import (its home machine's folder) happened.
create table if not exists ask_seq (
  project text primary key,
  n integer not null,
  home_at timestamptz
);
