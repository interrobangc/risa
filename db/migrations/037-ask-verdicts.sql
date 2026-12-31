-- The backlog session's verdict on each open question, and when one it hasn't judged is shown anyway (RISA-6249).
-- Read-only for the console; the read role's default privileges cover the view. Add-only.

-- A time in an ask's document as Risa writes one, else null: 030's rule for `default_at`, which says why each part.
create or replace function public.ask_time(t text) returns timestamptz
language sql stable as $$
  select case
    when t ~ '^[1-9][0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{1,6})?Z$'
    then case
      when substr(t, 9, 2)::int <= extract(
        day from (substr(t, 1, 7) || '-01')::date + interval '1 month' - interval '1 day'
      )
      then t::timestamptz
    end
  end
$$;

-- What the backlog session judged an ask: `now` or `later`; null for a report, and for one nobody judged.
create or replace function public.ask_verdict(a public.asks) returns text
language sql stable as $$
  select case when a.kind = 'question' and a.ask->>'verdict' in ('now', 'later') then a.ask->>'verdict' end
$$;

-- When a question nobody judged is shown to the user: the time its filing gave it, else, one of an older release's,
-- the filing's own. Null once judged, and for a report.
create or replace function public.ask_show_at(a public.asks) returns timestamptz
language sql stable as $$
  select case
    when a.kind = 'question' and public.ask_verdict(a) is null
    then coalesce(public.ask_time(a.ask->>'showAt'), a.asked_at)
  end
$$;

-- Whether a question is one to put before the user now, on a phone too: loops/attention/ask-record.ts shownNow, by the
-- hub's clock. One with no time at all is shown.
create or replace function public.ask_shows(a public.asks) returns boolean
language sql stable as $$
  select coalesce(public.ask_verdict(a) = 'now', coalesce(public.ask_show_at(a) <= now(), true))
$$;

-- 030's view with three more columns: VERDICT, VERDICT_AT and SHOW_AT. The rows and their order stay as they were.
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
  public.ask_show_at(a) as show_at
from public.asks a
where a.archived_at is null
  and a.done_at is null
  and (a.kind = 'report' or (a.kind = 'question' and a.ask->>'answeredAt' is null));
