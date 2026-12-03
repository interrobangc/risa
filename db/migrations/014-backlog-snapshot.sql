-- The snapshot a not-yet-live backlog's rows were imported from (fleet-backlog, PR 446): the
-- hashes of the backlog and archive files the move copied, as its switch file holds them.
-- A confirm (or a first write) naming the switch's snapshot makes the project live only when
-- the stored one matches, so a move that raced an older import never confirms stale rows.
-- Add-only: one nullable column.
alter table backlog_projects add column if not exists snapshot text;
