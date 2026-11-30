# Machinery

What runs `{{prd}}` (`loops/`).

## The context watch

- prd, backlog, inbox, plan sessions: soft, urgent, hard limits.

## The dispatcher

- **`{{prd}} dispatch`** ticks each 60 s: one pick (start, plan, reopen, by row, capped, no hot clash), keep-alive, session requests, context, stuck follow-ups, pickup, `tidy` per 6 h.
- **The keep-alive** stands the inbox and first work repo's backlog session; others open on demand, close at 30 idle min.
- **The tender** (unless `RISA_TENDER=off`) acts on `{{prd}} tend`.
- **Fixes lanes** start on 1 waiting (`RISA_FIXES_MIN`); land-idle closes one idle since land/start.
- **The stuck watch** asks once per stalled run-through orchestrator: **quiet** (no heartbeat 30 min), an unhandled watch action, or **notified** (notice, no turn 10 min).
- **The fleet,** at home: answers, ranks, budget, claims shape picks; a start claims or offers; claims renew, land, drop; inbox keeper: the machine's. Away: claimed lanes rotate, reopen, resume; the first queued offer it can run is claimed and started (a failure drops it). `{{prd}} fleet`; `fleet queue`: offers, runnable here?
- **A start's account:** most headroom, as `account`; a dry one moves.
- **The stop mark:** `--stop`, `--restart` mark `stopped` in `.dispatch.json`; ends in `.dispatch.log`; a gone pid unmarked crashed.

## The load gate

Busy: the 5-min load over `RISA_LOAD_BUSY` (twice the cores; 30 for quick and slice checks, starts). They wait up to `RISA_LOAD_WAIT` (600 s); `{{prd}} start` warns, the dispatcher starts nothing. Unread isn't busy; `RISA_LOAD_GATE=off`.

## Recorded sessions

A `session.sh` session has `.loops/.sessions/<name>.json` until its worktree goes; live is its pid. `{{prd}} bye` finds the caller's role there (a `slice/` loop only reports) and lists what's open (exit 3), or releases its leases and ends it.

**Headless** (`claude --bg`): `loops/headless.mjs`'s header.

### Allowed commands

`loops/context-settings.json` (the inbox's mirrors it) allows `Bash(risa <sub>:*)` for `rm`, `land`, `end`, `rotate`, `backlog` (it pushes the trunk): auto mode's classifier would stall an unattended session's own lifecycle. Nothing else; headless slices inherit it (`backlog note`).

## Worktrees and leases

- **`{{prd}} tidy`** lists leftovers **safe** or **ask**; `--yes` removes the safe (never dirty or unmerged work, main checkout, sessions).
- `rm.sh <name>` removes worktree, stack, DB, slot, merged branch; dirty or leftover slices need `--force`.
- **A cross-repo side**: worktrees `<home>-<topic>[-<n>]`, its slices note the home's backlog; the home's `rm` ends both.
- **`{{prd}} cost [<topic>]`**: tokens by model per slice (`.loops/.cost/`).
- **Landing batches** queue in `.loops/.batch/`, led by the oldest live one.
