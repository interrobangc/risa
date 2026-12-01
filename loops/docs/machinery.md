# Machinery

What runs `{{prd}}` (`loops/`).

## The context watch

- prd, backlog, inbox, plan, tender, coordinator: soft/urgent/hard (backlog, inbox 90k/125k/none; tender 60k/–/90k; coordinator 60k/90k/110k: notes, `bye`).

## The dispatcher

- **`{{prd}} dispatch`** ticks per 60 s: one pick (start, plan, reopen; capped, no hot clash), keep-alive, session requests, context, stuck follow-ups, pickup, `tidy` per 6 h; asks tidy retires done topics' reports.
- **The keep-alive** stands the inbox and each work repo's backlog session homed here; a dead one reopens.
- **The tender** (off: `RISA_TENDER=off`) acts on `{{prd}} tend`. **The coordinator** (`{{prd}} coordinator`) stands with a hub, the mailbox's one reader.
- **Fixes lanes** need 1 waiting (`RISA_FIXES_MIN`), cap - 1 lanes, `fixes-urgent` first; idle end.
- **The stuck watch** asks once per stalled run-through orchestrator: **quiet** (no heartbeat 30 min), an unhandled watch action, or **notified** (notice, no turn 10 min).
- **The fleet,** at home: answers, ranks, budget, claims shape picks; a start claims/offers; claims renew/land/drop; inbox keeper: per machine. Away: claimed prd/plan lanes rotate/reopen/resume; places offers. `{{prd}} fleet`; `fleet queue`: offers, run here?
- **A start's account:** most headroom; a dry one moves.
- **The stop mark:** `--stop`, `--restart` mark `stopped` (`.dispatch.json`); ends in `.dispatch.log`; a gone pid unmarked crashed.

## The load gate

Busy: the 5-min load over `RISA_LOAD_BUSY` (twice the cores; 30 for quick and slice checks, starts). They wait ≤ `RISA_LOAD_WAIT` (600 s); `{{prd}} start` warns; dispatch waits. Unread isn't busy; `RISA_LOAD_GATE=off`.

## Recorded sessions

A `session.sh` session has `.loops/.sessions/<name>.json` until its worktree goes; live is its pid. `{{prd}} bye` finds the caller's role there (a `slice/` loop only reports) and lists what's open (exit 3), or releases its leases and ends it.

**Its mailbox:** a console message to any session but `backlog` waits in `.loops/.messages-to/<name>/` (`messages.mjs` `sessionMailbox`); the hook gives it at the session's own next call, stamped done.

**`{{prd}} activity --json`** gives each live one's state, commands, subagents, jobs and `userAt` (hook heartbeat).

**Headless** (`claude --bg`): `loops/headless.mjs`'s header.

### Allowed commands

`loops/context-settings.json` (the inbox's mirrors it) allows `Bash(risa <sub>:*)` for `rm`, `land`, `end`, `rotate`, `backlog` (it pushes the trunk): auto mode would stall a session's lifecycle. Headless slices inherit it.

## Worktrees and leases

- **`{{prd}} tidy`** lists leftovers **safe** or **ask**; `--yes` removes the safe (never dirty or unmerged work, main, sessions).
- `rm.sh <name>` removes worktree, stack, DB, slot, merged branch; dirty: `--force`.
- **A cross-repo side**: worktrees `<home>-<topic>[-<n>]`, its slices note the home's backlog; the home's `rm` ends both.
- **`{{prd}} cost [<topic>]`**: tokens by model per slice (`.loops/.cost/`).
- **Landing batches** queue in `.loops/.batch/`, led by the oldest live one.
- **`RISA_TEST_PG_URL`**: the hub's races on real Postgres (CI; locally `risa test-db`).
