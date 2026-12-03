-- A backlog's archive preamble may be null (fleet-backlog, RISA-1882): a project with no
-- archive file is stored and read back with none, apart from an empty one. Add-only:
-- the column only loses its not-null and its default.
alter table backlog_projects alter column archive_preamble drop not null;
alter table backlog_projects alter column archive_preamble drop default;
