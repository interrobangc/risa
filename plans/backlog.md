# Backlog tracker

Agents keep this file; you review it. **Add new things in [inbox.md](inbox.md)**, not here. Each item below came from an inbox line (or an agent), and has an id, a status, the PRD it belongs to, and notes.

**Statuses:** inbox (new, not triaged) → triaged (a PRD proposed: check it) → in-progress (claimed) → ready (done in its PRD branch) → landed (in `main`), or dropped.

## PRDs

The PRD registry: **row order is the priority**. Edit it only with `risa backlog prd` (`add`, `set`, `move`); `risa backlog prd list` shows each topic's state.

`Flags`: `hold` (waits on the user), `done`, `standing` (never finishes; runs while it has waiting items), `alone` (nothing else runs beside it). `After`: the topics it comes after. `Hot files`: repo path prefixes it shares.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| `self-recovery-4` | — | `central-backlog` | `loops/headless`, `loops/session.sh`, `loops/heartbeat.mjs`, `loops/context.mjs`, `loops/usage.mjs`, `loops/open-session`, `loops/end-session.sh`, `loops/rotate-into.sh`, `loops/machine.mjs`, `loops/dispatch.mjs`, `loops/ask.mjs`, `loops/asks.mjs` | Headless sessions and machinery-owned jobs (RISA-438, RISA-912, RISA-913), cut from self-recovery-3; planned from its headless spike's findings |
| `asks-relay` | — | `self-recovery-4` | `loops/ask`, `loops/heartbeat`, `loops/context.mjs`, `loops/context-settings.json`, `loops/host.mjs`, `loops/dispatch.mjs`, `loops/asks-relay-tick.test.mjs`, `loops/prd.sh`, `loops/prompts/backlog.sh`, `loops/prompts/shared.sh`, `loops/prompts/plan.sh`, `loops/prompts/orchestrator.sh`, `loops/prompt.test.mjs`, `loops/sample-project/prompt-golden.txt`, `loops/docs/planner.md`, `loops/docs/hotfix.md`, `docs/planner.md` | The backlog session as go-between for every agent's questions, and asks queue hygiene (RISA-467, RISA-429). Cut from inbox-agent by its planner (plans/inbox-agent-prd.md, Follow-on topic). Held 2026-11-24 to save credits; released 2026-11-28 by the user. |
| `ci-churn` | — | — | `ci/tier-data.mjs`, `loops/time-gate.mjs`, `ci/gate.mjs`, `ci/ci-gate.mjs`, `ci/ci-runs.mjs`, `ci/write-verdict.mjs`, `loops/cost.mjs` | Cut CI runs: coordinated landings, tests by layer, verdicts carried over dev syncs, time gates from config |
| `risa-next-3` | done | — | `backlog/backlog.mjs`, `backlog/projects`, `backlog/priorities`, `loops/prompts/backlog.sh`, `loops/sample-project/prompt-golden.txt`, `loops/prompt-render.mjs`, `loops/bye.mjs`, `loops/dev-brought.mjs`, `.prettierignore`, `README.md` | Superseded 2026-11-28 on the user's word: RISA-794 rescoped to central-backlog; this plan is that planner's design input. Kept held; nothing waits here. |
| `fixes-bug-urgent` | standing | — | — | Urgent fixes in Risa's repo (wrong behaviour, tooling included) that go before other work: a broken release, a dead dispatcher, lost data. Risa-only triage rule (docs/backlog.md), the user 2026-11-28. |
| `fixes-test` | standing | — | — | Test fixes: flakes, the test harness, timeouts under load, ranked apart from other fixes. Risa-only triage rule (docs/backlog.md), the user 2026-11-28. |
| `fixes-tooling` | standing | — | — | Retiring in Risa's repo (the user 2026-11-28): no new items; tooling fixes go to fixes-bug by urgency, test fixes to fixes-test. Closes once its running wave (RISA-1026) lands. Caretook keeps its own fixes-tooling. |
| `fixes-perf` | standing | — | — | Standing fixes topic for speed and load (plans/fixes-rules.md); added 2026-11-28 on the user's word so its items get a lane. |
| `central-backlog` | done | `self-recovery-3` | `loops/fleet`, `loops/dispatch.mjs`, `backlog/inbox-store.mjs`, `loops/prd.sh`, `loops/prompts/backlog.sh`, `loops/docs/backlog.md`, `loops/docs/machinery.md`, `loops/docs/inbox.md` | Replanned 2026-11-29 to the fleet-prioritization shape (plans/central-backlog-prd.md, skeptic s50 go): each home dispatcher writes a digest to the store, risa fleet shows every project, ranks and the user's preference ledger live in the store and are written only from the front door, dispatchers apply ranks as an overlay on the pick. Six slices, steps 1 to 3; steps 4 and 5 are central-backlog-2 and -3. Still on hold from the old design's send-backs: the backlog session lifts it (flags-=hold). |
| `central-backlog-2` | done | `central-backlog` | `loops/on-demand`, `loops/keep-alive`, `loops/dispatch.mjs`, `loops/dispatch-keep-alive.test.mjs`, `loops/dispatch-wake`, `loops/fleet-budget`, `loops/fleet.mjs`, `loops/fleet-overlay.test.mjs`, `loops/bye.mjs`, `loops/prompts/orchestrator.sh`, `loops/sample-project/prompt-golden.txt`, `loops/docs/machinery.md`, `loops/docs/backlog.md` | Step 4 of the fleet build order: asks through the store, answered from the front door; project backlog sessions on demand. Cut from central-backlog's replan (2026-11-29). |
| `central-backlog-3` | done | `central-backlog-2` | `loops/skeptics.mjs`, `loops/skeptic.mjs`, `loops/prd.sh`, `loops/prompt.sh`, `loops/fleet.mjs`, `loops/fleet-hard.test.mjs`, `loops/ask.mjs`, `loops/asks.mjs`, `loops/fleet-prompt.test.mjs`, `loops/docs/inbox.md` | Step 5 of the fleet build order: Fable takes the HARD calls on checkable triggers. Cut from central-backlog's replan (2026-11-29). |
| `risa-next-3-2` | done | `central-backlog` | `loops/cross`, `loops/slice-fields.mjs`, `loops/new.sh`, `loops/prompts/slice.sh`, `loops/land.sh`, `loops/rm.sh` | — |
| `fixes-bug` | standing | — | — | Fixes in Risa's repo at normal urgency (wrong behaviour or data, tooling included; plans/fixes-rules.md). Urgent ones go to fixes-bug-urgent, those that can wait to fixes-bug-later (the user 2026-11-28). |
| `staging-ship` | hold | — | `loops/review.sh`, `loops/codex-review`, `loops/prd.sh`, `loops/land.sh`, `loops/lib.sh`, `loops/prompt.sh`, `loops/dispatch`, `loops/ask`, `ci/candidate`, `ci/promote` | Held to be rethought (the user, 2026-11-28): written for Caretook's dev and staging branches, which Risa doesn't have (main is the only trunk). Items RISA-404, RISA-430, RISA-436, RISA-584; RISA-241 moved to fixes-bug. Cut from orchestration-3. |
| `self-recovery-3` | done | — | `backlog/registry`, `loops/prompts/plan.sh`, `loops/sample-project/prompt-golden.txt`, `loops/rotate`, `loops/rm.sh`, `loops/new.sh`, `loops/run-log`, `loops/dispatch`, `loops/land-idle`, `loops/finish` | Replan state (RISA-998), the land-idle backstop (RISA-1040) and a background-session spike for self-recovery-4 |
| `self-recovery-5` | — | `self-recovery-4` | — | — |
| `risa-next-5` | done | — | `loops/config`, `loops/setup`, `loops/install`, `loops/pin`, `bin/risa`, `loops/docs/project-config.md`, `README.md`, `LICENSE`, `CHANGELOG.md`, `package.json` | — |
| `risa-next-5-2` | done | `risa-next-5` | `loops/host`, `loops/open-session.sh`, `loops/ask.mjs`, `loops/autostart`, `README.md`, `CHANGELOG.md` | — |
| `fixes-nit` | standing | — | — | Standing fixes topic for small tidies users won't notice (plans/fixes-rules.md); added 2026-11-28 on the user's word so its items get a lane. |
| `fixes-bug-later` | standing | — | — | Fixes in Risa's repo that can wait: real but rare or cosmetic-adjacent, below the planned topics. Risa-only triage rule (docs/backlog.md), the user 2026-11-28. |
| `queue-tender` | — | `asks-relay` | — | — |
| `research-store` | done | — | `backlog/inbox-store`, `loops/research`, `bin/risa`, `loops/prompts/backlog.sh`, `loops/sample-project/prompt-golden.txt`, `loops/docs/inbox.md`, `CHANGELOG.md` | — |
| `fixes-ui` | standing | — | — | — |
| `asks-relay-2` | — | `asks-relay` | — | — |
| `ci-churn-2` | — | `ci-churn` | — | — |

