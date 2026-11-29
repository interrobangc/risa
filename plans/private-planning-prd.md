# PRD: private-planning

> Items RISA-1198. Topic `private-planning`. Part 2 (PRDs and plans in the store, RISA-1199) is `private-planning-2`, after this one.

## Decisions

| Decision                                                                                                                                                                                | Why                                                                                                                                                                                | Source  | Cost to change later                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------- |
| Moving a project's backlog is a command the user runs (`backlog to-store`), never a step of this topic: no slice moves Risa's own backlog                                               | an older release rejects the new key (an unknown key is an error), so the move waits until every machine has taken the release; the existing backlog moves only on the user's word | assumed | low: one command, run when ready            |
| The setting is `inbox.planning: true`, in the existing `inbox` group; it needs `inbox.repo`                                                                                             | the planning store is the inbox store: one private repo, one clone, one writer; part 2 keys on the same setting                                                                    | assumed | medium: renaming a key a project has set    |
| The store files are `<store>/backlog.md` and `<store>/backlog-archive.md`, `<store>` the project's store name (its inbox file's stem, as digests and messages use)                      | a root `.md` is read as a project's inbox; one folder per project, named as the store names it everywhere else, leaves room for part 2's PRDs and plans (skeptic s83)              | assumed | medium: files already in a store would move |
| The move copies the trunk's files as they are and drops them from the trunk in one commit; old history stays, nothing is rewritten                                                      | the item's own words (RISA-1198)                                                                                                                                                   | assumed | high                                        |
| Research needs no work here: the notes are already `research/<topic>.md` in the store                                                                                                   | landed with research-store (RISA-1149)                                                                                                                                             | assumed | low                                         |
| With the setting, a backlog write is one store commit (the backlog and the archive together), built on the store's tip and retried on a moved tip; no trunk commit, no amend, no pickup | the item: main loses its backlog-commit churn; the store module is the only code that runs git there                                                                               | assumed | medium                                      |
| Reads fetch the store first, best effort (offline: the last fetched copy)                                                                                                               | as the store's inbox reads already do; a throttle is a later perf fix if the dispatcher's tick slows                                                                               | assumed | low                                         |
| A machine that hasn't pulled the move refuses backlog writes (it finds the backlog in the store) until its pickup; the doctor names commits stranded from before                        | no write lost on a stale trunk (skeptic s82)                                                                                                                                       | assumed | low                                         |
| A store name `research` can't set the key                                                                                                                                               | its folder would be the research notes'                                                                                                                                            | assumed | low                                         |
| The CI quarantine stays on the trunk: `ci-file` writes the items to the store and commits only the quarantine list to the trunk                                                         | CI reads the list from the repo                                                                                                                                                    | assumed | low                                         |
| The local lock stays around a store write                                                                                                                                               | one machine's writers still queue; the store's retry handles other machines                                                                                                        | assumed | low                                         |
| `backlog commit` (hand edits) says there is nothing to commit with the setting on                                                                                                       | there is no working copy of a store file                                                                                                                                           | assumed | low                                         |

**Skeptic (send-back, s82):** added the switch-over guard and its test (slice 4), refused a project named `research` (slice 1), ingest in one store commit and tests for `doctor` and `prd show` (slice 2). Timing a dispatcher tick with store reads is left to slice 2's landing.

**Skeptic (go, s83):** took the store folder from the store name, the guard's best-effort failure and its note under _Off means today_, `doctor --fix` in store mode, and `archive`'s trunk inbox edit left alone. Declined: `loops/bye.mjs` and `loops/dev-brought.mjs` keep their literal paths (with the setting they find nothing, which is harmless).

**Check-plan flag kept:** slice 1 edits `loops/config.mjs`, a hot file of the running `ci-churn-3`. Kept: ci-churn-3's edit there (the `land` group) is already merged into its PRD branch and its later slices don't touch the file; slice 1 adds its key beside `inbox.repo` and a function beside `inboxStore`, a region of its own (_Rules across PRDs_).

## Problem

