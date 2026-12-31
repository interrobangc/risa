# Queueing

The page accepted by rewrite-review on 2026-12-22 under the user's delegation (RISA-4798). Every change here is read against it.

**What it is:** queueing gives each taker its turn at a limited resource the caller declares, and knows nothing of what is done in the turn. It keeps who holds, who waits and in what order, and takes a turn back from a dead holder.

**Its door** (the only thing other code or projects may use):

- **Leases:** take, release and give; wait, for a worktree's turn to end; and, there now:
  - `listLeases`: everyone on the machine who holds, joined or waits, as records, each alive or not; `leaseLine` says one in a line, `holderLines` each kind's count and holders, as `lease holders` prints them;
  - `dropStale`: frees a dead holder's lease; `letGo`: a caller's own. Either hands it to a live joiner first.
- **The landing line:** `enter`, `hold`, `place`, `commit`, `keepPlace`, `leave` and `list`, which answer where a landing stands or throw `QueueDown` (the store can't be reached) or `QueueRefused`; and what its callers need beside them:
  - `lineOps`: the hub's operations on the line, for the store to serve; `fileCall`: the same over one file, for tests;
  - `holderName`: how an entry's holder is named in a message; `pollMs`: the time between two looks at the line;
  - `LINE_LEASE_MS`: how long a place lasts unrenewed.
- **The load gate:** is the machine too busy to start more work. The caller hands in whether its work is small and the seconds it is expected to take:
  - `readLoadGate`: the reading; `sayGate` says it in a line for people, with the caller's words for what waits, `gateLine` in one for scripts, which ends with the leases' folder;
  - `loops/queueing/load-gate.sh`, the same for shell scripts, which source it: `load_gate` prints the reading, `load_gate_wait` waits for it, `load_ceiling_wait` only over the ceiling, a load so high that nothing starts. A caller whose work may be small names in `load_gate_module` a module of its own that says so.
- **The lease commands,** the same door for other processes: `risa lease` and `loops/lease.sh`, whose path, words and `lease <N> <dir>` line projects rely on.
- **Exit 75** on a refused turn, and on nothing else.
- **The env contract,** below.

## What it must never know

Each rule prevents a mistake already made once.

- What a test, a suite or a check costs or is: the caller hands in "expected" and "small". _Mistake: the gate called a check with no test files small though it still ran lint and types (RISA-2762)._
- Another domain's result logs. _Mistakes: a typecheck with no time in the check log made every wait behind it unknown (RISA-4218); `lease wait` printed an older browser run's result (RISA-2000)._
- What a kind is for: no `kind == check` in the core; per-kind numbers are declared by the kind's owner.
- Who is told when the line changes; which project is which (fleet's).

**Others must never:** read queue files. _Mistakes: machine-busy missed slots 4 and 5 (RISA-1873); `bye` kept its own copy of the liveness rule (RISA-1558)._

## How to abstract here

Leases and the landing line are two declarations on one core. A declaration says:

- who may have a turn now, given the holders;
- the key the waiters are ordered by;
- how a holder is known to be alive;
- where the state is kept: leases in folders on disk, the line in the hub;
- whether a place can still be lost until it is committed;
- what happens at the time limit: refuse, or go ahead.

When a builder feels the urge to teach the core about a new resource, that's the signal to add to its declaration instead.

## Extension points

By the patterns in `docs/extension-patterns.md`:

- **Data file:** a kind of lease is declared in a file its owner keeps, which the lease command names to queueing: slots, extra slots and when they open, waiting time, hold expected of a take that says none, old folder and folder override. An undeclared kind has 1 slot and waits up to 1200 s.
- **Command hooks:** a kind may name commands of its owner's, each a module beside the declaration and its first arguments. Queueing runs them and passes on their words and exit:
  - `mark`: prints the point a run's results start from, a whole number;
  - `results`, given `--worktree W` and `--since <mark>` or `--last`: prints what the worktree's runs recorded; exit 0 for recorded, 1 with its words for recorded and failed, 3 for nothing recorded; any other end is the command's own failure, said as that;
  - `usual`, given labels: prints a line for each, a hold's usual seconds or nothing.
- **Handed in by landing:** the project, whether the line is live, how to call the store, the kinds of entry, who may ask for a hot place, and the writer of the note, which runs in the line's own hub transaction, so no note is lost.

## Env contract

These names stay as they are: projects, CI and scripts set them.

- **Any lease:** `RISA_LEASES` (`off` takes nothing), `RISA_LEASE_ROOT`, `RISA_LEASE_POLL`, `RISA_LEASE_REESTIMATE`, `RISA_LEASE_KILL_WAIT`.
- **One kind:** `RISA_<KIND>_SLOTS`, `RISA_<KIND>_SHORT_SLOTS`, `RISA_<KIND>_WAIT`, `RISA_<KIND>_POLL` and `RISA_<KIND>_EXPECT`, which beat its declaration; and those only one kind has, which its declaration names: `RISA_CHECK_SLOTS_MAX`, `RISA_BROWSER_LEASES`, `RISA_BROWSER_OLD_LEASES`.
- **A quiet run:** `RISA_LEASE_QUIET_LOAD`, `RISA_LEASE_QUIET_NEAR`, `RISA_LEASE_QUIET_MAX`, `RISA_LEASE_QUIET_LOOK`, `RISA_LEASE_QUIET_RUN`.
- **Handed to the command that has the turn:** `RISA_LEASE_HELD`, `RISA_LEASE_QUEUED`, `RISA_FREE_CORES`, `RISA_LEASE_RUN` (the pid of the `lease run` it is under), and in a quiet run `RISA_QUIET` and `RISA_QUIET_LOAD`.
- **The load gate:** `RISA_LOAD_GATE`, `RISA_LOAD_BUSY`, `RISA_LOAD_LANE`, `RISA_LOAD_WAIT`, `RISA_LOAD_POLL`, `RISA_LOAD_TREND`.
- **The landing line:** `RISA_LAND_QUEUE_CAP`, `RISA_LAND_QUEUE_KEEP`, `RISA_LAND_QUEUE_POLL`.
- **Tests only:** `RISA_LEASE_LOAD`, `RISA_LEASE_LOAD_FILE`, `RISA_LEASE_CORES`, `RISA_LEASE_TEST_PAUSE`, `RISA_LOAD_FILE`, `RISA_LAND_QUEUE_FILE`.
- **Read by `loops/lease.sh` alone:** `RISA_LEASE_PRIORITY`, `RISA_LEASE_EXPECT`, `RISA_LEASE_NO_TESTS`, `RISA_LEASE_SHORT` and `RISA_LEASE_PASS`, which it turns into what the core is told, as "first", "small" and "expected"; no module here names them. And `RISA_CHECK_STATE`, from which it works out the file a waiter beats to. The core knows only a file.

## Kept on purpose

- Leases are the machine's, one queue across its projects (the user, 2026-12-29, RISA-5771): in `~/.risa/leases`, beside the machine config (`loops/shared/lease-root.ts`), or in the checkout's `.loops/.lease` with no machine config (`RISA_MACHINE_CONFIG` empty: tests). A record names its project's main checkout, since two projects can each have a worktree of one name; a reader who asks for its own worktree's leases leaves out those with another `project`.
- A lease's files keep their format, folder names, mutex names and 30 s rule: a worktree on an older release shares them, and Caretook writes one by hand.
- The load has a say in a lease in two places, whatever the kind: a hold is taken to last longer while the machine is loaded, and a take whose caller calls it a load run leaves a slot to the others. Neither asks what the work is.
- Node runs only while a take waits, or for one short act, never while a command runs: a waiting Node holds 40 to 70 MB.

## Not queueing's

- Stack slots: build's.
- The slice budget: scheduling's.
- The load reading itself: the shared helpers'.
- The check log, the small-check rule, the test workers' share and a check's own gate: testing's.
- The line's command, the note's words and who gets it: landing's.

## Modules

- `door.ts`: the names others may use.
- `core.ts`: order, who is ahead, dropping the dead, giving a turn back, the wait.
- `kinds.ts`: a kind's declaration read: its folders, slots, poll and usual hold. `owner-command.ts`: a command it names, run.
- `lease-files.ts`: a lease's record on disk, its mutexes and the liveness rule, one `ps` for all it asks of. `leases.ts`: the one reader of who holds and waits, dropping and letting go.
- `lease-marks.ts`: what a process writes of itself, and the marks of those with no lease. `lease-take.ts`: a take: its place in the queue, its wait and its claim. `lease-admit.ts`: which slots are open to it. `quiet.ts`: a quiet run's wait for its machine.
- `lease-queue.ts`: the order of the waiters for a lease, on the core.
- `estimate.ts`: what a waiter waits behind, and for how long.
- `wait-for.ts`: `lease wait`, until a worktree's turn has ended.
- `holder-lines.ts`: the lines of `lease holders`.
- `lease.ts`: the lease commands' process, which `loops/lease.sh` starts and the door never imports.
- `load-gate.ts`: the load gate's decision and words. `load-reading.ts`: its process, for `load-gate.sh`, which holds the wait: its poll starts no Node (RISA-4594).
- The landing line: `line.ts` (its rules), `line-wait.ts` (joining, holding, committing), `line-hub.ts` (the hub's operations), `line-file.ts` (the same over one file, for tests).

`loops/lease.sh` and `loops/lease-run.sh` are testing's thin faces of `lease.ts`: they read the arguments and the caller's environment, hold the lease while a command runs and let go of it. They start `lease.ts` and decide nothing of whose turn it is.

## Imports

Queueing imports only the base: the shared helpers, and of the store the one module `loops/store/hub-db.ts`. Other code imports only its door.

## What keeps this page true

`seal.json` and `page.test.mjs` in this folder:

- **The door's names:** it exports only the listed ones.
- **The imports:** none but the base, and none past the door.
- **The words:** no module names a kind as a value, a result log or its variable, a setting that says what a check costs, or who is told.
- **The entries:** `lease.ts` and `load-reading.ts` alone run as processes, and the door imports neither.
