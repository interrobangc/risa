# The fleet hub

One Postgres the machines share. No hub, no marker: all on git.

## The code

- **`hub-db.mjs`** alone imports a client (`postgres`, or PGlite for `pglite:<folder>`); no package or a silent server: `HubDown`.
- **Migrations:** `db/migrations/NNN-<name>.sql`, add-only, each in a transaction, advisory-locked; one headed `-- contract: <version>` waits, with every later one, for every project's pin. Below `LOWEST_SCHEMA`: `HubOld`.
- **The bridge:** sync callers use `hub.mjs` `hubCall(op, args)` into `hub-ops.mjs` `OPS`; `HubDown`, `HubOld` come back by name, a timeout as `HubDown`. Under `node_modules` with no type-stripping hook the child preloads `loops/commands/ts-hook.mjs` (`hubOpsArgs`, RISA-2854).
- **The URL:** `RISA_HUB_URL` (set but empty: no hub), else the machine's `hub.url`.
- **Records** (`hub-records.mjs`): digests and machine records are latest-wins `records` rows; answers are numbered `answers` rows. `risa fleet digest drop <project>`, `fleet machines drop <machine>` delete one row; `nothing dropped:` when the kind isn't on the hub, the hub can't serve it, no row, or it's inside its stale limit (45, 60 min). Hub-only kinds (`store/hub-kinds.ts`) skip the marker. Costs: `cost/hub-cost.ts`.
- **Messages** (`outbox.mjs`): a send goes to `~/.risa/outbox/<id>.json` (≤ `MAX_QUEUED` a project), drained (unsent: dropped at 7 days); a taken row stays 90 days; `risa message --thread <id>`: its reply chain.
- **Mailboxes**, one set per project and machine: files in `.loops/.messages`, `.messages-to/<name>`, or, once moved (`.on-hub`), hub rows (number, shown, done) the watcher's pickup files; pruned 90 days after done. A release older than that prunes every project's rows 90 days after taken, open or not, until every project on the hub has moved its pin. `.waiting.json`, the pickup's note, says who has mail; 90 s old, a hook starts a pickup.
- **Their move** (`mailbox-move.ts`): `risa messages --move [--dry-run]`, once per checkout. Refused, exit 1: no hub, down or old; no inbox store; the watcher, a wait or a live session on another release (named). Moved files become `m<N>.json.moved`; done ones stay. Files left: exit 1, rerun.
- **The watcher** listens on `messages`, `store`: drains the outbox (on a notification, every 60 s), fetches the store on `store.moved`.

## Standing it up

`risa db setup [--dry-run]` readies a local hub: start at login, listen on the tailnet, `host fleet fleet 100.64.0.0/10 scram-sha-256` in `pg_hba.conf`, the role and database `fleet`. Never installs or `sudo`s. The URL goes to `~/.risa/hub-url` (0600): put it in each machine's `hub.url`, `risa db migrate`, delete the file (after a rotation: the hub machine's `hub.url`).

Elsewhere: Postgres at boot on the tailnet address, that line (no `trust` one); `createuser --pwprompt fleet`, `createdb --owner fleet fleet`, restart.

## The state tender

One per machine (`fleet/state-tender.ts`, from the watchdog) scans every 5 s, publishing `tender`, `session`, `account` facts to `machine_facts` on a change and every 20 s (60 s life). `RISA_STATE_TENDER=off` stops it; `risa db state [--json]` reads them.

## Releases and machines

- **Bootstrap:** `risa install` fetches the optional peer `postgres`; on a postgres hub a failed fetch links nothing (rerun).
- **`hub.url`:** `postgres://fleet:<password>@<tailnet ip>:5432/fleet`.
- **Risa's ship migrates the hub** (`risa db migrate [--dry-run]`); `db status` shows it.

## Asks

One queue per project: `asks` rows by project and filing machine. No hub or not moved: files.

