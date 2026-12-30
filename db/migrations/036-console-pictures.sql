-- Pictures sent with a console message (message-pictures, RISA-6059): written only by loops/messaging/hub-console.ts
-- and hub-pictures.ts beside it. Add-only.

-- A message's pictures as its envelope signed them: [{ type, sha256 }] in their order; null: none.
alter table console_mail add column if not exists pictures jsonb;
-- A courier of an older release would claim a message and hand on its text alone. So the database itself refuses a claim of
-- one with pictures, unless the transaction says it knows them (risa.pictures). That whole take then fails and nothing
-- is claimed: the message waits, and what was sent after it doesn't pass it.
create or replace function console_mail_pictures_claim() returns trigger language plpgsql as $$
begin
  if coalesce(current_setting('risa.pictures', true), '') <> 'on' then
    raise exception 'message % has pictures, which this courier is too old to give', new.id;
  end if;
  return new;
end $$;
drop trigger if exists console_mail_pictures_claim on console_mail;
create trigger console_mail_pictures_claim before update on console_mail for each row
  when (old.state = 'queued' and new.state = 'claimed' and new.pictures is not null)
  execute function console_mail_pictures_claim();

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

-- 032's view with one more column, PICTURES: how many it was sent with. No view reads console_pictures.
create or replace view fleet_read.console_mail as
select id, version, path, project, recipient, text, sent_at, state, reason, queued_at, ended_at,
  machine, session, run, conversation, claimed_at, seen_at, unanswered_at,
  coalesce(jsonb_array_length(pictures), 0) as pictures
from public.console_mail;
