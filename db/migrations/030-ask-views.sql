-- The console's question list, read from the hub (hub-ask-views, RISA-5393). Read-only for the
-- console; the read role's default privileges cover both views. Add-only.
create schema if not exists fleet_read;

-- One row per open ask: not archived, not dismissed (done_at), and a report or a question with no
-- answer yet. `blocks` is as the asker filed it, null when it said nothing (Risa reads that as `now`).
-- `card` and `default_at` never throw, as one odd document would fail the whole list: a card that
-- isn't true is false, a default time not written as Risa writes one (UTC, to the second or finer),
-- or on a day its month lacks, is null. Checked by hand: pg_input_is_valid needs Postgres 16. Digits are
-- [0-9], as an ICU collation's \d takes other scripts' digits, which the cast refuses.
create or replace view fleet_read.asks_open as
select
  a.project,
  a.id,
  a.kind,
  a.ask->>'topic' as topic,
  a.ask->>'session' as session,
  a.ask->>'text' as text,
  a.ask->'options' as options,
  a.ask->>'recommended' as recommended,
  a.ask->>'blocks' as blocks,
  coalesce(a.ask->'card' = 'true'::jsonb, false) as card,
  a.asked_at,
  case
    when a.ask->>'defaultAt' ~ '^[1-9][0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{1,6})?Z$'
    then case
      when substr(a.ask->>'defaultAt', 9, 2)::int <= extract(
        day from (substr(a.ask->>'defaultAt', 1, 7) || '-01')::date + interval '1 month' - interval '1 day'
      )
      then (a.ask->>'defaultAt')::timestamptz
    end
  end as default_at,
  a.machine
from public.asks a
where a.archived_at is null
  and a.done_at is null
  and (a.kind = 'report' or (a.kind = 'question' and a.ask->>'answeredAt' is null));

-- One row per report message the tender holds now: the rule of leftToTender
-- (loops/attention/report-hold.ts) with the standard REPORT_MIN, 30 minutes, by the hub's clock;
-- loops/commands/held-view.test.mjs puts the same cases through both. A mailbox is one machine's,
-- so the coordinator and the tender must both be live there: an unexpired presence fact of that
-- session and store, whose session record is of the kind of the same name (isUp,
-- loops/sessions/coordinator-live.ts). A presence fact's store is what mail is keyed by; its key
-- (`<config name>/<session>`) is the record's.
create or replace view fleet_read.reports_held as
select
  m.to_project as project,
  'm' || m.num as id,
  case when jsonb_typeof(m.record->'from') = 'object' then m.record->'from' end as sender,
  m.sent_at,
  'tender'::text as holder,
  w.hand_over_at,
  m.box_machine as machine
from public.messages m
cross join lateral (select m.sent_at + interval '30 minutes' as hand_over_at) w
where m.box = ''
  and m.read_at is null
  and m.dropped_at is null
  and jsonb_typeof(m.record->'text') = 'string'
  and m.record->>'text' ~ '^Report \([^)\n]+\) from '
  and w.hand_over_at > now()
  and (
    select count(distinct p.fact->>'session')
    from public.machine_facts p
    join public.machine_facts r
      on r.machine = p.machine and r.key = p.key and r.kind = 'session-record' and r.expires_at > now()
    where p.kind = 'presence'
      and p.expires_at > now()
      and p.machine = m.box_machine
      and jsonb_typeof(p.fact->'store') = 'string'
      and p.fact->>'store' = m.to_project
      and jsonb_typeof(p.fact->'session') = 'string'
      and p.fact->>'session' in ('coordinator', 'tender')
      and jsonb_typeof(r.fact->'kind') = 'string'
      and r.fact->>'kind' = p.fact->>'session'
  ) = 2;
