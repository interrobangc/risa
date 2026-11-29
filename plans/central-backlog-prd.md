# PRD: central-backlog

Item RISA-794 (a central agent that gathers from several repos and prioritises across them), rescoped by the user on 2026-11-28 to **one backlog session for every project on its machine** (the registry row's note: "Backlog only; inbox is its own item", RISA-1123 in `central-inbox`). Topic `central-backlog`. Plan: [`plans/central-backlog-plan.md`](central-backlog-plan.md).

The held `risa-next-3` plan (a gather across machines and a ranks file in Risa's repo) is this planner's design input. It is not built here: once one session serves every project on a machine, that session orders each project's own table directly, so no ranks file is needed on one machine. Work across machines stays with the peer rule and the message system, and `risa-next-3` stays held.

## Decisions

| Decision                                                                                                                                                                                                                                                                                                                                       | Why                                                                                                                                                     | Source                                                     | Cost to change later                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| On a machine whose config lists two or more served projects, only the **keeper's** dispatcher keeps a backlog session open, in the keeper's main checkout, and that session serves every served project. Every other repo's dispatcher opens none, and its keep-alive line says which repo keeps it. With one served project nothing changes   | the user's rescope: one backlog session per machine (~$4-5/h each saved); the inbox session already works this way (one per machine, kept by one repo)  | assumed (the form); the user's word, 2026-11-28 (the goal) | medium: the keep-alive rule is one function; projects feel it as one session fewer |
| **Served** projects: the machine config's repos whose work switch is on (read without `RISA_WORK_SELF`, as the inbox keeper reads it) and whose home isn't another machine (the homes file's last fetched copy, no fetch; a repo without an inbox store counts as here). The **keeper** is the first served repo in the machine config's order | the same switch and home rules the dispatcher and the inbox keeper already follow, so every shell and dispatcher agrees on one keeper with no new state | assumed                                                    | low: one pure function                                                             |
| No new key in `machine.json` or `risa.json`, and no opt-out: the rule follows from the files there today                                                                                                                                                                                                                                       | every installed release reads `machine.json` and refuses unknown keys, so a new key would break an older release on the same machine                    | assumed                                                    | low                                                                                |
| A project homed on another machine isn't served here. It stays a peer, reached by `risa message` as today                                                                                                                                                                                                                                      | a home is where its backlog runs (RISA-1007); two machines never run one project's backlog                                                              | preference (home machines, RISA-1007)                      | low                                                                                |
| The central session runs each served project's own backlog and prd commands (its `tool.backlog` and `tool.prd`) from that project's main checkout, so each project's pinned release reads and writes its own backlog                                                                                                                           | one writer per project, on the release that project pins                                                                                                | assumed                                                    | low                                                                                |
| It orders each project's PRD table separately with that project's own `prd move` and `hold`. A row never moves between projects, and nothing ranks one project's topics against another's in a file                                                                                                                                            | each table stays its project's; the dispatcher in each repo still starts its own rows under its own cap                                                 | assumed                                                    | low                                                                                |
| A served project isn't a peer of the session: it gets no messages. The session acts on it directly, and keeps one `messages --wait` running for each served project's mailbox                                                                                                                                                                  | its mailbox is that project's (messages.mjs); a message to yourself is noise                                                                            | assumed                                                    | low: prompt lines                                                                  |
| A new read-only command `risa central [--json]` prints the keeper and the served projects; nothing else changes its output                                                                                                                                                                                                                     | the user and the tests see the rule without starting a dispatcher                                                                                       | assumed                                                    | low                                                                                |
| A non-keeper's backlog session that is already live is left to run. Its keep-alive stops reopening it, and a context rotation of it still opens a fresh one there (see _Notes_)                                                                                                                                                                | ending a live session could lose its work in hand; the user ends it with `bye`                                                                          | assumed                                                    | low                                                                                |
| The session keeps its names: record `backlog`, Remote Control and tab title the captain's `… · backlog (<keeper's project>)`                                                                                                                                                                                                                   | ListAgents still finds it by `backlog (<keeper>)`; a name for several projects would be a UX detail with no item behind it                              | assumed                                                    | low                                                                                |
| The cross-machine gather, the ranks file and remotes (risa-next-3's slices) are not built                                                                                                                                                                                                                                                      | the rescope narrows RISA-794 to one machine; risa-next-3 stays held as the record                                                                       | the user's word (the row note, 2026-11-28)                 | medium: a later topic picks them up from risa-next-3's PRD                         |

**Asked:** nothing. No `risa.json` or `machine.json` key is added, renamed or removed; no file changes meaning (backlogs, registries, mailboxes and session records are read as today); no dependency. The one change a project feels, one session fewer on a machine with several projects, is the rescope the user asked for.

## Problem

A machine that runs Risa in several repos keeps one backlog session open per repo, each at about $4-5 an hour, and each sees only its own project. The user talks to several captains to learn what waits across the machine, and no session weighs one project's work against another's.

## Solution

One backlog session per machine. The machine config's first served repo keeps it: its dispatcher opens it in that repo's main checkout, and every other repo's dispatcher leaves the backlog to it. Its prompt lists every project it serves, with each one's main checkout and commands. Its catch-up covers every project (asks, ingest, list, status, registry), it triages each item into its own project's backlog, and it decides what runs next across all of them by ordering each project's table. `risa central` shows which repo keeps the session and which projects it serves.

## User stories

1. As the user, I want one backlog session for every project on my machine, so that I pay for one and talk to one (RISA-794).
2. As the user, I want `risa central` to show which repo keeps it and which projects it serves, so that I know where it runs (RISA-794).
3. As a non-keeper repo's dispatcher, I want to open no backlog session and to say which repo keeps it, and to say so when that repo's dispatcher isn't running, so that the machine never has two and the user can see why there is none (RISA-794).
4. As the central session, I want every served project's main checkout and commands in my prompt, so that I run each project's backlog on its own release (RISA-794).
5. As the central session, I want my catch-up to cover every served project, one block each, so that what waits anywhere on the machine reaches the user (RISA-794).
6. As the central session, I want to decide what runs next across projects by ordering each project's own table, so that one project's urgent work can go before another's (RISA-794).
7. As the central session, I want each served project's messages and asks watched, and served projects left out of my peers, so that nothing sent to any of them waits unread (RISA-794).
8. As a project homed on another machine, I want to stay a peer and not be served here, so that two machines never run my backlog (RISA-794).
9. As a maintainer of a machine with one project, I want nothing to change, so that my setup keeps working (RISA-794).

## Implementation decisions

### The central module

- A new pure-ish module: given a main checkout and the environment, it loads the machine config, each repo's project config, each repo's work switch (without `RISA_WORK_SELF`) and the homes file's last fetched copy (no fetch), and returns `{ on, keeper, served, self }`. `served` is a list of `{ name, main, backlog, prd }` in machine-config order, `name` the store name (`peers.mjs` `storeNameOf`). `keeper` is the first served repo or null. `on` is true when two or more repos are served. `self` is whether the asked main is the keeper.
- No machine config, a machine config that doesn't load, or one served repo: `on` is false, nothing else changes. A repo whose config won't load is left out with one warning line, as peers do.
- Its CLI, behind `risa central [--json]`: text, one line naming the keeper (or saying it's off and why), then one line per served project (name, main checkout, backlog and prd commands). `--json` prints the object. Exit 0; 2 on a usage error.

### The keep-alive

- Each tick, the dispatcher asks the central module about its own main checkout. When `on` and it isn't the keeper, the backlog kind is unready, with the reason `kept by <keeper>'s dispatcher (one backlog session for the machine, <keeper main>)`. When the keeper's dispatcher lock has no live holder, the reason adds `; its dispatcher isn't running: start it there`. The inbox kind, session requests, the context watch and the home gate are unchanged. A failed read of the module is no rule (today's keep-alive), with one log line.

### The prompt

- When the central module says `on` and this checkout is the keeper, the backlog prompt adds **Projects you serve**: each served project's name, main checkout, backlog and prd commands. The rules that come with it:
  - A served project's commands run from its checkout, in a subshell, `(cd <main> && <cmd> …)`.
  - Before the first write to a served project's backlog in a session, read its agent instructions (its `AGENTS.md` or `CLAUDE.md`) and its `doc backlog` additions there.
  - The first line runs `asks --short` in every served project.
- The `--guide` text in a central keeper:
  - Catch-up collects for every served project and prints one block per project.
  - Triage files each item in the project it belongs to.
  - Deciding what runs next weighs every project's table and orders each with that project's own commands; rows never move between projects.
  - Planning a topic runs in its own project's checkout.
  - Hand-off and session requests stay this checkout's.
- Messages: one `messages --wait` per served project, each from its checkout. The peer line leaves out served projects. The bye line covers every served project.
- In a served repo that isn't the keeper, a backlog session opened by hand gets one line saying the machine's backlog session is kept in `<keeper>` and serves this project too.
- With `on` false the prompt renders byte for byte as today, so the sample golden doesn't change (it renders with no machine config).

## Testing decisions

- **The central module, integration in temp repos:** two and three sample repos (`loops/sample-project/repo.mjs` `makeRepo`) in a temp machine config (`RISA_MACHINE_CONFIG`). Cases: keeper and served order; a work-off repo left out; a repo homed on another machine left out (a store clone with `homes.json`, as `loops/peers.test.mjs` builds one); one served repo is off; no machine config is off; an unloadable repo left out with a warning; the CLI's text and `--json`. Prior art: `loops/peers.test.mjs`, `loops/home.test.mjs`.
- **The keep-alive, the dispatcher fixture:** `loops/dispatch-fixture.mjs`'s repo plus a second repo in a temp machine config. Cases: the non-keeper's `--dry-run` says `keep-alive backlog: kept by …` and opens nothing; the keeper's opens; the "isn't running" suffix with no lock holder; one repo, unchanged. Prior art: `loops/dispatch-keep-alive.test.mjs`.
- **The prompt:** one new test file rendering `prompt.sh backlog` and `--guide` for a keeper with two served projects, a non-keeper, and one project (byte-equal to the render with no machine config). Prior art: `loops/peers.test.mjs`'s prompt case.
- No network, no stack, never this checkout's config or the user's `~/.risa`.

## Out of scope

- One inbox session per machine (RISA-1123, `central-inbox`).
- The cross-machine gather, the ranks file and remotes (risa-next-3, held).
- Cross-repo topics (RISA-820, `risa-next-3-2`).
- A lane cap across the machine's dispatchers, or one dispatcher for every repo.
- Ending or folding a non-keeper's live backlog session.

## Notes

- To move a machine to one session: take the release in every repo, run the keeper's dispatcher (`risa central` names it), and end each other repo's backlog session with `bye`. A repo whose dispatcher runs an older release keeps opening its own session until it takes this one.
- A non-keeper's live backlog session that the context watch rotates comes back in its own repo; after its next `bye` the keep-alive leaves it closed.
