# The fleet hub

One Postgres the fleet's machines share for state git carries badly: claims, messages, digests, machine records, answers, machine facts. With no hub and no marker, every path runs on git.

## The code

- **`loops/hub-db.mjs`** alone imports a client (`postgres`, or PGlite for `pglite:<folder>`, lazily); a missing package or silent server is `HubDown`. `listen` reconnects, calling `onListen` each time.
- **Migrations:** `db/migrations/NNN-<name>.sql`, add-only, each in a transaction under an advisory lock; one headed `-- contract: <version>` waits, with every later one, for every project's pin. Below `LOWEST_SCHEMA`: `HubOld`.
- **The bridge:** sync callers use `loops/hub.mjs` `hubCall(op, args)` (a child per call) into `loops/hub-ops.mjs` `OPS`; `HubDown`, `HubOld` come back by name, a timeout as `HubDown`. A claim's `fence` changes with its holder.
- **The URL:** `RISA_HUB_URL` (set but empty: no hub), else the machine config's `hub.url`.
- **Records** (`loops/hub-records.mjs`): digests and machine records are latest-wins `records` rows; a down hub throws `HubDown`; lists cached 5 s. Answers are numbered `answers` rows, applied ones kept 7 days.
- **Messages** (`loops/outbox.mjs`): on the hub a send goes to `~/.risa/outbox/<id>.json` and drains (`messages.sync`; unsent dropped after 7 days, untaken console mail after 24 h); hub down: queued, exit 0.
- **The watcher** reads the marker each loop; on the hub it listens on `messages` and `store`, drains the outbox on a notification, each listen and every 60 s, and fetches the store on `store.moved`, each listen and every 30 s until `claims` and the record kinds are listed (back-off: 60 s). `--away`: its live sessions' mail.
- **Tests** run on PGlite; CI's `RISA_TEST_PG_URL` runs races on Postgres.

## Standing it up

`risa db setup [--dry-run]` (macOS, Homebrew) readies the hub over the local socket, a line per step (`ok:`, `did:`, `would:`): start at login, listen on the tailnet address, `host fleet fleet 100.64.0.0/10 scram-sha-256` in `pg_hba.conf`, the role and database `fleet`, a restart if a setting changed. It never installs, runs `sudo` or changes what exists. The URL (a generated password) goes to `~/.risa/hub-url` (0600): put it in each machine's `hub.url`, `risa db migrate`, delete the file.

Elsewhere: Postgres at boot on the tailnet address, that line, no `trust` one;
`createuser --pwprompt fleet`, `createdb --owner fleet fleet`, restart.

## The state tender

One per machine (`loops/state-tender.mjs`; `~/.risa/state-tender.lock`, `.log`), started by the watchdog, scans every 5 s and publishes `tender`, `session` and `account` facts to `machine_facts` on a change and every 20 s (expiring in 60 s; hub down: retried at 60 s). `RISA_STATE_TENDER=off` stops it; `risa db state [--json]` reads them.

## Releases and machines

- **Bootstrap:** `risa install` fetches the optional peer `postgres`; an older release installing a newer one skips it: run the new one's `risa install <same version>`.
- **`hub.url`** in a machine's config (`postgres://fleet:<password>@<tailnet ip>:5432/fleet`) once every project there pins a release that reads it; `RISA_HUB_URL` till then.
- **Risa's ship migrates the hub.** `risa db migrate [--dry-run]` applies pending files; `risa db status` shows the hub's state.

## The cutover

`fleet-live.json` in the inbox store (`{ v: 1, kinds: [...] }`): a kind it lists lives on the hub (`liveBackend`), else git.

- **`risa db cutover claims [--dry-run]`**, every dispatcher stopped: refused while one runs here, the hub is down or behind, or a project's digest pins below 0.6.0 (`FIRST_MARKER_RELEASE`). It imports `fleet-claims.json` and lists `claims` in one store write. `--back` exports and unlists, refused while a kind below is listed.
- **`messages [--back]`**: the same, from `FIRST_MESSAGES_RELEASE`; `--back` writes untaken rows back. Run it with the outboxes empty.
- **The landing check:** with `claims` listed, `risa land` of a `prd/` branch refuses while another machine's running claim holds it (named) or the hub can't answer (it waits); `plan/`, `hotfix/` never ask. `--force --by-user` alone skips it.
- **The re-claim:** the dispatcher claims again each topic it runs (its `prd/` worktree here, its row not done or to-write) with no claim row, so `risa fleet claims drop` on a running lane lasts a tick: stop the lane first.
- **`digests`, `machines`, `answers`**: one-way (`--back` refuses), needing `claims` listed and every project pinned to `FIRST_RECORDS_RELEASE` (refused while `unreleased`). Each imports the store's files and lists the kind; the files stay, unread till RISA-1407. The drill fails on them until RISA-1417.

