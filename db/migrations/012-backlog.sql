-- A project's backlog on the hub (fleet-backlog): its current state only, no history
-- (loops/store/hub-ops.mjs backlog.*).
--
-- backlog_projects: one row per project. rev is raised by each write, which names the rev it
-- read; preamble and archive_preamble are the backlog and archive files' text above their
-- items, the topic table taken out; live_at is when the project went live (its first write or
-- its confirm); queues holds the highest queue number applied per queue key.
create table if not exists backlog_projects (
  project text primary key,
  rev bigint not null default 0,
  preamble text not null default '',
  archive_preamble text not null default '',
  live_at timestamptz,
  queues jsonb not null default '{}'
);

-- backlog_items: one row per item, keyed by the id's number; notes is the item's notes as
-- one text, as the file keeps them.
create table if not exists backlog_items (
  project text not null,
  n integer not null,
  id text not null,
  type text,
  title text,
  status text,
  prd text,
  owner text,
  "commit" text,
  waits text,
  notify text,
  notes text,
  archived boolean not null default false,
  primary key (project, n)
);

create index if not exists backlog_items_archived on backlog_items (project, archived);

-- backlog_topics: the topic table's rows, the archive's apart; pos is the row's place in its
-- table's order.
create table if not exists backlog_topics (
  project text not null,
  topic text not null,
  archived boolean not null default false,
  pos integer not null,
  flags jsonb,
  held jsonb,
  "after" jsonb,
  hot jsonb,
  notes text,
  review jsonb,
  primary key (project, archived, topic)
);
