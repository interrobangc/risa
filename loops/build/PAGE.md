# Build

Accepted by rewrite-review under the user's delegation, not by the user (RISA-5043). It replaces a stub (RISA-4803), whose lines it keeps.

**What it is:** build builds a topic from its plan: its worktree, its slices or parts, and the stack they run on. For a sliced topic it starts each slice's agent with its brief, watches the agents, reads what each hands back, and reruns a slice that failed twice. It answers "where is this topic's build, and what does each slice say"; it never decides what runs next or whether work may land.

## Its door

`door.ts` is the only module another area imports; `seal.json` lists what it exports, and `pnpm contexts` and `page.test.mjs` hold it to that.

- **Hand-offs:** `readHandoff` (a slice's, its earlier ones in it) and `handoffPath`; `isFinal` and `handoffSlice` read a text; `sliceOfName` says which slice a session is.
- **Names:** `recordName` (a slice's session, by topic and number), `recordOf` (the same, by its worktree's folder), `handoffMarker` (the line a final hand-off opens with), `sliceMark` (what its commit subjects end with; the grammar and its readings are `loops/shared/slice-subjects.ts`'s, which planning, review's front, landing and CI read too).
- **Slice state:** `readBranchMerged` (whether its branch is in its topic's), `worktreeHeads` (every worktree's, from one git call), `sayUnread` (the merges git couldn't read, in words), `stackDownAtHandoff`.
- **The watch:** `reading`, one pass over a topic's slices, and `nextReading`, the first with something to act on, both on what `loops/commands/watch-sources.ts` hands them; `formatReading`, one in words; `readHandoffOut` and `markSlice`, what an orchestrator then does; `lastWatch` and `watchDirOf`, a topic's pending actions and marks for one that acts on them.
- **Prompts:** `topicPrompt` and `slicePrompt`, on what `loops/commands/prompt-sources.ts` hands them of landing and the dispatcher; `headlessPrompt`.

The reading, the prompts and the stack load on their first call, since the lander and the slot count load the door on every pass; the reading and the prompts answer with a promise.

**Run by path,** each at its path under `loops/sessions/` until this topic's last part: the seal's `entries`. **Build starts by path:** `loops/store/brief-home.ts`, `loops/prompt.sh`, `loops/commands/stack.sh`, `loops/commands/backlog-front.ts`, `loops/dispatch/slice-budget.ts`, and until the last part `loops/sessions/session.sh` and `headless.ts`.

## What it must never know

- What a role's prompt, docs or model table say: agent roles knows. Build hands it facts and gets the text. Which model a slice steps up to is its `stepsUpTo`; what a first attempt is stored as is `redo-log.ts`'s own word.
- How a session is started or ended, a CLI's flags, an account's folder, a record's fields: sessions knows. A hook's event is asked of its `hookSession`. The watch reads its `sessionFacts`, and hands a record on whole. _Today: `slice-session.ts`, its launch._
- Which topic runs next, how many slices may run at once, whether a drain is on: scheduling knows. Build asks for a slot, and waits for one. _Today: `slot-wait.ts`, `slice-start-probe.ts`, `slice-session.ts`._
- The dispatcher's state or jobs.
- How work reaches the trunk, or which side projects exist: landing knows.
- How a check's log, a verdict, a cost row or a worker's processes are stored. Where the check log is, and what it says, is testing's; a review's blockers are review's.

## Others must never

- Read or write a hand-off, a watch file, a redo log or a slice's brief by path.
- Build or parse a slice's session name, branch, worktree or commit subject themselves.
- Reach past the door. `page.test.mjs` lists who still spells a hand-off's path, the watch's folder or a slice's record name by hand, each with its reason; the seal's `entering`, who still takes a module by its path.

## How to abstract here

Build knows a plan's pieces and where each is being built, never why it was picked or whether it may land. What a slice needs of a session, a slot, a model or a verdict is asked through that area's door or handed in by a front in `loops/commands/`; what others need of a slice (its name, branch, hand-off, state) leaves as a value. A new way to build a piece is a module behind the door, never a branch in the watch.

What is stored never changes with the code: a slice started by an older release is watched and rerun by a newer one, and the lander of either reads the other's hand-offs (`last-release.test.mjs`).

## Not here yet

Each stays where it is, takes the door, and waits:

- The workshop (new, rm, tidy, gc, recover, the stacks): a topic of its own.
- The lander (`loops/dispatch/lander*.ts`): after dispatch's page.
- `slot-wait.ts` starts the slot command at its path in `loops/dispatch/`: scheduling's last part moves it.
- `idle-command.ts`'s list of other areas' wait commands.
- A plan's fields (`loops/planning/slice-fields.ts`): planning's.

## Imports

The base (config, shared), and the doors of sessions, planning, roles, providers, messaging, attention, testing, usage and review. What the seal's `leaving` names goes with its part or its area's round.

## Receiving from agent roles

Arrived with RISA-4803; the prompts are asked of the door.

- `topic-prompt.ts` (rebuilt): the facts for the planner's, the orchestrator's and the builder's prompts, gathered from the row, the plan files, the store and the worktree. `risa prompt` stays a word: `loops/commands/prompt-front.ts` runs it.
- `slice-prompt.ts` (rebuilt): the same for a slice's agent, in this project or a side one.
- `slot-wait.ts` (rebuilt): the claim and the wait for a slot when a slice is picked up again, asked of scheduling once nothing refuses the slice and before its prompt is asked for. _Mistake: composing the prompt claimed the slot and waited._
- `slice-brief.ts` (moved, its command gone): its brief, from the plan's sections (`plan-sections.ts`) and what they cite of the PRD (`brief-citations.ts`), and how its commit subjects end (`brief-items.ts`, `commit-tail.ts`), whose words are `words.md`.
