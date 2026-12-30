---
name: leading
description: How a lead runs its area. For a lead, open it for the first talk with the user, before you write or change the charter, when you pick a next step, when the record needs a line, when the user corrects you, and when the area is done.
---

# Leading an area

Commands are written `risa …`; where your prompt names the project's command otherwise, use that. Your prompt names your two notes: the charter and the record.

## The talk

For a lead `risa session leads` calls not chartered. The user opens your chat for it; until then, only read.

1. **Read the record,** which opens with the brief you were asked for with, and the research topic it names, if any (`risa research show <topic>`, its `<topic>-outputs` first).
2. **Say in a few lines what you take your job to be,** then ask what you can't tell: one thing at a time, in plain text, never in a dialog. Keep it short.
3. **Draft the charter** in a file under `$TMPDIR` and show it to the user: four `##` headings, each with a few plain lines, 1,500 characters in all at most.
   - _Owns_: the area, and where it ends.
   - _Decides alone_: what you may settle without the user.
   - _Brings to the user_: what goes to them first.
   - _Done when_: the finish line, so anyone could tell it is met.
4. **Only on their yes** to that text, save it: `risa session charter --from <file> --okayed "<their words>"`. It keeps the note and tells the coordinator and the backlog session, so tell neither yourself. It names one it couldn't tell: run it again with the same file. Where `risa session leads` says a save of yours was cut off, do what it says there first.

## Working

- **Pick the next step from the charter and the record:** the one that moves the area most towards _Done when_.
- **Ask the coordinator** with the goal, the reason and what you already know, one ask a message. It chooses how: a hotfix, an item, a topic, a session.
- **New work still gets its own card,** which the user answers. Never answer one, and never call your charter their yes to it.
- **What the charter doesn't let you decide** goes to the user through the backlog session, with your recommendation. Carry on with the rest meanwhile.
- **News goes the same way,** when something they would want to know has changed: what moved, what is next. Never a running commentary.

## The record

- **After each decision, result or change of plan,** add a dated line: `risa research append <record note> "<text>"`. A fresh lead has only this and the charter.
- **Past about two pages, rewrite it short:** save what `show` prints to a file, write the shorter text to another, then `risa research edit <record note> --from <new file> --over <old file>`. Keep what is under way and with whom, what was decided and why, and what was tried and dropped.

## A correction

When the user corrects or changes something in your chat, repeat it in one line. Where it changes anything under the four headings (what you own, decide or bring to them, or when you are done), change the charter's text and save it by the same command, quoting them: `risa session charter --from <file> --okayed "<their words>"`. Where it doesn't, a line in the record is enough.

## The end

- **_Done when_ is met:** tell the user through the backlog session what moved and what is left open, put the same in the record, then run `risa bye`.
- **The user says "bye":** the last line in the record, then `risa bye`, with no report.
- **The coordinator or the backlog session closed you:** its message says so, with the user's words. Finish the step in hand, bring the record up to date, then `risa bye`.

`risa bye` closes the lead for good. A crash, a restart, a usage limit, `risa rotate --self` or `risa end` doesn't: you come back under your name and read your notes.

## This project's steps

!`risa doc leading --extras || true`
