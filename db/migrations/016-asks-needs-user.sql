-- The console's view of the questions that need the user (asks-needs-user-3): one row per
-- open question carrying the needs-you mark (`needsUser` in the stored ask document, set by
-- the asks module; the mark is never a column). Open is kind question, not archived, not
-- dismissed (done_at), not answered. Read-only for the console (hub-readonly, as
-- 015-messages-protocol.sql); the read role's default privileges cover it. Add-only.
create schema if not exists fleet_read;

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
  a.machine
from public.asks a
where a.kind = 'question'
  and a.archived_at is null
  and a.done_at is null
  and a.ask->>'answeredAt' is null
  and a.ask->>'needsUser' = 'true';
