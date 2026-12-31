---
name: filing
description: How to send or file a report, a fault or a new item in the backlog. Open it when you have a fault or a slow step to report, when a message opening "Report (" reaches you, or before adding a backlog item.
---

# Filing reports and items

Commands are written `risa …`; where your prompt names the project's command otherwise, use that. Your prompt says whether a report is yours to file.

## Sending a report

For every session but the backlog's and the coordinator's own filing: a fault or an inefficiency goes to the project's backlog session.

`risa report "<what>" --evidence "<text>" --workaround "<text>"`

- **Even one you worked around,** or one a helper agent of yours found: it doesn't report, you do.
- **An inefficiency** (a slow step, a wasted wait, redundant work, a repeated manual rescue) adds `--kind inefficiency`.
- **A fault in Risa itself,** outside Risa's own repository, adds `--risa`.
- **One whose fix lies upstream** adds `--upstream`: the user hears of it.
- **Already reported or unreachable,** it says so: carry on.

## A report, or a fault of your own

`risa report file <message id> --prd <fix topic>` files a report from the mailbox and marks its message done: run no `messages --done` after it. A fault you found yourself: `risa report file "<what>" --evidence "<text>" --workaround "<text>" --prd <fix topic>`.

It ends in one place:

- **An item it surely is** (the same title, or the same `[signal …]` tag): an open one gets a note; a finished one is reopened, unless the reporter's release didn't have the fix yet, which gets a note.
- **Exit 3, nothing filed:** it only looks like the items listed, or the match was dropped or isn't the only finished one. Read them (`risa backlog show <id>`), then run it again: `--on <item id>` when it is one of them, `--new --prd <fix topic>` when it is none.
- **No match:** a new triaged bug in `--prd`.

"No undone message" means another session filed it first: carry on. Any other failure leaves the message undone: run the same command again, and nothing is filed twice.

## A fault in Risa itself

That is a Risa command, the dispatcher, the sync, or a check, CI or landing step Risa runs, not the project's own code.

- **In Risa's own repository** it is filed like any other, never with `--risa`.
- **In any other project** it is forwarded to Risa's backlog and filed nowhere here, your own Risa faults too: `risa report file <message id> --risa`.

A report its sender marked upstream is already in the user's digest: file it the same.

## Which fix topic

The command never picks one. `risa doc backlog "Fix topics"` names the project's own, by urgency or kind; where it has none, take this list, the first that applies in this order (a tie-break for triage only; `plans/fixes-rules.md`). First, in every project, `fixes-urgent`: what the user wants very soon, with nothing broken (real breakage is a hotfix: `risa:sessions`, _Which kind_). No such row yet: `risa backlog prd add fixes-urgent` makes it, a standing topic its first item starts; an older one that isn't `standing` takes `risa backlog prd set fixes-urgent flags+=standing`.

1. `fixes-bug`: wrong behaviour or data.
2. `fixes-perf`: speed and load.
3. `fixes-ui`: look, layout, wording, flow.
4. `fixes-tooling`: scripts, checks, tests, flakes.
5. `fixes-nit`: a small tidy users won't notice.

Unsure between two urgencies, take the lower.

## An item that isn't a report

1. `risa backlog similar "<title>"`: a note on the item it already is (`risa backlog note <id> "<text>"`), or `risa backlog reopen <id> --why "<text>"` for a finished one (`--prd <topic>` when its own takes no more work), beats a second item.
2. Else `risa backlog add <type> "<title>" --prd <topic> --status triaged --note "<why>"`. It stops at a look-alike; `--anyway` only once you have read it.
3. **On the user's words,** first `risa:asking`, _An order that isn't finished_. Then the `add` also takes all three of `--said "<their words>"`, `--filled "<what you filled in>"` and `--open <a<n>>`, the last two `nothing` where there is none. `--open` is the question you filed with `risa ask`: the item is blocked on it, and no builder starts before the answer. On an item that exists already, note the three, and block it on an open one: `risa backlog set <id> waits=a<n>`.

## This project's steps

!`risa doc filing --extras || true`
