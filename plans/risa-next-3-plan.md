# Plan: risa-next-3

> Source PRD: [`plans/risa-next-3-prd.md`](risa-next-3-prd.md). User-story numbers (US) refer to it. Item RISA-794 (RISA-820 is `risa-next-3-2`). Topic `risa-next-3`.

## Status

| Slice | Wave | State   | Merge into `prd/risa-next-3` |
| ----- | ---- | ------- | ---------------------------- |
| 1     | 1    | planned | —                            |
| 2     | 2    | planned | —                            |
| 3     | 2    | planned | —                            |
| 4     | 3    | planned | —                            |
| 5     | 1    | planned | —                            |

**Slice models:** all four are coding with real logic: opus.

**Backlog:** claim RISA-794 at the first slice; `done` after slice 4.

## Architectural decisions

- **The gather reads every project the same way:** this Risa's backlog CLI in a child, with `RISA_CONFIG` and `RISA_MAIN` set to that project's config and checkout (its main checkout, or its cache clone). No module of this topic imports `backlog/format.mjs` or `backlog/registry.mjs` into a process that reads another project: both load the caller's config at import.
- **The ranks module is pure** (`backlog/priorities.mjs`): no config, no git, no file system; the backlog CLI does the file and the commit, the gather does the reading.
- **One writer per project:** nothing in this topic writes another project's files. The only write is `risa backlog priorities set|drop`, in a `tool.self` repo, as a backlog commit.
- **Additive:** no `risa.json` key, no `machine.json` key, no change to an existing command's output. New: `risa backlog projects`, `risa backlog priorities …`, `~/.risa/remotes.json`, `~/.risa/projects/`, `<plans>/priorities.md`.
- **Hermetic tests:** temp repos (`loops/sample-project/repo.mjs` `makeRepo`), `RISA_MACHINE_CONFIG`, `RISA_REMOTES` and `RISA_PROJECTS_DIR` at temp paths, a bare origin in a temp dir for remotes; never this checkout's config or the user's `~/.risa`.

## How to run this plan

