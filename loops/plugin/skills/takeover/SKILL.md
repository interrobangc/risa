---
name: takeover
description: How to take over interrupted work. Open it when your prompt says you are taking over from, or continuing, a session or an agent that stopped (a restart, a crash, a usage limit, a hand-off), before any other step.
---

# Taking over

Commands are written `risa …`; where your prompt names the project's command or a branch prefix otherwise, use that. `<trunk>` is the trunk's name.

What the earlier session did is in the commits, the plan's _Status_, the worktrees and its jobs. Go on from there; never start over.

**Jobs first, for everyone:** `risa job list --mine`, before you run any check or landing again. A `running` one ends your one wait; read an ended one with `risa job show <id>`. Run neither again.

**A landing cut off midway** (an orchestrator, a builder): `risa land --resume prd/<topic>`, before anything else.

- With no journal it says so and changes nothing.
- Otherwise it finishes a landing that merged, or undoes one that didn't: land that again through every gate, as your landing mode says.
- On `ask` (exit 3) it changed nothing: ask the user, with its line.

## An orchestrator

Its slice agents may have stopped with the earlier session.

1. **Read _Status_, its _From the user_ part first:** those lines are the user's word, quoted, and stand above the rest. Then reconcile it with git. Git wins over a stale line, so correct _Status_ first:
   - `risa status` lists every `<topic>-<n>` worktree, dirty or clean; `git -C <the slice's worktree> status --short` shows what is uncommitted (`risa:wave`, _Where a slice is_: its worktree and branch, and the topic's, are in another project for a slice whose `Repo:` field names one; for it, run each git command below in that project's topic worktree, with that project's trunk and branches);
   - slice branches ahead of the topic's: `git log --oneline <the topic's branch>..<the slice's branch>`;
   - merges already in: `git log --merges --oneline <trunk>..<the topic's branch>`.
2. **Respawn each slice in flight** (a worktree whose branch isn't merged, with no live agent in ListAgents): one background agent each, with the prompt from `risa prompt slice <topic> <n> --continue`, by file as `risa:wave` says (_Start the wave's slices_). It picks up from the worktree's commits and uncommitted changes.
   - When that command says it waits for a slice slot, run it again in the background and spawn from its output once its notification comes.
   - **A headless slice** (a `slice-<topic>-<n>` the watch names, now dead): `risa slice <topic> <n> --restart` instead, and spawn no agent.
3. **Start the watch again:** `risa watch <topic> --wait`. Its marks and state carry over.
4. **A slice handed off but not merged** (_Status_ says so, or its branch is ahead with a clean worktree): its hand-off message is lost, so review it from its branch: the log, `git diff --stat <the topic's branch>...<the slice's branch>`, its acceptance criteria. When you need a hand-off to judge it (its check output, a criterion the diff doesn't show), spawn a `--continue` agent, which writes it again without rebuilding. Then merge in plan order.
5. **Follow the landing mode _Status_ records.** Summarise _Status_ and the topic's backlog items, then carry on: the slices in flight, the merges, the next ready wave.

## A builder

1. **_Status_ against git:** `git status --short` and `git log --oneline <trunk>..prd/<topic>`. Git wins: correct _Status_.
2. **Uncommitted work is the earlier builder's:** read it and go on from it. Never reset it.
3. **Carry on** with the first part that isn't done; on a fix topic with none in hand, with the next batch.

## A slice

An earlier agent worked in this worktree and was interrupted, or it ended after its hand-off and was restarted for a message. Before you write any code:

1. **Mailbox first:** `risa messages`. An undone fix request there (a CI failure, a review blocker sent after the hand-off) is the work: do it as `risa:wave` says (_For a slice_, _A fix request_), before anything else, then `risa messages --done <id>`. The steps below are for a slice with no such message.
2. **Its jobs:** re-attach to a `running` one with `risa job wait <id>`, by the wait `risa:check` gives your kind.
3. **Uncommitted changes are its work too** (`git status`, `git diff`): keep them unless they're broken.
4. **On an Opus rerun** stop here: its commits are to be reviewed, as your prompt says, not trusted.
5. **Read what it committed:** the log and `git diff` against the topic's branch. Check that against the acceptance criteria and finish what is missing. Don't start over, and don't redo committed work.
6. **Everything committed and `risa check` (or `--quick`) passes:** don't rebuild. Run whatever the slice's checks still need, and write the hand-off from the branch: its commits are the record.

## This project's steps

!`risa doc takeover --extras || true`
