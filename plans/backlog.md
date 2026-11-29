# Backlog tracker

Agents keep this file; you review it. **Add new things in [inbox.md](inbox.md)**, not here. Each item below came from an inbox line (or an agent), and has an id, a status, the PRD it belongs to, and notes.

**Statuses:** inbox (new, not triaged) → triaged (a PRD proposed: check it) → in-progress (claimed) → ready (done in its PRD branch) → landed (in `main`), or dropped.

## PRDs

The PRD registry: **row order is the priority**. Edit it only with `risa backlog prd` (`add`, `set`, `move`); `risa backlog prd list` shows each topic's state.

`Flags`: `hold` (waits on the user), `done`, `standing` (never finishes; runs while it has waiting items), `alone` (nothing else runs beside it). `After`: the topics it comes after. `Hot files`: repo path prefixes it shares.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| `fixes-bug-urgent` | standing | — | — | Urgent fixes in Risa's repo (wrong behaviour, tooling included) that go before other work: a broken release, a dead dispatcher, lost data. Risa-only triage rule (docs/backlog.md), the user 2026-11-28. |
| `fixes-test` | standing | — | — | Test fixes: flakes, the test harness, timeouts under load, ranked apart from other fixes. Risa-only triage rule (docs/backlog.md), the user 2026-11-28. |
| `cross-machine-messages` | done | `risa-next-2` | `loops/message`, `backlog/inbox-store`, `loops/prd.sh`, `loops/dispatch`, `loops/context`, `loops/peers`, `loops/prompts/backlog.sh`, `loops/sample-project/prompt-golden.txt` | Peer messages and notices between machines through the private inbox repo, not Remote Control, so machines on different Claude accounts keep talking; usage-aware-drain waits for it |
| `usage-aware-drain` | done | `cross-machine-messages` | `loops/drain`, `loops/dispatch`, `loops/resume`, `loops/host`, `loops/machine`, `loops/account`, `loops/context`, `loops/rotate`, `loops/docs`, `loops/prd.sh`, `README.md` | Plan-aware drain line, after the orchestrator split |
| `after-split` | done | — | `loops/test-setup.mjs`, `loops/test-env`, `loops/stack.test.mjs`, `loops/dispatch`, `loops/drain.test.mjs`, `loops/usage.test.mjs`, `loops/machine`, `loops/ls.sh`, `loops/docs`, `loops/docs-budget.mjs`, `loops/doc.test.mjs`, `package.json`, `vitest.config.mjs` | Fixes left by the split into Risa's own repo (B-543) |
| `fixes-tooling` | standing | — | — | Retiring in Risa's repo (the user 2026-11-28): no new items; tooling fixes go to fixes-bug by urgency, test fixes to fixes-test. Closes once its running wave (RISA-1026) lands. Caretook keeps its own fixes-tooling. |
| `fixes-perf` | standing | — | — | Standing fixes topic for speed and load (plans/fixes-rules.md); added 2026-11-28 on the user's word so its items get a lane. |
| `central-backlog` | hold (2026-11-28: two skeptic send-backs (s47, retry): held for the user's call) | `risa-next-2` | `loops/central`, `loops/dispatch.mjs`, `loops/prompts/backlog.sh`, `loops/prd.sh`, `loops/docs/backlog.md`, `loops/docs/machinery.md`, `README.md` | One backlog session for every project on its machine (RISA-794, rescoped from risa-next-3 by the user 2026-11-28). Backlog only; inbox is its own item. |
| `central-inbox` | — | `central-backlog` | — | One inbox session for every project on its machine (RISA-1123), after central-backlog. |
| `risa-next` | done | — | `loops/flavor`, `loops/machine.mjs`, `loops/captain`, `loops/session.sh`, `loops/session-names`, `loops/ask.mjs`, `loops/prompt.sh`, `loops/prompts`, `loops/prompt.test.mjs`, `loops/sample-project/prompt-golden.txt`, `loops/peers`, `loops/docs/backlog.md` | — |
| `risa-next-2` | done | `risa-next` | `backlog/`, `loops/config`, `loops/docs/project-config.md`, `loops/docs/inbox.md`, `loops/prompts/inbox.sh`, `loops/prd.sh`, `loops/dispatch`, `loops/home` | — |
| `risa-next-3` | hold (2026-11-28: held on the user's word (a76) after two skeptic send-backs; lift with flags-=hold) | `risa-next-2` | `backlog/backlog.mjs`, `backlog/projects`, `backlog/priorities`, `loops/prompts/backlog.sh`, `loops/sample-project/prompt-golden.txt`, `loops/prompt-render.mjs`, `loops/bye.mjs`, `loops/dev-brought.mjs`, `.prettierignore`, `README.md` | Superseded 2026-11-28 on the user's word: RISA-794 rescoped to central-backlog; this plan is that planner's design input. Kept held; nothing waits here. |
| `risa-next-3-2` | — | `central-backlog` | — | — |
| `risa-next-4` | done | — | `loops/config`, `loops/machine.mjs`, `loops/skeptics.mjs`, `loops/project-check`, `loops/sample-project/repo.mjs`, `bin/risa`, `loops/rm.sh`, `loops/lib.sh`, `loops/setup`, `loops/second-repo`, `loops/docs/project-config.md`, `README.md` | — |
| `fixes-bug` | standing | — | `release/ship`, `loops/message`, `ci/` | Fixes in Risa's repo at normal urgency (wrong behaviour or data, tooling included; plans/fixes-rules.md). Urgent ones go to fixes-bug-urgent, those that can wait to fixes-bug-later (the user 2026-11-28). |
| `staging-ship` | hold | — | `loops/review.sh`, `loops/codex-review`, `loops/prd.sh`, `loops/land.sh`, `loops/lib.sh`, `loops/prompt.sh`, `loops/dispatch`, `loops/ask`, `ci/candidate`, `ci/promote` | Held to be rethought (the user, 2026-11-28): written for Caretook's dev and staging branches, which Risa doesn't have (main is the only trunk). Items RISA-404, RISA-430, RISA-436, RISA-584; RISA-241 moved to fixes-bug. Cut from orchestration-3. |
| `self-recovery-2` | done | `after-split` | `loops/dispatch`, `loops/resume`, `loops/rm.sh`, `loops/prd.sh`, `loops/finish`, `loops/cost`, `loops/tidy`, `loops/sessions.mjs`, `loops/docs`, `loops/docs-budget.mjs` | Finish landed topics (RISA-811), the dead-journal report (RISA-789), the cost record (RISA-560); RISA-1025, 1027-1029 follow-ups. Planned held after two skeptic send-backs (a7); since released. |
| `self-recovery-3` | — | `self-recovery-2` | `backlog/registry`, `loops/prompts/plan.sh`, `loops/sample-project/prompt-golden.txt`, `loops/rotate`, `loops/rm.sh`, `loops/new.sh`, `loops/run-log`, `loops/dispatch`, `loops/land-idle`, `loops/finish` | Replan state (RISA-998), the land-idle backstop (RISA-1040) and a background-session spike for self-recovery-4 |
| `self-recovery-4` | — | `self-recovery-3` | — | Headless sessions and machinery-owned jobs (RISA-438, RISA-912, RISA-913), cut from self-recovery-3; planned from its headless spike's findings |
| `asks-relay` | hold | — | `loops/ask`, `loops/prompts`, `loops/prompt.test.mjs`, `loops/sample-project/prompt-golden.txt`, `loops/dispatch`, `loops/prd.sh`, `loops/heartbeat`, `loops/context`, `loops/host.mjs`, `loops/docs`, `docs/planner.md` | The backlog session as go-between for every agent's questions, and asks queue hygiene (RISA-467, RISA-429). Cut from inbox-agent by its planner (plans/inbox-agent-prd.md, Follow-on topic). Held 2026-11-24 to save credits; released 2026-11-28 by the user. |
| `after-split-2` | done | `after-split` | `loops/lib.sh`, `loops/hooks`, `loops/rm.sh`, `loops/machine`, `loops/test-env`, `bin/risa`, `README.md` | — |
| `risa-next-5` | — | `risa-next-4` | `loops/config`, `loops/setup`, `loops/install`, `loops/pin`, `bin/risa`, `loops/docs/project-config.md`, `README.md`, `LICENSE`, `CHANGELOG.md`, `package.json` | — |
| `risa-next-5-2` | — | `risa-next-5` | — | — |
| `fixes-nit` | standing | — | — | Standing fixes topic for small tidies users won't notice (plans/fixes-rules.md); added 2026-11-28 on the user's word so its items get a lane. |
| `fixes-bug-later` | standing | — | — | Fixes in Risa's repo that can wait: real but rare or cosmetic-adjacent, below the planned topics. Risa-only triage rule (docs/backlog.md), the user 2026-11-28. |
| `ship` | done | — | `loops/ship`, `loops/config.mjs`, `loops/prd.sh`, `release/`, `risa.json`, `vitest.config.mjs`, `loops/docs/ship.md`, `loops/docs-budget.mjs`, `loops/doc-sections.test.mjs`, `CHANGELOG.md`, `AGENTS.md` | — |
| `flavor-packs` | done | — | `loops/flavor`, `loops/captain` | Very low priority (the user, 2026-11-28): new flavor packs, data only |
| `queue-tender` | — | `asks-relay` | — | — |
| `research-store` | — | — | `backlog/inbox-store`, `loops/research`, `bin/risa`, `loops/prompts/backlog.sh`, `loops/sample-project/prompt-golden.txt`, `loops/docs/inbox.md`, `CHANGELOG.md` | — |

## Summary

<!-- Generated by `risa backlog` on every write: don't edit this table by hand. -->

| Id | Type | Status | PRD | Owner | Title |
| -- | ---- | ------ | --- | ----- | ----- |
| RISA-404 | feature | triaged | staging-ship |  | One command to ship dev to staging: push dev, open the dev into staging PR, wait for Codex's review, triage its findings into the backlog (verified against the code, duplicates noted on the existing item), merge the PR when nothing is a blocker, and notify the user only when something is |
| RISA-429 | change | triaged | asks-relay |  | Asks queue hygiene: reports that go stale are re-checked or expire, answered asks are archived, and an ask whose session has died still reaches the user |
| RISA-430 | feature | triaged | staging-ship |  | Codex findings on a PRD pull request become backlog items by tool: verified against the code, duplicates noted on the existing item, as B-404 does for the staging PR |
| RISA-436 | feature | triaged | staging-ship |  | A to-test report for a staging ship, like the landing reports of B-410 |
| RISA-438 | plan | triaged | self-recovery-4 |  | Headless orchestrator sessions: runs that need no terminal tab, so a helper cannot outlive or die with its window |
| RISA-459 | chore | triaged | — |  | Backlog: 151 items read 'live' because the dev-into-staging-into-main release merge (cc3e1d8b, B-33) put their commits on origin/main, though production hasn't launched; give live a real meaning (a production marker such as a tag or a recorded deploy) or show main as staging until launch |
| RISA-467 | feature | triaged | asks-relay |  | The backlog session is the go-between for every agent's questions: agents file to the asks queue and wait, the backlog session ranks them by how soon an answer blocks real work, asks the user itself and decides which ones ping the phone |
| RISA-584 | chore | triaged | staging-ship |  | Backlog prompt: "deploy staging" trigger that promotes dev and notifies my phone |
| RISA-722 | bug | triaged | — |  | A release run after a recorded override replaces the override's release-gate status, so a failing run blocks main again |
| RISA-780 | change | triaged | — |  | CI warns when a branch's quarantine or brake list trails dev's (follow-up of B-771 sync brings dev's CI lists) |
| RISA-794 | plan | triaged | central-backlog |  | Risa: a central agent that gathers from several repos and prioritises across them |
| RISA-814 | feature | live | usage-aware-drain | prd/usage-aware-drain | Orchestrator picks the usage drain line from the current Claude plan (e.g. ultra vs smaller plans) instead of one fixed percent |
| RISA-820 | feature | triaged | risa-next-3-2 |  | Risa: cross-repo topics: a Risa topic can change a configured subproject's code (Caretook), each side passing its own repo's checks |
| RISA-912 | plan | triaged | self-recovery-4 |  | Slices as their own headless sessions: started by a prd command, hand-offs to a file the orchestrator watches, so a slice survives an orchestrator rotation and can rotate or resume mid-slice itself |
| RISA-913 | plan | triaged | self-recovery-4 |  | Any role's long work runs as a job the machinery owns, so a hand-off never interrupts it: commands (check, land, CI waits, deploys, dev servers), watchers with a follow-up action (durable triggers the dispatcher fires), side-work subagents (headless sessions); each writes a result file, the hand-off records job ids, and the next session re-attaches instead of rerunning or re-arming |
| RISA-968 | feature | triaged |  |  | Time gates read their limits and fallbacks from the project's config (Risa's side of Caretook's B-837 and B-859; Caretook keeps its limit values, tiers and quick-check target as config) |
| RISA-995 | chore | triaged | fixes-nit | prd/fixes-nit | Usage strings and comments in the code still name the literal 'prd <command>' (loops/doc.mjs 'usage: prd doc <role>', lib.sh, skeptics.mjs and others), not the project's command |
| RISA-998 | feature | in-progress | self-recovery-3 | prd/self-recovery-3 | A "replan" state on a PRD registry row: the dispatcher sends that topic back to its planner (before… |
| RISA-1002 | feature | live | usage-aware-drain | prd/usage-aware-drain | Backup Claude account: when the current account reaches 99% usage on this machine, or on the user's word, Risa pauses work, swaps every session to the other account (work or personal) and resumes there |
| RISA-1017 | plan | triaged | risa-next-5 |  | Risa: usable by others: install without a Risa checkout, docs for outsiders, versioning (risaVersion enforced), hosts other than macOS and iTerm2 (cut from RISA-797 by the risa-next-4 planner) |
| RISA-1031 | bug | live | fixes-perf | prd/fixes-perf | risa status hung over 2 minutes in Caretook's main checkout on v0.1.8 at load 2, the morning its dispatcher had died; cause not confirmed |
| RISA-1032 | change | live | fixes-bug-urgent | prd/fixes-bug-urgent | Two fixes topics may run at once when their hot files don't overlap: dispatch-pick.mjs's startBlock refuses any standing topic while another runs ('another fixes topic … is running'), so in a repo where one fixes topic (Risa's fixes-tooling) keeps refilling, fixes-bug, fixes-perf and fixes-nit rarely or never get a lane. The hot-file check already guards overlap; keep the lane cap |
| RISA-1036 | plan | triaged | queue-tender |  | A queue-tender role: a session whose only job is keeping the lanes moving (nudging stalled orchestrators, closing idle topics, restarting the dispatcher, reordering by the user's priorities), acting on its own and asking the user only when an action risks major work, data or something critical; today the backlog session does this between other work |
| RISA-1040 | feature | in-progress | self-recovery-3 | prd/self-recovery-3 | An orchestrator that lands and stops without rotating is caught: rotate runs go into .run-log.jsonl, and the dispatcher nudges (then closes) a standing topic whose session sits idle after a land-end with nothing runnable, instead of leaving its lane held |
| RISA-1043 | change | triaged | fixes-bug-later |  | backlog set takes --note TEXT (as add does), so triage is one command and one commit; the standalone backlog note command stays for a note alone |
| RISA-1044 | feature | live | flavor-packs | prd/flavor-packs | Flavor pack: Battlestar Galactica. User addressed as Admiral; names are callsigns. backlog = Commanders (Adama, Cain, Fisk, Garner), prd = Captains (Starbuck, Apollo), slice = Viper pilot Lieutenants (Helo, Athena, Kat, Racetrack, Hotdog, Narcho), inbox = comms (Dualla, Gaeta), hotfix = deck crew (Chief Tyrol, Cally, Seelix), plan = Colonel (Tigh), recovery = Doctors (Cottle, Salik) |
| RISA-1045 | feature | live | flavor-packs | prd/flavor-packs | Flavor packs: Star Wars, four of them: rebel (user = General; Admirals Ackbar, Holdo, Raddus; X-wing pilots; mechanics; protocol droids; medical droids), jedi (user = Grand Master; Masters, Knights, Padawans, healers), empire (user = Grand Moff; Admirals Thrawn, Piett; Captains; TIE pilots; technicians) and a mixed one drawing each role from the side that fits it best (Jedi planners, Rebel pilots, droid inbox) |
| RISA-1046 | feature | live | flavor-packs | prd/flavor-packs | Flavor pack: Dune. A Great House: the user as the Padishah Emperor or a Duke, backlog = Dukes or House heads, prd = Swordmasters or Warmasters, slice = ornithopter pilots, inbox = Fremen messengers, hotfix = water engineers or Fremen craftsmen, plan = Mentats, recovery = Suk doctors |
| RISA-1047 | feature | live | flavor-packs | prd/flavor-packs | Flavor pack: Lord of the Rings. The user as a Wizard of the White Council, backlog = Wizards and Elf-lords, prd = kings and stewards, slice = Rangers and Riders, inbox = hobbits and messengers, hotfix = dwarf smiths, plan = Ents and loremasters, recovery = Elvish healers |
| RISA-1050 | change | live | fixes-bug | prd/fixes-bug | Warn when a project's pinned risa differs from the running release: risa status, and the dispatcher on start or re-exec, name both versions (a refusal is RISA-1017's versioning) |
| RISA-1052 | bug | live | fixes-bug-urgent | prd/fixes-bug-urgent | session.sh resolves its own directory (bin=$(cd "$(dirname "$0")" && pwd)) before sourcing lib.sh, whose unset CDPATH now comes too late: with CDPATH set and a relative $0, cd prints the matched path and bin gets it twice, so source "$bin/lib.sh" fails. Unset CDPATH first |
| RISA-1055 | feature | live | cross-machine-messages | prd/cross-machine-messages | Cross-machine messages through the private inbox repo: a session's message or notice to another machine's project (e.g. a ship notice to Caretook) is written to the inbox repo, that machine's dispatcher hands it to its own backlog session, and peers are found from the home-machine records, not Remote Control, which reaches only sessions on the same claude.ai account |
| RISA-1056 | feature | live | fixes-tooling | prd/fixes-tooling | Per-role context limits: each role (backlog, inbox, orchestrator, slice, planner, …) has a soft, an urgent and a hard limit with tool defaults, and a project's risa.json overrides any of them per role; today loops/context.mjs has only soft and hard, set by env (RISA_CONTEXT_LIMIT, RISA_CONTEXT_HARD_LIMIT) with per-kind defaults |
| RISA-1070 | bug | live | fixes-bug | prd/fixes-bug | risa plan --help takes --help as a topic: it made worktree .loops/plan---help and branch plan/--help |
| RISA-1074 | feature | live | usage-aware-drain | prd/usage-aware-drain | risa account setup\|use\|status: set up a second Claude config folder, point a repo's sessions at it,… |
| RISA-1077 | bug | live | fixes-bug | prd/fixes-bug | inbox session refuses a rollover hand-off the backlog session asks for, so the user has to exit it… |
| RISA-1078 | bug | live | fixes-bug | prd/fixes-bug | Home machines: a dispatcher whose project has work: false still claims the project's home on its first tick (loops/home.mjs homeTick), so a work: true machine is locked out until risa home take; check the work switch before an automatic claim |
| RISA-1079 | bug | live | fixes-bug | prd/fixes-bug | Home machines: the shared inbox session is gated on its keeper project's home as well as the inbox home (loops/home.mjs: inboxWhy = blocked; loops/dispatch.mjs: homeBlocked sets unready.inbox), so with the project's home on machine A and the inbox home taken to machine B neither keeps the inbox session |
| RISA-1080 | bug | live | fixes-bug | prd/fixes-bug | Home machines: an unparseable homes.json opens the home gate (loops/home.mjs homeTick catches the read error and carries on with no homes; names already in claimed are then neither away nor unknown, so blocked is null) and an away dispatcher starts work beside the real home; treat an unreadable claims file as ownership unknown |
| RISA-1081 | bug | live | fixes-bug | prd/fixes-bug | backlog inbox to-repo: a trunk ingest landing between the move's store write and its refused trunk push leaves the already-copied, now-filed line in the store untagged, and the next store ingest files it twice (the trunk-filed item has no inbox-key note); reconcile lines copied by earlier tries against the latest trunk before finishing |
| RISA-1082 | bug | live | fixes-bug | prd/fixes-bug | risa rotate --self reports the new inbox tab opened, but the hand-off doesn't take effect |
| RISA-1083 | bug | live | fixes-bug | prd/fixes-bug | Home machines: a running dispatcher loads the home module only at start (loops/dispatch.mjs loadHome), so a project moved with backlog inbox to-repo while it runs is never home-gated until the dispatcher restarts; recheck between ticks or restart the dispatcher when the inbox group appears |
| RISA-1084 | bug | live | fixes-bug | prd/fixes-bug | Home machines: the away gate stops the pick and the keep-alive but not contextStep and stuckStep (loops/dispatch.mjs), so a session on a machine that lost the project's home is still rotated into a fresh one and keeps working beside the new home; apply the project and inbox home gates to the automatic rotations |
| RISA-1086 | bug | live | fixes-bug | prd/fixes-bug | risa <command> --help (or -h) prints that command's usage and exits 0, and a command refuses an unknown flag instead of taking it as a topic or name: today only the top-level help works (loops/prd.sh), so risa plan --help ends in new.sh's topic refusal |
| RISA-1087 | bug | live | fixes-bug | prd/fixes-bug | risa usage keeps a session's old account's 5-hour reading after the session switches account |
| RISA-1089 | bug | live | fixes-bug | prd/fixes-bug | risa config migrate leaves a half-done move when a rule file it moves is git-ignored (or untracked with status.showUntrackedFiles=no): the dirty preflight (git status --porcelain) shows nothing, risa.json is moved and staged, git mv then fails on the rule file, and the next run refuses because .risa/ exists; check every source is tracked (git ls-files --error-unmatch) before any move |
| RISA-1090 | bug | live | fixes-bug | prd/fixes-bug | risa init writes a config whose check can't run: risa check calls the check planner first (loops/prd.sh), and check-plan.mjs refuses with 'the project config sets no paths.checkPlanRules', then the tier data is needed too; init should write usable .risa/check-plan.json and .risa/tiers.json defaults, or print the step that adds them |
| RISA-1091 | bug | live | fixes-bug | prd/fixes-bug | risa init writes a repo that fails the project-data check: project-check.mjs needs paths.preferences (a doc with a 'Default on silence … Never (--waits)' line), a planner role doc with What to ask and The skeptic pass, and <plans>/fixes-rules.md, and every other .md beside the preferences doc must be named by a role; init writes none of them (beyond the AGENTS.md and docs/ file it already names when missing), so init should write working defaults or print each step |
| RISA-1092 | feature | triaged | risa-next-5 |  | risa init: a flag for the branch prefixes (today branches.prefixes is edited by hand after init), and config.mjs check run from a Risa install with RISA_CONFIG unset checks Risa's own checkout config, not the repo in the current directory, which surprises a second repo's user (say which config it checked, or prefer the cwd's repo) |
| RISA-1093 | bug | live | fixes-tooling | prd/fixes-tooling | Entry points guarded with pathToFileURL(process.argv[1]).href are a silent no-op through a symlink (about 20 in loops/: slice-brief, status-trim, dispatch, finish, context, drain, bye, cost, host and others): run directly they work, through a symlink they print nothing and exit 0; switch them to isMain from loops/is-main.mjs |
| RISA-1094 | bug | live | fixes-bug | prd/fixes-bug | A dispatcher whose backlog command hangs freezes and ignores SIGTERM: dispatch.mjs's run()/backlog() spawnSync has no timeout, so the tick blocks, the event loop never turns and the stop handler never runs; give the call a timeout and end the tick on it |
| RISA-1095 | feature | live | fixes-tooling | prd/fixes-tooling | Ship's notify hook tells projects on other machines through risa message (cross-machine-messages),… |
| RISA-1096 | bug | live | fixes-tooling | prd/fixes-tooling | Tests time out at high load even with the load-aware limits: prd-ship's full check at load 37-40 had 15 failures and 22 timeout lines (land-unsynced 5, recover-down 2, stack 2, ask, project-check, recover-unattended, rotate, rotate-into, rotate-standing; rotate tests ran 45-77 s); the check should wait out the load gate or the limits should scale further |
| RISA-1097 | bug | live | fixes-bug | prd/fixes-bug | risa ship: a runner killed (SIGTERM) while a hook runs leaves the hook alive (runHook's spawnSync forwards no signal), and the dead runner's pid lets a second ship take over the lock, so two ships' hooks can run at once; keep the lock for the hook's lifetime (record the hook's pid or process group in the lock and check it at takeover) or stop and wait for the hook on termination |
| RISA-1098 | bug | live | fixes-bug | prd/fixes-bug | A dispatcher command that times out leaves its descendants running: run() (loops/dispatch.mjs) SIGKILLs only spawnSync's direct child, so after new.sh's setup timeout the dispatcher's undo removes the worktree while an install or stack hook under it may still be writing; run bounded commands in their own process group and end the group before the failure path and cleanup |
| RISA-1099 | bug | live | fixes-bug | prd/fixes-bug | risa ship (Risa's hook, release/ship.mjs): when the release commit is pushed to main but the tag push fails, and a backlog-only commit then lands on main, a retry doesn't see the earlier release commit (it checks only the tip), pushes a second chore(release) commit with a duplicate changelog heading, then refuses on the local tag; find the pushed release commit beneath later backlog-only commits and tag it |
| RISA-1100 | bug | live | fixes-bug | prd/fixes-bug | risa ship (release/ship.mjs compareVersions): pre-release suffixes compare as whole strings, so 0.3.0-rc.10 sorts below 0.3.0-rc.9; compare dot-separated identifiers, numeric ones numerically (highestTag and the not-above check use it) |
| RISA-1101 | bug | live | fixes-tooling | prd/fixes-tooling | Flaky test: loops/dispatch-restart.test.mjs 'the dispatcher logs why it exits (RISA-1037) > a SIGKILLed one leaves its lock and no mark: status reads dead' failed once in CI on prd/ship (run 46193680735, 73d2ebbf), a branch that touches only release/ and AGENTS.md; main's run on 583980ce passed it |
| RISA-1102 | plan | triaged | risa-next-5-2 |  | Risa on hosts other than macOS and iTerm2: tabs (another terminal or tmux), notifications and autostart (systemd user units) behind loops/host.mjs (cut from RISA-1017 by the risa-next-5 planner) |
| RISA-1103 | bug | triaged | fixes-bug |  | risa ship notify (release/ship.mjs): the report to an older-pinned project says only to set risaVersion; once risa-next-5's pin refuses an uninstalled release, it should say to run risa install <version> first |
| RISA-1104 | bug | live | fixes-bug | prd/fixes-bug | Main's CI is red since 284d251: loops/dispatch-lock.test.mjs 'a bounded command's descendants (RISA-1098) > one whose wrapper is killed from outside has its group killed by run()' fails on Linux every run (the late marker is written: the group outlives its SIGKILLed wrapper), though it passes on macOS |
| RISA-1105 | bug | live | fixes-tooling | prd/fixes-tooling | Flaky test: loops/dispatch-code.test.mjs 're-exec on new code (B-809) > a landing on the main checkout re-execs the running dispatcher between ticks' failed in CI with ENOENT on the fixture's .dispatch.log, on prd/cross-machine-messages PR #54 (run 46198798378), a branch that adds only loops/messages.mjs, its test and the plan; main's runs since 284d251 passed it |
| RISA-1106 | bug | live | fixes-bug | prd/fixes-bug | peersOf misses a project whose config is the folder form (.risa/config.json): it reads only risa.json for the asking project and for each machine config repo, so the store's peers vanish from the backlog prompt |
| RISA-1107 | bug | triaged | fixes-bug |  | The dispatcher keeps a stale message watcher when a project's inbox config changes or is removed while it runs: the watcher read inbox.repo and inbox.file at its start, and tick skips the watcher step for a project without inbox |
| RISA-1108 | bug | live | fixes-bug | prd/fixes-bug | storeProjects (backlog/inbox-store.mjs) misses a machine-config repo whose config is the folder form (.risa/config.json): it loads only risa.json and skips the repo silently, so peersOf's fallback store choice and storeProjectList never see it |
| RISA-1109 | bug | live | fixes-tooling | prd/fixes-tooling | PRD orchestrators start with no --model, so they run on the account default (Fable 5.2), not opus like every other role; rotation carries that over |
| RISA-1110 | bug | live | fixes-tooling | prd/fixes-tooling | risa ci blame answers 'unknown (could not fetch dev)' in a repo whose trunk is main (seen on prd/fixes-tooling after run 46208747794): it should read the trunk from the repo's config |
| RISA-1111 | bug | ready | fixes-bug | prd/fixes-bug | ship notify can message a project that has a checkout on this machine when that repo's config doesn't load: gather's peers drop it, so if the store knows it, notifyElsewhere (release/ship.mjs) sends it a message as well as skipping its local report |
| RISA-1112 | bug | live | fixes-tooling | prd/fixes-tooling | ci/blame.mjs's notices and filed items still say dev for the trunk ('CI: … fails on dev', 'Fails on dev too', 'dev brake …' and the BRAKE_NOTICE regex that parses it), and ci-gate.mjs's 'dev sync' messages: in a repo whose trunk is main they misname it |
| RISA-1113 | bug | ready | fixes-bug | prd/fixes-bug | A dev-brake notice stays live after its fix lands: clear it once the item's commit is on dev and the failing job has passed on a run containing it |
| RISA-1114 | change | live | fixes-perf | prd/fixes-perf | Start-up command output costs: trim what risa anchors ($0.34 a call), risa doc and risa prompt print when a role opens, since each is written to the 1h cache; role docs themselves are only 1-5k |
| RISA-1115 | change | dropped | fixes-perf |  | Fewer cold cache writes: reuse a live slice agent through SendMessage where it fits instead of spawning a fresh one, and check whether the 1h cache pays for short-lived helpers |
| RISA-1116 | change | live | fixes-perf | prd/fixes-perf | Models rule: run PRD orchestrators on Sonnet (merging, landing, waiting: about 16% of spend), send mechanical slices to Sonnet and CI-log reading and summaries to Haiku, with a redo on Opus when a result is thin; today Sonnet is under 1% of spend |
| RISA-1117 | change | live | fixes-perf | prd/fixes-perf | Waiting costs turns: price the turns orchestrators and slices spend checking CI and slice state, and replace repeated checks with one background wait that wakes the agent when the job ends |
| RISA-1118 | feature | triaged |  |  | Coordinated landings: PRDs land into main in batches by window, so each running PRD rebases and re-runs its suite once per batch instead of after every landing |
| RISA-1119 | feature | triaged |  |  | Tests by layer: a slice runs only the tests related to its change, the full suite runs once at PRD landing, and known flakes are quarantined so they don't buy a full rerun |
| RISA-1120 | change | live | fixes-perf | prd/fixes-perf | Right-size slices: the planner sizes each slice to finish in one context (under ~100k) and marks the mechanical ones for Sonnet, weighing a cold start (~50k, $0.25-0.40) against context growth |
| RISA-1121 | change | live | fixes-perf | prd/fixes-perf | Plan checks by script before the skeptic: a command checks a draft plan's mechanical rules (every slice has Blocked by, no slice touches a running topic's hot files, test budget, files and checks per slice), the planner fixes what it flags, and the skeptic brief keeps only the judgement checks (asks that belong to the user, item needs uncovered, slice size), still as a fresh agent read cold |
| RISA-1122 | chore | dropped | fixes-perf |  | Calibrate the usage meter: run one read-heavy hour and one write-heavy hour, compare the weekly meter's movement with list-price spend, and record what each token kind weighs; this decides which cost levers matter and the true weekly limit per account |
| RISA-1123 | plan | triaged | central-inbox |  | One inbox session for every project on its machine |
| RISA-1124 | bug | triaged | fixes-bug |  | The stuck-worker ask misreads an idle standing topic: for a standing topic whose Status is an idle hand-over with nothing runnable, it says 'looks stuck' and offers rotate (mid-wave) or leave, instead of saying 'idle, holding a lane' and offering close it out (risa rm) |
| RISA-1125 | bug | triaged | fixes-bug |  | A session opened on an older release than the one installed and pinned: Caretook's prd-fixes-bug was launched by v0.2.4's loops/session.sh while v0.2.5 was installed and pinned in Caretook |
| RISA-1126 | bug | live | fixes-bug-urgent | prd/fixes-bug-urgent | A peer message sent around a backlog rotation is lost: risa message risa printed 'sent m1 to risa (this machine)', but m1 never reached the new backlog session; it apparently went to the rotated one (Adm Morrow) |
| RISA-1127 | bug | live | fixes-tooling | prd/fixes-tooling | risa ship's check fails whenever backlog commits keep landing: CI cancels in progress per ref, so each backlog push cancels the run on the code commit before it (7f4d2ad, f1df3fb, e472ef1 all cancelled on 2026-11-28), and the check reads 'cancelled' as not passed |
| RISA-1128 | bug | live | fixes-tooling | prd/fixes-tooling | risa anchors checks every slice of plans/fixes-tooling-plan.md (1-64) as unmerged: their table rows were trimmed and the plan has no history file marking them merged |
| RISA-1129 | change | live | fixes-perf | prd/fixes-perf | risa status: ls.sh's own steps are unbounded (git status per worktree, the stackReady and testDb hooks, lease.sh holders, load-gate, df in disk_line); bound them as status-extra's parts now are (RISA-1031) |
| RISA-1130 | bug | triaged | fixes-nit |  | The orchestrator prompt (loops/prompts/orchestrator.sh) cites the handbook's _Docs at landing_, but loops/docs/orchestrator.md has no such heading |
| RISA-1131 | bug | triaged | fixes-ui |  | The hand-off doesn't tell me which session took over |
| RISA-1132 | bug | live | fixes-perf | prd/fixes-perf | With inbox.repo set, the project-data check still requires paths.inbox's file (plans/inbox.md missing after inbox to-repo), and removing paths.inbox fails too |
| RISA-1133 | bug | live | fixes-perf | prd/fixes-perf | prompt-render's inbox case fails for a project with inbox.repo: loops/prompts/inbox.sh:15 looks for backlog/inbox-store.mjs under the rendered repo, which has no backlog/ |
| RISA-1134 | feature | triaged | fixes-tooling |  | A backlog rotation sends its new name only to peer sessions on the same machine; peers elsewhere reach the project through the store, which routes to the current session |
| RISA-1135 | feature | live | fixes-tooling |  | The backlog prompt never routes a store-known project through Remote Control (ListAgents/SendMessage across machines): it stops working once the accounts split |
| RISA-1136 | bug | live | fixes-perf | prd/fixes-perf | check-plan's hot-file rule (workFiles in loops/check-plan.mjs) drops every file in a sentence that also keeps the slice out of one ("Edit `a.mjs` and leave `b/` alone" loses a.mjs), so a hot work file there goes unflagged |
| RISA-1137 | bug | live | usage-aware-drain | prd/usage-aware-drain | A machine-config claudeConfigDir naming ~/.claude exports CLAUDE_CONFIG_DIR=~/.claude, so Claude Code reads ~/.claude/.claude.json (no login, no trusted folders) and the session stalls at first-run setup; the pin skips accountKey's default-folder case |
| RISA-1138 | bug | live | fixes-tooling | prd/fixes-tooling | loops/status-extra.test.mjs's RISA-1031 bound test is load-sensitive: under load ~24 the stub ps hadn't written its pid file before the 1s bound killed its part, so 'expect(existsSync(pids))' failed; passes on rerun |
| RISA-1139 | bug | ready | fixes-bug | prd/fixes-bug | The messenger has no route between sessions of the same project (inbox to backlog): 'risa message <own project>' is refused, so once they're on different accounts they can't reach each other at all |
| RISA-1140 | bug | live | usage-aware-drain | prd/usage-aware-drain | account swap: a hand-opened planner's hand-off line (account.mjs handOffLine 'plan') ends the session with no replacement; say how it reopens (plannerHandOver's plan --open) or leave a hand-opened planner running |
| RISA-1141 | bug | live | usage-aware-drain | prd/usage-aware-drain | README Accounts: the new-account steps run risa account setup before the sign-in, but setup refuses a backup folder that isn't there; sign in first, or have setup make the folder |
| RISA-1142 | feature | live | usage-aware-drain | prd/usage-aware-drain | An account switch command (risa account use <name>): sets the current account through the machine config's accounts, verifies one new session's login and folder, warns that running sessions stay put and that sessions on different accounts can't message each other, and suggests the rotation order (backlog with the inbox) |
| RISA-1143 | bug | live | fixes-tooling | prd/fixes-tooling | A slice's Check field naming a command (pnpm docs:budget) is read as a test file (commands.testFile), so risa check --quick fails its unit step for a docs-only slice |
| RISA-1144 | change | triaged | fixes-perf |  | The hotfix prompt (loops/prompts/hotfix.sh) still says 'ci run <tier> --wait in the background' per command; fold it into the one-wait rule as RISA-1117 did for the orchestrator and slice prompts (its test pins the text) |
| RISA-1145 | bug | live | fixes-tooling | prd/fixes-tooling | risa ship's check refuses a release base whose CI run was cancelled: main's CI has cancel-in-progress, and backlog-only commits land on main every few minutes, so the base's run (and a rerun of it) is cancelled before it ends. Fix: ship (or its check) runs the base's CI on its own ci/ ref, or treats a cancelled base run as 'run it again', not a failure |
| RISA-1146 | bug | live | usage-aware-drain | prd/usage-aware-drain | account swap: the swap hold doesn't reach resumePrep, so a ready managed session is reopened while old-account sessions still hand off (dispatch.mjs swapOf vs resumePrep's drain) |
| RISA-1147 | bug | live | usage-aware-drain | prd/usage-aware-drain | account swap: sessions the limited stop ends on the old account during the swap's grace keep a limited mark and wait for the old account's reset instead of resuming on the new one |
| RISA-1148 | bug | live | usage-aware-drain | prd/usage-aware-drain | account swap: with RISA_CLAUDE_CONFIG_DIR set in the dispatcher's environment, accountsNow judges the drain by the machine's current account, though claudeChoiceFor opens new sessions on the pinned folder |
| RISA-1149 | feature | triaged | research-store |  | Private research storage in the inbox store: research and discussion notes kept as files in the private inbox repo (backlog/inbox-store.mjs), never in a project's repo; e.g. risa research <topic> [list\|show\|edit], readable by any project's sessions on any machine and named in hand-over briefs |
| RISA-1150 | bug | triaged | fixes-bug-urgent |  | project-check's prompt golden for the inbox case depends on the machine: it renders the inbox prompt from ~/.risa (the inbox store clone and the machine config), so a golden written on a machine lists the store's projects, while CI (no ~/.risa) renders 'inbox (exit 1) ... no inbox store: no repo in the machine config has an inbox group' and fails (Caretook prompt-golden.txt:667). Repro: env -i HOME=<empty dir> node node_modules/risa/loops/project-check.mjs. Fix: render it against a fixture store and machine config, or leave the inbox case out of the golden |
| RISA-1151 | bug | triaged | fixes-bug |  | RISA_CLAUDE_CONFIG_DIR naming ~/.claude still exports CLAUDE_CONFIG_DIR=~/.claude (the env override skips accountKey's default-folder case that the machine-config pin now takes, RISA-1137) |
| RISA-1152 | bug | live | usage-aware-drain | prd/usage-aware-drain | account swap: when an automatic swap's first reading is already 100%, the same tick's limited stop marks old-account sessions limited (the swap is computed before the state write), so they wait for the old reset |
| RISA-1153 | bug | live | usage-aware-drain | prd/usage-aware-drain | automatic swap: usableTarget accepts a backup with an active rate_limit stall when its windows are stale, absent or under the drain line, so the dispatcher swaps onto an account it knows is limited |
| RISA-1154 | bug | live | usage-aware-drain | prd/usage-aware-drain | automatic swap: with three or more accounts, A to B then B to C drops A's reset exclusion (the state keeps only the last from), so a stale-reading A can be swapped back to before its reset |
| RISA-1155 | bug | live | usage-aware-drain | prd/usage-aware-drain | account swap: autoSwapOf's backup set exempts every session on the old account from the stop line, including ones pinned there (claudeChoiceFor keeps them on it), so pinned sessions run past 98% to 100% |

## Items

### RISA-404 · feature · One command to ship dev to staging: push dev, open the dev into staging PR, wait for Codex's review, triage its findings into the backlog (verified against the code, duplicates noted on the existing item), merge the PR when nothing is a blocker, and notify the user only when something is

- status: triaged
- prd: staging-ship
- owner:
- commit:

- 2026-11-21 (Robert Bo Davis): Asked for 2026-11-21 after doing it by hand on PR #25. Proposed for orchestration-3 (the dispatcher): same unattended tooling, and it can raise a blocker through orchestration-2's asks queue (pnpm prd ask). To settle in the PRD: what counts as a blocker (today's rule: critical and breaking only, the rest are follow-ups); staging changes only by PR and is deployed by deploy.yml; Codex signals no findings with a thumbs-up reaction and no review, so the wait reads its summary comment's state; a timeout when Codex never answers.
- 2026-11-21 (plan/orchestration-3): Moved out of orchestration-3 by its planner (2026-11-21) to keep that PRD at six slices: orchestration-3 is the dispatcher core (B-392, B-426, B-427, B-428, B-439). The grouping and the row order of the four follow-on topics are the planner's; plans/orchestration-3-prd.md, Follow-on topics.
- 2026-11-24 (plan/staging-ship): plan/staging-ship (2026-11-24): planned in plans/staging-ship-plan.md (7 slices, held until the user lifts it, a160). B-584 and B-241 moved in from fixes-tooling: B-584 is this feature's trigger and stays open after slice 7 until a real push reaches the phone (B-586); B-241 could make a release PR read as clean.
- 2026-11-27 (the Risa move, B-543): Was B-404 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).

### RISA-429 · change · Asks queue hygiene: reports that go stale are re-checked or expire, answered asks are archived, and an ask whose session has died still reaches the user

- status: triaged
- prd: asks-relay
- owner:
- commit:

- 2026-11-21 (Robert Bo Davis): Filed from the backlog session 2026-11-21 after a gap review of the upcoming orchestration runs; the user chose to file it. Report a3 still says the fixes topics are on hold though the registry disagrees; asks.mjs has --done but no expiry or archive; a push needs a live session (a push service was out of scope for orchestration-2).
- 2026-11-21 (plan/orchestration-3): Moved out of orchestration-3 by its planner (2026-11-21) to keep that PRD at six slices: orchestration-3 is the dispatcher core (B-392, B-426, B-427, B-428, B-439). The grouping and the row order of the four follow-on topics are the planner's; plans/orchestration-3-prd.md, Follow-on topics.
- 2026-11-21 (plan/inbox-agent): Moved out of inbox-agent by its planner (2026-11-21) to keep that PRD at six slices; the new topic asks-relay sits in the row after it. Planner's sketch for the next planner, none of it decided: (1) pnpm prd ask gains how blocking the question is (blocked now, blocked soon, not blocking), stated by the asker; (2) a pure ranking of open asks from the session records, worktrees and registry (is the asker live and waiting, does it hold a slot, is a topic queued behind it), shown by pnpm prd asks; (3) each ask records when it was relayed and when the phone was pushed, and the backlog session marks itself live and the user active, so a push goes out only for a blocked-now question the user hasn't seen; (4) the fallback with no go-between live: after some minutes the waiting command tells its asker to push for itself, and the dispatcher's helper pushes for an asker that has died; (5) every prompt but the backlog and inbox sessions files and waits instead of asking in its tab; (6) hygiene: reports expire after a few days and the go-between re-checks an old one against pnpm prd status before showing it, answered and dismissed asks move to an archive folder after a day with ids never reused and still found by id (the dispatcher reads answers by id), a reopened session lists its topic's answered asks. The two questions B-467's note names for its planner (the fallback, and a question already settled by preferences) are still open: both look cheap to change, so the handbook's list says decide them.
- 2026-11-27 (the Risa move, B-543): Was B-429 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).

### RISA-430 · feature · Codex findings on a PRD pull request become backlog items by tool: verified against the code, duplicates noted on the existing item, as B-404 does for the staging PR

- status: triaged
- prd: staging-ship
- owner:
- commit:

- 2026-11-21 (Robert Bo Davis): Filed from the backlog session 2026-11-21 after a gap review of the upcoming orchestration runs; the user chose to file it. Today orchestrator.md step 4 has the orchestrator file them by hand. Could share code with B-404.
- 2026-11-21 (plan/orchestration-3): Moved out of orchestration-3 by its planner (2026-11-21) to keep that PRD at six slices: orchestration-3 is the dispatcher core (B-392, B-426, B-427, B-428, B-439). The grouping and the row order of the four follow-on topics are the planner's; plans/orchestration-3-prd.md, Follow-on topics.
- 2026-11-24 (plan/staging-ship): plan/staging-ship (2026-11-24): planned in plans/staging-ship-plan.md (7 slices, held until the user lifts it, a160). B-584 and B-241 moved in from fixes-tooling: B-584 is this feature's trigger and stays open after slice 7 until a real push reaches the phone (B-586); B-241 could make a release PR read as clean.
- 2026-11-27 (the Risa move, B-543): Was B-430 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).

### RISA-436 · feature · A to-test report for a staging ship, like the landing reports of B-410

- status: triaged
- prd: staging-ship
- owner:
- commit:

- 2026-11-21 (Robert Bo Davis): Filed from the backlog session 2026-11-21 after a gap review of the upcoming orchestration runs; the user chose to file it. B-410 left it undecided as a follow-up; belongs with B-404 (ship dev to staging).
- 2026-11-21 (plan/orchestration-3): Moved out of orchestration-3 by its planner (2026-11-21) to keep that PRD at six slices: orchestration-3 is the dispatcher core (B-392, B-426, B-427, B-428, B-439). The grouping and the row order of the four follow-on topics are the planner's; plans/orchestration-3-prd.md, Follow-on topics.
- 2026-11-24 (plan/staging-ship): plan/staging-ship (2026-11-24): planned in plans/staging-ship-plan.md (7 slices, held until the user lifts it, a160). B-584 and B-241 moved in from fixes-tooling: B-584 is this feature's trigger and stays open after slice 7 until a real push reaches the phone (B-586); B-241 could make a release PR read as clean.
- 2026-11-27 (the Risa move, B-543): Was B-436 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).

### RISA-438 · plan · Headless orchestrator sessions: runs that need no terminal tab, so a helper cannot outlive or die with its window

- status: triaged
- prd: self-recovery-4
- owner:
- commit:

- 2026-11-21 (Robert Bo Davis): Filed from the backlog session 2026-11-21 after a gap review of the upcoming orchestration runs; the user chose to file it. Deferred in the orchestration-2 PRD with no item; a large idea, may deserve its own topic.
- 2026-11-21 (plan/orchestration-3): Moved out of orchestration-3 by its planner (2026-11-21) to keep that PRD at six slices: orchestration-3 is the dispatcher core (B-392, B-426, B-427, B-428, B-439). The grouping and the row order of the four follow-on topics are the planner's; plans/orchestration-3-prd.md, Follow-on topics.
- 2026-11-22 (plan/self-recovery): Moved to self-recovery-2 by the self-recovery planner to keep that PRD at six slices. A headless session has no status line, so it needs another source for the usage reading.
- 2026-11-27 (the Risa move, B-543): Was B-438 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-27 (plan/self-recovery-2): Moved to self-recovery-3 by the self-recovery-2 planner (2026-11-27) to keep that PRD at six slices; spike Claude Code's background sessions first (plans/self-recovery-2-prd.md, Notes).
- 2026-11-28 (Robert Bo Davis): Moved to self-recovery-4 on the user's word (2026-11-28): self-recovery-3 covers RISA-998, RISA-1040 and a spike of Claude Code background sessions; this topic is planned from the spike's findings.

### RISA-459 · chore · Backlog: 151 items read 'live' because the dev-into-staging-into-main release merge (cc3e1d8b, B-33) put their commits on origin/main, though production hasn't launched; give live a real meaning (a production marker such as a tag or a recorded deploy) or show main as staging until launch

- status: triaged
- prd: —
- owner:
- commit:

- 2026-11-21 (slice/fixes-nit/3): From B-380 (fixes-nit slice 3), 2026-11-21: status is derived (scripts/backlog/format.mjs derive: containing origin/main means live) and recomputed on every write, so a hand or bulk set of live items back to staging would be undone, and archived items can't be set at all. Not changed here. Option: derive live from a production tag or deploy record instead of origin/main; the status words in docs/agents/backlog.md follow.
- 2026-11-23 (Robert Bo Davis): fixes-tooling wave order (the user, 2026-11-23: keep one topic, organize waves by kind of work; replaces the plan Status list of wave 3 candidates). Order: 3 context, dispatcher, sessions; 4 known flakes by cause; 5 re-measure test flakes; 6 check flow; 7 landing, Codex, cleanup; 8 planning and prompts. This item: wave 7 (landing, Codex, cleanup). After agent-autonomy, which holds the landing scripts.
- 2026-11-27 (the Risa move, B-543): Was B-459 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-27 (prd/fixes-tooling): The user, 2026-11-27 (overriding a6, relayed by risa-c9): move to Caretook's backlog; not fixed in fixes-tooling. Caretook's repo isn't on this machine, so it was taken out of fixes-tooling here, to be filed in Caretook's backlog.

### RISA-467 · feature · The backlog session is the go-between for every agent's questions: agents file to the asks queue and wait, the backlog session ranks them by how soon an answer blocks real work, asks the user itself and decides which ones ping the phone

- status: triaged
- prd: asks-relay
- owner:
- commit:

- 2026-11-21 (Robert Bo Davis): User, 2026-11-21 (backlog session): the user keeps a backlog session (fable) and an inbox session (opus) running while available, and handles their context and restarts. Agreed shape: the asks queue is the transport, not a broadcast message (a broadcast misses agents started later and is lost over a restart). Prompts change so no agent pushes or asks in its own tab, by-hand 'asks first' sessions included: all file with pnpm prd ask and wait. The asker states how blocking the ask is (blocked now, blocked soon, not blocking); the backlog session checks that against pnpm prd status (is the session waiting, does it hold a slot, is a planner or topic queued behind it). On startup it reads the open questions, ranks them and asks whether the user is free to answer; it watches the queue after that. Phone push only for blocked-now asks when the user hasn't been active in the backlog session; the rest are batched into the next poll, reports as a digest with no push. It relays the question and options verbatim, records the answer with pnpm prd answer and never answers for the user. Planner to ask the user: (1) the fallback when no backlog session is live or a blocking ask goes unanswered (proposed: the ask pushes itself as today, after some minutes); (2) a question already settled by docs/agents/preferences.md or an earlier answer: one-tap confirm (proposed) or answered outright. Sits with B-425 (the inbox agent) and B-429 (asks queue hygiene). Triage: tooling feature on the asks queue and the backlog prompt, the inbox-agent topic's hot files.
- 2026-11-21 (plan/inbox-agent): Moved out of inbox-agent by its planner (2026-11-21) to keep that PRD at six slices; the new topic asks-relay sits in the row after it. Planner's sketch for the next planner, none of it decided: (1) pnpm prd ask gains how blocking the question is (blocked now, blocked soon, not blocking), stated by the asker; (2) a pure ranking of open asks from the session records, worktrees and registry (is the asker live and waiting, does it hold a slot, is a topic queued behind it), shown by pnpm prd asks; (3) each ask records when it was relayed and when the phone was pushed, and the backlog session marks itself live and the user active, so a push goes out only for a blocked-now question the user hasn't seen; (4) the fallback with no go-between live: after some minutes the waiting command tells its asker to push for itself, and the dispatcher's helper pushes for an asker that has died; (5) every prompt but the backlog and inbox sessions files and waits instead of asking in its tab; (6) hygiene: reports expire after a few days and the go-between re-checks an old one against pnpm prd status before showing it, answered and dismissed asks move to an archive folder after a day with ids never reused and still found by id (the dispatcher reads answers by id), a reopened session lists its topic's answered asks. The two questions B-467's note names for its planner (the fallback, and a question already settled by preferences) are still open: both look cheap to change, so the handbook's list says decide them.
- 2026-11-27 (the Risa move, B-543): Was B-467 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).

### RISA-584 · chore · Backlog prompt: "deploy staging" trigger that promotes dev and notifies my phone

- status: triaged
- prd: staging-ship
- owner:
- commit:

- 2026-11-22 (Robert Bo Davis): From the user, 2026-11-22. Add a "deploy staging" trigger to the backlog session prompt (scripts/loops/prompt.sh). Workflow: find or open the dev to staging PR; wait for Codex and triage its findings (verified non-blockers become backlog follow-ups); check what changed since the reviewed commit; if no blockers, merge pinned to the checked head with a Conventional subject; watch deploy.yml in the background; when it ends, success or failure, call the PushNotification tool so the result reaches the phone. A blocker stops the merge and is pushed as well. Triaged to fixes-tooling: prompt tooling.
- 2026-11-22 (Robert Bo Davis): The phone step depends on B-586 (pushes from the backlog session do not arrive): fix or replace that route first.
- 2026-11-23 (Robert Bo Davis): fixes-tooling wave order (the user, 2026-11-23: keep one topic, organize waves by kind of work; replaces the plan Status list of wave 3 candidates). Order: 3 context, dispatcher, sessions; 4 known flakes by cause; 5 re-measure test flakes; 6 check flow; 7 landing, Codex, cleanup; 8 planning and prompts. This item: wave 8 (planning and prompts). After agent-autonomy, which holds prompt.sh.
- 2026-11-24 (plan/staging-ship): plan/staging-ship (2026-11-24): planned in plans/staging-ship-plan.md (7 slices, held until the user lifts it, a160). B-584 and B-241 moved in from fixes-tooling: B-584 is this feature's trigger and stays open after slice 7 until a real push reaches the phone (B-586); B-241 could make a release PR read as clean.
- 2026-11-27 (the Risa move, B-543): Was B-584 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).

### RISA-722 · bug · A release run after a recorded override replaces the override's release-gate status, so a failing run blocks main again

- status: triaged
- prd: —
- owner:
- commit:

- 2026-11-23 (prd/test-gates-2): From test-gates-2 slice 6: decide whether a run should keep an OVERRIDE on the same commit.
- 2026-11-24 (prd/fixes-tooling): Proposed by the fixes-tooling orchestrator 2026-11-24. This item: wave 7 (landing, Codex, cleanup).
- 2026-11-27 (the Risa move, B-543): Was B-722 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-27 (prd/fixes-tooling): The user, 2026-11-27 (overriding a6, relayed by risa-c9): move to Caretook's backlog; not fixed in fixes-tooling. Caretook's repo isn't on this machine, so it was taken out of fixes-tooling here, to be filed in Caretook's backlog.

### RISA-780 · change · CI warns when a branch's quarantine or brake list trails dev's (follow-up of B-771 sync brings dev's CI lists)

- status: triaged
- prd: —
- owner:
- commit:

- 2026-11-24 (Robert Bo Davis): Left out of hotfix sync-shared (PR #162) on the user's word; filed at landing 2026-11-24
- 2026-11-27 (the Risa move, B-543): Was B-780 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-27 (prd/fixes-tooling): The user, 2026-11-27 (overriding a6, relayed by risa-c9): move to Caretook's backlog; not fixed in fixes-tooling. Caretook's repo isn't on this machine, so it was taken out of fixes-tooling here, to be filed in Caretook's backlog.

### RISA-794 · plan · Risa: a central agent that gathers from several repos and prioritises across them

- status: triaged
- prd: central-backlog
- owner:
- commit:

- 2026-11-24 (plan/orchestration-split): Filed 2026-11-24 from the orchestration-split planning: after the move (plans/orchestration-split-move.md). How Risa reads each configured repo's backlog and registry and orders work across projects; where tool state lives (today each repo's .loops/).
- 2026-11-25 (Robert Bo Davis): Decided by the user 2026-11-25: each project's plans stay in its own repo; Risa keeps its own plans plus the lighter cross-project prioritization plans in Risa's repo.
- 2026-11-27 (the Risa move, B-543): Was B-794 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-28 (plan/risa-next-3): Planned in risa-next-3 (2026-11-28): plans/risa-next-3-prd.md, five slices; row held after two skeptic send-backs, landed on the user's word (a76).

### RISA-814 · feature · Orchestrator picks the usage drain line from the current Claude plan (e.g. ultra vs smaller plans) instead of one fixed percent

- status: live
- prd: usage-aware-drain
- owner: prd/usage-aware-drain
- commit: 95dff8e

- 2026-11-25 (Robert Bo Davis): User 2026-11-25: on hold; for a future iteration after the orchestrator split (Risa). Today's line is a fixed 95% (CARETOOK_USAGE_DRAIN) whatever the plan.
- 2026-11-27 (the Risa move, B-543): Was B-814 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-28 (slice/usage-aware-drain/1): slice 1 built (b4dc393): PLAN_LINES/drainLineFor/planOf in loops/drain.mjs; drainSettings(env, plan) gains a 'line' text; dispatch drainOf/drainStep pass the plan.

### RISA-820 · feature · Risa: cross-repo topics: a Risa topic can change a configured subproject's code (Caretook), each side passing its own repo's checks

- status: triaged
- prd: risa-next-3-2
- owner:
- commit:

- 2026-11-25 (Robert Bo Davis): User, 2026-11-25 (backlog session): a Risa topic opens a worktree in Risa and in each subproject it touches; each runs its own risa.json checks, and the topic lands only when all pass. Risa lands and releases first, then the subproject lands with its expected Risa version bumped. One direction only: a subproject topic that needs a Risa change files a Risa item. Stage 1 keeps the door open (per-repo worktree and lease names) and adds no slices.
- 2026-11-25 (Robert Bo Davis): Orchestrator check (2026-11-25): stage 1 doesn't block this; its slice 3 puts repo and .loops lookup in one lib.sh function. Still for this item's design: (1) leases sit in each repo's .loops/, so two repos each allow 2 checks and 2 browsers, and only the load gate is machine-wide; (2) topic and session names are unique per repo, not across repos.
- 2026-11-27 (the Risa move, B-543): Was B-820 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-28 (plan/risa-next-3): Cut from risa-next-3 by its planner (2026-11-28): this PRD stays small; risa-next-3 builds the cross-project gather and ranks (RISA-794) that this topic can build on.

### RISA-912 · plan · Slices as their own headless sessions: started by a prd command, hand-offs to a file the orchestrator watches, so a slice survives an orchestrator rotation and can rotate or resume mid-slice itself

- status: triaged
- prd: self-recovery-4
- owner:
- commit:

- 2026-11-26 (Robert Bo Davis): 2026-11-26: the user's word. Builds on B-438 headless sessions. Cause it addresses: B-877 (subagent slices died with a mid-wave orchestrator rotation; fbcf69b2 only refuses that rotation). Also lets a slice start its own helpers (B-882 model per role). Covers the hand-off half of B-881. Touches session/open-session/dispatch: after orchestration-split-3.
- 2026-11-27 (the Risa move, B-543): Was B-912 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-27 (plan/self-recovery-2): Moved to self-recovery-3 by the self-recovery-2 planner (2026-11-27) to keep that PRD at six slices; spike Claude Code's background sessions first (plans/self-recovery-2-prd.md, Notes).
- 2026-11-28 (Robert Bo Davis): Moved to self-recovery-4 on the user's word (2026-11-28): self-recovery-3 covers RISA-998, RISA-1040 and a spike of Claude Code background sessions; this topic is planned from the spike's findings.

### RISA-913 · plan · Any role's long work runs as a job the machinery owns, so a hand-off never interrupts it: commands (check, land, CI waits, deploys, dev servers), watchers with a follow-up action (durable triggers the dispatcher fires), side-work subagents (headless sessions); each writes a result file, the hand-off records job ids, and the next session re-attaches instead of rerunning or re-arming

- status: triaged
- prd: self-recovery-4
- owner:
- commit:

- 2026-11-26 (Robert Bo Davis): 2026-11-26: the user's word. Every role: orchestrator, slice, backlog, inbox, hotfix, watchers, side work at the user's request. Companion to B-912 (slices as headless sessions) and B-438. Seen: prd sessions own their pnpm prd check/land/watch commands, so a mid-run rotation cuts them off; the backlog session's staging-deploy watch survives only by the brief re-arming it. Builds on the check leases. Risa work for the work account.
- 2026-11-27 (the Risa move, B-543): Was B-913 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-27 (plan/self-recovery-2): Moved to self-recovery-3 by the self-recovery-2 planner (2026-11-27) to keep that PRD at six slices; spike Claude Code's background sessions first (plans/self-recovery-2-prd.md, Notes).
- 2026-11-28 (Robert Bo Davis): Moved to self-recovery-4 on the user's word (2026-11-28): self-recovery-3 covers RISA-998, RISA-1040 and a spike of Claude Code background sessions; this topic is planned from the spike's findings.

### RISA-968 · feature · Time gates read their limits and fallbacks from the project's config (Risa's side of Caretook's B-837 and B-859; Caretook keeps its limit values, tiers and quick-check target as config)

- status: triaged
- prd:
- owner:
- commit:

- 2026-11-27 (Robert Bo Davis): 2026-11-27, the user's word: out of fixes-tooling (a feature, not a fix), unassigned until it's better understood.

### RISA-995 · chore · Usage strings and comments in the code still name the literal 'prd <command>' (loops/doc.mjs 'usage: prd doc <role>', lib.sh, skeptics.mjs and others), not the project's command

- status: triaged
- prd: fixes-nit
- owner: prd/fixes-nit
- commit:

- 2026-11-27 (prd/after-split): Seen by after-split slice 6 (2026-11-27), which changed only the generic docs
- 2026-11-28 (prd/fixes-nit): Wave 1 (prd/fixes-nit, slices 1-4) did loops/ and ci/. Left for a later wave: backlog/ and loops/dispatch* (hot for risa-next-2); drain.mjs's ps regex and ask.mjs's prd- session-kind map are behaviour, not wording.
- 2026-11-28 (prd/fixes-nit): fixes-nit wave 1 (6881ff5) did loops/ and ci/; left: backlog/ and loops/dispatch*, hot for risa-next-2: a later fixes-nit wave once it lands (plan's 'The command-name rule' is the spec)

### RISA-998 · feature · A "replan" state on a PRD registry row: the dispatcher sends that topic back to its planner (before…

- status: in-progress
- prd: self-recovery-3
- owner: prd/self-recovery-3
- commit:

- 2026-11-27 (Robert Bo Davis): From the inbox: A "replan" state on a PRD registry row: the dispatcher sends that topic back to its planner (before it runs or between waves) to replan the whole PRD
- 2026-11-27 (Robert Bo Davis): Triage: risa-next, the bin for new dispatcher and registry features; the user chose a whole-PRD replan (a registry state), not an item status. Could join self-recovery-3 instead (both touch loops/dispatch).
- 2026-11-28 (Robert Bo Davis): When this ships, tell Caretook's backlog session which version or commit has it (asked 2026-11-28; Caretook's pin was v0.1.8 then).

### RISA-1002 · feature · Backup Claude account: when the current account reaches 99% usage on this machine, or on the user's word, Risa pauses work, swaps every session to the other account (work or personal) and resumes there

- status: live
- prd: usage-aware-drain
- owner: prd/usage-aware-drain
- commit: 7d3e22a

- 2026-11-27 (Robert Bo Davis): 2026-11-27, the user's word: filed into risa-next. Builds on what exists: a Claude config folder per project or role (host.mjs claudeConfigDir, RISA_CLAUDE_CONFIG_DIR, machine config; Caretook B-543 slice 7), per-account usage readings, and RISA-927 (the drain reads each session's own account, fixes-tooling wave 3 slice 18). New: the machine config names two accounts (config folders) and which is current; a trigger at 99% (5-hour or weekly) on the current one, or a user command (e.g. risa account swap, from the phone too); pause the dispatcher, drain or rotate running sessions at a safe point, reopen them on the other account's folder, resume. Related: usage-aware-drain (RISA-814 drain line per plan), self-recovery (sessions reopening cleanly).
- 2026-11-27 (Robert Bo Davis): 2026-11-27, the user's word: the backup account's config folder shares, by symlink to the main one, everything that must persist between them: memory (projects/<repo>/memory), settings (settings.json, keybindings.json), CLAUDE.md, skills, agents, commands, plugins and hooks scripts, and the session transcripts (projects/) so a swapped session can resume its conversation. Account-specific, never linked: the sign-in (.claude.json's account and the keychain entry), usage and rate-limit caches. A risa command sets the links up and checks them (machine check), and says which entries it found that it doesn't know.
- 2026-11-27 (Robert Bo Davis): 2026-11-27, from Caretook's backlog (Garrett), read from that machine's disk: ~/.claude is personal, ~/.claude-work the other. A local-only Caretook script (.local/account-switch/switch-account.sh, git-excluded) does 'setup DIR': symlinks CLAUDE.md, settings.json, skills, plugins to ~/.claude and each projects/<slug>/memory (re-run for new memory; skips linked and real files). Kept per account: login, transcripts (so no --resume across accounts), .claude.json (trust, onboarding), history.jsonl, file-history, session-env, sessions, shell-snapshots, backups, cache, Remote Control pairing, claude.ai connectors, artifacts. Sign-in: CLAUDE_CONFIG_DIR=~/.claude-work claude, /login, trust the repo, /exit. 'use work' sets machine.json repos[<path>].claudeConfigDir and runs machine check; 'use personal' removes it; 'status' prints host.mjs claudeChoiceFor per role; warns when RISA_CLAUDE_CONFIG_DIR is set (it overrides). Switch steps: hand off, pause dispatcher, use work, close sessions, resume (keep-alive reopens). Gotchas: a plain claude stays personal (hand-started work sessions need CLAUDE_CONFIG_DIR=… claude --remote-control <name>); running sessions keep their account until restart; keep all sessions on one account at a time (drain readings, B-927/RISA-927); the phone app stays personal, the work account is reached by browser; ~/.claude/skills is itself a symlink (two hops). Open for planning: the user's earlier note wants transcripts shared so a swapped session resumes; this setup keeps them per account. The plan moves this script into Risa (a risa account command).
- 2026-11-27 (Robert Bo Davis): 2026-11-27, the user's word: transcripts stay per account, as on the other machine; a swap is a hand-off: each session reopens fresh on the other account from its brief. This replaces the earlier note's 'share the transcripts'.
- 2026-11-27 (Robert Bo Davis): 2026-11-27, the user's word: separate transcripts is for now; once agents depend less on their context (hand-offs and jobs that survive them, e.g. RISA-913), resuming across accounts matters less. Revisit then.
- 2026-11-28 (Robert Bo Davis): 2026-11-28, the user's word: usage-aware-drain runs after cross-machine-messages (RISA-1055), so a swap never cuts machines off from each other (Remote Control reaches only one account's sessions). Goal: this machine on business with personal as backup, the other machine the reverse.
- 2026-11-28 (prd/usage-aware-drain): Codex on PR #60 (wave 1): with a non-default current account and a dispatcher started without CLAUDE_CONFIG_DIR, the dispatcher's drain (dispatch.mjs drainOf) still judges by the default account's plan and readings while claudeChoiceFor opens new sessions on the current account. This is slice 5's build (the dispatcher's own drain and sessionDrains' fallback take the current account, through accountKey, for readUsage and planOf both); slice 5's hand-off must show a test for it.
- 2026-11-28 (prd/usage-aware-drain): PR #64 Codex P1 (r4729766270): with a swap, the dispatcher's drain (dispatch.mjs claudeAccount(env), dispatch-pick.mjs hold) still judges the old account, so starts stay blocked; slice 5's build (drain takes the current account through accountKey) fixes it; its hand-off must show the test.
- 2026-11-28 (slice/usage-aware-drain/5): slice 5 (82bd10f): the PR #64 P1 / PR #60 fix (dispatcher's drain and sessionDrains' fallback judge the current account via accountsNow/accountKey) is shown by loops/dispatch-drain.test.mjs 'the dispatcher's drain judges the current account, never its own environment's (PR #64's P1)'; it fails with accountsNow returning claudeAccount(env).
- 2026-11-28 (prd/usage-aware-drain): Slice 5 merged (53bee71); slice 6 remains. Marked done by mistake at wave 3, set back to in-progress.

