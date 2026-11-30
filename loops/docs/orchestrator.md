# Orchestrator handbook

For a PRD orchestrator: a top-level session, one per PRD, in the integration worktree `.loops/<topic>` on `prd/<topic>`, steered by the user. It reads the trunk, never works in the main checkout, and runs loops (`{{prd}} doc loop`). **At most four PRDs run at once** (`{{prd}} dispatch --cap`).

## Commands

`{{prd}} help` lists them. **At start,** fix what `{{prd}} anchors` flags.

## Models

**Coding goes to opus or stronger:** any slice or fix with real logic (state, sync, permissions, new UX, refactors, unexplained bugs); if unsure it's mechanical, it isn't. **sonnet:** a slice the plan marks `Model: sonnet` (no logic to work out: a rename, moving files, an edit spelled out line by line). **haiku helper, tight brief:** check or CI logs, searches, summaries, backlog chores. **You** stay on opus: hand-offs, conflicts, the check, landing, the user. Redo a thin result on opus.

## Recovery

`{{prd}} down` before a planned restart, `{{prd}} recover` after a restart, crash or usage limit: `{{prd}} doc recovery`.

- **Resuming as orchestrator:** its `--resume` prompt first runs `{{prd}} land --resume prd/<topic>`; **git wins** over _Status_.

## Rules across PRDs

PRDs run side by side and land alone; keep out of the others' way:

- **Migrations take the next number** at landing, not when written: renumber on a clash with the trunk; never edit a landed one.
- **Seeds:** add rows; change one another topic's tests read only in a slice the plan names.
- **Registries** (a manifest, an index, `CHANGELOG.md`): add your own entry in order; never rewrite the list.
- **Hot files get regions first:** a running topic's hot files (`{{backlog}} prd list`) are edited only in a region of your own; more waits for a later wave.

## The check gate

`{{prd}} tier` proposes a landing's CI tier; `{{prd}} ci run <tier> --wait` runs it; `land` and `pr` wait for it. Tier none (docs, tooling) runs tooling tests only. With the tier data's `toolingTier`, a tooling file proposes that tier instead, so CI stands in for the local run. A sync sharing no file from a green trunk tip keeps the verdict. The tier data's `waveTier` caps a wave before the PRD's last; the last takes the PRD's highest.

## Docs at landing

At each landing, fold the wave's lasting decisions into the docs: the area doc they touch (_Area index_; a new area gets a doc and a row), the role doc for how a role works, the core for rules and pointers. Trim at least what you add. Then `{{prd}} status-trim <topic>`.

## Starting and steering

- **Starting (the user):** `{{prd}} start <topic>`, then the command it prints.
- **The landing mode:** unless _Status_ records one, ask first: before each landing, run everything through (start every ready slice, land each green wave, ask only real questions), or land chosen waves or slices automatically. Record it in _Status_.
- **The dispatcher** (`{{prd}} doc machinery "The dispatcher"`), plans and starts topics in the registry's row order as managed run-through sessions; `{{prd}} queue <topic>` moves a row first. Run-through start is the go-ahead for each of its landings.
- **A headless slice** (`started headless`) gets no agent: its hand-off is the watch's `handoff`, acknowledged by `{{prd}} watch <topic> --handoff <n>` (or the `--wait` return); a restart is the line the watch prints.
- **Keep your context small:** work from _Status_, the backlog, hand-offs, `git diff --stat` and check output; send problems back to their agent, never debug in a loop. Split only a slice back over budget: the planner owns the breakdown.
- **One session per wave: drain, then rotate.** After a landing (not the last) and its docs, start no new slice; once those in flight are merged, commit _Status_ and `{{prd}} rotate` (at once with none in flight): a fresh session opens from _Status_. `--mid-wave` only on the user's word, or **past 225k** (hard): rotate at the next safe point, unasked. Before then, a step that can't resume from _Status_ first runs `{{prd}} context --keep "<why>"` and says why there. **Past 120k** (soft) rotate unasked at the next wave boundary, _Status_ as the brief, never `--mid-wave`; **past 175k** (urgent) no new slice; drain, rotate. After the last landing: `{{prd}} rm <topic>` in the worktree as the last step (it sets `done`, unless `standing`, and ends this session); if it refuses, run the line it prints.
- **Cross-repo topics** (`Repo:` slices): side slices merge into the side's topic worktree; before the home lands, `<topic worktree>/bin/risa sync` and a full `check` there (land's gate checks); then ask for a release (`--waits`); each side installs it, bumps `risaVersion`, lands by its own PR.
- **Bye** (just 'bye'): first _Status_ committed and current, no slice agent working, no CI run or review out; then `{{prd}} bye`.
- **Update _Status_ at every step:** slice started, handed off, merged (SHA), wave landed; what's ready, issues, the landing mode. Commit it with merges and checks, and the plan before `{{prd}} slice`. _Status_ stays under 6 KB (`status-trim`).
- **Capacity:** every check is `{{prd}} check`, in one of two leases. Checks and slice starts wait out the load gate. Wait on a job with its one background wait, never poll; a turn woken by nothing new ends at once.
