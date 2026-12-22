# Providers

A stub (RISA-4784): what this area is and what it must never know, written before it receives code from backlog. Its own round writes its door and its modules. Code that arrives before then is a move, said to be one, and is read against this page.

**What it is:** providers runs an agent CLI for a caller: it launches, resumes, sends to, stops and finds a session of one CLI, reads what that CLI wrote (turns, size, usage, login signs), and knows what an account is and how to log one in. Each CLI is one adapter behind one interface; a third CLI is one new adapter and nothing else.

## What it must never know

- What a role is or gets: launch takes the model, tools, drops and agent definitions as lists from the caller (who asked agent roles). _Mistake: the launch arguments choose by kind inside `session.sh`; settings per kind built twice (`host.ts`, `headless.ts`)._
- Mailboxes, topics, the tender, the hub: an adapter that must take mail into a turn or tell someone at a turn's end runs commands the caller hands in. _Mistake: the Codex driver claims, delivers and releases mail itself and wakes the tender._
- Where readings are kept: an adapter returns usage and size readings; the caller stores them. _Mistake: the driver writes usage's and context's files._
- Lanes, budgets and which account a lane gets: scheduling's placement. Providers knows what an account is, its links, login and env only. _Mistake: a record's account outranked a swap (RISA-1508)._
- The environment its starter happens to carry. _Mistake: an inherited `CLAUDE_CONFIG_DIR` opened sessions on the wrong account (RISA-4379)._

## Receiving from backlog

Claude's memory: its copy to the private store, its retirement, and the check that keeps retired memory off, for the Claude adapter (`backlog/PAGE.md`, RISA-4799). Not here yet. `risa backlog memory` stays a word: a front runs it.
