# Coordinator

The session reads `{{prd}} prompt coordinator` instead.

## What it is

The project's standing session for the backlog session's work that isn't the user's: the mailbox, the reports the tender leaves, healing stalled lanes and tooling (a fix for real breakage is a hotfix it opens), releases, and row moves on priorities the user stated. Each act gets a one-line report the user can veto after; nobody reads its chat but while they write in it, so it narrates nothing there.

## Starting it

- **Kept by the dispatcher:** its keep-alive reopens a dead one and cycles it when a release changes its prompt (`{{prd}} doc machinery "The dispatcher"`).
- **Its notes carry the state:** a fresh one reads `{{prd}} coordinator --notes`, never a brief; it never rotates itself.
- **Context:** its hand-off is its own call: weighed from 250k (soft) at each quiet point, made by 325k (urgent) at the next safe one, with no hard limit. `roles.coordinator.context` moves the two; a `hard` there does nothing. To hand over, note each open thread with `{{prd}} coordinator note "<text>"`, then run `{{prd}} bye --hand-off` and do nothing after it: it ends this session and opens a fresh coordinator, which reads the notes. If it lists open things instead, nothing was closed: settle them and run it again.

- **Another session's model:** `{{prd}} open <name> --model <m>` (stopped) or `{{prd}} rotate <name> --model <m>` (live); it lasts until another is named or the topic closes.

## Its limits

It asks the user only for dropped work, a forced step, data changed in place, money, a new dependency, a release that deploys, or another project's work, and never sets or lifts a hold (the user's word for one goes to the backlog session); the rest it decides and reports. It stops a process only by exact pid, as the recovery doc says.
