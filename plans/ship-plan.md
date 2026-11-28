# Plan: ship

> Source PRD: [`plans/ship-prd.md`](ship-prd.md). User-story numbers (US) refer to it. Item RISA-1053. Topic `ship`.

## Status

**From the user:** nothing yet beyond the start (run-through, 2026-11-28).

**Landing mode:** run everything through (started run-through, 2026-11-28): start every ready slice, land each green wave, ask only real questions.

**Now (2026-11-28):** wave 3 landed in main as `0be2f82` through PR 51 (tier unit, run 46194264468 green on `73d2ebb`; a first run failed only on a flaky `loops/dispatch-restart.test.mjs` case, filed as RISA-1101; Codex clean; an unsynced tip, so `risa sync` first). Report filed, to-test `to-test/2026-11-28-1706-ship.md`; worktree `ship-3` removed. Slice 3 merged as `03c8855` (opus). All four verbs are in `release/ship.mjs`; no slice is left. **What remains, the last wave:** the four `hooks.ship*` keys in `risa.json` (`shipCheck`, `ship`, `shipSmoke`, `shipNotify`, each `node release/ship.mjs <verb>`; see slice 2's first commit for the two it had), blocked on the release below. Do it on `prd/ship` directly (a config edit, no slice), check `risa project-check`, gate by CI, land, mark RISA-1053 `risa backlog done`, then `risa rm ship`. **A fresh session:** check `readlink ~/.local/bin/risa`; while it is still v0.2.3, ask the backlog session (ListAgents, `backlog (risa)`) where the release stands, set a background loop on the link, and wait. Before the first real ship: RISA-1099.

**Resumed after an interruption (2026-11-28, 22:10Z):** no cut-off landing (no journal); git agrees with the above (no slice worktree or branch, `prd/ship` one status commit ahead of main `0be2f82`). `~/.local/bin/risa` still links v0.2.3 and `origin` has no v0.2.4 tag. Asked the backlog session where the release stands; a background loop watches the link (start it again in a fresh session). The backlog at this boundary: nothing new for `ship` (RISA-1095, 1097, 1099, 1100, 1101 already sit in their fixes topics).

**Open issue, the hooks in `risa.json`:** the linked install (v0.2.3, `008e6ff`) predates slice 1 and refuses `hooks.ship*` as unknown keys, so with them in this repo's `risa.json` every `risa` command here fails (seen in `ship-2`). Decision: slices 2 and 3 land without the four hook keys; they go into `risa.json` as a last small change once a release containing `f0bb832` or later is installed and `~/.local/bin/risa` links to it (the release and relink aren't ours). The backlog session agrees with the order (and against any window on the checkout's `bin/risa`); v0.2.4 isn't cut, it is asking the user and will message this session when it is installed and linked. Slice 3's brief needs the same: no `hooks.shipSmoke`/`hooks.shipNotify` in `risa.json` until then.

**Gate on this machine:** the local full check can't go green: RISA-1076 (this session sets `CLAUDE_CONFIG_DIR`: dispatch, drain, usage tests fail) and, with it unset, load timeouts (RISA-1096). Wave 1's gate was `ci.yml` on the PR, agreed with the backlog session; its one failure was RISA-1085 (`loops/check-run.test.mjs` on pull-request runs), known, and `risa land` at tier none landed on Codex's clean verdict. Do the same until those land.

**For slices 2 and 3:** facts are stored per phase as raw `key=value` lines keeping repeats; the report's resume line uses `tool.prd`; `--from` needs every earlier phase passed; `loops/config.mjs` exports `isVersion`; a lock naming no pid is refused, never taken over. Codex's open finding is RISA-1097 (`fixes-bug`: a killed runner leaves its hook alive and its lock takeable).

| Slice | Wave | State                     | Merge into `prd/ship` |
| ----- | ---- | ------------------------- | --------------------- |
| 1     | 1    | merged                    | `bde2083`             |
| 2     | 2    | merged (fix `98ee143` in) | `d6456cd`             |
| 4     | 2    | merged                    | `d4d9c3b`             |
| 3     | 3    | merged, landed            | `03c8855`             |

**Backlog:** claim RISA-1053 as slice 1 starts; it is `done` after slice 3 lands (slice 4 may land after it).

## Architectural decisions

- **The tool owns the order, a project owns the steps.** `loops/ship.mjs` knows the phases, the record, resuming and the report, and nothing about tags, `package.json` or deploys; `release/ship.mjs` knows Risa's steps and nothing about phases or records. They meet only through `risa.json`'s `hooks.ship*` and the existing hook contract (the hook runner's `runHook` and `fact`).
- **Additive:** four optional config keys and one new command; no key renamed or removed, no command's output changed.
- **Hermetic tests:** temp repos (`loops/sample-project/repo.mjs` `makeRepo`, `loops/land-fixture.mjs`) with a bare `origin`; `RISA_SHIPS_DIR`, `RISA_ASKS_DIR`, `RISA_MACHINE_CONFIG` and `HOME` at temp paths; a fake `gh` on `PATH`. No test pushes to the real `origin`, tags this repo or writes the real `~/.risa`.
- **A ship is the user's word.** No slice wires ship into the dispatcher, a prompt's trigger or a default.

## How to run this plan

- **Waves:** wave 1 is slice 1 (the scaffold). Wave 2 runs slices 2 and 4 (both after 1: slice 2 owns `release/` and `risa.json`, slice 4 owns the doc). Wave 3 is slice 3 (after 2: the same `release/ship.mjs`).
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing.
- **Other topics:** the row's hot files are `loops/ship`, `loops/config.mjs`, `loops/prd.sh`, `release/`, `risa.json`, `vitest.config.mjs`, `loops/docs/ship.md`, `loops/docs-budget.mjs`, `loops/doc-sections.test.mjs`, `CHANGELOG.md` and `AGENTS.md`. Running topics hold some: `risa-next-2` (`loops/config`, `loops/prd.sh`: slice 1 only) and `fixes-bug` (`loops/docs`, `loops/doc`: slice 4 only), so no slice spans two running topics. If either still holds its file when that slice is due, the orchestrator holds the slice until that topic's wave lands. Planned or held rows that meet these files: `risa-next-4` (`loops/config`), `usage-aware-drain` (`loops/docs`), `staging-ship` and `asks-relay` (`loops/prd.sh`).
- **Docs:** slice 4 writes `loops/docs/ship.md`; each new module's header comment says the rest.

## Slice 1: The scaffold runs a project's phases

Stack: no · Reads: loops/docs/project-config.md · Tests: unit · Blocked by: none · Check: loops/ship.test.mjs

**User stories:** US 1, 2, 3, 4, 5, 6.

**Build:** PRD _Implementation decisions_, _The ship module_. `loops/ship.mjs` (new): `PHASES` (`check`, `ship`, `smoke`, `notify` with their hook names); `nextPhases(record, { from })` (pure: the phases still to run, or a refusal for a finished record); `shipsDir()` (`RISA_SHIPS_DIR`, else the main checkout's `.loops/.ships`); the record's read and write, and the project's one lock (exclusive create of `.lock` in the ships folder with the pid, whatever the version; a dead pid's taken over); `reportText(record, project)` (pure); `runShip(version, { dryRun, from })`, calling each hook through the hook runner's `runHook` (hooks.mjs, unchanged) with the version as its argument and `RISA_SHIP_VERSION` in its env, writing the record after each phase, and filing the report through the asks store's `createAsk` (asks.mjs, unchanged) (kind report, topic `ship`) into the asks directory `prd.sh` passes; a CLI with the exit codes the PRD names. `loops/config.mjs` `SHAPE`: `hooks.shipCheck`, `hooks.ship`, `hooks.shipSmoke`, `hooks.shipNotify`, each `command?`. `loops/prd.sh`: a `ship)` line exec'ing the module (setting `RISA_SHIPS_DIR` beside `RISA_ASKS_DIR` as it does for asks), and its line in the usage text.

**Acceptance criteria:**

- Unit test (`loops/ship.test.mjs` (new)): `nextPhases` on no record, a record failed at `smoke` (resumes at `smoke`), `--from ship` on that record (`ship`, `smoke`, `notify`), a finished record (refused), and `--from notify` on a finished record (runs `notify` again); `reportText` for a finished ship (each phase, the hooks' facts, a skipped phase named) and a failed one (the phase, its tail, the resume command).
- Command tests in the same file, on a temp repo whose config's hooks are stub scripts that print facts and record their calls: `risa ship 1.2.3` runs the four in order with `1.2.3` as the argument and `RISA_SHIP_VERSION=1.2.3`, exits 0, and files one report; a missing `hooks.shipSmoke` is printed `skipped`; a config with no `hooks.ship` and a bad version each exit 2 before any hook; a failing `shipSmoke` exits 1, files a failure report, and a re-run calls only `shipSmoke` and `shipNotify`; a finished version exits 2; `--dry-run` runs only `shipCheck`, writes no record and files no report; a live lock exits 2, also for a second version, and a dead pid's lock is taken over.
- `loops/config.test.mjs` passes unchanged, and a config with the four keys loads.

**Blocked by:** nothing. **Blocks:** 2, 4.

## Slice 2: Risa checks, bumps, tags and pushes

Stack: no · Reads: loops/docs/ship.md (if landed), plans/ship-prd.md · Tests: unit · Blocked by: 1 · Check: release/ship.test.mjs

**User stories:** US 7, 8.

**Build:** PRD _Implementation decisions_, _Risa's hooks_ (check and ship). `release/ship.mjs` (new), a CLI with verbs `check <version>` and `ship <version>` (the other two arrive in slice 3) and the shared helpers: the highest `v*` tag on `origin`, the commit CI must have passed (`origin/main`'s newest commit that changes more than the backlog's files: later commits touching only `plans/` don't count) and CI's conclusion on it (through the existing CI reader, `listRuns` with `--commit <sha>` and its `WORKFLOW_NAME` filter, from ci-runs.mjs, unchanged), the version comparison. `ship` works in a temporary worktree detached at `origin/main` and removes it on every exit; it sets the package file's `version` by replacing that one value, and in `CHANGELOG.md` turns `## Unreleased` into `## v<version>` with a new empty `## Unreleased` above it; it commits with the subject `chore(release): v<version>`; it pushes `HEAD:refs/heads/main` without force, then makes and pushes the annotated tag; a tag already on `origin` whose commit's package file has the version prints the facts and exits 0. `risa.json` gets two new hooks naming the two verbs, `hooks.shipCheck` and `hooks.ship`; also the two verbs; `release` added to `paths.tooling`. `vitest.config.mjs`: the `release/` folder's tests in `tooling:unit`.

**Acceptance criteria:**

- Command test (`release/ship.test.mjs` (new)), a throwaway repo with a bare `origin`, tags `v0.1.0` and `v0.2.0`, and a fake `gh` answering `run list` for the tip: `check 0.2.1` passes and prints `tip=`; `check 0.2.0` (tagged), `check 0.1.9` (not above) and a failed, running or missing CI run each exit non-zero with a line naming why; a green commit followed only by a commit to `plans/backlog.md` passes.
- `ship 0.2.1`: `origin/main` gains one commit with the subject `chore(release): v0.2.1` whose only changes are the package file's version and the changelog's `## Unreleased` becoming `## v0.2.1` under a new empty one; `origin` has the annotated tag `v0.2.1` at it; the main checkout's branch, index and files are unchanged; no worktree is left. A second `ship 0.2.1` exits 0 without a new commit. An `origin/main` that moves between the worktree's start and the push makes it exit non-zero with no tag pushed.
- `risa project-check` passes on this repo's `risa.json`.

**Blocked by:** 1. **Blocks:** 3.

## Slice 3: Risa installs the tag, tries it and tells pinned projects

Stack: no · Reads: plans/ship-prd.md · Tests: unit · Blocked by: 2 · Check: release/ship-smoke.test.mjs

**User stories:** US 6, 9, 10.

**Build:** PRD _Implementation decisions_, _Risa's hooks_ (smoke and notify). Slice 2's release/ship.mjs gains verbs `smoke <version>` (install at `$HOME/.risa/releases/v<version>` by `git worktree add --detach` at the tag, reusing one already at it and refusing one at another commit; then `loops/machine.mjs check`, `bin/risa --root`, `bin/risa doc planner`, and `bin/risa backlog list` from this repo's main checkout, a read; prints `install=` and `link=`) and `notify <version>` (the machine config's other repos whose `risaVersion` is below the version each get a report, topic `risa-release`, filed by running the install's `bin/risa ask --topic risa-release --report …` from that repo with `RISA_ASKS_DIR`, `RISA_SHIPS_DIR`, `RISA_SKEPTIC_DIR`, `RISA_NOTICES_DIR`, `RISA_CONFIG` and `RISA_CONFIG_FOUND` removed from its env; prints `notified=` for each and `elsewhere=`). Never touches `~/.local/bin`. `AGENTS.md`'s _Releases are tags_ line: releases are cut with `risa ship <version>`, which bumps, tags, installs, tries and tells. `risa.json` gets two new hooks naming the two verbs, `hooks.shipSmoke` and `hooks.shipNotify`.

**Acceptance criteria:**

- Command test (`release/ship-smoke.test.mjs` (new)), a throwaway repo cloned from this checkout's `HEAD` and tagged, `HOME` and `RISA_MACHINE_CONFIG` at temp paths: `smoke <version>`, its `backlog list` run from a `makeRepo` sample project (never this checkout's backlog), makes the install and prints `install=` and `link=`; run again it reuses it; an install at another commit makes it exit non-zero; an install whose `bin/risa --root` fails (a broken `bin/risa` committed at the tag) exits non-zero naming the step.
- `notify <version>`, its install made by running `smoke` first in the same test, run with `RISA_ASKS_DIR` and `RISA_CONFIG` set to the shipping repo's (as a ship's hook inherits them): a machine config listing the repo and two sample projects, one with `risaVersion` below and one at the version: only the first gets one report (read with `risa asks --json` there), the shipping repo's asks get none, and the first is printed `notified=`; with no other repo it prints only `elsewhere=`.
- Slice 2's release/ship.test.mjs passes unchanged.

**Blocked by:** 2. **Blocks:** nothing.

## Slice 4: The ship doc

Stack: no · Reads: loops/docs/project-config.md · Tests: unit · Blocked by: 1 · Check: loops/doc-sections.test.mjs

**User stories:** US 2, 3.

**Build:** PRD _Implementation decisions_, _The doc_. `loops/docs/ship.md` (new, under 1 KB): the four phases and their hook keys, the hook contract (the version as the argument, `RISA_SHIP_VERSION`, `key=value` facts), the record, resuming and `--from`, `--dry-run`, the report, and that only the user's word starts a ship (never the dispatcher, an orchestrator or a loop). The doc follows the doc test's rules: it opens with `# Title` and an intro paragraph, and names commands as `{{prd}}`, never literally; `ship` then appears in `doc`'s role list. `loops/docs-budget.mjs` `BUDGETS`: the doc at 1 KB. `loops/doc-sections.test.mjs` `LAST`: the doc and its last heading. `CHANGELOG.md`: a line under `## Unreleased` naming the new doc and its headings (the headings check, `pnpm docs:headings`, needs it).

**Acceptance criteria:**

- Unit test (`loops/doc-sections.test.mjs`): its every-generic-doc pin passes with the new doc listed, and its last heading is the one `LAST` names. `loops/doc.test.mjs` passes unchanged.
- `pnpm docs:budget` and `pnpm docs:headings` pass.

**Blocked by:** 1. **Blocks:** nothing.
