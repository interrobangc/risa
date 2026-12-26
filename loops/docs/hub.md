# The fleet hub

One Postgres the machines share. No hub or marker: git.

## The code

- **`hub-db.ts`** alone imports a client (`postgres`; PGlite for `pglite:<folder>`); no package or a silent server: `HubDown`.
- **Migrations:** `db/migrations/NNN-<name>.sql`, add-only, each in a transaction, advisory-locked; one headed `-- contract: <version>` and all after wait for every project's pin. Below `LOWEST_SCHEMA`: `HubOld`.
- **The bridge:** sync callers use `hub.ts` `hubCall(op, args)` into `hub-ops.ts` `OPS`; `HubDown`, `HubOld` come back by name, a timeout as `HubDown`. Under `node_modules` without type stripping its child preloads `ts-hook.mjs` (`hubOpsArgs`).
- **The URL:** `RISA_HUB_URL` (empty: no hub), else the machine's `hub.url`.
- **Records** (`hub-records.ts`): digests, machine records: latest-wins `records` rows; answers: numbered `answers` rows. `risa fleet digest drop <project>`, `fleet machines drop <machine>` delete a row, else `nothing dropped:` (off the hub, unserved, none, or inside its stale limit: 45, 60 min). Hub-only kinds (`store/hub-kinds.ts`) skip the marker; costs: `usage/hub-cost.ts`.
- **Messages** (`messaging/`): a send: `~/.risa/outbox/<id>.json` (≤ `MAX_QUEUED` a project), drained (unsent: dropped at 7 days); a taken row stays 90 days; `risa message --thread <id>`: the reply chain.
- **Mailboxes**, per project and machine: files in `.loops/.messages`, `.messages-to/<name>`; once moved (`.on-hub`), hub rows (number, shown, done) the watcher picks up into files; pruned 90 days after done. Tests move one with `test-support/hub-mailbox-fixture.ts`; a case left on files says `// file form`. `.waiting.json` says who has mail; at 90 s a hook starts a pickup.
- **Their move**: `risa messages --move [--dry-run]`, once per checkout; moved files: `m<N>.json.moved`; files left: exit 1, rerun. Refused, exit 1: no hub, down or old; no inbox store; the watcher, a wait or a session on another release.
- **The watcher** listens on `messages` (drains the outbox; also every 60 s), `store` (fetches on `store.moved`).

## Standing it up

`risa db setup [--dry-run]` readies a hub (never installs or `sudo`s): login start, tailnet listen, `host fleet fleet 100.64.0.0/10 scram-sha-256` in `pg_hba.conf`, role and database `fleet`. The URL goes to `~/.risa/hub-url` (0600): put it in each `hub.url`, `risa db migrate`, delete the file (after a rotation: its `hub.url`). Elsewhere: Postgres at boot on the tailnet address, that line (no `trust` one); `createuser --pwprompt fleet`, `createdb --owner fleet fleet`, restart.

## The state tender

One per machine (`commands/state-tender.ts`, the front of `fleet/state-tender.ts`, from the watchdog) scans every 5 s, or ≤ 1/s on a session hook's wake file (`fleet/tender-wake.ts`), publishing `tender`, `session`, `account`, `tail` (30 turns), `presence`, every kept `session-record` and `job` to `machine_facts` in one insert, on a change and every 20 s (60 s life), and new turns each connected round (`messaging/`). `RISA_STATE_TENDER=off`: none; `risa db state [--json]` reads them.

