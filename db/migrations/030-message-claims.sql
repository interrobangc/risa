-- Who is copying a row (RISA-5448): the machine that claimed an untaken message before it writes its own
-- mailbox file, and when, by this server's now(). Two machines can each have a project's backlog or
-- coordinator session live (its lead moved, the old one left running); only the claim's holder copies the
-- row. Written by messages.claim alone (loops/messaging/hub-messages.ts), which says how long one holds; a
-- taken row's claim means nothing. Add-only.
alter table messages add column if not exists claimed_by text;
alter table messages add column if not exists claimed_at timestamptz;
