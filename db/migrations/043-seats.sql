-- The seats of a project (lead-handover, RISA-6352): one row for each thing a project has one of (its coordinator,
-- its tender, its backlog chat, the dispatcher that does its once-per-project chores), naming who sits there.
-- Written only through loops/fleet/seat-hub.ts, judged by this server's now(). NUMBER goes up at every takeover by
-- another machine and every retire, never down; MACHINE and LAUNCH are null while nobody sits. BEAT_AT is the
-- last sign that the holder works, YIELD_SINCE and YIELD_WHY that it says it can't, DOUBTED_AT when another
-- machine first asked for a seat unbeaten too long. One row a role, kept. Add-only.
create table if not exists seats (
  project text not null,
  role text not null,
  number bigint not null,
  machine text,
  launch text,
  taken_at timestamptz not null default now(),
  beat_at timestamptz not null default now(),
  yield_since timestamptz,
  yield_why text,
  doubted_at timestamptz,
  primary key (project, role)
);
-- Which launch sat under which number: what a launch of a lower number than its seat's sends is refused.
-- Rows go a year after their start (loops/fleet/seat-hub.ts).
create table if not exists seat_launches (
  launch text primary key,
  project text not null,
  role text not null,
  number bigint not null,
  at timestamptz not null default now()
);
create index if not exists seat_launches_at on seat_launches (at);
