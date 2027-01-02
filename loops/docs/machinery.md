# Machinery

What runs `{{prd}}` (`loops/`).

## The context watch

prd, backlog, inbox, plan, tender, coordinator: soft/urgent/hard (backlog, inbox 90k/125k/–; tender 60k/–/90k; coordinator 250k/325k/–: its own call).

## The dispatcher

- **`{{prd}} dispatch`**, per 60 s: one pick (start, plan, reopen; capped, no hot clash), keep-alive (open leads too), requests, context, stuck, pickup, hourly `tidy`; asks tidy retires done topics, landed reports; `--pause`/`--resume`: the project's, on the hub (a session's pause needs the user's dated words or `--order <p-id>`; a pause stops starts, plans and reopens; a lander's wave and the kept sessions go on); `--project <p>`: any project's; a resume by a release without `--project` clears only its machine's copy: resume from one that has it. `--until RISA-n` lifts on release.
- **Branch push:** each tick, every machine, paused too: its lanes' `prd/`, `slice/` branches to origin, never forced; a refused one reported once. A missing worktree whose branch origin has: cut from origin's (`new`, `rotate`).
- **Clone:** the machine sweep clones a `work: true` repo with a URL in `~/.risa/clone-urls.json` and no folder, installs its job, starts its dispatcher; a failure (that start's too) reported once, retried hourly.
- **Draft rows:** no start, no finish ask; `plan` again.
- **Keep-alive** (by record and daemon row) reopens dead inbox, backlog sessions homed here; cycles a tender/coordinator whose prompt a release changed.
- **Asks waits:** hub notices (60 s). **Tender** (`RISA_TENDER=off`): `{{prd}} tend`, reports, ingests, stalls to coordinator (hub).
- **Fixes lanes:** 3 waiting (`RISA_FIXES_MIN`), cap - 1 lanes, `fixes-urgent` first, from one item (others below 3: `--wave-go --by --why`); idle end.
- **Stuck watch:** one ask per stuck orchestrator (quiet 30m, unhandled action, notice unread 10m).
- **Fleet:** each standing session, and the once-per-project chores, has a seat one machine holds (`risa seats`); every machine fetches, claims, then starts; tends its lanes.
- **The service** (`risa autostart install` installs it, `remove` undoes it, `status` reports it; never on its own): a login service per project, `com.<name>.dispatcher` (launchd, or a systemd user unit), restarted only after a failure, throttled 30 s, at normal priority (all it starts inherits it, so a changed unit needs `--restart`). `--service` is the unit's own flag: a `--stop` mark or a held lock exits 0, so a stop survives a reboot and a loose dispatcher starts no loop. With it installed, `--restart` and a plain start unload then load it, never a loose copy; `--stop` takes it down. `autostart install` leaves a loaded unit whose pid (or nothing) holds the lock, else starts the service (`--restart`, replacing a loose dispatcher), keeps a `--stop` or stay-down project down, and writes no unit (removing any) when the pinned release can't run it.
- **A start's account:** most headroom, logged in (one out or refused, Codex too: passed over, its lanes moved, one question with the login line). **Stop mark:** `--stop`/`--restart` set `stopped` (`.dispatch.json`); gone unmarked: crashed.

## The route table

`loops/commands/routes.ts`: each command's kind, help, gone, notice. `commands/launch.ts` → `commands/cli.ts`; Node < 24: exit 1. An nvm Node 24+ on PATH: `launch.ts --exec` takes the shell script's place, running cli.ts or the backlog in its own process (RISA-4449). `cli.ts`: `pass` execs, `ts` to `commands/commands.ts` (`commands/arms*.ts`, `sessions/*-arm*.ts`). Login job: `bin/risa watchdog` (follows the pin).

## The load gate

Busy: 5-min load over `RISA_LOAD_BUSY` (2x cores, all lanes), waiting ≤ `RISA_LOAD_WAIT` (600 s), less if a `RISA_LOAD_TREND` window (150 s) sees no fall, 4 polls rise or 2 read 1-min under (leased ≤ a window); log: `check-times.ts`. Slice starts warn (`RISA_SLICE_LOAD_WAIT`: ≤ a window), dispatch waits; over 6x cores a slice start (≤ `RISA_SLICE_WAIT`) and any check wait; a loaded check runs its Check files and changed tests. Unread: idle. `RISA_LOAD_GATE=off`.

## Recorded sessions

Scripts: `loops/sessions/` (`bin`: `loops/`), `loops/commands/`; another release's: `releaseScript`, `releaseCommand` (flat for older pins); `prompt.sh`: `scriptLoops`. A `session.sh` session: `.loops/.sessions/<name>.json` (pid); `.pending` starting; `--plain`: any command. Mail (`message <p> --to <name>`; plain to another project; a wake SendMessage first): `.messages-to/<name>/` (else `.messages/`), once a session (claimed; a failed hand-over releases it); a live Claude session's: only the sweep posts it, to its `inboxSocket` (moved: its pid's); hub: signed, verified, read, drop notice; `--reply`, `--sent`. `{{prd}} bye` ends it or lists open work.

**Starts:** all background (`claude --bg`, no isolation) through `loops/providers/door.ts` (`adapterFor`); `claude -p` one-shots stay out. Recordless starts count toward `MAX_REOPENS`.

**Codex:** `loops/providers/adapters/codex.ts` → `providers/codex/driver.ts` (`codex app-server`; refuses an answering socket), its mail and readings through `sessions/codex-companion.ts`; `headless.ts resume` steers a live one (marks kept), else `thread/resume`; rotate is fresh; stop, signal: interrupt, kill its tree; mail (5 s poll) steers or starts a turn; idle with none: `RISA_CODEX_WAKE_MS` (15 min).

**`activity --json`**: state, jobs, `userAt`; **`cost --items`**: spend per item. **`cost --lanes`**: what each lane built and its idle time.

### Allowed commands

`context-settings.json` (and inbox's) allows `Bash(risa <sub>:*)` for `rm`, `land`, `end`, `rotate`, `backlog`, headless too.

## Worktrees and leases

- **`{{prd}} tidy`** `--yes` drops idle clean releases bar newest 8, landed bare `slice/`s, 7-day `.loops/` files; archives done rows; unread kept
- `commands/rm.sh <name>`: worktree, stack, DB, slot, merged branch; dirty `--force`.
- **Cross-repo**: worktrees `<home>-<topic>[-<n>]`; slices note home backlog; `rm` ends both.
- **`{{prd}} preview`**: `loops/preview/`, links for 14 days from `com.risa.preview` (Tailscale address, port 8790; https by its own serve line, 8791 up).
- **`RISA_TEST_PG_URL`**: hub races on real Postgres (`risa test-db`).
