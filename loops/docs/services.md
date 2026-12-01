# Services

Long-lived processes (a console server, a dev app) that Risa runs under the host's service manager. A project declares them; each machine opts in.

## Declaring and opting in

- **The project** (`risa.json`): `services.<name>.command` (required), `health` (a command; healthy means it exits 0 within 5 s with `PORT` set), `needs` (precheck commands), `preflight` (a command) and `env` (`NAME=template` lines reading `{port}`, `{origin}`, `{main}`, `{name}`; a bad or reserved name, an unknown placeholder or `{origin}` with no origins drops the service with a problem). `serviceEnv` builds every env from the record: no other code builds its own.
- **The machine** (`~/.risa/services.json`, `RISA_SERVICES_CONFIG` overrides; never `machine.json`): `{ "repos": [ { "path": "<main checkout>", "services": { "<name>": { "port": 5175, "serve": ["https:443 -> http://127.0.0.1:5175"], "atLogin": false } } } ] }`. A machine with no entry runs nothing. `port` is 1024 to 65535 and unshared; `origins` lists `http(s)://` URLs; `restartOnLand` is a boolean, off by default. An unknown key skips only its entry and is reported, so set a new key only once the repo's pinned release reads it.

## Running

- The label is `com.<project>.service-<name>`. launchd keeps it alive (`KeepAlive`, 10 s throttle; the plist sits in `~/Library/LaunchAgents` only with `atLogin`, else `~/.risa/services/`); systemd runs `Restart=always` from the user unit folder, enabled only with `atLogin`. The PATH is the watchdog's plus risa's folder.
- `loops/service-run.sh` runs the `needs` on **every** start (a crash, a self-exit, a login): the first failure writes `waitingOn` and exits, so the host's throttle makes a wait loop. Before them `service-backoff.mjs` records the start in `starts` (the last 10 minutes): at 5 or more in 5 minutes it writes `backoffUntil` and sleeps 30 s, doubling per start, capped at 10 minutes (`RISA_SERVICE_BACKOFF_SLEEP=0` only logs it). Otherwise it writes `startedAt` and `sha` to `<main>/.loops/.services/<name>.json` and execs the command in the main checkout with `PORT` and `RISA_SERVICE`. The log is `<name>.log` there, one 5 MB `.log.1` kept. No pidfile: the host owns the process.

## The command

`risa service restart|stop|status [<name>] [--json] [--user]`. `restart` starts or restarts a named service on the current code, refusing on a failing precheck. **Agents restart; only the user stops:** `stop` refuses under Claude Code without `--user`, and agents never pass it. `status` prints file problems, then per service its port, up, down or `waiting on <command>`, uptime, health and current or `behind <sha>`; it exits 1 when one is down, waiting or unhealthy. `risa status` (full, not `--short`) prints the same lines.

## Tailscale and secrets

Risa never runs `tailscale serve` to set anything and never reads `.env` or other secrets. Status reads `tailscale serve status --json` (`RISA_TAILSCALE` names the binary; 5 s bound) only when a service lists serve lines, and warns under the service on a missing line, another target on its port or funnel on; unreadable is `serve: unknown`, never a failure. Restart after a landing waits for services-2 (RISA-1298), per-worktree ports for services-3.
