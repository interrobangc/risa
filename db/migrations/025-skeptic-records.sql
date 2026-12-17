-- The skeptic's records on the hub (fleet-state-4, RISA-1528): one row per verdict, the
-- hub's copy of today's `.loops/.skeptic/<id>.json` (loops/store/hub-skeptics.ts skeptic.*;
-- the one door is loops/asks/skeptics.ts). ID is the number of the record's `s<n>` id, unique per
-- project; RECORD the verdict's document without its id and use mark; USED_AT when it was spent
-- (null: not yet), set once by a conditional update so two machines can never both spend one, and
-- USED_BY the token of the call that spent it, so its retry after a lost answer knows its own use;
-- AT when it was made. A plan's start stamp and a topic's landing mark are one row per project
-- and topic. New ids come from
-- skeptic_seq, from 100000 up, so a record made on the hub never takes an id a machine's old
-- folder holds; an import raises it past the highest number it brings. Add-only.
create table if not exists skeptic_records (
  project text not null,
  id bigint not null,
  machine text not null,
  record jsonb not null,
  used_at timestamptz,
  used_by text,
  at timestamptz not null,
  primary key (project, id)
);

create index if not exists skeptic_records_topic on skeptic_records (project, (record->>'topic'), id);

create table if not exists skeptic_plan_starts (
  project text not null,
  topic text not null,
  at timestamptz not null,
  primary key (project, topic)
);

-- A topic's landing mark: when it last landed (the code review's rounds count from it). A write
-- keeps the later of two times, so two machines' marks can be imported in any order.
create table if not exists skeptic_landed (
  project text not null,
  topic text not null,
  at timestamptz not null,
  primary key (project, topic)
);

create sequence if not exists skeptic_seq start with 100000 minvalue 1;
