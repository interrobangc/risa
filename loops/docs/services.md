# Services

Long-lived processes under launchd or systemd: a project declares, each machine opts in.

## Declaring and opting in

- **The project** (`risa.json`): `services.<name>.command` (required), `health` (exit 0 within 5 s), `needs` (prechecks), `preflight` and `env` (`NAME=template`: `{port}`, `{origin}`, `{main}`, `{name}`; a bad line drops the service). Only `serviceEnv` builds it.
- **The machine** (`~/.risa/services.json` or `RISA_SERVICES_CONFIG`, never `machine.json`): `repos[].path` (the main checkout) and `services.<name>`: `port` (1024–65535, unshared), `serve` lines (`https:443 -> http://127.0.0.1:<port>`), `atLogin`, `origins` (URLs) and `restartOnLand` (default off). An unknown key skips its entry: set new keys once the pinned release reads them.

## Running

- Label `com.<project>.service-<name>`. launchd keeps it alive (`KeepAlive`, 10 s throttle; plist in `~/Library/LaunchAgents` with `atLogin`, else `~/.risa/services/`); systemd `Restart=always`, enabled with `atLogin`. PATH: the watchdog's plus risa's dir.
- `loops/service-run.sh` runs the `needs` on **every** start: a failure writes `waitingOn` and exits. First `service-backoff.mjs` keeps `starts`: 5 in 5 min writes `backoffUntil` and sleeps 30 s, doubling to 10 min. Then it writes `startedAt` and `sha` to `<main>/.loops/.services/<name>.json` and execs the command. Log: `<name>.log` there (one 5 MB `.log.1`). No pidfile.
- **After a landing** (`service-landed.mjs`): main on the trunk at the landed tip, a `restartOnLand` service gets a request (else a notice says why). After 60 s the latest one skips a service up on HEAD, runs `needs` and `preflight` (no `PORT`, `RISA_PREFLIGHT=1`, 5 min, `<name>.preflight.log`), restarts, checks health 30 s, posts a notice.

## The command

`risa service restart|stop|status [<name>] [--json] [--user]`. `restart` (re)starts on the current code, clears `starts`, refuses on a failing precheck. **Only the user stops:** `stop` needs `--user` under Claude Code; agents never pass it. `status`: file problems, then per service port, up, down, `backing off until HH:MM` or `waiting on <command>`, uptime, health, current or `behind <sha>`, the first origin; exit 1 if any isn't up and healthy. So does `risa status` (not `--short`).

## Tailscale and secrets

Risa never sets `tailscale serve` or reads `.env` or secrets. Status reads `tailscale serve status --json` (`RISA_TAILSCALE`) whenever a service is listed; and warns on a missing line, another target on its port or funnel (one without serve lines: funnel to its port only). Unreadable: `serve: unknown`, but no binary and no serve lines is quiet.