- **Turns:** a Codex turns file or a transcript (named by its program's run, `loops/providers/transcripts.ts`), numbered per run from `turns.last`; the cursor moves after a good `turns.append`; one attempt per project folder; a file written in or after the rows' second waits a round.
- **Gone:** a gone or unseen Codex turns file is set aside before any hub call, then sent, its draft cleared unless a live Codex session holds the name. A failed project scan keeps its sessions; a repo off the config ends them.
- **Drafts:** sent in their own attempt (`draft of …`); a restarted tender clears once (`text: null`) each session with no draft file (`HubOld`: done); an unparsable draft file reads as none, logged once.

## Releases and machines

- **Bootstrap:** `risa install` fetches the peer `postgres` (failed: links nothing).
- **`hub.url`:** `postgres://fleet:<password>@<tailnet ip>:5432/fleet`. Sessions read it by `risa machine show` (password masked), never a Read or `cat`.
- **`risa ship` migrates the hub** (`risa db migrate [--dry-run]`); `db status` shows it.

## Records

The fleet brief is a `fleet-brief` record. Hub-backed projects keep skeptic records (`review/record-store.ts`), session requests (briefs in `.loops/.request-briefs`, pruned daily) on the hub. **The skeptic move** (once per machine with work held, after `risa db migrate`): `risa skeptic move` imports the folder (clashes renumbered), renames it `.skeptic.moved`; till then reads refuse.

## Asks

One queue per project: `asks` rows by project and filing machine once moved (`.on-hub` in the folder, `asks-store.ts`); else files.

- **The move** (`attention/asks-import.ts`): `risa asks --move` once per checkout, after `risa db migrate`, the lead first, its sessions on the release; elsewhere, clashes renumber; files stay unread (tidy deletes sent ones after a day); a rerun sends strays. Refused, exit 1: no hub, down or old; lead not moved; store unreadable.
- The dispatcher moves nothing: it says once asks are in files, naming strays. Waits wake on `asks` notifications (60 s check); on files they poll.

## The cutover

`fleet-live.json` in the inbox store (`{ v: 1, kinds: [...] }`): a listed kind lives on the hub (`liveBackend`), else git.

- **`risa db cutover claims [--dry-run]`**, dispatchers stopped (refused while one runs, the hub is down or behind, or a pin is below 0.6.0): imports `fleet-claims.json`, lists `claims`; `--back` undoes it unless a later kind is listed.
- **Messages** are hub only (`risa db clear messages`: leftover `*.messages.json`).
- **The landing check:** with `claims` listed, `risa land` of a `prd/` branch refuses while another machine's claim holds it or the hub's down (`--force --by-user` skips).
- **The re-claim:** each tick re-claims its topics: stop a lane before `fleet claims drop`.
- **The lead:** table `leads`, one machine per project and `inbox`, renewed each tick, free after 10 min (`risa lead [take]`).
- **`digests`, `machines`, `answers`**: one-way; need `claims` listed, every project on `FIRST_RECORDS_RELEASE`; each imports the store's files (kept till `db clear`).
- **`risa db clear <kind> [--dry-run]`**: one store commit removes a listed kind's imported files; refused if the kind isn't listed or a project is below its first release. `db status` counts leftovers.

## The landing queue

With `claims` on the hub, every writer to `main` takes one lock (`queueing/line.ts`): `risa land` (`--force` too), a whole `risa ship`; no backlog-only push or `--resume` (bar a quarantine commit). Order: a merging head, hot (`risa land --hot --by-user|--by-coordinator`, on first admission), arrival. Leases: 120 s, renewed every `RISA_LAND_QUEUE_POLL` (15 s) by a `hold` child; a renewed head past `RISA_LAND_QUEUE_CAP` min (30) stays, the coordinator told. `risa land --queue` prints it.

## When the hub is down

`HubDown` or `HubOld`: sends queue, hub decisions wait, running work carries on, nothing is reconciled. `viaHub` answers down untried 30 s after a `HubDown`.

Queued: messages (exit 0), asks, reports (`q<n>`), moved backlog writes (`f<n>`). Machine facts carry on. The rest wait, in a line: claims, moved mail's reads, digests, machines, answers, ranks, skeptics, requests; landings refuse; releases, pins exit 2.

`claimsNow` reads a cache; record writes retry; ranks: git.

**The notice** (`store/hub-outage.ts`, kept in `~/.risa/hub-outage.json`): ticks and the watchdog probe once per 45 s a machine; two failures in a row raise it, an answer clears it; `risa status`, `notices` and the gate say `HUB DOWN since <time>` (unless 15 min unchecked). **The outage tick** (asks moved) says so once, then tends only essentials (heartbeat, claims, lanes, jobs, pickup…).

**The queue** (`asks-queue.ts`): on `HubDown` only `risa ask` queues, printing `q<n>` (never reused, ≤ 100, kept 7 days), filed once by a tick, `ask --wait q<n>` or the next ask. A `dispatch*` session's question never queues (asks again); reports do.

## The backlog

A moved project's backlog is hub rows, no history; else git.

- **Switch:** `backlog-on-hub.json` in the store's folder (file hashes): the hub is home. Down: exit 69.
- **`risa backlog to-hub`**, once a project, after `risa db migrate`: copies, compares byte for byte, switches; the files stay, frozen (a changed copy told once, `doctor` naming the commits: apply, `to-hub --refreeze`). Refused, exit 1: no hub, down, old; backlog not in the store (`to-store`) or not normal (`doctor`); not an installed release; a digest old or none. `not checked: <machine>`: an older release there reads the frozen copy.
- **The queue:** down, `add`, `note`, `set`, `done`, `claim`, `release` print `queued f<n>`; a refusal goes to the backlog session. Others fail in a line. No hub: no queue.
- `path`: `the hub (<project>)`. A topic mark an outage missed: `risa rm`.

## Dumps and the drill

After 03:00 the hub's tender runs `risa db dump` (`pg_dump -Fc` to `~/.risa/hub-dumps`, 7 kept; failed: hourly that day), then `db drill`; a failure files a `risa report`. `db status`: `last dump:`, `last drill:`.

`risa db drill` (hub's machine) migrates a scratch `fleet_drill_*`, one line each: `claims`, `messages`, `digests`, `machines`, `answers` (rows copied, read back), `facts`, `dump` (the newest restored); else `not drilled: <kind>`. Restore: `pg_restore --no-owner -d <url> <file>` into an empty one.

## Reading the hub

A reader (risa-console) logs in as `fleet_read`: read-only, 5 s statements, 8 connections, `select` on its schema only. `risa db reader [--dry-run] [--rotate]` (hub's machine, after `risa db migrate`, as the server's owner): the role (generated password), grants, setup's `pg_hba.conf` line for `fleet_read`, a reload, the URL in `~/.risa/hub-read-url` (0600). `--rotate`: a new password. Till then `db status`, `db migrate` end `reader: missing (…)`. Elsewhere: the line, a reload, `readerStatements` (`store/hub-reader.ts`).

Views (`db/migrations/`): `007` `sessions`, `accounts`; `016` `asks_needs_user`; `console_sends`; `019` `session_tails`; `021` `session_turns` (30 d, each run's last row kept; channel `turns`); `022` `console_delivery` (channel `console`); `023` `session_list` (id `<machine>/<project>/<name>`; channel `sessions`); `024` `session_records`, `jobs`; `027` `session_drafts` (a Codex reply so far, gone once in `session_turns`; channel `drafts`); `030` `asks_open` (unranked), `reports_held` (the tender's; a mailbox is one machine's: filter by `machine`). Those two, `console_sends` and `console_delivery`: `({ project })` reads one store's.

**The contract:** columns only grow, at the end; a changed name or type is a new view; the inside of `record`, `fact`, `applied` isn't promised.

## Rotating the password

`risa db rotate [--wait <s>] [--without <machine>]…` (hub's machine, `machines` cut over): a new password, never shown, staged in `~/.risa/hub-url-next` (0600) and a `hub-next` row; it waits `--wait` s (120) for each tender to stage it, else `waiting: <machine> (tender on <release>)`, `not rotated`, exit 1. Then the role alters, each tender writes `hub.url`; a call refused for its password tries the staged URL. Tenders run the autostart job's release (none ever: set `hub.url` by hand; one on `RISA_HUB_URL` is waited on). `--without` retires a machine once (rerun when up; its `hub.url` from `hub-url-next`). A project pinned below this release then fails (its machine degraded ≤ 30 s). Weak spots: the waiting row (and a dump) holds it; `log_statement` `ddl`+ logs it.

## Moving the hub

`risa db dump`, stop dispatchers, `pg_restore` on the new host, repoint `hub.url`, `db reader --rotate`.
