-- Phone chat's own mailbox (realtime-chat-courier-1, RISA-5548): written only by
-- loops/messaging/hub-console.ts. No wait, listing, tender or pickup of the shared mailbox reads it.
-- Add-only.

-- One row per console message. The envelope: VERSION, PATH, PROJECT, RECIPIENT (a session's name), TEXT, SENT_AT,
-- SIG; null on a row a cancel made before its send came. STATE: queued, claimed, and the ends cancelled, expired,
-- refused, rejected; REASON says why it ended. The claim: the MACHINE, SESSION, RUN (a launch's id) and
-- CONVERSATION that took it, and TAKE_TOKEN, the random name its hand gave the take. SEEN_AT: it was read
-- in the conversation. UNANSWERED_AT: the turn that held it never ended, so it may not have been answered.
create table if not exists console_mail (
  id text primary key,
  version int,
  path text,
  project text not null,
  recipient text,
  text text,
  sent_at timestamptz not null,
  sig text,
  state text not null check (state in ('queued', 'claimed', 'cancelled', 'expired', 'refused', 'rejected')),
  reason text,
  queued_at timestamptz not null default now(),
  ended_at timestamptz,
  machine text,
  session text,
  run text,
  conversation text,
  claimed_at timestamptz,
  take_token text,
  seen_at timestamptz,
  unanswered_at timestamptz
);

create index if not exists console_mail_queued on console_mail (project, recipient, queued_at)
  where state = 'queued';
create index if not exists console_mail_token on console_mail (take_token) where take_token is not null;

-- The projects whose console messages take this path.
create table if not exists console_projects (
  project text primary key,
  switched_at timestamptz not null default now()
);

-- One row per machine's courier. BEAT_AT is its last beat, DOOR_AT its last good hub call, KEY_PRINT the
-- fingerprint of its console key (null: none), RUNS the live sessions there.
create table if not exists couriers (
  machine text primary key,
  release text,
  started_at timestamptz,
  beat_at timestamptz not null default now(),
  door_at timestamptz,
  key_print text,
  runs jsonb not null default '[]'
);

-- The one (project, name) a conversation belongs to: the first that bound it.
create table if not exists console_conversations (
  conversation text primary key,
  project text not null,
  name text not null,
  bound_at timestamptz not null default now()
);

create schema if not exists fleet_read;

create or replace view fleet_read.console_mail as
select id, version, path, project, recipient, text, sent_at, state, reason, queued_at, ended_at,
  machine, session, run, conversation, claimed_at, seen_at, unanswered_at
from public.console_mail;

create or replace view fleet_read.console_projects as
select project, switched_at from public.console_projects;

create or replace view fleet_read.couriers as
select machine, release, started_at, beat_at, door_at, key_print, runs from public.couriers;
