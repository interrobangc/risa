# Testing

The page rewrite-review accepted on 2026-12-22 under the user's delegation (the user has not read it), on the stub of RISA-4782. Every change here is read against it.

**What it is:** testing is tooling validation: deterministic checks, as quick as possible and thorough, their depth and time allowed rising with the risk of the moment.

**Its door** (the only thing other code may import), so far:

- **The kinds `check` and `browser`:** the path of their declaration (folders, slots, commands), which a caller hands to queueing.
- **The durations table:** its file's name and its files' seconds.
- **The check log:** where it is (`checkLogPath`), its text parsed into runs, a failed run's kind and the counts by kind, the topic a run belongs to, and the signals a run gives.
- **Whether a command is a heavy check** (`checkWeight`), from its words and the package scripts they name: tests, lint or formatting on files named one by one are light; a folder of tests, a whole lint or formatting, what can't be told, a type check, a build or the project's own checks are heavy. `risa job` queues a heavy one for a check lease (`loops/commands/queued-job.ts`).
  - **Straight in a session's shell** (`shellRefusal`, RISA-6020): the context watch, and a headless slice's own hook, refuse one, with the line that queues it. There, what can't be told passes: a run on what a variable names, a script file, a heredoc's body.
  - **What the judge asks of the project** (`projectAt`): its scripts, its files, its config's checks, those it calls light (`commands.light`), which are never heavy (one of several commands is known where a line begins with it as typed, the last command with whatever follows it), and those it calls heavy (`commands.heavy`), a script whose words don't tell.
