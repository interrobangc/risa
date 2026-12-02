-- The kind of session a cost row was spent in (cost-measure-3): `kind` names a standing
-- session's kind (backlog, inbox, tender, coordinator; null for a topic row) and `subagent`
-- marks a subagent transcript's row (null on rows put before this). Both nullable, no
-- backfill: rows already stored keep null (loops/hub-cost.mjs: cost.put, cost.rows).
alter table cost_rows add column if not exists kind text, add column if not exists subagent boolean;
