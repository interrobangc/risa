# Landing

The page rewrite-review accepted on 2026-12-23 under the user's delegation (the user has not read it; RISA-5042). Every change here is read against it.

**What it is:** landing takes finished work to a target (dev, staging, main, a release), asking queueing for its turn and testing and review for what that target's risk requires, and answers go or fail to whoever handed it the work. It owns every "may this merge" decision. It keeps the record of what landed, when and why not, cuts a release from the trunk, and says both as values to whoever asks.

## Its door

The only thing other code may use; `seal.json` lists its names.

- **The run log:** append an event (`appendEvent`), read them (`readRunLog`), where it is (`runLogPath`), a branch's topic (`topicOfBranch`), which outcomes of a rotation left the session as it was (`noRotation`, read by dispatch), its last attempt: landed or not, the step, the cause, the why (`lastAttempt`); what a review's job came to, from its exit and the log's `codex` event: clean, findings with their count, head and PR, off, waiting or failed (`reviewOf` on events, `reviewOutcome` on the log). One log: another area's event keeps its own kind and fields.
- **The journal** of a landing's steps: `journalOf`, which throws `JournalDown` when the hub can't say; the live landings' processes (`landingPids`), its folder (`landingDirOf`), another project's (`foreignLanding`).
- **A landing's start:** its log line, the skeptic folder and whether the line is live (`landStart`); its branch's failed attempts and a rescue by hand, as signals (`signalRetries`, `recordRescue`). The command hands in who reports.
- **Landed facts:** the topics that landed (`landedTopics`), those with code past it (`landedWithCode`), whether a branch holds code (`holdsCode`) or its commits change no file (`changesNothing`), whether a topic has a commit not landed, or that git can't say (`unlandedWork`, for a session that ends itself; `gitWithin` holds any of these reads to a time and to no failed call; for many topics at once, `landedTopics` and `landedWithCode` take `Bounds`, and tell each topic git gives no answer on as unread, neither landed nor not), its last landing (`lastLanding`), all of them (`landingsOf`), what a landing's job came to, from its exit and the log's `land-end`: landed, busy, or refused with its cause and why (`landingOf` on events; `landingOutcome` on the log, adding a landing's commit on the trunk, which `landedCommit` gives alone), what it carries past the last (`tailOf`); the slices left (`planLeft`), of the plan as the branch or the plan's home has it (`planOn`); a topic's items (`itemsOf`), those left (`itemsLeft`, `workItemsLeft`), by state (`blockedOf`, `inProgressOf`, `triagedOf`, `parkedPhrase`); the flags that mark it done (`doneFlags`); what attention's tidy retires a report on, the topics done or settled and whether a commit is on the trunk (`tidyFacts`); whose the report is, its caller says. It remembers the trunk's branches between questions: whoever removes one says so (`forgetLocalBranches`, dispatch at a finish). A topic branch is pushed to origin as it stands, never forced (`pushBranch`: dispatch's branch push each tick, so `prd/` and `slice/` work is on origin within a tick; a push origin refuses as no fast-forward says so and changes nothing).
- **Releases:** the records (`listReleases`), the one that carries an item (`releaseCarrying`); a ship (`runShip`), told by its command who asks and how to send; the proposal to tag one, steps of the tick, which hands in its session, its report and its state's writer (`tagHere`, `tagStep`, `answerStep`).
- **A landing's own worktree** (`landing-tree.ts`): the branch checked out there for a topic's or hotfix's (`landingRef`), and back (`landingOfRef`); the landing that runs from a builder's worktree now (`landingLive`); whether that branch holds commits nobody else does (`landingAhead`); it dropped once they are held (`dropLandingRef`, at a removal; `dropHeldRef`, at a sync); what a sync has to bring from it (`landingLeft`); what a merge that brings it says (`landedLine`), and the variable that names the branch to a review in a copy of it (`LANDING_BRANCH`); its folder (`treeOf`), whether a folder is one (`isTree`), and it held as the builder's worktree goes, what a killed landing left removed first (`holdTree`, `releaseTree`).
- **Gates and CI:** the code review's go (`codeGo`); the docs no review is owed (`ordinaryDocs`); whether an order of the user's holds (`orderRefusedIn`), for a landing or for any project's pause; whether Codex is out of credits (`codexOut`); a plan's finish and what it says (`finishPlan`, `finishSays`), its command handing in the asks; the ports testing's client is built with (`ciPorts`), the trunk's sweep (`trunkSweep`); the names of a topic's side in another project (`projectNamed`, `sideNames`, `sideRepos`, `readMarker`).
- **A replaced session** (lead-handover): a caller in a role's seat is asked for (fleet's `seatLost`) before a landing (`land-fence.ts`, exit 3), a ship's start (`ship-check.ts`), each of its phases and a push of the CI client. One whose seat another machine took is refused, whoever it says it acts for, and no word of the user's skips that.
- **For a check:** its answer file (`writeAnswer`), the paths CI's lists name (`ciListPaths`), a hotfix's branch and record (`hotfixOf`, `hotfixRecord`).
- **Until they are placed** (`temporary` in `seal.json`): for Risa's own ship, `release/ship.ts`, the line (`queueLive`, `defaultCall`, `enter`, `place`, `commit`, `leave`, `QueueDown`, `QueueRefused`), its hold (`startHold`, `running`, `stopHold`, `turn`) and the changelog (`applyInMerge`, `splitChangelog`).

