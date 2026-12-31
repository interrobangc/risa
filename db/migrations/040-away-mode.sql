-- Away mode for the console to read (away-mode-1, RISA-5792): the fleet's one switch, the row of `records` that
-- loops/sessions/away.ts alone writes. No row: never set, which is off. Each field out of the document is guarded by
-- jsonb_typeof, so one of the wrong type is null and the view still answers: a null is_on is "not known", never off.
-- Read-only; the read role's default privileges cover the view. Add-only.
create schema if not exists fleet_read;

create or replace view fleet_read.away_mode as
select
  case when jsonb_typeof(r.record->'on') = 'boolean' then (r.record->>'on')::boolean end as is_on,
  -- 037's rule for a time as Risa writes one, else null.
  case when jsonb_typeof(r.record->'since') = 'string' then public.ask_time(r.record->>'since') end as since,
  r.at,
  case when jsonb_typeof(r.record->'why') = 'string' then r.record->>'why' end as why,
  case when jsonb_typeof(r.record->'by'->'machine') = 'string' then r.record->'by'->>'machine' end as set_by_machine,
  case when jsonb_typeof(r.record->'by'->'project') = 'string' then r.record->'by'->>'project' end as set_by_project,
  case when jsonb_typeof(r.record->'by'->'session') = 'string' then r.record->'by'->>'session' end as set_by_session,
  case when jsonb_typeof(r.record->'by'->'role') = 'string' then r.record->'by'->>'role' end as set_by_role,
  case when jsonb_typeof(r.record->'cards'->'project') = 'string' then r.record->'cards'->>'project' end as cards_project,
  case when jsonb_typeof(r.record->'cards'->'session') = 'string' then r.record->'cards'->>'session' end as cards_session
from public.records r
where r.kind = 'away-mode' and r.key = 'fleet';

-- Each write of the row notifies channel `away` with its key, whichever release wrote it. The function lives in
-- public, as fleet_read holds views only.
create or replace function public.notify_away_mode() returns trigger
language plpgsql as $$
begin
  perform pg_notify('away', new.key);
  return null;
end;
$$;

drop trigger if exists records_away_mode on public.records;

create trigger records_away_mode
  after insert or update on public.records
  for each row
  when (new.kind = 'away-mode')
  execute function public.notify_away_mode();
