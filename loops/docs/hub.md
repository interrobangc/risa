# The fleet hub

One Postgres the fleet's machines share for state git carries badly: claims, messages, machine facts; asks and the backlog later. Only state that can be rebuilt or lost briefly. With no hub and no marker, every path runs on git.

## The code

- **`loops/hub-db.mjs`** is the only module that imports a database client: `postgres` for a `postgres://` URL, PGlite (dev, tests) for `pglite:<folder>`, both lazily inside `connect`. A missing package or silent server is `HubDown`, naming the install command. `listen(channel, onNotify, onListen)` returns a stop function; `postgres` reconnects and calls `onListen` each time, PGlite once (none crosses).
- **Migrations** are `db/migrations/NNN-<name>.sql`, add-only, each in its own transaction under an advisory lock. One whose first line is `-- contract: <version>` is refused, with every later one, while a project's digest pins a lower release. `LOWEST_SCHEMA` is what a release needs; below it is `HubOld`.
- **The bridge:** sync callers use `loops/hub.mjs` `hubCall(op, args)`, one child (`loops/hub-ops.mjs`) per call; the operations, async `(db, args)`, live in its `OPS` table. `HubDown` and `HubOld` come back by name; a call past its timeout is `HubDown`. Fences only rise: a claim's `fence` is new each time its holder changes.
- **The URL:** `RISA_HUB_URL` (set but empty: no hub), else the machine config's `hub.url`.
- **Messages** (`loops/outbox.mjs`): with `messages` on the hub, a store-routed send puts its record in `~/.risa/outbox/<id>.json` and drains (one `messages.sync`; removed once taken, dropped with a log line unsent past 7 days). Hub down: the send says it is queued and exits 0. The outbox file's name is the row's key and the mailbox's `storeId`. Console mail to a session not live here queues with `session`: picked up only where it is live, the home drops it after 24 h.
- **The watcher** reads the marker each loop. On the hub it holds one listening connection and picks up (`messages.untaken`, then `messages.taken`) and drains the outbox on a notification naming its project, each new listen and every 60 s; the store head every 30 s; a failed connection backs off to 60 s.
- **Tests** run on PGlite; CI's `RISA_TEST_PG_URL` runs races on Postgres.

## Standing it up

On the machine that hosts it, by hand:

1. Install Postgres, started at login (`brew services start postgresql@17`).
2. Listen on the tailnet address only: `listen_addresses = '<tailnet ip>'` in `postgresql.conf`.
3. Password login from the tailnet only: in `pg_hba.conf`, `host fleet fleet 100.64.0.0/10 scram-sha-256`, no `trust` line for it.
4. The role and the database: `createuser --pwprompt fleet`, `createdb --owner fleet fleet`. Restart Postgres.

## The state tender

One per machine (`loops/state-tender.mjs`; lock and log `~/.risa/state-tender.lock`, `.log`) scans every 5 s and publishes to `machine_facts` the kinds `tender`, `session` (every Claude process) and `account` (login fingerprint, usage, headroom): on a change and every 20 s; a fact expires 60 s later (hub clock). Hub down or old: no publish; back off to 60 s. The watchdog (`risa autostart install` runs it at login) starts it for a main checkout the machine config names, never on a dry run, and replaces an older release's. No config key; `RISA_STATE_TENDER=off` stops it. `risa db state [--json]` reads the facts.

## Releases and machines

- **Bootstrap:** `postgres` is an optional peer, not a dependency: a project's lockfile drops it once it pins 0.6.0. `risa install` fetches it into the release's `loops/node_modules`. An older release installs a newer one without it: run the new one's `risa install <same version>` (a failure warns). Then set `hub` or run `risa db migrate`.
- **`hub` in a machine's config** (`"hub": { "url": "postgres://fleet:<password>@<tailnet ip>:5432/fleet" }`) only once every project there pins a release that reads it: an older one rejects the key. `RISA_HUB_URL` serves until then.
- **Risa's ship migrates the hub** (its smoke phase). With no hub there, run `risa db migrate` by hand before machines take the release; `risa ship <version>` resumes a failed step.
- **`risa db migrate [--dry-run]`** applies the pending files; `risa db status` prints the URL (password masked), reachable, the schema and floor, the pending files and the marker's kinds. No hub: exit 1; bad config or usage: 2.

## The cutover

The switch is `fleet-live.json` in the inbox store (`{ v: 1, kinds: [...] }`): a kind it lists lives on the hub (`liveBackend`, from the last fetched copy); else git.

- **`risa db cutover claims [--dry-run]`**: stop every dispatcher first (it names live ones). It refuses, changing nothing, while this machine's dispatcher runs, the hub is down or has pending migrations, or any project's digest pins a release below 0.6.0 (`FIRST_MARKER_RELEASE`), none or a non-version, naming each. Then it imports the store's `fleet-claims.json` (each claim a new fence) and lists `claims` in the marker in one store write; the git file stays.
- **`--back`** exports the hub's claims into `fleet-claims.json` and drops the kind from the marker, in one store write: the undo.
- **`risa db cutover messages [--back] [--dry-run]`**: the same refusals, against the first release that reads messages on the hub (`FIRST_MESSAGES_RELEASE`). It syncs every `<project>.messages.json` record to the hub and lists `messages`; the queue files stay. `--back` writes each project's untaken rows into its queue file, replacing the list. Run it with the outboxes empty.

## Degraded mode

When the hub can't serve (`HubDown`, `HubOld`), a send queues in the outbox, the claim wrappers write nothing and return `{ holder: null, written: false }` (a lost race), and `claimsNow` returns this machine's claims from the last good list's cache. One line, naming the kind, goes to the log per change of the shared state; for 30 s after a `HubDown` calls answer degraded without trying. The cache (`fleet-claims-cache.json`) and the state (`fleet-hub-state.json`) are in `~/.risa`.

## Moving the hub

Stop the dispatchers, `risa db cutover claims --back` and `messages --back`, stand up the new host, point `hub.url` (or `RISA_HUB_URL`) on every machine at it, `risa db migrate`, then both cutovers. Nothing else there needs keeping.
