# Machinery

What runs `{{prd}}` (`loops/`).

## The context watch

- prd, backlog, inbox, plan sessions: soft, urgent, hard limits.

## The dispatcher

- **`{{prd}} dispatch`** ticks every 60 s (sooner on a message): one action from the pick (start, plan or reopen, by row, under the cap, no hot-file clash), the keep-alive, session requests, the context and stuck follow-ups, the pickup, `tidy` every 6 h.
- **The keep-alive** stands the inbox and the first work repo's backlog session; others open on a message or session request, close after 30 idle min (`RISA_BACKLOG_IDLE_MIN`; `RISA_BACKLOG_ON_DEMAND=off`: all stand).
- **The stuck watch** asks once per stall of a managed run-through orchestrator ("rotate it now", idle standing: "close it out", or "leave it"): **quiet** (no heartbeat for 30 min, nothing running), a watch action unhandled, or **notified** (a notice, then no turn for 10 min).
- **The fleet,** at the project's home: each tick applies store answers to local asks, the project's ranks, then its account budget's cap, to the pick (none when unreadable, `RISA_FLEET_RANKS=off`, `RISA_FLEET_BUDGET=off`); writes the digest when due.
- **The stop mark:** `--stop` and `--restart` record the end (`stopped` in `.loops/.dispatch.json`); each end logs to `.dispatch.log`; a gone pid with no mark crashed.

## The load gate

Busy: the 5-minute load over `RISA_LOAD_BUSY` (twice the cores; 30 for quick and slice checks, starts). They wait up to `RISA_LOAD_WAIT` (600 s); `{{prd}} start` only warns, the dispatcher starts nothing. An unread load isn't busy; `RISA_LOAD_GATE=off`.

## Recorded sessions

A `session.sh` session has `.loops/.sessions/<name>.json` until its worktree goes; live is its pid. `{{prd}} bye` finds the caller's role there (a `slice/` branch: a loop, which only reports) and lists what's open (exit 3), or releases its leases and ends it.

## Worktrees and leases

- **`{{prd}} tidy`** lists leftovers **safe** or **ask**; `--yes` removes the safe ones. Never dirty or unmerged work, the main checkout, sessions.
- `rm.sh <name>` removes worktree, stack, test DB, slot, merged branch; dirty work or leftover slices need `--force`.
- **A cross-repo side** (`loops/cross.mjs`): worktrees `<home>-<topic>[-<n>]`, its slices note the home's backlog; the home's `rm` ends both.
- **`{{prd}} cost [<topic>]`**: tokens by model per slice (`.loops/.cost/`).
