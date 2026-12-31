-- Pictures sent with a console message (message-pictures, RISA-6059): written only by loops/messaging/hub-console.ts
-- and hub-pictures.ts beside it. Add-only.

-- A message's pictures as its envelope signed them: [{ type, sha256 }] in their order; null: none.
alter table console_mail add column if not exists pictures jsonb;
-- The text of a message with pictures. Its TEXT holds a stand-in longer than any take's room (hub-pictures.ts STAND_IN):
-- a courier of an older release, which would hand on the text and lose the pictures, so stops before it, as before any
-- message that doesn't fit. What was sent before it is given, and nothing after it.
alter table console_mail add column if not exists caption text;

-- One row a picture whose MESSAGE still waits; N: its place, from 0. Unlogged on purpose: a crash of the database
-- empties it, and the message then says its picture was lost. The nightly dump leaves its rows out.
create unlogged table if not exists console_pictures (
  message text not null,
  n int not null,
  data bytea not null,
  primary key (message, n)
);
-- Read in pieces, and compressed already.
alter table console_pictures alter column data set storage external;

-- 032's view with a message's own text, and one more column, PICTURES: how many it was sent with. No view reads console_pictures.
create or replace view fleet_read.console_mail as
select id, version, path, project, recipient, coalesce(caption, text) as text, sent_at, state, reason, queued_at, ended_at,
  machine, session, run, conversation, claimed_at, seen_at, unanswered_at,
  coalesce(jsonb_array_length(pictures), 0) as pictures
from public.console_mail;