- **The store** (`asks-store.mjs`): `.on-hub` in the folder: on the hub.
- **The move** (`asks/asks-import.ts`), by hand: `risa asks --move` once per checkout, after `risa db migrate`, home first, its sessions on the release. Refused, exit 1: no hub, down or old; home not moved; claims unreadable. Away, a clashing id is renumbered (old refused a day). Files stay, unread; after a day tidy deletes the sent ones the hub holds, naming any written since; `archive/` stays. Rerun: sends strays. Restart the waits and watchdog it names.
- **The dispatcher** moves nothing; a pin's ask runs from either path (`releaseAsk`). Once, reporting: `asks: still in files; run risa asks --move in this checkout`; per stray file, a line naming it. Hub down: the outage tick.
- **Waits** wake on `asks` notifications (60 s check), reconnecting if it's down; on files they poll. No drill step till RISA-1540.

## The cutover

`fleet-live.json` in the inbox store (`{ v: 1, kinds: [...] }`): a kind it lists lives on the hub (`liveBackend`), else git.

- **`risa db cutover claims [--dry-run]`**, dispatchers stopped: refused while one runs here, the hub is down or behind, or a project pins below 0.6.0; imports `fleet-claims.json`, lists `claims`. `--back` exports, unlists; refused while a later kind is listed.
- **Messages** are hub only: `cutover messages` is refused; `risa db clear messages` removes the leftover `*.messages.json`.
- **The landing check:** with `claims` listed, `risa land` of a `prd/` branch refuses while another machine's running claim holds it or the hub's down; `--force --by-user` skips it.
- **The re-claim:** each tick re-claims the dispatcher's topics: stop a lane before `risa fleet claims drop`.
- **`digests`, `machines`, `answers`**: one-way; need `claims` listed, every project on `FIRST_RECORDS_RELEASE`. Each imports the store's files (kept until `risa db clear`).
- **`risa db clear <kind> [--dry-run]`**: one store commit removes a listed kind's imported files (kept in its history). Refused, nothing cleared: the kind not listed, the hub can't read it, its first release still `unreleased`, a project below it (or the store silent). `db status`: `leftover files: <kind> <n> (risa db clear <kind>)`.

## The landing queue

With `claims` on the hub, every writer to `main` takes one lock (`landing/land-queue.ts`): every `risa land` (`--force` too) and `risa ship`'s merge-back, not a backlog-only push or `--resume` (bar a quarantine commit). Order: a merging head, hot (`risa land --hot --by-user|--by-coordinator`, on first admission), arrival. Leases: 120 s, renewed every `RISA_LAND_QUEUE_POLL` (15 s) by a `hold` child (the ship's too); past `RISA_LAND_QUEUE_CAP` min (30) a renewed head stays, the coordinator told; `risa land --queue` prints it.

## When the hub is down

`HubDown`, or `HubOld` (old schema): a send queues; a decision needing the hub waits; running work carries on; nothing is reconciled. `viaHub` answers down untried 30 s after a `HubDown`.

| Kind              | Down     | Seen      |
| ----------------- | -------- | --------- |
| Claims            | wait     | a line    |
| Messages          | queue    | exit 0    |
| Moved mail, read  | wait     | a line    |
| Asks, reports     | queue    | `q<n>`    |
| Backlog, moved    | queue    | `f<n>`    |
| Digests, machines | wait     | a line    |
| Answers, ranks    | wait     | a line    |
| Landings          | wait     | a refusal |
| Releases, pins    | wait     | exit 2    |
| Machine facts     | carry on | none      |

`claimsNow` reads a cache; a record write retries; ranks: git. A planner, an urgent hotfix (no claim) still start where asks are in files.

**The notice** (`store/hub-outage.ts`): dispatcher ticks and the watchdog probe directly, once per 45 s a machine; two failures in a row raise it, an answer clears it. In `~/.risa/hub-outage.json`, shown sessions in `hub-outage-seen/`: not the notices store or hub. `risa status`, `notices` and the gate (once a session) say `HUB DOWN since <time>: starts and landings wait; what is sent to the hub queues on this machine until it is back (risa db status)`, unless 15 min unchecked.

**The outage tick** (asks moved): once, `asks: the hub is down; running work is tended, nothing starts, plans or reopens` (`HubOld`: `the hub's schema is older…`); it tends only the heartbeat, limits, home, watcher, claims, resume, lanes, jobs, pickup; no reopen.

**The queue** (`asks-queue.mjs`): on `HubDown` only `risa ask` queues, printing `q<n>` (never reused, 100 at most), filed once (by key; clock starts then; kept 7 days) by a tick, `ask --wait q<n>` or the next ask. Never a `dispatch*` session's question (asked again). The dispatcher's reports queue (its release's command; reopen and keep-alive questions run the pin's). Under an older dispatcher one waits for the next `risa ask` or wait here.

