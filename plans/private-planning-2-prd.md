# PRD: private-planning-2

> Items RISA-1199. Topic `private-planning-2`, after `private-planning` (part 1: the backlog in the store). Part 3 (`private-planning-3`) switches the writers over and moves the existing plans.

## Decisions

| Decision                                                                                                                                                                                                                                                                                                                                                           | Why                                                                                                                                                                                                                     | Source     | Cost to change later                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------- |
| The item is cut in two: this topic builds the plan store's home, the pulled copy and every reader off the running topics' hot files; `private-planning-3` (RISA-1207) switches the writers (planner landing, orchestrator _Status_, status-trim), the readers in `land.sh`, `rm.sh`, `landed.mjs` and `dispatch.mjs`, the move of the existing plans, and the docs | about 30 code sites read or write a plan; one topic stays near six slices, and three of those files are hot for running topics (fleet-placement, fixes-bug)                                                             | preference | low: the follow-on's planner can recut      |
| Nothing in the tool writes a plan to the store in this topic (only `plans save`, which a session runs after its own pull), so it changes no running behaviour; its readers are inert until part 3                                                                                                                                                                  | readers first: a topic whose plan is in the store must be found by every reader before anything puts one there                                                                                                          | assumed    | low                                         |
| A topic's planning lives in the store when the setting is on and the store holds its plan or PRD; otherwise where it is today (the trunk, its branch, its worktree)                                                                                                                                                                                                | decided per topic, by presence: a topic planned before the switch keeps working on its branch, so there is no switch-over moment for running topics                                                                     | assumed    | medium: part 3's writers build on it        |
| Store files are flat in the project's planning folder: `<store>/<topic>-prd.md`, `<store>/<topic>-plan.md`, `<store>/<topic>-history.md`, beside `backlog.md`                                                                                                                                                                                                      | a record per topic, named as on the trunk; the store takes one folder and a name, so no store path rule changes; no topic file can be named `backlog.md` or `backlog-archive.md`                                        | assumed    | medium: files already in a store would move |
| The same setting, `inbox.planning`, covers the plans                                                                                                                                                                                                                                                                                                               | the item's words                                                                                                                                                                                                        | assumed    | low                                         |
| Sessions keep editing the plan as a file: `risa backlog plans pull <topic>` writes the store's copies into a worktree's plans folder (excluded from git there), `save` writes the changed ones back in one store commit                                                                                                                                            | the orchestrator and planner edit with their file tools, and the worktree readers (slice fields, check hook, anchors, check-plan `--plan`, watch, open-session, rotate) read a file: a pulled copy keeps them unchanged | assumed    | medium                                      |
| `save` refuses when the store's copy changed since the pull (naming the pull), and `pull` refuses over unsaved local changes                                                                                                                                                                                                                                       | one writer per topic is the rule; a refusal loses nothing, a merge could                                                                                                                                                | assumed    | low                                         |
| The subcommand lives under `risa backlog` (`plans`)                                                                                                                                                                                                                                                                                                                | no `bin/risa` change (hot for the planned self-recovery-6); the backlog command already loads the config                                                                                                                | assumed    | low: one route                              |
| `docs:budget` and `docs:headings` need no change: they read only `loops/docs/` and the changelog; the plan's own size checks (`anchors`, check-plan `--plan`) read the pulled copy                                                                                                                                                                                 | the item asked that the checks read the store; the checks that read a plan read the worktree's file, which the pull fills                                                                                               | assumed    | low                                         |
| A slice worktree gets the pulled copies when `new` cuts it                                                                                                                                                                                                                                                                                                         | the slice prompt, its fields and its check hook read the worktree's plan                                                                                                                                                | assumed    | low                                         |

