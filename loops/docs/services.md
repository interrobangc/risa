# Services

Long-lived processes under launchd or systemd: a project declares, each machine opts in.

## Declaring and opting in

- **The project** (`risa.json`): `services.<name>.command` (required), `health` (exit 0 in 5 s), `needs` (prechecks), `preflight`, `env` (`NAME=template`: `{port}`, `{origin}`, `{main}`, `{name}`; a bad line drops it). Only `serviceEnv` builds it.
- **The machine** (`~/.risa/services.json` or `RISA_SERVICES_CONFIG`): `repos[].path` (main checkout), `services.<name>`: `port` (1024–65535, unshared), `serve` lines (`https:443 -> http://127.0.0.1:<port>`), `atLogin`, `origins`, `restartOnLand`, `worktreePorts` (`[from, to]`, clear of ports and ranges). An unknown key skips its entry.

## Running

- Label `com.<project>.service-<name>`; launchd `KeepAlive` (plist in `~/Library/LaunchAgents` with `atLogin`, else `~/.risa/services/`), systemd `Restart=always`.
- `loops/jobs/service-run.sh` runs the `needs` on **every** start (failing: `waitingOn`); 5 starts in 5 min back off 30 s, doubling to 10 min (`jobs.serviceRestart`); then writes `startedAt`, `sha` to `<dir>/.loops/.services/<name>.json` (`dir` main, or a copy's worktree) and execs. Log `<name>.log` there.
- **After a landing** (`jobs/service-landed.ts`): a `restartOnLand` service not on HEAD (also once the dispatcher's tick finds the checkout took another machine's landing), after 60 s, runs `needs` and `preflight` (`RISA_PREFLIGHT=1`), restarts from the pinned release, polls health (5 min at most), posts a notice.

## The command

`risa service restart|stop <name>`, `status [<name>] [--json]`. `restart` clears `starts`, refuses on a failing precheck. **Only the user stops:** `stop` needs `--user` under Claude Code. `status`: problems, then per service up, down, backing off or waiting, health, current or `behind`, the first origin; exit 1 if any isn't up and healthy (also `risa status`).

**Copies** (`worktreePorts`): in a worktree, `restart <name>` runs `<name>@<wt>` on its code, lowest free port recorded in `<main>/.loops/.services/ports.json`, `RISA_WORKTREE` set, no serve or `atLogin`; `stop` needs no `--user`. Main `status` lists copies (or `worktree gone`, reaped at the next allocation), never in its exit; `risa rm` removes them.

## Tailscale and secrets

Risa never sets a service's `tailscale serve` line or reads secrets. Status reads `tailscale serve status --json` (`RISA_TAILSCALE`) when any service or copy is listed: warns on a missing line, another target on its port, or funnel to it (no serve lines: funnel only). Unreadable: `serve: unknown`; no binary and no serve lines: quiet.

The dispatcher's unit is no `risa.json` service: `risa autostart install` installs it.
