# Build

A stub (RISA-4803): what this area is and what it must never know, written before it receives code from agent roles. Its own round writes its door and its modules. Code that arrives before then is a move or a rebuild, said to be which, and is read against this page.

**What it is:** build builds a topic from its plan: its worktree, its slices or parts, and the stack they run on.

## What it must never know

- What a role's prompt, docs or model table say: agent roles knows. Build hands it facts and gets the text.
- How a session is started or ended: sessions knows.
- Which topic runs next, or how many slices may run at once: scheduling knows. Build asks for a slot, and waits for one.
- How work reaches the trunk: landing knows.

## Receiving from agent roles

Not here yet (RISA-4803).

- The facts for the planner's, the orchestrator's, the builder's and a slice's prompts, gathered from the plan, the row, the store and the worktree. `risa prompt` stays a word: a front runs it.
- The claim and the wait for a slot when a slice is picked up again, asked of scheduling, before its prompt is asked for. _Mistake: composing the prompt claimed the slot and waited._
- A slice's fields, read from its plan, and its brief.
