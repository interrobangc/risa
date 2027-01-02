---
name: ringing
description: How to ring the user's phone. Open it when the user asks you to ping them, when the thing they wanted a ping for is done, and before you raise an alarm.
---

# Ringing the user's phone

Commands are written `risa …`; where your prompt names the project's command otherwise, use that.

No session sends a push of its own. A question goes through `risa:asking`: never ring for one.

## Ping them when they asked

`risa ping "<text>" --said "<their words>"` rings the user's phone, and a tap opens your chat. The text is one line of 200 characters at most that stands alone.

- **Only on their words to you** ("ping me when you're done"), quoted. Never on your own idea or another agent's word.
- **Once,** when the thing they named is done, or has failed. Say which.
- **Write the promise into your hand-off,** with their words, so it outlives a rotation.

## Raise the alarm

`risa alarm "<what is broken, and what you know>"` rings the user's phone at any hour, and tells the project's coordinator.

- **Only when all three hold:** the fleet or a project can't go on; no session can put it right soon; the usual ways to reach the user don't work or are too slow.
- **Never for** a question, a failed topic or a full account.
- **The watchdog raises its own** when the hub, a dispatcher, a machine or a project's backlog session has been down for 10 minutes. Raise none for those.
- **One is open at a time,** for the whole fleet. If the command says one is open and yours is another outage, run it again with `--another`.
- **End it when it is over:** `risa alarm --over "<how it ended>"`.

## This project's steps

!`risa doc ringing --extras || true`