## Summary

<!-- Generated by `risa backlog` on every write: don't edit this table by hand. -->

| Id | Type | Status | PRD | Owner | Title |
| -- | ---- | ------ | --- | ----- | ----- |
| RISA-404 | feature | triaged | staging-ship |  | One command to ship dev to staging: push dev, open the dev into staging PR, wait for Codex's review, triage its findings into the backlog (verified against the code, duplicates noted on the existing item), merge the PR when nothing is a blocker, and notify the user only when something is |
| RISA-429 | change | triaged | asks-relay-2 |  | Asks queue hygiene: reports that go stale are re-checked or expire, answered asks are archived, and an ask whose session has died still reaches the user |
| RISA-430 | feature | triaged | staging-ship |  | Codex findings on a PRD pull request become backlog items by tool: verified against the code, duplicates noted on the existing item, as B-404 does for the staging PR |
| RISA-436 | feature | triaged | staging-ship |  | A to-test report for a staging ship, like the landing reports of B-410 |
| RISA-438 | plan | ready | self-recovery-4 | prd/self-recovery-4 | Headless orchestrator sessions: runs that need no terminal tab, so a helper cannot outlive or die with its window |
| RISA-459 | chore | dropped | fixes-bug-later |  | Backlog: 151 items read 'live' because the dev-into-staging-into-main release merge (cc3e1d8b, B-33) put their commits on origin/main, though production hasn't launched; give live a real meaning (a production marker such as a tag or a recorded deploy) or show main as staging until launch |
| RISA-467 | feature | triaged | asks-relay |  | The backlog session is the go-between for every agent's questions: agents file to the asks queue and wait, the backlog session ranks them by how soon an answer blocks real work, asks the user itself and decides which ones ping the phone |
| RISA-584 | chore | triaged | staging-ship |  | Backlog prompt: "deploy staging" trigger that promotes dev and notifies my phone |
| RISA-722 | bug | live | fixes-bug | prd/fixes-bug | A release run after a recorded override replaces the override's release-gate status, so a failing run blocks main again |
| RISA-780 | change | dropped | fixes-tooling |  | CI warns when a branch's quarantine or brake list trails dev's (follow-up of B-771 sync brings dev's CI lists) |
| RISA-820 | feature | live | risa-next-3-2 | prd/risa-next-3-2 | Risa: cross-repo topics: a Risa topic can change a configured subproject's code (Caretook), each side passing its own repo's checks |
| RISA-912 | plan | triaged | self-recovery-5 |  | Slices as their own headless sessions: started by a prd command, hand-offs to a file the orchestrator watches, so a slice survives an orchestrator rotation and can rotate or resume mid-slice itself |
| RISA-913 | plan | triaged | self-recovery-5 |  | Any role's long work runs as a job the machinery owns, so a hand-off never interrupts it: commands (check, land, CI waits, deploys, dev servers), watchers with a follow-up action (durable triggers the dispatcher fires), side-work subagents (headless sessions); each writes a result file, the hand-off records job ids, and the next session re-attaches instead of rerunning or re-arming |
| RISA-968 | feature | in-progress | ci-churn | prd/ci-churn | Time gates read their limits and fallbacks from the project's config (Risa's side of Caretook's B-837 and B-859; Caretook keeps its limit values, tiers and quick-check target as config) |
| RISA-1036 | plan | triaged | queue-tender |  | A queue-tender role: a session whose only job is keeping the lanes moving (nudging stalled orchestrators, closing idle topics, restarting the dispatcher, reordering by the user's priorities), acting on its own and asking the user only when an action risks major work, data or something critical; today the backlog session does this between other work |
| RISA-1118 | feature | triaged | ci-churn-2 |  | Coordinated landings: PRDs land into main in batches by window, so each running PRD rebases and re-runs its suite once per batch instead of after every landing |
| RISA-1119 | feature | triaged | ci-churn-2 |  | Tests by layer: a slice runs only the tests related to its change, the full suite runs once at PRD landing, and known flakes are quarantined so they don't buy a full rerun |
| RISA-1123 | plan | live | central-backlog-2 | prd/central-backlog-2 | One inbox session for every project on its machine |
| RISA-1131 | bug | live | fixes-ui | prd/fixes-ui | The hand-off doesn't tell me which session took over |
| RISA-1160 | plan | live | central-backlog-3 | prd/central-backlog-3 | Fleet HARD calls go to Fable: the front door escalates on checkable triggers instead of asking the user |
| RISA-1169 | plan | live | central-backlog-2 | prd/central-backlog-2 | Project backlog sessions opened only on demand, not kept open: with the brief, answers and ranks in the store, a project's backlog session starts when the user or a message needs it |
| RISA-1170 | plan | live | central-backlog-2 | prd/central-backlog-2 | An account lane budget in code: one budget shared across the projects on one account, so a rank is a share of it and no session re-tunes per-project lane caps by hand |
| RISA-1184 | bug | live | fixes-bug | prd/fixes-bug | A subproject slice's prompt names the home topic as commit scope and runs plain risa backlog note, which from the side's worktree finds the side's backlog, not the home's |
| RISA-1185 | chore | live | fixes-nit | prd/fixes-nit | cross.mjs names prints the side's trunk (trunk=), so rm.sh stops reading it through config.mjs get |
| RISA-1186 | bug | live | fixes-bug | prd/fixes-bug | risa open hotfix-<name> after risa hotfix --open from a backlog session exits at once: the saved conversation is a fork of the backlog session's, so claude --continue finds none; resume by the recorded session id instead (from Caretook) |
| RISA-1187 | bug | live | fixes-bug | prd/fixes-bug | A session started from inside a Claude session (session.sh) inherits CLAUDE_CODE_CHILD_SESSION and CLAUDE_CODE_SESSION_ID, so its conversation is saved as the parent's child and --continue can't find it; prd and plan sessions opened that way have no recorded id to resume by |
| RISA-1188 | bug | live | fixes-tooling | prd/fixes-tooling | risa ci blame's narrowed run commits an unformatted .ci-narrowed.json, so the run stops at prettier --check and never reaches the tests; blame then reads every failure as unknown |
| RISA-1189 | bug | live | fixes-tooling | prd/fixes-tooling | Main's CI no longer cancels a landing's run: each commit on main is its own concurrency group, so the backlog commits that follow a landing don't cancel it (48 of 60 main runs were cancelled) |
| RISA-1190 | change | in-progress | ci-churn | prd/ci-churn | Dev-sync rechecks: when a sync shares no file with the branch and dev's tip has a green verdict at that tier, carry the pre-sync verdict (blame dev's tip on a later failure), or recheck once per landing after the last sync (Caretook: 31% of prd/ runs, ~620 CI min in 2.5 days) |
| RISA-1191 | bug | triaged | self-recovery-4 |  | risa context CLI says 'isn't in a session' in a headless session's shell (RISA_SESSION_PID empty) |
| RISA-1192 | bug | triaged | fixes-bug |  | The fleet digest drops report text: risa fleet and risa fleet brief show caretook's ~240 reports… |
| RISA-1193 | bug | triaged | fixes-tooling |  | Idle standing lanes hold slots: the fixes minimum is only a preference (dispatch-pick.mjs:311 falls… |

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
- prd: asks-relay-2
- owner:
- commit:

- 2026-11-21 (Robert Bo Davis): Filed from the backlog session 2026-11-21 after a gap review of the upcoming orchestration runs; the user chose to file it. Report a3 still says the fixes topics are on hold though the registry disagrees; asks.mjs has --done but no expiry or archive; a push needs a live session (a push service was out of scope for orchestration-2).
- 2026-11-21 (plan/orchestration-3): Moved out of orchestration-3 by its planner (2026-11-21) to keep that PRD at six slices: orchestration-3 is the dispatcher core (B-392, B-426, B-427, B-428, B-439). The grouping and the row order of the four follow-on topics are the planner's; plans/orchestration-3-prd.md, Follow-on topics.
- 2026-11-21 (plan/inbox-agent): Moved out of inbox-agent by its planner (2026-11-21) to keep that PRD at six slices; the new topic asks-relay sits in the row after it. Planner's sketch for the next planner, none of it decided: (1) pnpm prd ask gains how blocking the question is (blocked now, blocked soon, not blocking), stated by the asker; (2) a pure ranking of open asks from the session records, worktrees and registry (is the asker live and waiting, does it hold a slot, is a topic queued behind it), shown by pnpm prd asks; (3) each ask records when it was relayed and when the phone was pushed, and the backlog session marks itself live and the user active, so a push goes out only for a blocked-now question the user hasn't seen; (4) the fallback with no go-between live: after some minutes the waiting command tells its asker to push for itself, and the dispatcher's helper pushes for an asker that has died; (5) every prompt but the backlog and inbox sessions files and waits instead of asking in its tab; (6) hygiene: reports expire after a few days and the go-between re-checks an old one against pnpm prd status before showing it, answered and dismissed asks move to an archive folder after a day with ids never reused and still found by id (the dispatcher reads answers by id), a reopened session lists its topic's answered asks. The two questions B-467's note names for its planner (the fallback, and a question already settled by preferences) are still open: both look cheap to change, so the handbook's list says decide them.
- 2026-11-27 (the Risa move, B-543): Was B-429 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-29 (plan/asks-relay): Replan of asks-relay (2026-11-29): its expiry and archive move to the follow-on topic asks-relay-2 (skeptic s60: they land apart from the relay, and applying them to asks already filed changes existing data, a question its planner puts to the user). Its dead-asker need is built by asks-relay slice 4. plans/asks-relay-prd.md, Decisions.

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

- status: ready
- prd: self-recovery-4
- owner: prd/self-recovery-4
- commit: c9d8a68

- 2026-11-21 (Robert Bo Davis): Filed from the backlog session 2026-11-21 after a gap review of the upcoming orchestration runs; the user chose to file it. Deferred in the orchestration-2 PRD with no item; a large idea, may deserve its own topic.
- 2026-11-21 (plan/orchestration-3): Moved out of orchestration-3 by its planner (2026-11-21) to keep that PRD at six slices: orchestration-3 is the dispatcher core (B-392, B-426, B-427, B-428, B-439). The grouping and the row order of the four follow-on topics are the planner's; plans/orchestration-3-prd.md, Follow-on topics.
- 2026-11-22 (plan/self-recovery): Moved to self-recovery-2 by the self-recovery planner to keep that PRD at six slices. A headless session has no status line, so it needs another source for the usage reading.
- 2026-11-27 (the Risa move, B-543): Was B-438 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-27 (plan/self-recovery-2): Moved to self-recovery-3 by the self-recovery-2 planner (2026-11-27) to keep that PRD at six slices; spike Claude Code's background sessions first (plans/self-recovery-2-prd.md, Notes).
- 2026-11-28 (Robert Bo Davis): Moved to self-recovery-4 on the user's word (2026-11-28): self-recovery-3 covers RISA-998, RISA-1040 and a spike of Claude Code background sessions; this topic is planned from the spike's findings.
- 2026-11-29 (Robert Bo Davis): User 2026-11-29: whatever the user talks to must be able to open agents, read files and run commands on any machine in the fleet quickly; cold sessions must keep that reach (a message to a machine wakes a session there).
- 2026-11-29 (plan/central-backlog): For the self-recovery-4 planner (the user, 2026-11-29): 'Whatever I speak to needs to be able to open agents, read files, or run commands on any system in the fleet quickly. This cross machine comms has solved that.' If backlog sessions go cold, a message to a machine (risa message through the inbox store) has to wake a session there that can open agents, read files and run commands. Losing that reach is not acceptable. See plans/central-backlog-prd.md, Constraints and Notes.
- 2026-11-29 (plan/self-recovery-4): Planned in self-recovery-4 (2026-11-29): headless planner and orchestrator sessions, off until machine.json lists the kind; plans/self-recovery-4-prd.md. Held after two skeptic send-backs; the user chose fix, land, keep held (a169).

### RISA-459 · chore · Backlog: 151 items read 'live' because the dev-into-staging-into-main release merge (cc3e1d8b, B-33) put their commits on origin/main, though production hasn't launched; give live a real meaning (a production marker such as a tag or a recorded deploy) or show main as staging until launch

- status: dropped
- prd: fixes-bug-later
- owner:
- commit:

- 2026-11-21 (slice/fixes-nit/3): From B-380 (fixes-nit slice 3), 2026-11-21: status is derived (scripts/backlog/format.mjs derive: containing origin/main means live) and recomputed on every write, so a hand or bulk set of live items back to staging would be undone, and archived items can't be set at all. Not changed here. Option: derive live from a production tag or deploy record instead of origin/main; the status words in docs/agents/backlog.md follow.
- 2026-11-23 (Robert Bo Davis): fixes-tooling wave order (the user, 2026-11-23: keep one topic, organize waves by kind of work; replaces the plan Status list of wave 3 candidates). Order: 3 context, dispatcher, sessions; 4 known flakes by cause; 5 re-measure test flakes; 6 check flow; 7 landing, Codex, cleanup; 8 planning and prompts. This item: wave 7 (landing, Codex, cleanup). After agent-autonomy, which holds the landing scripts.
- 2026-11-27 (the Risa move, B-543): Was B-459 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-27 (prd/fixes-tooling): The user, 2026-11-27 (overriding a6, relayed by risa-c9): move to Caretook's backlog; not fixed in fixes-tooling. Caretook's repo isn't on this machine, so it was taken out of fixes-tooling here, to be filed in Caretook's backlog.
- 2026-11-29 (Robert Bo Davis): Dropped 2026-11-29: misfiled to a Risa fix lane on 2026-11-28; sent to Caretook by risa message per the user's 2026-11-27 word; Caretook reopened it as its own B-item

### RISA-467 · feature · The backlog session is the go-between for every agent's questions: agents file to the asks queue and wait, the backlog session ranks them by how soon an answer blocks real work, asks the user itself and decides which ones ping the phone

- status: triaged
- prd: asks-relay
- owner:
- commit:

- 2026-11-21 (Robert Bo Davis): User, 2026-11-21 (backlog session): the user keeps a backlog session (fable) and an inbox session (opus) running while available, and handles their context and restarts. Agreed shape: the asks queue is the transport, not a broadcast message (a broadcast misses agents started later and is lost over a restart). Prompts change so no agent pushes or asks in its own tab, by-hand 'asks first' sessions included: all file with pnpm prd ask and wait. The asker states how blocking the ask is (blocked now, blocked soon, not blocking); the backlog session checks that against pnpm prd status (is the session waiting, does it hold a slot, is a planner or topic queued behind it). On startup it reads the open questions, ranks them and asks whether the user is free to answer; it watches the queue after that. Phone push only for blocked-now asks when the user hasn't been active in the backlog session; the rest are batched into the next poll, reports as a digest with no push. It relays the question and options verbatim, records the answer with pnpm prd answer and never answers for the user. Planner to ask the user: (1) the fallback when no backlog session is live or a blocking ask goes unanswered (proposed: the ask pushes itself as today, after some minutes); (2) a question already settled by docs/agents/preferences.md or an earlier answer: one-tap confirm (proposed) or answered outright. Sits with B-425 (the inbox agent) and B-429 (asks queue hygiene). Triage: tooling feature on the asks queue and the backlog prompt, the inbox-agent topic's hot files.
- 2026-11-21 (plan/inbox-agent): Moved out of inbox-agent by its planner (2026-11-21) to keep that PRD at six slices; the new topic asks-relay sits in the row after it. Planner's sketch for the next planner, none of it decided: (1) pnpm prd ask gains how blocking the question is (blocked now, blocked soon, not blocking), stated by the asker; (2) a pure ranking of open asks from the session records, worktrees and registry (is the asker live and waiting, does it hold a slot, is a topic queued behind it), shown by pnpm prd asks; (3) each ask records when it was relayed and when the phone was pushed, and the backlog session marks itself live and the user active, so a push goes out only for a blocked-now question the user hasn't seen; (4) the fallback with no go-between live: after some minutes the waiting command tells its asker to push for itself, and the dispatcher's helper pushes for an asker that has died; (5) every prompt but the backlog and inbox sessions files and waits instead of asking in its tab; (6) hygiene: reports expire after a few days and the go-between re-checks an old one against pnpm prd status before showing it, answered and dismissed asks move to an archive folder after a day with ids never reused and still found by id (the dispatcher reads answers by id), a reopened session lists its topic's answered asks. The two questions B-467's note names for its planner (the fallback, and a question already settled by preferences) are still open: both look cheap to change, so the handbook's list says decide them.
- 2026-11-27 (the Risa move, B-543): Was B-467 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-29 (plan/asks-relay): Replanned 2026-11-29 on self-recovery-4's push fields (push, pushedAt, toPush, the dispatcher's push step); runs after self-recovery-4. plans/asks-relay-plan.md.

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

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 4a33af7

- 2026-11-23 (prd/test-gates-2): From test-gates-2 slice 6: decide whether a run should keep an OVERRIDE on the same commit.
- 2026-11-24 (prd/fixes-tooling): Proposed by the fixes-tooling orchestrator 2026-11-24. This item: wave 7 (landing, Codex, cleanup).
- 2026-11-27 (the Risa move, B-543): Was B-722 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-27 (prd/fixes-tooling): The user, 2026-11-27 (overriding a6, relayed by risa-c9): move to Caretook's backlog; not fixed in fixes-tooling. Caretook's repo isn't on this machine, so it was taken out of fixes-tooling here, to be filed in Caretook's backlog.

### RISA-780 · change · CI warns when a branch's quarantine or brake list trails dev's (follow-up of B-771 sync brings dev's CI lists)

- status: dropped
- prd: fixes-tooling
- owner:
- commit:

- 2026-11-24 (Robert Bo Davis): Left out of hotfix sync-shared (PR #162) on the user's word; filed at landing 2026-11-24
- 2026-11-27 (the Risa move, B-543): Was B-780 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-27 (prd/fixes-tooling): The user, 2026-11-27 (overriding a6, relayed by risa-c9): move to Caretook's backlog; not fixed in fixes-tooling. Caretook's repo isn't on this machine, so it was taken out of fixes-tooling here, to be filed in Caretook's backlog.
- 2026-11-29 (Robert Bo Davis): Dropped 2026-11-29: misfiled to a Risa fix lane on 2026-11-28; sent to Caretook by risa message per the user's 2026-11-27 word; Caretook reopened it as its own B-item

### RISA-820 · feature · Risa: cross-repo topics: a Risa topic can change a configured subproject's code (Caretook), each side passing its own repo's checks

- status: live
- prd: risa-next-3-2
- owner: prd/risa-next-3-2
- commit: 160dd89

- 2026-11-25 (Robert Bo Davis): User, 2026-11-25 (backlog session): a Risa topic opens a worktree in Risa and in each subproject it touches; each runs its own risa.json checks, and the topic lands only when all pass. Risa lands and releases first, then the subproject lands with its expected Risa version bumped. One direction only: a subproject topic that needs a Risa change files a Risa item. Stage 1 keeps the door open (per-repo worktree and lease names) and adds no slices.
- 2026-11-25 (Robert Bo Davis): Orchestrator check (2026-11-25): stage 1 doesn't block this; its slice 3 puts repo and .loops lookup in one lib.sh function. Still for this item's design: (1) leases sit in each repo's .loops/, so two repos each allow 2 checks and 2 browsers, and only the load gate is machine-wide; (2) topic and session names are unique per repo, not across repos.
- 2026-11-27 (the Risa move, B-543): Was B-820 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-28 (plan/risa-next-3): Cut from risa-next-3 by its planner (2026-11-28): this PRD stays small; risa-next-3 builds the cross-project gather and ranks (RISA-794) that this topic can build on.
- 2026-11-29 (plan/risa-next-3-2): Planned (plan/risa-next-3-2, 2026-11-29): five slices in two waves; PRD plans/risa-next-3-2-prd.md, plan skeptic s55 go.
- 2026-11-29 (prd/risa-next-3-2): slice 1 (cross module, Repo field) merged into prd/risa-next-3-2 at 2efbc4a

### RISA-912 · plan · Slices as their own headless sessions: started by a prd command, hand-offs to a file the orchestrator watches, so a slice survives an orchestrator rotation and can rotate or resume mid-slice itself

- status: triaged
- prd: self-recovery-5
- owner:
- commit:

- 2026-11-26 (Robert Bo Davis): 2026-11-26: the user's word. Builds on B-438 headless sessions. Cause it addresses: B-877 (subagent slices died with a mid-wave orchestrator rotation; fbcf69b2 only refuses that rotation). Also lets a slice start its own helpers (B-882 model per role). Covers the hand-off half of B-881. Touches session/open-session/dispatch: after orchestration-split-3.
- 2026-11-27 (the Risa move, B-543): Was B-912 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-27 (plan/self-recovery-2): Moved to self-recovery-3 by the self-recovery-2 planner (2026-11-27) to keep that PRD at six slices; spike Claude Code's background sessions first (plans/self-recovery-2-prd.md, Notes).
- 2026-11-28 (Robert Bo Davis): Moved to self-recovery-4 on the user's word (2026-11-28): self-recovery-3 covers RISA-998, RISA-1040 and a spike of Claude Code background sessions; this topic is planned from the spike's findings.
- 2026-11-29 (plan/central-backlog): For the self-recovery-4 planner (the user, 2026-11-29): 'Whatever I speak to needs to be able to open agents, read files, or run commands on any system in the fleet quickly. This cross machine comms has solved that.' If backlog sessions go cold, a message to a machine (risa message through the inbox store) has to wake a session there that can open agents, read files and run commands. Losing that reach is not acceptable. See plans/central-backlog-prd.md, Constraints and Notes.
- 2026-11-29 (plan/self-recovery-4): Moved to self-recovery-5 by the self-recovery-4 planner (2026-11-29) to keep that PRD at six slices; it builds on self-recovery-4's session.sh --headless (plans/self-recovery-4-prd.md, Notes).

### RISA-913 · plan · Any role's long work runs as a job the machinery owns, so a hand-off never interrupts it: commands (check, land, CI waits, deploys, dev servers), watchers with a follow-up action (durable triggers the dispatcher fires), side-work subagents (headless sessions); each writes a result file, the hand-off records job ids, and the next session re-attaches instead of rerunning or re-arming

- status: triaged
- prd: self-recovery-5
- owner:
- commit:

- 2026-11-26 (Robert Bo Davis): 2026-11-26: the user's word. Every role: orchestrator, slice, backlog, inbox, hotfix, watchers, side work at the user's request. Companion to B-912 (slices as headless sessions) and B-438. Seen: prd sessions own their pnpm prd check/land/watch commands, so a mid-run rotation cuts them off; the backlog session's staging-deploy watch survives only by the brief re-arming it. Builds on the check leases. Risa work for the work account.
- 2026-11-27 (the Risa move, B-543): Was B-913 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-27 (plan/self-recovery-2): Moved to self-recovery-3 by the self-recovery-2 planner (2026-11-27) to keep that PRD at six slices; spike Claude Code's background sessions first (plans/self-recovery-2-prd.md, Notes).
- 2026-11-28 (Robert Bo Davis): Moved to self-recovery-4 on the user's word (2026-11-28): self-recovery-3 covers RISA-998, RISA-1040 and a spike of Claude Code background sessions; this topic is planned from the spike's findings.
- 2026-11-29 (plan/central-backlog): For the self-recovery-4 planner (the user, 2026-11-29): 'Whatever I speak to needs to be able to open agents, read files, or run commands on any system in the fleet quickly. This cross machine comms has solved that.' If backlog sessions go cold, a message to a machine (risa message through the inbox store) has to wake a session there that can open agents, read files and run commands. Losing that reach is not acceptable. See plans/central-backlog-prd.md, Constraints and Notes.
- 2026-11-29 (plan/self-recovery-4): Moved to self-recovery-5 by the self-recovery-4 planner (2026-11-29) to keep that PRD at six slices; it builds on self-recovery-4's session.sh --headless (plans/self-recovery-4-prd.md, Notes).

### RISA-968 · feature · Time gates read their limits and fallbacks from the project's config (Risa's side of Caretook's B-837 and B-859; Caretook keeps its limit values, tiers and quick-check target as config)

- status: in-progress
- prd: ci-churn
- owner: prd/ci-churn
- commit:

- 2026-11-27 (Robert Bo Davis): 2026-11-27, the user's word: out of fixes-tooling (a feature, not a fix), unassigned until it's better understood.
- 2026-11-29 (plan/ci-churn): Planned 2026-11-29 in plans/ci-churn-prd.md and -plan.md (5 slices; skeptics s62 send-back, s63 go).

### RISA-1036 · plan · A queue-tender role: a session whose only job is keeping the lanes moving (nudging stalled orchestrators, closing idle topics, restarting the dispatcher, reordering by the user's priorities), acting on its own and asking the user only when an action risks major work, data or something critical; today the backlog session does this between other work

- status: triaged
- prd: queue-tender
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): The user, 2026-11-28, beside the keep-queues-moving rule now held by the backlog session. asks-relay already plans the backlog session as go-between for every agent's questions; its planner weighs a separate queue-tender against folding this into the backlog role, alongside RISA-1033 and RISA-1034's stall detection.

### RISA-1118 · feature · Coordinated landings: PRDs land into main in batches by window, so each running PRD rebases and re-runs its suite once per batch instead of after every landing

- status: triaged
- prd: ci-churn-2
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): From the user's cost review 2026-11-28 (goal: 3 lanes per project on 2 ultra accounts, near but under the limit). Caretook since noon: 42 of 101 CI tier runs were rechecks on a dev-merge tip after another topic landed (components 29/58, full 6/22, integration 7/19). Needs a PRD: touches land and dispatch.
- 2026-11-28 (Robert Bo Davis): Fable skeptic review 2026-11-28 (user: apply all). Before writing a PRD, price the agent turns per recheck: the evidence so far is CI run counts, not tokens.
- 2026-11-29 (plan/ci-churn): Moved to ci-churn-2 by the ci-churn planner (2026-11-29): its PRD prices CI turns first (risa cost --ci, ci-churn slice 5). Measured while planning: 8.4%-22% of Risa orchestrator tokens sit around CI and sync commands, about 0.27M-0.7M tokens per CI run.

