-- The claims (fleet-state, RISA-1325): which machine runs each topic, one row per project
-- and topic, as fleet-claims.json holds them on git. fence comes from claims_fence and is
-- set anew on each change of holder (loops/store/hub-ops.mjs claims.edit), so it only rises.
create sequence if not exists claims_fence;

create table if not exists claims (
  project text not null,
  topic text not null,
  machine text not null,
  account text,
  at timestamptz not null,
  renewed_at timestamptz not null,
  state text not null check (state in ('running', 'landed')),
  fence bigint not null default nextval('claims_fence'),
  primary key (project, topic)
);
