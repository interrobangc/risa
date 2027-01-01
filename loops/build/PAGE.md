# Build

Accepted by rewrite-review under the user's delegation, not by the user (RISA-5043). It replaces a stub (RISA-4803), whose lines it keeps.

**What it is:** build builds a topic from its plan: its worktree, its slices or parts, and the stack they run on. For a sliced topic it starts each slice's agent with its brief, watches the agents, reads what each hands back, and reruns a slice that failed twice. It answers "where is this topic's build, and what does each slice say"; it never decides what runs next or whether work may land.

## Its door

`door.ts` is the only module another area imports; `seal.json` lists what it exports, and `pnpm contexts` and `page.test.mjs` hold it to that.

- **Hand-offs:** `readHandoff` (a slice's, its earlier ones in it) and `handoffPath`; `isFinal` and `handoffSlice` read a text; `sliceOfName` says which slice a session is.
- **Names:** `recordName` (a slice's session, by topic and number), `recordOf` (the same, by its worktree's folder), `sliceWorktree` (its worktree, in a main checkout), `handoffMarker` (the line a final hand-off opens with), `sliceMark` (what its commit subjects end with; the grammar and its readings are `loops/shared/slice-subjects.ts`'s, which planning, review's front, landing and CI read too).
- **Slice state:** `readBranchMerged` (whether its branch is in its topic's), `sliceMerged` (the same as the inventory and tidy ask it, which differs: a merge that came in through another counts), `worktreeHeads` (every worktree's, from one git call), `sayUnread` (the merges git couldn't read, in words), `stackDownAtHandoff`.
- **The watch:** `reading`, one pass over a topic's slices, and `nextReading`, the first with something to act on, both on what `loops/commands/watch-sources.ts` hands them; `formatReading`, one in words; `readHandoffOut` and `markSlice`, what an orchestrator then does; `lastWatch` and `watchDirOf`, a topic's pending actions and marks for one that acts on them.
- **A slice's session:** `startSlice` and `restartSlice` (started, held by another session, or failed and why), handed how scheduling picks an account; `sliceLive`, whether it runs now; `redoSlice`, a rerun readied; `startProbe`, what a start reads first. `loops/commands/slice-front.ts` and `slice-probe-front.ts` run them.
- **A subagent slice's hand-off:** `runSubagentHandoff`, written in an orchestrator's context hook at the subagent's stop.
- **The workshop's slots:** `slotLeases` (every stack slot leased and the worktree it names), `slotNames`, `slotOf` (a worktree's), `slotTaken` (a slot's folder there at all), `leaseSlot`, `releaseSlot`. `loops/commands/slot-front.ts` runs them for the scripts, and leases a free one in one call (`free`).
- **The inventory:** what each worktree is and what a recover does about it, in order (`inventory`, on the facts `loops/commands/inventory-facts.ts` hands it), as text (`formatInventory`), and the free disk under which it is low (`minFreeGb`).
- **What tidy may remove:** three lists from the facts `loops/commands/tidy-sources.ts` gathers, what goes, what is asked about and what stays, each with why (`tidy`), as text (`formatTidy`), as one report (`reportText`); what holds a merged slice's worktree (`sliceHeld`); the releases always kept (`newestReleases`), and what its collector measures by (`tidyLimits`). `loops/commands/tidy-acts.ts` removes what may go. A simulator left up is only asked about (`loops/commands/tidy-simulators.ts`): nothing says whose one is. The record of a background session with no worktree that died without an end stays 7 days, unmarked (`REVIVABLE_SECS`): the conversation, brought back, finds it by its ids.
- **What rm decides:** `rmRules` hands the rules of a removal (`loops/build/rm-rules.ts`): every refusal before anything goes, in the order `rm.sh` has always checked them (`rmFirst`), which checks follow, a cross-repo side's slice folders, and what becomes of the branch (`branchFate`, `originFate`, `rowLeftRefusal`). `rmRegistry` hands the rules of a topic's row (`rm-registry.ts`): done, parked, work left, `--replan`'s tail, a held topic's way out. Each takes facts, the late ones as functions read only when a rule gets to them; `loops/commands/rm-checks.ts` (with `rm-first.ts` and `rm-registry-step.ts`), `rm-steps.ts` and `rm-fate.ts` read them and carry out the answers for `rm.sh`, which only sequences.
- **What new decides:** `newRules` hands the rules of a start (`loops/build/new-rules.ts`): each refusal before a worktree is made, a slice's words, its plan's source and fields, a behind base's forwarding, a side's start, the names of each kind and how its worktree is added. `newStart` runs them in the order `new.sh` has always checked them (`new-start.ts`: `newFirst`, `newSlice`, `newLast`), and `slotWait` hands a start's wait for a slice slot (`slot-wait.ts`: `waitAtStart`, on a reader and a clock handed in). Each takes facts, the late ones as functions read only when a rule gets to them; `loops/commands/new-front.ts` (with `new-first.ts` and `new-wait.ts`) reads them and carries out the answers for `new.sh`, which only sequences.
- **What stack, gc and reclaim decide:** `stackRules` hands their rules (`loops/build/stack-rules.ts`): the worktree a stack word means (`stackName`) and what the word does before any hook that changes anything (`stackAsk`: up's choice, down's with `--if-up`, reset's guards), which slot is free (`freeSlot`, the hook asked a slot at a time), what gc does with a worktree (`gcCandidate`) and what holds a merged slice for it (`gcHeld`, which is not tidy's `sliceHeld`: it reads whether the wave landed first, tidy GitHub), and what reclaim frees and keeps (`reclaimClass`, `leftoverItems`). `loops/commands/stack-front.ts` (with `stack-read.ts` and `stack-worktrees.ts`) reads the facts for `stack.sh`, `gc.sh` and `reclaim.sh`, which sequence, run the hooks that change anything and ask before they clear.
- **Down's and recover's rules:** what a down stops and records (`upNow`, `mergeRecord`), a wait until a time (`nextTime`, `waitUntil`), which stale lock stays (`mayClearLock`), a cut-off migrate's marker (`stackUpChoice`), what keeps the dispatcher shut (`holdsDispatcher`), what follows (`afterInfrastructure`) and which failure is reported (`saysReport`). `loops/commands/recover-lib.ts` asks them for the scripts.
- **The workshop's marks:** the down record (`readDownRecord`, `writeDownRecord`), the stay-down mark (`readStayDown`, `stayDownMark`, `writeStayDown`) and whether a recover runs (`readRecoverLock`, handed how a pid is judged alive). Dispatch passes the readings on.
- **The lander:** `landerWork` (whether a wave waits to be stepped here: a marker, or a topic's session marked `running`), `namedJobs` (the jobs its waves name, which a tick and tidy keep), `hasMarker` (whether a topic's wave is the lander's now), `settingFacts` (what a topic's row, its orchestrator's record and the two keys say of its model, for sessions' `startChoice`) and `landerMain`, its command line, which `loops/commands/lander-front.ts` runs for `risa lander` and the dispatcher's tick.
- **Prompts:** `topicPrompt` and `slicePrompt`, on what `loops/commands/prompt-sources.ts` hands them of landing and the dispatcher; `headlessPrompt`.

The reading, the prompts, the start, the hand-off and its writer, a slice's names, the stack, the slots, the marks, rm's, new's and the stack's rules and the lander load on their first call, since the dispatcher's tick, the slot count and each front of the workshop load the door on every start; all but the hand-off, its writer, the names, the stack, the slots, the marks, rm's, new's and the stack's rules and the lander's four answers answer with a promise.

**Run by path,** the seal's `entries`: `redo-log.ts` (`new.sh` and review's front ask a slice's rerun model), `check-failures.ts` (a slice's check, before and after it), `step-up.ts` (`risa step-up`), `handoff-hook.ts` (a slice's Stop hook), `start-digest.ts` (`risa orchestrator start`: what an orchestrator reads first of its topic, its plan and its jobs), and `loops/sessions/slice-context.ts` (a slice's context hook, at the path `RISA_CONTEXT_HOOK` names). **Build starts by path:** `loops/store/brief-home.ts`, `loops/prompt.sh`, `loops/commands/stack.sh`, `loops/commands/backlog-front.ts`, `loops/scheduling/slice-budget.ts`.

## The workshop

The half of build that makes and clears the places work happens: a topic's or slice's worktree and branch, the stack slot it runs on, and the clearing after. Its scripts (`new.sh`, `rm.sh`, `recover.sh`, `down.sh`, `stack.sh`, `gc.sh`, `reclaim.sh`, `tidy-cli.ts`, in `loops/commands`) stay at their paths, since a dispatcher starts them from the project's pinned release.

- **A stack slot** is `.loops/.slots/<n>/name`; the exclusive `mkdir` of its folder is the lock, which an older release's shell takes too. A slice's slot is another thing, scheduling's.
- **A script only sequences:** each decision (may this go, which slot, what to tidy, what to recover) is a rule here on facts handed in, asked through a front in `loops/commands` that answers `key=value` lines on a descriptor of its own, `checked=1` last. A front's no is an answer, or exit 10, never its failure: a script does nothing on an answer cut short, and ends on any other exit.
- **Whether a slice is merged** has three readings, each under its own name since they differ: `sliceMerged` (the inventory, tidy, gc and reclaim), `readBranchMerged` (the watch and the slot count) and rm's ancestor check. What holds a merged slice has two: `sliceHeld` (tidy) and `gcHeld` (gc and reclaim).
- **It must never know** why a worktree is made or may go: which topic is done, what a session is doing and what runs next are handed in.

## The lander

One sliced topic's wave, run with nobody watching (`lander*.ts`, its texts in `words.md`): it starts the slices, watches them, checks and merges each, asks for the reviews, lands, and wakes a short session for what it can't decide. Arrived from dispatch with rewrite-lander-19, its store unchanged.

- **It decides on values.** What a landing did and what Codex said of a PR are landing's answers (`landingOutcome`, `reviewOutcome`); the lander reads no exit's meaning and no line of the run log. How often a busy landing or a waiting review runs again, and which refusal runs again once, are its own rules (`lander-exceptions.ts`).
- **Two facts are handed in,** required, with no default: the watch's sources and whether a dispatcher runs here. Its front in `loops/commands` gathers both; `main` throws without them.
- **Its store never changes with the code:** the hub's `lander` kind, the `.loops/.lander` files (`RISA_LANDER_DIR`), a session record's `lander` and `landerBack`, the run log's `lander` and `lander-measure` events. A wave an older release wrote is stepped by a newer one (`lander-last-release.test.mjs`).
- **Still by path,** until testing's door answers the same: `<gitdir>/<project>-checked` and a slice's `.loops/.check-last.log`.

## What it must never know

- What a role's prompt, docs or model table say: agent roles knows. Build hands it facts and gets the text. Which model a slice steps up to is its `stepsUpTo`; what a first attempt is stored as is `redo-log.ts`'s own word.
- How a session is started or ended, a CLI's flags, an account's folder, a record's fields: sessions knows. A hook's event is asked of its `hookSession`. Build says what a slice's session is and what it runs on (`startHeadless`); the watch reads its `sessionFacts`, and hands a record on whole.
- Which topic runs next, how many slices may run at once, whether a drain is on: scheduling knows. Build asks for a slot, and waits for one. The drain and the account are handed in. _Today: `slot-wait.ts`._
- The dispatcher's state or jobs.
- How work reaches the trunk, or which side projects exist: landing knows.
- How a check's log, a verdict, a cost row or a worker's processes are stored. Where the check log is, and what it says, is testing's; a review's blockers are review's.

## Others must never

- Read or write a hand-off, a watch file, a redo log or a slice's brief by path.
- Build or parse a slice's session name, branch, worktree or commit subject themselves.
- Build a stack slot's path, the down record's, the stay-down mark's or the recover lock's. `page.test.mjs` lists the scripts that still do, each with its reason.
- Reach past the door. `page.test.mjs` lists who still spells a hand-off's path, the watch's folder or a slice's record name by hand, each with its reason; the seal's `entering`, who still takes a module by its path.

## How to abstract here

Build knows a plan's pieces and where each is being built, never why it was picked or whether it may land. What a slice needs of a session, a slot, a model or a verdict is asked through that area's door or handed in by a front in `loops/commands/`; what others need of a slice (its name, branch, hand-off, state) leaves as a value. A new way to build a piece is a module behind the door, never a branch in the watch.

What is stored never changes with the code: a slice started by an older release is watched and rerun by a newer one, and the lander of either reads the other's hand-offs (`last-release.test.mjs`).

## Not here yet

Each stays where it is, takes the door, and waits:

- The status view (`loops/commands/ls.sh`, `status-extra.ts`, `status-holds.ts`, `workers.ts`): rewrite-workshop-20-later. Until then `slice_merged`, `slice_state`, `gc_stopped_after` and `fmt_age` stay in shell (`loops/commands/stack-lib.sh`) for `ls.sh` and `rotate.sh`, and `ls.sh` walks the slots by `$leases`.
- The lander's reads of a session's record (its `lander` and `landerBack` marks, the model) and of the two files testing's door doesn't answer for: as it arrived; `page.test.mjs` lists them.
- `idle-command.ts`'s list of other areas' wait commands.
- A plan's fields (`loops/planning/slice-fields.ts`): planning's.

## Imports

The base (config, shared), and the doors of sessions, planning, roles, providers, messaging, attention, testing, usage, review, landing and jobs; the lander takes the store's hub modules it keeps its waves through (`hub-db.ts`, `hub-kinds.ts`, `live-backend.ts`). What the seal's `leaving` names goes with its area's round.

## Receiving from agent roles

Arrived with RISA-4803; the prompts are asked of the door.

- `topic-prompt.ts` (rebuilt): the facts for the planner's, the orchestrator's and the builder's prompts, gathered from the row, the plan files, the store and the worktree. `risa prompt` stays a word: `loops/commands/prompt-front.ts` runs it.
- `slice-prompt.ts` (rebuilt): the same for a slice's agent, in this project or a side one.
- `slot-wait.ts` (rebuilt): the claim and the wait for a slot when a slice is picked up again, asked of scheduling once nothing refuses the slice and before its prompt is asked for. _Mistake: composing the prompt claimed the slot and waited._
- `slice-brief.ts` (moved, its command gone): its brief, from the plan's sections (`plan-sections.ts`) and what they cite of the PRD (`brief-citations.ts`), and how its commit subjects end (`brief-items.ts`, `commit-tail.ts`), whose words are `words.md`.