### RISA-1119 · feature · Tests by layer: a slice runs only the tests related to its change, the full suite runs once at PRD landing, and known flakes are quarantined so they don't buy a full rerun

- status: triaged
- prd: ci-churn-2
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): From the user's cost review 2026-11-28 (goal: 3 lanes per project on 2 ultra accounts, near but under the limit). Caretook since noon: 22 full-tier runs (5 failed, 3 cancelled), 58 components runs; about 14 failed or cancelled runs drove reruns. Needs a PRD: touches the checks and CI tiers.
- 2026-11-28 (Robert Bo Davis): Fable skeptic review 2026-11-28 (user: apply all). Before writing a PRD, price the agent turns per recheck: the evidence so far is CI run counts, not tokens.
- 2026-11-29 (plan/ci-churn): Moved to ci-churn-2 by the ci-churn planner (2026-11-29): its PRD prices CI turns first (risa cost --ci, ci-churn slice 5). Measured while planning: 8.4%-22% of Risa orchestrator tokens sit around CI and sync commands, about 0.27M-0.7M tokens per CI run.

### RISA-1123 · plan · One inbox session for every project on its machine

- status: live
- prd: central-backlog-2
- owner: prd/central-backlog-2
- commit: 32419c3

- 2026-11-28 (Robert Bo Davis): Filed 2026-11-28 on the user's word (backlog session poll): fold the per-project inbox sessions (~$4-5/h each) into one per machine, as central-backlog (RISA-794) does for backlog sessions; kept out of that PRD so it stays small. Not RISA-983/841 (the inbox store); this is the session. Plan it after central-backlog lands.
- 2026-11-29 (Robert Bo Davis): Folded into central-backlog-2 on the user's word 2026-11-29: the one-inbox-per-machine design was dropped; asks go through the store, answered from the front door.
- 2026-11-29 (prd/central-backlog-2): Done with central-backlog-2, no code: one inbox session already serves every project in the store (the inbox home, risa-next-2), and asks are answered through the store from any backlog session (central-backlog); the one-inbox-per-machine design was dropped (user, 2026-11-29).

