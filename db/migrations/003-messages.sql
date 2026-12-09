-- The messages between projects (fleet-state-2): one row per message sent through the hub,
-- keyed by the sender's message id (loops/messages.mjs newStoreId). record is the message
-- as the store's queue holds it ({ id, from, to, text, sentAt }); taken_at is stamped when
-- the receiving machine has copied it into its mailbox (loops/store/hub-ops.mjs messages.taken).
create table if not exists messages (
  id text primary key,
  to_project text not null,
  record jsonb not null,
  sent_at timestamptz not null,
  taken_at timestamptz
);

create index if not exists messages_untaken on messages (to_project, sent_at) where taken_at is null;
