-- The session records and job records on the hub (fleet-state-4-2): one row per unexpired machine
-- fact of kind `session-record` (every session record, live, rotating or ended, without its
-- command, with its pending claim) and of kind `job` (every job record, without its log). Each
-- field is guarded by jsonb_typeof, as sessions is (007-read-views.sql); `fact` is the writer's
-- JSON whole. Read-only for the console; the read role's default privileges cover them. Add-only.
create schema if not exists fleet_read;

create or replace view fleet_read.session_records as
select
  f.machine,
  case when jsonb_typeof(f.fact->'project') = 'string' then f.fact->>'project' end as project,
  case when jsonb_typeof(f.fact->'name') = 'string' then f.fact->>'name' end as name,
  case when jsonb_typeof(f.fact->'role') = 'string' then f.fact->>'role' end as role,
  case when jsonb_typeof(f.fact->'model') = 'string' then f.fact->>'model' end as model,
  case when jsonb_typeof(f.fact->'ended') = 'string' then f.fact->>'ended' end as ended,
  f.seen_at,
  f.fact
from public.machine_facts f
where f.kind = 'session-record' and f.expires_at > now();

create or replace view fleet_read.jobs as
select
  f.machine,
  case when jsonb_typeof(f.fact->'project') = 'string' then f.fact->>'project' end as project,
  case when jsonb_typeof(f.fact->'id') = 'string' then f.fact->>'id' end as id,
  case when jsonb_typeof(f.fact->'state') = 'string' then f.fact->>'state' end as state,
  case when jsonb_typeof(f.fact->'started') = 'string' then f.fact->>'started' end as started,
  case when jsonb_typeof(f.fact->'owner') = 'string' then f.fact->>'owner' end as owner,
  case when jsonb_typeof(f.fact->'label') = 'string' then f.fact->>'label' end as label,
  f.seen_at,
  f.fact
from public.machine_facts f
where f.kind = 'job' and f.expires_at > now();
