-- A mailbox's state on the hub (direct-messaging-3): on messages, the mailbox a row is filed
-- in (box: '' the project's, `backlog`, or a session's name; null: not filed), the machine
-- whose mailbox it is, its number there (the m<num> a session names), whether its signature
-- checked, when it was first shown, to whom ([{ session, started }]) and how many stamps;
-- read_at stays its done time. message_boxes counts the numbers per project, machine and box
-- (loops/store/hub-mailbox.ts). Add-only.
alter table messages add column if not exists box text;
alter table messages add column if not exists box_machine text;
alter table messages add column if not exists num int;
alter table messages add column if not exists verified boolean;
alter table messages add column if not exists shown_at timestamptz;
alter table messages add column if not exists shown_to jsonb not null default '[]';
alter table messages add column if not exists shown int not null default 0;

create unique index if not exists messages_box_num
  on messages (to_project, box_machine, box, num) where box is not null;

create table if not exists message_boxes (
  project text not null,
  machine text not null,
  box text not null,
  last_num int not null,
  primary key (project, machine, box)
);