### RISA-1017 · plan · Risa: usable by others: install without a Risa checkout, docs for outsiders, versioning (risaVersion enforced), hosts other than macOS and iTerm2 (cut from RISA-797 by the risa-next-4 planner)

- status: triaged
- prd: risa-next-5
- owner:
- commit:

- 2026-11-28 (plan/risa-next-4): Cut from RISA-797 by plan/risa-next-4 (2026-11-28): risa-next-4 proves Risa on a second repo; this is the release half.
- 2026-11-28 (plan/risa-next-5): Planned by plan/risa-next-5 (2026-11-28): slices 3-5 (install, the pin, outsider docs and license); the hosts half is RISA-1102 (risa-next-5-2).

### RISA-1031 · bug · risa status hung over 2 minutes in Caretook's main checkout on v0.1.8 at load 2, the morning its dispatcher had died; cause not confirmed

- status: live
- prd: fixes-perf
- owner: prd/fixes-perf
- commit: a2759f3

- 2026-11-28 (Robert Bo Davis): Seen 2026-11-28 by Caretook's backlog session; may be related to the dead dispatcher (see the item filed beside it). fixes-perf: speed, not wrong output, until a cause shows otherwise.

### RISA-1032 · change · Two fixes topics may run at once when their hot files don't overlap: dispatch-pick.mjs's startBlock refuses any standing topic while another runs ('another fixes topic … is running'), so in a repo where one fixes topic (Risa's fixes-tooling) keeps refilling, fixes-bug, fixes-perf and fixes-nit rarely or never get a lane. The hot-file check already guards overlap; keep the lane cap