- **Waves:** wave 1 is slices 1 and 5 (5 owns `loops/bye.mjs` and `loops/dev-brought.mjs`, nothing else touches them). Wave 2 runs slices 2 and 3 (both after 1; 2 owns `backlog/projects.mjs`'s remote half, `loops/prompt-render.mjs` and `README.md`, 3 owns `backlog/priorities.mjs` and the `priorities` case in `backlog/backlog.mjs`). Wave 3 is slice 4 (after 2 and 3: it reads the ranks through the gather, remotes included).
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing.
- **Other topics:** the row's hot files are `backlog/backlog.mjs`, `backlog/projects`, `backlog/priorities`, `loops/prompts/backlog.sh`, `loops/sample-project/prompt-golden.txt`, `loops/prompt-render.mjs`, `loops/bye.mjs`, `loops/dev-brought.mjs`, `.prettierignore` and `README.md`. No running topic holds any of them (`ship`, `fixes-tooling`). Held or planned rows that meet them: `cross-machine-messages` and `asks-relay` (`loops/prompts/backlog.sh`, the golden file; both held), `usage-aware-drain` (`README.md`). `loops/docs/backlog.md` is 16 B under its budget and `loops/docs-budget.mjs` is `ship`'s, so no slice writes to the role doc: each new module's header comment is its doc, the prompt carries the rule, `README.md` names the remotes file.

## Slice 1: One view of every project on this machine

Stack: no · Reads: loops/docs/machinery.md · Tests: integration · Blocked by: none · Check: backlog/projects.test.mjs

**User stories:** US 1, 8.

**Build:** PRD _Implementation decisions_, _The gather_ (the machine config's repos only; remotes are slice 2). `backlog/projects.mjs` (new): `knownProjects(env)` (the machine config's repos via `loops/machine.mjs` `loadMachineConfig`, each with its config's `name` from `loops/config.mjs` `loadConfig` and `configIn`; a repo whose config won't load is kept as an error entry) and `gather(env, opts)` (for each project, `node <this Risa>/backlog/backlog.mjs list --json` and `prd list --json` as children with `cwd`, `RISA_CONFIG` and `RISA_MAIN` set to the project's, `RISA_*` variables of the caller's own project cleared; the rows not `done`, the open items counted by status; a failed child is the project's error, one warning line). A CLI (`node backlog/projects.mjs [--json]`): one block per project (a header `<name> · here · <main>`, then a row per topic: topic, state, flags, waiting), `--json` the list. In `backlog/backlog.mjs`: a new `projects` case passing its arguments to that CLI, and the usage comment's line. The new module's header comment is the doc.

**Acceptance criteria:**

- Integration test (`backlog/projects.test.mjs` (new)): a temp machine config listing two `makeRepo` repos with different names and id prefixes, each with a row or two (one `done`) and items in several statuses; `risa backlog projects` prints both blocks with the open rows only and the counts; `--json` gives the same; one repo with a broken config is an error entry with one warning while the other prints; no machine config: this repo alone. Every existing backlog test passes unchanged.

**Blocked by:** nothing. **Blocks:** 2, 3, 4.

## Slice 2: Projects on another machine, from their trunk

Stack: no · Reads: README.md · Tests: integration · Blocked by: 1 · Check: backlog/projects-remote.test.mjs

**User stories:** US 2, 3.

**Build:** PRD _Implementation decisions_, _Remote projects_. In `backlog/projects.mjs` (new in slice 1): `remotesProblems(raw)` and `loadRemotes(env)` (the file at `RISA_REMOTES`, else `~/.risa/remotes.json`; none is no remotes; a problem is one line each and leaves the remotes out with a warning), `cacheClone(remote, env, { fetch })` (new: `<RISA_PROJECTS_DIR or ~/.risa/projects>/<name>`, a `--filter=blob:none` clone on first use, a fetch when the last is over five minutes old or `fetch` is set, the time kept in the clone's git dir; the work tree at `origin/<trunk>`, the trunk from the clone's config; a failed fetch keeps the copy and returns its age), and `knownProjects` adding each remote not already a machine config repo's project. A remote's block header is `<name> · remote · <url> · fetched <age>`, with the note that running and idle aren't seen from the trunk; `--fetch` forces the fetch. `RISA_REMOTES` and `RISA_PROJECTS_DIR` set empty mean no remotes and no cache, as an empty `RISA_MACHINE_CONFIG` means no machine config; `loops/prompt-render.mjs` `renderPrompts` sets both empty, so a golden never depends on the machine's `~/.risa`. `README.md`: two lines under the machine config naming `~/.risa/remotes.json` and its shape.

**Acceptance criteria:**

- Integration test (`backlog/projects-remote.test.mjs` (new)): a bare origin in a temp dir holding a `makeRepo` project; the remotes file's checks (unknown key, a name twice, a relative url accepted only as a path that exists); the first gather clones and prints the remote's block with the trunk-only note; a second within five minutes doesn't fetch (a commit pushed to the origin meanwhile doesn't show) and `--fetch` shows it; a failed fetch (origin moved away) keeps the last copy and prints its age; a remote that is also in the machine config is read from here once; with `RISA_REMOTES` and `RISA_PROJECTS_DIR` empty a remotes file and clone in the temp home are ignored. Slice 1's test passes unchanged.

**Blocked by:** 1. **Blocks:** 4.

## Slice 3: Ranks across projects, in Risa's repo

Stack: no · Reads: backlog/registry.mjs · Tests: unit, integration · Blocked by: 1 · Check: backlog/priorities.test.mjs

**User stories:** US 4, 5.

**Build:** PRD _Implementation decisions_, _The ranks_. `backlog/priorities.mjs` (new, pure): `parsePriorities(text)`, `renderPriorities(entries)`, `setEntry(entries, { project, topic, rank, why, date })` (insert or move; rank past the end is last), `dropEntry(entries, key)`, `entriesFor(entries, project)`; its header comment is the doc (the file's form, the commands, that a rank is advice). In `backlog/backlog.mjs`: a new `priorities` case: with no subcommand (or `--for <project>`, `--json`) it prints the file of this repo; `set <project>/<topic> [--rank <n>] --why "<text>"` and `drop <project>/<topic>` refuse outside a `tool.self` repo, check the project and topic against slice 1's `gather` with no fetch (open rows only), and write `<paths.plans>/priorities.md` under the backlog lock as one backlog commit; `BACKLOG_FILES` gains that file. The usage comment's lines. `.prettierignore`: the priorities file beside the backlog's (the tool writes it; formatting would churn its diffs and `pnpm check` on the trunk would fail on its first write). A rank whose topic is done or gone is closed: `--for` skips it and the full listing marks it `(closed)`.

**Acceptance criteria:**

- Test (`backlog/priorities.test.mjs` (new)): unit cases for the pure module (insert at a rank shifting the rest, move up and down, drop, `entriesFor`, render then parse round trip, an empty file); integration in a temp `tool.self` `makeRepo` repo beside a second project in a temp machine config: `set` writes and commits only the priorities file as a backlog commit (a second within the amend window amends), `drop` removes, `priorities --for` prints one project's entries in order; refusals with one line each outside a `tool.self` repo, for an unknown project, and for a topic that project's table lacks or has `done`; a rank whose topic is later marked `done` is skipped by `--for` and shown `(closed)` in the full listing; a why holding a `|` round-trips; and this repo's `.prettierignore` lists the priorities file (read by the test from the checkout's ignore file, never written). Every existing backlog test passes unchanged.

**Blocked by:** 1. **Blocks:** 4.

## Slice 4: Every backlog sees its ranks; Risa's backlog is the central agent

Stack: no · Reads: loops/prompts/backlog.sh, loops/peers.mjs · Tests: integration · Blocked by: 2, 3 · Check: loops/backlog-across-prompt.test.mjs

**User stories:** US 6, 7.

**Build:** PRD _Implementation decisions_, _The prompts_, and the rank fill from _The ranks_. In `backlog/projects.mjs` (new in slice 1): `selfProject(projects)` (new: the known project whose config sets `tool.self`, local first, else a remote's clone), each row's `rank` filled from that project's priorities file (read with slice 3's `parsePriorities`), and a `ranks <name>` CLI verb printing one `<rank>\t<topic>\t<why>` line per open entry (closed ranks skipped; exit 0 with none; exit 1 with no Risa repo found). The verb never clones or fetches: it reads the local Risa checkout or an existing cache clone as it stands (no clone yet: no Risa repo found), and it reads files only (no git command at all), so a prompt is never held by the network and needs no shell `timeout` (macOS has none). When the Risa repo is a remote, each line ends with the clone's age, and the guide's catch-up runs `risa backlog projects --fetch` first, which refreshes the clone: that is how a project on another machine gets fresh ranks until `cross-machine-messages` lets the central agent tell it. In `loops/prompts/backlog.sh`: the ranks line beside the peer line (from `node backlog/projects.mjs ranks <name>`, its warnings kept out of the prompt like the peer list's): ranked topics in order with each why, as Risa's backlog session's advice; none ranked, a line saying so; no Risa repo, no line. In a `tool.self` repo whose gather knows another project, the central rule (PRD _The prompts_) after the peer line, and the guide's catch-up names `risa backlog projects`. `loops/sample-project/prompt-golden.txt` updated.

**Acceptance criteria:**

- Integration test (`loops/backlog-across-prompt.test.mjs` (new)): the backlog prompt rendered for a project with two ranks (both in order, with their whys), with none (the "none ranked" line), and with no `tool.self` repo known (no line); for a `tool.self` repo with another project in the machine config (the central rule and the catch-up's `projects` command) and alone (neither); a remote Risa with no cache clone yet gives no line and runs no git command (a stub `git` on `PATH` records none); with a clone, the line shows its age and the guide's catch-up names `projects --fetch`; a closed rank isn't shown; `projects --json` rows carry their rank. `loops/prompt-golden.test.mjs` passes with the updated golden file.

**Blocked by:** 2, 3. **Blocks:** nothing.

## Slice 5: The backlog's other file lists know the ranks file

Stack: no · Reads: loops/bye.mjs · Tests: unit · Blocked by: none · Check: loops/backlog-files.test.mjs

**User stories:** US 4.

**Build:** PRD _Implementation decisions_, _The ranks_ (the file joins the backlog's files). The two lists that spell the backlog's files by hand gain the ranks file (plans/priorities.md): `loops/bye.mjs` (the backlog role's dirty check: a ranks write left uncommitted is open work at `bye`) and `loops/dev-brought.mjs` `BACKLOG` (two branches sharing the file means nothing). Each list's comment names `backlog/backlog.mjs` `BACKLOG_FILES` as the one to keep in step.

**Acceptance criteria:**

- Unit test (`loops/backlog-files.test.mjs` (new)): in a temp repo, `bye`'s backlog check lists a dirty ranks file as open work; `dev-brought`'s backlog set ignores a branch pair sharing only that file. `loops/bye.test.mjs` and `loops/dev-brought.test.mjs` pass unchanged.

**Blocked by:** nothing. **Blocks:** nothing.
