---
name: landing
description: Risa's landing steps. Open it before a code review, a CI tier, a sync, a PR, Codex's review or a landing, and again after a refused landing or a compaction.
---

# Landing

Commands are written `risa …`; where your prompt names the project's command or a branch prefix otherwise, use that.

The steps that take finished work into the trunk. `risa land` is the guard: it refuses what was missed and says what to run. Your prompt says who you are, whose word a landing needs (a hotfix's mode, an orchestrator's landing mode) and the model a code reviewer runs on. `<tip>` is the full commit id of the branch's head.

- **A hotfix:** _A hotfix_, below: one command, as a builder's, or a local landing.
- **A topic's wave:** _The code review_, _The wave's CI run_, _Sync and show_, _The PR_, _The landing_, _Docs at landing_, in that order.
- **A builder's landing:** _A builder's landing_, below: one command runs every step.
- **A fix topic's wave** (a `standing` row): the same without _The code review_; Codex's review on the PR is its review. One with a builder (`builder` on its row too) lands as _A builder's landing_, its code review included.

## A builder's landing

1. **Before it:** your work committed, the parts it lands reading `done` in _Status_, the plan saved.
   - **The code review first,** as soon as that holds and while your own last checks run: `risa job start --label review -- risa check-and-land <topic> --review-only`, then your one wait. It reviews the commit it starts on, and pushes and lands nothing. Its go counts for the call of step 2, past a sync or ordinary docs; any other commit gets a review of its own there.
   - **On blockers** fix them, commit, and run it again until it says go: each is one of the review's rounds, and none is a landing try. Its report is answered as step 3 says. A landing called while it runs is refused, so wait for its end.