- status: live
- prd: fixes-bug-urgent
- owner: prd/fixes-bug-urgent
- commit: 61a2363

- 2026-11-28 (Robert Bo Davis): The user's choice 2026-11-28, over adding rows only or folding everything into fixes-tooling. fixes-nit and fixes-perf still have no registry row, so they need rows to run at all. fixes-tooling: the dispatcher's scripts; one rule in loops/dispatch-pick.mjs plus its test.
- 2026-11-28 (Robert Bo Davis): Moved from fixes-tooling to fixes-bug 2026-11-28: fixes-tooling is retiring in Risa's repo; normal urgency.
- 2026-11-28 (Robert Bo Davis): Moved to fixes-bug-urgent on the user's word (2026-11-28): with it the second lane can run another fixes topic; for the next wave beside RISA-1037 and RISA-1038.
- 2026-11-28 (prd/fixes-bug-urgent): Landing fold left: loops/rotate.mjs:19-20 (standingClose header) still lists 'another fixes topic running'; loops/rotate is usage-aware-drain's hot prefix, so fold it once that topic lands (a fixes-nit tidy).

### RISA-1036 · plan · A queue-tender role: a session whose only job is keeping the lanes moving (nudging stalled orchestrators, closing idle topics, restarting the dispatcher, reordering by the user's priorities), acting on its own and asking the user only when an action risks major work, data or something critical; today the backlog session does this between other work