**Taken by path**, never through the door (`entering` in `seal.json`), because each of their takers must stay light: `land-note.ts` and `hub-journal.ts` (the journal's operations) by the hub's operations, `run-log.ts` by the session hook, `land-migrations.ts` by the front door's arms, `land-denials.ts` and `refusal-cause.ts` by the metrics. The rest of `entering` ends with the part or the round it names.

**Run by path** (`entries` in `seal.json`): the landing's scripts and the programs they start, and the gates in `ci/`, which projects' workflows call where they are. `install.ts`, `upgrade.ts`, `workspace.ts` and `machine-move.ts` are fleet's; `finish.ts` is a front of commands' on dispatch's door.

## What it must never know

- How a test runs or how a review is done: testing and review supply evidence and verdicts. _Today: `codex-query.ts` and `codex-verdict.ts` ask Codex's state and read it._
- How turns are ordered: queueing knows. How a wait is kept alive: it hands jobs a check command.
- The dispatcher's state, lock, pick or constants.
- How a session is found, ended or recorded.
- How the backlog, a plan or a verdict is stored.
- A provider's model or flags, or how a report is filed.

**Others must never:**

- Build the path of the run log, the journal or a ship record, or write an event themselves. `loops/shared/run-log-path.ts` says where the log is, for those that may not import landing. _Mistakes: eleven places did._
- Decide "may this merge", or read a landing's outcome from an exit or a log line.
- Read `.codex-credits.json`: the door says whether Codex is out of credits (`codexOut`).
- Reach past the door.

## A landing, start to end

`land.sh` parses the command, runs the phases in this order and exits as _Formats that must not change_ says. Each program's header has its part's detail.

**`check-and-land` works in a worktree of its own** (`landing-tree.ts`), at the commit it was started on, so the builder goes on in theirs. The landing begins by holding it (`holdLanding`): the tree taken, the commit read, `landing/prd/x` made there, beside which the dispatcher leaves `prd/x` unpushed (the pull request is the landing's). Its refusals come next, then it says it has begun, and only then does `risa job start` return: so nothing outside the landing reads or guards its start, and from there each config, hook and review is the tree's own. A project's own command (a hook, the static check, the checks side by side) runs with the tree on no branch, so `landing/prd/x` moves by the landing's own steps alone, a KILL at any moment included. A branch then has a _name_, `prd/x`, for identity (the PR, the queue, the journal, claims, reports), and a _ref_, `landing/prd/x`, for what is read, pushed and merged; by hand the two are one. What is the builder's own (the plan copies, the check records) is asked of their worktree. The project's static check is GitHub's where the run the landing waits for makes it on the very tip (`static-by.ts`, by the tier data's `staticTier`), else this machine's, its lease told how long it takes by its last runs (`expectedOf`): a verdict carried past a sync or a commit never stands for it. A branch that is docs alone, or a second call whose tip differs only by docs, runs no static check but the docs' format (`docsSince`, `check-prepare.ts`), nor does a tip whose full check the builder's worktree records (`fullCheckPassed`), and its GitHub tests are the verdict the gate itself will read (`standingVerdict`, `ci/ci-gate.mjs`), so it asks for a run only where the gate would. With `landing.skipRetest` a tip lands over whatever the trunk brought, on the merge's type check alone (`tip-judge.ts` broughtSays); `risa sync` merges as without it. Of a standing topic's old reviews, those that surely don't carry are ruled out in one look (`carry-past.ts`), the rest judged one by one (`carry.ts`). The code review goes first (`check-side.ts`): the PR is opened, Codex asked and the GitHub tests started only on its go. `--review-only` runs it alone, ahead of the landing, in the same worktree: its record counts by the gate's own rules, and the run log has it as `land-review`, no attempt. At the end their branch is moved up by a fast-forward alone, else `risa sync` brings the landing's commits in, and `landing/prd/x` stays until it has, though the trunk holds them: the skip of a needless trunk merge would leave them out. Where it started is kept beside it (`refs/risa/landing-start/prd/x`): a landing that added nothing leaves nothing, and a commit the builder took back meanwhile (an amend, a reset) never comes back unasked.

1. **The path.** A `prd/` branch lands through its PR (`--local` only as the fallback, on the user's word), a `plan/` branch by a local merge, a hotfix by either: the user chooses for one they started, its own session otherwise.
2. **The start** (`land-start.ts`): the run log's line, the branch's retry signal, whether the queue is live.
3. **Before any gate** (`land-preconditions.ts`): a landing cut off midway, unsaved plans, the plan's finish, the doc budget, whose word a `--force` stands on, then uncommitted work, the cross-repo gate, the landing check and the tier. A tier below the proposal needs `--why`; a project with no CI workflow has no tier to force.
4. **The PR and the reviews** (`pr-ready.ts`, `code-gate.ts`): the PR is opened if none is, its head is the local tip, Codex's verdict and a topic's code review carry to it or refuse. What the change is decides which it is owed (`review-need.ts`, asked by `pr.sh`, `review.sh` and every gate): none for ordinary docs and a move of the Risa pin alone, the code review for Markdown agents act on and for docs and tooling (tier none), both for the rest; where the code review alone is owed, no verdict of Codex's stands in for it. A local landing asks as before: a topic's code review for all but Markdown. The code review is read again after each sync and just before the merge, one that stood in for Codex too.
5. **The project's own check** (`land-check-acts.ts`, `hooks.landCheck`), where it has one: on the tip in the branch's own worktree, before the queue, so its time holds up no other landing. `check-and-land` ran it already, a pass recorded for the very tip stands, `--force` skips it, and a sync in the queue doesn't run it again, as `check-and-land`'s own doesn't. A plan has none.
6. **The queue** (`land-queue-cli.ts`, `tip-queue.ts`), where the project's claims are on the hub: entered after the last refusal that tests nothing, held by a process that renews the entry. Only the head brings the trunk up, judges the drift, syncs and gates. A lost head goes back in, never hot; three losses refuse. `--hot` passes every entry but a head that has begun its merge. A merge that conflicts at the head keeps its place for an hour.
7. **The drift** (`tip-judge.ts`, `dev-brought.ts`): a trunk that shares no file with the branch and brought nothing risky needs no sync: the merge is typechecked aside and the unsynced tip lands. Otherwise `tip-sync.ts` syncs, three times at most, and the synced tip goes through the gate.
8. **The gate** (`tip-gate.ts`, `tip-checks.ts`): CI's verdict for the tier, the trunk watched meanwhile. A flake outside the branch's files lands and is filed; one in them gets one rerun; a failure lands only where it is all the trunk's; a known brake only with `--fixes`.
9. **The merge.** The journal's first record is written before the first step that changes anything, the report's body before that. On the PR path the trunk is pushed, then GitHub merges, pinned to the tip, tried again on a transient error and never merged twice. A local landing merges, then pushes fast-forward: refused twice, the merge stays local and the coordinator is told. The quarantine's lines for the items it closes leave with it, before it leaves the queue.
10. **After the merge** (`land-after.ts`): the skeptic's mark, the report, the notice, dev-sync, flakes, splits, the quarantine lines it made stale (a test it renamed or removed, listed after its last sync: judged by `hooks.quarantineCheck`, dropped by CI's filing), the topic's done mark, the install, the project's own command (`hooks.landed`), the trunk's CI run owed for landings a recorded check stood in for (`local-check.ts`), the services (`services-restart.ts`, which the dispatcher asks too for what the checkout took from origin: `restartPulled`). None of them undoes a landing.

- **A hub that stops answering** before the gate is green ends the landing with 75; after it, it is waited for, and the go and the tip are asked again. `--force --by-user` lands without the queue and says so.
- **`--force`** skips the check, the project's own too, and nothing else; it and `--no-review` each need a land skeptic's go for that tip, or the user's word.
- **A landing cut off midway** leaves its journal, and `land` refuses the branch until `--resume` (`land-resume-acts.ts`, deciding by `decide` in `land-journal.ts`): it finishes the steps left, undoes an unmerged one, or asks. It never reruns a merge and aborts only the merge of the recorded tip. It makes no queue call but for a quarantine commit still owed.

## How to abstract here

Landing knows targets, gates and what happened, never how evidence is made or who is waiting. A gate takes evidence and answers go or a cause; a new requirement is a gate in the list, never a branch in the script. The decision is a pure function, tested on values; the program beside it gathers and prints, and a costly fact is a function, asked where the decision needs it (`ci-answer.ts` by `ci-check.ts`, `cross-gate.ts` on `cross-facts.ts`, `fenceRefusal`, `migrationClash`, `dropLanded`, `codeDecision`, `creditsDecision`).

A phase of a landing is such a decision and one program, which `land.sh` starts by `run_phase` (`run-phase.sh`): it writes go, sync or a refusal with its cause to a file (`phase-result.ts`), and no file is a refusal. The steps past the merge are one: `land-after.ts` has their order, `land-after-acts.ts` what they do. The refusals before and after the gates are another (`land-preconditions.ts`, `land-preconditions-acts.ts`, with `land-authorize.ts` for who allows a `--force` or a `--no-review`), and so are the checks of the tip on this machine (`tip-checks.ts`), the pull request with its code review and its merge (`pr-ready.ts`, `code-gate.ts`, `pr-ready-acts.ts`), a resume (`land-resume-acts.ts`), the project's own check (`land-check-acts.ts`), and the tip's way to the merge: `tip-acts.ts`, whose stages judge it against the trunk (`tip-judge.ts`, on `trunk-drift.ts`, `trial-merge.ts` and `dev-brake.ts`), sync it (`tip-sync.ts`), gate it (`tip-gate.ts`; where GitHub started no job for billing, `local-check.ts` says whether a recorded full check stands in) and take its turn in the queue (`tip-queue.ts`). `land.sh` runs the loop between those stages and hands each the last one's `tip_state`, which it never reads. What `land.sh`, `pr.sh`, `ready.sh`, `review.sh` and sync still share in shell is `landing-lib.sh`, on `loops/shared/lib.sh`, which holds nothing of landing's but the call that writes the run log. The phases run git, a child they wait on, that library and the skeptic's records by `phase-run.ts`, `shell-lib.ts` and `skeptic-word.ts`. A new phase's modules join `SCRIPT_PARTS` in `loops/check-plan.ts`, or a slice's check misses the suites that start only `land.sh`.

What happened is asked of the record through the door, never read from a file, an exit or a line.

## Receiving from jobs

The `commit:` and `review:` wait conditions, as check commands landing owns. Arrived: `wait-check.ts`, their readers moved as they were.

## Receiving from queueing

What queueing must never know about a landing (`loops/queueing/PAGE.md`, RISA-4798). Arrived:

- The landing line's command, and which project it is for: `land-queue-cli.ts`.
- Whether the line is live, how its store is called, and the wait for a hub that is down: `land-line.ts`.
- Who may ask for a hot place, and the words of the note when an entry overstays or drops out: `land-note.ts`. Who gets it: the writer `loops/store/hub-ops.ts` hands in, which runs in the line's own hub transaction.

## Receiving from backlog

Landing reports: their home in the private store, `landing-home.ts` (`backlog/PAGE.md`, RISA-4799), moved as it was.

## Not here yet

Each stays where it is, takes only the door, and waits:

- The reviewer: `codex-query.ts`, `codex-verdict.ts`, `codex-credits.ts`, `codex-late.ts` (findings below P1, filed; `codex-late-acts.ts` does it inside `land`, after a review it asked for again), `codex-types.ts` and `coderabbit-*.ts`: review's next topic.
- `release/ship.ts`, Risa's own ship hooks: the user's to place.
- `install.ts`, `upgrade.ts`, `workspace.ts` and `machine-move.ts`: fleet's, at their paths.
- Other areas' events in the run log.

## Imports

The base (config, shared, and of the store the modules the seal names), the doors of the areas `seal.json` lists, the gates in `ci/`, and three readers of plans and packages at `loops/`'s top. Its `leaving` lists what still goes, each with its part or round. `pnpm contexts` fails on any other, and on one past this door.

## Formats that must not change

A landing in flight resumes under a newer release, and older ones read the same rows and log.

- **Files:** `.loops/.run-log.jsonl`, its kinds and fields in `run-log.ts`'s header; `.landing/<branch>.json` and `.keep.json`; `.ships/<version>.json` and its lock; `.codex-credits.json`; the to-test reports.
- **The hub:** `landing_queue`, `landing_journal`; the operations `landing.*` and `journal.*`; the kind `releases`, its key `<project>@<version>`.
- **Git:** `landing/<branch>`, local only, `release/v<x>`, `merge-back/v<x>`, tags `v<x>`, the trailers `Risa-Land-Prepare` and `Risa-Landing`, a merge's subject.
- **GitHub:** a PR body's lines, `@codex review`, the context `release-gate`. `<ciContext>/<tier>` on a commit is testing's (`ci/ci-runs.mjs` writes it); landing only reads it.
- **Exits:** `land.sh` 0, 1 refused, 2 usage or unreadable, 3 an ask or the journal, 5 red, 75 the hub or a lease; `review.sh` 0 clean, 1 findings, 2 waiting or stale, 3 failed, 4 out of credits or off, 5 no environment, 75.
- **The `docBudget` hook** gets `land <base> --head <commit> --repo <main checkout>` and nothing else of the landing's: exit 1 is over the budget, any other but 0 a hook that failed; both refuse.
- **Names:** `land.sh` and `install.ts`, by which other programs know a landing or an install by its command line; the variables `RISA_LANDING_TREE`, `RISA_LANDING_BRANCH`, `RISA_RUN_LOG`, `RISA_LANDING_DIR`, `RISA_SHIPS_DIR`, `RISA_LAND_*`, `RISA_SHIP_*`.

## What keeps this page true

`seal.json` and `page.test.mjs` in this folder: the door's names, that it and what it loads on a call load with `require()` on a missing or broken config and never reach the store's `hub-ops.ts`, its imports, what runs by path, and who else builds one of its paths, each with a reason.
