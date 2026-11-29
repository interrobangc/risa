# Machinery

What runs `{{prd}}` (`loops/`).

## The context watch

- prd, backlog, inbox, plan sessions: soft, urgent, hard limits.

## The dispatcher

- **`{{prd}} dispatch`** ticks every 60 s (sooner on a message): one pick (start, plan or reopen, by row, under the cap, no hot-file clash), the keep-alive, session requests, context and stuck follow-ups, the pickup, `tidy` every 6 h.
- **The keep-alive** stands the inbox and first work repo's backlog session; others open on demand, close after 30 idle min (`RISA_BACKLOG_IDLE_MIN`; `RISA_BACKLOG_ON_DEMAND=off`: all stand).
- **The stuck watch** asks once per stall of a managed run-through orchestrator ("rotate it now", idle standing "close it out", "leave it"): **quiet** (no heartbeat 30 min, none running), an unhandled watch action, or **notified** (a notice, no turn for 10 min).
- **The fleet,** at the project's home: each tick applies store answers to local asks, then its ranks and budget cap to the pick (none when unreadable or `RISA_FLEET_{RANKS,BUDGET}=off`); writes the digest when due.
- **The stop mark:** `--stop`, `--restart` record `stopped` in `.loops/.dispatch.json`; ends log to `.dispatch.log`; a gone pid with no mark crashed.

## The load gate

Busy: the 5-min load over `RISA_LOAD_BUSY` (twice the cores; 30 for quick and slice checks, starts). They wait up to `RISA_LOAD_WAIT` (600 s); `{{prd}} start` only warns, the dispatcher starts nothing. Unread isn't busy; `RISA_LOAD_GATE=off`.

## Recorded sessions

A `session.sh` session has `.loops/.sessions/<name>.json` until its worktree goes; live is its pid. `{{prd}} bye` finds the caller's role there (on `slice/`: a loop; it only reports) and lists what's open (exit 3), or releases its leases and ends it.

**Headless** (`claude --bg`): `loops/headless.mjs`'s header.

## Worktrees and leases

- **`{{prd}} tidy`** lists leftovers **safe** or **ask**; `--yes` removes the safe (never dirty or unmerged work, the main checkout, sessions).
- `rm.sh <name>` removes worktree, stack, test DB, slot, merged branch; dirty work or leftover slices need `--force`.
- **A cross-repo side** (`loops/cross.mjs`): worktrees `<home>-<topic>[-<n>]`, its slices note the home's backlog; the home's `rm` ends both.
- **`{{prd}} cost [<topic>]`**: tokens by model per slice (`.loops/.cost/`).
- **Landing batches** queue in `.loops/.batch/`, led by their oldest live member.