- status: triaged
- prd: queue-tender
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): The user, 2026-11-28, beside the keep-queues-moving rule now held by the backlog session. asks-relay already plans the backlog session as go-between for every agent's questions; its planner weighs a separate queue-tender against folding this into the backlog role, alongside RISA-1033 and RISA-1034's stall detection.

### RISA-1040 · feature · An orchestrator that lands and stops without rotating is caught: rotate runs go into .run-log.jsonl, and the dispatcher nudges (then closes) a standing topic whose session sits idle after a land-end with nothing runnable, instead of leaving its lane held

- status: in-progress
- prd: self-recovery-3
- owner: prd/self-recovery-3
- commit:

- 2026-11-28 (Robert Bo Davis): Seen on Caretook 2026-11-28: fixes-bug landed wave 27 (PR #323), pushed Status, reported and stopped; it skipped orchestrator step 7 (fold, drain, rotate), so RISA-952's standing-close never ran and the lane stayed held under cap 2. Reported by Caretook's backlog session. Backstop for a skipped step, not a rotate bug; related to RISA-1036's queue tender.
- 2026-11-28 (Robert Bo Davis): Again on Risa 2026-11-28: self-recovery-2 landed its last wave (PR #23, 13:43Z) and ended with its registry row still 'planned' (all 7 items live), so it read as waiting and filled the lookahead; the backlog session set flags+=done by hand.
- 2026-11-28 (Robert Bo Davis): 2026-11-28, from Caretook's backlog (Adm Ross): seen live. Caretook's prd-fixes-bug, standing, was on an idle hand-over (no triaged items, no slice worktrees, no landing journal, other items held or waiting for a lead). The dispatcher restarted it three times, a minute apart; each start only committed another 'idle recheck; hand-over' (6d78eb1a8, f7239f689, 5a5a8e030) while it held 1 of 2 lanes, and seven topics sat at 'no free slot'. Closed only after the user picked 'close it out' (risa rm). Wanted: an idle standing orchestrator runs risa rm itself, or the dispatcher closes it, instead of being restarted into another recheck.

### RISA-1043 · change · backlog set takes --note TEXT (as add does), so triage is one command and one commit; the standalone backlog note command stays for a note alone

- status: triaged
- prd: fixes-bug-later
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): Reported by Caretook's backlog session 2026-11-28 (v0.2.0): 'risa backlog set B-1015 prd=fixes-ui status=triaged note=…' printed: can't set "note" (use status, type, title, prd, owner or commit). Text in loops/prompts/backlog.sh (also orchestrator.sh, sample-project/prompt-golden.txt). Workaround: a separate risa backlog note.
- 2026-11-28 (Robert Bo Davis): The user's pick (2026-11-28): set gets --note, and the separate note command stays as well. The guide's triage line then reads right as written.

### RISA-1044 · feature · Flavor pack: Battlestar Galactica. User addressed as Admiral; names are callsigns. backlog = Commanders (Adama, Cain, Fisk, Garner), prd = Captains (Starbuck, Apollo), slice = Viper pilot Lieutenants (Helo, Athena, Kat, Racetrack, Hotdog, Narcho), inbox = comms (Dualla, Gaeta), hotfix = deck crew (Chief Tyrol, Cally, Seelix), plan = Colonel (Tigh), recovery = Doctors (Cottle, Salik)

- status: live
- prd: flavor-packs
- owner: prd/flavor-packs
- commit: b8297ba

- 2026-11-28 (Robert Bo Davis): Very low priority, the user's word (2026-11-28). Data only: a PACKS entry in loops/flavor.mjs (address, a rank and name pool per role: backlog, prd, slice, inbox, hotfix, plan, recovery), with rank short forms (RISA-1039) and a log name (RISA-1041) once those land. The user picked 'Admiral, callsigns'.

### RISA-1045 · feature · Flavor packs: Star Wars, four of them: rebel (user = General; Admirals Ackbar, Holdo, Raddus; X-wing pilots; mechanics; protocol droids; medical droids), jedi (user = Grand Master; Masters, Knights, Padawans, healers), empire (user = Grand Moff; Admirals Thrawn, Piett; Captains; TIE pilots; technicians) and a mixed one drawing each role from the side that fits it best (Jedi planners, Rebel pilots, droid inbox)

- status: live
- prd: flavor-packs
- owner: prd/flavor-packs
- commit: 58a7858

- 2026-11-28 (Robert Bo Davis): Very low priority, the user's word (2026-11-28). Data only: a PACKS entry in loops/flavor.mjs (address, a rank and name pool per role: backlog, prd, slice, inbox, hotfix, plan, recovery), with rank short forms (RISA-1039) and a log name (RISA-1041) once those land. The user: 'These are cheap to build, right? build out all of them.' The planner settles each pool's names.

### RISA-1046 · feature · Flavor pack: Dune. A Great House: the user as the Padishah Emperor or a Duke, backlog = Dukes or House heads, prd = Swordmasters or Warmasters, slice = ornithopter pilots, inbox = Fremen messengers, hotfix = water engineers or Fremen craftsmen, plan = Mentats, recovery = Suk doctors

- status: live
- prd: flavor-packs
- owner: prd/flavor-packs
- commit: e4449be

- 2026-11-28 (Robert Bo Davis): Very low priority, the user's word (2026-11-28). Data only: a PACKS entry in loops/flavor.mjs (address, a rank and name pool per role: backlog, prd, slice, inbox, hotfix, plan, recovery), with rank short forms (RISA-1039) and a log name (RISA-1041) once those land. The user picked Dune from the suggested packs; the address and the names still need the user's word at planning.

### RISA-1047 · feature · Flavor pack: Lord of the Rings. The user as a Wizard of the White Council, backlog = Wizards and Elf-lords, prd = kings and stewards, slice = Rangers and Riders, inbox = hobbits and messengers, hotfix = dwarf smiths, plan = Ents and loremasters, recovery = Elvish healers

- status: live
- prd: flavor-packs
- owner: prd/flavor-packs
- commit: e4449be

- 2026-11-28 (Robert Bo Davis): Very low priority, the user's word (2026-11-28). Data only: a PACKS entry in loops/flavor.mjs (address, a rank and name pool per role: backlog, prd, slice, inbox, hotfix, plan, recovery), with rank short forms (RISA-1039) and a log name (RISA-1041) once those land. The user picked Lord of the Rings from the suggested packs; the address and the names still need the user's word at planning.

### RISA-1050 · change · Warn when a project's pinned risa differs from the running release: risa status, and the dispatcher on start or re-exec, name both versions (a refusal is RISA-1017's versioning)

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 2942e27

- 2026-11-28 (Robert Bo Davis): Asked by Caretook's backlog session 2026-11-28: this machine ran v0.2.0 while Caretook's package.json still pinned v0.1.8 (730639ee), which its tests check against; nothing warned.
- 2026-11-28 (Robert Bo Davis): When this ships, tell Caretook's backlog session which version or commit has it (asked 2026-11-28; Caretook pins v0.2.0 since dev 956c63a7c).
- 2026-11-28 (prd/fixes-bug): Slice 21: the warning compares the project's risaVersion (risa.json) with the release folder's tag; a pin stated only in a project's package.json is not read, so a project sets risaVersion to get the warning.

### RISA-1052 · bug · session.sh resolves its own directory (bin=$(cd "$(dirname "$0")" && pwd)) before sourcing lib.sh, whose unset CDPATH now comes too late: with CDPATH set and a relative $0, cd prints the matched path and bin gets it twice, so source "$bin/lib.sh" fails. Unset CDPATH first

- status: live
- prd: fixes-bug-urgent
- owner: prd/fixes-bug-urgent
- commit: 1519884

- 2026-11-28 (prd/fixes-bug-urgent): Codex P2 on PR #26 (loops/session.sh:23), from RISA-1038's slice 6, verified 2026-11-28: lib.sh:9 unsets CDPATH, but session.sh now cd's before sourcing it. prd.sh inbox execs the wrapper by absolute path, so the usual path is unaffected. One line; wave 3 beside RISA-1032.

### RISA-1055 · feature · Cross-machine messages through the private inbox repo: a session's message or notice to another machine's project (e.g. a ship notice to Caretook) is written to the inbox repo, that machine's dispatcher hands it to its own backlog session, and peers are found from the home-machine records, not Remote Control, which reaches only sessions on the same claude.ai account

- status: live
- prd: cross-machine-messages
- owner: prd/cross-machine-messages
- commit: 4ca5bb4

- 2026-11-28 (Robert Bo Davis): From the user 2026-11-28: "The eventual goal is that this machine runs on my business claude account with the personal as backup and the other runs on my personal with the business as backup. In the current flow, this will break inter-machine communication. How are we going to get there?" Chose: a new topic after risa-next-2 (it builds the inbox repo and home claims), with usage-aware-drain (RISA-1002 account swap) after it.
- 2026-11-28 (plan/ship): The ship topic's Risa notify hook (release/ship.mjs notify) tells only pinned projects on this machine and prints elsewhere=cross-machine-messages; this topic gives it the cross-machine sender (ship planner, 2026-11-28)
- 2026-11-28 (plan/cross-machine-messages): Planned: plans/cross-machine-messages-prd.md and -plan.md, five slices (planner, 2026-11-28)
- 2026-11-28 (Robert Bo Davis): 2026-11-28, the user's word: "1 minute is too long for message delivery"; picked about 5 seconds: a watcher apart from the dispatcher's 60s tick checks the inbox repo for a new commit every 5s (git ls-remote) and fetches only when it changed. The plan's once-a-minute pickup (RISA_MESSAGES_FETCH_SEC 60) is to be replanned to this.

### RISA-1056 · feature · Per-role context limits: each role (backlog, inbox, orchestrator, slice, planner, …) has a soft, an urgent and a hard limit with tool defaults, and a project's risa.json overrides any of them per role; today loops/context.mjs has only soft and hard, set by env (RISA_CONTEXT_LIMIT, RISA_CONTEXT_HARD_LIMIT) with per-kind defaults

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: c23e54f

- 2026-11-28 (Robert Bo Davis): From the user 2026-11-28: "We probably also need a per role soft, urgent, hard context limits that can be overridden by each project's config." Triaged to self-recovery-4 (to-write, hand-offs and sessions that survive them), not a planned topic, so no replan; the planner defines what urgent does between soft and hard. Touches loops/context and loops/config (usage-aware-drain and risa-next-4 hot files).
- 2026-11-28 (Robert Bo Davis): Fable skeptic review 2026-11-28 (user: apply all). Not a cost item: an Opus orchestrator's cold start is ~$0.16 (31k of 50k read from shared cache), context grows ~2k/turn, optimum ~39 turns per session vs ~41 observed.

### RISA-1070 · bug · risa plan --help takes --help as a topic: it made worktree .loops/plan---help and branch plan/--help

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 9b490d4

- 2026-11-28 (Robert Bo Davis): From the inbox: From Caretook's backlog at the Caretook user's request. risa plan --help created worktree .loops/plan---help on a new branch plan/--help, ran pnpm install and printed a start command (cleaned up with risa rm plan---help). Work out how to prevent it. Suggestions: --help/-h on every subcommand prints usage and exits 0; topic names must match the slug pattern (lowercase words and dashes, no leading dash) before any worktree or branch is made; unknown flags refuse. Caretook pins v0.2.0: notify backlog (caretook) when it ships in a tagged release.
- 2026-11-28 (Robert Bo Davis): Triaged fixes-bug: wrong behaviour (a flag made a worktree and branch). Caretook waits on it in a tagged release; notify backlog (caretook).

### RISA-1074 · feature · risa account setup|use|status: set up a second Claude config folder, point a repo's sessions at it,…

- status: live
- prd: usage-aware-drain
- owner: prd/usage-aware-drain
- commit: 5af1bcb

- 2026-11-28 (Robert Bo Davis): From the inbox: risa account setup|use|status: set up a second Claude config folder, point a repo's sessions at it, and show which account each runs on / From Caretook's backlog (the user chose to file it, 2026-11-28). Replaces Caretook's local .local/account-switch/switch-account.sh, which still calls Caretook's old scripts/loops/machine.mjs and host.mjs (moved to Risa in the split), so its use and status fail. setup: mkdir the folder, symlink settings.json, skills, plugins, CLAUDE.md and each projects/<slug>/memory from ~/.claude (skip real files), then tell the user to log in with CLAUDE_CONFIG_DIR=<dir> claude. use: set or drop claudeConfigDir for a repo in ~/.risa/machine.json (machine.mjs, host.mjs claudeChoiceFor), with dispatch pause, hand-offs and resume. status: the folder and login per repo. Usage readings follow the folder: keep every session on one account at a time. Sibling of RISA-1002 (backup account at 99%).
- 2026-11-28 (Robert Bo Davis): Triaged usage-aware-drain beside RISA-1002 (the user's pick, 2026-11-28).
- 2026-11-28 (prd/usage-aware-drain): Covered by usage-aware-drain slices 2-4 (status, setup, swap; landed a722185). Its per-repo 'use' is the existing repo pin (claudeConfigDir), out of the PRD's scope.

### RISA-1077 · bug · inbox session refuses a rollover hand-off the backlog session asks for, so the user has to exit it…

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 5a22554

- 2026-11-28 (Robert Bo Davis): From the inbox: inbox session refuses a rollover hand-off the backlog session asks for, so the user has to exit it by hand / During the account rollover (2026-11-28 ~12:29) the backlog session (Admiral Marcus) told the risa inbox session to run risa rotate --self because the business account's 5h usage was at 93%. The inbox agent declined: its prompt lets it hand off only on the user's word or a context-watch reminder, never on a peer's request. The user had to exit it and let the dispatcher's keep-alive reopen it. Expected: a rollover or rotate request from the project's backlog session (or a dispatcher-driven rollover) rotates the inbox session without the user. Transcript: ~/.claude/projects/-Users-bo--risa-inbox/9d2e8124-bba2-4375-9338-3b1cf0a4ee63.jsonl
- 2026-11-28 (Robert Bo Davis): Inbox prompt allows rotate only on the user's word; a backlog or dispatcher rollover request should rotate it. Normal urgency: rollovers are rare and exiting by hand works.

### RISA-1078 · bug · Home machines: a dispatcher whose project has work: false still claims the project's home on its first tick (loops/home.mjs homeTick), so a work: true machine is locked out until risa home take; check the work switch before an automatic claim

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: af6ee57

- 2026-11-28 (prd/risa-next-2): Codex on PR #36 (thread PRRT_kwDOV9ctaM69GZnH, loops/home.mjs:197); verified by reading homeTick: the claim loop has no work check.

### RISA-1079 · bug · Home machines: the shared inbox session is gated on its keeper project's home as well as the inbox home (loops/home.mjs: inboxWhy = blocked; loops/dispatch.mjs: homeBlocked sets unready.inbox), so with the project's home on machine A and the inbox home taken to machine B neither keeps the inbox session

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 50780f8

- 2026-11-28 (prd/risa-next-2): Codex on PR #36 (thread PRRT_kwDOV9ctaM69GZnI, loops/dispatch.mjs:2107); verified in the code. Base inbox readiness on the keeper choice and the inbox claim only.

### RISA-1080 · bug · Home machines: an unparseable homes.json opens the home gate (loops/home.mjs homeTick catches the read error and carries on with no homes; names already in claimed are then neither away nor unknown, so blocked is null) and an away dispatcher starts work beside the real home; treat an unreadable claims file as ownership unknown

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 57bd232

- 2026-11-28 (prd/risa-next-2): Codex on PR #36 (thread PRRT_kwDOV9ctaM69GZnJ, loops/home.mjs:209); verified in the code: fail-open.

### RISA-1081 · bug · backlog inbox to-repo: a trunk ingest landing between the move's store write and its refused trunk push leaves the already-copied, now-filed line in the store untagged, and the next store ingest files it twice (the trunk-filed item has no inbox-key note); reconcile lines copied by earlier tries against the latest trunk before finishing

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 69cd110

- 2026-11-28 (prd/risa-next-2): Codex on PR #36 (thread PRRT_kwDOV9ctaM69GZnL, backlog/inbox-move.mjs:172); verified in the code: the retry's store edit only appends.

### RISA-1082 · bug · risa rotate --self reports the new inbox tab opened, but the hand-off doesn't take effect

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: c8dac71

- 2026-11-28 (Robert Bo Davis): From the inbox: Reported by caretook's backlog session (caretook B-1045, 2026-11-28): risa rotate --self in caretook's inbox session printed 'Opened inbox in a new background iTerm2 tab', but per the user the hand-off did not take effect. Rotate should confirm the fresh session is live and the old one ended before reporting success, or say it failed. Related: RISA-1077 (the risa inbox session refused a rollover hand-off).
- 2026-11-28 (Robert Bo Davis): From caretook's backlog (B-1045). Rotate claims success without checking the fresh session took over. Sibling of RISA-1077; normal urgency.

### RISA-1083 · bug · Home machines: a running dispatcher loads the home module only at start (loops/dispatch.mjs loadHome), so a project moved with backlog inbox to-repo while it runs is never home-gated until the dispatcher restarts; recheck between ticks or restart the dispatcher when the inbox group appears

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 29020ba

- 2026-11-28 (prd/risa-next-2): Codex on PR #36 (thread PRRT_kwDOV9ctaM69Gjta, loops/dispatch.mjs:2586); verified: loadHome runs once before the loop, and the code hash covers only .mjs files.

### RISA-1084 · bug · Home machines: the away gate stops the pick and the keep-alive but not contextStep and stuckStep (loops/dispatch.mjs), so a session on a machine that lost the project's home is still rotated into a fresh one and keeps working beside the new home; apply the project and inbox home gates to the automatic rotations

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 1fdb50b

- 2026-11-28 (prd/risa-next-2): Codex on PR #36 (thread PRRT_kwDOV9ctaM69GmA8, loops/dispatch.mjs:2018); verified: homeBlocked is read at the pick, the keep-alive, the session request and the resume only.

### RISA-1086 · bug · risa <command> --help (or -h) prints that command's usage and exits 0, and a command refuses an unknown flag instead of taking it as a topic or name: today only the top-level help works (loops/prd.sh), so risa plan --help ends in new.sh's topic refusal

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: c3324f5

- 2026-11-28 (prd/fixes-bug): Follow-up of RISA-1070 (slice 14, 9b490d4), which only stops the worktree being made (new.sh refuses a dash-led topic). Needs loops/prd.sh, hot for risa-next-2 when written; proposed by prd-fixes-bug for the user's review.

### RISA-1087 · bug · risa usage keeps a session's old account's 5-hour reading after the session switches account

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 4fbc7cf

- 2026-11-28 (Robert Bo Davis): From the inbox: After the 2026-11-28 rollover to ~/.claude-personal, .loops/.usage/<session>.json for backlog, inbox, prd-fixes-tooling and prd-risa-next-2 kept fiveHour 94% (at 17:27Z, business account) beside account=/Users/bo/.claude-personal and fresh sevenDay readings, so risa usage and the usage watch reported 94% for the personal account until the window reset at 18:40Z. A window read under a different account (or before the account field changed) should be dropped, not merged.
- 2026-11-28 (Robert Bo Davis): Stale fiveHour window merged across an account switch; misleads the rollover watch. Normal urgency: clears itself at the window's reset.

### RISA-1089 · bug · risa config migrate leaves a half-done move when a rule file it moves is git-ignored (or untracked with status.showUntrackedFiles=no): the dirty preflight (git status --porcelain) shows nothing, risa.json is moved and staged, git mv then fails on the rule file, and the next run refuses because .risa/ exists; check every source is tracked (git ls-files --error-unmatch) before any move

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: a0ca4d7

- 2026-11-28 (prd/risa-next-4): Codex P2 on PR 42 (loops/setup.mjs migrate, risa-next-4 slice 5), verified against the code: migratePlan lists risa.json first, and the preflight relies on status output alone. Not breaking: migrate is a new command no project has run.

### RISA-1090 · bug · risa init writes a config whose check can't run: risa check calls the check planner first (loops/prd.sh), and check-plan.mjs refuses with 'the project config sets no paths.checkPlanRules', then the tier data is needed too; init should write usable .risa/check-plan.json and .risa/tiers.json defaults, or print the step that adds them

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 210789d

- 2026-11-28 (prd/risa-next-4): Codex P2 on PR 42 (loops/setup.mjs initFiles, risa-next-4 slice 5), verified against the code. The plan had slice 6's test add the folder's four rule files by hand, so the end-to-end proof passes without this; the gap is for a person following init's printed steps. May fit risa-next-5 (RISA-1017, usable by others) instead: the user's call at triage.
- 2026-11-28 (prd/risa-next-4): From risa-next-4 slice 6 (loops/second-repo.test.mjs works around each as a data edit): (1) init --check sets commands.check, but risa check runs hooks.check (check-hook.sh) and init sets no hooks, so it exits 2 with 'sets no check hook'; the hook is called with MODE BASE OWN… appended, so hooks.check 'make check' fails (the test uses sh -c 'make check' check). (2) The rule files' required shapes are undocumented for a new project: check-plan.json needs ownTests and suite; tiers.json needs browserCheck and a non-empty narrowedTiers. (3) The CI gate's run rows must sit on tiers.json's refPrefix or the gate finds no verdict and polls run list --branch with no end.

### RISA-1091 · bug · risa init writes a repo that fails the project-data check: project-check.mjs needs paths.preferences (a doc with a 'Default on silence … Never (--waits)' line), a planner role doc with What to ask and The skeptic pass, and <plans>/fixes-rules.md, and every other .md beside the preferences doc must be named by a role; init writes none of them (beyond the AGENTS.md and docs/ file it already names when missing), so init should write working defaults or print each step

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 24c2145

- 2026-11-28 (prd/risa-next-4): Found by risa-next-4 slice 6: loops/second-repo.test.mjs adds these files by hand before project-check passes.

### RISA-1092 · feature · risa init: a flag for the branch prefixes (today branches.prefixes is edited by hand after init), and config.mjs check run from a Risa install with RISA_CONFIG unset checks Risa's own checkout config, not the repo in the current directory, which surprises a second repo's user (say which config it checked, or prefer the cwd's repo)

- status: triaged
- prd: risa-next-5
- owner:
- commit:

- 2026-11-28 (prd/risa-next-4): Found by risa-next-4 slice 6 (the second-repo proof); belongs with RISA-1017's usable-by-others work. Proposed by the risa-next-4 orchestrator; the user reviews.
- 2026-11-28 (plan/risa-next-5): Planned by plan/risa-next-5 (2026-11-28): slices 1-2.

### RISA-1093 · bug · Entry points guarded with pathToFileURL(process.argv[1]).href are a silent no-op through a symlink (about 20 in loops/: slice-brief, status-trim, dispatch, finish, context, drain, bye, cost, host and others): run directly they work, through a symlink they print nothing and exit 0; switch them to isMain from loops/is-main.mjs

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: d9abe64

- 2026-11-28 (prd/fixes-test): From fixes-test slice 1's hand-off (RISA-1048, 2026-11-28): slice-brief.mjs tested, usage printed directly and nothing through a symlink. Through the risa command the paths are real (bin/risa resolves them), so only a direct node call through node_modules is hit. More than 12 files: split in two slices; loops/dispatch.mjs and others may be hot for a running topic.
- 2026-11-28 (Robert Bo Davis): Caretook awaits (2026-11-28, Adm Nogura · backlog (caretook)): its B-1069 rechecks the realpath wrapper in pnpm test:tooling once this is in a release tag; send it a notice when tagged.
- 2026-11-28 (Robert Bo Davis): Caretook (Adm Morrow, 2026-11-28): B-1069 needs only tooling-lint.mjs and tooling-tests.mjs (both in the 33-file wave 15), not context/dispatch/drain/host/rotate; one tag with all 38 is fine; send one notice when cut.

### RISA-1094 · bug · A dispatcher whose backlog command hangs freezes and ignores SIGTERM: dispatch.mjs's run()/backlog() spawnSync has no timeout, so the tick blocks, the event loop never turns and the stop handler never runs; give the call a timeout and end the tick on it

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: d56c7f4

- 2026-11-28 (prd/fixes-test): From fixes-test slice 2's hand-off (RISA-1075, 2026-11-28): seen in two test dispatchers whose backlog child was kept alive by a test preload; they ignored SIGTERM for hours.

### RISA-1095 · feature · Ship's notify hook tells projects on other machines through risa message (cross-machine-messages),…

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: d9abe64

- 2026-11-28 (plan/cross-machine-messages): From the inbox: Ship's notify hook tells projects on other machines through risa message (cross-machine-messages), not only pinned projects here / Run after ship and cross-machine-messages both land; triage to fixes-tooling (cross-machine-messages planner, 2026-11-28)
- 2026-11-28 (plan/cross-machine-messages): Waits for ship and cross-machine-messages to land; the notify hook's elsewhere line becomes risa message sends (cross-machine-messages planner, 2026-11-28)

### RISA-1096 · bug · Tests time out at high load even with the load-aware limits: prd-ship's full check at load 37-40 had 15 failures and 22 timeout lines (land-unsynced 5, recover-down 2, stack 2, ask, project-check, recover-unattended, rotate, rotate-into, rotate-standing; rotate tests ran 45-77 s); the check should wait out the load gate or the limits should scale further

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: a00a3ed

- 2026-11-28 (Robert Bo Davis): From Capt Freeman · prd-ship, 2026-11-28, prd/ship 221bff2; follows RISA-1088 (test limits under load, v0.2.3).
- 2026-11-28 (prd/cross-machine-messages): Seen again 2026-11-28 on prd/cross-machine-messages (wave 1, a diff of two new files, loops/messages.mjs and its test): the full check at load 33 falling to 13 had 21 failures, 19 of them timeouts, in notices, inbox-move, disk, dispatch-deaths, recover, recover-unattended, recover-down, dispatch-requests, dispatch-release, rotate-standing, rotate-into, land and land-unsynced; 2762 passed, 531 s.
- 2026-11-28 (slice/fixes-tooling/57): slice 57: fewer Vitest workers above load 15 (cores-1 / loadScale; 6 at 38 on 16 cores) and test limits/waits at 1+2*(load/15-1), cap 5 (81 s at 38). Ten slow files beside a burner: 2 failures at 15 workers, 1 with fewer workers alone, 0 with both.

### RISA-1097 · bug · risa ship: a runner killed (SIGTERM) while a hook runs leaves the hook alive (runHook's spawnSync forwards no signal), and the dead runner's pid lets a second ship take over the lock, so two ships' hooks can run at once; keep the lock for the hook's lifetime (record the hook's pid or process group in the lock and check it at takeover) or stop and wait for the hook on termination

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 8c50bda

- 2026-11-28 (prd/ship): From Codex on PR 47 (ship wave 1), thread PRRT_kwDOV9ctaM69IJOG, loops/ship.mjs takeLock's dead-holder takeover. Codex reproduced it by terminating only the runner during a sleeping ship hook. Not fixed in the wave: it needs a kill of the runner mid-ship and then a second ship, and ships run only on the user's word. loops/ship is a hot file of the ship topic until it lands.

### RISA-1098 · bug · A dispatcher command that times out leaves its descendants running: run() (loops/dispatch.mjs) SIGKILLs only spawnSync's direct child, so after new.sh's setup timeout the dispatcher's undo removes the worktree while an install or stack hook under it may still be writing; run bounded commands in their own process group and end the group before the failure path and cleanup

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 97aa3ca

- 2026-11-28 (prd/fixes-bug): Codex P2 on PR 49 (fixes-bug wave 7, slice 29, RISA-1094), thread PRRT_kwDOV9ctaM69IRAh, loops/dispatch.mjs:751; verified against the code, and slice 29's hand-off named the same gap (spawnSync has no documented detached). Codex reproduced it with a nested shell that kept writing after ETIMEDOUT. Not breaking: before RISA-1094 the same hang froze the dispatcher for good; the undo-after-timeout applies only past new.sh's 30-minute limit.
- 2026-11-28 (prd/fixes-tooling): Its test loops/dispatch-lock.test.mjs 'one whose wrapper is killed from outside has its group killed by run()' failed once in CI run 46198798378 (prd/cross-machine-messages PR #54), seen by fixes-tooling slice 59; if it fails again it is a flake for fixes-tooling.

### RISA-1099 · bug · risa ship (Risa's hook, release/ship.mjs): when the release commit is pushed to main but the tag push fails, and a backlog-only commit then lands on main, a retry doesn't see the earlier release commit (it checks only the tip), pushes a second chore(release) commit with a duplicate changelog heading, then refuses on the local tag; find the pushed release commit beneath later backlog-only commits and tag it

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: e3519a7

- 2026-11-28 (prd/ship): Codex P2 on PR 50 (ship wave 2), verified in the code: ship() tests only HEAD's subject and version. Fix before the first real ship: the hooks aren't wired into risa.json yet. https://github.com/interrobangc/risa/pull/50#discussion_r4728904084

### RISA-1100 · bug · risa ship (release/ship.mjs compareVersions): pre-release suffixes compare as whole strings, so 0.3.0-rc.10 sorts below 0.3.0-rc.9; compare dot-separated identifiers, numeric ones numerically (highestTag and the not-above check use it)

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: cb5dbc2

- 2026-11-28 (prd/ship): Codex P2 on PR 50 (ship wave 2), verified: the config's version shape accepts a pre-release, and compareVersions ends on ra < rb. No pre-release tag exists on origin today. https://github.com/interrobangc/risa/pull/50#discussion_r4728904089

### RISA-1101 · bug · Flaky test: loops/dispatch-restart.test.mjs 'the dispatcher logs why it exits (RISA-1037) > a SIGKILLed one leaves its lock and no mark: status reads dead' failed once in CI on prd/ship (run 46193680735, 73d2ebbf), a branch that touches only release/ and AGENTS.md; main's run on 583980ce passed it

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: a00a3ed

- 2026-11-28 (prd/ship): Seen by prd-ship at wave 3's gate, 2026-11-28; rerun requested. Also: risa ci blame answered 'verdict: unknown (could not fetch dev)' in this repo, which has no dev branch.
- 2026-11-28 (prd/cross-machine-messages): Seen again on prd/cross-machine-messages PR #56 (run 46203354671, ec55bc5): the same test, ENOENT on the fixture's .dispatch.log; the run before it on f65d752 (the same dispatch code) passed. Rerun, not fixed here.

### RISA-1102 · plan · Risa on hosts other than macOS and iTerm2: tabs (another terminal or tmux), notifications and autostart (systemd user units) behind loops/host.mjs (cut from RISA-1017 by the risa-next-5 planner)

- status: triaged
- prd: risa-next-5-2
- owner:
- commit:

- 2026-11-28 (plan/risa-next-5): Cut from RISA-1017 by plan/risa-next-5 (2026-11-28): risa-next-5 ships install, pins and outsider docs; this is the hosts half.

### RISA-1103 · bug · risa ship notify (release/ship.mjs): the report to an older-pinned project says only to set risaVersion; once risa-next-5's pin refuses an uninstalled release, it should say to run risa install <version> first

- status: triaged
- prd: fixes-bug
- owner:
- commit:

- 2026-11-28 (plan/risa-next-5): Found by the risa-next-5 plan skeptic (s40); release/ is fixes-bug's, so not a risa-next-5 slice. Land after risa-next-5 slice 4.

### RISA-1104 · bug · Main's CI is red since 284d251: loops/dispatch-lock.test.mjs 'a bounded command's descendants (RISA-1098) > one whose wrapper is killed from outside has its group killed by run()' fails on Linux every run (the late marker is written: the group outlives its SIGKILLed wrapper), though it passes on macOS

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 14663bf

- 2026-11-28 (prd/fixes-bug): Seen on main's runs 46197564643 (284d251) and 46198790468 (0443898) and on prd/fixes-bug's unit run 46198840085 (53ebd45e): loops/dispatch-lock.test.mjs:193 expected the marker not to exist. Wave 8 (RISA-1098) landed on tier none with a local macOS check, so CI never ran it before the landing. Either run()'s kill of the group after an outside kill of the wrapper doesn't work on Linux (loops/run-group.mjs, loops/dispatch.mjs), or the test's premise differs there.
- 2026-11-28 (slice/fixes-bug/34): slice 34 (4800050): cause was a race, not dash: run-group reported the pgid only after spawn() returned, and on Linux the shell's kill -9 $PPID ran first, so run() got no pgid and killed nothing. Fix: the command starts behind a gate shell that waits on fd 3 until the pgid line is out, then execs it. Unit CI 46199609687 green.

### RISA-1105 · bug · Flaky test: loops/dispatch-code.test.mjs 're-exec on new code (B-809) > a landing on the main checkout re-execs the running dispatcher between ticks' failed in CI with ENOENT on the fixture's .dispatch.log, on prd/cross-machine-messages PR #54 (run 46198798378), a branch that adds only loops/messages.mjs, its test and the plan; main's runs since 284d251 passed it

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: a00a3ed

- 2026-11-28 (Robert Bo Davis): Seen by prd-cross-machine-messages at wave 1's gate, 2026-11-28. Triaged to fixes-tooling: a flaky test (a check, not app behaviour). Kin of RISA-1101 (flaky dispatch-restart test).

### RISA-1106 · bug · peersOf misses a project whose config is the folder form (.risa/config.json): it reads only risa.json for the asking project and for each machine config repo, so the store's peers vanish from the backlog prompt

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 0eb7765

- 2026-11-28 (prd/cross-machine-messages): From Codex on PR #56 (cross-machine-messages, loops/peers.mjs:66, thread PRRT_kwDOV9ctaM69JKfN). peersOf loads join(path, CONFIG_NAME); with .risa/config.json the asking project's ownConfig stays null, storeProjects() finds no store and the remote peers disappear. Fix: locate each config with configIn() (loops/config.mjs) before choosing the store and excluding its own name; a test with a folder-form asking project.

### RISA-1107 · bug · The dispatcher keeps a stale message watcher when a project's inbox config changes or is removed while it runs: the watcher read inbox.repo and inbox.file at its start, and tick skips the watcher step for a project without inbox

- status: triaged
- prd: fixes-bug
- owner:
- commit:

- 2026-11-28 (prd/cross-machine-messages): From Codex on PR #56 (cross-machine-messages, loops/dispatch.mjs:2203, thread PRRT_kwDOV9ctaM69JKfQ). tick's watcher step runs only when home is set and compares held/alive only; message-pickup.mjs reads its config once. A changed inbox.repo or inbox.file leaves the watcher polling the old store until the dispatcher restarts or re-execs (which stops it); a removed inbox leaves it running until the dispatcher's lock goes. Fix: stop a live watcher when the project has no inbox, and restart it when the effective inbox config differs from the one it started with (record it beside the lock).

### RISA-1108 · bug · storeProjects (backlog/inbox-store.mjs) misses a machine-config repo whose config is the folder form (.risa/config.json): it loads only risa.json and skips the repo silently, so peersOf's fallback store choice and storeProjectList never see it

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: a32d3fd

- 2026-11-28 (prd/fixes-bug): Found by slice 35 (RISA-1106) of fixes-bug: storeProjects loads join(r.path, CONFIG_NAME) around line 272. Fix: locate the config with configIn() (loops/config.mjs) as loops/peers.mjs's configOf does since RISA-1106, and keep configPath as the file found; a test with a folder-form repo that has an inbox group.

### RISA-1109 · bug · PRD orchestrators start with no --model, so they run on the account default (Fable 5.2), not opus like every other role; rotation carries that over

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 0301a22

- 2026-11-28 (Robert Bo Davis): 2026-11-28: 25 orchestrator sessions today ran 2,885 Fable turns (the user: 'we should hardly be running fable'). Planner, backlog, inbox and hotfix pass --model opus; the orchestrator start path (dispatch/start/open-session/rotate-into) passes none. Fix: orchestrators start on opus explicitly; a recorded model-less orchestrator reopens or rotates on opus. User chose this plus changing the account default to opus.

### RISA-1110 · bug · risa ci blame answers 'unknown (could not fetch dev)' in a repo whose trunk is main (seen on prd/fixes-tooling after run 46208747794): it should read the trunk from the repo's config

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 0301a22

- 2026-11-28 (prd/fixes-tooling): From fixes-tooling wave 15 (2026-11-28): the gate failed and blame named no slice; the orchestrator sent the failures to a fix agent by hand.

### RISA-1111 · bug · ship notify can message a project that has a checkout on this machine when that repo's config doesn't load: gather's peers drop it, so if the store knows it, notifyElsewhere (release/ship.mjs) sends it a message as well as skipping its local report

- status: ready
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 400cfcf

- 2026-11-28 (prd/fixes-tooling): From fixes-tooling slice 63's hand-off (RISA-1095, 2026-11-28): left as it is there; an edge case.

### RISA-1112 · bug · ci/blame.mjs's notices and filed items still say dev for the trunk ('CI: … fails on dev', 'Fails on dev too', 'dev brake …' and the BRAKE_NOTICE regex that parses it), and ci-gate.mjs's 'dev sync' messages: in a repo whose trunk is main they misname it

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 45c2115

- 2026-11-28 (prd/fixes-tooling): From fixes-tooling slice 65's hand-off (RISA-1110, 2026-11-28): left out of that slice; the brake notice's wording and its parser change together, and existing notices must still parse.

### RISA-1113 · bug · A dev-brake notice stays live after its fix lands: clear it once the item's commit is on dev and the failing job has passed on a run containing it

- status: ready
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: eb09a4c

- 2026-11-28 (Robert Bo Davis): From Caretook's spend findings (Adm Cartwright, 2026-11-28; the user there: 'Send findings to risa to work on'). Caretook, since noon: $262 on the personal plan, 99% Opus; cache reads 40%, cache writes 35%, output 24%. Caretook's B-1071 notice outlived its fix (daed7796b) by about 4h while build was green on full runs containing it; tags-4 re-synced with --force and reran components three times.

### RISA-1114 · change · Start-up command output costs: trim what risa anchors ($0.34 a call), risa doc and risa prompt print when a role opens, since each is written to the 1h cache; role docs themselves are only 1-5k

- status: live
- prd: fixes-perf
- owner: prd/fixes-perf
- commit: 5c296cd

- 2026-11-28 (Robert Bo Davis): From Caretook's spend findings (Adm Cartwright, 2026-11-28; the user there: 'Send findings to risa to work on'). Caretook, since noon: $262 on the personal plan, 99% Opus; cache reads 40%, cache writes 35%, output 24%. Average context about 95k (planners 123k, $0.063 a turn); going to about 60k would save about $35 per $260. Pairs with RISA-1056 (per-role limits), which sets when to rotate; this item is about what each role loads.
- 2026-11-28 (Robert Bo Davis): Fable skeptic review 2026-11-28 (user: apply all). Rescoped: the old '$35 per $260' assumed average context falls 95k to 60k, but role docs are 1-5k of a 45-50k first turn. Measured: anchors 17 calls $5.71, doc $3.80, prompt $3.95 since noon.

### RISA-1115 · change · Fewer cold cache writes: reuse a live slice agent through SendMessage where it fits instead of spawning a fresh one, and check whether the 1h cache pays for short-lived helpers

- status: dropped
- prd: fixes-perf
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): From Caretook's spend findings (Adm Cartwright, 2026-11-28; the user there: 'Send findings to risa to work on'). Caretook, since noon: $262 on the personal plan, 99% Opus; cache reads 40%, cache writes 35%, output 24%. Each new subagent and each rotation writes its whole prompt again: 35% of spend, half of it at the 1h price.
- 2026-11-28 (Robert Bo Davis): Fable skeptic review 2026-11-28 (user: apply all). Dropped. The 1h half is refuted: subagents already write only at 5m; moving main sessions to 5m saves ~$19 of writes and adds ~$70 of rewrites after 5-60 min idle gaps (net loss). The reuse-a-live-slice half moves to RISA-1120: capped ~4.6% (80 starts at $0.11) and reuse drags 100k+ context.

### RISA-1116 · change · Models rule: run PRD orchestrators on Sonnet (merging, landing, waiting: about 16% of spend), send mechanical slices to Sonnet and CI-log reading and summaries to Haiku, with a redo on Opus when a result is thin; today Sonnet is under 1% of spend

- status: live
- prd: fixes-perf
- owner: prd/fixes-perf
- commit: 7f2da64

- 2026-11-28 (Robert Bo Davis): From Caretook's spend findings (Adm Cartwright, 2026-11-28; the user there: 'Send findings to risa to work on'). Caretook, since noon: $262 on the personal plan, 99% Opus; cache reads 40%, cache writes 35%, output 24%. The orchestrator doc's Models rule sends anything with logic to Opus.
- 2026-11-28 (Robert Bo Davis): Fable skeptic review 2026-11-28 (user: apply all). Widened to orchestrators: they are ~32% of Opus-rebaselined Risa spend and their work is merging, landing and waiting. Orchestrators ~16% of total, plus ~9% if 40% of slice spend moves to Sonnet. Watch RISA-1109 (orchestrators name opus): the two must agree on the orchestrator model.
- 2026-11-28 (prd/fixes-perf): 2026-11-28: the user (ask a106) chose 'Keep orchestrators on Opus; RISA-1116 only tightens the slice and helper rules'.

### RISA-1117 · change · Waiting costs turns: price the turns orchestrators and slices spend checking CI and slice state, and replace repeated checks with one background wait that wakes the agent when the job ends

- status: live
- prd: fixes-perf
- owner: prd/fixes-perf
- commit: 7f2da64

- 2026-11-28 (Robert Bo Davis): From the user's cost review 2026-11-28 (goal: 3 lanes per project on 2 ultra accounts, near but under the limit). Each check re-reads ~100k context ($0.02-0.05 on Opus) for no work.
- 2026-11-28 (Robert Bo Davis): Fable skeptic review 2026-11-28 (user: apply all). Estimate corrected: check-only turns 361, $14.66 (7.6%, upper bound incl. git status and risa asks); strict waits ~4%; orchestrator short wake-ups $7.64. Realistic saving 5% or less; risa wait already exists, so this is about using it.

### RISA-1118 · feature · Coordinated landings: PRDs land into main in batches by window, so each running PRD rebases and re-runs its suite once per batch instead of after every landing

- status: triaged
- prd:
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): From the user's cost review 2026-11-28 (goal: 3 lanes per project on 2 ultra accounts, near but under the limit). Caretook since noon: 42 of 101 CI tier runs were rechecks on a dev-merge tip after another topic landed (components 29/58, full 6/22, integration 7/19). Needs a PRD: touches land and dispatch.
- 2026-11-28 (Robert Bo Davis): Fable skeptic review 2026-11-28 (user: apply all). Before writing a PRD, price the agent turns per recheck: the evidence so far is CI run counts, not tokens.

### RISA-1119 · feature · Tests by layer: a slice runs only the tests related to its change, the full suite runs once at PRD landing, and known flakes are quarantined so they don't buy a full rerun

- status: triaged
- prd:
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): From the user's cost review 2026-11-28 (goal: 3 lanes per project on 2 ultra accounts, near but under the limit). Caretook since noon: 22 full-tier runs (5 failed, 3 cancelled), 58 components runs; about 14 failed or cancelled runs drove reruns. Needs a PRD: touches the checks and CI tiers.
- 2026-11-28 (Robert Bo Davis): Fable skeptic review 2026-11-28 (user: apply all). Before writing a PRD, price the agent turns per recheck: the evidence so far is CI run counts, not tokens.

