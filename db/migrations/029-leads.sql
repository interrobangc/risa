-- The lead lease (fleet-reconciler, RISA-1333): one row per project, and one named `inbox` for the
-- inbox store's session, naming the machine that does what must happen once per project and
-- keeps its standing sessions alive. Written only through loops/fleet/lead-hub.ts (leads.edit),
-- which judges a lapse by this server's now(), never a caller's clock. SINCE is when MACHINE took
-- it, RENEWED_AT its last renewal; a row unrenewed for LAPSE_MS (loops/fleet/lead-rules.ts) may be
-- taken by another machine. No fence: a lead-only step asks who leads in its own tick. Add-only.
create table if not exists leads (
  project text primary key,
  machine text not null,
  since timestamptz not null default now(),
  renewed_at timestamptz not null default now()
);
