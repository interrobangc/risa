# PRD: private-planning-3

> Items RISA-1207. Topic `private-planning-3`, after `private-planning-2` (the plan's home, `risa backlog plans`, the first readers). Moving the existing plans (`risa backlog to-store`) is cut to `private-planning-4`.

## Decisions

| Decision                                                                                                                                                                                                                                                                                                               | Why                                                                                                                                                                                                  | Source     | Cost to change later                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------- |
| The item is cut in two: this topic turns the writers on and teaches the last readers (`land.sh`, `rm.sh`, `landed.mjs`, `dispatch.mjs`); moving a project's existing plans with `risa backlog to-store` is a follow-on topic, `private-planning-4`                                                                     | the readers and writers alone are six slices; topics stay near six; this part is usable alone: with the setting on, new topics live in the store and planned ones stay in the repo, read by presence | preference | low: the follow-on's planner can recut            |
| With `inbox.planning` on, a topic planned from now on lives in the store: a plan worktree for a topic the trunk holds neither a PRD nor a plan for starts a store copy; a topic already in the repo stays there (a replan too) until the move                                                                          | the item: "the writers put PRDs and plans in the store"; by presence, as part 2 decided, so no running topic switches mid-run                                                                        | assumed    | medium: topics planned meanwhile are in the store |
| A worktree that recorded a pull base is a store copy for `plans save` and `status`, even before the store holds anything of the topic                                                                                                                                                                                  | a new topic's first save has nothing in the store to find it by                                                                                                                                      | assumed    | low                                               |
| PRD and plan worktrees are pulled when `new` cuts them, as slice worktrees already are                                                                                                                                                                                                                                 | the orchestrator and the planner edit the plan as a file; the readers of a worktree's plan stay unchanged                                                                                            | assumed    | low                                               |
| The prompts change only for a store copy: one line in the orchestrator's and the planner's prompt says the topic's PRD and plan are the store's, pulled and excluded from git, that every "commit" of them is `risa backlog plans save <topic>`, and that `land` of a plan branch with nothing committed lands nothing | the existing prompts say "commit _Status_" in many places; one rule over them keeps every other line, and the sample project's golden prompt unchanged                                               | assumed    | low                                               |
| `status-trim` and a fixes topic's appended slices need no code change: both edit the worktree's file, which is the pulled copy; the prompt's save rule covers their "commit both files"                                                                                                                                | the smallest version that fits; `--next` already counts the pulled history                                                                                                                           | assumed    | low                                               |
| `land` of a plan or PRD branch whose topic has a store copy refuses unsaved edits (naming `plans save`); a plan branch with no commits to land it prints that the plan is in the store and exits 0                                                                                                                     | today an empty branch is an error; a store planner's branch is often empty                                                                                                                           | assumed    | low                                               |
| `rm` refuses to remove a worktree whose pulled copy has unsaved edits, naming `plans save`, even with `--force`                                                                                                                                                                                                        | a removed worktree would lose them, as rotate already holds                                                                                                                                          | assumed    | low                                               |
| The shell readers read a store topic's plan through `risa backlog plans show <topic> <kind> --ref <ref>`, only with the setting on (as `new` does); off, the same git read as today                                                                                                                                    | one route, and no `backlog/` import in a module other fixtures load                                                                                                                                  | assumed    | low                                               |
| `dispatch.mjs` changes only inside `publishedPlan` (its region): a store topic's plan counts as published once the store holds it                                                                                                                                                                                      | a hot file of two running topics (fixes-tooling, asks-relay-2); without it the fleet never offers a store topic                                                                                      | assumed    | low                                               |

**Nothing asked:** the cut is the standing preference, the writers' switch is the item's own words, and no slice changes a project's config, a command a project's scripts read, or existing data (the move is part 4's). The skeptic's findings go below.

**Skeptic (go, s88):** a resumed plan branch with a committed plan stays a repo topic (slice 1 reads the worktree's HEAD too); a PRD branch with unsaved _Status_ refuses to land (slice 4); `rm --force` keeps the unsaved refusal (slice 5); slice 6 runs on opus. Declined: reading the last fetched store copy in `landedTopics` and `publishedPlan` (a fetch per call on dispatcher ticks, only with the setting on): a throttle is a later `fixes-perf` item, as part 1 decided for the backlog's reads.

**Check-plan flags kept:** slice 6 edits `loops/dispatch.mjs`, hot for the running `fixes-tooling` and `asks-relay-2`: one file, and only the body of `publishedPlan`, a region no other topic edits (_Rules across PRDs_), with its own new test file. Slice 3 adds one line of its own to `loops/prompts/plan.sh`, hot for the running `planner-context` (it started during this planning): a new line, after the one that writes the PRD and plan, in no region that topic edits; the line's text is computed in `loops/prompts/topic.sh`.

## Problem

Part 2 taught the tool to find a topic's planning in the private store, but nothing puts it there: the planner still commits its PRD and plan on the plan branch and lands them on the trunk, the orchestrator commits _Status_ on the PRD branch, and `land`, `rm`, the landed checks and the fleet's offer still read the plan from git, so a store topic would read as having no plan.

## Solution

With `inbox.planning` on, a newly planned topic's PRD, plan and history live in the store from the start. `new` pulls the store's copy into every PRD and plan worktree (a new topic gets an empty store copy); the planner and the orchestrator edit the files as today and save them with `risa backlog plans save` where they would commit; `land`, `rm`, the landed checks and the fleet's offer read a store topic's plan from the store. A topic already in the repo keeps working there.

## User stories

1. As a planner of a new topic in a project with the setting on, I want my worktree to hold an empty store copy, so that my PRD and plan go to the store when I save, never to the trunk.
2. As an orchestrator of a store topic, I want my PRD worktree pulled at start, so that I read and keep _Status_ in the store's plan.
3. As a planner or orchestrator of a store topic, I want my prompt to say that saving replaces committing the plan, so that _Status_, `status-trim`'s history and a fixes topic's appended slices all reach the store.
4. As a planner landing a store topic, I want `land` to refuse unsaved edits and to accept a branch with nothing committed, so that landing the plan never loses it or fails for want of commits.
5. As `land` on a PRD branch, I want the topic's title and its slices left read from the store's plan, so that the landing report and the done mark are right.
6. As `rm` and the landed checks, I want a store topic's slices left read from the store, and unsaved edits to hold a removal, so that a done topic is marked done and no edit is lost.
7. As the fleet, I want a store topic's plan to count as published, so that the topic is offered.

## Implementation decisions

### New store topics and the pulled worktrees

- `risa backlog plans pull <topic> --new`: as `pull` for a store topic; for a topic the trunk (`origin/<trunk>`, else `<trunk>`) and the worktree's HEAD hold neither a PRD nor a plan for, with the setting on, it records an all-empty base and the excludes and prints `new store topic: <topic>`; a repo topic prints today's `nothing to pull`. Without the setting, `--new` is today's pull.
- A recorded base makes the worktree a store copy: `save` writes from it (the first save creates the store's files) and `status` reads it, before the store holds anything.
- `new prd <topic>` and `new plan <topic>`, with the setting on, run `plans pull <topic>` (`--new` for a plan worktree) in the new worktree; a failed pull warns, as a slice's does.

### The writers' prompts

- With the setting on and `plans status <topic>` on the topic's worktree reading `saved` or `unsaved`, the orchestrator's and the planner's prompts carry one line: the PRD, plan and history are the store's copies in this worktree's plans folder, excluded from git; wherever this prompt says to commit them (_Status_, `status-trim`'s files, appended slices, "both files"), run `risa backlog plans save <topic> -m "<subject>"` instead; `land` of a plan branch with nothing committed lands nothing. Otherwise the prompts are today's, word for word.

### The readers

- `land`: the title and `mark_topic_done`'s plan come from `plans show` (with the setting on) at the branch or tip; a plan or PRD branch with a store copy refuses `unsaved`; a plan branch, with no commits past the trunk, prints `nothing on <branch> to land: <topic>'s plan is in the store` and exits 0.
- `rm`: `plan_of` for a gone worktree reads `plans show --ref <branch>`; a worktree whose `plans status` is `unsaved` is refused before anything is removed, `--force` too.
- `landed.mjs` `landedTopics`: a store topic's plan from the store, not the branch.
- `dispatch.mjs` `publishedPlan`: with the setting on, `plans show <topic> plan --ref origin/<trunk>`'s text (the store's copy for a store topic), else today's read.

## Testing decisions

- Unit and CLI tests with temp bare stores, `RISA_INBOX_STORE` and `RISA_CONFIG` in temp folders, as `backlog/plan-copy.test.mjs` and `loops/plan-store-readers.test.mjs` do. No test reads the real `~/.risa`.
- Each reader's existing tests pass unchanged (off means today); each slice adds its store-topic cases in one test file, a new one where the existing file is hot for a running topic. The sample project's golden prompt doesn't change.

## Out of scope

- `risa backlog to-store` moving the existing plans, and leaving no topic both in the store and the repo: `private-planning-4`.
- `status-trim` code, `rotate` (part 2 holds on unsaved), and the readers of a worktree's plan file (part 2).
- Rewriting old history.

## Notes

- Docs at landing (the orchestrator's): the plan's home and `plans` in the machinery and inbox docs, the planner's and orchestrator's handbooks naming the save; the changelog line for `pull --new`.
- The item's "a PRD worktree pulled at start" is `new prd`, so no `loops/prd.sh` edit (hot for asks-relay-2).
