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
| `fixes-tooling` | standing | — | — | Retiring in Risa's repo (the user 2026-11-28): no new items; tooling fixes go to fixes-bug by urgency, test fixes to fixes-test. Closes once its running wave (RISA-1026) lands. Caretook keeps its own fixes-tooling. |
| `fixes-perf` | standing | — | — | Standing fixes topic for speed and load (plans/fixes-rules.md); added 2026-11-28 on the user's word so its items get a lane. |
| `central-backlog` | done | `self-recovery-3` | `loops/fleet`, `loops/dispatch.mjs`, `backlog/inbox-store.mjs`, `loops/prd.sh`, `loops/prompts/backlog.sh`, `loops/docs/backlog.md`, `loops/docs/machinery.md`, `loops/docs/inbox.md` | Replanned 2026-11-29 to the fleet-prioritization shape (plans/central-backlog-prd.md, skeptic s50 go): each home dispatcher writes a digest to the store, risa fleet shows every project, ranks and the user's preference ledger live in the store and are written only from the front door, dispatchers apply ranks as an overlay on the pick. Six slices, steps 1 to 3; steps 4 and 5 are central-backlog-2 and -3. Still on hold from the old design's send-backs: the backlog session lifts it (flags-=hold). |
| `central-backlog-2` | hold | `central-backlog` | — | Step 4 of the fleet build order: asks through the store, answered from the front door; project backlog sessions on demand. Cut from central-backlog's replan (2026-11-29). |
| `central-backlog-3` | — | `central-backlog-2` | — | Step 5 of the fleet build order: Fable takes the HARD calls on checkable triggers. Cut from central-backlog's replan (2026-11-29). |
| `risa-next-3` | hold (2026-11-28: held on the user's word (a76) after two skeptic send-backs; lift with flags-=hold) | — | `backlog/backlog.mjs`, `backlog/projects`, `backlog/priorities`, `loops/prompts/backlog.sh`, `loops/sample-project/prompt-golden.txt`, `loops/prompt-render.mjs`, `loops/bye.mjs`, `loops/dev-brought.mjs`, `.prettierignore`, `README.md` | Superseded 2026-11-28 on the user's word: RISA-794 rescoped to central-backlog; this plan is that planner's design input. Kept held; nothing waits here. |
| `risa-next-3-2` | — | `central-backlog` | `loops/cross`, `loops/slice-fields.mjs`, `loops/new.sh`, `loops/prompts/slice.sh`, `loops/land.sh`, `loops/rm.sh` | — |
| `fixes-bug` | standing | — | — | Fixes in Risa's repo at normal urgency (wrong behaviour or data, tooling included; plans/fixes-rules.md). Urgent ones go to fixes-bug-urgent, those that can wait to fixes-bug-later (the user 2026-11-28). |
| `staging-ship` | hold | — | `loops/review.sh`, `loops/codex-review`, `loops/prd.sh`, `loops/land.sh`, `loops/lib.sh`, `loops/prompt.sh`, `loops/dispatch`, `loops/ask`, `ci/candidate`, `ci/promote` | Held to be rethought (the user, 2026-11-28): written for Caretook's dev and staging branches, which Risa doesn't have (main is the only trunk). Items RISA-404, RISA-430, RISA-436, RISA-584; RISA-241 moved to fixes-bug. Cut from orchestration-3. |
| `self-recovery-3` | done | — | `backlog/registry`, `loops/prompts/plan.sh`, `loops/sample-project/prompt-golden.txt`, `loops/rotate`, `loops/rm.sh`, `loops/new.sh`, `loops/run-log`, `loops/dispatch`, `loops/land-idle`, `loops/finish` | Replan state (RISA-998), the land-idle backstop (RISA-1040) and a background-session spike for self-recovery-4 |
| `self-recovery-4` | hold (2026-11-29: two skeptic send-backs on its plan; waiting on the user) | `central-backlog` | — | Headless sessions and machinery-owned jobs (RISA-438, RISA-912, RISA-913), cut from self-recovery-3; planned from its headless spike's findings |
| `asks-relay` | hold | — | `loops/ask`, `loops/prompts`, `loops/prompt.test.mjs`, `loops/sample-project/prompt-golden.txt`, `loops/dispatch`, `loops/prd.sh`, `loops/heartbeat`, `loops/context`, `loops/host.mjs`, `loops/docs`, `docs/planner.md` | The backlog session as go-between for every agent's questions, and asks queue hygiene (RISA-467, RISA-429). Cut from inbox-agent by its planner (plans/inbox-agent-prd.md, Follow-on topic). Held 2026-11-24 to save credits; released 2026-11-28 by the user. |
| `risa-next-5` | done | — | `loops/config`, `loops/setup`, `loops/install`, `loops/pin`, `bin/risa`, `loops/docs/project-config.md`, `README.md`, `LICENSE`, `CHANGELOG.md`, `package.json` | — |
| `risa-next-5-2` | done | `risa-next-5` | `loops/host`, `loops/open-session.sh`, `loops/ask.mjs`, `loops/autostart`, `README.md`, `CHANGELOG.md` | — |
| `fixes-nit` | standing | — | `loops/rotate.sh`, `loops/open-session.sh`, `loops/rotate-fixture.mjs`, `loops/open-session.test.mjs`, `loops/rotate-self.test.mjs` | Standing fixes topic for small tidies users won't notice (plans/fixes-rules.md); added 2026-11-28 on the user's word so its items get a lane. |
| `fixes-bug-later` | standing | — | — | Fixes in Risa's repo that can wait: real but rare or cosmetic-adjacent, below the planned topics. Risa-only triage rule (docs/backlog.md), the user 2026-11-28. |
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
| RISA-794 | plan | live | central-backlog | prd/central-backlog | Risa: a central agent that gathers from several repos and prioritises across them |
| RISA-820 | feature | in-progress | risa-next-3-2 | prd/risa-next-3-2 | Risa: cross-repo topics: a Risa topic can change a configured subproject's code (Caretook), each side passing its own repo's checks |
| RISA-912 | plan | triaged | self-recovery-4 |  | Slices as their own headless sessions: started by a prd command, hand-offs to a file the orchestrator watches, so a slice survives an orchestrator rotation and can rotate or resume mid-slice itself |
| RISA-913 | plan | triaged | self-recovery-4 |  | Any role's long work runs as a job the machinery owns, so a hand-off never interrupts it: commands (check, land, CI waits, deploys, dev servers), watchers with a follow-up action (durable triggers the dispatcher fires), side-work subagents (headless sessions); each writes a result file, the hand-off records job ids, and the next session re-attaches instead of rerunning or re-arming |
| RISA-968 | feature | triaged |  |  | Time gates read their limits and fallbacks from the project's config (Risa's side of Caretook's B-837 and B-859; Caretook keeps its limit values, tiers and quick-check target as config) |
| RISA-995 | chore | live | fixes-nit | prd/fixes-nit | Usage strings and comments in the code still name the literal 'prd <command>' (loops/doc.mjs 'usage: prd doc <role>', lib.sh, skeptics.mjs and others), not the project's command |
| RISA-998 | feature | live | self-recovery-3 | prd/self-recovery-3 | A "replan" state on a PRD registry row: the dispatcher sends that topic back to its planner (before… |
| RISA-1017 | plan | live | risa-next-5 | prd/risa-next-5 | Risa: usable by others: install without a Risa checkout, docs for outsiders, versioning (risaVersion enforced), hosts other than macOS and iTerm2 (cut from RISA-797 by the risa-next-4 planner) |
| RISA-1036 | plan | triaged | queue-tender |  | A queue-tender role: a session whose only job is keeping the lanes moving (nudging stalled orchestrators, closing idle topics, restarting the dispatcher, reordering by the user's priorities), acting on its own and asking the user only when an action risks major work, data or something critical; today the backlog session does this between other work |
| RISA-1040 | feature | live | self-recovery-3 | prd/self-recovery-3 | An orchestrator that lands and stops without rotating is caught: rotate runs go into .run-log.jsonl, and the dispatcher nudges (then closes) a standing topic whose session sits idle after a land-end with nothing runnable, instead of leaving its lane held |
| RISA-1043 | change | triaged | fixes-bug-later |  | backlog set takes --note TEXT (as add does), so triage is one command and one commit; the standalone backlog note command stays for a note alone |
| RISA-1050 | change | live | fixes-bug | prd/fixes-bug | Warn when a project's pinned risa differs from the running release: risa status, and the dispatcher on start or re-exec, name both versions (a refusal is RISA-1017's versioning) |
| RISA-1070 | bug | live | fixes-bug | prd/fixes-bug | risa plan --help takes --help as a topic: it made worktree .loops/plan---help and branch plan/--help |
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
| RISA-1092 | feature | live | risa-next-5 | prd/risa-next-5 | risa init: a flag for the branch prefixes (today branches.prefixes is edited by hand after init), and config.mjs check run from a Risa install with RISA_CONFIG unset checks Risa's own checkout config, not the repo in the current directory, which surprises a second repo's user (say which config it checked, or prefer the cwd's repo) |
| RISA-1094 | bug | live | fixes-bug | prd/fixes-bug | A dispatcher whose backlog command hangs freezes and ignores SIGTERM: dispatch.mjs's run()/backlog() spawnSync has no timeout, so the tick blocks, the event loop never turns and the stop handler never runs; give the call a timeout and end the tick on it |
| RISA-1097 | bug | live | fixes-bug | prd/fixes-bug | risa ship: a runner killed (SIGTERM) while a hook runs leaves the hook alive (runHook's spawnSync forwards no signal), and the dead runner's pid lets a second ship take over the lock, so two ships' hooks can run at once; keep the lock for the hook's lifetime (record the hook's pid or process group in the lock and check it at takeover) or stop and wait for the hook on termination |
| RISA-1098 | bug | live | fixes-bug | prd/fixes-bug | A dispatcher command that times out leaves its descendants running: run() (loops/dispatch.mjs) SIGKILLs only spawnSync's direct child, so after new.sh's setup timeout the dispatcher's undo removes the worktree while an install or stack hook under it may still be writing; run bounded commands in their own process group and end the group before the failure path and cleanup |
| RISA-1099 | bug | live | fixes-bug | prd/fixes-bug | risa ship (Risa's hook, release/ship.mjs): when the release commit is pushed to main but the tag push fails, and a backlog-only commit then lands on main, a retry doesn't see the earlier release commit (it checks only the tip), pushes a second chore(release) commit with a duplicate changelog heading, then refuses on the local tag; find the pushed release commit beneath later backlog-only commits and tag it |
| RISA-1100 | bug | live | fixes-bug | prd/fixes-bug | risa ship (release/ship.mjs compareVersions): pre-release suffixes compare as whole strings, so 0.3.0-rc.10 sorts below 0.3.0-rc.9; compare dot-separated identifiers, numeric ones numerically (highestTag and the not-above check use it) |
| RISA-1102 | plan | live | risa-next-5-2 | prd/risa-next-5-2 | Risa on hosts other than macOS and iTerm2: tabs (another terminal or tmux), notifications and autostart (systemd user units) behind loops/host.mjs (cut from RISA-1017 by the risa-next-5 planner) |
| RISA-1103 | bug | live | fixes-bug | prd/fixes-bug | risa ship notify (release/ship.mjs): the report to an older-pinned project says only to set risaVersion; once risa-next-5's pin refuses an uninstalled release, it should say to run risa install <version> first |
| RISA-1104 | bug | live | fixes-bug | prd/fixes-bug | Main's CI is red since 284d251: loops/dispatch-lock.test.mjs 'a bounded command's descendants (RISA-1098) > one whose wrapper is killed from outside has its group killed by run()' fails on Linux every run (the late marker is written: the group outlives its SIGKILLed wrapper), though it passes on macOS |
| RISA-1106 | bug | live | fixes-bug | prd/fixes-bug | peersOf misses a project whose config is the folder form (.risa/config.json): it reads only risa.json for the asking project and for each machine config repo, so the store's peers vanish from the backlog prompt |
| RISA-1107 | bug | live | fixes-bug | prd/fixes-bug | The dispatcher keeps a stale message watcher when a project's inbox config changes or is removed while it runs: the watcher read inbox.repo and inbox.file at its start, and tick skips the watcher step for a project without inbox |
| RISA-1108 | bug | live | fixes-bug | prd/fixes-bug | storeProjects (backlog/inbox-store.mjs) misses a machine-config repo whose config is the folder form (.risa/config.json): it loads only risa.json and skips the repo silently, so peersOf's fallback store choice and storeProjectList never see it |
| RISA-1111 | bug | live | fixes-bug | prd/fixes-bug | ship notify can message a project that has a checkout on this machine when that repo's config doesn't load: gather's peers drop it, so if the store knows it, notifyElsewhere (release/ship.mjs) sends it a message as well as skipping its local report |
| RISA-1113 | bug | live | fixes-bug | prd/fixes-bug | A dev-brake notice stays live after its fix lands: clear it once the item's commit is on dev and the failing job has passed on a run containing it |
| RISA-1118 | feature | triaged |  |  | Coordinated landings: PRDs land into main in batches by window, so each running PRD rebases and re-runs its suite once per batch instead of after every landing |
| RISA-1119 | feature | triaged |  |  | Tests by layer: a slice runs only the tests related to its change, the full suite runs once at PRD landing, and known flakes are quarantined so they don't buy a full rerun |
| RISA-1123 | plan | triaged | central-backlog-2 |  | One inbox session for every project on its machine |
| RISA-1124 | bug | live | fixes-bug | prd/fixes-bug | The stuck-worker ask misreads an idle standing topic: for a standing topic whose Status is an idle hand-over with nothing runnable, it says 'looks stuck' and offers rotate (mid-wave) or leave, instead of saying 'idle, holding a lane' and offering close it out (risa rm) |
| RISA-1125 | bug | live | fixes-bug | prd/fixes-bug | A session opened on an older release than the one installed and pinned: Caretook's prd-fixes-bug was launched by v0.2.4's loops/session.sh while v0.2.5 was installed and pinned in Caretook |
| RISA-1130 | bug | live | fixes-nit | prd/fixes-nit | The orchestrator prompt (loops/prompts/orchestrator.sh) cites the handbook's _Docs at landing_, but loops/docs/orchestrator.md has no such heading |
| RISA-1131 | bug | triaged | fixes-ui |  | The hand-off doesn't tell me which session took over |
| RISA-1139 | bug | live | fixes-bug | prd/fixes-bug | The messenger has no route between sessions of the same project (inbox to backlog): 'risa message <own project>' is refused, so once they're on different accounts they can't reach each other at all |
| RISA-1144 | change | live | fixes-perf | prd/fixes-perf | The hotfix prompt (loops/prompts/hotfix.sh) still says 'ci run <tier> --wait in the background' per command; fold it into the one-wait rule as RISA-1117 did for the orchestrator and slice prompts (its test pins the text) |
| RISA-1149 | feature | ready | research-store | prd/research-store | Private research storage in the inbox store: research and discussion notes kept as files in the private inbox repo (backlog/inbox-store.mjs), never in a project's repo; e.g. risa research <topic> [list\|show\|edit], readable by any project's sessions on any machine and named in hand-over briefs |
| RISA-1150 | bug | live | fixes-bug-urgent | prd/fixes-bug-urgent | project-check's prompt golden for the inbox case depends on the machine: it renders the inbox prompt from ~/.risa (the inbox store clone and the machine config), so a golden written on a machine lists the store's projects, while CI (no ~/.risa) renders 'inbox (exit 1) ... no inbox store: no repo in the machine config has an inbox group' and fails (Caretook prompt-golden.txt:667). Repro: env -i HOME=<empty dir> node node_modules/risa/loops/project-check.mjs. Fix: render it against a fixture store and machine config, or leave the inbox case out of the golden |
| RISA-1151 | bug | live | fixes-bug | prd/fixes-bug | RISA_CLAUDE_CONFIG_DIR naming ~/.claude still exports CLAUDE_CONFIG_DIR=~/.claude (the env override skips accountKey's default-folder case that the machine-config pin now takes, RISA-1137) |
| RISA-1156 | bug | live | fixes-bug | prd/fixes-bug | A trunk brake notice is withdrawn when its test is quarantined and skipped: clearsBrakeNotice (ci/blame.mjs ranAndPassed) treats a quarantineList entry with no quarantined result as a pass; require an explicit passing result for listed tests, as splitFailures does |
| RISA-1157 | bug | live | fixes-bug | prd/fixes-bug | ci status skips the brake-notice sweep for a cached trunk verdict, so a sweep that failed on its first read (backlog or board unreadable) is never retried: ci/ci-status.mjs caches the verdict before clearFixedNotices; track the sweep apart from the verdict cache |
| RISA-1158 | bug | live | fixes-bug | prd/fixes-bug | ship's rerun of a cancelled release base (RISA-1145, release/ship.mjs:238) asks for tier "full", which Risa's risa-tiers.json doesn't define (its only tier is unit), so risa ship crashes: 'Error: unknown tier "full" (unit)' at ci/tier-data.mjs ciRefName. Use the config's highest tier, not a literal |
| RISA-1159 | plan | live | central-backlog | prd/central-backlog | Fleet asks through the store: any project's ask answered from any backlog session on any machine, applied by the project's home dispatcher |
| RISA-1160 | plan | triaged | central-backlog-3 |  | Fleet HARD calls go to Fable: the front door escalates on checkable triggers instead of asking the user |
| RISA-1161 | bug | live | fixes-bug | prd/fixes-bug | The pin skips the main checkout's config for a worktree with none: pinTarget (loops/pin.mjs pinnedConfig) reads only the cwd checkout's config, while machine.mjs configFor falls back to the main checkout's, so such a worktree runs the linked release, not its pin, and misses the refusal |
| RISA-1162 | bug | live | fixes-bug | prd/fixes-bug | risa install accepts a fresh clone without checking it is the tag: git clone --branch v<x> picks a same-named branch over the tag, so a source with a branch v<x> installs that branch's commit; verify HEAD against refs/tags/v<x>^{} after the clone, as the reuse path does (loops/install.mjs) |
| RISA-1163 | bug | live | fixes-bug | prd/fixes-bug | Run from a release in a project the machine config doesn't list, the loader takes the project's config (risa-next-5 slice 1) but lib.sh find_repo still sets main and .loops to the release folder, so risa plan and other main-operating commands act on the release checkout with the project's settings; align find_repo's repo choice with configPath's (or refuse such commands until the project is listed) |
| RISA-1164 | chore | live | fixes-nit | prd/fixes-nit | The dispatcher's two 'needs iTerm2' refusals (loops/dispatch.mjs), the recover prompt's 'an iTerm2 tab' (loops/prompts/recover.sh) and the 'macOS notification' wording in loops/prd.sh's help and dispatch.mjs's header name only macOS: name tmux and notify-send too, once risa-next-5-2 lands (after self-recovery-3, whose hot files these are) |
| RISA-1165 | bug | live | fixes-bug | prd/fixes-bug | risa ship cuts a release branch: release/vX.Y.Z from main, the version bump committed there, CI on that fixed commit, the tag on the same commit, the bump merged back to main; main keeps moving |
| RISA-1166 | bug | live | fixes-bug | prd/fixes-bug | The pick's spent-row rule (dispatch-pick.mjs spentRow) counts only triaged items as waiting, so a planned topic whose worktree was removed with its items claimed (in-progress) reads spent and is never restarted, and its reason tells the user to mark it done |
| RISA-1167 | bug | live | fixes-bug | prd/fixes-bug | rm.sh --replan removes the worktree and session record before its tail merge, and a failed merge only prints, so rotate's replan close ends the orchestrator with the latest Status not on the trunk |
| RISA-1168 | bug | live | fixes-bug | prd/fixes-bug | rotate.sh logs an opened rotate event before the hand-off is confirmed, so an opener failure or a --self timeout leaves 'opened' in the run log and the land-idle backstop skips that landing for good |
| RISA-1169 | plan | triaged | central-backlog-2 |  | Project backlog sessions opened only on demand, not kept open: with the brief, answers and ranks in the store, a project's backlog session starts when the user or a message needs it |
| RISA-1170 | plan | triaged | central-backlog-2 |  | An account lane budget in code: one budget shared across the projects on one account, so a rank is a share of it and no session re-tunes per-project lane caps by hand |
| RISA-1171 | bug | live | fixes-tooling | prd/fixes-tooling | Load flakes in the full pnpm test at load ~20: loops/ask.test.mjs 'files a question' (osascript.args ENOENT) and loops/recover-unattended.test.mjs 'a failed reopen keeps the intent' (34s timeout); each failed once and both pass rerun alone |
| RISA-1172 | bug | live | fixes-bug | prd/fixes-bug | tmux tabs target the session by prefix: with no 'risa' session but a 'risa-x' one, has-session and new-window go into risa-x; target '=<session>' for an exact match (loops/host.mjs) |
| RISA-1173 | bug | live | fixes-tooling | prd/fixes-tooling | loops/backlog-lock.test.mjs 'with_backlog_lock over a stale lock: two waiters, exactly one takes it' fails in CI on main too |
| RISA-1174 | bug | live | fixes-nit | prd/fixes-nit | The planner prompt (loops/prompts/plan.sh) cites handbook sections that don't exist: _Decisions_ (planner.md has 'The Decisions table'), _Landing a plan branch_ (no heading), _What to ask_ (only in Risa's docs/planner.md, not the generic planner doc) |
| RISA-1175 | bug | live | fixes-tooling | prd/fixes-tooling | loops/land-unsynced.test.mjs and loops/recover-down-stuck.test.mjs fail under a loaded full pnpm test, pass alone |
| RISA-1176 | bug | live | fixes-tooling | prd/fixes-tooling | A plan slice's Check field of the form 'none (…)' is run as a shell command by check-hook.sh's eval (syntax error near 'Markdown'), failing risa check --quick for a Markdown-only slice; 'none …' should mean no check command |
| RISA-1177 | bug | live | central-backlog |  | Fleet tests (loops/fleet.test.mjs, fleet-brief.test.mjs, fleet-asks.test.mjs) fail on CI Linux and pass on macOS: main red since 7029fa46 |
| RISA-1178 | bug | live | fixes-bug | prd/fixes-bug | Inbox hand-off with risa rotate --self: the fresh session didn't take over (from Caretook B-1045) |
| RISA-1179 | bug | live | fixes-bug | prd/fixes-bug | risa serve and browser checks run on a stack whose applied migrations are behind the repo's, so a missing column fails a check far from its cause: check the stack's migrations before serving or browsing (from Caretook B-954) |
| RISA-1180 | change | dropped | fixes-perf |  | CI unit shards balance by file count: widen shards.mjs's SHARD_JOB to the unit-N jobs and refresh component-durations.json from a unit run (predicted 344/288 s vs 316/316 balanced) (from Caretook B-863) |
| RISA-1181 | bug | live | fixes-tooling | prd/fixes-tooling | Tier none lands tooling changes on a local macOS pnpm test only, so Linux-only test failures reach main |
| RISA-1182 | chore | in-progress | fixes-nit | prd/fixes-nit | loops/rotate.sh's and loops/open-session.sh's headers still say 'Without iTerm2': name tmux too, as RISA-1164 did elsewhere |
| RISA-1183 | bug | live | fixes-bug | prd/fixes-bug | risa recover restarts dev servers with stack_hook serve directly, skipping the migrations check that serve and browser checks run (hooks.migrationsBehind, RISA-1179): switch it to serve_stack |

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
- 2026-11-29 (Robert Bo Davis): User 2026-11-29: whatever the user talks to must be able to open agents, read files and run commands on any machine in the fleet quickly; cold sessions must keep that reach (a message to a machine wakes a session there).
- 2026-11-29 (plan/central-backlog): For the self-recovery-4 planner (the user, 2026-11-29): 'Whatever I speak to needs to be able to open agents, read files, or run commands on any system in the fleet quickly. This cross machine comms has solved that.' If backlog sessions go cold, a message to a machine (risa message through the inbox store) has to wake a session there that can open agents, read files and run commands. Losing that reach is not acceptable. See plans/central-backlog-prd.md, Constraints and Notes.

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

- status: live
- prd: central-backlog
- owner: prd/central-backlog
- commit: cebe3fc

- 2026-11-24 (plan/orchestration-split): Filed 2026-11-24 from the orchestration-split planning: after the move (plans/orchestration-split-move.md). How Risa reads each configured repo's backlog and registry and orders work across projects; where tool state lives (today each repo's .loops/).
- 2026-11-25 (Robert Bo Davis): Decided by the user 2026-11-25: each project's plans stay in its own repo; Risa keeps its own plans plus the lighter cross-project prioritization plans in Risa's repo.
- 2026-11-27 (the Risa move, B-543): Was B-794 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-28 (plan/risa-next-3): Planned in risa-next-3 (2026-11-28): plans/risa-next-3-prd.md, five slices; row held after two skeptic send-backs, landed on the user's word (a76).
- 2026-11-29 (plan/central-backlog): Replanned 2026-11-29 (plan/central-backlog): plans/central-backlog-prd.md, six slices (digest, risa fleet, ranks and ledger, front-door prompt, dispatcher overlay, docs); steps 4 and 5 cut to central-backlog-2 and -3.
- 2026-11-29 (plan/central-backlog): Replanned again 2026-11-29 on the user's decisions after the clean-room critique: seven slices (digest, risa fleet, the brief, asks through the store, lighter ranks and ledger, the overlay, the prompt and docs). No door claim, no ack, no required cite. The cross-machine message route is a hard requirement and is not touched. Lane budget: RISA-1170.

### RISA-820 · feature · Risa: cross-repo topics: a Risa topic can change a configured subproject's code (Caretook), each side passing its own repo's checks

- status: in-progress
- prd: risa-next-3-2
- owner: prd/risa-next-3-2
- commit:

- 2026-11-25 (Robert Bo Davis): User, 2026-11-25 (backlog session): a Risa topic opens a worktree in Risa and in each subproject it touches; each runs its own risa.json checks, and the topic lands only when all pass. Risa lands and releases first, then the subproject lands with its expected Risa version bumped. One direction only: a subproject topic that needs a Risa change files a Risa item. Stage 1 keeps the door open (per-repo worktree and lease names) and adds no slices.
- 2026-11-25 (Robert Bo Davis): Orchestrator check (2026-11-25): stage 1 doesn't block this; its slice 3 puts repo and .loops lookup in one lib.sh function. Still for this item's design: (1) leases sit in each repo's .loops/, so two repos each allow 2 checks and 2 browsers, and only the load gate is machine-wide; (2) topic and session names are unique per repo, not across repos.
- 2026-11-27 (the Risa move, B-543): Was B-820 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-28 (plan/risa-next-3): Cut from risa-next-3 by its planner (2026-11-28): this PRD stays small; risa-next-3 builds the cross-project gather and ranks (RISA-794) that this topic can build on.
- 2026-11-29 (plan/risa-next-3-2): Planned (plan/risa-next-3-2, 2026-11-29): five slices in two waves; PRD plans/risa-next-3-2-prd.md, plan skeptic s55 go.
- 2026-11-29 (prd/risa-next-3-2): slice 1 (cross module, Repo field) merged into prd/risa-next-3-2 at 2efbc4a

### RISA-912 · plan · Slices as their own headless sessions: started by a prd command, hand-offs to a file the orchestrator watches, so a slice survives an orchestrator rotation and can rotate or resume mid-slice itself

- status: triaged
- prd: self-recovery-4
- owner:
- commit:

- 2026-11-26 (Robert Bo Davis): 2026-11-26: the user's word. Builds on B-438 headless sessions. Cause it addresses: B-877 (subagent slices died with a mid-wave orchestrator rotation; fbcf69b2 only refuses that rotation). Also lets a slice start its own helpers (B-882 model per role). Covers the hand-off half of B-881. Touches session/open-session/dispatch: after orchestration-split-3.
- 2026-11-27 (the Risa move, B-543): Was B-912 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-27 (plan/self-recovery-2): Moved to self-recovery-3 by the self-recovery-2 planner (2026-11-27) to keep that PRD at six slices; spike Claude Code's background sessions first (plans/self-recovery-2-prd.md, Notes).
- 2026-11-28 (Robert Bo Davis): Moved to self-recovery-4 on the user's word (2026-11-28): self-recovery-3 covers RISA-998, RISA-1040 and a spike of Claude Code background sessions; this topic is planned from the spike's findings.
- 2026-11-29 (plan/central-backlog): For the self-recovery-4 planner (the user, 2026-11-29): 'Whatever I speak to needs to be able to open agents, read files, or run commands on any system in the fleet quickly. This cross machine comms has solved that.' If backlog sessions go cold, a message to a machine (risa message through the inbox store) has to wake a session there that can open agents, read files and run commands. Losing that reach is not acceptable. See plans/central-backlog-prd.md, Constraints and Notes.

### RISA-913 · plan · Any role's long work runs as a job the machinery owns, so a hand-off never interrupts it: commands (check, land, CI waits, deploys, dev servers), watchers with a follow-up action (durable triggers the dispatcher fires), side-work subagents (headless sessions); each writes a result file, the hand-off records job ids, and the next session re-attaches instead of rerunning or re-arming

- status: triaged
- prd: self-recovery-4
- owner:
- commit:

- 2026-11-26 (Robert Bo Davis): 2026-11-26: the user's word. Every role: orchestrator, slice, backlog, inbox, hotfix, watchers, side work at the user's request. Companion to B-912 (slices as headless sessions) and B-438. Seen: prd sessions own their pnpm prd check/land/watch commands, so a mid-run rotation cuts them off; the backlog session's staging-deploy watch survives only by the brief re-arming it. Builds on the check leases. Risa work for the work account.
- 2026-11-27 (the Risa move, B-543): Was B-913 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-27 (plan/self-recovery-2): Moved to self-recovery-3 by the self-recovery-2 planner (2026-11-27) to keep that PRD at six slices; spike Claude Code's background sessions first (plans/self-recovery-2-prd.md, Notes).
- 2026-11-28 (Robert Bo Davis): Moved to self-recovery-4 on the user's word (2026-11-28): self-recovery-3 covers RISA-998, RISA-1040 and a spike of Claude Code background sessions; this topic is planned from the spike's findings.
- 2026-11-29 (plan/central-backlog): For the self-recovery-4 planner (the user, 2026-11-29): 'Whatever I speak to needs to be able to open agents, read files, or run commands on any system in the fleet quickly. This cross machine comms has solved that.' If backlog sessions go cold, a message to a machine (risa message through the inbox store) has to wake a session there that can open agents, read files and run commands. Losing that reach is not acceptable. See plans/central-backlog-prd.md, Constraints and Notes.

### RISA-968 · feature · Time gates read their limits and fallbacks from the project's config (Risa's side of Caretook's B-837 and B-859; Caretook keeps its limit values, tiers and quick-check target as config)

- status: triaged
- prd:
- owner:
- commit:

- 2026-11-27 (Robert Bo Davis): 2026-11-27, the user's word: out of fixes-tooling (a feature, not a fix), unassigned until it's better understood.

### RISA-995 · chore · Usage strings and comments in the code still name the literal 'prd <command>' (loops/doc.mjs 'usage: prd doc <role>', lib.sh, skeptics.mjs and others), not the project's command

- status: live
- prd: fixes-nit
- owner: prd/fixes-nit
- commit: cb4984f

- 2026-11-27 (prd/after-split): Seen by after-split slice 6 (2026-11-27), which changed only the generic docs
- 2026-11-28 (prd/fixes-nit): Wave 1 (prd/fixes-nit, slices 1-4) did loops/ and ci/. Left for a later wave: backlog/ and loops/dispatch* (hot for risa-next-2); drain.mjs's ps regex and ask.mjs's prd- session-kind map are behaviour, not wording.
- 2026-11-28 (prd/fixes-nit): fixes-nit wave 1 (6881ff5) did loops/ and ci/; left: backlog/ and loops/dispatch*, hot for risa-next-2: a later fixes-nit wave once it lands (plan's 'The command-name rule' is the spec)
- 2026-11-29 (prd/fixes-nit): fixes-nit wave 2 slice 8 (4cfaf30) did backlog/ and loops/dispatch-pick/stuck. Left: loops/dispatch.mjs's header comments (hot for central-backlog): a later fixes-nit wave.

### RISA-998 · feature · A "replan" state on a PRD registry row: the dispatcher sends that topic back to its planner (before…

- status: live
- prd: self-recovery-3
- owner: prd/self-recovery-3
- commit: 7b6fdc6

- 2026-11-27 (Robert Bo Davis): From the inbox: A "replan" state on a PRD registry row: the dispatcher sends that topic back to its planner (before it runs or between waves) to replan the whole PRD
- 2026-11-27 (Robert Bo Davis): Triage: risa-next, the bin for new dispatcher and registry features; the user chose a whole-PRD replan (a registry state), not an item status. Could join self-recovery-3 instead (both touch loops/dispatch).
- 2026-11-28 (Robert Bo Davis): When this ships, tell Caretook's backlog session which version or commit has it (asked 2026-11-28; Caretook's pin was v0.1.8 then).

### RISA-1017 · plan · Risa: usable by others: install without a Risa checkout, docs for outsiders, versioning (risaVersion enforced), hosts other than macOS and iTerm2 (cut from RISA-797 by the risa-next-4 planner)

- status: live
- prd: risa-next-5
- owner: prd/risa-next-5
- commit: 66b5f35

- 2026-11-28 (plan/risa-next-4): Cut from RISA-797 by plan/risa-next-4 (2026-11-28): risa-next-4 proves Risa on a second repo; this is the release half.
- 2026-11-28 (plan/risa-next-5): Planned by plan/risa-next-5 (2026-11-28): slices 3-5 (install, the pin, outsider docs and license); the hosts half is RISA-1102 (risa-next-5-2).

### RISA-1036 · plan · A queue-tender role: a session whose only job is keeping the lanes moving (nudging stalled orchestrators, closing idle topics, restarting the dispatcher, reordering by the user's priorities), acting on its own and asking the user only when an action risks major work, data or something critical; today the backlog session does this between other work

- status: triaged
- prd: queue-tender
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): The user, 2026-11-28, beside the keep-queues-moving rule now held by the backlog session. asks-relay already plans the backlog session as go-between for every agent's questions; its planner weighs a separate queue-tender against folding this into the backlog role, alongside RISA-1033 and RISA-1034's stall detection.

### RISA-1040 · feature · An orchestrator that lands and stops without rotating is caught: rotate runs go into .run-log.jsonl, and the dispatcher nudges (then closes) a standing topic whose session sits idle after a land-end with nothing runnable, instead of leaving its lane held

- status: live
- prd: self-recovery-3
- owner: prd/self-recovery-3
- commit: 7b6fdc6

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

### RISA-1050 · change · Warn when a project's pinned risa differs from the running release: risa status, and the dispatcher on start or re-exec, name both versions (a refusal is RISA-1017's versioning)

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 2942e27

- 2026-11-28 (Robert Bo Davis): Asked by Caretook's backlog session 2026-11-28: this machine ran v0.2.0 while Caretook's package.json still pinned v0.1.8 (730639ee), which its tests check against; nothing warned.
- 2026-11-28 (Robert Bo Davis): When this ships, tell Caretook's backlog session which version or commit has it (asked 2026-11-28; Caretook pins v0.2.0 since dev 956c63a7c).
- 2026-11-28 (prd/fixes-bug): Slice 21: the warning compares the project's risaVersion (risa.json) with the release folder's tag; a pin stated only in a project's package.json is not read, so a project sets risaVersion to get the warning.

### RISA-1070 · bug · risa plan --help takes --help as a topic: it made worktree .loops/plan---help and branch plan/--help

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 9b490d4

- 2026-11-28 (Robert Bo Davis): From the inbox: From Caretook's backlog at the Caretook user's request. risa plan --help created worktree .loops/plan---help on a new branch plan/--help, ran pnpm install and printed a start command (cleaned up with risa rm plan---help). Work out how to prevent it. Suggestions: --help/-h on every subcommand prints usage and exits 0; topic names must match the slug pattern (lowercase words and dashes, no leading dash) before any worktree or branch is made; unknown flags refuse. Caretook pins v0.2.0: notify backlog (caretook) when it ships in a tagged release.
- 2026-11-28 (Robert Bo Davis): Triaged fixes-bug: wrong behaviour (a flag made a worktree and branch). Caretook waits on it in a tagged release; notify backlog (caretook).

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

- status: live
- prd: risa-next-5
- owner: prd/risa-next-5
- commit: 66b5f35

- 2026-11-28 (prd/risa-next-4): Found by risa-next-4 slice 6 (the second-repo proof); belongs with RISA-1017's usable-by-others work. Proposed by the risa-next-4 orchestrator; the user reviews.
- 2026-11-28 (plan/risa-next-5): Planned by plan/risa-next-5 (2026-11-28): slices 1-2.

### RISA-1094 · bug · A dispatcher whose backlog command hangs freezes and ignores SIGTERM: dispatch.mjs's run()/backlog() spawnSync has no timeout, so the tick blocks, the event loop never turns and the stop handler never runs; give the call a timeout and end the tick on it

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: d56c7f4

- 2026-11-28 (prd/fixes-test): From fixes-test slice 2's hand-off (RISA-1075, 2026-11-28): seen in two test dispatchers whose backlog child was kept alive by a test preload; they ignored SIGTERM for hours.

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

### RISA-1102 · plan · Risa on hosts other than macOS and iTerm2: tabs (another terminal or tmux), notifications and autostart (systemd user units) behind loops/host.mjs (cut from RISA-1017 by the risa-next-5 planner)

- status: live
- prd: risa-next-5-2
- owner: prd/risa-next-5-2
- commit: 45ee663

- 2026-11-28 (plan/risa-next-5): Cut from RISA-1017 by plan/risa-next-5 (2026-11-28): risa-next-5 ships install, pins and outsider docs; this is the hosts half.
- 2026-11-29 (plan/risa-next-5-2): Planned by plan/risa-next-5-2 (2026-11-29): slices 1-3 (tmux tabs and notify-send; systemd user units; README and CHANGELOG).

### RISA-1103 · bug · risa ship notify (release/ship.mjs): the report to an older-pinned project says only to set risaVersion; once risa-next-5's pin refuses an uninstalled release, it should say to run risa install <version> first

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: fc837e1

- 2026-11-28 (plan/risa-next-5): Found by the risa-next-5 plan skeptic (s40); release/ is fixes-bug's, so not a risa-next-5 slice. Land after risa-next-5 slice 4.

### RISA-1104 · bug · Main's CI is red since 284d251: loops/dispatch-lock.test.mjs 'a bounded command's descendants (RISA-1098) > one whose wrapper is killed from outside has its group killed by run()' fails on Linux every run (the late marker is written: the group outlives its SIGKILLed wrapper), though it passes on macOS

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 14663bf

- 2026-11-28 (prd/fixes-bug): Seen on main's runs 46197564643 (284d251) and 46198790468 (0443898) and on prd/fixes-bug's unit run 46198840085 (53ebd45e): loops/dispatch-lock.test.mjs:193 expected the marker not to exist. Wave 8 (RISA-1098) landed on tier none with a local macOS check, so CI never ran it before the landing. Either run()'s kill of the group after an outside kill of the wrapper doesn't work on Linux (loops/run-group.mjs, loops/dispatch.mjs), or the test's premise differs there.
- 2026-11-28 (slice/fixes-bug/34): slice 34 (4800050): cause was a race, not dash: run-group reported the pgid only after spawn() returned, and on Linux the shell's kill -9 $PPID ran first, so run() got no pgid and killed nothing. Fix: the command starts behind a gate shell that waits on fd 3 until the pgid line is out, then execs it. Unit CI 46199609687 green.

### RISA-1106 · bug · peersOf misses a project whose config is the folder form (.risa/config.json): it reads only risa.json for the asking project and for each machine config repo, so the store's peers vanish from the backlog prompt

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 0eb7765

- 2026-11-28 (prd/cross-machine-messages): From Codex on PR #56 (cross-machine-messages, loops/peers.mjs:66, thread PRRT_kwDOV9ctaM69JKfN). peersOf loads join(path, CONFIG_NAME); with .risa/config.json the asking project's ownConfig stays null, storeProjects() finds no store and the remote peers disappear. Fix: locate each config with configIn() (loops/config.mjs) before choosing the store and excluding its own name; a test with a folder-form asking project.

### RISA-1107 · bug · The dispatcher keeps a stale message watcher when a project's inbox config changes or is removed while it runs: the watcher read inbox.repo and inbox.file at its start, and tick skips the watcher step for a project without inbox

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: b32a4b9

- 2026-11-28 (prd/cross-machine-messages): From Codex on PR #56 (cross-machine-messages, loops/dispatch.mjs:2203, thread PRRT_kwDOV9ctaM69JKfQ). tick's watcher step runs only when home is set and compares held/alive only; message-pickup.mjs reads its config once. A changed inbox.repo or inbox.file leaves the watcher polling the old store until the dispatcher restarts or re-execs (which stops it); a removed inbox leaves it running until the dispatcher's lock goes. Fix: stop a live watcher when the project has no inbox, and restart it when the effective inbox config differs from the one it started with (record it beside the lock).

### RISA-1108 · bug · storeProjects (backlog/inbox-store.mjs) misses a machine-config repo whose config is the folder form (.risa/config.json): it loads only risa.json and skips the repo silently, so peersOf's fallback store choice and storeProjectList never see it

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: a32d3fd

- 2026-11-28 (prd/fixes-bug): Found by slice 35 (RISA-1106) of fixes-bug: storeProjects loads join(r.path, CONFIG_NAME) around line 272. Fix: locate the config with configIn() (loops/config.mjs) as loops/peers.mjs's configOf does since RISA-1106, and keep configPath as the file found; a test with a folder-form repo that has an inbox group.

### RISA-1111 · bug · ship notify can message a project that has a checkout on this machine when that repo's config doesn't load: gather's peers drop it, so if the store knows it, notifyElsewhere (release/ship.mjs) sends it a message as well as skipping its local report

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 400cfcf

- 2026-11-28 (prd/fixes-tooling): From fixes-tooling slice 63's hand-off (RISA-1095, 2026-11-28): left as it is there; an edge case.

### RISA-1113 · bug · A dev-brake notice stays live after its fix lands: clear it once the item's commit is on dev and the failing job has passed on a run containing it

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: eb09a4c

- 2026-11-28 (Robert Bo Davis): From Caretook's spend findings (Adm Cartwright, 2026-11-28; the user there: 'Send findings to risa to work on'). Caretook, since noon: $262 on the personal plan, 99% Opus; cache reads 40%, cache writes 35%, output 24%. Caretook's B-1071 notice outlived its fix (daed7796b) by about 4h while build was green on full runs containing it; tags-4 re-synced with --force and reran components three times.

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

### RISA-1123 · plan · One inbox session for every project on its machine

- status: triaged
- prd: central-backlog-2
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): Filed 2026-11-28 on the user's word (backlog session poll): fold the per-project inbox sessions (~$4-5/h each) into one per machine, as central-backlog (RISA-794) does for backlog sessions; kept out of that PRD so it stays small. Not RISA-983/841 (the inbox store); this is the session. Plan it after central-backlog lands.
- 2026-11-29 (Robert Bo Davis): Folded into central-backlog-2 on the user's word 2026-11-29: the one-inbox-per-machine design was dropped; asks go through the store, answered from the front door.

### RISA-1124 · bug · The stuck-worker ask misreads an idle standing topic: for a standing topic whose Status is an idle hand-over with nothing runnable, it says 'looks stuck' and offers rotate (mid-wave) or leave, instead of saying 'idle, holding a lane' and offering close it out (risa rm)

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 08f83e9

- 2026-11-28 (Robert Bo Davis): From Caretook's backlog (Adm Ross), 2026-11-28: ask a471 on Caretook's prd-fixes-bug, which wasn't mid-wave; the user had to pick 'close it out', an option the ask didn't give. Triage: fixes-bug (wrong behaviour). Goes with RISA-1040 (self-recovery-3: the dispatcher closes idle standing topics).

### RISA-1125 · bug · A session opened on an older release than the one installed and pinned: Caretook's prd-fixes-bug was launched by v0.2.4's loops/session.sh while v0.2.5 was installed and pinned in Caretook

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 76f39e2

- 2026-11-28 (Robert Bo Davis): From Caretook's backlog (Adm Ross), 2026-11-28. Check which session.sh the dispatcher (or a restart or rotate) resolves: a path cached from an older install, or a dispatcher still running the old release. Triage: fixes-bug.

### RISA-1130 · bug · The orchestrator prompt (loops/prompts/orchestrator.sh) cites the handbook's _Docs at landing_, but loops/docs/orchestrator.md has no such heading

- status: live
- prd: fixes-nit
- owner: prd/fixes-nit
- commit: 0f7630a

- 2026-11-28 (prd/fixes-perf): Seen 2026-11-28 by fixes-perf slice 4 (RISA-1114). loops/docs is usage-aware-drain's hot file.

### RISA-1131 · bug · The hand-off doesn't tell me which session took over

- status: triaged
- prd: fixes-ui
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): From the inbox (inbox key 5c22aada4737)

### RISA-1139 · bug · The messenger has no route between sessions of the same project (inbox to backlog): 'risa message <own project>' is refused, so once they're on different accounts they can't reach each other at all

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 400cfcf

- 2026-11-28 (Robert Bo Davis): 2026-11-28: after the switch to the work account the inbox session (work) couldn't find the backlog session (personal); SendMessage across accounts fails too.

### RISA-1144 · change · The hotfix prompt (loops/prompts/hotfix.sh) still says 'ci run <tier> --wait in the background' per command; fold it into the one-wait rule as RISA-1117 did for the orchestrator and slice prompts (its test pins the text)

- status: live
- prd: fixes-perf
- owner: prd/fixes-perf
- commit: 97947d3

- 2026-11-28 (prd/fixes-perf): fixes-perf slice 8 hand-off, 2026-11-28.

### RISA-1149 · feature · Private research storage in the inbox store: research and discussion notes kept as files in the private inbox repo (backlog/inbox-store.mjs), never in a project's repo; e.g. risa research <topic> [list|show|edit], readable by any project's sessions on any machine and named in hand-over briefs

- status: ready
- prd: research-store
- owner: prd/research-store
- commit: f9ea3f1

- 2026-11-28 (Robert Bo Davis): 2026-11-28, on the user's word: 'Add a task for private research storage', after the fleet-prioritization notes were written by hand to .loops/research/fleet-prioritization.md
- 2026-11-28 (Robert Bo Davis): 2026-11-28, the user: 'They can live in the private inbox repo' (replaces the .loops/research/ idea)
- 2026-11-28 (Robert Bo Davis): 2026-11-28: moved out of fixes-tooling to its own topic research-store (a new command, a small PRD rather than a fix; Capt Terrell's advice)

### RISA-1150 · bug · project-check's prompt golden for the inbox case depends on the machine: it renders the inbox prompt from ~/.risa (the inbox store clone and the machine config), so a golden written on a machine lists the store's projects, while CI (no ~/.risa) renders 'inbox (exit 1) ... no inbox store: no repo in the machine config has an inbox group' and fails (Caretook prompt-golden.txt:667). Repro: env -i HOME=<empty dir> node node_modules/risa/loops/project-check.mjs. Fix: render it against a fixture store and machine config, or leave the inbox case out of the golden

- status: live
- prd: fixes-bug-urgent
- owner: prd/fixes-bug-urgent
- commit: 9dac0cf

- 2026-11-28 (Robert Bo Davis): 2026-11-28, from Caretook (m9), urgent: blocks every Caretook landing (their B-1101) on v0.2.7; they want word when it's tagged

### RISA-1151 · bug · RISA_CLAUDE_CONFIG_DIR naming ~/.claude still exports CLAUDE_CONFIG_DIR=~/.claude (the env override skips accountKey's default-folder case that the machine-config pin now takes, RISA-1137)

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 5b70e6b

- 2026-11-28 (prd/usage-aware-drain): Found by usage-aware-drain slice 7: loops/host.mjs claudeConfigDir's RISA_CLAUDE_CONFIG_DIR branch.

### RISA-1156 · bug · A trunk brake notice is withdrawn when its test is quarantined and skipped: clearsBrakeNotice (ci/blame.mjs ranAndPassed) treats a quarantineList entry with no quarantined result as a pass; require an explicit passing result for listed tests, as splitFailures does

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 5b70e6b

- 2026-11-29 (prd/fixes-bug): From Codex on PR #75 (fixes-bug wave 12, ci/blame.mjs:315, thread PRRT_kwDOV9ctaM69LIza). Verified: ci/verdict.fixtures/dev-quarantined-skipped.json has quarantined [] and quarantineList naming scripts/loops/a.test.mjs: one, so a notice on that test clears though it never ran.
- 2026-11-29 (prd/fixes-bug): Slice 40: a verdict with no quarantineList still clears a test's notice (splitFailures treats that as unable to prove a pass); left as is.

### RISA-1157 · bug · ci status skips the brake-notice sweep for a cached trunk verdict, so a sweep that failed on its first read (backlog or board unreadable) is never retried: ci/ci-status.mjs caches the verdict before clearFixedNotices; track the sweep apart from the verdict cache

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 5b70e6b

- 2026-11-29 (prd/fixes-bug): From Codex on PR #75 (fixes-bug wave 12, ci/ci-status.mjs:71, thread PRRT_kwDOV9ctaM69LIzd). Verified: the sweep runs only inside if (!v ...), after cache.write. A later ci blame or ci run on the trunk still clears it.

### RISA-1158 · bug · ship's rerun of a cancelled release base (RISA-1145, release/ship.mjs:238) asks for tier "full", which Risa's risa-tiers.json doesn't define (its only tier is unit), so risa ship crashes: 'Error: unknown tier "full" (unit)' at ci/tier-data.mjs ciRefName. Use the config's highest tier, not a literal

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: ea9e51a

- 2026-11-29 (Robert Bo Davis): 2026-11-29: hit on v0.2.8 (report a133); worked around by pushing the base to ci/unit/release-v0.2.8
- 2026-11-29 (Robert Bo Davis): Moved from fixes-tooling 2026-11-29 by the backlog session: it touches release/ship, fixes-bug's hot file while it works RISA-1103; fixes-tooling's lane closes.

### RISA-1159 · plan · Fleet asks through the store: any project's ask answered from any backlog session on any machine, applied by the project's home dispatcher

- status: live
- prd: central-backlog
- owner: prd/central-backlog
- commit: 8ba45a5

- 2026-11-29 (plan/central-backlog): Step 4 of the fleet-prioritization build order (the user, 2026-11-29), cut from central-backlog's replan (plans/central-backlog-prd.md, Out of scope). The digest already carries each project's open asks; this adds the answer path through the store (applied by the home dispatcher) and stops keeping a backlog session open per project.
- 2026-11-29 (plan/central-backlog): Second replan 2026-11-29 (the user): the answer path moved into central-backlog (slice 4, plans/central-backlog-plan.md). Its other half, backlog sessions opened only on demand, is RISA-1169 in central-backlog-2.

### RISA-1160 · plan · Fleet HARD calls go to Fable: the front door escalates on checkable triggers instead of asking the user

- status: triaged
- prd: central-backlog-3
- owner:
- commit:

- 2026-11-29 (plan/central-backlog): Step 5 of the fleet-prioritization build order (the user, 2026-11-29), cut from central-backlog's replan. Triggers: two charters conflict and the ledger doesn't settle it; a call would stop a running lane; a skeptic sent a call back twice. Until this lands the front door asks the user. Fable's rows carry source fable and list under Decided for you.

### RISA-1161 · bug · The pin skips the main checkout's config for a worktree with none: pinTarget (loops/pin.mjs pinnedConfig) reads only the cwd checkout's config, while machine.mjs configFor falls back to the main checkout's, so such a worktree runs the linked release, not its pin, and misses the refusal

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 6c62a8e

- 2026-11-29 (prd/risa-next-5): Codex on PR #78 (risa-next-5), thread PRRT_kwDOV9ctaM69LXwD: use configFor's main-checkout fallback in pinnedConfig

### RISA-1162 · bug · risa install accepts a fresh clone without checking it is the tag: git clone --branch v<x> picks a same-named branch over the tag, so a source with a branch v<x> installs that branch's commit; verify HEAD against refs/tags/v<x>^{} after the clone, as the reuse path does (loops/install.mjs)

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 6c62a8e

- 2026-11-29 (prd/risa-next-5): Codex on PR #78 (risa-next-5), thread PRRT_kwDOV9ctaM69LXwG

### RISA-1163 · bug · Run from a release in a project the machine config doesn't list, the loader takes the project's config (risa-next-5 slice 1) but lib.sh find_repo still sets main and .loops to the release folder, so risa plan and other main-operating commands act on the release checkout with the project's settings; align find_repo's repo choice with configPath's (or refuse such commands until the project is listed)

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: d737d2a

- 2026-11-29 (prd/risa-next-5): Codex on PR #78 (risa-next-5), thread PRRT_kwDOV9ctaM69LXwJ; loops/config.mjs:434 configPath vs loops/lib.sh find_repo

### RISA-1164 · chore · The dispatcher's two 'needs iTerm2' refusals (loops/dispatch.mjs), the recover prompt's 'an iTerm2 tab' (loops/prompts/recover.sh) and the 'macOS notification' wording in loops/prd.sh's help and dispatch.mjs's header name only macOS: name tmux and notify-send too, once risa-next-5-2 lands (after self-recovery-3, whose hot files these are)

- status: live
- prd: fixes-nit
- owner: prd/fixes-nit
- commit: f156314

- 2026-11-29 (plan/risa-next-5-2): Filed by plan/risa-next-5-2 (2026-11-29): wording left out of risa-next-5-2 to keep off self-recovery-3's hot files (PRD Decisions).
- 2026-11-29 (prd/risa-next-5-2): Also: loops/prd.sh's autostart help (line ~105) and loops/watchdog.mjs's header say 'the LaunchAgent' only; name the systemd units too (seen by risa-next-5-2 slice 3).

### RISA-1165 · bug · risa ship cuts a release branch: release/vX.Y.Z from main, the version bump committed there, CI on that fixed commit, the tag on the same commit, the bump merged back to main; main keeps moving

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 5400ecc

- 2026-11-29 (Robert Bo Davis): From the user 2026-11-29: ship keeps chasing main's moving tip (v0.3.0 took three CI runs while sessions landed docs commits). The user chose the release-branch flow (release/vX.Y.Z, CI on it, tag that commit, merge the bump back) over an rc tag or accepting green CI behind Markdown-only commits. Reverses the 2026-11-28 decline of a release-branch policy. AGENTS.md's branch list (prd/ slice/ plan/ hotfix/) gains release/. In fixes-bug with RISA-1158 and RISA-1103, which own release/ship.

### RISA-1166 · bug · The pick's spent-row rule (dispatch-pick.mjs spentRow) counts only triaged items as waiting, so a planned topic whose worktree was removed with its items claimed (in-progress) reads spent and is never restarted, and its reason tells the user to mark it done

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: c48f908

- 2026-11-29 (prd/self-recovery-3): Codex on PR #80 (self-recovery-3), thread PRRT_kwDOV9ctaM69Lqvm, loops/dispatch-pick.mjs:139: count unfinished (in-progress) items too, or verified landing facts

### RISA-1167 · bug · rm.sh --replan removes the worktree and session record before its tail merge, and a failed merge only prints, so rotate's replan close ends the orchestrator with the latest Status not on the trunk

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 283cf6a

- 2026-11-29 (prd/self-recovery-3): Codex on PR #80 (self-recovery-3), thread PRRT_kwDOV9ctaM69Lqvo, loops/rm.sh:254: merge before the teardown and exit non-zero on failure, so rotate keeps the session

### RISA-1168 · bug · rotate.sh logs an opened rotate event before the hand-off is confirmed, so an opener failure or a --self timeout leaves 'opened' in the run log and the land-idle backstop skips that landing for good

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 156ca2e

- 2026-11-29 (prd/self-recovery-3): Codex on PR #80 (self-recovery-3), thread PRRT_kwDOV9ctaM69Lqvt, loops/rotate.sh:299: log a failed hand-off as its own outcome (or only after the hand-off starts), and have gatherLandIdle ignore it

### RISA-1169 · plan · Project backlog sessions opened only on demand, not kept open: with the brief, answers and ranks in the store, a project's backlog session starts when the user or a message needs it

- status: triaged
- prd: central-backlog-2
- owner:
- commit:

- 2026-11-29 (plan/central-backlog): Cut from RISA-1159 by central-backlog's second replan (the user, 2026-11-29): the answer path moved into central-backlog, this half stays. Plan with RISA-1123 (one inbox session). Hard condition, the user 2026-11-29: 'Whatever I speak to needs to be able to open agents, read files, or run commands on any system in the fleet quickly. This cross machine comms has solved that.' A message to a machine must wake a session there that can open agents, read files and run commands; losing that reach is not acceptable. Overlaps self-recovery-4 (cold sessions), which stays after central-backlog.

### RISA-1170 · plan · An account lane budget in code: one budget shared across the projects on one account, so a rank is a share of it and no session re-tunes per-project lane caps by hand

- status: triaged
- prd: central-backlog-2
- owner:
- commit:

- 2026-11-29 (plan/central-backlog): From the clean-room critique (2026-11-29). Out of scope for central-backlog on the user's word 2026-11-29: a later item for central-backlog-2 or -3. May need one dispatcher per machine. Until then a session sets lanes per project by judgment (plans/central-backlog-prd.md, Out of scope).

### RISA-1171 · bug · Load flakes in the full pnpm test at load ~20: loops/ask.test.mjs 'files a question' (osascript.args ENOENT) and loops/recover-unattended.test.mjs 'a failed reopen keeps the intent' (34s timeout); each failed once and both pass rerun alone

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 40b67e5

- 2026-11-29 (prd/fixes-perf): Seen 2026-11-29 on prd/fixes-perf 97947d3 (wave 3 gate, tooling-only diff touching neither file); the first run's single failure was not captured, the rerun showed these two; both green alone.
- 2026-11-29 (prd/fixes-nit): Seen again by fixes-nit wave 3, 2026-11-29 (load ~23-29): ask.test.mjs 'files a question' and recover-unattended 'a failed reopen keeps the intent' failed in the full check, with loops/recover-down.test.mjs 'recover clears the stale lock, reopens it in a background tab' (47s); all 64 pass rerun alone.
- 2026-11-29 (prd/central-backlog): central-backlog wave 4 pnpm test at load ~28 (2026-11-29): ask.test 'files a question', recover-unattended 'a failed reopen keeps the intent' and recover-down 'recover clears the stale lock' each failed once; all three files pass rerun alone (64/64).
- 2026-11-29 (slice/fixes-tooling/74): Slice 74 (81b922e): the ask test polls for the stub's file (vi.waitFor, scaledWait 5 s); the two recover tests take scaledWait(2x base) limits. Open: host.mjs notify() bounds osascript at a fixed 5 s, not settable from the CLI, so a stub slower than that is killed and never writes.
- 2026-11-29 (prd/central-backlog): central-backlog wave 5, 2026-11-29: pnpm test on a7a61af at load ~70: 13 failures in land-unsynced, land, recover-down, recover-unattended, rotate-into, stack, host, tidy-cli; none in the diff's files

### RISA-1172 · bug · tmux tabs target the session by prefix: with no 'risa' session but a 'risa-x' one, has-session and new-window go into risa-x; target '=<session>' for an exact match (loops/host.mjs)

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: a862813

- 2026-11-29 (prd/risa-next-5-2): from risa-next-5-2 slice 1's hand-off

### RISA-1173 · bug · loops/backlog-lock.test.mjs 'with_backlog_lock over a stale lock: two waiters, exactly one takes it' fails in CI on main too

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 40b67e5

- 2026-11-29 (prd/fixes-bug): Failed on prd/fixes-bug 27dff758 (run 46239189440) and on main b1223f85 in blame's narrowed run 46239718399, so it is main's, not fixes-bug's: a flake or a race in the stale-lock takeover (RISA-989/RISA-367). Found by prd-fixes-bug, 2026-11-29.

### RISA-1174 · bug · The planner prompt (loops/prompts/plan.sh) cites handbook sections that don't exist: _Decisions_ (planner.md has 'The Decisions table'), _Landing a plan branch_ (no heading), _What to ask_ (only in Risa's docs/planner.md, not the generic planner doc)

- status: live
- prd: fixes-nit
- owner: prd/fixes-nit
- commit: 80c107b

- 2026-11-29 (prd/fixes-nit): Seen by fixes-nit slice 9 (RISA-1130), 2026-11-29: after the fix, add "plan.sh": "planner" to loops/doc-sections.test.mjs's HANDBOOK map.

### RISA-1175 · bug · loops/land-unsynced.test.mjs and loops/recover-down-stuck.test.mjs fail under a loaded full pnpm test, pass alone

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 40b67e5

- 2026-11-29 (prd/central-backlog): Seen 2026-11-29 on prd/central-backlog 77f6fd1: full run 1 had recover-down-stuck 'stops nothing else, keeps the record and says how to retry' failing (9 failed in 7 files), run 2 land-unsynced 'counts only the commits that are drift' (1 failed); both files 45/45 green alone, twice. Load from other PRDs' checks.
- 2026-11-29 (prd/fixes-tooling): Slice 76 (079604f): still at risk under a load spike, land-unsynced 'lands over drift on other files' (~15 s) and 'records the landing's end' (~12.6 s) against the 20 s limit fixed at file collection; only cheaper tests or a test-limits.mjs change would help.

### RISA-1176 · bug · A plan slice's Check field of the form 'none (…)' is run as a shell command by check-hook.sh's eval (syntax error near 'Markdown'), failing risa check --quick for a Markdown-only slice; 'none …' should mean no check command

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 40b67e5

- 2026-11-29 (prd/risa-next-5-2): Seen in risa-next-5-2 slice 3 (2026-11-29): Check: none (Markdown only: pnpm format:check, …) made risa check exit 2 at the unit step.

### RISA-1177 · bug · Fleet tests (loops/fleet.test.mjs, fleet-brief.test.mjs, fleet-asks.test.mjs) fail on CI Linux and pass on macOS: main red since 7029fa46

- status: live
- prd: central-backlog
- owner:
- commit: 13a37f9

- 2026-11-29 (Robert Bo Davis): Reported by prd-fixes-bug 2026-11-29: last green b1223f85, first red 7029fa46. Blocks other topics' landings (fixes-bug wave 17, RISA-1172). Owner: central-backlog's orchestrator, already told.

### RISA-1178 · bug · Inbox hand-off with risa rotate --self: the fresh session didn't take over (from Caretook B-1045)

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: bc309de

- 2026-11-29 (slice/fixes-bug/56): Cause: outside any repo (the inbox's own dir) lib.sh find_repo took the tool's own folder for the project; from a release that is a git clone with a config, so rotate --self printed/opened 'cd <release> && rotate-into.sh inbox <pid>' and rotate-into refused there (no inbox record) into the release's sessions dir, unread. Fix (slice/fixes-bug/56): find_repo lets an inherited RISA_MAIN stand in outside a repo; rotate --self refuses before the tab when the line's repo keeps records elsewhere.

### RISA-1179 · bug · risa serve and browser checks run on a stack whose applied migrations are behind the repo's, so a missing column fails a check far from its cause: check the stack's migrations before serving or browsing (from Caretook B-954)

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: bc309de

### RISA-1180 · change · CI unit shards balance by file count: widen shards.mjs's SHARD_JOB to the unit-N jobs and refresh component-durations.json from a unit run (predicted 344/288 s vs 316/316 balanced) (from Caretook B-863)

- status: dropped
- prd: fixes-perf
- owner:
- commit:

- 2026-11-29 (prd/fixes-perf): fixes-perf (Capt Shaw, 2026-11-29): its files (scripts/ci/shards.mjs, component-durations.json) exist only in Caretook; Risa has no unit shards, so no Risa slice can do it. Asked the backlog session to send it back to Caretook B-863.
- 2026-11-29 (Robert Bo Davis): Dropped 2026-11-29: shards.mjs and component-durations.json live only in Caretook; Risa has no unit-N CI jobs. Sent back to Caretook as B-863.

### RISA-1181 · bug · Tier none lands tooling changes on a local macOS pnpm test only, so Linux-only test failures reach main

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 5682317

- 2026-11-29 (prd/central-backlog): central-backlog waves 2-4 landed at tier none (local macOS pnpm test); fleet tests failed on Linux CI because Linux git won't guess an identity under a temp HOME. Main stayed red until wave 5 (13a37f9) and blocked prd-fixes-bug's gate. Proposal: tier none still runs risa ci run unit before land, or the test helper gives temp HOMEs a git identity.

### RISA-1182 · chore · loops/rotate.sh's and loops/open-session.sh's headers still say 'Without iTerm2': name tmux too, as RISA-1164 did elsewhere

- status: in-progress
- prd: fixes-nit
- owner: prd/fixes-nit
- commit:

- 2026-11-29 (prd/fixes-nit): Seen by fixes-nit slice 12 (2026-11-29); loops/rotate is hot for fixes-bug

### RISA-1183 · bug · risa recover restarts dev servers with stack_hook serve directly, skipping the migrations check that serve and browser checks run (hooks.migrationsBehind, RISA-1179): switch it to serve_stack

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 85d100b

- 2026-11-29 (prd/fixes-bug): Found by slice 57 (RISA-1179): loops/recover.sh still calls stack_hook serve; serve_stack in loops/lib.sh is the shared entry.