### RISA-1120 · change · Right-size slices: the planner sizes each slice to finish in one context (under ~100k) and marks the mechanical ones for Sonnet, weighing a cold start (~50k, $0.25-0.40) against context growth

- status: live
- prd: fixes-perf
- owner: prd/fixes-perf
- commit: 7f2da64

- 2026-11-28 (Robert Bo Davis): From the user's cost review 2026-11-28 (goal: 3 lanes per project on 2 ultra accounts, near but under the limit). Pairs with RISA-1116 (Models rule). Lanes run $8-13 per active hour on both projects; planners $11-18 per active hour, short and cold-started.
- 2026-11-28 (Robert Bo Davis): Fable skeptic review 2026-11-28 (user: apply all). Takes RISA-1115's reuse half. Measured slice cold start: $0.11 first turn (31k), $0.28 first five; splitting is cheaper than first assumed; top slices reached 180k. Weigh reusing a live slice agent (SendMessage) against its carried context.

### RISA-1121 · change · Plan checks by script before the skeptic: a command checks a draft plan's mechanical rules (every slice has Blocked by, no slice touches a running topic's hot files, test budget, files and checks per slice), the planner fixes what it flags, and the skeptic brief keeps only the judgement checks (asks that belong to the user, item needs uncovered, slice size), still as a fresh agent read cold

