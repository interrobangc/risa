---
name: handoff
description: How to hand work to another session, and how a researcher lays out notes. Open it before you write a hand-off or a research note, rotate, act on the user's "hand off", or stop at a checkpoint with work left.
---

# Hand-offs

Commands are written `risa …`; where your prompt names the project's command or a branch prefix otherwise, use that.

The next session has only what is written down: the commits, the plan's _Status_ and your hand-off. Your prompt says when to hand off (its context limits, its wave rule) and any words a tool reads for.

**Stop what you started first.** Before any hand-off, rotation or bye, stop each program you started that outlives its command and that nothing still needs: a simulator or an emulator you booted (`xcrun simctl shutdown <device>`), a dev server, a browser. One you leave up on purpose goes in the hand-off with its stop command: the session that takes the hand-off owns it and may stop it. Leave alone what was running before you.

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

Only after a landing with waves left, or once the context hook says the session was compacted twice; then at the next point where the work is committed and its tests pass. Write _Status_ as above (_From the user_ first; each part's state; what is in hand, what surprised you, what is still running), save it, then `risa rotate`: the fresh session carries on from it, so say nothing after it. A fix topic's builder rotates after every landing, with nothing left too: the rotate closes the topic, or opens a fresh builder for the next batch.

## The backlog session's hand-off

When the user says "hand off" (from the phone too), ask nothing: whether to write a brief is your call.

1. **A brief, when you have work in hand or the user gave instructions with the hand-off;** otherwise none, and the new session starts blank. `risa rotate --self --brief-path` says where it goes. At most about 40 lines: what is in hand, what was decided, what is next.
2. **The user's directives first,** under a `## From the user` heading (from that message, or still standing from before): each line a quote, dated, never paraphrased; drop one they have since overridden. The next session carries them out before any poll.
3. **Research worth keeping** goes to `risa research` (`edit` or `append` a topic). The brief names each note it rests on (`risa research show <topic>`) and never pastes one.
4. **Say your last line, then run** `risa rotate --self --brief <that file>`, or `risa rotate --self` with no brief. A fresh session opens under the same name, model and Remote Control, and this one ends: do nothing after it.

## A coordinator's hand-off

It never rotates: no `risa rotate --self`, and no brief. When to hand off is its own call; no limit forces it. The two sizes below are the defaults: your project or machine may move them, and the context watch's reminders name the ones in force.

- **From 250k of context,** weigh it at each quiet point.
- **Hand off when** a big piece has just finished, or the next one needs little of what you hold; when you re-read things you already knew, or miss or mix up details; when your context is mostly finished work.
- **Carry on when** you are mid-release, mid-landing or mid-incident, or juggling threads a note would lose.
- **By 325k,** hand off at the next safe point, before the session is compacted.
- **Always** keep your notes current, so a hand-off is cheap at any time.

The hand-off itself:

1. Note each open thread, enough for a fresh coordinator to carry it on: `risa coordinator note "<text>"`.
2. Run `risa bye --hand-off` and do nothing after it. It ends this session and opens a fresh coordinator, which reads the notes.
3. If it lists open things instead, nothing was closed: settle them and run it again.

## A researcher's hand-off

When the user says so, or the context watch asks:

1. **Write any open note first** (_A researcher's notes_).
2. `risa rotate --self --brief-path` says where a brief goes. Write it there, the one file you write: what is in hand and the notes it rests on, by topic; never a note pasted.
3. `risa rotate --self --brief <that file>`. A fresh researcher opens under the same name.

### A researcher's notes

- **Written** with `risa research append <topic> "<text>"` (or `--from <file>`, a file outside the repository) and `risa research edit <topic> --from <file>`. **Read** with `risa research list` and `risa research show <topic>`.
- **A topic is an index note linking subpage notes.** The index `<topic>` holds a short summary and one line per subpage, naming it. Each subpage is its own note, `<topic>-<sub>` (lowercase words and dashes).
- **Add a subpage** when a thread grows past a few paragraphs, and its line in the index in the same turn.
- **What a lead can be opened on:** when the research is done, or the user means to put a lead on the area, write the subpage `<topic>-outputs`, with these `##` headings:
  - _Goal_: what the user wants, in their words, quoted and dated.
  - _Findings_: each with its evidence, and how sure you are.
  - _Ruled out_: what won't work or isn't wanted, and why.
  - _First bets_: what to try first, in order.

## At a checkpoint

Any other session that stops with work left hands off where all that matters is already written down: at a landing, at the end of a wave, or before a wait likely past an hour. Never in the middle of a step by choice. The brief, in the place the next session reads (the plan's _Status_, the item's notes):

- the task and its card, the user's answer word for word; what the card won't do;
- what is done, by area, with the commits, and how each was checked;
- what is left, in order, and the next command;
- each decision made without asking, and each question still open;
- what surprised you, and what not to try again;
- what is still running (jobs, CI runs, sessions you started, a program you left up, with its stop command).

## This project's steps

!`risa doc handoff --extras || true`
