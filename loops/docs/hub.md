# The fleet hub

One Postgres the fleet's machines share for state git carries badly: claims, messages, digests, machine records, answers, machine facts. With no hub and no marker, every path runs on git.

## The code

- **`loops/hub-db.mjs`** alone imports a client (`postgres`, or PGlite for `pglite:<folder>`); a missing package or silent server is `HubDown`.
- **Migrations:** `db/migrations/NNN-<name>.sql`, add-only, each in a transaction under an advisory lock; one headed `-- contract: <version>` waits, with every later one, for every project's pin. Below `LOWEST_SCHEMA`: `HubOld`.
- **The bridge:** sync callers use `loops/hub.mjs` `hubCall(op, args)` into `hub-ops.mjs` `OPS`; `HubDown`, `HubOld` come back by name, a timeout as `HubDown`.
- **The URL:** `RISA_HUB_URL` (set but empty: no hub), else the machine config's `hub.url`.
- **Records** (`hub-records.mjs`): digests and machine records are latest-wins `records` rows; answers are numbered `answers` rows. Hub-only kinds (`hub-kinds.mjs`) skip the marker. Cost rows: `hub-cost.mjs`.
- **Messages** (`outbox.mjs`): a send goes to `~/.risa/outbox/<id>.json` and drains (unsent dropped after 7 days); hub down: queued, exit 0.
- **The watcher** listens on `messages` and `store`: it drains the outbox on a notification and every 60 s, and fetches the store on `store.moved`.

## Standing it up

`risa db setup [--dry-run]` readies the hub over the local socket: start at login, listen on the tailnet address, `host fleet fleet 100.64.0.0/10 scram-sha-256` in `pg_hba.conf`, the role and database `fleet`. It never installs or runs `sudo`. The URL goes to `~/.risa/hub-url` (0600): put it in each machine's `hub.url`, `risa db migrate`, delete the file. Once a rotation has run, a new machine's URL is the hub machine's `hub.url`.

Elsewhere: Postgres at boot on the tailnet address, that line, no `trust` one;
`createuser --pwprompt fleet`, `createdb --owner fleet fleet`, restart.

## The state tender

One per machine (`loops/state-tender.mjs`), started by the watchdog, scans every 5 s and publishes `tender`, `session` and `account` facts to `machine_facts` on a change and every 20 s (expiring in 60 s). `RISA_STATE_TENDER=off` stops it; `risa db state [--json]` reads them.

## Releases and machines

- **Bootstrap:** `risa install` fetches the optional peer `postgres` (an older release installing a newer skips it: run the new one's).
- **`hub.url`:** `postgres://fleet:<password>@<tailnet ip>:5432/fleet`.
- **Risa's ship migrates the hub** (`risa db migrate [--dry-run]`); `risa db status` shows it.

## The cutover

`fleet-live.json` in the inbox store (`{ v: 1, kinds: [...] }`): a kind it lists lives on the hub (`liveBackend`), else git.

- **`risa db cutover claims [--dry-run]`**, every dispatcher stopped: refused while one runs here, the hub is down or behind, or a project pins below 0.6.0; imports `fleet-claims.json`, lists `claims`. `--back` exports and unlists, refused while a kind below is listed.
- **`messages [--back]`**: the same, from `FIRST_MESSAGES_RELEASE`; `--back` writes untaken rows back. Run it with the outboxes empty.
- **The landing check:** with `claims` listed, `risa land` of a `prd/` branch refuses while another machine's running claim holds it or the hub can't answer; `--force --by-user` skips it.
- **The re-claim:** each tick the dispatcher re-claims a topic it runs: stop a lane before `risa fleet claims drop`.
- **`digests`, `machines`, `answers`**: one-way, needing `claims` listed and every project pinned to `FIRST_RECORDS_RELEASE`. Each imports the store's files (they stay, unread) and lists the kind.

## The landing queue

With `claims` on the hub, every writer to `main` takes one lock (`land-queue.mjs`): every `risa land` (`--force` too) and `risa ship`'s merge-back, not a backlog-only push or `--resume` (but for a PR landing's quarantine commit, made at the head before it leaves). Order: a merging head, hot entries (`risa land --hot --by-user|--by-coordinator`; a re-entry is never hot), arrival. Leases: 120 s, renewed every `RISA_LAND_QUEUE_POLL` (15 s); past `RISA_LAND_QUEUE_CAP` minutes (30) a head not merging is dropped and the coordinator hears. `risa land --queue` prints it. A down or old hub stops them all.

## Degraded mode

