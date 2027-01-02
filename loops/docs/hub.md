# The fleet hub

One Postgres the machines share. A private store needs one: with none set, no claim is written, so nothing starts, and a tick names `hub.url`.

## The code

- **`hub-db.ts`** alone imports a client (`postgres`; PGlite for `pglite:<folder>`); no package or a silent server: `HubDown`.
- **Migrations:** `db/migrations/NNN-<name>.sql`, add-only, each in a transaction, advisory-locked; one headed `-- contract: <version>` and all after wait for every project's pin. Below `LOWEST_SCHEMA`: `HubOld`.
- **The bridge:** sync callers use `hub.ts` `hubCall(op, args)` into `hub-ops.ts` `OPS`; `HubDown`, `HubOld` come back by name, a timeout as `HubDown`. Under `node_modules` without type stripping its child preloads `ts-hook.mjs` (`hubOpsArgs`).
- **The URL:** `RISA_HUB_URL` (empty: no hub), else the machine's `hub.url`.
- **Records** (`hub-records.ts`): digests, machine records: latest-wins `records` rows; answers: numbered `answers` rows. `risa fleet digest drop <project>`, `fleet machines drop <machine>` delete a row, else `nothing dropped:` (unserved, none, or inside its stale limit: 45, 60 min). Kinds: `store/hub-kinds.ts`; costs: `usage/hub-cost.ts`.
- **Messages** (`messaging/`): a send: `~/.risa/outbox/<id>.json` (≤ `MAX_QUEUED` a project), drained (unsent: dropped at 7 days); a taken row stays 90 days; `risa message --thread <id>`: the reply chain.
- **Mailboxes**, per project and machine: files in `.loops/.messages`, `.messages-to/<name>`; once moved (`.on-hub`), hub rows (number, shown, done) the watcher picks up into files; pruned 90 days after done. Tests move one with `test-support/hub-mailbox-fixture.ts`; a case left on files says `// file form`. `.waiting.json` says who has mail; at 90 s a hook starts a pickup.
- **Their move**: `risa messages --move [--dry-run]`, once per checkout; moved files: `m<N>.json.moved`; files left: exit 1, rerun. Refused, exit 1: no hub, down or old; no inbox store; the watcher, a wait or a session on another release.
- **The watcher** listens on `messages` (drains the outbox; also every 60 s), `store` (fetches on `store.moved`).

## Standing it up

`risa db setup [--dry-run]` readies a hub (never installs or `sudo`s): login start, tailnet listen, `host fleet fleet 100.64.0.0/10 scram-sha-256` in `pg_hba.conf`, role and database `fleet`. The URL goes to `~/.risa/hub-url` (0600): put it in each `hub.url`, `risa db migrate`, delete the file (after a rotation: its `hub.url`). Elsewhere: Postgres at boot on the tailnet address, that line (no `trust` one); `createuser --pwprompt fleet`, `createdb --owner fleet fleet`, restart.

## The state tender

