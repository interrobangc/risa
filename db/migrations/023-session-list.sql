-- The console's session list (offload-hub-turns-2): one row per unexpired machine fact of kind
-- `presence`, a live session with its stable id, run, tool, model, account, context use, store and
-- presence. Each field is guarded by jsonb_typeof, as session_tails is (019-session-tails.sql), and
-- `machine` is the fact's. Read-only for the console; the read role's default privileges cover it.
-- Add-only.
create schema if not exists fleet_read;

create or replace view fleet_read.session_list as
select
  f.machine,
  f.key,
  case when jsonb_typeof(f.fact->'id') = 'string' then f.fact->>'id' end as id,
  case when jsonb_typeof(f.fact->'project') = 'string' then f.fact->>'project' end as project,
  case when jsonb_typeof(f.fact->'session') = 'string' then f.fact->>'session' end as session,
  case when jsonb_typeof(f.fact->'run') = 'string' then f.fact->>'run' end as run,
  case when jsonb_typeof(f.fact->'tool') = 'string' then f.fact->>'tool' end as tool,
  case when jsonb_typeof(f.fact->'model') = 'string' then f.fact->>'model' end as model,
  case when jsonb_typeof(f.fact->'account') = 'string' then f.fact->>'account' end as account,
  case when jsonb_typeof(f.fact->'context') = 'object' then f.fact->'context' end as context,
  case when jsonb_typeof(f.fact->'store') = 'string' then f.fact->>'store' end as store,
  case when jsonb_typeof(f.fact->'presence') = 'string' then f.fact->>'presence' end as presence,
  case when jsonb_typeof(f.fact->'since') = 'string' then f.fact->>'since' end as since,
  f.seen_at
from public.machine_facts f
where f.kind = 'presence' and f.expires_at > now();
