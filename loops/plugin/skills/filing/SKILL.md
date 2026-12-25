---
name: filing
description: How to file a report, a fault or a new item in the backlog. Open it when a message opening "Report (" reaches you, when you have a fault of your own to file, or before adding a backlog item.
---

# Filing reports and items

Commands are written `risa …`; where your prompt names the project's command otherwise, use that. Your prompt says whether a report is yours to file.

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

The command never picks one. `risa doc backlog "Fix topics"` names the project's own, by urgency or kind; where it has none, take the `fixes-<kind>` list in `risa prompt backlog --guide`. Unsure between two urgencies, take the lower.

## An item that isn't a report

1. `risa backlog similar "<title>"`: a note on the item it already is (`risa backlog note <id> "<text>"`), or `risa backlog reopen <id> --why "<text>"` for a finished one (`--prd <topic>` when its own takes no more work), beats a second item.
2. Else `risa backlog add <type> "<title>" --prd <topic> --status triaged --note "<why, with the user's words quoted>"`. It stops at a look-alike; `--anyway` only once you have read it.

## This project's steps

!`risa doc filing --extras || true`
