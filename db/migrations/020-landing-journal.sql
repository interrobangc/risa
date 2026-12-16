-- The landing journal (landing-queue-3): how far each landing got, one row per project,
-- machine and branch (loops/store/hub-ops.ts journal.step, journal.drop, journal.list; the one
-- door is loops/landing/journal-store.ts). RECORD is the JSON today's .landing/<branch>.json
-- file holds (branch, path, tip, step, pid, started, at and land.sh's notes); updated_at when it
-- was last written. The row is deleted when the landing ends.
create table if not exists landing_journal (
  project text not null,
  machine text not null,
  branch text not null,
  record jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (project, machine, branch)
);