**Skeptic (go, s87):** reworded the "nothing writes" row; slice 4 now falls back to the repo read when the store can't be reached, and its test fixture supplies the Model field. Noted below: the exclude lines' reach and a topic in both places (part 3's), and the docs-checks reading carried into part 3's item.

**Nothing asked:** the cut into a follow-on topic is the standing preference, the setting is the item's, and no slice here changes a project's config, a command a project reads, or existing data.

## Problem

Part 1 keeps a project's backlog in its private inbox store, but every PRD and plan is still a file in the public repo: the planner lands them on the trunk and the orchestrator commits its _Status_ on the PRD branch, so the reasoning behind every topic is published and the trunk keeps its planning churn. Thirty-odd places in the tool read a plan from a fixed path or a git ref, so moving the files breaks them unless each reader learns where a topic's plan lives first.

## Solution

With `inbox.planning` on, a topic's PRD, plan and history can live in the store as one record per topic. This part teaches the tool to find them there: one module answers where a topic's planning lives and reads or writes it, a `risa backlog plans` command pulls a topic's files into a worktree and saves them back, and the readers that look in git refs or a slice's worktree read through it. Nothing writes a plan to the store yet; part 3 switches the planner and the orchestrator over and moves the existing plans. Without the setting nothing changes.

## User stories

1. As any reader of a plan, I want one place that says whether a topic's planning lives in the store and gives me its PRD, plan or history, so that I never guess a path.
2. As the orchestrator or a planner, I want to pull a topic's store files into my worktree and save my edits back in one store commit, so that I keep editing the plan as a file.
3. As a session saving a plan, I want the save refused when someone else changed the store's copy since my pull, so that no edit is lost.
4. As the backlog, I want a topic whose plan is only in the store to read `planned`, so that the PRD table is right.
5. As the plan check and the cross-repo gate, I want to read a store topic's plan, so that the tier cap and the sides are right.
6. As a slice, I want my worktree to hold the store's plan and PRD when I am cut, so that my prompt, fields and check hook read them as today.
7. As rotation, I want an orchestrator's unsaved plan edits to hold a rotate as uncommitted ones do, so that no _Status_ is lost.

## Implementation decisions

### The plan's home

- `planningStore(config)` gains `folder` (`<store>`), so plan files are `<folder>/<topic>-<kind>.md`, kind `prd`, `plan` or `history`.
- A new deep module (the plan's home) beside the backlog's home: `planHome(config, topic, opts)` gives `"store"` when the setting is on and the store holds the topic's plan or PRD, else `"repo"`; `planText(config, main, topic, kind, { ref, dir, fetch })` reads the store's copy for a store topic, else the file under `dir` or `git show <ref>:<paths.plans>/<topic>-<kind>.md` in MAIN; null when missing. `writePlans(config, topic, edit, message)` is one store commit of the topic's three files (the store module's `writeFiles`). `storeTopics(config)` lists the topics with a plan in the store. It reads best effort, as the backlog's home does.

### The pulled copy

- `risa backlog plans pull <topic> [--dir D]`: the store's copies into `D/<paths.plans>/` (D: the current worktree), each path added to the repo's `info/exclude`, the store blob of each recorded in the worktree's git dir as the base. Refuses over a local copy that differs from its base. A repo topic: `nothing to pull: <topic>'s plan is in the repo`, exit 0.
- `save <topic> [-m M]`: the local files that differ from their base, one store commit; refuses when the store's copy of a changed file is no longer the base (`the store's <file> changed since the pull: pull again and redo`); records the new bases. `status <topic>`: `saved`, `unsaved: <files>` (exit 1) or `in the repo`. `show <topic> <kind> [--ref R]`: `planText` to stdout, exit 1 when missing.

### Readers

- The backlog's registry facts count `storeTopics` as planned. The plan check's tier cap and the cross-repo gate read through `planText` with the ref they use today.
- `new` reads a store topic's plan through `show` and pulls into the slice worktree it makes; the slice prompt's fallback read goes through `show`.
- `rotate` holds on `status`'s `unsaved` as it does on an uncommitted plan.
- Readers of a worktree's plan file (slice fields, the check hook, `anchors`, check-plan `--plan`, `watch`, `open-session`, `rotate-into`, `status-trim`) are unchanged: the pull fills that file.

## Testing decisions

- Unit tests with temp bare stores and `RISA_INBOX_STORE`/`RISA_CONFIG` in temp folders, as `backlog/backlog-home.test.mjs` and `backlog/backlog-store.test.mjs` do. No test reads the real `~/.risa`.
- Each reader's existing tests pass unchanged (off, and a repo topic with the setting on, mean today); each slice adds a store-topic case in its one test file.

## Out of scope

- Any writer to the store (the planner's landing, the orchestrator's _Status_, status-trim's commit, fixes topics' appended slices), the readers in `loops/land.sh`, `loops/rm.sh`, `loops/landed.mjs` and `loops/dispatch.mjs`, pulling into a PRD worktree at start, the move of existing plans, and the docs: part 3 (`private-planning-3`).
- Rewriting or purging old history.

## Notes

- The exclude lines go in the repo's common `info/exclude`, so they cover every worktree, the main checkout too. Harmless here: a line is added only for a topic that was pulled, which is a store topic, and no one writes a repo file for a store topic. A topic in both the store and the repo (tracked in the worktree) shows as modified after a pull despite the exclude: part 3's move must leave no topic in both.
- The item's "the docs budget and heading checks read the store" is read as the plan's size checks (decision above); part 3's item says so, so it isn't taken as dropped.

- No slice edits a running topic's hot file (`loops/dispatch.mjs`, `loops/prd.sh`, `loops/land.sh`, `loops/rm.sh`, `loops/landed.mjs`, `loops/session.sh`).