## Degraded mode

On `HubDown` or `HubOld` a send queues, a claim wrapper writes nothing and `claimsNow` answers from the last list's cache (`~/.risa/fleet-claims-cache.json`); one log line per change (`fleet-hub-state.json`), and for 30 s calls answer down untried. Records and answers have no fallback: a write retries next due tick, a read throws, `risa fleet` fails in a line, `risa fleet answer` and `risa db migrate` refuse; the dispatcher logs and goes on (RISA-1406 pauses it).

## Dumps and the drill

On the hub's machine the state tender starts a nightly run after 03:00: `risa db dump` (`pg_dump -Fc` to `~/.risa/hub-dumps/<db>-<stamp>.dump`, 7 kept; hourly again that day on a failure), then `risa db drill`. A failure files a `risa report` once per run of them or a changed line, retried hourly until sent. `risa db status` there shows `last dump:` and `last drill:`, hub down or not.

`risa db drill` (hub's machine only) migrates a scratch `fleet_drill_*` made over the socket, a line per step: `claims` (this machine's running claims rebuilt), `messages` (the outbox synced), `facts`, `dump` (the newest restored). A listed kind with no step is `not drilled: <kind>`. All drop; a failure exits 1. Restore: `pg_restore --no-owner -d <url> <file>` into an empty database.

## Reading the hub

A reader such as risa-console logs in as `fleet_read`: read-only transactions by default, a 5 s statement limit, at most 8 connections, `select` on the schema `fleet_read` and nothing else (no table, no write).

`risa db reader [--dry-run] [--rotate]`, on the hub's machine after `risa db migrate`, over the local socket as the server's owner, a line per step (`ok:`, `did:`, `would:`): the role with a generated password, its settings and grants, `host fleet fleet_read 100.64.0.0/10 scram-sha-256` in `pg_hba.conf` and a reload (never a restart), the URL in `~/.risa/hub-read-url` (0600). The file stays: the console reads it (copy it by hand to another machine). It refuses off the hub's machine or with no schema, never shows the password and never changes an existing role's: `--rotate` sets a new one and rewrites the file (the way back from a lost file). Run again, it changes nothing. Until it has run, `risa db status` ends `reader: missing (run risa db reader on the hub's machine)` (`reader: ready` once run) and `risa db migrate` prints that line too.

Elsewhere: that `pg_hba.conf` line and a reload;
as the server's owner, `readerStatements`' SQL (`loops/hub-reader.mjs`) with a password.

The views (migration 007), each column in order:

- `claims`: project, topic, machine, account, state, at, renewed_at
- `messages`: id, to_project, from_project, from_machine, from_session, to_address, text, sent_at, taken_at
- `digests`: project, machine, account, release, at, record
- `machines`: machine, at, record
- `answers`: project, n, id, kind, reply, by_machine, by_project, by_session, asked_at, applied, at
- `sessions` (unexpired): machine, pid, account, project, name, kind, topic, dir, state, since, started_at, seen_at, fact
- `accounts` (unexpired): machine, name, fingerprint, logged_in, plan, headroom, stalled_until, read_at, sessions, seen_at, fact

A value taken out of JSON is text, but `pid`, `headroom`, `sessions` (numeric) and `logged_in` (boolean); a malformed record gives null.

**The contract:** a view's columns only grow, at the end; a name or type never changes; anything else is a new view. The inside of `record`, `fact` and `applied` isn't promised. Name the schema (`fleet_read.claims`). A later migration adds a view by creating it in `fleet_read`, nothing else: the default privileges grant the reader `select`.

## Moving the hub

`risa db dump` first. With only `claims` and `messages` listed: stop the dispatchers, cut both `--back`, stand up the new host, repoint `hub.url` (or `RISA_HUB_URL`), `risa db migrate`, cut both over. With a one-way kind: stop the dispatchers, `pg_restore` the dump into the new host, repoint. Then `risa db reader --rotate` on the new machine.