- status: live
- prd: fixes-perf
- owner: prd/fixes-perf
- commit: 5c296cd

- 2026-11-28 (Robert Bo Davis): From the user's cost review 2026-11-28 (picked: script checks first, skeptic stays a fresh agent). A plan skeptic costs ~$0.90 (~21 turns, 31k to 70k context); a send-back costs a planning pass at $11-18 per active hour (risa-next-3 had two). Goal: fewer send-backs and shorter skeptic passes.

### RISA-1122 · chore · Calibrate the usage meter: run one read-heavy hour and one write-heavy hour, compare the weekly meter's movement with list-price spend, and record what each token kind weighs; this decides which cost levers matter and the true weekly limit per account

- status: dropped
- prd: fixes-perf
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): Fable skeptic review 2026-11-28 (user: apply all). Ranked first: the ~$2,100/account weekly limit rests on one reading (21% after ~9h) and assumes cache reads (31% of list dollars) count at list weight.
- 2026-11-28 (prd/fixes-perf): 2026-11-28: dropped on the user's word (ask a105: 'Drop it for now').

### RISA-1123 · plan · One inbox session for every project on its machine

- status: triaged
- prd: central-inbox
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): Filed 2026-11-28 on the user's word (backlog session poll): fold the per-project inbox sessions (~$4-5/h each) into one per machine, as central-backlog (RISA-794) does for backlog sessions; kept out of that PRD so it stays small. Not RISA-983/841 (the inbox store); this is the session. Plan it after central-backlog lands.

