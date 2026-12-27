-- Phone pushes from a console for a project that runs on another machine (console-push-far-home, RISA-5638):
-- which machine is each project's home, and the claim a console takes on a question before it pushes it. Add-only.

-- One row per project whose digest (written by its lead alone) can be read: MACHINE, the digest's; null while the
-- lead's lease, lapsed or not, names another one, as two machines then claim the project. The one place that says who
-- is home: fleet_read.asks_ranked and the claim (loops/attention/hub-pushes.ts) read it. In the public schema, as the
-- console's login can't read the tables under it.
create or replace view project_homes as
select
  d.key as project,
  case
    when exists (select 1 from public.leads l where l.project = d.key and l.machine <> d.record->>'machine') then null
    else d.record->>'machine'
  end as machine
from public.records d
where d.kind = 'digest'
  and jsonb_typeof(d.record->'machine') = 'string'
  and d.record->>'machine' <> '';

-- Whether an ask is an open question: the one SQL rule of it, for the view below and the claim.
create or replace function public.is_open_question(a public.asks) returns boolean
language sql stable as $$
  select a.kind = 'question' and a.archived_at is null and a.done_at is null and a.ask->>'answeredAt' is null
$$;

-- 031's view with one more column, HOME: whether the row's machine is the project's home; null when no one can say
-- (no readable digest, or two machines claim it). The rows and their order stay as they were.
create or replace view fleet_read.asks_ranked as
select
  f.fact->>'project' as project,
  f.machine,
  coalesce(
    (
      select jsonb_agg(
        jsonb_build_object(
          'id', a.id,
          'text', a.ask->>'text',
          'urgency', q.entry->'urgency',
          'reasons', q.entry->'reasons',
          'push', q.entry->'push'
        )
        order by q.n
      )
      from jsonb_array_elements(
        case when jsonb_typeof(f.fact->'questions') = 'array' then f.fact->'questions' else '[]'::jsonb end
      ) with ordinality as q(entry, n)
      join public.asks a on a.project = f.fact->>'project' and a.id = q.entry->>'id'
      where public.is_open_question(a)
    ),
    '[]'::jsonb
  ) as questions,
  f.seen_at,
  (select h.machine = f.machine from public.project_homes h where h.project = f.fact->>'project') as home
from public.machine_facts f
where f.kind = 'asks-ranked'
  and f.expires_at > now()
  and jsonb_typeof(f.fact->'project') = 'string'
  and jsonb_typeof(f.fact->'questions') = 'array';

-- A console's claim on a question it is about to push: MACHINE has it from CLAIMED_AT; SENT_AT, once a phone took it.
-- An unsent claim over two minutes old may be taken by another machine, a sent one never. Written only through
-- loops/attention/hub-pushes.ts (asks.claimPush, asks.pushSent), by this server's clock. A row goes at the first sent
-- mark in its project after its question closed.
create table if not exists ask_pushes (
  project text not null,
  id text not null,
  machine text not null,
  claimed_at timestamptz not null,
  sent_at timestamptz,
  primary key (project, id)
);
