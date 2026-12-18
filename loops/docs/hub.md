# The fleet hub

One Postgres the machines share. No hub, no marker: all on git.

## The code

- **`hub-db.ts`** alone imports a client (`postgres`, or PGlite for `pglite:<folder>`); no package or a silent server: `HubDown`.
- **Migrations:** `db/migrations/NNN-<name>.sql`, add-only, each in a transaction, advisory-locked; one headed `-- contract: <version>` waits, with every later one, for every project's pin. Below `LOWEST_SCHEMA`: `HubOld`.
- **The bridge:** sync callers use `hub.ts` `hubCall(op, args)` into `hub-ops.ts` `OPS`; `HubDown`, `HubOld` come back by name, a timeout as `HubDown`. Under `node_modules` with no type-stripping hook the child preloads `loops/commands/ts-hook.mjs` (`hubOpsArgs`, RISA-2854).
- **The URL:** `RISA_HUB_URL` (set but empty: no hub), else the machine's `hub.url`.
- **Records** (`hub-records.ts`): digests and machine records are latest-wins `records` rows; answers are numbered `answers` rows. `risa fleet digest drop <project>`, `fleet machines drop <machine>` delete one row; `nothing dropped:` when the kind isn't on the hub, the hub can't serve it, no row, or it's inside its stale limit (45, 60 min). Hub-only kinds (`store/hub-kinds.ts`) skip the marker. Costs: `cost/hub-cost.ts`.
- **Messages** (`outbox.ts`): a send goes to `~/.risa/outbox/<id>.json` (≤ `MAX_QUEUED` a project), drained (unsent: dropped at 7 days); a taken row stays 90 days; `risa message --thread <id>`: its reply chain.
- **Mailboxes**, one set per project and machine: files in `.loops/.messages`, `.messages-to/<name>`, or, once moved (`.on-hub`), hub rows (number, shown, done) the watcher's pickup files; pruned 90 days after done. An older release prunes rows 90 days after taken, open or not, until every project on the hub has moved its pin. `.waiting.json` says who has mail; at 90 s old a hook starts a pickup.
- **Their move** (`mailbox-move.ts`): `risa messages --move [--dry-run]`, once per checkout. Refused, exit 1: no hub, down or old; no inbox store; the watcher, a wait or a session on another release. Moved files: `m<N>.json.moved`. Files left: exit 1, rerun.
- **The watcher** listens on `messages`, `store`: drains the outbox (on a notification, every 60 s), fetches the store on `store.moved`.

## Standing it up

`risa db setup [--dry-run]` readies a hub: login start, tailnet listen, `host fleet fleet 100.64.0.0/10 scram-sha-256` in `pg_hba.conf`, role and database `fleet`. Never installs or `sudo`s. The URL goes to `~/.risa/hub-url` (0600): put it in each machine's `hub.url`, `risa db migrate`, delete the file (after a rotation: its `hub.url`).

Elsewhere: Postgres at boot on the tailnet address, that line (no `trust` one); `createuser --pwprompt fleet`, `createdb --owner fleet fleet`, restart.

## The state tender

One per machine (`fleet/state-tender.ts`, from the watchdog) scans every 5 s, or at most once a second on a session hook's wake file (`fleet/tender-wake.ts`), publishing `tender`, `session`, `account`, `tail` (last 30 turns), `presence` (`fleet/presence-facts.ts`), and every kept `session-record` and `job` (ended too; views `session_records`, `jobs`) to `machine_facts` in one insert, on a change and every 20 s (60 s life). Each connected round it sends new turns (`fleet/turn-publish.ts`, below). `RISA_STATE_TENDER=off` stops it; `risa db state [--json]` reads them.

- **Turns:** a Codex turns file or a transcript (named by the Claude run, `claudeRunOf`), numbered per run from `turns.last`; the cursor moves after a good `turns.append`. Each project folder gets its own attempt; a turns file written in or after the rows' second waits a round (whole-second file systems).
- **Gone:** a gone or unseen Codex turns file is set aside before any hub call, then sent; its draft is cleared after, unless a live Codex session holds the name (its draft step clears it). A failed project scan keeps its sessions; a repo off the config ends them.
- **Drafts:** sent in their own attempt (`draft of …`). A restarted tender knows no draft: a session with no draft file gets one clear (`text: null`); a hub without the drafts table (`HubOld`) counts it done. An unparsable draft file reads as none, logged once.

## Releases and machines

