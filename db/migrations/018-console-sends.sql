-- The console's view of its sends (direct-messaging-3): one row per console message filed in a
-- mailbox (box not null) whose record's `via` is `console`, to a project other than `console`:
-- its project, mailbox, the console's own id, to and sent time (the record's `console` object),
-- text, and when it was sent, shown, done (read_at) and dropped. Other messages are left out:
-- the console needs none of their text. Each text field is guarded by jsonb_typeof, as
-- console_replies is (015-messages-protocol.sql). Read-only for the console; the read role's
-- default privileges cover it. Add-only.
create schema if not exists fleet_read;

create or replace view fleet_read.console_sends as
select
  m.id,
  m.seq,
  m.to_project as project,
  m.box,
  m.num,
  case when jsonb_typeof(m.record->'console'->'id') = 'string' then m.record->'console'->>'id' end as console_id,
  case when jsonb_typeof(m.record->'console'->'to') = 'string' then m.record->'console'->>'to' end as console_to,
  case when jsonb_typeof(m.record->'console'->'sentAt') = 'string' then m.record->'console'->>'sentAt' end as console_sent_at,
  case when jsonb_typeof(m.record->'text') = 'string' then m.record->>'text' end as text,
  m.sent_at,
  m.shown_at,
  m.read_at as done_at,
  m.dropped_at
from public.messages m
where m.box is not null
  and case when jsonb_typeof(m.record->'via') = 'string' then m.record->>'via' end = 'console'
  and m.to_project <> 'console';
