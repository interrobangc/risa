-- The open questions of each project in the order Risa ranks them, with how urgent each is, why, and
-- whether to push it now (hub-ask-views-2, RISA-5543, RISA-5544). Read-only for the console; the read
-- role's default privileges cover the view. Add-only.
create schema if not exists fleet_read;

-- One row per project and machine whose state tender vouches for it now (its unexpired `asks-ranked`
-- fact, loops/commands/ask-rank-scan.ts). No row: nobody can say, so the reader runs the command
-- (`risa asks --relay --json`). An empty list: no question is open. The order, the urgency, the reasons and the push mark
-- are the fact's own: no rule of theirs is written here. A question no longer open drops at once, by
-- the asks table. A fact whose list isn't an array, or whose project isn't text, gives no row, as an
-- empty list would say nothing is open. The `case` guards the unnesting whatever order the planner picks.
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
      where a.kind = 'question'
        and a.archived_at is null
        and a.done_at is null
        and a.ask->>'answeredAt' is null
    ),
    '[]'::jsonb
  ) as questions,
  f.seen_at
from public.machine_facts f
where f.kind = 'asks-ranked'
  and f.expires_at > now()
  and jsonb_typeof(f.fact->'project') = 'string'
  and jsonb_typeof(f.fact->'questions') = 'array';
