# The fleet hub

One Postgres the fleet's machines share for state git carries badly: the claims (fleet-state, RISA-1325) and the messages (fleet-state-2, RISA-1329); asks and the backlog later (`plans/fleet-state-prd.md`, _The whole design_). Until the backlog moves, it holds only state that can be rebuilt or lost briefly. With no hub and no marker, every path runs on git as before.

## The code

- **`loops/hub-db.mjs`** is the only module that imports a database client: `postgres` for a `postgres://` URL, PGlite (dev, tests) for `pglite:<folder>`, both lazily inside `connect`, so a release with no `node_modules` loads everything. A missing package or a server with no answer is `HubDown`, naming the install command and folder. `listen(channel, onNotify, onListen)` returns a stop function; `postgres` reconnects and calls `onListen` each time, PGlite once, and a PGlite folder carries no notification between processes (a wake-up test shares one).
- **Migrations** are `db/migrations/NNN-<name>.sql`, add-only, each in its own transaction under an advisory lock. One whose first line is `-- contract: <version>` is refused, with every later one, while a project's digest pins a lower release. `LOWEST_SCHEMA` is what a release needs; below it is `HubOld`.
- **The bridge:** sync callers use `loops/hub.mjs` `hubCall(op, args)`, one child (`loops/hub-ops.mjs`) per call; the operations, async `(db, args)`, live in its `OPS` table. `HubDown` and `HubOld` come back by name; a call past its timeout is `HubDown`. Fences only rise: a claim's `fence` is new each time its holder changes.
- **The URL:** `RISA_HUB_URL` (set but empty: no hub), else the machine config's `hub.url`.
- **Messages** (`loops/outbox.mjs`): with `messages` on the hub, a store-routed send puts its record in `~/.risa/outbox/<id>.json` and drains: one `messages.sync` of every entry, an entry removed once the receiver has taken it, one unsent past 7 days dropped with a log line. Hub down: the send says the message is queued and exits 0. The id is the outbox file's name, the row's key and the mailbox's `storeId`.
- **The watcher** reads the marker each loop. On the hub it holds one listening connection and picks up (`messages.untaken`, then `messages.taken` for what it copied) and drains the outbox when a notification names its project, on each new listen and every 60 s; it checks the store head every 30 s; a failed connection backs off to 60 s.
- **Tests** run on PGlite; CI sets `RISA_TEST_PG_URL` for the races on real Postgres.

## Standing it up

On the machine that hosts it, by hand:

1. Install Postgres and start it at login (`brew services start postgresql@17`).
2. Listen on the tailnet address only: `listen_addresses = '<tailnet ip>'` in `postgresql.conf`.
3. Password login from the tailnet only: in `pg_hba.conf`, `host fleet fleet 100.64.0.0/10 scram-sha-256`, no `trust` line for it.
4. The role and the database: `createuser --pwprompt fleet`, `createdb --owner fleet fleet`. Restart Postgres.

## Releases and machines

- **Bootstrap:** `postgres` is an optional peer, not a dependency: a project's lockfile drops it once it pins 0.6.0. `risa install` fetches it into the release's `loops/node_modules`, its `package.json` and lockfile untouched. An older release installs a newer one without it: run the new one's `risa install <same version>` (a failure warns). Then set `hub` or run `risa db migrate`.
- **`hub` in a machine's config** (`"hub": { "url": "postgres://fleet:<password>@<tailnet ip>:5432/fleet" }`) only once every project on that machine pins a release that reads it: an older one rejects the unknown key and stops. `RISA_HUB_URL` serves until then.
- **Risa's ship migrates the hub** from the shipping machine (its smoke phase). With no hub there, run `risa db migrate` by hand before machines take the release; a failed step resumes with `risa ship <version>`.
- **`risa db migrate [--dry-run]`** applies the pending files; `risa db status` prints the URL (password masked), reachable, the schema, the lowest needed, the pending files, and the kinds the marker puts on the hub. No hub: exit 1; a bad config or usage: 2.

## The cutover

The switch is `fleet-live.json` in the inbox store (`{ v: 1, kinds: [...] }`): a kind it lists lives on the hub (`liveBackend`, read from the last fetched copy); absent or not listed is git.

- **`risa db cutover claims [--dry-run]`**: stop every machine's dispatcher first (it names those with a live record). It refuses, changing nothing, while this machine's dispatcher runs, while the hub is down or has pending migrations, or while any project's digest pins a release below 0.6.0 (`FIRST_MARKER_RELEASE`), none, or one that isn't a version, naming each. Then it imports the store's `fleet-claims.json` (each claim a new fence) and lists `claims` in the marker in one store write; the git file stays as it was. The orchestrator checks 0.6.0 against the release that actually ships.
- **`--back`** exports the hub's claims into `fleet-claims.json` and drops the kind from the marker, in one store write: the undo.
- **`risa db cutover messages [--back] [--dry-run]`**: the same refusals, against the first release that reads messages on the hub (`FIRST_MESSAGES_RELEASE`). It syncs every `<project>.messages.json` record to the hub and lists `messages`; the queue files stay. `--back` writes each project's untaken rows into its queue file, replacing the list. Run it with the outboxes empty: git never drains one.

## Degraded mode

When the hub can't serve (`HubDown`, `HubOld`), a send queues in the outbox and the claim wrappers write nothing and return `{ holder: null, written: false }`, a lost race's answer, and `claimsNow` returns this machine's own claims from the cache of the last good list. One line, naming the kind, goes to the log per change of state, the state shared by both kinds; for 30 s after a `HubDown` calls answer degraded without trying. The cache (`fleet-claims-cache.json`) and the state (`fleet-hub-state.json`) are in `~/.risa`.

## Moving the hub

Stop the dispatchers, `risa db cutover claims --back` and `messages --back`, stand up the new host, point `hub.url` (or `RISA_HUB_URL`) on every machine at it, `risa db migrate`, then both cutovers. Nothing else on the old hub needs keeping.
