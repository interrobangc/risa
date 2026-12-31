-- The options of an open question that need the user's own words with them, such as a card's Steer (RISA-6110).
-- Read-only for the console; the read role's default privileges cover the views. Add-only.

-- The texts of an ask's options that take the user's own words, as its filing marked them; null for a report, and for a
-- question an older release filed, which marked none.
create or replace function public.ask_own_words(a public.asks) returns jsonb
language sql stable as $$
  select case when a.kind = 'question' and jsonb_typeof(a.ask->'ownWords') = 'array' then a.ask->'ownWords' end
$$;

-- 016's view with one more column, OWN_WORDS. The rows stay as they were.
create or replace view fleet_read.asks_needs_user as
select
  a.project,
  a.id,
  a.ask->>'topic' as topic,
  a.ask->>'session' as session,
  a.ask->>'text' as text,
  a.ask->'options' as options,
  a.ask->>'recommended' as recommended,
  a.ask->>'blocks' as blocks,
  coalesce((a.ask->>'card')::boolean, false) as card,
  a.asked_at,
  (a.ask->>'defaultAt')::timestamptz as default_at,
  (a.ask->>'needsUserAt')::timestamptz as needs_user_at,
  a.machine,
  public.ask_own_words(a) as own_words
from public.asks a
where a.kind = 'question'
  and a.archived_at is null
  and a.done_at is null
  and a.ask->>'answeredAt' is null
  and a.ask->>'needsUser' = 'true';

-- 037's view with one more column, OWN_WORDS. The rows and their order stay as they were.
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
  public.ask_time(a.ask->>'defaultAt') as default_at,
  a.machine,
  public.ask_verdict(a) as verdict,
  case when public.ask_verdict(a) is not null then public.ask_time(a.ask->>'verdictAt') end as verdict_at,
  public.ask_show_at(a) as show_at,
  public.ask_own_words(a) as own_words
from public.asks a
where a.archived_at is null
  and a.done_at is null
  and (a.kind = 'report' or (a.kind = 'question' and a.ask->>'answeredAt' is null));
