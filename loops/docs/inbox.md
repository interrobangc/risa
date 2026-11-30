# Inbox session

Not read by the session; its rules are in `{{prd}} prompt inbox`.

## What it is

Edits the inbox (`plans/inbox.md`) from a terminal or phone, writing only inbox lines; the rest is the backlog's (`{{prd}} doc backlog`).

## Starting it

`{{prd}} inbox [--model <m>]` opens a session named `inbox` on Remote Control, Opus, low effort.

- **Trust once:** answer Yes to Claude Code's folder trust; until then the dispatcher files a report.
- **Always on:** the dispatcher reopens a dead one and the context watch rotates it (`{{prd}} rotate --self`), on `prd.sh`'s inbox model.
- **Bye:** just 'bye' runs `{{prd}} bye`; its check (every idea added) is in its prompt.
- **One for every project:** with an inbox store (the `inbox` group), one session per machine, kept by the machine config's first `work: true` repo with `inbox` while this machine is its home (`{{prd}} home`). It routes each idea to its project and writes with `node <tool>/backlog/inbox-store.mjs <verb> --project <name>`.
- **Moving to a store:** `{{backlog}} inbox to-repo <git url>` (private) moves the unfiled lines to `<name>.md` there, then one trunk commit sets `inbox` and drops the trunk inbox.
- **Planning in the store:** `inbox.planning: true` keeps the backlog, its PRD table and the archive in the store as `<store>/backlog.md` and `<store>/backlog-archive.md` (`<store>` the inbox file's stem); backlog commands write there, never the trunk. `{{backlog}} to-store` moves them (private store; one trunk commit; history stays) with no topic running, every machine on the release. A topic's plan is the store's once there: `new prd`/`new plan` pull it (`--new` starts one), the planner's and orchestrator's prompts say `plans save` where they'd commit it, and `land`, `rm` and the fleet read `plans show`.
- **Ingest from a store:** `{{backlog}} ingest` files new lines once and drops each from the store once its item is on origin's trunk.
- **The fleet's files** (`{{prd}} fleet help`): beside `<name>.md`, `<name>.status.json` and `<name>.answers.json`, `<machine>.machine.json`; `fleet-{brief,ranks,budget,ledger,claims}.json` from any checkout. A `charter.md` beside a project's backlog file is the user's.
- **Its settings:** `loops/inbox-settings.json`: the context hook's plus `effortLevel: low`, `fastMode: false`.

## Research notes

Notes are `research/<topic>.md` in the inbox store, shared by every project and machine: `{{prd}} research list|show|edit|append`. Ingest and `projects` never read them; a brief names its notes, never pastes one.
