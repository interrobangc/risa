-- The coordinator's notes (agent-roles): one row per thread in flight a project's coordinator
-- keeps (loops/sessions/coordinator.mjs, `risa coordinator note`), deleted when the thread closes
-- (`risa coordinator done`). project is the name the project's messages are addressed by;
-- text is at most 500 characters (loops/store/hub-ops.mjs notes.add refuses longer).
create table if not exists coordinator_notes (
  id bigserial primary key,
  project text not null,
  text text not null,
  at timestamptz not null default now()
);

create index if not exists coordinator_notes_project on coordinator_notes (project);
