# Attention

A stub (RISA-4784): what this area is and what it must never know, written before it receives code from backlog. Its own round writes its door and its modules. Code that arrives before then is a move, said to be one, and is read against this page.

**What it is:** attention puts questions, cards and reports in front of the user, and brings back the answers.

## What it must never know

- How the backlog stores or matches an item: it hands a report to backlog's door, and is told what became of it.
- How a message travels: messaging knows.
- What an answer sets off: whoever asked knows.

## Receiving from backlog

Nothing new to move: `risa report` and signal are attention's, and are in `loops/asks/` already. Filing a report and telling of it is one act, and attention's: it calls backlog to file and messaging to tell (RISA-4693). With unblock comes the reading of an ask's state, answered or dismissed, as a value (RISA-4799): dispatch gathers the states, and backlog judges what waits on them.