- **A worktree's passing check:** the commit its record names (`checkedCommit`).
- **The usual time of a check,** by mode and branch kind, over its last passing runs; and that arithmetic for other samples.
- **CI as evidence**, loaded when asked, by a function: the client (`ciClient()`: request, list and rerun runs, a commit's runs, find a verdict, its lines, the status lines, the tiers, the exit codes, and an `Io` built from ports), and the requested runs with no verdict yet (`ciOutstanding()`).
- **Blame as evidence** (`ciEvidence()`): whose a failed run's failures are, a failure's message on one line, and a verdict read again for a job that died in setup.
- **The quarantine list** (`ciQuarantine()`): read, its lines, entries dropped.
- **The durations** (`ciDurations()`): the table and the tier map read, a tier's seconds.
- **CI's filing** (`ciFiling()`): the backlog's three calls, the filing of the trunk's failures, which blame is handed, how `ci file` begins its line on a flake that may be the branch's (`MAYBE_OWN`, for a landing's report), and what `backlog ci-file` runs. These four load when asked, as the client does.

**The files of `ci/`** stay there, where the workflow and other projects run them by path, and in the map's `checks` context. They stand in layers (seal's `layers`), each importing only its own files and those before it:

1. **Shape:** what every part knows of a verdict, a failure's key and its mark, the quarantine list, the tiers' data.
2. **Causes:** why a failed job that names no test failed.
3. **The client:** runs requested, waited for and read; the status lines.
4. **Blame:** whose a failure is.
5. **Filing:** what a failure says in the backlog, and the backlog's calls.

Beside them, imported by none (`beside`): what CI runs to write a verdict, the durations and the shards. Landing's (`gates`, `loops/landing/PAGE.md`): the gates, the brake's notice, and `ci/ci.mjs`, the front that puts a command together.

**Run or loaded by path** (seal's `entries`): `lease-results.ts`, what a run recorded for a worktree and a hold's usual seconds, as commands queueing runs; `check-gate.ts`, with `check-gate.sh`, which the check's shell scripts source; `check-times.ts`, the summary `risa check --times` prints; `test-table.ts`, which `loops/check-hook.sh` loads; `worker-share.ts`, the test workers' share of the machine, which `vitest.config.mjs` loads. In `ci/`: `write-verdict.mjs` and `prior-verdict.mjs`, which the workflow runs (another project's, the first too); `test-times.mjs`, which `package.json` runs; `test-shards.mjs`, which `vitest.config.mjs` loads; `ci-lists.mjs`, which the sample project copies; `outstanding.mjs`, which `loops/commands/stack-lib.sh` runs; `wait-check.ts`, which the `ci:` wait condition runs.

## What it must never know

- Whether a result permits a merge: landing decides.
- Who asked or why, or what the change is for.
- What a notice is or how one is told, in blame and filing. Blame tells its caller what it compared and filed (`onCompared`); the caller posts and withdraws. _Mistake: blame wrote, read and withdrew the notice that stops landings on a broken trunk._
- Landing's run log or a branch's topic.
- How the backlog stores an item: CI's filing hands the change over.
- What usage, sessions or landing make of a check's time.
- The backlog's commands, in the client. _Mistake: its `Io` ran three of them, for blame and filing alone._

**Others must never:**

- Parse the check log, or count a line's fields: they build its path at most, and hand its text to the door. _Mistake: the cost report split its lines to learn whether an old one could name flakes._
- Import a file of `ci/` but the gates', or build the client's `Io` themselves. _Mistakes: five files did, and the client itself created notices and wrote landing's run log._
- Read the durations table or the kinds' file by path. _Mistakes: five files imported the kinds' module and two the table's._

## How to abstract here

The CI client's `Io` has two ports, each handed the main checkout: the notice board, and the writer of an event. Landing puts the real ones together (`loops/landing/ci-ports.ts`), for `ci`'s own words, a landing's CI check, a ship and `risa status`. With no board nothing is posted or swept, with no writer nothing is recorded: a script inside CI, and a caller that only reads, hand in neither. A third port would mean the cut is wrong.

What a layer may not know is handed to it by whoever starts the command:

- **To blame**, both required: `file`, which files the trunk's failures and gives back their items (`fileTrunkFailures`), and `onCompared`, told of each comparison (landing's `tellBrakes`). In that order, since a notice names the filed item.
- **To the status lines**: the sweep of a trunk verdict, which says whether it is done; with none, nothing is swept.
- **To filing and the sweep**: the backlog's three calls (`backlogCalls`), joined to the client's `Io`. They are filing's group, no third port of the client.

They are joined in `ci/ci.mjs` (`ciIo`), `loops/landing/ci-check.ts` (`checkIo`) and, for `risa status`, `loops/landing/ci-ports.ts` (`trunkSweep`).

Another area's fact or act is handed in, as a value or a function. A signal is a value: the command `loops/commands/check-signals.ts` reports it. The door has no top-level await: light commands, tests' small copies of `loops/` and the Vitest config's own graph load it.

## Receiving from jobs

The `ci:` wait condition, as a check command: reading a CI run's result is evidence. Arrived: `ci/wait-check.ts`, its reader moved as it was.

## Receiving from queueing

What queueing must never know about a test or a check (`loops/queueing/PAGE.md`, RISA-4798). Each arrives as queueing lets go of it.

Arrived, and moved into this folder by RISA-4929:

- What a run recorded for a worktree, and a hold's usual seconds: reading the result logs is testing's (`lease-results.ts`, rebuilt from the shell's `lease_results` and `lease_usual_to`).
- The declaration of the kinds `check` and `browser` (`lease-kinds.json`), in part: their folders, slots and commands.
- The small-check rule and the durations table it reads (`test-table.ts`), so that a caller of the load gate hands in "small" and "expected".
- A check's own gate: when it asks the load gate, and what it records of the wait (`check-gate.sh`; `check-gate.ts` works out "small" and "expected").
- The test workers' share of the machine (`worker-share.ts`).

## Receiving from backlog

CI's filing: which findings of a CI run become items, which tests are quarantined, and which entries a landing made stale (`ci/backlog-filing.ts`, with `ci/filing.mjs`; moved, RISA-4799). It hands the backlog the change with the quarantine list, and the backlog writes both; `risa backlog ci-file` stays a word, which `loops/commands/backlog-front.ts` runs.

## Not here yet

- **The tiers' data by path:** `loops/check-plan.ts`, `loops/project-check.ts`, `loops/tooling-lint.ts`, `loops/check-budget.ts` and `loops/time-gate.ts` import `ci/tier-data.mjs` past the door. They are Risa's checks and the third sub-round's code.
- **The quarantine list by path:** `loops/project-check.ts` (Risa's checks), and the tests' side, `loops/test-support/quarantine-run.ts` and `loops/test-support/test-quarantine.mjs`.
- **A browser run's result:** `lease-results.ts` reads it from landing's run log, where alone it is written, from a mark of the log's size on: no name of landing's door gives that.
- The rest of the kinds' declaration: their waiting times and usual holds (`loops/lease.sh`).
- The CI gates and the trunk brake's notice are landing's, at their paths (`loops/landing/PAGE.md`, `entries` in its `seal.json`). The notice's file needs of blame a failure's key, its label, whether it is a brake, and one question: did this verdict run it and pass it (`passedIn`).
- Selection, the run guard, the hook and tooling steps, the browser runner, `check-budget.ts`: the third sub-round.
- The context map, and Risa's own checks: their home is not decided.

## Imports

Testing imports only the base (config, shared), queueing's door and, for the door's CI half, the files of `ci/` the seal names. Other code imports only its door, or runs the entries by path. `pnpm contexts` fails on either, by `seal.json` in this folder.

## Formats that must not change

- Every path under `ci/`, which other projects and workflows run, and `package.json`'s exports.
- `ci`'s words and exit codes, the workflow `CI`, the artifact `verdict` and its `verdict.json`, the `ci/<tier>/<branch>` refs.
- `.loops/.check-times.log`, `.check-last.log`, the tier and quarantine files, `ci/test-times.json`.
- `RISA_CI`, `RISA_CI_REPORT`, `RISA_CHECK_STATE`, `RISA_CHECK_COUNTS`, `RISA_CHECK_LOG`, `RISA_WORKERS_DIR` and its registry.

## What keeps this page true

`page.test.mjs`, on what `seal.json` lists: the door's names, that it loads with `require()`, the entries, the imports, and what no module here may name (a module of asks, landing, sessions or commands, the run log, a backlog file); and that no other code imports the check log's reader or splits a line of the log; and in `ci/`, over the import graph: the layers' order, every file in a layer or named beside, the client's one door, and the words the client, blame and filing may not say.
