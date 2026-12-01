# Services

Long-lived processes Risa runs under the host's service manager: a project declares them, each machine opts in.

## Declaring and opting in

- **The project** (`risa.json`): `services.<name>.command` (required), `health` (exit 0 within 5 s), `needs` (prechecks), `preflight` and `env` (`NAME=template` lines: `{port}`, `{origin}`, `{main}`, `{name}`; a bad one drops the service). Only `serviceEnv` builds an env.
- **The machine** (`~/.risa/services.json`, `RISA_SERVICES_CONFIG` overrides; never `machine.json`): `{ "repos": [ { "path": "<main>", "services": { "<name>": { "port": 5175, "serve": ["https:443 -> http://127.0.0.1:5175"] } } } ] }`, plus `atLogin`. Also `origins` (URLs) and `restartOnLand` (default off); `port` is 1024 to 65535, unshared. An unknown key skips only its entry: set a new one once the pinned release reads it.

## Running

- The label is `com.<project>.service-<name>`. launchd keeps it alive (`KeepAlive`, 10 s throttle; the plist in `~/Library/LaunchAgents` only with `atLogin`, else `~/.risa/services/`); systemd `Restart=always`, enabled only with `atLogin`. The PATH is the watchdog's plus risa's folder.
- `loops/service-run.sh` runs the `needs` on **every** start: the first failure writes `waitingOn` and exits, so the host's throttle makes a wait loop. Before them `service-backoff.mjs` keeps `starts`: at 5 in 5 minutes it writes `backoffUntil` and sleeps 30 s, doubling, capped at 10 minutes. Otherwise it writes `startedAt` and `sha` to `<main>/.loops/.services/<name>.json` and execs the command in the main checkout with `PORT` and `RISA_SERVICE`. Log: `<name>.log` there (one 5 MB `.log.1`). No pidfile.

## The command

`risa service restart|stop|status [<name>] [--json] [--user]`. `restart` (re)starts it on the current code, refusing on a failing precheck. **Only the user stops:** `stop` refuses under Claude Code without `--user`, which agents never pass. `status` prints file problems, then per service its port, up, down or `waiting on <command>`, uptime, health and current or `behind <sha>`; exit 1 if any is down, waiting or unhealthy. So does `risa status` (not `--short`).

## Tailscale and secrets

Risa never runs `tailscale serve` to set anything or reads `.env` or secrets. Status reads `tailscale serve status --json` (`RISA_TAILSCALE`; 5 s bound) only when a service lists serve lines, and warns on a missing line, another target on its port or funnel; unreadable is `serve: unknown`. Restart after a landing waits for services-2 (RISA-1298), per-worktree ports for services-3.
