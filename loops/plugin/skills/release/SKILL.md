---
name: release
description: How a release is started, watched and followed up. Open it before you start, propose or pass on a release (a ship, a staging cut, a promote), when a tag proposal is answered, and while a ship runs.
---

# Releases

Commands are written `risa …`; where your prompt names the project's command otherwise, use that. `risa doc ship` has the ship's phases, its record and how a failed one resumes. The user's standing orders on releases (version numbers, what is tagged when) are in the preferences (`risa backlog prefs show`, or the project's preferences file): read them first.

## Who may start one

- **The user:** by hand, on their word to you, by a standing order, or by a yes to a tag proposal. Staging cuts and promotes are theirs too. The coordinator runs it: `risa ship <version> --by user`.
- **The coordinator alone,** only when all of these hold: `risa ship <the next patch> --by coordinator --for <id>`.
  - It is for an urgent fix that has landed (a `fixes-urgent` item, or one an agent-started hotfix claimed) and shouldn't wait for the user's next tag.
  - The project's ship hooks deploy to no staging or production. If they do, it is a question for the user (`risa:asking`, or `risa doc asking`).
  - It is a patch, and no breaking change landed since the last tag.
- **Nobody else:** never a dispatcher, an orchestrator or a loop. A backlog session passes the user's word to the live coordinator; with none, it runs the ship itself.

Whatever else is on the trunk rides along.

## A yes to a tag proposal

The dispatcher's message says the user answered `"Tag v<x>"` and carries the exact request line for a ship task.

1. Check none is open: no `ship-v<x-y-z>` request pending or just opened in `risa session requests`, no `task-ship-` session in `risa status | grep -E '(task|backlog)-ship-'` (`backlog-ship-`: one opened before the names changed).
2. One is open: file nothing, and say so in your report. None: run the line as it stands, and confirm the task started (`risa:sessions`, or `risa doc sessions`).

With no coordinator live, the dispatcher opens the task itself.

## While it runs

- **One at a time:** start none while `.loops/.ships/.lock` stands in the main checkout.
- **Nothing is pushed to the trunk** until it ends: a landing, a hot one too, waits for it in the landing line, and the ship waits for the one under way. The coordinator tells the backlog session when its ship starts and when it ends (`risa message <project> --to backlog "<text>"`; `<project>` is the main project when yours shares its backlog session, as your prompt says).
- Run it as a job (`risa job start --label ship -- risa ship …`): your one wait (`risa wait any`) ends with it.

## After it

- **It failed:** its report names the phase and how to resume. Rerun your own as it says; it goes on from the first phase that hasn't passed.
- **It shipped:** its own report tells the user. No other project is asked to upgrade: tell one (`risa message`) only on the user's word. File your one-line report as for any act.

## This project's steps

!`risa doc release --extras || true`