## The backlog

A moved project's backlog is hub rows, no history; else git.

- **Switch:** `backlog-on-hub.json` in the store's folder (file hashes): the hub is home. Down: exit 69.
- **`risa backlog to-hub`**, once a project, after `risa db migrate`: copies, compares byte for byte, switches; the files stay, frozen. Refused, exit 1: no hub, down, old; backlog not in the store (`to-store`) or not normal (`doctor`); not an installed release; a digest old or none. `not checked: <machine>`: an older release there reads the frozen copy unnoticed.
- **Frozen:** a changed copy is told once; `doctor` names `N store commits (shas…)`; apply, `to-hub --refreeze`.
- **The queue:** down, `add`, `note`, `set`, `done`, `claim`, `release` print `queued f<n>` (not `q<n>`); a refusal goes to the backlog session. Others fail in a line. No hub: no queue.
- `path`: `the hub (<project>)`. A topic mark missed in an outage: `risa rm`.

## Dumps and the drill

After 03:00 the hub's tender runs `risa db dump` (`pg_dump -Fc` to `~/.risa/hub-dumps`, 7 kept; hourly that day on a failure), then `risa db drill`. A failure files a `risa report`; `db status` shows `last dump:`, `last drill:`.

`risa db drill` (hub's machine) migrates a scratch `fleet_drill_*`, a line a step: `claims`, `messages`, `digests`, `machines`, `answers` (hub rows copied, read back), `facts`, `dump` (the newest restored); a listed kind with no step: `not drilled: <kind>`. Restore: `pg_restore --no-owner -d <url> <file>` into an empty one.

## Reading the hub

A reader (risa-console) logs in as `fleet_read`: read-only, 5 s statements, 8 connections, `select` on schema `fleet_read` alone.

`risa db reader [--dry-run] [--rotate]` (hub's machine, after `risa db migrate`, as the server's owner): the role (generated password), grants, `host <hub URL's db> fleet_read 100.64.0.0/10 scram-sha-256` in `pg_hba.conf` and a reload, the URL in `~/.risa/hub-read-url` (0600). `--rotate`: a new password. Till then `db status` and `db migrate` end `reader: missing (…)`. Elsewhere: that line, a reload, `readerStatements` (`store/hub-reader.ts`).

The views: `db/migrations/007-read-views.sql` (`sessions`, `accounts`: unexpired; JSON as text bar `pid`, `headroom`, `sessions` (numeric), `logged_in` (boolean)); `016-asks-needs-user.sql` (`asks_needs_user`).

**The contract:** columns only grow, at the end; a changed name or type is a new view. The inside of `record`, `fact`, `applied` isn't promised.

## Rotating the password

`risa db rotate [--wait <s>] [--without <machine>]…` (hub's machine, URL in `hub.url`, `machines` cut over) gives the hub role a new password, never shown: it stages the URL in `~/.risa/hub-url-next` (0600, kept) and a `hub-next` row, then waits `--wait` s (120) for each machine whose tender connected on a carrying release (on or off), or with a machine record, to stage it (`staged: <machine>`); else `waiting: <machine> (tender on <release>)`, `not rotated: …`, exit 1, no change. Then the row empties, the role alters, `rotated: <user> on <n> machines`, and `switched: <machine>` as each tender writes `hub.url`; a call refused for its password tries the staged URL.

- **Tenders** run the autostart job's release (`risa autostart install` from a carrying one), not a pin. Off, never having run one: set `hub.url` by hand. One on `RISA_HUB_URL` is waited on till it uses `hub.url`.
- **`--without`** retires a machine (one off: rerun when up) till its tender connects; set its `hub.url` from `~/.risa/hub-url-next`.
- **Switch:** a project pinned below this release then fails, its machine degraded up to 30 s.
- **Weaknesses:** while it waits (or a killed run, till the next) the row (and a dump) holds it; `log_statement` at `ddl`, `mod` or `all` logs it.

## Moving the hub

`risa db dump`, stop the dispatchers, `pg_restore` on the new host, repoint `hub.url`, `risa db reader --rotate` there.
