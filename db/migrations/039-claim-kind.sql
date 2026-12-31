-- What a claim is for (RISA-5449): a lane at work, a planner, or a topic at rest. The last two hold no lane, so no
-- machine counts them against its cap. Null: written by an older release, and counted as a lane. Add-only.
alter table claims add column if not exists kind text check (kind in ('lane', 'plan', 'rest'));
