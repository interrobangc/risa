# Backlog tracker

Agents keep this file; you review it. **Add new things in [inbox.md](inbox.md)**, not here. Each item below came from an inbox line (or an agent), and has an id, a status, the PRD it belongs to, and notes.

**Statuses:** inbox (new, not triaged) → triaged (a PRD proposed: check it) → in-progress (claimed) → ready (done in its PRD branch) → landed (in `main`), or dropped.

## PRDs

The PRD registry: **row order is the priority**. Edit it only with `risa backlog prd` (`add`, `set`, `move`); `risa backlog prd list` shows each topic's state.

`Flags`: `hold` (waits on the user), `done`, `standing` (never finishes; runs while it has waiting items), `alone` (nothing else runs beside it). `After`: the topics it comes after. `Hot files`: repo path prefixes it shares.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| `private-planning` | — | — | `backlog/`, `loops/config.mjs`, `loops/ask.mjs`, `loops/cost.mjs`, `loops/planner-model.mjs`, `loops/docs/inbox.md`, `CHANGELOG.md` | — |
| `private-planning-2` | — | `private-planning` | — | — |
| `planner-context` | — | `private-planning`, `self-recovery-6` | `loops/prompts/plan.sh`, `loops/sample-project/prompt-golden.txt`, `loops/prompt.test.mjs`, `loops/docs/planner.md`, `loops/docs-budget.mjs` | — |
| `self-recovery-4` | done | `central-backlog` | `loops/headless`, `loops/session.sh`, `loops/heartbeat.mjs`, `loops/context.mjs`, `loops/usage.mjs`, `loops/open-session`, `loops/end-session.sh`, `loops/rotate-into.sh`, `loops/machine.mjs`, `loops/dispatch.mjs`, `loops/ask.mjs`, `loops/asks.mjs` | Headless sessions and machinery-owned jobs (RISA-438, RISA-912, RISA-913), cut from self-recovery-3; planned from its headless spike's findings |
| `asks-relay` | done | `self-recovery-4` | `loops/ask`, `loops/heartbeat`, `loops/context.mjs`, `loops/context-settings.json`, `loops/host.mjs`, `loops/dispatch.mjs`, `loops/asks-relay-tick.test.mjs`, `loops/prd.sh`, `loops/prompts/backlog.sh`, `loops/prompts/shared.sh`, `loops/prompts/plan.sh`, `loops/prompts/orchestrator.sh`, `loops/prompt.test.mjs`, `loops/sample-project/prompt-golden.txt`, `loops/docs/planner.md`, `loops/docs/hotfix.md`, `docs/planner.md` | The backlog session as go-between for every agent's questions, and asks queue hygiene (RISA-467, RISA-429). Cut from inbox-agent by its planner (plans/inbox-agent-prd.md, Follow-on topic). Held 2026-11-24 to save credits; released 2026-11-28 by the user. |
| `fleet-placement` | — | `asks-relay` | `loops/ready`, `loops/fleet-machine`, `loops/fleet-claims`, `loops/fleet.mjs`, `loops/fleet-digest.mjs`, `loops/machine.mjs`, `loops/account.mjs`, `loops/account-headroom.test.mjs`, `loops/lane-account.test.mjs`, `loops/fleet-home.test.mjs`, `loops/host.mjs`, `loops/session.sh`, `loops/context.mjs`, `loops/dispatch.mjs`, `loops/prd.sh` | — |
| `ci-churn` | done | — | `ci/tier-data.mjs`, `loops/time-gate.mjs`, `ci/gate.mjs`, `ci/ci-gate.mjs`, `ci/ci-runs.mjs`, `ci/write-verdict.mjs`, `loops/cost.mjs` | Cut CI runs: coordinated landings, tests by layer, verdicts carried over dev syncs, time gates from config |
| `risa-next-3` | done | — | `backlog/backlog.mjs`, `backlog/projects`, `backlog/priorities`, `loops/prompts/backlog.sh`, `loops/sample-project/prompt-golden.txt`, `loops/prompt-render.mjs`, `loops/bye.mjs`, `loops/dev-brought.mjs`, `.prettierignore`, `README.md` | Superseded 2026-11-28 on the user's word: RISA-794 rescoped to central-backlog; this plan is that planner's design input. Kept held; nothing waits here. |
| `fixes-bug-urgent` | standing | — | — | Urgent fixes in Risa's repo (wrong behaviour, tooling included) that go before other work: a broken release, a dead dispatcher, lost data. Risa-only triage rule (docs/backlog.md), the user 2026-11-28. |
| `fixes-test` | standing | — | — | Test fixes: flakes, the test harness, timeouts under load, ranked apart from other fixes. Risa-only triage rule (docs/backlog.md), the user 2026-11-28. |
| `fixes-tooling` | standing | — | — | Retiring in Risa's repo (the user 2026-11-28): no new items; tooling fixes go to fixes-bug by urgency, test fixes to fixes-test. Closes once its running wave (RISA-1026) lands. Caretook keeps its own fixes-tooling. |
| `fixes-perf` | standing | — | — | Standing fixes topic for speed and load (plans/fixes-rules.md); added 2026-11-28 on the user's word so its items get a lane. |
| `central-backlog` | done | `self-recovery-3` | `loops/fleet`, `loops/dispatch.mjs`, `backlog/inbox-store.mjs`, `loops/prd.sh`, `loops/prompts/backlog.sh`, `loops/docs/backlog.md`, `loops/docs/machinery.md`, `loops/docs/inbox.md` | Replanned 2026-11-29 to the fleet-prioritization shape (plans/central-backlog-prd.md, skeptic s50 go): each home dispatcher writes a digest to the store, risa fleet shows every project, ranks and the user's preference ledger live in the store and are written only from the front door, dispatchers apply ranks as an overlay on the pick. Six slices, steps 1 to 3; steps 4 and 5 are central-backlog-2 and -3. Still on hold from the old design's send-backs: the backlog session lifts it (flags-=hold). |
| `central-backlog-2` | done | `central-backlog` | `loops/on-demand`, `loops/keep-alive`, `loops/dispatch.mjs`, `loops/dispatch-keep-alive.test.mjs`, `loops/dispatch-wake`, `loops/fleet-budget`, `loops/fleet.mjs`, `loops/fleet-overlay.test.mjs`, `loops/bye.mjs`, `loops/prompts/orchestrator.sh`, `loops/sample-project/prompt-golden.txt`, `loops/docs/machinery.md`, `loops/docs/backlog.md` | Step 4 of the fleet build order: asks through the store, answered from the front door; project backlog sessions on demand. Cut from central-backlog's replan (2026-11-29). |
| `central-backlog-3` | done | `central-backlog-2` | `loops/skeptics.mjs`, `loops/skeptic.mjs`, `loops/prd.sh`, `loops/prompt.sh`, `loops/fleet.mjs`, `loops/fleet-hard.test.mjs`, `loops/ask.mjs`, `loops/asks.mjs`, `loops/fleet-prompt.test.mjs`, `loops/docs/inbox.md` | Step 5 of the fleet build order: Fable takes the HARD calls on checkable triggers. Cut from central-backlog's replan (2026-11-29). |
| `risa-next-3-2` | done | `central-backlog` | `loops/cross`, `loops/slice-fields.mjs`, `loops/new.sh`, `loops/prompts/slice.sh`, `loops/land.sh`, `loops/rm.sh` | — |
| `fixes-bug` | standing | — | `loops/landed.mjs`, `loops/dispatch-pick.mjs`, `loops/bye.mjs`, `loops/land.sh` | Fixes in Risa's repo at normal urgency (wrong behaviour or data, tooling included; plans/fixes-rules.md). Urgent ones go to fixes-bug-urgent, those that can wait to fixes-bug-later (the user 2026-11-28). |
| `staging-ship` | hold | — | `loops/review.sh`, `loops/codex-review`, `loops/prd.sh`, `loops/land.sh`, `loops/lib.sh`, `loops/prompt.sh`, `loops/dispatch`, `loops/ask`, `ci/candidate`, `ci/promote` | Held to be rethought (the user, 2026-11-28): written for Caretook's dev and staging branches, which Risa doesn't have (main is the only trunk). Items RISA-404, RISA-430, RISA-436, RISA-584; RISA-241 moved to fixes-bug. Cut from orchestration-3. |
| `self-recovery-3` | done | — | `backlog/registry`, `loops/prompts/plan.sh`, `loops/sample-project/prompt-golden.txt`, `loops/rotate`, `loops/rm.sh`, `loops/new.sh`, `loops/run-log`, `loops/dispatch`, `loops/land-idle`, `loops/finish` | Replan state (RISA-998), the land-idle backstop (RISA-1040) and a background-session spike for self-recovery-4 |
| `self-recovery-5` | done | `self-recovery-4` | `loops/headless.mjs`, `loops/machine.mjs`, `loops/session.sh`, `loops/slice-session`, `loops/slice-context`, `loops/slice-handoff`, `loops/new.sh`, `loops/workers.mjs`, `loops/watch.mjs`, `loops/rotate`, `loops/prompt.sh`, `loops/docs/loop.md`, `loops/docs/orchestrator.md` | — |
| `self-recovery-6` | — | `self-recovery-5`, `asks-relay` | `loops/job`, `bin/risa`, `loops/docs/recovery.md`, `loops/docs/loop.md`, `loops/prompts/orchestrator.sh`, `loops/prompts/slice.sh`, `loops/prompts/backlog.sh`, `loops/prompts/hotfix.sh`, `loops/prompts/inbox.sh`, `loops/sample-project/prompt-golden.txt` | RISA-913; headless-slice prompt templates, the dispatcher's handling of slice records, risa --help lines (plans/self-recovery-5-prd.md, Out of scope) |
| `risa-next-5` | done | — | `loops/config`, `loops/setup`, `loops/install`, `loops/pin`, `bin/risa`, `loops/docs/project-config.md`, `README.md`, `LICENSE`, `CHANGELOG.md`, `package.json` | — |
| `risa-next-5-2` | done | `risa-next-5` | `loops/host`, `loops/open-session.sh`, `loops/ask.mjs`, `loops/autostart`, `README.md`, `CHANGELOG.md` | — |
| `fixes-nit` | standing | — | — | Standing fixes topic for small tidies users won't notice (plans/fixes-rules.md); added 2026-11-28 on the user's word so its items get a lane. |
| `fixes-bug-later` | standing | — | — | Fixes in Risa's repo that can wait: real but rare or cosmetic-adjacent, below the planned topics. Risa-only triage rule (docs/backlog.md), the user 2026-11-28. |
| `queue-tender` | — | `asks-relay`, `fleet-placement` | `loops/tend`, `loops/ask.mjs`, `loops/asks.mjs`, `loops/ask-tender.test.mjs`, `loops/prd.sh`, `loops/prompt.sh`, `loops/prompts/tender.sh`, `loops/tender`, `loops/session.sh`, `loops/open-session`, `loops/keep-alive.mjs`, `loops/dispatch.mjs`, `loops/dispatch-tender.test.mjs`, `loops/prompts/backlog.sh`, `loops/prompt.test.mjs`, `loops/sample-project/prompt-golden.txt`, `loops/docs/machinery.md` | — |
| `research-store` | done | — | `backlog/inbox-store`, `loops/research`, `bin/risa`, `loops/prompts/backlog.sh`, `loops/sample-project/prompt-golden.txt`, `loops/docs/inbox.md`, `CHANGELOG.md` | — |
| `fixes-ui` | standing | — | — | — |
| `asks-relay-2` | — | `asks-relay`, `fleet-placement` | `loops/asks.mjs`, `loops/ask.mjs`, `loops/prd.sh`, `loops/dispatch.mjs`, `loops/prompts/backlog.sh`, `loops/sample-project/prompt-golden.txt`, `loops/asks.test.mjs`, `loops/ask.test.mjs`, `loops/asks-tidy-tick.test.mjs`, `loops/prompt.test.mjs` | — |
| `ci-churn-2` | done | `ci-churn` | `ci/write-verdict.mjs`, `ci/tier-data.mjs`, `loops/check-plan.mjs`, `loops/landed.mjs`, `loops/lib.sh`, `loops/test-quarantine`, `vitest.config.mjs`, `risa.json`, `.github/workflows/ci.yml`, `ci/workflow.test.mjs` | — |
| `fleet-placement-2` | — | `fleet-placement` | — | — |
| `ci-churn-3` | — | `ci-churn` | `loops/land-batch`, `loops/land-candidate`, `loops/land.sh`, `loops/land-journal.mjs`, `loops/config.mjs`, `risa.json`, `loops/docs/project-config.md`, `loops/docs/machinery.md` | — |
| `self-recovery-7` | — | `self-recovery-6`, `fleet-placement` | — | — |

