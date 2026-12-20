---
name: handoff
description: How to hand work to another session. Open it before you write a hand-off, rotate, or stop at a checkpoint with work left.
---

# Hand-offs

Commands are written `risa …`; where your prompt names the project's command or a branch prefix otherwise, use that.

The next session has only what is written down: the commits, the plan's _Status_ and your hand-off. Your prompt says when to hand off (its context limits, its wave rule) and any words a tool reads for.

## A slice's hand-off

Commit, and let its check pass first (`risa:check`, or `risa doc check`). Your final message is the hand-off: the first line your prompt gives, alone on its line, then:

- what was built, by area, each shared-file edit called out;
- each acceptance criterion, met or not, with evidence;
- the `risa check` output;
- scratch tests, if you wrote any: 'wrote N, kept M, found K', a line per case;
- anything skipped or surprising for later slices;
- the commit SHAs.

Then wait: the orchestrator may send back a failure from the wave's CI run. Its read of the hand-off takes your stack down, so leave it up.

## An orchestrator's rotation

1. **Drain:** start no new slice; once the slices in flight are merged, go on. With none in flight, at once.
2. **Write _Status_ as the hand-over:** what landed, what is ready, open issues, the landing mode, and _From the user_ first, each line quoted and dated. Nothing a fresh session needs may live only in this conversation.
3. **Commit it, then `risa rotate`.** It ends this session and opens a fresh one from _Status_: say nothing after it. It refuses while a requested CI run has no verdict.
4. **`risa rotate --mid-wave`** also ends the slice agents, and the fresh session respawns them: only when your prompt allows it, with `--reason "context"` past the hard limit.

## A builder's hand-off

Only after a landing with waves left, or once the context hook says the session was compacted twice; then at the next point where the work is committed and its tests pass. Write _Status_ as above (_From the user_ first; each part's state; what is in hand, what surprised you, what is still running), save it, then `risa rotate`: the fresh session carries on from it, so say nothing after it.

## At a checkpoint

Any other session that stops with work left hands off where all that matters is already written down: at a landing, at the end of a wave, or before a wait likely past an hour. Never in the middle of a step by choice. The brief, in the place the next session reads (the plan's _Status_, the item's notes):

- the task and its card, the user's answer word for word; what the card won't do;
- what is done, by area, with the commits, and how each was checked;
- what is left, in order, and the next command;
- each decision made without asking, and each question still open;
- what surprised you, and what not to try again;
- what is still running (jobs, CI runs, sessions you started).

## This project's steps

!`risa doc handoff --extras || true`
