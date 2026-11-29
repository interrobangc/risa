# Machinery

What runs `{{prd}}` (`loops/`).

## The context watch

- prd, backlog, inbox, plan sessions: soft, urgent, hard limits.

## The dispatcher

- **`{{prd}} dispatch`** ticks every 60 s in its own tab: one action from the pick (start, plan or reopen, by row, under the cap, no hot-file clash), the keep-alive (backlog, inbox), session requests, the context and stuck follow-ups, the pickup, `tidy` every 6 h. `--pause`/`--resume`, `--cap`, `--dry-run`.
- **The stuck watch** asks once per stall of a managed run-through orchestrator ("rotate it now", idle standing: "close it out", or "leave it"; never defaults): **quiet** (no heartbeat for 30 min, nothing running), a watch action unhandled, or **notified** (a notice after its turn ended, no turn for 10 min: SendMessage may wake it).
- **The fleet,** at the project's home: each tick applies store answers to local asks and the project's ranks to the pick (order, holds, a lower cap; none when unreadable or `RISA_FLEET_RANKS=off`), and writes the digest when due.
- **The stop mark:** `--stop` and `--restart` record the end (`stopped` in `.loops/.dispatch.json`: pid, time, why); each end logs to `.dispatch.log`; a gone pid with no mark crashed.

## The load gate

Busy: the 5-minute load over `RISA_LOAD_BUSY` (twice the cores; 30 for quick and slice checks and starts). Those wait, up to `RISA_LOAD_WAIT` (600 s); `{{prd}} start` only warns, the dispatcher starts nothing. An unread load isn't busy; `RISA_LOAD_GATE=off`.

## Recorded sessions

A `session.sh` session (prd, plan, backlog, inbox, hotfix, recovery) has `.loops/.sessions/<name>.json` (pid, kind, topic, dir, managed, ended) until its worktree goes; live is its pid. `{{prd}} bye` finds the caller's role there (a `slice/` branch is a loop) and lists what's open (unpushed work, worktrees, a stack, a lease, jobs, questions; exit 3), or releases its leases and ends it; a loop only reports.

## Worktrees and leases

- **`{{prd}} tidy`** lists leftovers **safe** or **ask**; `--yes` removes the safe ones. Never dirty or unmerged work, the main checkout, sessions.
- `rm.sh <name>` removes worktree, stack, test DB, slot, merged branch; refuses uncommitted work or leftover slice worktrees without `--force`. Rotate runs it for a spent standing topic.
- **`{{prd}} cost [<topic>]`**: tokens by model per slice, from transcripts and `rm`'s ledger (`.loops/.cost/`).