On `HubDown` or `HubOld` a send queues, a claim wrapper writes nothing, `claimsNow` answers from a cache, and for 30 s calls answer down untried. Records and answers have no fallback: a write retries next due tick, a read fails. Landings and a ship's merge-back wait for the hub.

## Dumps and the drill

On the hub's machine the state tender starts a nightly `risa db dump` after 03:00 (`pg_dump -Fc` to `~/.risa/hub-dumps`, 7 kept; hourly that day on a failure), then `risa db drill`. A failure files a `risa report`; `risa db status` there shows `last dump:` and `last drill:`.

`risa db drill` (hub's machine only) migrates a scratch `fleet_drill_*`, a line per step: `claims`, `messages`, `digests`, `machines`, `answers` (the hub's rows copied in and read back), `facts`, `dump` (the newest restored); a listed kind with no step is `not drilled: <kind>`. Restore: `pg_restore --no-owner -d <url> <file>` into an empty database.

## Reading the hub

A reader such as risa-console logs in as `fleet_read`: read-only transactions, a 5 s statement limit, at most 8 connections, `select` on the schema `fleet_read` alone.

`risa db reader [--dry-run] [--rotate]`, on the hub's machine after `risa db migrate`, as the server's owner over the socket: the role with a generated password, its grants, `host fleet fleet_read 100.64.0.0/10 scram-sha-256` in `pg_hba.conf` and a reload, the URL in `~/.risa/hub-read-url` (0600) for the console. `--rotate` sets a new password. Until it has run, `risa db status` and `risa db migrate` end `reader: missing (run risa db reader on the hub's machine)`. Elsewhere: that line, a reload, `readerStatements`' SQL (`hub-reader.mjs`).

The views (migration 007), each column in order:

- `claims`: project, topic, machine, account, state, at, renewed_at
- `messages`: id, to_project, from_project, from_machine, from_session, to_address, text, sent_at, taken_at
- `digests`: project, machine, account, release, at, record
- `machines`: machine, at, record
- `answers`: project, n, id, kind, reply, by_machine, by_project, by_session, asked_at, applied, at
- `sessions` (unexpired): machine, pid, account, project, name, kind, topic, dir, state, since, started_at, seen_at, fact
- `accounts` (unexpired): machine, name, fingerprint, logged_in, plan, headroom, stalled_until, read_at, sessions, seen_at, fact

JSON values are text, but `pid`, `headroom`, `sessions` (numeric) and `logged_in` (boolean).

**The contract:** a view's columns only grow, at the end; a name or type never changes; else a new view. The inside of `record`, `fact` and `applied` isn't promised. A new view is created in `fleet_read`.

## Rotating the password

`risa db rotate [--wait <seconds>] [--without <machine>]…`, on the hub's machine with the URL in `hub.url`, sets the hub role a new password, never shown (`fleet_read`'s: `db reader --rotate`), once `machines` is cut over. It stages the URL in `~/.risa/hub-url-next` (0600; it stays), puts it in a `hub-next` row and waits `--wait` seconds (120) for each machine to stage it (`staged: <machine>`): every one whose tender has connected on a carrying release, on or off, or with a machine record. Else `waiting: <machine> (tender on <release>)`, `not rotated: …`, exit 1, nothing changed; rerun. Then the row is emptied, the role altered, `rotated: <user> on <n> machines`, and `switched: <machine>` as each tender writes `hub.url` (`machine.json` rewritten as two-space JSON); a call refused for its password tries the staged URL.

- **Tenders** run the release the watchdog, the autostart job, runs: `risa autostart install` from a carrying one, not a project's pin. A machine off that never ran one is unknown to the hub: set its `hub.url` by hand. One on `RISA_HUB_URL` is waited on till it uses `hub.url`.
- **`--without`** is for a retired machine (one off: rerun when it is up), marked retired till its tender connects; set its `hub.url` by hand from `~/.risa/hub-url-next`.
- **The switch:** a call from a project pinned below this release in those seconds fails, and its machine answers degraded for up to 30 s (`QUIET_MS`).
- **After:** delete setup's `~/.risa/hub-url`: it holds the old password.
- **Weaknesses:** while the command waits, and after a run killed outright till the next, the row holds the password for the role and a dump; with `log_statement` at `ddl`, `mod` or `all` the server's log holds the change or the row.

## Moving the hub

`risa db dump`, stop the dispatchers, `pg_restore` the dump into the new host, repoint `hub.url` (or `RISA_HUB_URL`), then `risa db reader --rotate` there.
