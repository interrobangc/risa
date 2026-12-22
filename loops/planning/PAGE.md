# Planning

A stub (RISA-4784): what this area is and what it must never know, written before it receives code from backlog. Its own round writes its door and its modules. Code that arrives before then is a move, said to be one, and is read against this page.

**What it is:** planning turns a topic into a plan others can build from: it keeps where a plan lives and its working copies, reads its parts and their size, and holds the card the user answers before it.

## What it must never know

- How the backlog stores its items and topics: it asks backlog's door, and hands in which topics have a plan.
- What runs next, or on which machine: scheduling knows.
- How an ask is stored or delivered: attention knows.

## Receiving from backlog

Plans (`backlog/PAGE.md`, RISA-4799), moved as they were:

- `plan-home.ts`: a plan's home, the private store or the repo, and which topics have one there. `plan-copy.ts`: its copy in a worktree. `plan-sync.ts`: a branch's plan files through a sync, run by path.
- `status-trim.ts`: the trim of a plan's _Status_, which reads the same columns.
- `risa backlog plans` stays a word: `loops/commands/backlog-front.ts` runs it.
- `plans-move.ts`: the plans' half of the one-time move to the store (`risa backlog to-store`), and which topics are too busy to move. `loops/commands/backlog-moves.ts` joins it to the backlog's half and hands in who claims a topic. It goes when every project is on the hub.
