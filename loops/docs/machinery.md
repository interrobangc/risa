# Machinery

What runs `{{prd}}` (`loops/`).

## The context watch

- prd, backlog, inbox, plan sessions: soft, urgent, hard limits.

## The dispatcher

- **`{{prd}} dispatch`** ticks each 60 s: one pick (start, plan, reopen, by row, capped, no hot clash), keep-alive, session requests, context and stuck follow-ups, the pickup, `tidy` per 6 h.
- **The keep-alive** stands the inbox and first work repo's backlog session; others open on demand, close after 30 idle min.
- **Fixes lanes** start on 1 waiting (`RISA_FIXES_MIN`); land-idle closes one idle since landing or start.
- **The stuck watch** asks once per stall of a managed run-through orchestrator: **quiet** (no heartbeat 30 min, none running), an unhandled watch action, or **notified** (a notice, no turn for 10 min).
- **The fleet,** at home: each tick applies store answers, ranks and budget to the pick; writes the digest when due; the inbox keeper's, the machine's record. `{{prd}} fleet ready|machines|claims`.
- **A start's account:** most headroom (`headroomAccount`), as `account`; a dry one moves.
- **The stop mark:** `--stop`, `--restart` record `stopped` in `.dispatch.json`; ends log to `.dispatch.log`; a gone pid with no mark crashed.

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
- **Landing batches** queue in `.loops/.batch/`, led by the oldest live member.
