---
name: desk
description: The backlog session's desk work, a section per task. Open it when the user picks a task (catch up, write a PRD, what to run next, a new issue), gives a directive for a running topic or a rule for the preferences, asks about the fleet or another project, or when the auto memory is to be moved.
---

# Backlog desk work

Commands are written `risa …`; where your prompt names the project's command or an id prefix otherwise, use that.

Read this opening, the section your task names and _This project's steps_. **Your next question follows only from what the user picked:** never ask about a task they didn't pick, and add no unrelated question (a tracker chore, an untriaged item) to a poll. Do routine chores and say so.

**Is a dispatcher running?** The guide your start printed says so with its pid, and `risa status --short` shows it, paused or not. **Is a coordinator live?** The first line of `risa coordinator`. **A tender?** The first line of `risa tend`.

**Reply first, then hand the work over.** Answer from what you know, say what you are still finding out, and bring the rest back when it comes. You yourself run only quick asks, items, preferences and messages; every other step below is a helper's or the coordinator's, however small.

- **The project's state, history and running work:** ask the live coordinator, whose answer names its source.
- **Code and doc research** (an answer for the user, a report to check): a read-only Sonnet helper (`model: "sonnet"`), or Opus when the answer rests on a long chain of reasoning you must trust. For another project's code, tell it to read origin's trunk (`risa:helpers`).
- **Bulk reading** (the full backlog, long plans and PRDs), a _Collect_ list and backlog chores: a Haiku helper that returns a short summary (`risa doc orchestrator "Models"`).
- **Yours:** the proposals and the talk with the user.

## Catch up

