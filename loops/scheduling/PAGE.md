# Scheduling

Accepted by rewrite-review under the user's delegation, not by the user (RISA-5063). It replaces a stub (RISA-4784), whose lines it keeps.

**What it is:** scheduling decides what runs next, and where: what can start, which goes first, how many lanes there are, and which machine and account a lane gets. When a usage limit is near, it says what that holds and what must end. It keeps the records those answers rest on: who has claimed a topic, what each account may run, how many slices may run on this one, and the ledger, the user's own words about priority. It never starts, ends or watches a session, and never runs the tick: it answers the tick's questions.

## Its door

`door.ts` is the only module another area imports; `seal.json` lists what it exports, and `pnpm contexts` and `page.test.mjs` hold it to that.

- **Accounts:** the account mode in force on a machine, from the fleet's row and the machine's own setting (`modeInForce`, in words `modeText`, the modes `ACCOUNT_MODES`); which account a slice (`sliceAccount`) or a swap by hand (`swapTarget`, `swapText`) takes, and, from this machine's own facts and by the mode in force, a start (`startAccountOf`: an account, or that none has room, which holds the start) and its live lanes (`laneAccounts`, the changes for the caller to write); an account's name (`accountNameOf`); the automatic swap's line, target, decision and state (`swapPercent`, `usableTarget`, `autoSwapDecision`, `autoSwapState`; `swapDue`: a swap is due, a target or not, when the fleet's figures are read); the lanes a swap unpins (`clearLaneAccounts`); what to do about a session a swap ended (`swapVerdict`, said to be overdue after `SWAP_REOPEN_MS`).
- **The drain:** how close an account is to its usage limits, and what that means. The state (`drainDecision` from a merged reading, `readDrain` from the readings' folder, `sessionDrains` for each session on its own account) at the lines of the machine config and the environment (`drainSettings`, `drainLineFor`, an account's plan by `planOf`); which one a kind of session is judged by (`accountDrain`: its repo's pinned account's, else the current one's; `ownProgram`: the program with an account of its own that judges it instead, by the session's record, a lander topic's setting or the kind's role); what it lets through (`drainHolds`, `probeAllowed`, `drainCheck` for a new slice), the one topic allowed past it (`allowableTopic`, `readAllowance`); what becomes of each live session at a limit (`limitActions`) and after a swap (`swapActions`, its grace `swapGraceMs`), never one that runs a landing (`landingUnder`); whose limit counts (`sessionAccount`, `fallbackAccount`) and which stalls still hold (`stalledSessions`); the marks an ended session carries (`LIMITED_ERROR`, `SWAP_ERROR`, killed after `END_WAIT_MS`). The type `Drain` is this state; `AccountDrain` is one account's reading and line, as the automatic swap weighs it. Dispatch ends and marks the sessions.
- **The pick:** what the dispatcher does next and why each other topic waits (`pick`), and the choice between that, a due resume and a claimed lane's (`nextPick`), as lines (`formatPick`); its numbers and words (`MAX_REOPENS`, `REOPEN_OPTIONS`, `SHARE_WHY`); the questions that hold a topic (`openQuestions`); the kind and topic of a worktree (`worktreeOf`); the topics whose session was ended idle, or ended itself at rest, which keep their worktree, hot files and claim (an empty standing one gives its claim up), hold no lane (`downTopics`), each back in its worktree on its answer, its wait's end, the last topic it waits on (`awaited`: those that can still land) or new work; which running topics hold a lane and which are parked, nobody in the worktree and nothing about to bring somebody back (`lanesNow`: the cap, a budget, the claims and the digest all go by it, RISA-6014), and which parked standing ones have nothing in hand, so that their claim is given up (`emptyLanes`, RISA-6336); whether a topic whose session ends itself is at rest, and on what (`restOf`, asked once, by the end); a planner's restarts that still count (`planRestartsKept`). The standing topics' memory, which the dispatcher keeps: a start's (`standingRun`, `standingMemory`), a self-ended orchestrator's (`selfEndMemory`), the items a declared wait names (`waitedItems`), whether a go is what starts one (`goUnparks`) and whose order it is (`coordinatorOrdered`), and what the coordinator is told of a parked one (`coordinatorTells`).
- **The brake on the load** (`loadBrake`, RISA-6015; a reading older than `READ_MOST_MS` says nothing): whether a load over the queue's limit holds a start. It does while the CPU was under 20% idle over the last reading, a minute at least, or memory is short; past six times the cores whatever is idle; and where anything can't be read. One start goes a reading, whichever project's. The dispatcher hands in the readings and keeps the mark.
- **Closing a standing topic:** whether its hand-over closes it, on the pick's own facts, and why (`standingClose`, `belowWave`), with the go a rotation spends (`handOverGo`); whether a replan closes it now (`replanClose`); whether a removal clears its hot files (`clearsHot`); and the items it has claimed (`claimedItems`, or `claimedOf` on items already read).
- **The pause:** whether the dispatcher picks anything. The command (`pauseCommand`), a machine's copy brought in line with the hub's row (`syncPause`), a lift on the hub (`liftPause`), a pause until an item ships (`untilId` reads the item, `holdLifts` says which release lifts it), the project's name there (`pauseProject`), a pause in words (`pauseText`). The copy is in the dispatcher's state: `syncPause` and `pauseCommand` are handed its read and write.
- **Ranks:** a project's ranks applied to the facts of the pick (`applyRanks`), and the ranks now (`ranksNow`); what a rank is checked against, its lanes and its cites (`checkLanes`, `checkCites`), which are closed (`closedIn`) and which a model decided for the user (`decidedForYou`).
- **The ledger:** the user's words about priority, verbatim. The value and its edits (`LEDGER_FILE`, `parseLedger`, `renderLedger`, `addPref`, `dropPref`, and `markPastRounds`, which marks an entry as an order that work past its review rounds may land on), whether a project and a topic are ones the digests know (`checkTarget`), and the error of a refused record, the budgets' too (`RecordError`).
- **Claims:** which machine runs each topic. The value and its rules (`claimName`, `stale`; `CLAIMS_FILE` is the old store file's name, for its clearing); the claims now, what stands for them where they can't be read (`claimsUnread`), and one hub edit each to claim, renew, land or drop one (`claimsNow`, `claimIn`, `renewIn`, `landIn`, `dropIn`); what the tick does with them (`applyClaims`, `claimStep`, `laneStep`, `runningHere`; with the hub out only this machine's own are known, and a topic here without one may be another's, `MAYBE_ELSEWHERE`); what one is for (`kind`: a lane, a planner, a topic at rest), as only another machine's lane counts against the cap; a parked topic's claim let go at its removal (`releaseClaim`); the list a command prints (`claimsListed`, `formatClaims`, `cacheNote`).
- **Budgets and caps:** how many lanes an account may run across its projects. The record (`BUDGET_FILE`, `parseBudgets`), one store write each to set or drop one (`setBudgetIn`, `dropBudgetIn`), a budget on the facts of the pick and the budgets now (`applyBudget`, `budgetsNow`), the claim's own write refusing one lane too many for its account (`claimTopic`'s `budget`: on the hub under the account's lock, so two machines claiming at once can't both pass), and whether a claim already written is one too many (`overBudget`, the check after), what a command says of one (`accountsOf`, `sharesOf`, `budgetHead`, `sharesText`, `modelBudgets`); the most lanes a rank or a budget may give (`MAX_ROW_LANES`), what the pick takes when none is named (`DEFAULT_CAPS`), and which topic a branch is a lane of (`worktreeKind`).
- **Starting here:** whether this machine may start a topic, asked before it claims (`mayStartHere`, with a plan's needs, `needsOf`): its lane cap, its tags, an account signed in here with room; a start whose tag this machine lacks waits only while another machine with that tag has the project ready, or while a machine's record can't be read; one whose plan can't be read waits. A no is the topic's own, or `whole`, one to every topic: past a topic's own, the pick is asked again with it `refused` (RISA-5466). The claim written before a start or a plan, a refused or unanswered one starting nothing (`claimStep`, under _Claims_). A parked topic's return is claimed as a start is (`claimsFirst` says which choices are). The fleet's queue a command prints: each project's lead, its dispatcher's next pick and its running claims by machine (`queueNow`, `formatQueue`); how old a digest may be (`DIGEST_STALE_MS`).
- **Slice slots:** whether a slice is at rest, whether a heartbeat is work in it and whether its branch is merged (`isIdle`, `worksIn`, `isMergedSlice`), the folder the claims on a slot are kept in (`sliceQueue`), and the slot command for a front that runs it in its own process (`budgetCommand`).
- **The wave minimum:** how many items a fixes topic waits for before it starts, and a go for one wave below it. The minimum, what set it and its bound (`waveMinOf`, `storeWaveMin`, `MAX_WAVE_MIN`); a go given, read, spent and said, and who may give one (`writeGo`, `readGoes`, `spendGo`, `goText`, `GO_BY`); where both are kept (`waveFiles`), which the dispatcher's own paths take.
- **Urgent routing:** the topic that goes first (`URGENT_TOPIC`), its items waiting and those a hotfix left (`urgentWaiting`, `strandedClaims`, `claimedBy`, `claimsIn`), and the lanes urgent hotfixes hold (`hotfixLanes`). One waiting item starts the topic in its own lane; the dispatcher opens no hotfix for it (RISA-6003).

The choice of an account, the account mode, the caps, the claims' rules, the ledger, what a drain is, the pause's words, the pick's few numbers, the wave minimum, the brake on the load and the urgent routing load with the door; the rest loads on its first call.

**Taken past the door, and staying:** `claim-rules.ts` by the hub's child (`loops/store/hub-ops.ts`), which loads on every hub call. It imports nothing.

**Run by path** (the seal's `entries`): `drain-facts.ts`, which prints the drain and its lines, or refuses a slice, for a person at a shell; `slice-budget.ts`, the slot command, which a slice's start (`new.sh`), its wait (`slot-wait.ts`) and the swap's reopen start; and `checkpoint-due.ts`, which `land.sh` and a catch-up start. It says which held follow-on topics are due, so nothing asks the door for them.

## What it must never know

- How the backlog or its ranks are stored: it is handed parsed rows and ranks. _Today: `checkpoint-due.ts` starts the backlog's command as a child. No name on the backlog's door gives a topic's row outside a tick without the plans' list, the areas and a sender for notices, which a command front gathers, and none gives an archived topic's stored `after`. `close-facts.ts` starts that command too, for the claimed items._
- How a session is started or ended, or what its record holds: sessions knows. _Mistake: a swap rewrote records by path._
- What an account is or how one logs in: providers knows.
- How the tick runs, what its state file or lock holds. The caller hands in what a dispatcher says of itself.
- How a slice is built or what its hand-off says: build's door answers whether a slice is merged or idle.
- How the hub stores a row: claims and budgets are values, and the live backend carries them.

## Others must never

- Read or write the claims, the budgets, the claims' cache, the wave minimum, a wave's go or a slice's slot by path, or build one of those paths. _Today: `loops/commands/new.sh` names the claims' folder (`.claims`) in an error line, the queue's folder asked of `sliceQueue`; ending it needs a changed line._
- Walk a list of claims or decide which is stale. _Today, and staying: `check` in `loops/landing/land-fence.ts`, a running topic's hot file; `busyTopics` and `busyBranches` in `loops/planning/plans-move.ts`, since planning would import scheduling, which imports planning._
- Reach past the door. The seal's `entering` names who still does, by module, each with the part that ends it.

## How to abstract here

Scheduling answers with values and reasons: "yes, on this account", "no, the budget is spent", "claimed by that machine". Every answer is a pure function of facts handed in (rows, ranks, readings, budgets, the dispatcher's state, the sessions running) plus scheduling's own records; a front or the tick gathers the facts. A new limit is a module behind the door that returns a reason, never a branch in the tick or in a command.

What is stored never changes with the code: claims and budgets are read by every machine at its own release, and slot claims by every release on a machine at once.

## Not here yet

Each stays where it is and waits:

- `queue.ts`, `dead-lane.ts` and `loops/fleet/ready.ts`: whose they are is dispatch's page to say.

## Imports

The base (config, shared), the doors of attention, backlog, build, fleet, jobs (a type), landing (which release carries an item), messaging, planning, providers, queueing, roles, sessions and usage, and of the store `live-backend.ts` for the claims' reading, `hub-kinds.ts` and `hub-outage.ts` for the pause's row. The seal's `leaving` is empty.

## The claims

`claim-rules.ts` is the value and its edits, `claims.ts` the store and the hub, `claim-steps.ts` what the tick does (every machine claims before it starts or plans; `start-here.ts` says first whether the start fits this machine, and a start that doesn't writes no claim), `claims-view.ts` the list, `claim-release.ts` the removal. A running claim held elsewhere refuses another's, stale or not (RISA-4168): `stale` only marks it. A claim records the account its lane runs on and follows it (RISA-1782): a renewal carries the lane's account, and a lane on another account than its claim's is renewed in that tick, due or not.

## The ledger

`ledger.ts` is the value and its edits, stored as `fleet-ledger.json` (`v` 1), whose bytes never change with the code; it imports the base alone. `rank-checks.ts` is what a rank is checked against, and asks the backlog's door what a place and a closed rank are. Moved from the fleet folder (RISA-5105): no line of the deciding changed. Its error keeps its class name, `FleetError`; the door calls it `RecordError`, since the fleet command has an error of that name.

## The drain

`drain-state.ts` is what a drain is and lets through, with no imports; `drain-rules.ts` decides, from values; `drain-facts.ts` reads the lines, the plan, the allowance and the readings, and is the program. A swap is weighed in `account-choice.ts`, which is handed the lines. Moved from dispatch (RISA-5075): no line of the deciding changed.

## The pick

`pick.ts` says what the dispatcher does next, and why each other topic waits; its rules are listed at its head. `pick-view.ts` works out what the rules read, once; `pick-reopen.ts` (rule 2), `pick-start.ts` (4 and 5) and `pick-plan.ts` (6) are the rules; `next-pick.ts` chooses between picks. `pick-facts.ts` is what the pick reads and answers, with no imports; `pick-holds.ts` what holds a topic back; `pick-standing.ts` the standing topics' memory, which the dispatcher keeps; `rest-rules.ts` whether an end leaves its topic at rest; `pick-words.ts` its lines and its tells to the coordinator. Moved from dispatch (RISA-5075): no line of the deciding changed.

## The pause

`pause.ts` is the hub's row, a machine's copy and when a pause lifts; `pause-command.ts` is `risa dispatch --pause` and `--resume`; `pause-words.ts` its words, with no imports. The dispatcher's state, lock and log are handed in as one value (`PauseHere`, `PausedDispatcher`), built in dispatch's `pause-here.ts` alone. A session pauses only on the user's word (RISA-5748): quoted with its date, no older than the last resume, or a standing order of theirs; who calls, and that the order holds, is handed in. Moved from dispatch (RISA-5075): no line of the deciding changed, and the row and the copy keep every byte.

## The lanes

`account-mode.ts` says which mode is in force: a fleet lock first, else the machine's own setting, else the fleet's, else `balanced`. `lanes.ts` gathers what the choice of an account reads on this machine, and asks by the mode: `account-choice.ts` for the most headroom, `account-turn.ts` for round robin (the fewest lanes across the fleet, then the account started on longest ago; no pointer is kept), and under a lock, the machine's or the fleet's, the one locked account alone. Every mode's pick passes one test (`usableAccounts`: not logged out, stalled, out of the start's own model, at its drain line or at its budget), and a start with no usable account is held, never opened on the current one. Under a fleet lock a lane moves only onto the locked account; with the fleet's mode unread nothing starts and no lane moves. An account's lanes are counted across the fleet (`fleetLanesOf`): this machine's live lanes and the other machines' running claims, stale ones too, so a budget holds whichever machines run them; a claim written at the same moment as another's is checked once more after the write (`overBudget`), and the newest over the budget is dropped unstarted. `swap-rules.ts` judges a session a swap ended. Neither writes: the dispatcher's steps write the records and the marks.

## The slice slots

`slot-reading.ts` counts, from values; `slot-facts.ts` reads what it counts; `slice-claims.ts` keeps a start's claim, its file and its lock; `slice-budget.ts` is the command, and loads its own files and no other of scheduling's, since every start waits on it. A claim that can't get the lock lets its slice start without one (RISA-4396). Git's failure to read a merge is named, never taken as merged.

## Receiving from backlog

The rank overlay, in `rank-overlay.ts` (RISA-4799): it applies a project's ranks to the facts of the pick, the order, the holds and a lower lane cap. A move: no line of the applying changed. The rank records are backlog's, read through its door.

The checkpoints due, in `checkpoint-due.ts` (RISA-4799): which held follow-on topics may be put to the user now that what they follow is done. A move from `loops/store/`: no line of the deciding changed. `land.sh` runs it by path.

## Receiving from providers

The choice of an account, in `account-choice.ts` (RISA-4804): which one a start opens on, a slice, a lane and an automatic swap take. A move: no line of the choosing changed. It asks providers' door what an account is, and is handed the readings, the drain lines and the budgets. An automatic swap's target and a swap by hand count an unread account at its last figure, as a start's pick does (RISA-5155; the dispatcher reads the other machines' records only on a tick about to swap). A record's silence about an account counts only while the record is fresh and this machine holds no last figure of its own (RISA-5156); a step's own lane moves don't make an account look busy to that step (RISA-5157); and a limit one machine recorded ends once a figure of the account changes later on any machine (RISA-5158). The lanes a swap unpins, in `lane-accounts.ts` (rebuilt, RISA-5063), are written through sessions' door.