Risa's repo is public, and it carries the project's planning: the backlog, the PRD registry and the item archive live in `plans/` on `main`. Every backlog write is a `chore(backlog)` commit on the trunk (over half of `main`'s commits last week were docs or chore), so the history is noisy and anything filed there is published. A project that joins the fleet with a public repo has the same problem. The private inbox store already holds the inbox and the research notes; the backlog doesn't follow it.

## Solution

One opt-in setting per project, `inbox.planning: true`, keeps the backlog file, its PRD registry and the archive in the project's private inbox store instead of the code repo. Every backlog command works as before and reads and writes the store; the trunk gets no backlog commits. One command, `risa backlog to-store`, moves a project's existing backlog and archive into the store and drops them from the trunk in one commit; the old history stays as it is. Without the setting nothing changes.

## User stories

1. As the user, I want a per-project setting that keeps the backlog, the PRD registry and the archive in the private store, so that a public repo carries no planning.
2. As any session, I want every `risa backlog` command (list, show, set, note, claim, prd …, ingest, archive, doctor) to work the same with the setting on, so that nothing I run changes.
3. As the user, I want backlog writes to make no commits on the trunk with the setting on, so that `main` loses its backlog-commit churn.
4. As a session on another machine, I want my backlog write built on the store's newest copy, so that two machines writing at once lose nothing.
5. As the dispatcher, the asks queue, the cost report and the planner-model pick, I want to read the registry from wherever the backlog lives, so that I see the same topics with the setting on.
6. As the user, I want one command that moves a project's existing backlog and archive into the store, sets the key and drops the trunk's copies in one commit, so that the switch is one step and the old history stays.
7. As the user, I want the move refused when the store isn't private, has no `inbox` group, or already holds a backlog, so that nothing is published or overwritten.
8. As the inbox session, I want the look-alike check to read the project's backlog from the store, so that a duplicate is still caught.
9. As the user, I want research notes to stay in the store as they are, so that all planning is private.

## Implementation decisions

### The planning store

- **The key:** `inbox.planning` (boolean, optional) in the config's `inbox` group; set without `inbox.repo` is a problem (`inbox.planning: needs inbox.repo`). `planningStore(config)` gives `{ repo, backlog: "<store>/backlog.md", archive: "<store>/backlog-archive.md" }` (`<store>` the inbox file's stem), or null without the setting.
- **The store module** gains `writeFiles(edit, message)`: EDIT gets `{ [file]: text | null }` for the files it names and returns the new texts; one commit changes them all, built on the tip and retried as `write` is. `write` stays as it is.
- **A new deep module** (the backlog's home) hides where the backlog lives: `backlogText(config, main, { fetch })` and `archiveText(…)` read the store's copy with the setting, the main checkout's file without; `writeBacklog(config, edit, message)` is the store write of both files. Readers outside `backlog.mjs` go through it.

### The backlog command with the setting

- `read`, `readArchive` read through the backlog's home. `write` runs CHANGE on the store tip's parse, inside `writeFiles`'s edit, so a retry re-runs it on the new tip; it prints and runs `afterCommit` once, after the push. The commit message keeps the subject, body and `Backlog-Tool`/`Backlog-Ids` trailers of a trunk commit. Derived statuses still come from the main checkout's local refs.
- `ingest` from the store: the new items and the filed lines' removal from the store inbox are one store commit; no trunk fetch or push. The doctor's trunk checks skip; `doctor --fix` drops filed store-inbox lines in one store commit.
- `ci-file`: the items to the store; the quarantine list, when changed, is the one file of a trunk commit (the existing commit path).
- `commit`: `nothing to commit: the backlog is in the inbox store (<repo>)`.

### The move

- `risa backlog to-store` (a new module beside the inbox move, which is its model): refuses unless the config has the `inbox` group, the setting is off (here and on origin's trunk), `gh` says the store repo is private, and the store holds neither file. It pushes the trunk's backlog-only commits first, writes origin's trunk copies of the backlog and archive into the store (one store commit), then one trunk commit built on origin's tip and pushed without force sets `inbox.planning: true` and removes both files; a refused push is fetched and rebuilt, five tries. It touches no working tree, index or HEAD; the pickup is the caller's.
- **The switch-over guard:** a machine that hasn't pulled the move still reads its old config. Its trunk writer, for a project with an `inbox` group and the setting off, checks the store first (best effort: unreachable, the last fetched copy, else it goes ahead) and refuses when the project's backlog is there, naming the pickup, so no write strands on a stale trunk. Backlog commits made before the move and not yet pushed are named by the doctor as stranded; the docs say to run the move with no topic running.

### Readers

- `loops/ask.mjs`, `loops/cost.mjs`, `loops/planner-model.mjs` (which names `plans/backlog.md` outright) and the store CLI's look-alike pool read through the backlog's home.

## Testing decisions

- Unit tests with temp bare remotes and `RISA_INBOX_STORE` in a temp folder, as `backlog/inbox-store.test.mjs` and `backlog/inbox-ingest.test.mjs` do; the move as `backlog/inbox-move.test.mjs` does, with a stubbed `gh`. No test reads the real `~/.risa`.
- The backlog command's store mode gets its own test file; the existing trunk tests stay as they are and keep passing (off means today).

## Out of scope

- PRDs and plans in the store, the orchestrator's _Status_ there, the docs checks reading it: part 2 (`private-planning-2`, RISA-1199).
- Moving Risa's own backlog (the user runs `risa backlog to-store` once every machine has the release), and any other project's.
- Rewriting or purging old history.

## Notes

- Hot files of running topics: `loops/config.mjs` (ci-churn-3), a region of its own. No slice edits `risa.json`, `loops/prd.sh` or `loops/dispatch.mjs`.
