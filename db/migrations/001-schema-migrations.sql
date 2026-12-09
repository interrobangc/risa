-- The migrations applied to this hub, one row per file (loops/store/hub-db.mjs migrate).
create table if not exists schema_migrations (
  n integer primary key,
  name text not null,
  applied_at timestamptz not null default now()
);