### RISA-1131 · bug · The hand-off doesn't tell me which session took over

- status: live
- prd: fixes-ui
- owner: prd/fixes-ui
- commit: 1846c58

- 2026-11-28 (Robert Bo Davis): From the inbox (inbox key 5c22aada4737)

### RISA-1160 · plan · Fleet HARD calls go to Fable: the front door escalates on checkable triggers instead of asking the user

- status: live
- prd: central-backlog-3
- owner: prd/central-backlog-3
- commit: d1f8888

- 2026-11-29 (plan/central-backlog): Step 5 of the fleet-prioritization build order (the user, 2026-11-29), cut from central-backlog's replan. Triggers: two charters conflict and the ledger doesn't settle it; a call would stop a running lane; a skeptic sent a call back twice. Until this lands the front door asks the user. Fable's rows carry source fable and list under Decided for you.

### RISA-1169 · plan · Project backlog sessions opened only on demand, not kept open: with the brief, answers and ranks in the store, a project's backlog session starts when the user or a message needs it

- status: live
- prd: central-backlog-2
- owner: prd/central-backlog-2
- commit: 32419c3

- 2026-11-29 (plan/central-backlog): Cut from RISA-1159 by central-backlog's second replan (the user, 2026-11-29): the answer path moved into central-backlog, this half stays. Plan with RISA-1123 (one inbox session). Hard condition, the user 2026-11-29: 'Whatever I speak to needs to be able to open agents, read files, or run commands on any system in the fleet quickly. This cross machine comms has solved that.' A message to a machine must wake a session there that can open agents, read files and run commands; losing that reach is not acceptable. Overlaps self-recovery-4 (cold sessions), which stays after central-backlog.
- 2026-11-29 (prd/central-backlog-2): slice 3: the record's end doesn't say 'idle' yet (PRD asks; session.sh would leave a stale field); onlyWaits doesn't count 'risa ask --wait' as a wait
- 2026-11-29 (prd/central-backlog-2): Slice 6: the record's end saying idle was left out (session.sh doesn't clear a stale field); onlyWaits doesn't count risa ask --wait as a wait (holds open).

