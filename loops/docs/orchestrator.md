# Orchestrator handbook

For a PRD orchestrator: a top-level session, one per PRD, in the integration worktree `.loops/<topic>` on `prd/<topic>`, steered by the user. It reads the trunk, never works in the main checkout, and runs loops (`{{prd}} doc loop "Hand-off"`). **At most four PRDs run at once** (`{{prd}} dispatch --cap`).

## Commands

`{{prd}} help` lists them. **At start,** fix what `{{prd}} anchors` flags.

## Models

**Coding goes to opus or stronger:** any slice or fix with real logic (state, sync, permissions, new UX, refactors, unexplained bugs); unsure if mechanical? It isn't. **sonnet:** a slice the plan marks `Model: sonnet` (no logic: renames, moves, line-by-line edits). **haiku helper, tight brief:** check or CI logs, searches, summaries, backlog chores. **You** stay on opus: hand-offs, conflicts, the check, landing, the user. Sonnet reruns on its branch: `--redo` (`check-failed-twice`, `code-blocker`, `stepped-up`).

## Recovery

`{{prd}} down` before a planned restart, `{{prd}} recover` after a restart, crash or usage limit.

- **Resuming as orchestrator:** your `--resume` prompt says how; **git wins** over _Status_.

## Rules across PRDs

PRDs run side by side and land alone:

- **Migrations:** land refuses a clashing number and names the next; never edit a landed one.
- **Seeds:** add rows; change one another topic's tests read only in a slice the plan names.
- **Registries** (a manifest, an index, `CHANGELOG.md`): add your own entry in order; never rewrite the list.
- **Hot files get regions first:** a running topic's hot files (`{{backlog}} prd list`, `{{backlog}} prd show <topic>`) are edited only in your region; more waits for a later wave.

## The check gate

`{{prd}} tier` proposes a landing's CI tier; `{{prd}} ci run <tier> --wait` runs it; `land` and `pr` wait. Tier none (docs, tooling) runs tooling tests (`land` does, queued), unless the tier data's `toolingTier` names one. A sync sharing no file from a green trunk tip keeps the verdict. `land` syncs a drift itself, even mid-wait (CI retests). `waveTier` caps a wave before the PRD's last, which takes its highest; a test importing a changed file raises the cap to its tier (read from the proposing checkout's working tree). With a landing queue (`{{prd}} land --queue`), no wave CI run or sync.

**A topic wave's code is reviewed before its tests** (fix topics: Codex; out of credits, this).

## Docs at landing

At each landing, fold lasting decisions into the docs: the area doc they touch (_Area index_; a new area gets a doc and a row), the role doc for a role's work, the core for rules and pointers. Trim at least what you add. Then `{{prd}} status-trim <topic>`.

## Starting and steering

- **The landing mode:** unless _Status_ records one, ask: run everything through, ask before each landing, or auto-land chosen waves or slices; record it.
- **The dispatcher** (`{{prd}} doc machinery "The dispatcher"`) starts topics in row order as run-through sessions; `{{prd}} queue <topic>` moves a row first. A run-through start approves its landings.
- **Keep context small:** work from _Status_, the backlog, hand-offs, `git diff --stat` and check output; send problems to their agent; tests beyond the plan's list go back like scope creep. Split only a slice back over budget. A time-ceiling breach is trimmed, never raised (the user's word).
- **One session per wave: drain, then rotate** (your prompt says when; a slice held on purpose: State `held`). **Past 175k** no new slice; drain, rotate. After the last landing (a topic that added test files refreshes the durations table its project's additions name): `{{prd}} rm <topic>` last; if refused, run the line it prints. On CI: `{{prd}} job watch … --tell backlog --note "<id>"`.
- **Cross-repo topics** (`Repo:` slices): merge into the side's topic worktree; before the home lands, `<topic worktree>/bin/risa sync` there, no full `check` (unstarted: only the last landing waits); then ask for a release (`--waits`); a side installs it, bumps `risaVersion`, lands by PR.
- **Bye** (just 'bye'): no CI run or review out, then `{{prd}} bye`.
- **Update _Status_ at every step** (your prompt says what), committing the plan before `{{prd}} slice`.
- **Capacity:** every check is `{{prd}} check` (one of two leases); checks and slice starts wait out the load gate.
- **A denied command ends that line of work:** report it and why to the coordinator or user; never reach it another way (another tool or command, an exact path after a denied wildcard); only a refused chain is split. Brief slice agents the same.

## A lander topic

A `lander` row (`standing` only) hands each wave to code once its slices start. Yours: **cut the wave, judge the exceptions, close the wave.**

- **Start:** after starting the slices, `{{prd}} lander start <topic> --wave <n> --slices <n>:<id>,… [-m <subject>]`; refused, run the wave by hand.
- **On opening,** `{{prd}} lander state <topic>`: `running`/`landing`, touch nothing of the wave, answer, `{{prd}} end` (take it over only by `lander back <topic> --why "<text>"`, acting once it reads `back`); `landed` with no later wave cut, close it (docs, `status-trim`, save), then rotate if held or under the wave minimum, else cut the next; `landed` or none with a later wave started, `lander start` it; `back`, finish it as today.
- **A wake** (one per exception) ends with `{{prd}} lander resolve`: `--by pass`, `retry`, `send-back --reason`, `drop` or `ask --ask <id>`.
