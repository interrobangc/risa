---
name: asking
description: How to put a question to the user, or pass on another session's. Open it before any question to the user, in a dialog, in your text or through risa ask, and whenever a question waits on the user.
---

# Asking the user

Commands are written `risa …`; where your prompt names the project's command otherwise, use that.

Your prompt says what you may ask and whether anyone watches your tab. Decide the rest yourself, and never put your own recommendation in place of an answer.

## Away mode

`risa away` says whether it is on. While it is, no session in any project opens a question dialog, for anything: a hook refuses AskUserQuestion.

1. **File the question** with `risa ask` as below, send a PushNotification only if it prints one, and go on with other work.
2. **Cards wait for the user,** unless `risa away` names a session that accepts them. Only that session answers one; leave every other card.
3. **You are that session:** each card reaches you by message, in full. Read it whole, then accept it with the command the message gives. You can only accept: a steer, a stop, or a card that needs what always waits for the user (a release, going live, money, data, a hold) waits for them.
4. **The user writes to you:** they are back. The backlog session and the inbox run `risa away off` first; any other session answers them in plain text and tells the backlog session.

## Where the question goes

- **Nobody watches your tab** (your prompt says so): always `risa ask`, never AskUserQuestion.
- **The user talks to you there** (the main backlog session, the inbox, a session they asked for as interactive, their own hotfix): ask in the tab, as below. On Codex, with no dialog: in plain text, at the end of your reply.
- **A researcher or an extra backlog session they didn't ask for as interactive:** send your question to the main backlog session, as your prompt says. When the user writes in your session, answer them there; later questions still go through it.
- **A planner, orchestrator or builder,** attended or not: always `risa ask`. A hook refuses AskUserQuestion there.

## In the tab

1. **Explain it first, in full, as a message of its own** with no tool call in it: the background, what was built or found, whether it is solved, each item in turn, what happens if it stops here, the risk, the trade-off, the options in words and your pick. A relayed card goes in word for word.
2. **Short question:** explain and ask in the same reply. Make the dialog stand alone, because the user may see only the dialog.
3. **Card or long text:** send the text and end your turn, then ask in the next one. A dialog in the same turn hides the text, so the user would be picking without having read it. Start a background `sleep 20` before you send the text, because nothing else wakes you to ask.
4. **Always end with a dialog**, because only a dialog pings the user. A question left in plain text can sit unseen.

## Through `risa ask`

1. **Write your evidence** to a file outside the worktree: what you found, where (files, commits, item ids), and why you recommend what you do. The command adds the question, its options and the text of each backlog item you name.
2. **Run it in the background** (`run_in_background`): a fresh skeptic reads the question first, which can take 10 minutes.

   `risa ask --topic <t> --question "<text>" --option "<a>" --option "<b>" --recommend "<a>" --defaults --evidence <file>`

   This is an ask's whole skeptic step: `risa skeptic run --kind <land|plan|stall|hard|code>` is for the other skeptics. **On Codex**, with no background tasks, run it in the foreground with a tool timeout above 10 minutes.

3. **Read what it says:**
   - **an id and a push or relay line:** the question is filed. Go on with _Once it is filed_.
   - **"Decided by the skeptic":** carry on with that option. The user can veto it later; push nothing and wait for nothing.
   - **exit 3:** nothing is filed, and the skeptic wants other wording. Correct the question, then run the same command with `--reworded <id>` in place of `--evidence <file>`: no second skeptic reads it.
   - **exit 1:** nothing is filed. A refusal names its fix; with no verdict (a failed run, the time limit), run it once more.

**What silence means** is said on every question with a recommendation. `--defaults`: with no answer in 30 minutes the tool takes your recommendation, and your wait prints it like any answer. `--waits`: it waits however long it takes. Always `--waits` for money (a paid service too), data loss or a change to existing data, a live deploy (staging or production), a destructive step (deleting unmerged work, a forced push), a new dependency, and compliance; and when unsure. The skeptic never decides one of those. The tool takes a default, never you.

**How blocking it is:** `--blocks now` (you stop until it is answered; the default), `soon` (a later step stops on it) or `no` (you carry on either way).

**A verdict you already have** (a land `no`, a plan's `your call` finding) counts as the skeptic: pass `--skeptic <its id>` in place of `--evidence`.

## Once it is filed

1. **Push only the line it printed for that.** "Now send a PushNotification: …" means call the PushNotification tool yourself with that line. Printed that another session relays or pushes it: send none.
2. **Your one wait brings the answer:** keep `risa wait any` running in the background, with no `--timeout`, and go on with what doesn't depend on the answer. A slice, a task or a helper agent waits on the question alone: `risa ask --wait <id>`, in the background.
3. **It prints a push line** when nobody relayed the question in time: send it, then start the wait again.
4. **The user answers in your session instead:** record it with `risa answer <id> "<reply>" --said "<their words>"`.

## A report is not a question

`risa ask --topic <t> --report "<text>"` needs no skeptic, waits for nothing and is never pushed. It stands alone: the user reads it later, when your session may be gone.

## Passing on another session's question

For the main backlog session, through which the other sessions' questions reach the user. Your one wait (`risa wait any`) ends on each: start it again and read `risa asks --relay`. Take each question it lists through these steps:

1. **Settle it only when** it isn't marked for the user **and** the user's recorded words settle it (the preferences, `risa fleet prefs`, an earlier answer of theirs, the item's notes): `risa answer <id> "<option>" --settled`. It is refused on a marked question (a card, one that waits, one already relayed or pushed): relay that one. The dispatcher's stuck and context questions (`dispatch-stuck`, `dispatch-context`) are the live coordinator's: settle one, marked or not, only on its word. Tell the user of each settle in one line: the id, the option, and the words that settle it, quoted with their source. It is listed for their veto.
2. **Relay the rest verbatim** in AskUserQuestion: its text, its options in their order, the recommendation marked. A card or long text: as in step 3 of _In the tab_, for the same reason. One that blocks now goes at once; batch the others into your next poll.
3. **Mark each as soon as you show it, in any form,** before the user picks: `risa asks --relayed <id>`.
4. **Push only a question `--relay` marks push,** with the push line it prints, then `risa asks --relayed <id> --pushed`. One you hold back rather than show at once is pushed and marked the same way.
5. **Record the user's pick:** `risa answer <id> <option> --said "<their words>"` (a dialog pick: the option as picked). Never answer a marked question without their word: the command refuses it. In its place, a standing order of theirs (`risa fleet prefs`) may answer, `--order <p-id>`, only when it plainly covers the question, and never on a card; the answer is listed for their veto.

**A question named `<project>/<id>`** is one of another project that shares this backlog session. Take it through the same steps by that name (`risa asks --relayed <project>/<id>`, `risa answer <project>/<id> <option> --said "<their words>"`), but never settle it: that is its coordinator's. Ask that coordinator for what the question leaves open (`risa message <project> --to coordinator "<text>"`).

**The reports** (`risa asks --relay --reports`) are a digest for your next pause, never pushed. Check one marked stale against `risa status` and the registry (`risa backlog prd list`) first: one the state has moved past, dismiss with `risa asks --done <id>`. One named `<project>/<id>` is that project's coordinator's to check: ask it, then dismiss it by that name.

**While the user writes from the console** (a message printed `from the user (console)`, until they type in your tab again), relay each open question as one line of text naming its id, and mark it relayed; push nothing. File your own questions with `risa ask`, never AskUserQuestion. `Picked <n> for <id>` is their answer, already recorded; a pick given in words you record.

## This project's steps

!`risa doc asking --extras || true`