### RISA-1170 · plan · An account lane budget in code: one budget shared across the projects on one account, so a rank is a share of it and no session re-tunes per-project lane caps by hand

- status: live
- prd: central-backlog-2
- owner: prd/central-backlog-2
- commit: 277d2af

- 2026-11-29 (plan/central-backlog): From the clean-room critique (2026-11-29). Out of scope for central-backlog on the user's word 2026-11-29: a later item for central-backlog-2 or -3. May need one dispatcher per machine. Until then a session sets lanes per project by judgment (plans/central-backlog-prd.md, Out of scope).

### RISA-1184 · bug · A subproject slice's prompt names the home topic as commit scope and runs plain risa backlog note, which from the side's worktree finds the side's backlog, not the home's

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: bbad3fd

- 2026-11-29 (prd/risa-next-3-2): From risa-next-3-2 slice 3's hand-off: loops/prompts/slice.sh keeps the backlog line and the commit-scope line as for a home slice; the side's commit-msg hook may want <home>-<topic>; unexercised until a real side runs.

### RISA-1185 · chore · cross.mjs names prints the side's trunk (trunk=), so rm.sh stops reading it through config.mjs get

- status: live
- prd: fixes-nit
- owner: prd/fixes-nit
- commit: 75d39b6

- 2026-11-29 (prd/risa-next-3-2): From risa-next-3-2 slice 5's hand-off.

