---
name: asking
description: How to put a question to the user. Open it before any question to the user, in your text or through risa ask, and whenever one of yours waits on them.
---

# Asking the user

Commands are written `risa …`; where your prompt names the project's command otherwise, use that.

Your prompt says what you may ask and whether anyone watches your tab. Decide the rest yourself, and never put your own recommendation in place of an answer.

**No question dialog, ever** (AskUserQuestion), in any session, for anything: the console can't show it, and your session takes no message until it is answered in its own tab. A hook refuses it.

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

**While they talk with you,** file nothing: they are reading your reply, on the console or the phone too. They are, from their first message to you until 10 minutes pass with none. A question then stays in your text, and the wait of step 2 is `sleep 600`, not 30 seconds. No message by then: they have gone quiet, so file it at once.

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

## This project's steps

!`risa doc asking --extras || true`