One per machine (`commands/state-tender.ts`, the front of `fleet/state-tender.ts`, from the watchdog) scans every 5 s, or ≤ 1/s on a session hook's wake file (`fleet/tender-wake.ts`), publishing `tender`, `session`, `account`, `tail` (30 turns), `presence`, every kept `session-record` and `job`, each checkout's `dispatcher` (its releases: pin, worktrees' pins, link, what runs) to `machine_facts` in one insert, on a change and every 20 s (60 s life), and new turns each connected round (`messaging/`). `RISA_STATE_TENDER=off`: none; `risa db state [--json]` reads them.

- **Turns:** a Codex turns file or a transcript (named by its program's run, `loops/providers/transcripts.ts`), numbered per run; those `turns.stored` lacks are sent; the cursor moves after a good `turns.append`; one attempt per project folder; a file written in or after the rows' second waits a round. Later files of a thread wait for one that fails; after 10 minutes they don't, and its project gets a report a day.
- **Gone:** a gone or unseen Codex turns file is set aside before any hub call, then sent, its draft cleared unless a live Codex session holds the name. A failed project scan keeps its sessions; a repo off the config ends them.
- **Drafts:** sent in their own attempt (`draft of …`); a restarted tender clears once (`text: null`) each session with no draft file (`HubOld`: done); an unparsable draft file reads as none, logged once.

## Releases and machines

- **Bootstrap:** `risa install` fetches the peer `postgres` (failed: links nothing).
- **`hub.url`:** `postgres://fleet:<password>@<tailnet ip>:5432/fleet`. Sessions read it by `risa machine show` (password masked), never a Read or `cat`.
- **`risa ship` migrates the hub** (`risa db migrate [--dry-run]`); `db status` shows it.

## Records

The fleet brief is a `fleet-brief` record; an area's open lead an `area-lead` one (`<project>/<area>`), there until it is closed. Hub-backed projects keep skeptic records (`review/record-store.ts`), session requests (briefs in `.loops/.request-briefs`, pruned daily) on the hub. **The skeptic move** (once per machine with work held, after `risa db migrate`): `risa skeptic move` imports the folder (clashes renumbered), renames it `.skeptic.moved`; till then reads refuse.

## Asks

One queue per project: `asks` rows by project and filing machine once moved (`.on-hub` in the folder, `asks-store.ts`); else files.

- **The move** (`attention/asks-import.ts`): `risa asks --move` once per checkout, after `risa db migrate`, the chores' machine (`risa lead`) first, its sessions on the release; files stay unread (tidy deletes sent ones after a day); a rerun sends strays. Once the project's are there, another checkout's old files go to `.asks/aside`, unsent (refused while a question is open); one with none is marked by itself. Refused, exit 1: no hub, down or old; lead not moved; store unreadable.
- The dispatcher moves nothing: it says once asks are in files, naming strays. Waits wake on `asks` notifications (60 s check); on files they poll.

## The claims and the seats

- **The landing check:** `risa land` of a `prd/` branch refuses while another machine's claim holds it or the hub's down (`--force --by-user` skips).
- **The re-claim:** each tick re-claims its topics: stop a lane before `fleet claims drop`. An empty standing lane at rest (clean, nothing unlanded) gives its claim up by itself, its folder kept.
- **The seats:** `coordinator`, `tender`, `backlog`, `dispatcher` (the once-per-project chores), one machine each (`risa seats`), free 10 min after its last beat, or 5 after its session can't work. A replaced session's acts are refused and it is closed. `risa seats retire <role>` frees one.
- **The leases:** table `leads`, the `dispatcher` seat's machine per project, and `inbox` (`risa lead [take inbox]`).

## Clearing the old files

Claims, messages, digests, machine records and answers are only on the hub. Files an older release left in the inbox store, and its marker `fleet-live.json`, are read by nothing; `db status` counts them.

**`risa db clear <kind> [--dry-run]`** (`marker` too) removes a kind's in one store commit. Refused, exit 1: the hub down or old; no digest or machine on it; a project's pin or running release (the lead's, or any machine's `dispatcher` fact), or a machine's tender, below the first hub-only release (`FIRST_HUB_ONLY_RELEASE`), or unread; a configured project with no digest. What `marker`'s can't see (a branch with no worktree, resumed later) it prints to check by hand: `--dry-run` first. Undo: revert its store commit.

## The landing queue

With a private store, every writer to `main` takes one lock (`queueing/line.ts`): `risa land` (`--force` too), a whole `risa ship`; no backlog-only push or `--resume` (bar a quarantine commit). Order: a merging head, hot (`risa land --hot --by-user|--by-coordinator`, on first admission), arrival. Leases: 120 s, renewed every `RISA_LAND_QUEUE_POLL` (15 s) by a `hold` child; a renewed head past `RISA_LAND_QUEUE_CAP` min (30) stays, the coordinator told. `risa land --queue` prints it.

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

After 03:00 the hub's tender runs `risa db dump` (`pg_dump -Fc` to `~/.risa/hub-dumps`, 7 kept, waiting messages' pictures and agents' sent files left out; failed: hourly that day), then `db drill`; a failure files a `risa report`. `db status`: `last dump:`, `last drill:`.

`risa db drill` (hub's machine) migrates a scratch `fleet_drill_*`, one line each: `claims`, `messages`, `digests`, `machines`, `answers` (rows copied, read back), `facts`, `dump` (the newest restored); else `not drilled: <kind>`. Restore: `pg_restore --no-owner -d <url> <file>` into an empty one.

## Reading the hub

A reader (risa-console) logs in as `fleet_read`: `select` on its schema only, 5 s statements, 8 connections. `risa db reader [--dry-run] [--rotate]` (hub's machine, after `risa db migrate`, as the server's owner): the role, its password, grants, `pg_hba.conf` line, a reload, the URL in `~/.risa/hub-read-url` (0600). Till then `db status`, `db migrate` end `reader: missing (…)`. Elsewhere: `readerStatements` (`store/hub-reader.ts`), the line, a reload.

Views: `sessions`, `accounts`; `asks_needs_user`; `session_tails`; `session_turns` (30 d; channel `turns`); `console_delivery` (channel `console`); `session_list` (channel `sessions`); `session_records`, `jobs`; `session_drafts` (Codex; channel `drafts`); `asks_open` (unranked; `verdict`, `show_at`: show one judged `now`, or unjudged past `show_at`), `asks_ranked` (push by the `home` row; how: `types/hub-read.d.mts`), `reports_held` (filter `machine`); `run_turns`, `run_logs` (phone chat's; channel `run_turns`; when to read which: `RunTurnRow`, `types/hub-read`); `sent_files` (files agents sent the user, 30 d, copies 14 d; channel `run_turns`), `sent_file_bytes` (no reader function: by id, in pieces; how: `SentFileRow`, `SentFileBytesRow`); `provider_usage` (each account's limits; the burn rate is worked out there alone), `provider_usage_history` (90 d); `away_mode` (at most one row; channel `away`); `phone_notices` (pings, alarms, usage warnings to send: `PhoneNoticeRow`). Those, `console_sends`, `_delivery`: `({ project })`. Before a push: `risa --no-pin fleet push`.

**The contract:** columns only grow, at the end; a changed name or type is a new view; the inside of `record`, `fact`, `applied` isn't promised.

## Rotating the password

`risa db rotate [--wait <s>] [--without <machine>]…` (hub's machine): a new password, never shown, staged in `~/.risa/hub-url-next` (0600) and a `hub-next` row; it waits `--wait` s (120) for each tender to stage it, else `waiting: <machine> (tender on <release>)`, `not rotated`, exit 1. Then the role alters, each tender writes `hub.url`; a call refused for its password tries the staged URL. Tenders run the autostart job's release (none ever: set `hub.url` by hand; one on `RISA_HUB_URL` is waited on). `--without` retires a machine once (rerun when up; its `hub.url` from `hub-url-next`). A project pinned below this release then fails (its machine degraded ≤ 30 s). Weak spots: the waiting row (and a dump) holds it; `log_statement` `ddl`+ logs it.

## Moving the hub

`risa db dump`, stop dispatchers, `pg_restore` on the new host, repoint `hub.url`, `db reader --rotate`.
