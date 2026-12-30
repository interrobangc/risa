# Inbox session

Not read by the session; its rules are in `{{prd}} prompt inbox`.

## What it is

Edits only the inbox's lines (`plans/inbox.md`), from a terminal or phone; the rest is the backlog's.

**Landing reports:** with `inbox.planning`, land writes each to the store's `to-test-<folder>/` (one root folder per project), not `to-test/`; `{{prd}} landings list|show` reads them.

## Starting it

`{{prd}} inbox [--model <m>]` opens a session named `inbox` on Remote Control, Sonnet, low effort.

- **Trust once:** answer Yes to Claude Code's folder trust; until then the dispatcher reports it.
- **Always on:** the dispatcher reopens a dead one and the context watch rotates it (`{{prd}} rotate --self`), on the inbox model.
- **One for every project:** with an inbox store (the `inbox` group), one session per machine, kept by the machine config's first `work: true` repo with `inbox` while its machine leads `inbox` (`{{prd}} lead`). It routes each idea to its project with `node <tool>/backlog/inbox/inbox-store-cli.ts <verb> --project <name>`.
- **Moving to a store:** `{{backlog}} inbox to-repo <git url>` (private) moves the unfiled lines to `<name>.md` there, then one trunk commit sets `inbox` and drops the trunk inbox.
- **Planning in the store:** `inbox.planning: true` keeps the backlog, its PRD table and the archive in the store (`<store>/backlog.md`, `-archive.md`; `<store>`: the inbox file's stem). `{{backlog}} to-store` moves them, the plans' topics and the preferences (a trunk commit each), every machine on the release; a topic with a worktree, running claim or `replan` is skipped, named, and holds the preferences back (rerun after). `<paths.plans>/fixes-rules.md` stays in the repo. Preferences: `<store>/preferences.md` once there, else `paths.preferences`; `{{backlog}} prefs show` prints them, `prefs pull --dir <checkout>`, `prefs save -m` writes an edit. A store topic's plan: `new prd`/`plan` pull it (`--new` starts one), their prompts `plans save` it (refusing a lost section: `--drop` if meant); `land`, `rm` and the fleet read `plans show`.
- **Hand-off briefs:** with a store, `--brief` goes to `<store>/brief-<session>.md` till the fresh start has it, then is emptied (kept in the store's history); only that hand-off or a slice's `--continue` reads it.
- **Ingest from a store:** `{{backlog}} ingest` files new lines once and drops each from the store once it's on origin's trunk.
- **The fleet's files** (`{{prd}} fleet help`): `fleet-{brief,ranks,budget,ledger}.json` from any checkout; digests, answers, machine records and claims are on the hub (`{{prd}} doc hub "Clearing the old files"`). A `charter.md` beside a backlog file is the user's.
- **Its settings:** `loops/inbox-settings.json`: the hook's, `effortLevel: low`, `fastMode: false`.

## Research notes

Notes are `research/<topic>.md` in the inbox store, shared by every project and machine: `{{prd}} research list|show|edit|append`. Ingest and `projects` never read them; a brief names its notes, never pastes.
