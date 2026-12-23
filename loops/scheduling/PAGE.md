# Scheduling

A stub (RISA-4784): what this area is and what it must never know, written before its own round. Its own round writes its door and its modules. Code that arrives before then is a move, said to be one, and is read against this page.

**What it is:** scheduling decides what runs next, and where: what can start, which goes first, how many lanes there are, and which machine and account a lane gets.

## What it must never know

- How the backlog or its ranks are stored: it is handed parsed rows and ranks.
- How a session is started or ended: sessions knows.
- What an account is or how one logs in: providers knows.

## Receiving from backlog

The rank overlay, in `rank-overlay.ts` (RISA-4799): it applies a project's ranks to the facts of the pick, the order, the holds and a lower lane cap. A move: no line of the applying changed. The rank records are backlog's, read through its door; the highest cap stays with fleet and dispatch until this area's round.

The checkpoints due, in `checkpoint-due.ts` (RISA-4799): which held follow-on topics may be put to the user now that what they follow is done. A move from `loops/store/`: no line of the deciding changed. `land.sh` runs it by path.

## Receiving from providers

The choice of an account, in `account-choice.ts` (RISA-4804): which one a start opens on, a slice, a lane and an automatic swap take, and the lanes a swap unpins. A move: no line of the choosing changed. It asks providers' door what an account is, and is handed the readings, the drain lines and the budgets.
