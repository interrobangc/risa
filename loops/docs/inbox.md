# Inbox session

For people and maintainers: the session never reads it. Its rules live in its prompt (`{{prd}} prompt inbox`).

## What it is

A session that helps the dev keeper add to and edit the inbox (`plans/inbox.md`), from a terminal or the phone; it only writes inbox lines; filing, triage, priority, holds and asks stay with the backlog session (`{{prd}} doc backlog`).

## Starting it

`{{prd}} inbox [--model <m>]` opens a session named `inbox` on Remote Control, on Opus at low effort, fast mode off.

- **Trust once.** Claude Code first asks to trust the folder: choose Yes. Until then the dispatcher files one report naming it.
- **Always on:** the dispatcher reopens a dead one and the context watch rotates it (`{{prd}} rotate --self`), both on `prd.sh`'s inbox model.
- **Bye:** just 'bye' runs `{{prd}} bye`; its check (every idea added) is in its prompt.
- **One for every project:** with an inbox store (the `inbox` group), one session per machine, kept by the machine config's first `work: true` repo with `inbox` while this machine is its home (`{{prd}} home`). It routes each idea to the project named or implied and writes with `node <tool>/backlog/inbox-store.mjs <verb> --project <name>`.
- **Moving to a store:** `{{backlog}} inbox to-repo <git url>` (private) moves the unfiled lines to `<name>.md` there, then one trunk commit sets `inbox` and drops the trunk inbox.
- **Ingest from a store:** `{{backlog}} ingest` files new lines (none twice) and drops a line from the store only once its item is on origin's trunk; the doctor names any left.
- **The fleet's files** (`{{prd}} fleet help`): beside `<name>.md`, `<name>.status.json` (its home dispatcher's digest) and `<name>.answers.json` (answers from anywhere, applied at home); `fleet-brief.json`, `fleet-ranks.json`, `fleet-budget.json` and `fleet-ledger.json` from any checkout. A Fable rank or budget carries `source: fable` and its hard record in the why; `{{prd}} skeptic list` shows each escalation's trigger. A `charter.md` beside a project's backlog file is the user's.
- **Its settings:** `loops/inbox-settings.json`, the context hook's (`context-settings.json`) plus `effortLevel: low` and `fastMode: false`.

## Research notes

Notes are `research/<topic>.md` in the inbox store, shared by every project and machine: `{{prd}} research list|show|edit|append`. Ingest and `projects` never read them; a brief names the notes it rests on, never pastes one.
