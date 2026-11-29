# Plan: risa-next-3-2

> Source PRD: [`plans/risa-next-3-2-prd.md`](risa-next-3-2-prd.md). User-story numbers (US) refer to it. Item RISA-820. Topic `risa-next-3-2`.

## Status

**From the user:** (none yet)

**Landing mode:** run everything through (started run-through; land each green wave unasked, ask only real questions).

**Now:** wave 1 landed in main as b637873 (PR #104, CI unit green run 46252828675; `--no-review`: Codex out of credits). Wave 2 starting 2026-11-29: slices 2–5 in parallel, all opus (sync at the boundary needed no merge). All four merged (d2e0467, c5aed68 last); wave CI run 46254476984 failed (stack, load-gate, reclaim tests: new.sh slice starts); slice 2 fix merged (1f86163: Repo read by slice-fields, cross.mjs only for a side); CI rerun. Slice 4: the home gate refuses a side named in the plan with no branch yet. Docs fold-in (planner `Repo` field, orchestrator cross order, machinery names/marker) waits for the last landing: nothing consumes `Repo` until wave 2. Slice 1's CLI flags (its hand-off): `project <name> [--who]`, `repo <n>`/`repos` (plan on stdin), `names <home> <topic> --main <m> [--slice <n>]` (prints topic, worktree, prd, slice, sliceWorktree), `mark <home> <topic> --main <m> --home-main <hm>`, `marker --main <m> (--topic|--branch)`, `unmark <home> <topic> --main <m>`; refusal exit 1, usage exit 2.

| Slice | Wave | State  | Merge into `prd/risa-next-3-2` |
| ----- | ---- | ------ | ------------------------------ |
| 1     | 1    | merged | 2efbc4a                        |
| 2     | 2    | merged | 31cf5ed                        |
| 3     | 2    | merged | c1e6b08                        |
| 4     | 2    | merged | d2e0467                        |
| 5     | 2    | merged | c5aed68                        |

**Open from hand-offs:** slice 3: the prompt's backlog line (plain `risa backlog note`) would hit the side's backlog from a side worktree; the commit-scope line names the home topic, the side's hook may want `<home>-<topic>`; check both once slice 2 runs a real side. Slice 2: inside a side run, `RISA_CROSS_HOME` is the signal; the side's `RISA_CONFIG`/`RISA_CONFIG_FOUND` set, `TRUNK`/`RISA_MAIN` unset (slice 5's `rm.sh` needs the same).

**Slice models:** all opus (cross-repo state and refusals to work out).

**Backlog:** claim RISA-820 as slice 1 starts; `done` after the topic lands.

## Architectural decisions

- **One module knows the sides:** `loops/cross.mjs` (new) is the only code that reads `Repo` fields, finds a subproject, names a side or reads a marker; shell scripts call its CLI. The land gates live in `loops/cross-gate.mjs` (new).
- **A topic with no `Repo` field is untouched:** every script, prompt and gate behaves as today, byte for byte; existing tests pass unchanged.
- **A side is run by this release's own scripts from the side's main checkout** (`find_repo` then finds the side's config, trunk, prefixes, leases and hooks); never by the side's pinned release, never by editing the side's backlog or registry.
- **No running topic's hot file:** nothing in `loops/prd.sh`, `loops/lib.sh`, `loops/stack*`, `loops/rotate*`, `loops/dispatch.mjs`, `bin/risa`, `loops/sample-project/` or `CHANGELOG.md`.

## How to run this plan

- **Waves:** wave 1 is slice 1 (the cross module and the `Repo` field). Wave 2 is slices 2, 3, 4 and 5, each on its own file set, all using slice 1's CLI.
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing.
- **What each slice owns:** 1: `loops/cross.mjs`, `loops/slice-fields.mjs`, `loops/cross.test.mjs`. 2: `loops/new.sh`, `loops/new.test.mjs`. 3: `loops/prompts/slice.sh`, `loops/prompt.test.mjs`. 4: `loops/cross-gate.mjs`, `loops/land.sh`, `loops/land-cross.test.mjs`. 5: `loops/rm.sh`, `loops/rm-cross.test.mjs`.
- **Other topics:** the row's hot files are `loops/cross`, `loops/slice-fields.mjs`, `loops/new.sh`, `loops/prompts/slice.sh`, `loops/land.sh`, `loops/rm.sh`. No running topic holds them. Held rows that meet them: `asks-relay` (`loops/prompts`, `loops/prompt.test.mjs`) and `staging-ship` (`loops/land.sh`); if either starts first, the slice editing that file waits for its edit to land.
- **Docs at landing:** the planner doc's slice fields gain `Repo`; the orchestrator doc gains the cross landing order (PRD _The orchestrator's order (folded into the orchestrator doc at landing)_); machinery names the side's names and marker. Trim to the docs budget. A new `##` heading in a role doc adds this topic's own line under `## Unreleased` in `CHANGELOG.md` (`pnpm docs:headings`; research-store holds that file: add only your own entry, per the rules across PRDs).

## Slice 1: The cross module and the Repo field

Stack: no · Reads: loops/docs/project-config.md · Tests: unit · Blocked by: none · Check: loops/cross.test.mjs

**User stories:** US 1, 3.

**Build:** PRD _Implementation decisions_, _The cross module_. In `loops/slice-fields.mjs`: `repo` joins `OPTIONAL_FIELDS` and `--get` (`--get repo` prints the value or nothing); the default output prints `Repo: <name>` only when set; a value not matching `^[a-z0-9][a-z0-9-]*$` is a fields error (exit 1, as a bad `Model`). New `loops/cross.mjs`: `projectNamed` (from `loadMachineConfig`, `configFor` and `workSwitch` in `loops/machine.mjs`, `loadConfig` in `loops/config.mjs`; refusals: no machine config, not listed, work off), `sliceRepo`, `sideRepos`, `sideNames`, `writeMarker`, `readMarker`, `markerFor`, `dropMarker`, and the CLI (`project`, `repo`, `repos`, `names`, `mark`, `marker`, `unmark`), with a header comment in the repo's style.

**Acceptance criteria:**

- Unit test (`loops/cross.test.mjs`, new): with a machine config listing two throwaway repos (names `home` and `side`, `side` with prefixes `feature/` and `task/`), `projectNamed("side")` returns its main and config; an unlisted name refuses naming the `machine.json` line; `work: false` refuses with the work switch's line.
- The same file: `sliceRepo` reads `Repo: side` from a slice's fields line and null when absent; `slice-fields.mjs <n> --get repo` prints it; `Repo: Side!` is an error; a plan without `Repo` prints exactly today's default output.
- The same file: `sideNames("home", "t", sideConfig)` gives `home-t`, `feature/home-t`, `task/home-t/3`; a marker written is read back by `readMarker` and by `markerFor` from its branch, and gone after `dropMarker`; the CLI prints `key=value` lines and exits 1 on a refusal.
- `loops/slice-fields.test.mjs` passes unchanged.

**Blocked by:** none. **Blocks:** 2, 3, 4, 5.

## Slice 2: Starting a slice in a subproject

Stack: no · Reads: loops/docs/machinery.md · Tests: unit · Blocked by: 1 · Check: loops/new.test.mjs

**User stories:** US 2, 3, 4, 9.

**Build:** PRD _Implementation decisions_, _Starting a slice in a subproject_. In `loops/new.sh`, the `slice` case: after the plan's section check, `cross.mjs repo <n>`; a value other than `$project_name` refuses unless `config_get tool.self` is true (naming that a subproject topic files a Risa item), refuses on `cross.mjs project`'s line, then, from the side's main checkout with this file's own path: `new.sh prd <home>-<topic>` when `.loops/<home>-<topic>` is missing (then `cross.mjs mark`), and `new.sh --plan-file <tmp> slice <home>-<topic> <n>`; then exit with its status. New option `--plan-file F`: the slice's plan text from F instead of `git show`. A side's prd worktree (`RISA_CROSS_HOME` set by the caller) skips the "Start its orchestrator" lines; the slice's ready lines add `risa         <home topic worktree>/bin/risa (the topic's Risa; plain risa runs the pinned release)`. Update the header comment.

**Acceptance criteria:**

- Unit test (`loops/new.test.mjs`, a second throwaway repo beside its own, both listed in a machine config via `RISA_MACHINE_CONFIG`, the home's config with `tool.self`): a slice with `Repo: <side>` makes the side's `.loops/<home>-<topic>` on its prd prefix from its trunk, the marker, and `.loops/<home>-<topic>-<n>` on its slice prefix from that branch; a second slice reuses the side's topic worktree; the output names the home's Risa command.
- The same file: an unlisted side, a side with work off, and a home without `tool.self` each refuse with one line, making no worktree or branch in either repo.
- The same file: the side's PRD cap counts the side's topic worktree (at the cap, the slice refuses with the cap line); a slice with no `Repo` is made as today (existing cases unchanged).

**Blocked by:** 1. **Blocks:** none.

## Slice 3: The slice prompt for a subproject slice

Stack: no · Reads: none · Tests: unit · Blocked by: 1 · Check: loops/prompt.test.mjs

**User stories:** US 5.

**Build:** PRD _Implementation decisions_, _The slice prompt_. In `loops/prompts/slice.sh`: `cross.mjs repo <n>` on the plan text; for another repo, `cross.mjs project` and `cross.mjs names` give the side's main and names; the worktree line names `<side main>/.loops/<home>-<topic>-<n>` on its slice branch (from its prd branch); a new line says to run every Risa command there as `$here/bin/risa` (plain `risa` runs the subproject's pinned release); the stack line reads that worktree's `.env.loop`; the format line uses the side's `commands.format` (`loops/config.mjs` with `RISA_CONFIG` at its config) and diffs against the side's prd branch. A lookup that refuses prints its line and exits 1. No `Repo`: unchanged.

**Acceptance criteria:**

- Unit test (`loops/prompt.test.mjs`): a plan whose slice 2 says `Repo: side` (both repos in a `RISA_MACHINE_CONFIG`) gives a prompt naming the side's worktree path, its slice and prd branches, `<prd worktree>/bin/risa check` and the side's format command; slice 1 of the same plan names the home's worktree as today.
- The same file: an unlisted side prints the refusal and exits 1.
- `loops/prompt-golden.test.mjs` passes unchanged.

**Blocked by:** 1. **Blocks:** none.

## Slice 4: The land gates

Stack: no · Reads: loops/docs/ship.md · Tests: unit · Blocked by: 1 · Check: loops/land-cross.test.mjs

**User stories:** US 6, 7.

**Build:** PRD _Implementation decisions_, _The land gates_. New `loops/cross-gate.mjs`: `homeGate({ homeMain, topic, planText })` and `sideGate({ sideMain, branch, releasesDir })`, each null or a refusal line, using the cross module's CLI and the landed module's `lastLanding` (both read only); the full-check record read as `rm`/`land` read it (`<git dir>/<project name>-checked`, `<sha> full`); `risaVersion` at the side's tip from its config file (`.risa/config.json`, else `risa.json`); the tag `v<x>` in the home repo contains the landing (`git merge-base --is-ancestor`); installed under `~/.risa/releases/v<x>` (`RISA_RELEASES_DIR` for tests). CLI: `cross-gate.mjs check --branch <b>` (exit 0, or 1 with the line). In `loops/land.sh`: one call after the sync refusal and before the CI gate, skipped only for `--force --by-user` (the report says so). Header comments in both.

**Acceptance criteria:**

- Unit test (`loops/land-cross.test.mjs`, new, on the land fixture): the home's `prd/` branch of a plan with a side refuses while the side's topic branch lacks a full check on its tip, while it lags its trunk, and while its worktree is dirty, each naming the side and the step; with all three met the gate passes.
- The same file: a side branch with a marker refuses before the home's landing, then with a `risaVersion` whose tag lacks the landing, then with the release not installed; with all met it passes.
- The same file: a branch with no side and no marker passes the gate untouched; `--force` alone still refuses on the gate, `--force --by-user` doesn't. `loops/land-gate.test.mjs` passes unchanged.

**Blocked by:** 1. **Blocks:** none.

## Slice 5: Ending a cross-repo topic

Stack: no · Reads: loops/docs/machinery.md · Tests: unit · Blocked by: 1 · Check: loops/rm-cross.test.mjs

**User stories:** US 8.

**Build:** PRD _Implementation decisions_, _Ending the topic_. In `loops/rm.sh`, for a PRD worktree whose plan (`cross.mjs repos`) has sides: before any teardown, for each side with a marker (`cross.mjs marker`), refuse unless its topic branch is merged into the side's trunk or `--force`; then, from the side's main checkout with this file's own path, `rm.sh` each of the side's slice worktrees (`<home>-<topic>-<n>`), then its topic worktree, then `cross.mjs unmark`; a side with no marker is skipped, and a side worktree already gone (the side's own `tidy` removed it) is skipped, not an error. Then the home's teardown as today. Update the header comment.

**Acceptance criteria:**

- Unit test (`loops/rm-cross.test.mjs`, new; prior art `loops/rm-done.test.mjs`): with a side whose topic branch is merged into its trunk, `rm.sh <topic>` in the home removes the side's slice and topic worktrees and the marker, then the home's worktree.
- The same file: an unmerged side refuses before anything in either repo is removed; with `--force` it goes; a side never started (no marker) is skipped, and so is a side worktree already removed.
- The same file: a topic with no `Repo` field is removed as today.

**Blocked by:** 1. **Blocks:** none.