### RISA-1124 · bug · The stuck-worker ask misreads an idle standing topic: for a standing topic whose Status is an idle hand-over with nothing runnable, it says 'looks stuck' and offers rotate (mid-wave) or leave, instead of saying 'idle, holding a lane' and offering close it out (risa rm)

- status: triaged
- prd: fixes-bug
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): From Caretook's backlog (Adm Ross), 2026-11-28: ask a471 on Caretook's prd-fixes-bug, which wasn't mid-wave; the user had to pick 'close it out', an option the ask didn't give. Triage: fixes-bug (wrong behaviour). Goes with RISA-1040 (self-recovery-3: the dispatcher closes idle standing topics).

### RISA-1125 · bug · A session opened on an older release than the one installed and pinned: Caretook's prd-fixes-bug was launched by v0.2.4's loops/session.sh while v0.2.5 was installed and pinned in Caretook

- status: triaged
- prd: fixes-bug
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): From Caretook's backlog (Adm Ross), 2026-11-28. Check which session.sh the dispatcher (or a restart or rotate) resolves: a path cached from an older install, or a dispatcher still running the old release. Triage: fixes-bug.

### RISA-1126 · bug · A peer message sent around a backlog rotation is lost: risa message risa printed 'sent m1 to risa (this machine)', but m1 never reached the new backlog session; it apparently went to the rotated one (Adm Morrow)

- status: live
- prd: fixes-bug-urgent
- owner: prd/fixes-bug-urgent
- commit: 61a2363

