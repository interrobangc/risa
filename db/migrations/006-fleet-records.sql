-- The fleet's records and answers on the hub (fleet-state-2-2).
--
-- records: latest-wins JSON documents, one row per kind and key, replaced on each write
-- (loops/store/hub-ops.mjs records.put): kind `digest` keyed by the project, kind `machine` keyed
-- by the machine. record is the document as its store file holds it; at is the record's own
-- time.
create table if not exists records (
  kind text not null,
  key text not null,
  record jsonb not null,
  at timestamptz not null,
  primary key (kind, key)
);

-- answers: the fleet's answers to asks, one row per project and number. record is the
-- answer entry as the project's answers file holds it, without n and applied; applied is
-- null until the answer is applied, then the applied mark ({ at, ok, line }); at is when it
-- was filed.
create table if not exists answers (
  project text not null,
  n integer not null,
  record jsonb not null,
  applied jsonb,
  at timestamptz not null,
  primary key (project, n)
);

-- answer_seq: the last n given out for each project, as the answers file's own seq, so a
-- number is never used twice after old rows are deleted.
create table if not exists answer_seq (
  project text primary key,
  seq integer not null
);
