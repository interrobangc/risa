-- Each console send's delivery state (offload-hub-turns-2): one row per console message
-- (the record's `via` is `console`, to a project other than `console`, as console_sends in
-- 018-console-sends.sql) with its console id, project, mailbox and number there (null until
-- filed), seq, its stamps, and its state by the rule its sender's own read uses (stateOf in
-- loops/store/hub-ops.ts): dropped, else read, else delivered (taken into a box), else queued.
-- Unlike console_sends it lists a send not yet filed, which is the queued one. An update
-- trigger on messages notifies channel `console` with the project whenever a console send's
-- taken_at, shown_at, read_at or dropped_at changes, whichever writer and release made the
-- change; its function lives in public, as fleet_read holds views only. Add-only.
create schema if not exists fleet_read;

create or replace view fleet_read.console_delivery as
select
  case when jsonb_typeof(m.record->'console'->'id') = 'string' then m.record->'console'->>'id' end as console_id,
  m.to_project as project,
  m.box,
  m.num,
  m.seq,
  m.sent_at,
  m.taken_at,
  m.shown_at,
  m.read_at,
  m.dropped_at,
  case
    when m.dropped_at is not null then 'dropped'
    when m.read_at is not null then 'read'
    when m.taken_at is not null then 'delivered'
    else 'queued'
  end as state
from public.messages m
where case when jsonb_typeof(m.record->'via') = 'string' then m.record->>'via' end = 'console'
  and m.to_project <> 'console';

create or replace function public.notify_console_delivery() returns trigger
language plpgsql as $$
begin
  perform pg_notify('console', new.to_project);
  return null;
end;
$$;

drop trigger if exists messages_console_delivery on public.messages;

create trigger messages_console_delivery
  after update on public.messages
  for each row
  when (
    new.record->>'via' = 'console'
    and new.to_project <> 'console'
    and (
      old.taken_at is distinct from new.taken_at
      or old.shown_at is distinct from new.shown_at
      or old.read_at is distinct from new.read_at
      or old.dropped_at is distinct from new.dropped_at
    )
  )
  execute function public.notify_console_delivery();
