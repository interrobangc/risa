-- The message protocol's hub state (direct-messaging): on messages, the hub's own marks (the
-- address stays in the record): seq, the hub's order (pickup reads by it, never by the
-- sender's clock); imported, a row the cutover copied from git (taken unsigned); read_at, the
-- addressed session's done; dropped_at and drop_reason, a row dropped unread (also stamped
-- taken). machine_keys holds each machine's published ed25519 public key (loops/store/hub-ops.mjs
-- keys.*). Two read views for the console (hub-readonly, as 007-read-views.sql): the replies
-- to it (rows to project `console`, never picked up) and each session's activity (machine
-- facts of kind `activity`, unexpired). Add-only.
alter table messages add column if not exists seq bigserial;
alter table messages add column if not exists imported boolean not null default false;
alter table messages add column if not exists read_at timestamptz;
alter table messages add column if not exists dropped_at timestamptz;
alter table messages add column if not exists drop_reason text;

create index if not exists messages_untaken_seq on messages (to_project, seq) where taken_at is null;

create table if not exists machine_keys (
  machine text primary key,
  public_key text not null,
  published_at timestamptz not null
);

create schema if not exists fleet_read;

create or replace view fleet_read.console_replies as
select
  m.id,
  m.seq,
  case when jsonb_typeof(m.record->'from'->'project') = 'string' then m.record->'from'->>'project' end as from_project,
  case when jsonb_typeof(m.record->'from'->'machine') = 'string' then m.record->'from'->>'machine' end as from_machine,
  case when jsonb_typeof(m.record->'from'->'session') = 'string' then m.record->'from'->>'session' end as from_session,
  case when jsonb_typeof(m.record->'inReplyTo') = 'string' then m.record->>'inReplyTo' end as in_reply_to,
  case when jsonb_typeof(m.record->'text') = 'string' then m.record->>'text' end as text,
  m.sent_at,
  m.record
from public.messages m
where m.to_project = 'console';

create or replace view fleet_read.console_activity as
select
  f.machine,
  f.key,
  case when jsonb_typeof(f.fact->'project') = 'string' then f.fact->>'project' end as project,
  case when jsonb_typeof(f.fact->'session') = 'string' then f.fact->>'session' end as session,
  case when jsonb_typeof(f.fact->'state') = 'string' then f.fact->>'state' end as state,
  case when jsonb_typeof(f.fact->'since') = 'string' then f.fact->>'since' end as since,
  f.seen_at,
  f.fact
from public.machine_facts f
where f.kind = 'activity' and f.expires_at > now();