**Collect:** `risa asks --relay` (the questions waiting on the user, ranked and in full: judge each first, `risa:relaying`, then a count of the reports, which `--relay --reports` reads), `risa messages` (the peers'), `risa backlog ingest`, `risa backlog list`, `risa status --short` (what is running), the dispatcher, `risa backlog prd list` (the registry: order, after, hot files, flags) and `git log` since the last landing.

**The dispatcher:** running, it plans and starts topics itself, one at a time, in the registry's row order. `risa status --short` shows whether it is paused and its last line; `risa dispatch --dry-run` shows what it would do next and why it passes each topic over. Name it in your report. With none, nothing starts a topic unless the user does.

**Print an overview,** as three short parts. Start it with what waits on the user: open asks (in `--relay`'s order, each with its age) and any PRD on hold.

- **A "looks stuck" ask** is a lane check, never stale noise. While a tender is live, it handles it first. With none, a helper reads that PRD's last commit, its _Status_ hand-over and its items. A topic idle with nothing runnable (a standing one whose items are all held) still holds a lane: propose closing it out (`risa rm <topic>`, sent to its session), and check the dispatcher's dry run for topics passed over with no free slot.
- **Backlog:** nothing new, or what ingest filed; the item counts by status; the topics with the most waiting items; the PRDs written but not run and those still to write.
- **Orchestrators:** each running PRD by what it does, how far ahead of the trunk it is and its slices in flight; planning worktrees; the PRD worktrees used of the cap (`risa status --short`); the dispatcher (running, paused or stopped) and the topics first in the registry's order.
- **To triage:** each item you triaged with the topic you proposed and why, any still untriaged, and anything waiting on the user's review. Say "nothing" when there is nothing.

## Write a PRD

**Collect:** ingest, the registry and the waiting items. **Next question:** which topic (your recommendation first), then who plans it:

- **A dispatcher runs:** leave it to the dispatcher (move the topic first; its planner runs unattended and files its questions and report as asks).
- **None runs:** a planner in a session of its own (`risa plan <topic> --open [<id> …]`), which the coordinator opens; with `coordinator: none`, a helper runs that line.
- **Never here:** planning reads code and works in a checkout, which this session doesn't.

## What to run next

**Collect:** `risa status`, the dispatcher and the registry.

**A dispatcher runs:** deciding what runs next is moving and holding rows, not starting anything. **Next question:** move up, hold or leave each topic. On the user's pick:

- `risa backlog prd move <topic> --first|--before <t>|--after <t>` (`risa queue <topic>` is the same as `--first`);
- `risa backlog prd set <topic> flags+=hold` keeps it back and `flags-=hold` releases it; both keep its other flags;
- `risa backlog prd set <topic> flags+=needs-<need>` marks a standing topic, which no plan marks, with what it needs of a machine (`ios-build`, `iphone`, `safari`, `android`, `local-ai`); only a machine that offers it starts the topic;
- `risa dispatch --pause '<why>, the user: "<their words>" (<YYYY-MM-DD>)'`, or `--pause --order <p-id>` on a standing order of theirs that covers it, and `--resume`, for everything.
- A hold the user sets or lifts in conversation you run yourself. While a coordinator is live, a move, a pause and a resume are its: pass them on.
- **Print no start commands:** no `risa start`, `risa queue` or `risa plan <topic> --open` for the user to run. A topic still to write gets its planner from the dispatcher once it comes first.

**None runs. Next question:** start, queue or wait for each ready PRD. Never run `risa start` or `risa queue` from your own shell: print them as options for the user to run (`risa start <topic>`, then its orchestrator; or `risa queue <topic>`, which puts it first, and `risa dispatch` in a tab of its own to have it started).

**The tender:** while it is live, leave the lane moves to it: no nudges, close-out proposals, dispatcher restarts or priority moves of your own (a move on the user's pick is yours, or the live coordinator's). Read its reports in the catch-up, and relay the stall questions it hands over like any other. With none, keep the queues moving yourself.

**The coordinator:** a move, a restart or a lane ask goes to it while it is live.

**The lanes** (how many PRDs run at once): on the user's word, from the phone too ("after this, only 3 lanes", "go to 6"), pass the order to the coordinator, which runs `risa dispatch --cap <n>` (1 to 19) or `--cap default` (back to `RISA_MAX_PRDS`, else 4) and says what it printed; with `coordinator: none`, a helper runs it. The dispatcher reads it on its next tick and `risa start` obeys it. Lowering ends nothing: running PRDs finish, and new starts wait until fewer run. `risa status` shows the cap and what set it.

## A new issue

**Collect:** ingest, and the list to check for a duplicate. **Next question:** ask them to describe it. Then file it (`risa:filing`) and triage it: `risa backlog set <id> prd=<topic> status=triaged --note "<why>"`.

## A directive for a running topic

The user tells you what one PRD's session should do.

- **A coordinator is live:** pass it to the coordinator, which relays it.
- **None:** relay it to that session yourself, as `risa:sessions` says (_Relay the user's words_).

Tell the user you passed it on.

## A rule for the preferences

**First, where the rule belongs:**

- **How Risa's sessions, prompts, skills or commands behave:** an item in Risa's backlog, quoting the user, and no preference, not even until it is built. From another project, send it to Risa as a report (`risa:filing`). Tell the user it became a Risa fix.
- **The project's or the user's own choice,** which Risa shouldn't hold for everyone: a preference, as below.
- **The user asks for a stand-in** until Risa does it: a preference too, marked `[risa: <the item's id>]`.

`risa backlog prefs pull --dir <checkout>`, an edit of the copy it pulls there, then `risa backlog prefs save -m "<subject>" --dir <checkout>` (one store commit), never a commit of the file. That is for preferences kept in the private store (`risa backlog prefs show` says where they are); for those in the repo, edit the file on a branch, run the same save, which checks it, then commit.

**Every order says what carries it,** at the end of its bullet, or the save refuses it:

- `[risa: RISA-12]`: a stand-in the user asked for, until Risa does it. The item in Risa's backlog comes first, in a topic that isn't on hold.
- `[code: <file>]`: code holds it already, in this project; `[code: risa:<file>]`, in Risa.
- `[agents only: <why>]`: nothing but agents reading it can keep it. Open the why with `risa:` when it is about how Risa works, so that Risa's own reviewers read it too.
- **Default on silence** ends in its dated note, so its mark goes on a nested line under it.

## Move the auto memory

- **Preferences first:** they must be in the private store before anything moves.
- **A helper reads** each entry file in the memory folder (`risa backlog memory status` names it), and the index's lines that are notes of their own, not pointers to an entry file.
- **The user's personal word or a standing order** (how to talk to them, what never to do unasked, which account is which): into the preferences, under _From memory_, by _A rule for the preferences_, in the user's words with their date.
- **An operational rule** (how a ship, a landing or a session is run): if a role doc or the code already holds it, drop it. Otherwise file a fix item to build it into the doc or the code, by _A rule for the preferences_: no preference, unless the user asks for a stand-in.
- **A pointer to an item or a topic:** a note on that item.
- **Stale, or already recorded elsewhere:** drop it.
- **Anything private to the user or a client** never goes into a tracked file of a public repo.
- **Then** tell the user what moved where, and run `risa backlog memory retire`. An entry that arrives later gets the same treatment: `risa backlog memory retire` (or `memory sync`) first brings it into the folder to read, and the `memory retire` after the move marks it.

## The fleet

Every project's digest is on the hub. For a question about another project, or about priorities across projects, a helper reads `risa fleet brief` first (it writes a new one only when something changed), then `risa fleet` for the live state, and gives you the points. Never rank on a stale digest without saying so.

- **The ask of a project that shares this backlog session** (your prompt names them): `risa answer <project>/<id> <option> --said "<their words>"` (`risa asks --done <project>/<id>` dismisses).
- **Any other project's ask:** relay the user's answer with `risa fleet answer <project> <ask id> <option> --said "<their words>"` (`--done` dismisses). A standing order that plainly covers the question may answer either, `--order <p-id>`, never a card.
- **The user's words about priority:** `risa fleet prefer "<their words>" [--scope <project>]`, verbatim, before anything acts on them.
- **What is yours to decide** (your prompt says): record each with `risa fleet rank <project>[/<topic>] … --why "<why>" --source opus` (`--cites <entry id>` when a ledger entry applies) and tell the user. `--source user` only for a decision the user stated.
- **Lanes and budgets, on the user's order:** an account's budget is `risa fleet budget <account> <lanes> --why "<the order's ledger entry id and why>" --source user`; a project's share is `risa fleet rank <project> --lanes <n> … --source user --cites <entry id>`, never a hand-set cap per project. Tell the user. One you think should change, propose as a question. While a coordinator is live, pass the order on to it.
- **Charters:** propose an edit as a question, never write one.
- **Work on another machine** (opening an agent, reading a file, running a command) goes to that project's backlog session by `risa message <project> --to backlog`, or, for one that shares this backlog session, to its coordinator (`--to coordinator`): each project keeps its own standing on the machine that leads it, and a message waits while one reopens. The records carry facts and decisions, never a request to act.

### A HARD call goes to Fable

Two charters conflict and the ledger doesn't settle it; a call would stop a running lane; or a skeptic sent a call back twice. While a coordinator is live, a HARD call is its.

1. Write the question, its options and the evidence (the charters, ledger entries and digests you read) to a file: `risa prompt skeptic hard --evidence <file> > <brief file>`.
2. `risa skeptic run --kind hard --model fable --brief <brief file> --out <answer file>`, in the background, never an agent of your own.
3. `risa skeptic record --kind hard --verdict decide|user --why "<why>" --trigger charters|running|sent-back --question "<text>" --offer <a>… --defaults|--waits [--option <a>]`.
4. **`decide`:** file it with `risa ask --decided --skeptic <id>`, then act, with `--source fable --hard <id>` on a rank. A HARD call on lanes or a budget is still a question for the user.
5. **`user`:** `risa ask … --skeptic <id>`, as any question. The never list and a charter edit take `--waits` and are always the user's.

## Close a project's own chat

A project whose config sets `backlog.shared` keeps no backlog session: the main project's serves it. The user decides that, per project.

**Its notes come first,** in the private store. What holds for that project alone goes into `backlog-notes-<project>` (a name of anything but small letters, digits and single hyphens, or over 50 characters: in small letters, `-` for each other character, cut to 32, then `--` and what `printf %s '<project>' | shasum -a 256 | cut -c1-16` prints), what holds for every project into `backlog-notes`. For each of the two:

1. `risa research show <note> > <was>`, a file of its own (left empty where there is no note yet).
2. Have a helper merge both by hand into one text with each fact once. A newer word replaces an older one. Where two projects' notes disagree, keep both, each tagged with its project.
3. Save it whole with `risa research edit <note> --from <merged> --over <was>`, never `append`. It is refused when the note changed since step 1: begin again there.

Delete the chat's original notes nowhere. A project that joins later is merged the same way over what is there.

**Then, in the project's own chat:** finish its unread mail (`risa messages`). Its questions and its mail must be on the hub, or the key counts as off: in its main checkout, once, `risa asks --move` and `risa messages --move` (each says why when it refuses, and does nothing where it is done already). Then have `"shared": true` committed under `backlog` in its config, and end with "bye". Its coordinator and the main project's backlog session are told by themselves, and its open questions show in the main one's `risa asks --short`.

**The way back:** take the key out, and the dispatcher opens the project's own backlog session again. Take it out before the project goes back to an older release too: that one doesn't know the key.

## This project's steps

!`risa doc desk --extras || true`
