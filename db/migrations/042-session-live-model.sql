-- The model each live session really runs on, as its full id, beside the one it was started with (RISA-6329).
-- Read-only for the console; the read role's default privileges cover it. Add-only.

-- 023's view with one more column, LIVE_MODEL: null from a machine on an older release. The rows stay as they were.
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
  f.seen_at,
  case when jsonb_typeof(f.fact->'liveModel') = 'string' then f.fact->>'liveModel' end as live_model
from public.machine_facts f
where f.kind = 'presence' and f.expires_at > now();
