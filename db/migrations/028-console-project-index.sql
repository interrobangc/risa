-- Console sends by project (fixes-perf, RISA-4376): the reader's console_sends and
-- console_delivery take a project (types/hub-read.mjs), and this partial index on the console's
-- own messages, by project and seq, serves both views' `project = …` reads in seq order. Its
-- predicate is the views' own `via` test, word for word (018-console-sends.sql,
-- 022-console-delivery.sql), so the planner can use it under either view. Add-only.
create index if not exists messages_console_project
  on messages (to_project, seq)
  where case when jsonb_typeof(record->'via') = 'string' then record->>'via' end = 'console';