- **Bootstrap:** `risa install` fetches the peer `postgres`; a failed fetch links nothing.
- **`hub.url`:** `postgres://fleet:<password>@<tailnet ip>:5432/fleet`. A session sees the machine config through `risa machine show` (the password masked); a Read or a `cat` of the file is refused.
- **Risa's ship migrates the hub** (`risa db migrate [--dry-run]`); `db status` shows it.

## Records

The fleet brief is a `fleet-brief` record. Hub-backed projects keep skeptic records (`asks/skeptics.ts`) and session requests (briefs in `.loops/.request-briefs`, pruned daily) on the hub. **The skeptic move**, once per machine with work held, after `risa db migrate`: `risa skeptic move` imports the folder (a clash renumbered, `s5 → s<n>`) and renames it `.skeptic.moved`; till then reads refuse, naming it.

## Asks

One queue per project: `asks` rows by project and filing machine. No hub or not moved: files.

- **The store** (`asks-store.ts`): `.on-hub` in the folder: on the hub.
- **The move** (`asks/asks-import.ts`), by hand: `risa asks --move` once per checkout, after `risa db migrate`, home first, its sessions on the release. Refused, exit 1: no hub, down or old; home not moved; claims unreadable. Away, a clash is renumbered. Files stay, unread; tidy deletes sent ones after a day. Rerun: sends strays.
- **The dispatcher** moves nothing: it says once that asks are in files, naming strays.
- **Waits** wake on `asks` notifications (60 s check); on files they poll.

## The cutover

`fleet-live.json` in the inbox store (`{ v: 1, kinds: [...] }`): a kind it lists lives on the hub (`liveBackend`), else git.

- **`risa db cutover claims [--dry-run]`**, dispatchers stopped (refused while one runs, the hub is down or behind, or a pin is below 0.6.0): imports `fleet-claims.json`, lists `claims`. `--back` undoes it, unless a later kind is listed.
- **Messages** are hub only; `risa db clear messages` removes leftover `*.messages.json`.
- **The landing check:** with `claims` listed, `risa land` of a `prd/` branch refuses while another machine's running claim holds it or the hub's down; `--force --by-user` skips it.
- **The re-claim:** each tick re-claims the dispatcher's topics: stop a lane before `risa fleet claims drop`.
- **`digests`, `machines`, `answers`**: one-way; need `claims` listed, every project on `FIRST_RECORDS_RELEASE`. Each imports the store's files (kept until `risa db clear`).
- **`risa db clear <kind> [--dry-run]`**: one store commit removes a listed kind's imported files; refused if the kind isn't listed or a project is below its first release. `db status` counts leftovers.

## The landing queue

With `claims` on the hub, every writer to `main` takes one lock (`landing/land-queue.ts`): `risa land` (`--force` too) and `risa ship`'s merge-back, not a backlog-only push or `--resume` (bar a quarantine commit). Order: a merging head, hot (`risa land --hot --by-user|--by-coordinator`, on first admission), arrival. Leases: 120 s, renewed every `RISA_LAND_QUEUE_POLL` (15 s) by a `hold` child (the ship's too); past `RISA_LAND_QUEUE_CAP` min (30) a renewed head stays, the coordinator told; `risa land --queue` prints it.

## When the hub is down

`HubDown`, or `HubOld` (old schema): a send queues; a decision needing the hub waits; running work carries on; nothing is reconciled. `viaHub` answers down untried 30 s after a `HubDown`.

| Kind               | Down     | Seen      |
| ------------------ | -------- | --------- |
| Claims             | wait     | a line    |
| Messages           | queue    | exit 0    |
| Moved mail, read   | wait     | a line    |
| Asks, reports      | queue    | `q<n>`    |
| Backlog, moved     | queue    | `f<n>`    |
| Digests, machines  | wait     | a line    |
| Answers, ranks     | wait     | a line    |
| Landings           | wait     | a refusal |
| Releases, pins     | wait     | exit 2    |
| Skeptics, requests | wait     | a line    |
| Machine facts      | carry on | none      |

`claimsNow` reads a cache; a record write retries; ranks: git.

**The notice** (`store/hub-outage.ts`): dispatcher ticks and the watchdog probe directly, once per 45 s a machine; two failures in a row raise it, an answer clears it. Kept in `~/.risa/hub-outage.json`; `risa status`, `notices` and the gate say `HUB DOWN since <time>` (unless 15 min unchecked).

**The outage tick** (asks moved) says so once, then tends only its essentials (heartbeat, claims, lanes, jobs, pickup…).