### RISA-1186 · bug · risa open hotfix-<name> after risa hotfix --open from a backlog session exits at once: the saved conversation is a fork of the backlog session's, so claude --continue finds none; resume by the recorded session id instead (from Caretook)

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: ff3ef8c

- 2026-11-29 (Robert Bo Davis): Caretook m11, 2026-11-29. Workaround: session.sh ... --resume <id>. Likely loops/open-session.sh.

### RISA-1187 · bug · A session started from inside a Claude session (session.sh) inherits CLAUDE_CODE_CHILD_SESSION and CLAUDE_CODE_SESSION_ID, so its conversation is saved as the parent's child and --continue can't find it; prd and plan sessions opened that way have no recorded id to resume by

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: fb82656

- 2026-11-29 (prd/fixes-bug): From slice 60 (RISA-1186): hotfixes now record and resume by id; the cause, the inherited env, is uncleared. Check what those variables control before clearing them.

### RISA-1188 · bug · risa ci blame's narrowed run commits an unformatted .ci-narrowed.json, so the run stops at prettier --check and never reaches the tests; blame then reads every failure as unknown

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 2a34d4e

- 2026-11-29 (prd/fixes-bug): Seen in fixes-bug wave 21: narrowed run 46275038937 (ref ci/unit/main-narrowed-b685f440) failed at prettier.

