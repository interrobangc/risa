---
name: lanes
description: How lanes are kept moving. For the coordinator, open it when the dispatcher or the tender writes to you, or a lane is stalled, stuck or ended, or an account nears its limit. For the tender, open it before you take an item its list prints.
---

# Keeping lanes moving

Commands are written `risa …`; where your prompt names the project's command otherwise, use that. Your prompt says what is yours to decide and what is the user's.

The coordinator reads down to _The tender's items_; the tender reads that section.

## A message from the tender or the dispatcher

Each opens `The tender: ` or `The dispatcher: `; the mailbox shows only the project and machine it came from.

- **It names an ask:** a question that is yours before the user's (a session that looks stuck, or is over its context limit). It reaches the user by itself an hour after you got it, so act before then or let it go.
  - The answer is clear from the lane's state: `risa answer <id> "<option>" --settled`, `rotate it now` included. These settle even when marked for the user.
  - It is the user's (the never list): `risa asks --to-user <id>`.
- **Any other** (a dispatcher it couldn't restart, a report it filed that says work is stopped or lost, with the item's id, a question of its own) is a peer's: decide, heal or have it fixed, and ask the user only as your prompt allows.

Report the act as any other.

## Heal a stalled lane

A stalled lane, a landing wait, or a dead or stuck piece of tooling, whether you find it (`risa status --short`, the tender's and the dispatcher's reports, the tender's hand-overs) or the backlog session passes it on.

1. **Check that none is open on the same fault.** On one you found yourself, tell the backlog session in a line first (`risa message <project> --to backlog`; `<project>` is the main project when yours shares its backlog session, as your prompt says).
2. **Answer a stalled lane's question yourself,** `rotate it now` included.
3. **Code must change:** a hotfix session you open for real breakage alone (lanes stalled, data at risk, the trunk or a release broken) or on the user's word "hotfix", else an item in its fix topic (`risa:sessions`); never your own edit.
4. **Never tell a lane to wait with nothing to do:** name the blocked step and the work it does meanwhile.
5. Report each act.

## A lane the dispatcher ended

Idle lanes are the dispatcher's (its reports come from `lane-idle`). It nudges a session idle 15 minutes, and ends one still idle after that, one that waits on a question, and a builder idle an hour.

- **Not idle:** one whose last turn never ended (a refused login, a limit, the network). The stuck check reports it.
- **Parked:** a worktree nobody is in and nothing is about to bring back (on hold, signed off, landed, on a named wait) holds no lane, and keeps its hot files. Back, it waits its turn: never raise the cap for it.
- **Ended:** its topic is down. The worktree and branch are kept, it holds no lane, and its hot files are still its own. `risa status` lists it with what brings it back.
- **What brings it back,** in its worktree, first in the queue when no lane is free: its question answered, its wait's end, a message from a session or the user, or a new item. `risa dispatch --wave-go <topic>` brings it back now.
- **A session that couldn't be ended** is reported, and is yours to heal.
- **A small follow-up to a topic that is down or closed** never goes to its old session reopened. One for real breakage is `risa hotfix <name> --open --item <id> --follows <topic>`, which runs on that topic's builder's model; any other is an item, in that topic while it is down (which brings it back), else in its fix topic.

## An account near its limit

Never park work until an account's reset, by your order or by leaving it.

- **What the user waits to see or try** moves at once to an account with room.
- **Any other session** hands off at its next safe point rather than sit idle for hours: resumed after a long wait, it reads its whole context again, where a fresh one starts small.
- **The dispatcher moves an orchestrator or a planner by itself** once its account is at its limit, and it goes on there at once. Before that, or under a lock on the full account, the move is yours to get going: a lock, and the account new sessions open on, are changed on the user's word.
- **Only with no room on any account** does work wait. Say in your report what waits, and until when.

## The tender's items

`risa tend` lists each item with its step and the line to run. Do the step, then mark it (`risa tend --mark <key> <mark>`) and file a one-line report (`risa ask --topic tender --report "<what you did and why>"`, never pushed), except where the step says otherwise.

- **`nudge`:** find the session by its name with ListAgents and SendMessage it the item's line, word for word. If that fails: `risa message <project> --to <its session> "<line>"`. Mark `nudged`. A nudge goes once: `tend` hands the stall up if it is still open after the wait. One for session `coordinator` names a message it left undone: SendMessage `coordinator (<project>)`, else `risa message <project> --to coordinator "<line>"`; it goes once per message.
- **`answer`:** run the item's line (`risa answer <id> "close it out"`, then the report it names). Mark `answered`. The close-out answer is the one route to closing a topic.
- **`restart`:** run the item's line (`risa dispatch --restart`, after `risa tend --stop-stuck <pid>` for one stuck). Mark `restarted`.
- **`to-user`:** a line that is `risa asks --to-user <id>`: run it, and the question reaches the user as any other. Any other line is a question of your own, for where your prompt says. Mark `handed`.
- **`to-coordinator`:** run the item's line (`risa asks --to-coordinator <id>`, or a `risa message` to the project, which the coordinator reads). Mark `handed`. No report: the coordinator reports what it does with it.
- **`file`:** the item's text is a report. Choose its fix topic (`risa:filing`, _Which fix topic_): the lower urgency when unsure, never an urgent topic yourself. Run the item's line with it (`risa report file <id> --prd <fix topic>`), which marks the message done too: no mark, no report. When it says work is stopped or lost, file it at normal urgency and send the coordinator one line opening `The tender: ` and naming the item's id.
- **`read`:** the item's text is a message sent to you (`--to tender`). Act on it as your prompt's rules allow; an answer goes back with `risa message --reply <id> --box own "<text>"`. Then run the item's line (`risa tend --done <id>`): no mark, no report.
- **`ingest`:** run the item's line (`risa backlog ingest`): no mark, no report. Triage of what it files is the backlog session's.

## This project's steps

!`risa doc lanes --extras || true`