## Summary

<!-- Generated by `risa backlog` on every write: don't edit this table by hand. -->

| Id | Type | Status | PRD | Owner | Title |
| -- | ---- | ------ | --- | ----- | ----- |
| RISA-404 | feature | triaged | staging-ship |  | One command to ship dev to staging: push dev, open the dev into staging PR, wait for Codex's review, triage its findings into the backlog (verified against the code, duplicates noted on the existing item), merge the PR when nothing is a blocker, and notify the user only when something is |
| RISA-429 | change | triaged | asks-relay-2 |  | Asks queue hygiene: reports that go stale are re-checked or expire, answered asks are archived, and an ask whose session has died still reaches the user |
| RISA-430 | feature | triaged | staging-ship |  | Codex findings on a PRD pull request become backlog items by tool: verified against the code, duplicates noted on the existing item, as B-404 does for the staging PR |
| RISA-436 | feature | triaged | staging-ship |  | A to-test report for a staging ship, like the landing reports of B-410 |
| RISA-467 | feature | live | asks-relay | prd/asks-relay | The backlog session is the go-between for every agent's questions: agents file to the asks queue and wait, the backlog session ranks them by how soon an answer blocks real work, asks the user itself and decides which ones ping the phone |
| RISA-584 | chore | triaged | staging-ship |  | Backlog prompt: "deploy staging" trigger that promotes dev and notifies my phone |
| RISA-912 | plan | live | self-recovery-5 | prd/self-recovery-5 | Slices as their own headless sessions: started by a prd command, hand-offs to a file the orchestrator watches, so a slice survives an orchestrator rotation and can rotate or resume mid-slice itself |
| RISA-913 | plan | live | self-recovery-6 | prd/self-recovery-6 | Any role's long work runs as a job the machinery owns, so a hand-off never interrupts it: commands (check, land, CI waits, deploys, dev servers), watchers with a follow-up action (durable triggers the dispatcher fires), side-work subagents (headless sessions); each writes a result file, the hand-off records job ids, and the next session re-attaches instead of rerunning or re-arming |
| RISA-968 | feature | live | ci-churn | prd/ci-churn | Time gates read their limits and fallbacks from the project's config (Risa's side of Caretook's B-837 and B-859; Caretook keeps its limit values, tiers and quick-check target as config) |
| RISA-1036 | plan | triaged | queue-tender |  | A queue-tender role: a session whose only job is keeping the lanes moving (nudging stalled orchestrators, closing idle topics, restarting the dispatcher, reordering by the user's priorities), acting on its own and asking the user only when an action risks major work, data or something critical; today the backlog session does this between other work |
| RISA-1118 | feature | live | ci-churn-3 | prd/ci-churn-3 | Coordinated landings: PRDs land into main in batches by window, so each running PRD rebases and re-runs its suite once per batch instead of after every landing |
| RISA-1119 | feature | live | ci-churn-2 | prd/ci-churn-2 | Tests by layer: a slice runs only the tests related to its change, the full suite runs once at PRD landing, and known flakes are quarantined so they don't buy a full rerun |
| RISA-1188 | bug | live | fixes-tooling | prd/fixes-tooling | risa ci blame's narrowed run commits an unformatted .ci-narrowed.json, so the run stops at prettier --check and never reaches the tests; blame then reads every failure as unknown |
| RISA-1189 | bug | live | fixes-tooling | prd/fixes-tooling | Main's CI no longer cancels a landing's run: each commit on main is its own concurrency group, so the backlog commits that follow a landing don't cancel it (48 of 60 main runs were cancelled) |
| RISA-1190 | change | live | ci-churn | prd/ci-churn | Dev-sync rechecks: when a sync shares no file with the branch and dev's tip has a green verdict at that tier, carry the pre-sync verdict (blame dev's tip on a later failure), or recheck once per landing after the last sync (Caretook: 31% of prd/ runs, ~620 CI min in 2.5 days) |
| RISA-1191 | bug | triaged | self-recovery-4 |  | risa context CLI says 'isn't in a session' in a headless session's shell (RISA_SESSION_PID empty) |
| RISA-1192 | bug | live | fixes-bug | prd/fixes-bug | The fleet digest drops report text: risa fleet and risa fleet brief show caretook's ~240 reports… |
| RISA-1193 | bug | live | fixes-tooling | prd/fixes-tooling | Idle standing lanes hold slots: the fixes minimum is only a preference (dispatch-pick.mjs:311 falls… |
| RISA-1194 | feature | in-progress | fleet-placement | prd/fleet-placement | Machine- and account-agnostic dispatch: one global queue from the fleet ranks across projects; each… |
| RISA-1195 | bug | live | fixes-tooling | prd/fixes-tooling | prd.sh's flag filter for the new.sh wrappers refuses risa slice --restart and --continue ('slice:… |
| RISA-1196 | bug | live | fixes-tooling | prd/fixes-tooling | A slice's hung test run went unflagged for ~3h (fixes-tooling slice 81, 2026-11-29): a bare… |
| RISA-1197 | bug | in-progress | fixes-bug | prd/fixes-bug | Dispatcher restarts a closed topic (from caretook, v0.3.0): an orchestrator that closes its topic… |
| RISA-1198 | feature | in-progress | private-planning | prd/private-planning | Private planning, part 1: a per-project setting keeps the backlog, the PRD registry and research in… |
| RISA-1199 | feature | triaged | private-planning-2 |  | Private planning, part 2: with the same setting, PRDs and plans live in the private store, a record… |
| RISA-1200 | bug | in-progress | fixes-bug | prd/fixes-bug | risa bye can't end a PRD orchestrator session whose worktree is already gone (from caretook,… |
| RISA-1201 | feature | triaged | planner-context |  | Planners delegate exploration and landing to save context |
| RISA-1202 | plan | triaged | self-recovery-7 |  | Long work as jobs, part 2: side agents as headless sessions (risa job agent, a side kind the machine config lists), triggers the dispatcher fires (re-arming a job a reboot left lost, time triggers), the dispatcher's usage kill, account swap and reopen for headless slice records, job cleanup in risa tidy, and the risa --help lines for risa job, slice --restart and watch --handoff |
| RISA-1203 | chore | inbox | fixes-tooling |  | risa.json: land.batchWindow 15 once an installed release knows the key |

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
- 2026-11-29 (prd/asks-relay): asks-relay slice 4 (merged 6b153c4 into prd/asks-relay) landed the dead-asker need: the dispatcher's fallbackPushes/handToDispatcher push a question whose asker has ended or runs headless when the go-between doesn't relay it. The rest stays in asks-relay-2.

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

### RISA-467 · feature · The backlog session is the go-between for every agent's questions: agents file to the asks queue and wait, the backlog session ranks them by how soon an answer blocks real work, asks the user itself and decides which ones ping the phone

- status: live
- prd: asks-relay
- owner: prd/asks-relay
- commit: 9d0bc077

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

### RISA-912 · plan · Slices as their own headless sessions: started by a prd command, hand-offs to a file the orchestrator watches, so a slice survives an orchestrator rotation and can rotate or resume mid-slice itself

- status: live
- prd: self-recovery-5
- owner: prd/self-recovery-5
- commit: 79426921

- 2026-11-26 (Robert Bo Davis): 2026-11-26: the user's word. Builds on B-438 headless sessions. Cause it addresses: B-877 (subagent slices died with a mid-wave orchestrator rotation; fbcf69b2 only refuses that rotation). Also lets a slice start its own helpers (B-882 model per role). Covers the hand-off half of B-881. Touches session/open-session/dispatch: after orchestration-split-3.
- 2026-11-27 (the Risa move, B-543): Was B-912 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-27 (plan/self-recovery-2): Moved to self-recovery-3 by the self-recovery-2 planner (2026-11-27) to keep that PRD at six slices; spike Claude Code's background sessions first (plans/self-recovery-2-prd.md, Notes).
- 2026-11-28 (Robert Bo Davis): Moved to self-recovery-4 on the user's word (2026-11-28): self-recovery-3 covers RISA-998, RISA-1040 and a spike of Claude Code background sessions; this topic is planned from the spike's findings.
- 2026-11-29 (plan/central-backlog): For the self-recovery-4 planner (the user, 2026-11-29): 'Whatever I speak to needs to be able to open agents, read files, or run commands on any system in the fleet quickly. This cross machine comms has solved that.' If backlog sessions go cold, a message to a machine (risa message through the inbox store) has to wake a session there that can open agents, read files and run commands. Losing that reach is not acceptable. See plans/central-backlog-prd.md, Constraints and Notes.
- 2026-11-29 (plan/self-recovery-4): Moved to self-recovery-5 by the self-recovery-4 planner (2026-11-29) to keep that PRD at six slices; it builds on self-recovery-4's session.sh --headless (plans/self-recovery-4-prd.md, Notes).
- 2026-11-29 (plan/self-recovery-5): Planned in self-recovery-5 (2026-11-29): plans/self-recovery-5-prd.md and -plan.md, six slices; headless slices off until a machine's headless key lists slice.
- 2026-11-29 (prd/self-recovery-5): slices 4 and 5 merged (wave 3), CI unit green run 46298887993

### RISA-913 · plan · Any role's long work runs as a job the machinery owns, so a hand-off never interrupts it: commands (check, land, CI waits, deploys, dev servers), watchers with a follow-up action (durable triggers the dispatcher fires), side-work subagents (headless sessions); each writes a result file, the hand-off records job ids, and the next session re-attaches instead of rerunning or re-arming

- status: live
- prd: self-recovery-6
- owner: prd/self-recovery-6
- commit: e43a9aa2

- 2026-11-26 (Robert Bo Davis): 2026-11-26: the user's word. Every role: orchestrator, slice, backlog, inbox, hotfix, watchers, side work at the user's request. Companion to B-912 (slices as headless sessions) and B-438. Seen: prd sessions own their pnpm prd check/land/watch commands, so a mid-run rotation cuts them off; the backlog session's staging-deploy watch survives only by the brief re-arming it. Builds on the check leases. Risa work for the work account.
- 2026-11-27 (the Risa move, B-543): Was B-913 in Caretook; moved here with its notes. Its B- ids and scripts/ paths are Caretook's (scripts/loops/ is loops/ here).
- 2026-11-27 (plan/self-recovery-2): Moved to self-recovery-3 by the self-recovery-2 planner (2026-11-27) to keep that PRD at six slices; spike Claude Code's background sessions first (plans/self-recovery-2-prd.md, Notes).
- 2026-11-28 (Robert Bo Davis): Moved to self-recovery-4 on the user's word (2026-11-28): self-recovery-3 covers RISA-998, RISA-1040 and a spike of Claude Code background sessions; this topic is planned from the spike's findings.
- 2026-11-29 (plan/central-backlog): For the self-recovery-4 planner (the user, 2026-11-29): 'Whatever I speak to needs to be able to open agents, read files, or run commands on any system in the fleet quickly. This cross machine comms has solved that.' If backlog sessions go cold, a message to a machine (risa message through the inbox store) has to wake a session there that can open agents, read files and run commands. Losing that reach is not acceptable. See plans/central-backlog-prd.md, Constraints and Notes.
- 2026-11-29 (plan/self-recovery-4): Moved to self-recovery-5 by the self-recovery-4 planner (2026-11-29) to keep that PRD at six slices; it builds on self-recovery-4's session.sh --headless (plans/self-recovery-4-prd.md, Notes).
- 2026-11-29 (plan/self-recovery-5): Moved to self-recovery-6 by the self-recovery-5 planner (2026-11-29) to keep that PRD at six slices; it builds on self-recovery-5's headless slices (plans/self-recovery-5-prd.md, Out of scope).
- 2026-11-29 (prd/self-recovery-5): From self-recovery-5 slice 1's dispatcher audit: an unmanaged kind-slice record is outside starts (dispatch.mjs:3624,3670), reopens (dispatch-pick.mjs:209-260, resume.mjs:53-55,107,117), usage kill (drain.mjs:426-433) and account swap (drain.mjs:519-528). It is still read by gather (dispatch.mjs:1026), the limited-tick test (:2207), auto-swap prep and expected-account (:2011-2024, :2097-2110, role 'slice'), landing detection (:2082,:2236,:2470) and the question push label (:1325-1344). Risk: a managed:true slice record would be ended by the usage kill (only KEPT_KINDS backlog/inbox spared). A slice's config folder comes from roleOfKind('slice'), which no machine config names.
- 2026-11-29 (plan/self-recovery-6): Planned by plan/self-recovery-6 (2026-11-29): commands as jobs (risa job), follow-up actions (--then) and the role prompts here; side agents as headless sessions, dispatcher triggers, its handling of headless slice records, job cleanup and the --help lines go to self-recovery-7 (its own item). See plans/self-recovery-6-prd.md.

### RISA-968 · feature · Time gates read their limits and fallbacks from the project's config (Risa's side of Caretook's B-837 and B-859; Caretook keeps its limit values, tiers and quick-check target as config)

- status: live
- prd: ci-churn
- owner: prd/ci-churn
- commit: bf6f1a5

- 2026-11-27 (Robert Bo Davis): 2026-11-27, the user's word: out of fixes-tooling (a feature, not a fix), unassigned until it's better understood.
- 2026-11-29 (plan/ci-churn): Planned 2026-11-29 in plans/ci-churn-prd.md and -plan.md (5 slices; skeptics s62 send-back, s63 go).

### RISA-1036 · plan · A queue-tender role: a session whose only job is keeping the lanes moving (nudging stalled orchestrators, closing idle topics, restarting the dispatcher, reordering by the user's priorities), acting on its own and asking the user only when an action risks major work, data or something critical; today the backlog session does this between other work

- status: triaged
- prd: queue-tender
- owner:
- commit:

- 2026-11-28 (Robert Bo Davis): The user, 2026-11-28, beside the keep-queues-moving rule now held by the backlog session. asks-relay already plans the backlog session as go-between for every agent's questions; its planner weighs a separate queue-tender against folding this into the backlog role, alongside RISA-1033 and RISA-1034's stall detection.

### RISA-1118 · feature · Coordinated landings: PRDs land into main in batches by window, so each running PRD rebases and re-runs its suite once per batch instead of after every landing

- status: live
- prd: ci-churn-3
- owner: prd/ci-churn-3
- commit: 78def895

- 2026-11-28 (Robert Bo Davis): From the user's cost review 2026-11-28 (goal: 3 lanes per project on 2 ultra accounts, near but under the limit). Caretook since noon: 42 of 101 CI tier runs were rechecks on a dev-merge tip after another topic landed (components 29/58, full 6/22, integration 7/19). Needs a PRD: touches land and dispatch.
- 2026-11-28 (Robert Bo Davis): Fable skeptic review 2026-11-28 (user: apply all). Before writing a PRD, price the agent turns per recheck: the evidence so far is CI run counts, not tokens.
- 2026-11-29 (plan/ci-churn): Moved to ci-churn-2 by the ci-churn planner (2026-11-29): its PRD prices CI turns first (risa cost --ci, ci-churn slice 5). Measured while planning: 8.4%-22% of Risa orchestrator tokens sit around CI and sync commands, about 0.27M-0.7M tokens per CI run.
- 2026-11-29 (prd/ci-churn): risa cost [<topic>] --ci (ci-churn slice 5, landed 2026-11-29; in the release after it) prices the CI turns per topic. ci-churn's own wave 1: CI turns 1.84M tokens (12.2% of the topic), 7 runs, 263k tokens per run. Run it on a few landed topics here and in Caretook before planning ci-churn-2.
- 2026-11-29 (prd/ci-churn): risa cost report --ci at ci-churn's last wave (2026-11-29): CI turns 3.30M tokens, 16.3% of the topic, 12 runs, 275k per run (wave 1: 1.84M, 12.2%, 7 runs). The sync carry (RISA-1190) lands now; remeasure after it.
- 2026-11-29 (plan/ci-churn-2): ci-churn-2's planner (2026-11-29): the user chose to build the batch now (a212); its own topic ci-churn-3, after ci-churn, so it plans beside ci-churn-2 (a PRD stays small). The option as worded: landings queue for a window, the queued tips merge into one trunk candidate, one CI run lands them all, a failing batch falls back to landing each alone.

### RISA-1119 · feature · Tests by layer: a slice runs only the tests related to its change, the full suite runs once at PRD landing, and known flakes are quarantined so they don't buy a full rerun

- status: live
- prd: ci-churn-2
- owner: prd/ci-churn-2
- commit: c78fffea

- 2026-11-28 (Robert Bo Davis): From the user's cost review 2026-11-28 (goal: 3 lanes per project on 2 ultra accounts, near but under the limit). Caretook since noon: 22 full-tier runs (5 failed, 3 cancelled), 58 components runs; about 14 failed or cancelled runs drove reruns. Needs a PRD: touches the checks and CI tiers.
- 2026-11-28 (Robert Bo Davis): Fable skeptic review 2026-11-28 (user: apply all). Before writing a PRD, price the agent turns per recheck: the evidence so far is CI run counts, not tokens.
- 2026-11-29 (plan/ci-churn): Moved to ci-churn-2 by the ci-churn planner (2026-11-29): its PRD prices CI turns first (risa cost --ci, ci-churn slice 5). Measured while planning: 8.4%-22% of Risa orchestrator tokens sit around CI and sync commands, about 0.27M-0.7M tokens per CI run.
- 2026-11-29 (prd/ci-churn): risa cost [<topic>] --ci (ci-churn slice 5, landed 2026-11-29; in the release after it) prices the CI turns per topic. ci-churn's own wave 1: CI turns 1.84M tokens (12.2% of the topic), 7 runs, 263k tokens per run. Run it on a few landed topics here and in Caretook before planning ci-churn-2.
- 2026-11-29 (prd/ci-churn): risa cost report --ci at ci-churn's last wave (2026-11-29): CI turns 3.30M tokens, 16.3% of the topic, 12 runs, 275k per run (wave 1: 1.84M, 12.2%, 7 runs). The sync carry (RISA-1190) lands now; remeasure after it.
- 2026-11-29 (plan/ci-churn-2): ci-churn-2 plans its rest: a waveTier cap with the full suite at a PRD's last wave (standing rows exempt), Risa's CI rerun and flake verdict, and Risa's own quarantine.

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

- status: live
- prd: ci-churn
- owner: prd/ci-churn
- commit: 1fba6bc

- 2026-11-29 (plan/ci-churn): Planned 2026-11-29 in plans/ci-churn-prd.md and -plan.md (5 slices; skeptics s62 send-back, s63 go).

### RISA-1191 · bug · risa context CLI says 'isn't in a session' in a headless session's shell (RISA_SESSION_PID empty)

- status: triaged
- prd: self-recovery-4
- owner:
- commit:

- 2026-11-29 (prd/self-recovery-4): Found by slice 2: context.mjs cli() (context, context --keep) still requires RISA_SESSION_PID; headless shells have it empty. Could match RISA_SESSION_ID against the record's sessionId via sessionPidFor.

### RISA-1192 · bug · The fleet digest drops report text: risa fleet and risa fleet brief show caretook's ~240 reports…

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 2a78b9d

- 2026-11-29 (Robert Bo Davis): From the inbox: The fleet digest drops report text: risa fleet and risa fleet brief show caretook's ~240 reports with empty text, so reports from another machine can't be read or acknowledged with judgment from here (inbox key ac6e557e9fb3)
- 2026-11-29 (Robert Bo Davis): Triaged to fixes-bug on the user's word (2026-11-29: file it): wrong data in the digest

### RISA-1193 · bug · Idle standing lanes hold slots: the fixes minimum is only a preference (dispatch-pick.mjs:311 falls…

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: a94a6c7c

- 2026-11-29 (Robert Bo Davis): From the inbox: Idle standing lanes hold slots: the fixes minimum is only a preference (dispatch-pick.mjs:311 falls back to mayStart[0], so a standing lane starts with 1 item), a reopen skips the item count (dispatch-pick.mjs:255), and land-idle never catches a lane that hasn't landed since its session started (land-idle.mjs:94,117); also the dry run calls a session 'died' when ps fails in a sandbox (inbox key 93bbec079376)
- 2026-11-29 (Robert Bo Davis): The user, 2026-11-29: 'figure out why the fix for fixes holding lanes isn't working'. Earlier fixes RISA-1040 (land-idle) and RISA-1124 (stuck ask) act only after a landing or 30 minutes stuck. Fix: make fixesMin a real gate, check items on reopen, close a standing lane idle since start, say 'liveness unknown' when ps fails.

### RISA-1194 · feature · Machine- and account-agnostic dispatch: one global queue from the fleet ranks across projects; each…

- status: in-progress
- prd: fleet-placement
- owner: prd/fleet-placement
- commit: 74fd9295

- 2026-11-29 (Robert Bo Davis): From the inbox: Machine- and account-agnostic dispatch: one global queue from the fleet ranks across projects; each machine's dispatcher publishes its capacity (load, free slots, set-up projects, capability tags) and claims the top start it can run by a compare-and-swap in the inbox store with a heartbeat lease; each start opens on the account with the most headroom; a home becomes a preference; a running lane moves only at rotation; a per-machine readiness check per project (inbox key 91a96a7f3622)
- 2026-11-29 (Robert Bo Davis): The user, 2026-11-29: 'Is there a path to machine/account agnostic dispatch? Where one dispatcher runs and is aware of all the machine. All code for all projects is installed on all machines. The dispatcher looks at the cross project priority list, choose the machine with the lowest load or an open spot, and the claude account with the most room to spare and fills the slot?' Filed as fleet-placement after asks-relay on the user's pick. Caretook's checkout on NacMacFeegle (~/git/caretook/caretook.com) is in machine.json with work off.
- 2026-11-29 (plan/fleet-placement): Planned as fleet-placement (6 slices: readiness, machine records, claims, account per start and per lane, the home's claims and offers); placement away from home, moving a lane at rotation and placed planners go to fleet-placement-2 (ask a207).
- 2026-11-29 (prd/fleet-placement): fleet-placement slice 1 merged (74575ea0): risa ready readiness per project
- 2026-11-29 (prd/fleet-placement): fleet-placement done at its last wave (PR #155); stays in-progress for fleet-placement-2 (placement away from home)

### RISA-1195 · bug · prd.sh's flag filter for the new.sh wrappers refuses risa slice --restart and --continue ('slice:…

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: af9018d3

- 2026-11-29 (Robert Bo Davis): From the inbox: prd.sh's flag filter for the new.sh wrappers refuses risa slice --restart and --continue ('slice: unknown flag --restart'): allow slice:--restart | slice:--continue in that case. Needed before headless slices are turned on (self-recovery-5 slice 4 prints the --restart line); prd.sh is an asks-relay hot file, so land after asks-relay. (inbox key 23e3930e52ea)
- 2026-11-29 (Robert Bo Davis): From self-recovery-5's orchestrator: one line in prd.sh's new.sh flag filter. prd.sh is an asks-relay hot file, so it lands after asks-relay; needed before headless slices are turned on.

### RISA-1196 · bug · A slice's hung test run went unflagged for ~3h (fixes-tooling slice 81, 2026-11-29): a bare…

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: b2e12001

- 2026-11-29 (Robert Bo Davis): From the inbox: A slice's hung test run went unflagged for ~3h (fixes-tooling slice 81, 2026-11-29): a bare background vitest run hit a dispatch test that dropped --once and looped forever. Gaps: risa watch --wait treats a live child as busy; nothing bounds a background test run (no vitest overall timeout, dispatch tests' ok() helper has no spawn timeout); nothing enforces risa check over bare vitest. Fix: watch flags a slice whose newest commit and edits are older than N minutes even while a process lives; ok() gets a hard spawn timeout. (inbox key 0ea9eac573c0)
- 2026-11-29 (Robert Bo Davis): From fixes-tooling's orchestrator, sent at the user's request; that lane takes it in its next wave.

### RISA-1197 · bug · Dispatcher restarts a closed topic (from caretook, v0.3.0): an orchestrator that closes its topic…

- status: in-progress
- prd: fixes-bug
- owner: prd/fixes-bug
- commit:

- 2026-11-29 (Robert Bo Davis): From the inbox: Dispatcher restarts a closed topic (from caretook, v0.3.0): an orchestrator that closes its topic without risa rm or flags+=done leaves the row planned, and the pick restarts it. Caretook's med-intervals landed all 6 waves by 06:43 2026-11-29; its close-out commit (docs status 'Topic closed') stayed unlanded, so landedWhy() in dispatch-pick.mjs saw +1 ahead and at 18:21 logged 'start med-intervals: planned, and nothing stops it'; the fresh session idled 30+ min holding a lane and blocking 4 After= topics. Fixes: (1) orchestrator close-out sets flags+=done and runs rm itself, or refuses to end with the row still planned; (2) the pick treats a topic whose plan says every wave landed, or whose only unlanded commits are docs, as closed; (3) a restarted topic with no runnable slice closes out instead of idling. Caretook wants word when it ships. (inbox key 5620d8abdd5d)
- 2026-11-29 (Robert Bo Davis): From caretook (m16): wrong behaviour, a closed topic restarted and held a lane, so fixes-bug. Kin of RISA-1193 (idle lanes). Tell caretook when it ships.

### RISA-1198 · feature · Private planning, part 1: a per-project setting keeps the backlog, the PRD registry and research in…

- status: in-progress
- prd: private-planning
- owner: prd/private-planning
- commit:

- 2026-11-29 (Robert Bo Davis): From the inbox: Private planning, part 1: a per-project setting keeps the backlog, the PRD registry and research in the private inbox store instead of the code repo, so a public repo carries no planning and main loses its backlog-commit churn (over half of main's commits last week were docs/chore). Old history stays as it is; no rewrite. (inbox key ecf5a2f7f11b)
- 2026-11-29 (Robert Bo Davis): The user, 2026-11-29: file both topics; it comes before the next project joins the fleet. Topic: planning files move from the code repo to the private store.

### RISA-1199 · feature · Private planning, part 2: with the same setting, PRDs and plans live in the private store, a record…

- status: triaged
- prd: private-planning-2
- owner:
- commit:

- 2026-11-29 (Robert Bo Davis): From the inbox: Private planning, part 2: with the same setting, PRDs and plans live in the private store, a record per topic; the orchestrator writes its Status hand-over there instead of on the PRD branch; the docs budget and heading checks read the store. After part 1. (inbox key 46e12b8fcd1a)
- 2026-11-29 (Robert Bo Davis): The user, 2026-11-29: file both topics, before the next project joins the fleet.

### RISA-1200 · bug · risa bye can't end a PRD orchestrator session whose worktree is already gone (from caretook,…

- status: in-progress
- prd: fixes-bug
- owner: prd/fixes-bug
- commit:

- 2026-11-29 (Robert Bo Davis): From the inbox: risa bye can't end a PRD orchestrator session whose worktree is already gone (from caretook, 2026-11-29): after risa rm removed the topic's worktree, the orchestrator's 'bye' couldn't run risa bye, said 'this session ends' and stayed idle until the user closed the tab. risa land <topic> --local also refuses with no worktree (it asks for risa sync --force and risa check inside the missing worktree), so a leftover docs commit had to be cherry-picked by hand. Expected: bye and land handle a removed worktree, taking the verdict from the branch and registry, then end the session. (inbox key 43f2f555c2a9)
- 2026-11-29 (Robert Bo Davis): From caretook (m17): wrong behaviour at close-out, so fixes-bug. Kin of RISA-1197 (closed topic restarted). Tell caretook when it ships.

### RISA-1201 · feature · Planners delegate exploration and landing to save context

- status: triaged
- prd: planner-context
- owner:
- commit:

- 2026-11-29 (Robert Bo Davis): From the inbox: Planners burn context exploring code themselves and then carrying skeptic rounds, asks, landing and push output (queue-tender 166k, asks-relay-2 126k, central-backlog handed over at 165k). (1) The planner prompt and handbook have it brief one or two read-only helper agents with narrow questions; each returns a short survey saved as a research note, and the planner reads only the files it cites. (2) Plan landing, push, report and rm run through a small-model helper or a quiet mode that prints one line. (3) Optional: a planner past its soft limit after the skeptic's go hands the landing to a fresh small session. Keep decisions and PRD writing in the planner; never run the whole planner as a subagent (it holds the slot, waits on asks, rotates). (inbox key cb3749351f55)
- 2026-11-29 (Robert Bo Davis): Own topic on the user's word (2026-11-29): helpers for planner exploration and landing; queued after private planning, which the user wants first.

### RISA-1202 · plan · Long work as jobs, part 2: side agents as headless sessions (risa job agent, a side kind the machine config lists), triggers the dispatcher fires (re-arming a job a reboot left lost, time triggers), the dispatcher's usage kill, account swap and reopen for headless slice records, job cleanup in risa tidy, and the risa --help lines for risa job, slice --restart and watch --handoff

- status: triaged
- prd: self-recovery-7
- owner:
- commit:

- 2026-11-29 (plan/self-recovery-6): Split from RISA-913 by the self-recovery-6 planner (2026-11-29): machine.mjs, dispatch.mjs and prd.sh are hot files of the running fleet-placement and fixes-tooling. Carry the risk from RISA-913's audit note: the usage kill (drain.mjs, KEPT_KINDS) would end a managed:true headless slice record. See plans/self-recovery-6-prd.md, Out of scope.

### RISA-1203 · chore · risa.json: land.batchWindow 15 once an installed release knows the key

- status: inbox
- prd: fixes-tooling
- owner:
- commit:

- 2026-11-29 (prd/ci-churn-3): From ci-churn-3 wave 4 (RISA-1118): installed v0.4.0 refuses risa.json with 'land: unknown key', and risa.json pins no risaVersion, so the key was held out of slice 6. Blocked on the release tag that carries the land schema (in main since ci-churn-3 wave 1). Add "land": { "batchWindow": 15 } to risa.json once that tag is installed.
- 2026-11-29 (Robert Bo Davis): Parked at inbox by the backlog session (2026-11-29) so no fixes-tooling lane opens on it before the tag: re-triage to fixes-tooling once a release with the land schema is installed on every machine.
