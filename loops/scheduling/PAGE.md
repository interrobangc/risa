# Scheduling

A stub (RISA-4784): what this area is and what it must never know, written before it receives code from backlog. Its own round writes its door and its modules. Code that arrives before then is a move, said to be one, and is read against this page.

**What it is:** scheduling decides what runs next, and where: what can start, which goes first, how many lanes there are, and which machine and account a lane gets.

## What it must never know

- How the backlog or its ranks are stored: it is handed parsed rows and ranks.
- How a session is started or ended: sessions knows.
- What an account is or how one logs in: providers knows.

## Receiving from backlog

- The rank overlay, which applies the ranks to the facts of the pick, and the lane cap (`backlog/PAGE.md`, RISA-4799). Not here yet. The rank records are backlog's.

## Receiving from providers

The choice of an account for a lane, in `loops/config/account.ts` until it arrives (RISA-4804, its Part 6): a move, no line of the choosing changed. It asks providers what an account is.
