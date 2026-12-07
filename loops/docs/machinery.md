# Machinery

What runs `{{prd}}` (`loops/`).

## The context watch

prd, backlog, inbox, plan, tender, coordinator: soft/urgent/hard (backlog, inbox 90k/125k/–; tender 60k/–/90k; coordinator 60k/90k/110k: notes, `bye`).

## The dispatcher

- **`{{prd}} dispatch`**, per 60 s: one pick (start, plan, reopen; capped, no hot clash), keep-alive, requests, context, stuck follow-ups, pickup, 6-hourly `tidy`; asks tidy (watchdog's too) retires done topics', landed reports; `--pause --until RISA-n` lifts on release.
- **Draft rows:** never start or get a finish ask; no planner: `plan` again.
- **Keep-alive** reopens dead inbox, backlog sessions homed here; cycles a managed tender/coordinator a newer release's prompt changed.
- **Asks waits:** hub notices (60 s check); files poll.
- **Tender** (`RISA_TENDER=off`): `{{prd}} tend`, reports, ingests, stalls to the coordinator (hub only).
- **Fixes lanes:** 1 waiting (`RISA_FIXES_MIN`), cap - 1 lanes, `fixes-urgent` first (lone item: `hotfix-urgent-<n>`; `--wave-go` forces a wave); idle end.
- **Stuck watch:** one ask per stuck orchestrator: quiet 30 min, unhandled watch action, notice unread 10 min.
- **Fleet,** home: answers, ranks, budget, claims shape picks; starts claim/offer; inbox keeper per machine. Away: claimed lanes rotate/reopen/resume; offers.
- **A start's account:** most headroom; dry: moves. **Stop mark:** `--stop`/`--restart` set `stopped` (`.dispatch.json`); a gone unmarked pid: crashed.

## The route table

`loops/routes.ts`: each command's kind, help, gone, notice; new: an entry. `prd.sh` hands off to `cli.ts`: `pass` execs, `bash` back to `prd.sh`, `ts` to `commands.ts` (glue `arms.ts`, `arms-*` tests). `--help`/`-h` before `--` (`helpAsked`): its help lines (a subcommand's only), exit 0, no config; `risa --help`: the short list.

## The load gate

Busy: 5-min load over `RISA_LOAD_BUSY` (2x cores; 30 for checks, starts), which wait ≤ `RISA_LOAD_WAIT` (600 s); start warns, dispatch waits. Unread: idle. `RISA_LOAD_GATE=off`.

## Recorded sessions

A `session.sh` session: `.loops/.sessions/<name>.json` (pid); `.pending` starting. Mail (`message <p> --to <name>`): `.messages-to/<name>/` (backlog `backlog/`; coordinator, tender `.messages/`), once a session; a hub reader: signed via the outbox (`envelope.mjs`); pickup verifies (an unknown key waits 24 h), files by `session` and pushes read marks. `--reply <id>` (readerOf's folder plus its own) answers at `from`; `--sent` by state. `{{prd}} bye` ends it or lists open work.

**Starts:** a tab runs a launcher (`.launch` → `.ran`); confirmed (live 60 s) in 3 min, retried once, else failed.

**`{{prd}} activity --json`**: state, jobs, `userAt`; headless: `headless.mjs`.

**`{{prd}} cost --items`**: spend per landed item by day, kind, lane-hour, fix hour; topic, churn.

### Allowed commands

`context-settings.json` (and inbox's) allows `Bash(risa <sub>:*)` for `rm`, `land`, `end`, `rotate`, `backlog`, or auto mode stalls; headless slices too.

## Worktrees and leases

- **`{{prd}} tidy`** sorts leftovers safe/ask; `--yes` removes safe.
- `rm.sh <name>`: worktree, stack, DB, slot, merged branch (dirty: `--force`).
- **Cross-repo**: worktrees `<home>-<topic>[-<n>]`; slices note home's backlog; `rm` ends both.
- **`RISA_TEST_PG_URL`**: hub races on real Postgres (`risa test-db`).