2. **The one call:** `risa job start --label land -- risa check-and-land <topic> -m "<subject>"`, in the foreground, then your one wait. It syncs, makes the migration and static checks, runs the code review unless a go covers the commit, and only on a go opens the PR and runs the GitHub tests and Codex side by side; it lands through `risa land` once all pass. Run none of these by hand first, but the review as step 1 says. It lands the commit your branch is on as the call prints the job's id, in a worktree of its own: from then on go on editing and committing in yours, which it leaves alone. What it adds (the sync, a prepare step) comes to your branch at its end if you committed nothing meanwhile, else at your next `risa sync`. One landing of a branch at a time.
3. **On a report (exit 1):** a code review that fails ends the call before the other checks start. Fix everything in it in one go, commit, and run the same call again: the review then reads only your fix, the tests the whole new version. A small finding you fixed too (_Doesn't block_) is named on that call by its id, `--fixed <id>[,<id>…]`: every other one becomes a backlog item once landed. A Codex finding below P1 never holds the landing: once every other check has passed, the call files it, answers and resolves its thread (the report's _filed as_ lines), and lands. Fix one only where you are committing anyway and it is quick; then answer and resolve its thread yourself. P0 and P1 are yours to fix, and so is what the other checks found (_NOT FILED_ then says which didn't pass). One with no priority is yours to judge by _Codex's findings_, its thread answered and resolved before the next call. A code blocker you think is wrong goes to the coordinator (_A blocker standing after round 2_): with no new commit of yours, the same findings come back. A goal of the card the review calls `not-met` is such a blocker. A failed `trunk` check means the trunk moved into a conflict with your tip: a message tells you as it happens, so `risa sync --force` in your worktree and resolve it while the checks finish, then fix what they found, commit, the same call.
4. **A check still out (exit 75)** is named: the same call again joins what still runs and keeps what passed. Out twice: tell the coordinator (with none live, the user), and make the call again meanwhile.
5. **A refusal of `land`** (its own words and exit code): answer it as _The landing_ says, then the same call again.
6. **Where the landing waits for the user's word:** add `--stop-at-ready`, show them what is ready, and on their word run the call without it: what still holds isn't run again.
7. **Blockers past the last round** (the third; _Short reviews_, the second) are the user's call: ask them as soon as the report is in; on their word the same call with `--by-user` runs the GitHub tests and Codex, and lands it once they pass, else close for a replan. Where an order of theirs covers it (`risa fleet prefs`), it goes by _Past the review rounds_ instead, asking them nothing.
8. **Once landed:** read what it filed. File each line reading NOT FILED yourself; for each that looks like an existing item, `note` that item if it covers the finding, else `risa backlog add … --anyway`. Copy the times, the goals' answers and Codex's filed findings it prints into the landing report (_The landing_, _The report_), mark the parts `landed`, then _Docs at landing_.
9. **Landed without the call** (`land --resume`, a hotfix landed by hand after it was reviewed): file the last report's open findings by hand, unless the call that stopped printed them as backlog items already.

## A hotfix

1. **PR or local?** A docs or tooling-only fix or a one-file fix may land `--local`; any other goes through a PR. Ask-first asks the user which, and their word to run it through leaves it to that rule.
2. **Through a PR, the one call:** `risa job start --label land -- risa check-and-land hotfix/<name> -m "fix(<area>): …"`, in the foreground, then your one wait. Run no CI tier, PR or Codex step by hand first: it runs them all. The code review may go ahead of it as _A builder's landing_ step 1 says (`hotfix/<name> --review-only`), judging the fix against its item (else its commit messages), and lands the commit it started on, as a builder's does. Answer what it says as _A builder's landing_ does, steps 3 to 9. Ask-first: it stops at ready; add `--pr` only once the user has said to land it through a PR.
3. **Locally:** `risa tier` proposes the CI tier, `risa ci run <tier> --wait` runs it (tier none: just the tooling tests, _The check gate_), then `risa land hotfix/<name> --local -m "fix(<area>): …"`.
4. **Whose word:** ask-first commits only when the user asks, and lands by the way they picked. Run-through picks by step 1's rule and carries on to the end, asking no one; a refusal is answered, never worked around.
5. **Mark the item done**, if there is one: `risa backlog done <id>`, never by an edit on the branch. Then `risa rm hotfix-<name>`.

**`--force` and `--no-review` on a hotfix:** ask-first uses either only on the user's word (`--by-user`). Run-through: `--force` (that exact tip) needs a land skeptic's go (`--skeptic <id>`); `--no-review` (carried over a plain sync) needs the code skeptic's go when Codex is out of credits or off, else a land skeptic's.

## The code review

A topic wave's code is reviewed before its tests, once its slices are merged. No review for a diff of only ordinary docs, a move of the Risa pin or a `ci/test-times.json` refresh (_The PR_ says what else has none of Codex's).