### RISA-1189 · bug · Main's CI no longer cancels a landing's run: each commit on main is its own concurrency group, so the backlog commits that follow a landing don't cancel it (48 of 60 main runs were cancelled)

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 4f92765

### RISA-1190 · change · Dev-sync rechecks: when a sync shares no file with the branch and dev's tip has a green verdict at that tier, carry the pre-sync verdict (blame dev's tip on a later failure), or recheck once per landing after the last sync (Caretook: 31% of prd/ runs, ~620 CI min in 2.5 days)

- status: in-progress
- prd: ci-churn
- owner: prd/ci-churn
- commit:

- 2026-11-29 (plan/ci-churn): Planned 2026-11-29 in plans/ci-churn-prd.md and -plan.md (5 slices; skeptics s62 send-back, s63 go).

### RISA-1191 · bug · risa context CLI says 'isn't in a session' in a headless session's shell (RISA_SESSION_PID empty)

- status: triaged
- prd: self-recovery-4
- owner:
- commit:

- 2026-11-29 (prd/self-recovery-4): Found by slice 2: context.mjs cli() (context, context --keep) still requires RISA_SESSION_PID; headless shells have it empty. Could match RISA_SESSION_ID against the record's sessionId via sessionPidFor.

### RISA-1192 · bug · The fleet digest drops report text: risa fleet and risa fleet brief show caretook's ~240 reports…

