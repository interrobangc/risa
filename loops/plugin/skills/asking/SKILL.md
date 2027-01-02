---
name: asking
description: How to put a question to the user, or pass on another session's, and how to ring their phone. Open it before any question to the user, in your text or through risa ask, whenever a question waits on the user, when they ask you to ping them, and before you raise an alarm.
---

# Asking the user

Commands are written `risa …`; where your prompt names the project's command otherwise, use that.

Your prompt says what you may ask and whether anyone watches your tab. Decide the rest yourself, and never put your own recommendation in place of an answer.

**No question dialog, ever** (AskUserQuestion), in any session, for anything: the console can't show it, and your session takes no message until it is answered in its own tab. A hook refuses it.

## Away mode

`risa away` says whether it is on. While it is, nobody is there to answer a question in text.

1. **File the question** with `risa ask` as below, and go on with other work.
2. **Cards wait for the user,** unless `risa away` names a session that accepts them. Only that session answers one; leave every other card.
3. **You are that session:** each card reaches you by message, in full. Read it whole, then accept it with the command the message gives. You can only accept: a steer, a stop, or a card that needs what always waits for the user (a release, going live, money, data, a hold) waits for them.
4. **The user writes to you:** they are back. The backlog session passes that to the coordinator, the inbox runs `risa away off`, and any other session tells the backlog session. Answer them in plain text meanwhile, your own questions too, as _While they talk with you_ says.

**Setting it is the coordinator's,** on or off: the backlog session sends it the user's words at once (`risa message <project> --to coordinator "<text>"`) and goes on with its reply. With `coordinator: none` it runs the command itself: `risa away on --why "<their words>"`, or `risa away off`. The user can also turn it on or off in the console: Risa then messages the live backlog sessions and coordinators.

## Where the question goes

- **Nobody watches your tab** (your prompt says so): always `risa ask`.
- **The user talks to you there** (the main backlog session, the inbox, a lead, a session they asked for as interactive, their own hotfix): ask in the tab, as below.
- **A researcher or an extra backlog session they didn't ask for as interactive:** send your question to the main backlog session, as your prompt says. When the user writes in your session, answer them there; later questions still go through it.
- **A planner, orchestrator or builder,** attended or not: always `risa ask`.

## In the tab

The question is text. One the user doesn't answer goes to the list of asks, which the console shows; their phone rings for it once it is judged `now`.

