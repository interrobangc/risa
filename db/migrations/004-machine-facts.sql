-- The facts each machine's state tender publishes (state-tender): one row per fact, keyed by
-- the machine, the fact's kind (tender, session, account) and its key within the kind. fact
-- is the fact's JSON shape (plans/state-tender-prd.md, "The fact shapes"); seen_at is when it
-- was last published and expires_at when it stops counting, both by the hub's clock
-- (loops/state-facts.mjs publishFacts).
create table if not exists machine_facts (
  machine text not null,
  kind text not null,
  key text not null,
  fact jsonb not null,
  seen_at timestamptz not null,
  expires_at timestamptz not null,
  primary key (machine, kind, key)
);

create index if not exists machine_facts_expires on machine_facts (expires_at);
