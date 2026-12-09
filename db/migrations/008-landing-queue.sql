-- The landing queue (landing-queue): who waits now for each project's main, one row per
-- project and branch, deleted when the entry leaves (loops/store/hub-ops.mjs landing.edit; the
-- rules in loops/landing/land-queue.ts). id is the order of arrival and the entry's fence, never
-- reused; head_at is when it last became head (null while waiting); merging_at when it
-- began its merge; noted_at when the coordinator was told.
create table if not exists landing_queue (
  id bigserial primary key,
  project text not null,
  branch text not null,
  kind text not null check (kind in ('land', 'ship')),
  machine text not null,
  session text,
  hot boolean not null default false,
  hot_by text check (hot_by in ('user', 'coordinator')),
  enqueued_at timestamptz not null,
  renewed_at timestamptz not null,
  head_at timestamptz,
  merging_at timestamptz,
  noted_at timestamptz,
  unique (project, branch)
);