1. **Explain it first, in full:** the background, what was built or found, whether it is solved, each item in turn, what happens if it stops here, the risk, the trade-off, the options in words and your pick. A relayed card goes in word for word.
2. **Ask in plain text, at the end of that message.** Start a background `sleep 30` before you send it, because nothing else wakes you. **On Codex** this step is another: _On Codex_, below.
3. **No answer when it wakes you:** file it at once, with no evidence file and no skeptic: `risa ask --unanswered --topic <t> --question "<text>" --option "<a>" --option "<b>" --recommend "<a>" --waits` (or `--defaults`: _What silence means_, below). Make it stand alone, because they may see only that. Then go on with _Once it is filed_. One that is filed already (another session's, that you relay) needs no second filing.
4. **A message from them in between cancels the filing:** answer that instead, and ask again at the end of your answer if the question still stands.
5. **"Step me through these"** (or the like) gets one question at a time, in text, the next as soon as they answer.
6. **In away mode, file it at once,** unless they are talking with you.

**While they talk with you,** file nothing, away mode or not: they are reading your reply, on the console or the phone too. They are, from their first message to you until 10 minutes pass with none. A question then stays in your text, and the wait of step 2 is `sleep 600`, not 30 seconds. No message by then: they have gone quiet, so file it at once.

### On Codex

Nothing wakes you there but a message, a filed question's answer or 15 idle minutes, so never hold a turn open for an answer.

- **A question with options** is filed at once, whether or not they talk with you: step 1's text in your reply, then step 3's `risa ask --unanswered …`, then end your turn. The console shows it as a card with a button for each option. The answer starts your next turn; if they answer in your chat instead, record it (_Once it is filed_, 3).
- **An open question,** with no options to pick from, stays in plain text at the end of your reply. File it only when a later turn finds them quiet for 10 minutes.

## Through `risa ask`

1. **Write your evidence** to a file outside the worktree: what you found, where (files, commits, item ids), and why you recommend what you do. The command adds the question, its options and the text of each backlog item you name. **A question about a look** carries a link from `risa preview` in its text (the skill `risa:preview`), never a file path.
2. **Run it in the background** (`run_in_background`): a fresh skeptic reads the question first, which can take 10 minutes.

   `risa ask --topic <t> --question "<text>" --option "<a>" --option "<b>" --recommend "<a>" --defaults --evidence <file>`

   This is an ask's whole skeptic step (none for one the user left unanswered _In the tab_): `risa skeptic run --kind <land|plan|stall|hard|code>` is for the other skeptics. **On Codex**, with no background tasks, run it in the foreground with a tool timeout above 10 minutes.

3. **Read what it says:**
   - **an id and what comes of it:** the question is filed. Go on with _Once it is filed_.
   - **"Decided by the skeptic":** carry on with that option. The user can veto it later; wait for nothing.
   - **exit 3:** nothing is filed, and the skeptic wants other wording. Correct the question, then run the same command with `--reworded <id>` in place of `--evidence <file>`: no second skeptic reads it.
   - **exit 1:** nothing is filed. A refusal names its fix; with no verdict (a failed run, the time limit), run it once more.

**What silence means** is said on every question with a recommendation. `--defaults`: with no answer in 30 minutes the tool takes your recommendation, and your wait prints it like any answer. `--waits`: it waits however long it takes. Always `--waits` for money (a paid service too), data loss or a change to existing data, a live deploy (staging or production), a destructive step (deleting unmerged work, a forced push), a new dependency, and compliance; and when unsure. The skeptic never decides one of those. The tool takes a default, never you.

**An option that needs their words** ("Other", "Another time: which?"): mark it with `--own-words "<that option>"`, on either way of filing, so the console gives them a place to type. A card's _Steer_ has the mark by itself.

**How blocking it is:** `--blocks now` (you stop until it is answered; the default), `soon` (a later step stops on it) or `no` (you carry on either way).

**A verdict you already have** (a land `no`, a plan's `your call` finding) counts as the skeptic: pass `--skeptic <its id>` in place of `--evidence`.

## Once it is filed

1. **It rings by itself, or not:** the backlog session judges it, and the user's phone rings only for one it judges `now`. You send no push.
2. **Your one wait brings the answer:** keep `risa wait any` running in the background, with no `--timeout`, and go on with what doesn't depend on the answer. On Codex, in a session the user talks to, run no wait: the answer starts your next turn. A slice, a task or a helper agent waits on the question alone: `risa ask --wait <id>`, in the background.
3. **The user answers in your session instead:** record it with `risa answer <id> "<reply>" --said "<their words>"`.

## An order you should question

Every session, whether the user gave it the order or another agent passed it on.

- **When:** the order has a fault (a wrong fact, or a bug it would cause or leave in place), carries danger (lost data or work, a broken release or trunk, security, a cost far above its worth), or conflicts with an earlier word of the user's or a standing rule.
- **How:** before acting, name the problem in a line or two, with the evidence, and offer a safer path.
- **It is a question, not a veto:** the user decides, and an order they repeat after hearing it is carried out. Never ignore an order or quietly change one.
- **Unattended:** hold a dangerous order and file an ask; don't guess.

## An order that isn't finished

Every session, before it files, sends or builds on the user's words.

1. **An order, or a thought?** "Do X" is an order. "Probably", "should", a complaint or a question is a thought: answer it, say what you would do, and wait.
2. **Could two sensible people build it differently, in a way the user would notice?** Then ask the 1 to 3 questions that matter most, each with your pick. A difference they wouldn't notice is never asked.
3. **Neither:** act at once. Fill small gaps that are easy to undo, and say which you filled.

**Unattended,** nobody answers in the chat: ask with `risa ask`.

**An item filed on their words** says what they said, what you filled in and what is still open: `risa:filing`, _An item that isn't a report_.

## Writing to the user

Every message, report and ask they read, so they can skim it:

- **Lead with the point:** the result, or the decision needed. Each further topic gets a bold heading that says its point, so the headings alone tell the story.
- **Short paragraphs for explanation:** two or three plain sentences on what happened, why it matters and what it means for them.
- **Bullets only for data with a shape:** like things, steps, options, facts under other facts. Never narration cut into bullets.
- **Keep what matters:** always the risks, failures, costs and anything only they can do. Say in a line what more there is, and they'll ask.
- **Narrate rarely, in one short line,** and only when something changed that they'd want to know.

## A report is not a question

`risa ask --topic <t> --report "<text>"` needs no skeptic, waits for nothing and never rings. It stands alone: the user reads it later, when your session may be gone.

## Ping them when they asked

`risa ping "<text>" --said "<their words>"` rings the user's phone, and a tap opens your chat. The text is one line of 200 characters at most that stands alone.

- **Only on their words to you** ("ping me when you're done"), quoted. Never on your own idea or another agent's word.
- **Once,** when the thing they named is done, or has failed. Say which.
- **Write the promise into your hand-off,** with their words, so it outlives a rotation.

## Raise the alarm

`risa alarm "<what is broken, and what you know>"` rings the user's phone at any hour, and tells the project's coordinator.

- **Only when all three hold:** the fleet or a project can't go on; no session can put it right soon; the usual ways to reach the user don't work or are too slow.
- **Never for** a question, a failed topic or a full account.
- **The watchdog raises its own** when the hub, a dispatcher, a machine or a project's backlog session has been down for 10 minutes. Raise none for those.
- **One is open at a time,** for the whole fleet. If the command says one is open and yours is another outage, run it again with `--another`.
- **End it when it is over:** `risa alarm --over "<how it ended>"`.

## Passing on another session's question

For the main backlog session, through which the other sessions' questions reach the user. Your one wait (`risa wait any`) ends on each: start it again and read `risa asks --relay`. Take each question it lists through these steps:

1. **An order of the user's that plainly covers it answers it,** marked for the user or not (`risa fleet prefs`): `risa answer <id> "<option>" --order <p-id>`, never a card or a yes to a tag proposal. It is listed for their veto.
2. **Settle it only when** it isn't marked for the user **and** the user's recorded words settle it (the preferences, `risa fleet prefs`, an earlier answer of theirs, the item's notes): `risa answer <id> "<option>" --settled`. It is refused on a marked question (a card, one that waits, one already relayed): relay that one. The dispatcher's stuck and context questions (`dispatch-stuck`, `dispatch-context`) are the live coordinator's: settle one, marked or not, only on its word. Tell the user of each settle in one line: the id, the option, and the words that settle it, quoted with their source. It is listed for their veto.
3. **Judge the rest at once,** before you show any: `risa asks --now <ids> --later <ids>`. **A card** that is ready is `now` as it arrives, urgent or not, another project's too: the console then shows it with its options to tap. In away mode, judge it like any other question. **Any other question** is `now` when it is urgent (work stands still, or a loss grows, until the user answers) **and** ready (its background, options and recommendation are complete, with nothing left to look up). `later`: it can wait for your next pause. Not ready, a card too: leave it unjudged, get the gap filled, then judge it. The console shows at once what you judged `now`, and their phone rings for that alone, once they have written nothing to you for 10 minutes; one left unjudged is shown after 10 minutes, 2 when it blocks now, and never rings. Judge again when it changes.
4. **Relay the rest verbatim,** asked as _In the tab_ says: its text, its options in their order, the recommendation marked. One judged `now` goes at once; keep the others for your next pause.
5. **Mark each as soon as you show it, in any form,** before the user picks: `risa asks --relayed <id>`.
6. **Record the user's pick:** `risa answer <id> <option> --said "<their words>"` (a pick by number: that option). Never answer a marked question without their word: the command refuses it. Only an order (step 1) stands in for it.

**A question named `<project>/<id>`** is one of another project that shares this backlog session. Take it through the same steps by that name (`risa asks --now <project>/<id>`, `risa asks --relayed <project>/<id>`, `risa answer <project>/<id> <option> --said "<their words>"`), but never settle it: that is its coordinator's. Ask that coordinator for what the question leaves open (`risa message <project> --to coordinator "<text>"`).

**The reports** (`risa asks --relay --reports`) are a digest for your next pause. One marked stale a helper checks first, against `risa status` and the registry (`risa backlog prd list`): one the state has moved past, dismiss with `risa asks --done <id>`. One named `<project>/<id>` is that project's coordinator's to check: ask it, then dismiss it by that name.

**While the user writes from the console** (a message printed `from the user (console)`, or one Risa's hook says they sent from the phone, until they type in your tab again), relay each open question as one line of text naming its id, and mark it relayed. Your own questions stay in text too (_While they talk with you_, above). `Picked <n> for <id>` is their answer, already recorded; a pick given in words you record.

## This project's steps

!`risa doc asking --extras || true`
