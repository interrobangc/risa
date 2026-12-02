-- The cost ledger on the hub (cost-measure, RISA-1542): one row per assistant message, keyed
-- by its message id (a rewrite of the same message replaces it), with the project and topic
-- it was spent on, its line (planning, orchestration, slice N), its model, the four token
-- counts, the 1-hour part of the cache write, whether it was a CI turn and the CI runs it
-- asked for, and the transcript message's time (null when the transcript is gone)
-- (loops/hub-cost.mjs: cost.put, cost.rows, cost.topics).
create table if not exists cost_rows (
  id text primary key,
  project text not null,
  topic text not null,
  line text not null,
  model text not null,
  input bigint not null default 0,
  output bigint not null default 0,
  cache_read bigint not null default 0,
  cache_write bigint not null default 0,
  cache_write_1h bigint not null default 0,
  ci boolean not null default false,
  runs integer not null default 0,
  at timestamptz
);

create index if not exists cost_rows_project_at on cost_rows (project, at);
create index if not exists cost_rows_project_topic on cost_rows (project, topic);