**The queue** (`asks-queue.ts`): on `HubDown` only `risa ask` queues, printing `q<n>` (never reused, 100 at most, kept 7 days), filed once by a tick, `ask --wait q<n>` or the next ask. A `dispatch*` session's question never queues (asked again); its reports do.

## The backlog

A moved project's backlog is hub rows, no history; else git.

- **Switch:** `backlog-on-hub.json` in the store's folder (file hashes): the hub is home. Down: exit 69.
- **`risa backlog to-hub`**, once a project, after `risa db migrate`: copies, compares byte for byte, switches; the files stay, frozen. Refused, exit 1: no hub, down, old; backlog not in the store (`to-store`) or not normal (`doctor`); not an installed release; a digest old or none. `not checked: <machine>`: an older release there reads the frozen copy unnoticed.
- **Frozen:** a changed copy is told once; `doctor` names the commits; apply, `to-hub --refreeze`.
- **The queue:** down, `add`, `note`, `set`, `done`, `claim`, `release` print `queued f<n>` (not `q<n>`); a refusal goes to the backlog session. Others fail in a line. No hub: no queue.
- `path`: `the hub (<project>)`. A topic mark missed in an outage: `risa rm`.

## Dumps and the drill

After 03:00 the hub's tender runs `risa db dump` (`pg_dump -Fc` to `~/.risa/hub-dumps`, 7 kept; hourly that day on a failure), then `risa db drill`. A failure files a `risa report`; `db status` shows `last dump:`, `last drill:`.

`risa db drill` (hub's machine) migrates a scratch `fleet_drill_*`, a line each: `claims`, `messages`, `digests`, `machines`, `answers` (hub rows copied, read back), `facts`, `dump` (the newest restored); a listed kind with no step: `not drilled: <kind>`. Restore: `pg_restore --no-owner -d <url> <file>` into an empty one.

## Reading the hub

A reader (risa-console) logs in as `fleet_read`: read-only, 5 s statements, 8 connections, `select` on `fleet_read` only.

`risa db reader [--dry-run] [--rotate]` (hub's machine, after `risa db migrate`, as the server's owner): the role (generated password), grants, `host <hub URL's db> fleet_read 100.64.0.0/10 scram-sha-256` in `pg_hba.conf` and a reload, the URL in `~/.risa/hub-read-url` (0600). `--rotate`: a new password. Till then `db status` and `db migrate` end `reader: missing (…)`. Elsewhere: that line, a reload, `readerStatements` (`store/hub-reader.ts`).

The views (`db/migrations/`): `007` (`sessions`, `accounts`); `016` (`asks_needs_user`); `console_sends`; `019` (`session_tails`); `021` (`session_turns`, 30 d, each run's last row kept; channel `turns`); `022` (`console_delivery`; channel `console`); `023` (`session_list`, id `<machine>/<project>/<name>`; channel `sessions`); `024` (`session_records`, `jobs`); `027` (`session_drafts`: a Codex session's reply so far, gone once its turn is in `session_turns`; channel `drafts`). `console_sends`, `console_delivery`: `({ project })` reads one store's (`028` index).

**The contract:** columns only grow, at the end; a changed name or type is a new view. The inside of `record`, `fact`, `applied` isn't promised.

## Rotating the password

`risa db rotate [--wait <s>] [--without <machine>]…` (hub's machine, `machines` cut over) gives the hub role a new password, never shown: it stages the URL in `~/.risa/hub-url-next` (0600) and a `hub-next` row, then waits `--wait` s (120) for each machine to stage it (`staged: <machine>`); else `waiting: <machine> (tender on <release>)`, `not rotated`, exit 1. Then the role alters (`rotated: <user> on <n> machines`) and each tender writes `hub.url` (`switched: <machine>`); a call refused for its password tries the staged URL.

- **Tenders** run the autostart job's release, not a pin. A machine that never ran one: set `hub.url` by hand. One on `RISA_HUB_URL` is waited on till it uses `hub.url`.
- **`--without`** retires a machine (one off: rerun when up) till its tender connects; set its `hub.url` from `~/.risa/hub-url-next`.
- **Switch:** a project pinned below this release then fails, its machine degraded up to 30 s.
- **Weaknesses:** while it waits the row (and a dump) holds it; `log_statement` `ddl`+ logs it.

## Moving the hub

`risa db dump`, stop dispatchers, `pg_restore` on the new host, repoint `hub.url`, `risa db reader --rotate`.
