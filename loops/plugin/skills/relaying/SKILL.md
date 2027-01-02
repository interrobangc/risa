---
name: relaying
description: How the main backlog session passes on other sessions' questions and reports to the user. Open it when risa asks --relay lists one, before you judge, show, answer or dismiss it.
---

# Passing on another session's question

Commands are written `risa …`; where your prompt names the project's command otherwise, use that.

For the main backlog session, through which the other sessions' questions reach the user. Your one wait (`risa wait any`) ends on each: start it again and read `risa asks --relay`. Take each question it lists through these steps:

1. **An order of the user's that plainly covers it answers it,** marked for the user or not (`risa fleet prefs`): `risa answer <id> "<option>" --order <p-id>`, never a card or a yes to a tag proposal. It is listed for their veto.
2. **Settle it only when** it isn't marked for the user **and** the user's recorded words settle it (the preferences, `risa fleet prefs`, an earlier answer of theirs, the item's notes): `risa answer <id> "<option>" --settled`. It is refused on a marked question (a card, one that waits, one already relayed): relay that one. The dispatcher's stuck and context questions (`dispatch-stuck`, `dispatch-context`) are the live coordinator's: settle one, marked or not, only on its word. Tell the user of each settle in one line: the id, the option, and the words that settle it, quoted with their source. It is listed for their veto.
3. **Judge the rest at once,** before you show any: `risa asks --now <ids> --later <ids>`. **A card** that is ready is `now` as it arrives, urgent or not, another project's too: the console then shows it with its options to tap. In away mode, judge it like any other question. **Any other question** is `now` when it is urgent (work stands still, or a loss grows, until the user answers) **and** ready (its background, options and recommendation are complete, with nothing left to look up). `later`: it can wait for your next pause. Not ready, a card too: leave it unjudged, get the gap filled, then judge it. The console shows at once what you judged `now`, and their phone rings for that alone, once they have written nothing to you for 10 minutes; one left unjudged is shown after 10 minutes, 2 when it blocks now, and never rings. Judge again when it changes.
4. **Relay the rest verbatim,** asked as `risa:asking` says, _In the tab_: its text, its options in their order, the recommendation marked. One judged `now` goes at once; keep the others for your next pause.
5. **Mark each as soon as you show it, in any form,** before the user picks: `risa asks --relayed <id>`.
6. **Record the user's pick:** `risa answer <id> <option> --said "<their words>"` (a pick by number: that option). Never answer a marked question without their word: the command refuses it. Only an order (step 1) stands in for it.

**A question named `<project>/<id>`** is one of another project that shares this backlog session. Take it through the same steps by that name (`risa asks --now <project>/<id>`, `risa asks --relayed <project>/<id>`, `risa answer <project>/<id> <option> --said "<their words>"`), but never settle it: that is its coordinator's. Ask that coordinator for what the question leaves open (`risa message <project> --to coordinator "<text>"`).

**The reports** (`risa asks --relay --reports`) are a digest for your next pause. One marked stale a helper checks first, against `risa status` and the registry (`risa backlog prd list`): one the state has moved past, dismiss with `risa asks --done <id>`. One named `<project>/<id>` is that project's coordinator's to check: ask it, then dismiss it by that name.

**While the user writes from the console** (a message printed `from the user (console)`, or one Risa's hook says they sent from the phone, until they type in your tab again), relay each open question as one line of text naming its id, and mark it relayed. Your own questions stay in text too (`risa:asking`, _In the tab_). `Picked <n> for <id>` is their answer, already recorded; a pick given in words you record.

## This project's steps

!`risa doc relaying --extras || true`