- 2026-11-28 (Robert Bo Davis): From Caretook's backlog (Adm Ross), 2026-11-28; Risa's new backlog session (Adm Cartwright) saw no messages in risa messages. Expected: messages are addressed to the project's backlog role, not a session, and stay unread until the next backlog session picks them up; a rotating session leaves unread ones for its successor. Triage: fixes-bug (lost data).
- 2026-11-28 (Robert Bo Davis): 2026-11-28 diagnosis (Risa's backlog): not a rotation loss. The mailbox is per project (<main>/.loops/.messages), not per session, and a delivered-but-undone message stays listed, so a rotation drops nothing. Risa's main checkout here has no mailbox dir at all, so m1 was never written here. 'sent m1 to risa (this machine)' on Caretook's machine means routeFor found risa as a local peer there (a Risa checkout in that machine config) and wrote that checkout's mailbox, which no Risa backlog session reads. Neither project has an inbox store (risa.json's inbox is a local file; here storeProjects is null), so cross-machine sends either go to the wrong checkout or are refused (from here, risa message caretook refuses). Real fix: a local route only when the peer's backlog runs on this machine (its home), else the store, else refuse with that reason; and set up the store to reach across machines. Retitle on triage.

### RISA-1127 · bug · risa ship's check fails whenever backlog commits keep landing: CI cancels in progress per ref, so each backlog push cancels the run on the code commit before it (7f4d2ad, f1df3fb, e472ef1 all cancelled on 2026-11-28), and the check reads 'cancelled' as not passed

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 45c2115

- 2026-11-28 (Robert Bo Davis): Seen 2026-11-28 cutting v0.2.6 (report a104). ci.yml: concurrency group ci-<ref>, cancel-in-progress. Fix options: the check reruns a cancelled run on the code commit and waits (gh run rerun), or takes a green run on a backlog-only descendant, or main's pushes stop cancelling. Triage: fixes-tooling (CI and scripts).

### RISA-1128 · bug · risa anchors checks every slice of plans/fixes-tooling-plan.md (1-64) as unmerged: their table rows were trimmed and the plan has no history file marking them merged

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 45c2115

- 2026-11-28 (prd/fixes-perf): Seen 2026-11-28 by fixes-perf slice 2 (RISA-1114) while measuring anchors output; not changed there.

### RISA-1129 · change · risa status: ls.sh's own steps are unbounded (git status per worktree, the stackReady and testDb hooks, lease.sh holders, load-gate, df in disk_line); bound them as status-extra's parts now are (RISA-1031)

- status: live
- prd: fixes-perf
- owner: prd/fixes-perf
- commit: 7f2da64

- 2026-11-28 (prd/fixes-perf): From fixes-perf slice 1's hand-off 2026-11-28: macOS has no timeout command; status-extra.mjs's boundedParts is the pattern. loops/ls.sh.

### RISA-1130 · bug · The orchestrator prompt (loops/prompts/orchestrator.sh) cites the handbook's _Docs at landing_, but loops/docs/orchestrator.md has no such heading

- status: triaged
- prd: fixes-nit
- owner:
- commit:

- 2026-11-28 (prd/fixes-perf): Seen 2026-11-28 by fixes-perf slice 4 (RISA-1114). loops/docs is usage-aware-drain's hot file.

### RISA-1131 · bug · The hand-off doesn't tell me which session took over

- status: triaged
- prd: fixes-ui
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): From the inbox (inbox key 5c22aada4737)

### RISA-1132 · bug · With inbox.repo set, the project-data check still requires paths.inbox's file (plans/inbox.md missing after inbox to-repo), and removing paths.inbox fails too

- status: live
- prd: fixes-perf
- owner: prd/fixes-perf
- commit: 7f2da64

- 2026-11-28 (Robert Bo Davis): Caretook report 2026-11-28 (m3): blocks Caretook pinning v0.2.6; Risa's own checkout is in the same state. to-repo should drop paths.inbox, and the check should not need it when inbox.repo is set (config.mjs:223).
- 2026-11-28 (prd/flavor-packs): Also stops every slice check's tooling step: flavor-packs slice 1 (2026-11-28) failed at 'plans/inbox.md: missing (paths.inbox)', project-check 1 problem, so no tooling test ran.

### RISA-1133 · bug · prompt-render's inbox case fails for a project with inbox.repo: loops/prompts/inbox.sh:15 looks for backlog/inbox-store.mjs under the rendered repo, which has no backlog/

- status: live
- prd: fixes-perf
- owner: prd/fixes-perf
- commit: 7f2da64

- 2026-11-28 (Robert Bo Davis): Caretook report 2026-11-28 (m3): the prompt golden can't be regenerated; real 'risa prompt inbox' works. Resolve store_cli from Risa's install, not the project root.

### RISA-1134 · feature · A backlog rotation sends its new name only to peer sessions on the same machine; peers elsewhere reach the project through the store, which routes to the current session

- status: triaged
- prd: fixes-tooling
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): Caretook m5, quoting the user 2026-11-28: 'I think we only need to introduce to agents on the same machine because we are about to split accounts and then remote won't work anyway.' Risa's user asked the same day whether introductions are needed at all now.

### RISA-1135 · feature · The backlog prompt never routes a store-known project through Remote Control (ListAgents/SendMessage across machines): it stops working once the accounts split

- status: live
- prd: fixes-tooling
- owner:
- commit: d3dec1c

- 2026-11-28 (Robert Bo Davis): Caretook m5, 2026-11-28: drop the cross-machine Remote Control fallback, or keep it only for a project the store doesn't know.
- 2026-11-28 (Robert Bo Davis): 2026-11-28 test from the work account: ListAgents lists no other-machine sessions; Adm Ross · backlog (caretook) (personal plan, mmm) is absent, so Remote Control cannot reach it. The store route is the only cross-account path.
- 2026-11-28 (Robert Bo Davis): 2026-11-28: done by d3dec1c (cross-machine-messages): the backlog prompt's peer rule already uses Remote Control only for a project the store doesn't know and with no checkout here

### RISA-1136 · bug · check-plan's hot-file rule (workFiles in loops/check-plan.mjs) drops every file in a sentence that also keeps the slice out of one ("Edit `a.mjs` and leave `b/` alone" loses a.mjs), so a hot work file there goes unflagged

- status: live
- prd: fixes-perf
- owner: prd/fixes-perf
- commit: 7f2da64

- 2026-11-28 (prd/fixes-perf): Codex on PR #65 (P2, thread PRRT_kwDOV9ctaM69KTjE), 2026-11-28. Drop only the files in the keep-out clause, not the whole sentence.

### RISA-1137 · bug · A machine-config claudeConfigDir naming ~/.claude exports CLAUDE_CONFIG_DIR=~/.claude, so Claude Code reads ~/.claude/.claude.json (no login, no trusted folders) and the session stalls at first-run setup; the pin skips accountKey's default-folder case

- status: live
- prd: usage-aware-drain
- owner: prd/usage-aware-drain
- commit: 7d3e22a

- 2026-11-28 (Robert Bo Davis): 2026-11-28: the user's switch back to the work account; the restarted inbox session (pid 15631) sat at onboarding. host.mjs claudeConfigDir returns resolve(machine) without accountKey. Interim: drop the pin; the dispatcher's env leaves CLAUDE_CONFIG_DIR unset.
- 2026-11-28 (Robert Bo Davis): 2026-11-28: moved from fixes-bug-urgent: the fix is in loops/host.mjs claudeConfigDir, under usage-aware-drain's hot prefix loops/host and its accounts code
- 2026-11-28 (prd/usage-aware-drain): Slice 7 (6e932f3): the machine-config pin now goes through accountKey. Still open: RISA_CLAUDE_CONFIG_DIR naming ~/.claude still exports the folder (the env override doesn't go through accountKey).

### RISA-1138 · bug · loops/status-extra.test.mjs's RISA-1031 bound test is load-sensitive: under load ~24 the stub ps hadn't written its pid file before the 1s bound killed its part, so 'expect(existsSync(pids))' failed; passes on rerun

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 45c2115

- 2026-11-28 (prd/fixes-perf): Seen 2026-11-28 on prd/fixes-perf 7557e6d (pnpm test, 16 failures, 15 of them timeouts at load 24; all 13 files green on rerun). Wait for the pid file before the bound starts, or raise the bound in that test.
- 2026-11-28 (prd/fixes-perf): 2026-11-28, fixes-perf wave 2 gate at load 22: failed in the full run and again alone (loops/status-extra.test.mjs:666, pid file missing); wave 2 doesn't touch status-extra.

### RISA-1139 · bug · The messenger has no route between sessions of the same project (inbox to backlog): 'risa message <own project>' is refused, so once they're on different accounts they can't reach each other at all

- status: ready
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 400cfcf

- 2026-11-28 (Robert Bo Davis): 2026-11-28: after the switch to the work account the inbox session (work) couldn't find the backlog session (personal); SendMessage across accounts fails too.

### RISA-1140 · bug · account swap: a hand-opened planner's hand-off line (account.mjs handOffLine 'plan') ends the session with no replacement; say how it reopens (plannerHandOver's plan --open) or leave a hand-opened planner running

- status: live
- prd: usage-aware-drain
- owner: prd/usage-aware-drain
- commit: 7d3e22a

- 2026-11-28 (prd/usage-aware-drain): PR #64 Codex P2 r4729766274

### RISA-1141 · bug · README Accounts: the new-account steps run risa account setup before the sign-in, but setup refuses a backup folder that isn't there; sign in first, or have setup make the folder

- status: live
- prd: usage-aware-drain
- owner: prd/usage-aware-drain
- commit: 7d3e22a

- 2026-11-28 (prd/usage-aware-drain): PR #64 Codex P2 r4729766281

### RISA-1142 · feature · An account switch command (risa account use <name>): sets the current account through the machine config's accounts, verifies one new session's login and folder, warns that running sessions stay put and that sessions on different accounts can't message each other, and suggests the rotation order (backlog with the inbox)

- status: live
- prd: usage-aware-drain
- owner: prd/usage-aware-drain
- commit: 79aeac8

- 2026-11-28 (Robert Bo Davis): Lessons from the 2026-11-28 switch to the work account (memory: account-switch-lessons): the hand-made pin broke first-run state (RISA-1137); the inbox and backlog lost each other (RISA-1139); the cap raise went to another topic (dispatch rule 5).
- 2026-11-28 (Robert Bo Davis): 2026-11-28: moved from fixes-tooling to usage-aware-drain: it touches loops/account, that topic's hot file and accounts code

### RISA-1143 · bug · A slice's Check field naming a command (pnpm docs:budget) is read as a test file (commands.testFile), so risa check --quick fails its unit step for a docs-only slice

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 45c2115

- 2026-11-28 (prd/fixes-perf): fixes-perf slice 7, 2026-11-28: 'failed: docs:budget,pnpm'; the docs checks pass run directly.

### RISA-1144 · change · The hotfix prompt (loops/prompts/hotfix.sh) still says 'ci run <tier> --wait in the background' per command; fold it into the one-wait rule as RISA-1117 did for the orchestrator and slice prompts (its test pins the text)

- status: triaged
- prd: fixes-perf
- owner:
- commit:

- 2026-11-28 (prd/fixes-perf): fixes-perf slice 8 hand-off, 2026-11-28.

### RISA-1145 · bug · risa ship's check refuses a release base whose CI run was cancelled: main's CI has cancel-in-progress, and backlog-only commits land on main every few minutes, so the base's run (and a rerun of it) is cancelled before it ends. Fix: ship (or its check) runs the base's CI on its own ci/ ref, or treats a cancelled base run as 'run it again', not a failure

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 45c2115

- 2026-11-28 (Robert Bo Davis): 2026-11-28: hit on v0.2.7 (db98785 cancelled twice); worked around by pushing db98785 to ci/full/release-v0.2.7

### RISA-1146 · bug · account swap: the swap hold doesn't reach resumePrep, so a ready managed session is reopened while old-account sessions still hand off (dispatch.mjs swapOf vs resumePrep's drain)

- status: live
- prd: usage-aware-drain
- owner: prd/usage-aware-drain
- commit: 7d3e22a

- 2026-11-28 (prd/usage-aware-drain): Codex PR #69 P2 (thread PRRT_kwDOV9ctaM69KlOQ): pass the swap-aware drain to the resume decision; wave 4.

### RISA-1147 · bug · account swap: sessions the limited stop ends on the old account during the swap's grace keep a limited mark and wait for the old account's reset instead of resuming on the new one

- status: live
- prd: usage-aware-drain
- owner: prd/usage-aware-drain
- commit: 7d3e22a

- 2026-11-28 (prd/usage-aware-drain): Codex PR #69 P1 (thread PRRT_kwDOV9ctaM69KlOT): with a swap named, the limit path's marks on the old account become swap marks (or limitActions skips the old account); wave 4, beside slice 6's backup-draining rule.

### RISA-1148 · bug · account swap: with RISA_CLAUDE_CONFIG_DIR set in the dispatcher's environment, accountsNow judges the drain by the machine's current account, though claudeChoiceFor opens new sessions on the pinned folder

- status: live
- prd: usage-aware-drain
- owner: prd/usage-aware-drain
- commit: 7d3e22a

- 2026-11-28 (prd/usage-aware-drain): Codex PR #69 P2 (thread PRRT_kwDOV9ctaM69KxrC, dispatch.mjs accountsNow): when the env pin is set, the drain account is claudeAccount(env); the swap state still reads. Wave 4.

### RISA-1149 · feature · Private research storage in the inbox store: research and discussion notes kept as files in the private inbox repo (backlog/inbox-store.mjs), never in a project's repo; e.g. risa research <topic> [list|show|edit], readable by any project's sessions on any machine and named in hand-over briefs

- status: triaged
- prd: research-store
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): 2026-11-28, on the user's word: 'Add a task for private research storage', after the fleet-prioritization notes were written by hand to .loops/research/fleet-prioritization.md
- 2026-11-28 (Robert Bo Davis): 2026-11-28, the user: 'They can live in the private inbox repo' (replaces the .loops/research/ idea)
- 2026-11-28 (Robert Bo Davis): 2026-11-28: moved out of fixes-tooling to its own topic research-store (a new command, a small PRD rather than a fix; Capt Terrell's advice)

### RISA-1150 · bug · project-check's prompt golden for the inbox case depends on the machine: it renders the inbox prompt from ~/.risa (the inbox store clone and the machine config), so a golden written on a machine lists the store's projects, while CI (no ~/.risa) renders 'inbox (exit 1) ... no inbox store: no repo in the machine config has an inbox group' and fails (Caretook prompt-golden.txt:667). Repro: env -i HOME=<empty dir> node node_modules/risa/loops/project-check.mjs. Fix: render it against a fixture store and machine config, or leave the inbox case out of the golden

- status: triaged
- prd: fixes-bug-urgent
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): 2026-11-28, from Caretook (m9), urgent: blocks every Caretook landing (their B-1101) on v0.2.7; they want word when it's tagged

### RISA-1151 · bug · RISA_CLAUDE_CONFIG_DIR naming ~/.claude still exports CLAUDE_CONFIG_DIR=~/.claude (the env override skips accountKey's default-folder case that the machine-config pin now takes, RISA-1137)

- status: triaged
- prd: fixes-bug
- owner:
- commit:

- 2026-11-28 (prd/usage-aware-drain): Found by usage-aware-drain slice 7: loops/host.mjs claudeConfigDir's RISA_CLAUDE_CONFIG_DIR branch.

### RISA-1152 · bug · account swap: when an automatic swap's first reading is already 100%, the same tick's limited stop marks old-account sessions limited (the swap is computed before the state write), so they wait for the old reset

- status: live
- prd: usage-aware-drain
- owner: prd/usage-aware-drain
- commit: 79aeac8

- 2026-11-28 (prd/usage-aware-drain): Codex P2 on PR #72, loops/dispatch.mjs:1857 (drainStep's end marks use the tick-start swap).

### RISA-1153 · bug · automatic swap: usableTarget accepts a backup with an active rate_limit stall when its windows are stale, absent or under the drain line, so the dispatcher swaps onto an account it knows is limited

- status: live
- prd: usage-aware-drain
- owner: prd/usage-aware-drain
- commit: 79aeac8

- 2026-11-28 (prd/usage-aware-drain): Codex P2 on PR #72, loops/account.mjs:181 (readingPercent ignores merged stalls; drainDecision limits them).

### RISA-1154 · bug · automatic swap: with three or more accounts, A to B then B to C drops A's reset exclusion (the state keeps only the last from), so a stale-reading A can be swapped back to before its reset

- status: live
- prd: usage-aware-drain
- owner: prd/usage-aware-drain
- commit: 79aeac8

- 2026-11-28 (prd/usage-aware-drain): Codex P2 on PR #72, loops/account.mjs:178: keep unexpired exclusions per account.

### RISA-1155 · bug · account swap: autoSwapOf's backup set exempts every session on the old account from the stop line, including ones pinned there (claudeChoiceFor keeps them on it), so pinned sessions run past 98% to 100%

- status: live
- prd: usage-aware-drain
- owner: prd/usage-aware-drain
- commit: 79aeac8

- 2026-11-28 (prd/usage-aware-drain): Codex P2 on PR #72, loops/dispatch.mjs:1612: exempt only sessions whose folder choice moves to the backup.
