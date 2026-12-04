# Machinery

What runs `{{prd}}` (`loops/`).

## The context watch

prd, backlog, inbox, plan, tender, coordinator: soft/urgent/hard (backlog, inbox 90k/125k/–; tender 60k/–/90k; coordinator 60k/90k/110k: notes, `bye`).

## The dispatcher

- **`{{prd}} dispatch`**, per 60 s: one pick (start, plan, reopen; capped, no hot clash), keep-alive, session requests, context, stuck follow-ups, pickup, `tidy` per 6 h; asks tidy (watchdog's too) retires done topics' and landed reports; `--pause --until RISA-n` lifts on release.
- **Draft rows** (a planner starts it): never start or get a finish ask; no live planner: `plan` again.
- **Keep-alive** reopens dead inbox, backlog sessions homed here; cycles a managed tender/coordinator whose prompt a newer linked release changed.
- **Asks waits** (`ask --wait`, `asks`/`tend --watch`): hub notifications, 60 s check; files: polls.
- **Tender** (`RISA_TENDER=off`) acts on `{{prd}} tend`, files reports, ingests, hands stalls to the coordinator (hub only).
- **Fixes lanes:** 1 waiting (`RISA_FIXES_MIN`), cap - 1 lanes, `fixes-urgent` first (lone item: `hotfix-urgent-<n>`; `--wave-go` forces a wave); idle end.
- **Stuck watch:** one ask per stalled orchestrator: quiet 30 min, an unhandled watch action, or a notice unread 10 min.
- **Fleet,** home: answers, ranks, budget, claims shape picks; starts claim/offer; inbox keeper per machine. Away: claimed prd/plan lanes rotate/reopen/resume; places offers. `{{prd}} fleet`, `fleet queue`.
- **A start's account:** most headroom; dry: moves. **Stop mark:** `--stop`/`--restart` set `stopped` (`.dispatch.json`); ends: `.dispatch.log`; a gone unmarked pid: crashed.

## The route table

`loops/routes.ts`: each command's kind (front, pass, bash, ts: README) and `--help`, gone-folder, notice facts; a new one is an entry.

## The load gate

Busy: 5-min load over `RISA_LOAD_BUSY` (2x cores; 30 for quick/slice checks, starts), which wait ≤ `RISA_LOAD_WAIT` (600 s); start warns, dispatch waits. Unread: idle. `RISA_LOAD_GATE=off`.

## Recorded sessions

A `session.sh` session has `.loops/.sessions/<name>.json` (live: pid); `.pending` while it starts Console mail (not backlog): `.loops/.messages-to/<name>/`. `{{prd}} bye` reads the role there: ends it, or lists what's open (exit 3).

**`{{prd}} activity --json`**: live ones' state, commands, subagents, jobs, `userAt`. Headless (`--bg`): `headless.mjs`.

### Allowed commands

`context-settings.json` (inbox's mirrors it) allows `Bash(risa <sub>:*)` for `rm`, `land`, `end`, `rotate`, `backlog` (pushes the trunk), or auto mode stalls; headless slices too.

## Worktrees and leases

- **`{{prd}} tidy`** sorts leftovers **safe**/**ask**; `--yes` removes the safe.
- `rm.sh <name>` removes worktree, stack, DB, slot, merged branch (dirty: `--force`).
- **Cross-repo**: worktrees `<home>-<topic>[-<n>]`; slices note the home's backlog; its `rm` ends both.
- **`RISA_TEST_PG_URL`**: hub races on real Postgres (CI; locally `risa test-db`).
