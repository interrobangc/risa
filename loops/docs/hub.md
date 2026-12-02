# The fleet hub

One Postgres the fleet's machines share for state git carries badly: claims, messages, digests, machine records, answers, machine facts. With no hub and no marker, every path runs on git.

## The code

- **`loops/hub-db.mjs`** alone imports a database client: `postgres` for a `postgres://` URL, PGlite for `pglite:<folder>`, lazily. A missing package or silent server is `HubDown`. `listen(channel, onNotify, onListen)` returns a stop function; `postgres` reconnects and calls `onListen` each time.
- **Migrations** are `db/migrations/NNN-<name>.sql`, add-only, each in a transaction under an advisory lock. One headed `-- contract: <version>` is refused, with every later one, while a project's digest pins a lower release. Below `LOWEST_SCHEMA` is `HubOld`.
- **The bridge:** sync callers use `loops/hub.mjs` `hubCall(op, args)`, one child per call; the operations, async `(db, args)`, are `loops/hub-ops.mjs` `OPS`. `HubDown` and `HubOld` come back by name; a timeout is `HubDown`. A claim's `fence` is new on each change of holder.
- **The URL:** `RISA_HUB_URL` (set but empty: no hub), else the machine config's `hub.url`.
- **Records** (`loops/hub-records.mjs`): digests and machine records are latest-wins rows of `records` by kind and key. Off the hub `putRecord` and `listRecords` return `{ backend: "git" }`; on it a down or old hub throws `HubDown`; a list is kept in memory 5 s. Answers are `answers` rows, a number per project; applied ones go after 7 days.
- **Messages** (`loops/outbox.mjs`): on the hub a store-routed send goes to `~/.risa/outbox/<id>.json` and drains (`messages.sync`; dropped unsent past 7 days). Hub down: queued, exit 0. Console mail no machine takes goes after 24 h.
- **The watcher** reads the marker each loop. On the hub it listens on `messages` and `store`; picks up and drains the outbox on a notification naming its project, each listen and every 60 s; fetches the store at its start, each listen, on a `store` notification naming its store (`store.moved`, best effort, after a store push while `messages` is listed) and every 30 s until the marker lists `claims`, `digests`, `machines` and `answers`. Failures back off to 60 s. Off the home (`--away`): its live sessions' mail.
- **Tests** run on PGlite; CI's `RISA_TEST_PG_URL` runs races on Postgres.

## Standing it up

On the host:

1. Postgres, started at login (`brew services start postgresql@17`).
2. `listen_addresses = '<tailnet ip>'` in `postgresql.conf`.
3. In `pg_hba.conf`, `host fleet fleet 100.64.0.0/10 scram-sha-256`, no `trust` line for it.
4. `createuser --pwprompt fleet`, `createdb --owner fleet fleet`. Restart.

## The state tender

One per machine (`loops/state-tender.mjs`; `~/.risa/state-tender.lock`, `.log`) scans every 5 s and publishes to `machine_facts` the kinds `tender`, `session` and `account` (fingerprint, usage, headroom) on a change and every 20 s; a fact expires 60 s later. Hub down or old: retried at 60 s. The watchdog starts it for a main checkout the machine config names, replacing an older release's. `RISA_STATE_TENDER=off` stops it. `risa db state [--json]` reads the facts.

## Releases and machines

- **Bootstrap:** `postgres` is an optional peer: `risa install` fetches it into the release's `loops/node_modules`. An older release installs a newer one without it: run the new one's `risa install <same version>`.
- **`hub` in a machine's config** (`"hub": { "url": "postgres://fleet:<password>@<tailnet ip>:5432/fleet" }`) only once every project there pins a release that reads it. `RISA_HUB_URL` serves until then.
- **Risa's ship migrates the hub.** With no hub there, run `risa db migrate` before machines take the release.
- **`risa db migrate [--dry-run]`** applies the pending files; `risa db status` prints the URL (masked), reachable, schema and floor, pending files and the marker's kinds.

## The cutover

`fleet-live.json` in the inbox store (`{ v: 1, kinds: [...] }`): a kind it lists lives on the hub (`liveBackend`), else git.

- **`risa db cutover claims [--dry-run]`**: stop every dispatcher first. It refuses, changing nothing, while this machine's dispatcher runs, the hub is down or has pending migrations, or a project's digest pins below 0.6.0 (`FIRST_MARKER_RELEASE`), none or a non-version. Then it imports `fleet-claims.json` and lists `claims` in one store write; the file stays. `--back` exports the claims and drops the kind, refused while a kind below is listed.
- **`messages [--back]`**: the same, from `FIRST_MESSAGES_RELEASE`. It syncs every `<project>.messages.json` record; `--back` writes each project's untaken rows back. Run it with the outboxes empty.
- **`digests`, `machines`, `answers`**: one-way, `--back` refuses. Pin first: every project pins the release holding them (`FIRST_RECORDS_RELEASE`, `unreleased` until `risa ship` stamps its version; until then each refuses). Each also needs `claims` listed. It imports every store file (answers keep their numbers) and lists the kind; the files stay unread till RISA-1407's audit. `fleet-state-2-3`'s nightly drill prints `not drilled: <kind>` for one until RISA-1417.

## Degraded mode

On `HubDown` or `HubOld` a send queues in the outbox, a claim wrapper writes nothing and returns `{ holder: null, written: false }`, and `claimsNow` returns this machine's claims from the last list's cache (`~/.risa/fleet-claims-cache.json`). One log line per change of the shared state (`fleet-hub-state.json`); for 30 s after a `HubDown` calls answer down untried.

Digests, machine records and answers have none: a record write fails and the next due tick retries; a read throws; `risa fleet` fails in one line; `risa fleet answer` refuses, filing nothing; the answers step applies nothing; `risa db migrate` refuses. The dispatcher logs each failed read and goes on; its pause is RISA-1406's.

## Moving the hub

With only `claims` and `messages` in the marker: stop the dispatchers, cut both `--back`, stand up the new host, point `hub.url` (or `RISA_HUB_URL`) everywhere at it, `risa db migrate`, cut both over. With a one-way kind listed, move it whole: stop every dispatcher, `pg_dump` the old hub and `pg_restore` into the new (`fleet-state-2-3`'s dump once it lands), then repoint `hub.url`. Every row goes, unapplied answers too.
