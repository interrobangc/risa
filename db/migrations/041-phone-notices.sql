-- Phone notices (phone-pushes, RISA-6310, RISA-6312, RISA-6314): what rings the user's phone beside a question. Risa
-- files each, and a console sends it. Written only through loops/attention/hub-phone.ts, by this server's clock. Add-only.
create schema if not exists fleet_read;

-- KIND: a `ping` the user asked for (SAID, their words), an `alarm` for an outage, the `over` that ends it, a `usage`
-- warning. TAG is one per outage, an alarm and its over sharing it. An alarm is open until OVER_AT; OVER_TEXT is what
-- its over says. CLAIMED_BY and CLAIMED_AT: the machine sending it; SENT_AT: a phone took it; FAILED_AT, FAILED_WHY:
-- its sender gave up. A row goes 30 days after it was made, an open alarm's once it is over.
create table if not exists phone_notices (
  id text primary key,
  kind text not null check (kind in ('ping', 'alarm', 'over', 'usage')),
  project text not null,
  session text,
  title text not null,
  text text not null,
  tag text,
  machine text not null,
  said text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  claimed_by text,
  claimed_at timestamptz,
  sent_at timestamptz,
  failed_at timestamptz,
  failed_why text,
  over_at timestamptz,
  over_text text,
  check (kind <> 'alarm' or tag is not null)
);

-- One open alarm per outage, whichever machine files first.
create unique index if not exists phone_notices_open_alarm on phone_notices (tag)
  where kind = 'alarm' and over_at is null;

-- What a console reads: each notice not yet expired, sent and claimed ones too. To send: SENT_AT and FAILED_AT null.
-- An alarm whose outage ended before a phone took it is left out.
create or replace view fleet_read.phone_notices as
select
  n.id,
  n.kind,
  n.project,
  n.session,
  n.title,
  n.text,
  n.tag,
  n.machine,
  n.created_at,
  n.expires_at,
  n.claimed_by,
  n.claimed_at,
  n.sent_at,
  n.failed_at
from public.phone_notices n
where n.expires_at > now()
  and (n.over_at is null or n.sent_at is not null);
