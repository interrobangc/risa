-- The console's view of what an agent said (session-tail): one row per unexpired machine fact of
-- kind `tail`, a live session's last typed prompts and text answers. Each text field is guarded by
-- jsonb_typeof, as console_activity is (015-messages-protocol.sql), and `turns` reads as [] unless
-- it is an array. Read-only for the console; the read role's default privileges cover it. Add-only.
create schema if not exists fleet_read;

create or replace view fleet_read.session_tails as
select
  f.machine,
  f.key,
  case when jsonb_typeof(f.fact->'project') = 'string' then f.fact->>'project' end as project,
  case when jsonb_typeof(f.fact->'session') = 'string' then f.fact->>'session' end as session,
  case when jsonb_typeof(f.fact->'turns') = 'array' then f.fact->'turns' else '[]'::jsonb end as turns,
  f.seen_at
from public.machine_facts f
where f.kind = 'tail' and f.expires_at > now();
