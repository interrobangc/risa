# Machinery

What runs `{{prd}}` (`loops/`).

## The context watch

- prd, backlog, inbox, plan, tender, coordinator: soft/urgent/hard (backlog, inbox 90k/125k/none; tender 60k/–/90k; coordinator 60k/90k/110k: notes, `bye`).

## The dispatcher

- **`{{prd}} dispatch`** ticks per 60 s: one pick (start, plan, reopen; capped, no hot clash), keep-alive, session requests, context, stuck follow-ups, pickup, `tidy` per 6 h; asks tidy (the watchdog's too) retires done topics' and landed reports; `--pause --until RISA-n` lifts on release.
- **The keep-alive** reopens a dead inbox and the backlog sessions homed here, and cycles a managed tender/coordinator a newer linked release's prompt changed (`release-cycle`).
- **The tender** (`RISA_TENDER=off`) acts on `{{prd}} tend`, files reports, ingests, hands stalls to `{{prd}} coordinator` (hub only).
- **Fixes lanes:** 1 waiting (`RISA_FIXES_MIN`), cap - 1 lanes, `fixes-urgent` first (a lone item: a `hotfix-urgent-<n>` lane; `--wave-go` forces a wave); idle end.
- **The stuck watch** asks once per stalled orchestrator: **quiet** (no heartbeat 30 min), unhandled watch action, or **notified** (notice, no turn 10 min).
- **The fleet,** at home: answers, ranks, budget, claims shape picks; starts claim/offer; inbox keeper per machine. Away: claimed prd/plan lanes rotate/reopen/resume; places offers. `{{prd}} fleet`, `fleet queue`.
- **A start's account:** most headroom; dry: moves.
- **The stop mark:** `--stop`, `--restart` mark `stopped` (`.dispatch.json`); ends: `.dispatch.log`; a gone pid unmarked crashed.

## The load gate

Busy: the 5-min load over `RISA_LOAD_BUSY` (2x cores; 30 for quick and slice checks, starts). They wait ≤ `RISA_LOAD_WAIT` (600 s); `{{prd}} start` warns; dispatch waits. Unread isn't busy; `RISA_LOAD_GATE=off`.

## Recorded sessions

A `session.sh` session has `.loops/.sessions/<name>.json` till its worktree goes; live is its pid. Console mail (not `backlog`): `.loops/.messages-to/<name>/`. `{{prd}} bye` finds the caller's role there (a `slice/` loop only reports), lists what's open (exit 3) or ends it.

**`{{prd}} activity --json`**: live ones' state, commands, subagents, jobs, `userAt`. Headless (`--bg`): `loops/headless.mjs`.

### Allowed commands

`loops/context-settings.json` (inbox's mirrors it) allows `Bash(risa <sub>:*)` for `rm`, `land`, `end`, `rotate`, `backlog` (it pushes the trunk), or auto mode stalls; headless slices inherit it.

## Worktrees and leases

- **`{{prd}} tidy`** lists leftovers **safe** or **ask**; `--yes` removes safe ones (never dirty/unmerged work, main, sessions).
- `rm.sh <name>` removes worktree, stack, DB, slot, merged branch; dirty: `--force`.
- **A cross-repo side**: worktrees `<home>-<topic>[-<n>]`, its slices note the home's backlog; the home's `rm` ends both.
- **`{{prd}} cost [<topic>]`**: tokens per slice, from the hub (`--by-day`). Weights: `node loops/token-price.mjs --weights`, for every analysis.
- **`RISA_TEST_PG_URL`**: the hub's races on real Postgres (CI; locally `risa test-db`).