- status: triaged
- prd: fixes-bug
- owner:
- commit:

- 2026-11-29 (Robert Bo Davis): From the inbox: The fleet digest drops report text: risa fleet and risa fleet brief show caretook's ~240 reports with empty text, so reports from another machine can't be read or acknowledged with judgment from here (inbox key ac6e557e9fb3)
- 2026-11-29 (Robert Bo Davis): Triaged to fixes-bug on the user's word (2026-11-29: file it): wrong data in the digest

### RISA-1193 · bug · Idle standing lanes hold slots: the fixes minimum is only a preference (dispatch-pick.mjs:311 falls…

- status: triaged
- prd: fixes-tooling
- owner:
- commit:

- 2026-11-29 (Robert Bo Davis): From the inbox: Idle standing lanes hold slots: the fixes minimum is only a preference (dispatch-pick.mjs:311 falls back to mayStart[0], so a standing lane starts with 1 item), a reopen skips the item count (dispatch-pick.mjs:255), and land-idle never catches a lane that hasn't landed since its session started (land-idle.mjs:94,117); also the dry run calls a session 'died' when ps fails in a sandbox (inbox key 93bbec079376)
- 2026-11-29 (Robert Bo Davis): The user, 2026-11-29: 'figure out why the fix for fixes holding lanes isn't working'. Earlier fixes RISA-1040 (land-idle) and RISA-1124 (stuck ask) act only after a landing or 30 minutes stuck. Fix: make fixesMin a real gate, check items on reopen, close a standing lane idle since start, say 'liveness unknown' when ps fails.
