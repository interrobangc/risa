# Usage

The page rewrite-review accepted on 2026-12-22 under the user's delegation (the user has not read it). Every change here is read against it.

**What it is:** usage keeps what agents used and what it cost: each session's reading against its account's limits, the tokens a session spent and their price, a ledger of that by topic and project, and reports from it. It measures and tells; it decides nothing.

**Its door** (the only thing other code may use):

- **Readings:** write one for a session (the status line's words), read a folder's, the folder of a main checkout, every folder of this machine (`usageFolders`), each account's merged reading given the folders and the accounts' keys, how stale one may be, the word and the status line for a reading. A stall: marked, cleared, and whether it still holds. One of a single model's own limit holds its session and never its account, and is kept in its file under `modelStall`, where an older release doesn't read it as the account's. Whether a given model's own limit is spent on an account, and until when (`modelLimit`).
- **Every account's limits on the hub:** the last figure of each limit of every account a reading names, a program's own too, however old (`lastLimits`), with what a program said when asked (`nextAsked`); each limit's window length (`LIMIT_MINUTES`); the hub operation that keeps them (for the store to serve). Who gathers them, asks a program and puts them is a front's (`loops/commands/provider-usage-scan.ts`), run by the state tender.
- **The limit notice:** what to tell when an account nears a limit and under which key, given the filer and the hub's put.
- **Prices:** a model's token prices, a row's weighted tokens, and the model ids with no price.
- **Collect:** a topic's token rows from what providers reads, given by the caller whether a name is a topic and the role a first prompt opens with.
- **The ledger:** its hub operations (for the store to serve), the put of rows, the reads by topic and project, the standing sweep given the run log's path and writer.
- **Reports:** the figures and lines of `risa usage` and `risa cost`. The lanes' report (`risa cost --lanes`) is handed the lanes that are open and each lane's commits not landed: it knows no worktree and no session. The words, their flags and exits are two fronts' (`loops/commands/usage-front.ts`, `cost-front.ts`), which hand in the landings, the backlog's items, topic kinds, the churn and which line is a hotfix's.

**Its modules:** `limits.ts` and `limits-text.ts` (a reading, and its words), `accounts.ts` (the readings by account), `usage-notice.ts`, `token-price.ts`, `lane-hours.ts` (working hours, for the items' report), `lane-report.ts` (what each lane built and its idle time), `rows.ts` and `collect.ts` (token rows), `hub-cost.ts` and `ledger.ts` (the ledger), `hub-provider-usage.ts` (every account's limits), `cost-standing.ts` (the standing sweep), `cost-items.ts` and `cost-report.ts` (the reports).

**Run by path:** `token-price.ts`, a one-off reading (seal's `entries`). `loops/cost/usage.mjs` (`statusline`, `stop-failure`, `status`) is a thin entry that starts a front: launched sessions' settings name that path, so it stays.

## What it must never know

- How a program writes its usage, or in which file: providers reads it and hands over a reading.
- What happens when a limit is near: drain plans, drain lines, the pick, a resume. Scheduling and dispatch decide.
- A session's record or how its pid is found. _Mistake: the reading's writer read sessions' record and heartbeat for the pid._ The front that runs as the hook hands it in.
- How an ask is stored or the notice delivered. _Mistake: a time span's words were imported from asks._
- A check log's or a run log's format, a landing's refusal causes, a skeptic's records. _Mistake: the cost report read the run log and the check log itself; its front does now._ The owner hands in parsed runs, or that report waits.
- How the backlog stores items: it is handed items and topics.

**Others must never:**

- Build `.loops/.usage` by hand or merge readings themselves. _Mistakes: dispatch and fleet each built the folder and merged per account, until `accounts.ts`._
- Parse a reading file or the ledger's rows.

## How to abstract here

Another area's fact is handed in: a session's pid, the topic and role of a session, whether a line is a hotfix's, topic kinds, churn figures, the run log's path and writer, the folders to read. Usage imports providers' door for what a program reports and nothing above it. No module here exits the process, or reads the process-wide config as it loads.

## Not here yet

Each stays in `loops/cost/`, imports only the door, and waits:

- `risa metrics`: `metrics.ts`, `cost-churn.ts` and `ceilings.ts`. Testing's door now parses the check log for them and gives a check's usual time (RISA-4929); a slice's and a landing's stay in `metrics.ts` with the run log.
- `metrics.ts`'s run-log parsing and land denials: landing's round. `escapes.ts` comes with metrics.
- `skeptic-rates.ts`: review's round.
- The drain plan, lines and decision (`loops/scheduling/drain-rules.ts`, `drain-facts.ts`), the notice's tell (the watchdog), a slice rerun's weighted sum: scheduling's, dispatch's and sessions'; they take the door.
- The `session-claude` event, which the standing sweep reads: sessions' and landing's rounds.

## Imports

Usage imports only the base (config, shared, and of the store the modules the seal names) and providers' door. Other code imports only its door. `pnpm contexts` fails on either, by `seal.json` in this folder.

## Formats that must not change

- `.loops/.usage/<session>.json`, read across repos on one machine, and `RISA_USAGE_DIR` and `RISA_USAGE_STALE_MIN`.
- `loops/cost/usage.mjs` and its three words.
- The table `cost_rows`, the operations `cost.put`, `cost.rows`, `cost.topics` and `cost.projects`, and the upsert by message id.
- The tables `provider_limits` (one row a machine, account and limit) and `provider_usage` (one a changed figure, 90 days), the limits' names (`five_hour`, `weekly`, `weekly:fable`), the operation `provider_usage.put`, and the views `fleet_read.provider_usage`, the one place the burn rate is worked out, and `provider_usage_history`.
- The hub record kind `usage-notice`, its key `<account>:<window>:<resetsAt>:<line>` (an older release's has no line, and counts as the lowest), and the machine config's `usage.notice`.
- `risa usage [--json]`, `risa cost` and its flags, `risa metrics [escapes] [--json] [--since]`, and the usage inside `risa account status`.
- `.loops/.cost/<topic>.json`, `.loops/.cost-sweep.json` and its lock.

## What keeps this page true

`page.test.mjs`, on what `seal.json` lists: the door's names, that it loads with `require()`, the entries, the imports, and the words no module here may name (a session's record, an ask's or a landing's module, a check log, a run log).
