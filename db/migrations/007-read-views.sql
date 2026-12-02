-- The read views (hub-readonly): the schema fleet_read and its seven views, the contract a
-- reader such as risa-console reads the hub through (loops/docs/hub.md, "Reading the hub").
-- A view's columns only grow, at the end; a name or type never changes; a change that can't
-- be made that way is a new view. A `record` or `fact` column is the writer's JSON whole,
-- its inside not part of the contract.
--
-- A value taken out of JSON is text, except pid, headroom and sessions (numeric) and
-- logged_in (boolean). Each is tested for its JSON type before it is taken, so a field
-- missing or of another type gives null, never an error.
create schema if not exists fleet_read;

create or replace view fleet_read.claims as
select project, topic, machine, account, state, at, renewed_at
from public.claims;

create or replace view fleet_read.messages as
select
  m.id,
  m.to_project,
  case when jsonb_typeof(m.record->'from'->'project') = 'string' then m.record->'from'->>'project' end as from_project,
  case when jsonb_typeof(m.record->'from'->'machine') = 'string' then m.record->'from'->>'machine' end as from_machine,
  case when jsonb_typeof(m.record->'from'->'session') = 'string' then m.record->'from'->>'session' end as from_session,
  case when jsonb_typeof(m.record->'to') = 'string' then m.record->>'to' end as to_address,
  case when jsonb_typeof(m.record->'text') = 'string' then m.record->>'text' end as text,
  m.sent_at,
  m.taken_at
from public.messages m;

create or replace view fleet_read.digests as
select
  r.key as project,
  case when jsonb_typeof(r.record->'machine') = 'string' then r.record->>'machine' end as machine,
  case when jsonb_typeof(r.record->'account') = 'string' then r.record->>'account' end as account,
  case when jsonb_typeof(r.record->'release') = 'string' then r.record->>'release' end as release,
  r.at,
  r.record
from public.records r
where r.kind = 'digest';

create or replace view fleet_read.machines as
select r.key as machine, r.at, r.record
from public.records r
where r.kind = 'machine';

create or replace view fleet_read.answers as
select
  a.project,
  a.n,
  case when jsonb_typeof(a.record->'id') = 'string' then a.record->>'id' end as id,
  case when jsonb_typeof(a.record->'kind') = 'string' then a.record->>'kind' end as kind,
  case when jsonb_typeof(a.record->'reply') = 'string' then a.record->>'reply' end as reply,
  case when jsonb_typeof(a.record->'by'->'machine') = 'string' then a.record->'by'->>'machine' end as by_machine,
  case when jsonb_typeof(a.record->'by'->'project') = 'string' then a.record->'by'->>'project' end as by_project,
  case when jsonb_typeof(a.record->'by'->'session') = 'string' then a.record->'by'->>'session' end as by_session,
  case when jsonb_typeof(a.record->'askedAt') = 'string' then a.record->>'askedAt' end as asked_at,
  a.applied,
  a.at
from public.answers a;

create or replace view fleet_read.sessions as
select
  f.machine,
  case when jsonb_typeof(f.fact->'pid') = 'number' then (f.fact->>'pid')::numeric end as pid,
  case when jsonb_typeof(f.fact->'account') = 'string' then f.fact->>'account' end as account,
  case when jsonb_typeof(f.fact->'project') = 'string' then f.fact->>'project' end as project,
  case when jsonb_typeof(f.fact->'name') = 'string' then f.fact->>'name' end as name,
  case when jsonb_typeof(f.fact->'kind') = 'string' then f.fact->>'kind' end as kind,
  case when jsonb_typeof(f.fact->'topic') = 'string' then f.fact->>'topic' end as topic,
  case when jsonb_typeof(f.fact->'dir') = 'string' then f.fact->>'dir' end as dir,
  case when jsonb_typeof(f.fact->'state') = 'string' then f.fact->>'state' end as state,
  case when jsonb_typeof(f.fact->'since') = 'string' then f.fact->>'since' end as since,
  case when jsonb_typeof(f.fact->'startedAt') = 'string' then f.fact->>'startedAt' end as started_at,
  f.seen_at,
  f.fact
from public.machine_facts f
where f.kind = 'session' and f.expires_at > now();

create or replace view fleet_read.accounts as
select
  f.machine,
  case when jsonb_typeof(f.fact->'name') = 'string' then f.fact->>'name' end as name,
  case when jsonb_typeof(f.fact->'fingerprint') = 'string' then f.fact->>'fingerprint' end as fingerprint,
  case when jsonb_typeof(f.fact->'loggedIn') = 'boolean' then (f.fact->>'loggedIn')::boolean end as logged_in,
  case when jsonb_typeof(f.fact->'plan') = 'string' then f.fact->>'plan' end as plan,
  case when jsonb_typeof(f.fact->'headroom') = 'number' then (f.fact->>'headroom')::numeric end as headroom,
  case when jsonb_typeof(f.fact->'stalledUntil') = 'string' then f.fact->>'stalledUntil' end as stalled_until,
  case when jsonb_typeof(f.fact->'readAt') = 'string' then f.fact->>'readAt' end as read_at,
  case when jsonb_typeof(f.fact->'sessions') = 'number' then (f.fact->>'sessions')::numeric end as sessions,
  f.seen_at,
  f.fact
from public.machine_facts f
where f.kind = 'account' and f.expires_at > now();