1. **The diff:** write `git diff <trunk>...prd/<topic>` to a file outside the worktree. On round 1, when the topic's newest code record in `risa skeptic list --topic <topic>` whose tip this tip descends from is a `go` not yet on the trunk, write `git diff <that go's tip>...prd/<topic>` instead: the code up to it has its go, and the brief names it.
2. **The evidence file** names that diff file, with at most 10 `hint: <file:line> <why>` lines where you would look first.
3. **The brief:** `risa prompt skeptic code --topic <topic> --tip <tip> --round <n> --evidence <file>`. Run it as _Running a skeptic_ says, `--kind code`.
4. **Record it:** `risa skeptic record --kind code --topic <topic> --tip <tip> --round <n> --verdict go|blockers --why "<its why line>" --findings <its answer file> --model <the model its run says answered>`.

**Rounds:** `--round 1` for the first review since the topic's last landing. `--round 2` for any later review of a tip descending from a reviewed one (a blocker fix, a red-CI fix, a fix for a Codex finding, the coordinator's one more fix). `--round 3` for a fix past round-2 blockers once two round-2 reviews found blockers (the brief refuses a third round 2). There is no round 4: past round-3 blockers go by _Past the review rounds_ where an order of the user's covers them; else ask the user (land it with `--no-review` on their word, or close for a replan). `land`'s refusal names the round to run.

**Short reviews** (`landing.shortReviews` in the config): a review sends work back only for what breaks in normal use, loses or exposes data, or misses what the item asked. It reads the work twice at most, the second time only for the blockers it named and what their fix caused; a change to sign-in, saved data, privacy, or one that deletes, by the reviewer's own `area:` line, keeps three rounds and the full bar, so there a rare fault can still block. Past the last one, what is said here of round 3 holds. Of its follow-ups only those opening `likely:` become items; the rest stay on the report's list, and you file none of them.

**On blockers:** run each `risa slice … --redo` line the record prints, as printed, with no judgement, after committing _Status_: the rerun's fix merges on top before round 2. Every other blocker goes to the agent whose slice it names (a fix request, as your prompt says), or to a fresh fix agent in that slice's worktree; the fix reruns only that slice's `Check:` file, never the full tests. Merge it, then run round 2 on the fix's diff (`git diff <the reviewed tip>...<tip>` as the diff file) with the round-1 answer as `--earlier <file>`: it raises nothing outside them but a missed fault that would block even if rare.

**A blocker standing after round 2** goes to the coordinator, whose three moves are: one more fix with a named approach (then round 2 again, or round 3 after two round-2 blockers); an override, recorded only after the finding is filed urgent (`risa backlog add bug … --prd fixes-urgent --status triaged`): `risa skeptic record --kind code --topic <topic> --tip <tip> --verdict override --why "<the urgent item's id>: <the blocker>"`, listed in the landing report in one line; or a replan close (your prompt's replan bar).

**After the go:** file each follow-up (_Short reviews_: the likely ones; `risa backlog add … --prd <topic> --status triaged`), and decide each test-pruning finding: fix it now on its slice, or file it. Then run the wave's CI once. A fix for red CI moves the tip: it gets a round-2 review of that fix's diff before the landing.

### Past the review rounds

An order of the user's in the ledger (`risa fleet prefs`; its scope this project or all) may let finished work past the last round's blockers land without asking them. It stands on two yeses to the very tip, asked for as soon as the review's report is in: the GitHub tests and Codex run on the call of step 4. Whether the order holds now (some are for a night only) is the coordinator's to say. **Still the user's, whatever the order:** a release, putting anything live, money, a change to existing data, and anything they put on hold.

1. **Send the coordinator** the tip, the last blockers with your answer to each, and the order's id. You run a fresh Fable skeptic: a land brief on the same facts, the full tip in it, _Running a skeptic_ with `--kind land --past-rounds <tip>`, which runs on Fable and records its answer itself.
2. **The coordinator records its own,** from its own session, a yes as `go`: `risa skeptic record --kind land --action past-rounds --as coordinator --topic <topic> --tip <tip> --verdict go|no --why "<one line>"`. Nobody records another's.
3. **File no question to the user before both have answered.** A no comes back to you: fix what it names and ask both again on the new commit. It becomes a question only if you still disagree after that, or a yes can't be had. A new commit needs two new yeses; a plain merge of the trunk, or the landing's own commit of its CI lists, doesn't.
4. **With both:** the landing call again with `--order <p-id>`, never `--by-user`; a topic built in slices has `risa pr <topic>`, then `risa land <topic> --order <p-id>`, and its orchestrator files the user's report, naming the order. It checks the order and both yeses as it starts and up to the merge, and refuses naming what is missing. That call runs the GitHub tests, and Codex where the config asks it, and merges only once they pass: the order replaces the review rounds only. `check-and-land` tells the user of the landing itself; a line reading NOT TOLD is yours to file. A hotfix's too, its records under `hotfix-<name>`; the order never stands in for a review Codex can give.

### Running a skeptic

A skeptic is always a run of its own, never an agent of yours:

1. **Paste into the evidence file** what the skeptic would read from the hub (`risa backlog show` of the items, `risa research show`, `risa backlog prd list --fetch`), then print the brief into a file outside the worktree.
2. **Run it in the background:** `risa skeptic run --kind <code|land> --topic <topic> --brief <brief file> --out <answer file>`. It blocks until the skeptic ends (at most 30 minutes; `--minutes` sets another), and the `--out` file is the answer file.
3. **Its model is the run's pick,** said on its first line: another program's than the code's author, unless the machine's `agents` entry or the row's flag sets one. Where that program is out (logged out, its allowance used up, not installed), the next reviewer runs in its place and the user is told once an outage. A run that fails for another reason says its program and model, and tries no other: run it again, or with `--model <m>` on the user's word. Its last line names the model that answered: every `risa skeptic record` takes it as `--model <m>`.

## The wave's CI run

`risa ci run <tier> --wait`, with the tier `risa tier` proposes (it prints why) unless you have a reason.

- **Not green:** run `risa ci blame`, then send each of the branch's failures to the agent whose slice it names, with the failing tests and the run link. A failure no one slice explains, or an agent idle past an hour, gets a fresh fix agent in that slice's worktree. A fix comes back as a new hand-off: merge it into `prd/<topic>` again.
- **No rotation while a run is out or a fix is in flight** (`risa rotate` refuses while a requested run has no verdict).
- **With a landing queue** (`risa land --queue` prints it, or says the project has none: look before the first landing), an orchestrator skips this run (a builder's one call runs the tests before the queue) and the sync and run of _Sync and show_: once the wave's slices are merged and reviewed, open the PR and land. The landing waits its turn inside its job and runs the tier once at the head (a green verdict already there for the same tip and base is still read). Start no slice of a later wave while a landing waits. A refusal at the head: fix it and land again (a conflict refusal keeps its place for an hour; any other joins at the back).

## The check gate

- `land` and `pr` wait for the tier's CI verdict. Tier none (docs, tooling) runs the tooling tests instead (`land` does, queued) unless `toolingTier` names a tier.
- A sync sharing no file from a green trunk tip keeps the verdict. `land` syncs a drift, even mid-wait (CI retests).
- `waveTier` caps a wave but the PRD's last (its highest), lifted to a working-tree importer's tier.
- A changed browser check proposes the tier that runs it, past `waveTier`.
- A lower tier than the proposal needs `--why "<reason>"`.
- **GitHub starts no job, for billing** (the account's payments or spending limit; the refusal says so): tell the coordinator, and never `--force` past it. Where an order of the user's covers it (`risa fleet prefs`), a full check recorded on this machine stands in: `risa sync`, a full `risa check` of that commit (a builder's: `--by-user "<the order's words>"`), then the landing call again with `--local-check <p-id>`. GitHub is still asked first, and review, Codex, the brake and the queue are as ever. The first landing whose tests GitHub runs again asks for one CI run of the trunk: read it.

## Sync and show

1. **`risa sync`:** it merges only when the trunk's changes need it; a skip needs no recheck. `--force` merges anyway, when land refuses or you need code another PRD landed.
2. **The wave's CI run on the synced tip** (a docs or tooling-only wave has no tier: run the project's tooling tests). Slices check only their own test files, so the other component tests first run in that tier: send a failure there back to the slice's agent while it is still yours, before you rotate.
3. **The browser checks** a changed screen or flow needs, if the project has them: open `risa:check` (`risa doc check`).
4. **`risa serve --restart`**, then show the user the output of `risa ready` (the link to try it, and what it addresses), with the browser checks you ran and anything worth trying by hand.

## The PR

As soon as a wave is green (with a landing queue, once it is merged and reviewed), open it with `risa pr <topic>`, rerun after every push, and run `risa review <topic> --wait`. **What the change is decides its reviews,** a topic's and a hotfix's alike: ordinary docs and a move of the Risa pin alone have none, so open the PR and land. Prompts, skills, role docs, `AGENTS.md` and `CLAUDE.md`, and docs and tooling at tier none have the code review and no Codex. The rest has both. A `ci/test-times.json` refresh still goes past Codex.

**What `risa review` ends with:**

- **Findings:** _Codex's findings_, below. On a topic's wave, a fix for one moves the tip: it gets a round-2 code review of its diff too.
- **Not asked** (the config or what the change is turns it off: exit 0), **out of credits** (exit 4) or **no environment** (exit 5), on a topic's wave: land on the code review alone, with no `--no-review`. On a fix topic's wave or a hotfix that what it changes turned off (exit 0), too: `land` asks for the code skeptic's `go` itself.
- **Exit 4 on a fix topic's wave:** no land skeptic and no `--by-user`, only the code skeptic's `go` for the tip. Run _The code review_ first, `--round 1`, its evidence naming a file of `git diff <trunk>...prd/<topic>` (blockers: fix them, then round 2), then land with `--no-review` as your landing mode allows, without asking the user, and say in the landing report that Codex didn't review it.
- **A timeout** (exit 75): keep waiting: the same command again. Out twice: ask the coordinator whether to go on waiting or to land without Codex's review, on a land skeptic's `go` (`--no-review --skeptic <id>`); with none live, ask the user.

### Codex's findings

1. **Verify each one.** A real one goes to the backlog (`risa backlog add bug … --prd <topic> --status triaged --note …`, or a `note` on the item that already covers it; when `add` stops on a look-alike (exit 3), `note` the item it names if that covers the finding, or rerun with `--anyway` if it doesn't). Only a critical, breaking one (P0 or P1) is fixed on the branch now, or a small one on the spot where a commit is being made anyway.
2. **Before declining one** ("not a bug", "won't fix"), run a land skeptic on it (`risa prompt skeptic land --evidence <file>`, as _Running a skeptic_ says; record it with `--action "decline <thread>"`). Quote a `go` in the reply; a `no` makes it a backlog item.
3. **Reply on every thread before resolving it:** the backlog id with its title ("Tracked as <id>: …"), the fixing commit, or why you decline. Then resolve each answered thread that is declined or current (`risa review --resolve <threadId>`; Codex doesn't resolve its own). An outdated one stops blocking once Codex's state on the head is clean.
4. Push, then `risa review --again` until clean. After about three rounds, ask the coordinator what to do with what is left (with none live, the user).

## The landing

`risa land <topic> --tier <t> -m "<subject>"`, through the PR, on the user's word as your landing mode gives it. It waits for that CI tier (the default is the diff's proposal).

- **What it checks on a topic's wave:** Codex's clean verdict, and the code review's `go` (or the coordinator's `override`) for the tip it lands, carried over a sync with the trunk or ordinary docs commits only. It refuses otherwise, naming the round to run.
- **An unsynced landing:** when the trunk moved meanwhile only in files this branch doesn't touch and none of the risky ones, land typechecks the merge and lands the unsynced tip, and its report says so; the next wave syncs as usual.
- **`--force`** needs a land skeptic's `go` for this tip and action (`risa prompt skeptic land`; `--skeptic <id>`, in the landing report for a veto after; a `no` means fix it or ask) or the user's word (`--by-user`, which passes the code gate too: say so in the landing report). On a brake or an unsynced tip it needs `--by-user`. A project with no CI workflow needs no `--force` past CI (land says so).
- **`--no-review`** on a fix topic's wave needs the same land skeptic's `go` or the user's word, except when Codex is out of credits or off (_The PR_).
- **The report:** copy the skeptic lines `land` prints (the code record's included) into your landing report. A topic with a card answers the card's "How we'll know it's solved", point by point: a builder copies the code review's answers and adds only what it saw itself.

## Docs at landing

At each landing, fold lasting decisions into the docs: the area doc they touch (the agents doc's _Area index_; a new area gets a doc and a row), the role doc for a role's work, the core for rules and pointers. Trim at least what you add. Then `risa status-trim <topic>`: it moves the plan's older hand-offs into its history file; commit both files.

## This project's steps

!`risa doc landing --extras || true`
