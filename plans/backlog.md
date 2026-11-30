# Backlog tracker

Agents keep this file; you review it. **Add new things in [inbox.md](inbox.md)**, not here. Each item below came from an inbox line (or an agent), and has an id, a status, the PRD it belongs to, and notes.

**Statuses:** inbox (new, not triaged) → triaged (a PRD proposed: check it) → in-progress (claimed) → ready (done in its PRD branch) → landed (in `main`), or dropped.

## PRDs

The PRD registry: **row order is the priority**. Edit it only with `risa backlog prd` (`add`, `set`, `move`); `risa backlog prd list` shows each topic's state.

`Flags`: `hold` (waits on the user), `done`, `standing` (never finishes; runs while it has waiting items), `alone` (nothing else runs beside it). `After`: the topics it comes after. `Hot files`: repo path prefixes it shares.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| `web-console` | — | — | `loops/message.mjs`, `loops/messages.mjs`, `loops/context.mjs`, `loops/prompts/backlog.sh`, `loops/sample-project/prompt-golden.txt`, `loops/docs/backlog.md` | RISA-1215; plan it now, land the plan held (user, 2026-11-29: a planner on it, on hold) |
| `private-planning` | done | — | `backlog/`, `loops/config.mjs`, `loops/ask.mjs`, `loops/cost.mjs`, `loops/planner-model.mjs`, `loops/docs/inbox.md`, `CHANGELOG.md` | — |
| `private-planning-2` | done | `private-planning` | `loops/config.mjs`, `backlog/plan-home.mjs`, `backlog/plan-copy.mjs`, `backlog/backlog.mjs`, `loops/check-plan.mjs`, `loops/cross-gate.mjs`, `loops/new.sh`, `loops/prompts/slice.sh`, `loops/rotate.sh`, `CHANGELOG.md` | — |
| `private-planning-3` | done | `private-planning-2` | `backlog/plan-copy.mjs`, `backlog/backlog.mjs`, `loops/new.sh`, `loops/prompts/topic.sh`, `loops/prompts/orchestrator.sh`, `loops/prompts/plan.sh`, `loops/land.sh`, `loops/rm.sh`, `loops/landed.mjs`, `loops/dispatch.mjs` | — |
| `planner-context` | done | `private-planning`, `self-recovery-6` | `loops/prompts/plan.sh`, `loops/sample-project/prompt-golden.txt`, `loops/prompt.test.mjs`, `loops/docs/planner.md`, `loops/docs-budget.mjs` | — |
| `self-recovery-4` | done | `central-backlog` | `loops/headless`, `loops/session.sh`, `loops/heartbeat.mjs`, `loops/context.mjs`, `loops/usage.mjs`, `loops/open-session`, `loops/end-session.sh`, `loops/rotate-into.sh`, `loops/machine.mjs`, `loops/dispatch.mjs`, `loops/ask.mjs`, `loops/asks.mjs` | Headless sessions and machinery-owned jobs (RISA-438, RISA-912, RISA-913), cut from self-recovery-3; planned from its headless spike's findings |
| `asks-relay` | done | `self-recovery-4` | `loops/ask`, `loops/heartbeat`, `loops/context.mjs`, `loops/context-settings.json`, `loops/host.mjs`, `loops/dispatch.mjs`, `loops/asks-relay-tick.test.mjs`, `loops/prd.sh`, `loops/prompts/backlog.sh`, `loops/prompts/shared.sh`, `loops/prompts/plan.sh`, `loops/prompts/orchestrator.sh`, `loops/prompt.test.mjs`, `loops/sample-project/prompt-golden.txt`, `loops/docs/planner.md`, `loops/docs/hotfix.md`, `docs/planner.md` | The backlog session as go-between for every agent's questions, and asks queue hygiene (RISA-467, RISA-429). Cut from inbox-agent by its planner (plans/inbox-agent-prd.md, Follow-on topic). Held 2026-11-24 to save credits; released 2026-11-28 by the user. |
| `fleet-placement` | done | `asks-relay` | `loops/ready`, `loops/fleet-machine`, `loops/fleet-claims`, `loops/fleet.mjs`, `loops/fleet-digest.mjs`, `loops/machine.mjs`, `loops/account.mjs`, `loops/account-headroom.test.mjs`, `loops/lane-account.test.mjs`, `loops/fleet-home.test.mjs`, `loops/host.mjs`, `loops/session.sh`, `loops/context.mjs`, `loops/dispatch.mjs`, `loops/prd.sh` | — |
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
| `fixes-bug` | standing | — | — | Fixes in Risa's repo at normal urgency (wrong behaviour or data, tooling included; plans/fixes-rules.md). Urgent ones go to fixes-bug-urgent, those that can wait to fixes-bug-later (the user 2026-11-28). |
| `staging-ship` | hold | — | `loops/review.sh`, `loops/codex-review`, `loops/prd.sh`, `loops/land.sh`, `loops/lib.sh`, `loops/prompt.sh`, `loops/dispatch`, `loops/ask`, `ci/candidate`, `ci/promote` | Held to be rethought (the user, 2026-11-28): written for Caretook's dev and staging branches, which Risa doesn't have (main is the only trunk). Items RISA-404, RISA-430, RISA-436, RISA-584; RISA-241 moved to fixes-bug. Cut from orchestration-3. |
| `self-recovery-3` | done | — | `backlog/registry`, `loops/prompts/plan.sh`, `loops/sample-project/prompt-golden.txt`, `loops/rotate`, `loops/rm.sh`, `loops/new.sh`, `loops/run-log`, `loops/dispatch`, `loops/land-idle`, `loops/finish` | Replan state (RISA-998), the land-idle backstop (RISA-1040) and a background-session spike for self-recovery-4 |
| `self-recovery-5` | done | `self-recovery-4` | `loops/headless.mjs`, `loops/machine.mjs`, `loops/session.sh`, `loops/slice-session`, `loops/slice-context`, `loops/slice-handoff`, `loops/new.sh`, `loops/workers.mjs`, `loops/watch.mjs`, `loops/rotate`, `loops/prompt.sh`, `loops/docs/loop.md`, `loops/docs/orchestrator.md` | — |
| `self-recovery-6` | done | `self-recovery-5`, `asks-relay` | `loops/job`, `bin/risa`, `loops/docs/recovery.md`, `loops/docs/loop.md`, `loops/prompts/orchestrator.sh`, `loops/prompts/slice.sh`, `loops/prompts/backlog.sh`, `loops/prompts/hotfix.sh`, `loops/prompts/inbox.sh`, `loops/sample-project/prompt-golden.txt` | RISA-913; headless-slice prompt templates, the dispatcher's handling of slice records, risa --help lines (plans/self-recovery-5-prd.md, Out of scope) |
| `risa-next-5` | done | — | `loops/config`, `loops/setup`, `loops/install`, `loops/pin`, `bin/risa`, `loops/docs/project-config.md`, `README.md`, `LICENSE`, `CHANGELOG.md`, `package.json` | — |
| `risa-next-5-2` | done | `risa-next-5` | `loops/host`, `loops/open-session.sh`, `loops/ask.mjs`, `loops/autostart`, `README.md`, `CHANGELOG.md` | — |
| `fixes-nit` | standing | — | — | Standing fixes topic for small tidies users won't notice (plans/fixes-rules.md); added 2026-11-28 on the user's word so its items get a lane. |
| `fixes-bug-later` | standing | — | — | Fixes in Risa's repo that can wait: real but rare or cosmetic-adjacent, below the planned topics. Risa-only triage rule (docs/backlog.md), the user 2026-11-28. |
| `queue-tender` | done | `asks-relay`, `fleet-placement` | `loops/tend`, `loops/ask.mjs`, `loops/asks.mjs`, `loops/ask-tender.test.mjs`, `loops/prd.sh`, `loops/prompt.sh`, `loops/prompts/tender.sh`, `loops/tender`, `loops/session.sh`, `loops/open-session`, `loops/keep-alive.mjs`, `loops/dispatch.mjs`, `loops/dispatch-tender.test.mjs`, `loops/prompts/backlog.sh`, `loops/prompt.test.mjs`, `loops/sample-project/prompt-golden.txt`, `loops/docs/machinery.md` | — |
| `research-store` | done | — | `backlog/inbox-store`, `loops/research`, `bin/risa`, `loops/prompts/backlog.sh`, `loops/sample-project/prompt-golden.txt`, `loops/docs/inbox.md`, `CHANGELOG.md` | — |
| `fixes-ui` | standing | — | — | — |
| `asks-relay-2` | done | `asks-relay`, `fleet-placement` | `loops/asks.mjs`, `loops/ask.mjs`, `loops/prd.sh`, `loops/dispatch.mjs`, `loops/prompts/backlog.sh`, `loops/sample-project/prompt-golden.txt`, `loops/asks.test.mjs`, `loops/ask.test.mjs`, `loops/asks-tidy-tick.test.mjs`, `loops/prompt.test.mjs` | — |
| `ci-churn-2` | done | `ci-churn` | `ci/write-verdict.mjs`, `ci/tier-data.mjs`, `loops/check-plan.mjs`, `loops/landed.mjs`, `loops/lib.sh`, `loops/test-quarantine`, `vitest.config.mjs`, `risa.json`, `.github/workflows/ci.yml`, `ci/workflow.test.mjs` | — |
| `fleet-placement-2` | — | `fleet-placement`, `private-planning-3` | `loops/fleet-queue.mjs`, `loops/fleet.mjs`, `loops/prd.sh`, `loops/dispatch-context.mjs`, `loops/dispatch-stuck.mjs`, `loops/land-idle.mjs`, `loops/dispatch.mjs`, `loops/fleet-queue.test.mjs`, `loops/fleet-away.test.mjs`, `loops/fleet-reopen.test.mjs`, `loops/dispatch-place.test.mjs` | — |
| `fleet-placement-3` | — | `fleet-placement-2` | — | — |
| `ci-churn-3` | done | `ci-churn` | `loops/land-batch`, `loops/land-candidate`, `loops/land.sh`, `loops/land-journal.mjs`, `loops/config.mjs`, `risa.json`, `loops/docs/project-config.md`, `loops/docs/machinery.md` | — |
| `self-recovery-7` | — | `self-recovery-6`, `fleet-placement` | `loops/headless.mjs`, `loops/machine.mjs`, `loops/session.sh`, `loops/drain.mjs`, `loops/resume.mjs`, `loops/job`, `loops/tidy-cli.mjs`, `loops/dispatch.mjs`, `loops/prompts/orchestrator.sh`, `loops/prompts/backlog.sh`, `loops/sample-project/prompt-golden.txt`, `loops/prd.sh` | — |
| `private-planning-4` | — | `private-planning-3` | `backlog/plans-move.mjs`, `backlog/plans-move.test.mjs`, `backlog/backlog-move.mjs`, `backlog/backlog-move.test.mjs`, `backlog/backlog.mjs`, `loops/docs/inbox.md`, `CHANGELOG.md` | — |
| `web-console-2` | done | `web-console` | — | RISA-1216; part 2 of the console |

## Summary

<!-- Generated by `risa backlog` on every write: don't edit this table by hand. -->

| Id | Type | Status | PRD | Owner | Title |
| -- | ---- | ------ | --- | ----- | ----- |
| RISA-404 | feature | triaged | staging-ship |  | One command to ship dev to staging: push dev, open the dev into staging PR, wait for Codex's review, triage its findings into the backlog (verified against the code, duplicates noted on the existing item), merge the PR when nothing is a blocker, and notify the user only when something is |
| RISA-429 | change | live | asks-relay-2 | prd/asks-relay-2 | Asks queue hygiene: reports that go stale are re-checked or expire, answered asks are archived, and an ask whose session has died still reaches the user |
| RISA-430 | feature | triaged | staging-ship |  | Codex findings on a PRD pull request become backlog items by tool: verified against the code, duplicates noted on the existing item, as B-404 does for the staging PR |
| RISA-436 | feature | triaged | staging-ship |  | A to-test report for a staging ship, like the landing reports of B-410 |
| RISA-584 | chore | triaged | staging-ship |  | Backlog prompt: "deploy staging" trigger that promotes dev and notifies my phone |
| RISA-1036 | plan | live | queue-tender | prd/queue-tender | A queue-tender role: a session whose only job is keeping the lanes moving (nudging stalled orchestrators, closing idle topics, restarting the dispatcher, reordering by the user's priorities), acting on its own and asking the user only when an action risks major work, data or something critical; today the backlog session does this between other work |
| RISA-1191 | bug | triaged | self-recovery-4 |  | risa context CLI says 'isn't in a session' in a headless session's shell (RISA_SESSION_PID empty) |
| RISA-1192 | bug | live | fixes-bug | prd/fixes-bug | The fleet digest drops report text: risa fleet and risa fleet brief show caretook's ~240 reports… |
| RISA-1194 | feature | in-progress | fleet-placement-2 | prd/fleet-placement | Machine- and account-agnostic dispatch: one global queue from the fleet ranks across projects; each… |
| RISA-1197 | bug | live | fixes-bug | prd/fixes-bug | Dispatcher restarts a closed topic (from caretook, v0.3.0): an orchestrator that closes its topic… |
| RISA-1198 | feature | live | private-planning | prd/private-planning | Private planning, part 1: a per-project setting keeps the backlog, the PRD registry and research in… |
| RISA-1199 | feature | in-progress | private-planning-2 | prd/private-planning-2 | Private planning, part 2: with the same setting, PRDs and plans live in the private store, a record… |
| RISA-1200 | bug | live | fixes-bug | prd/fixes-bug | risa bye can't end a PRD orchestrator session whose worktree is already gone (from caretook,… |
| RISA-1201 | feature | live | planner-context | prd/planner-context | Planners delegate exploration and landing to save context |
| RISA-1202 | plan | triaged | self-recovery-7 |  | Long work as jobs, part 2: side agents as headless sessions (risa job agent, a side kind the machine config lists), triggers the dispatcher fires (re-arming a job a reboot left lost, time triggers), the dispatcher's usage kill, account swap and reopen for headless slice records, job cleanup in risa tidy, and the risa --help lines for risa job, slice --restart and watch --handoff |
| RISA-1203 | chore | inbox | fixes-tooling |  | risa.json: land.batchWindow 15 once an installed release knows the key |
| RISA-1204 | bug | live | fixes-tooling | prd/fixes-tooling | loops/land-gate.test.mjs is flaky: it failed once in a slice check on a docs-only change, then passed |
| RISA-1205 | bug | live | fixes-bug | prd/fixes-bug | risa rm can't mark a closed topic done when its plan has no slice table, and needs a worktree to land a docs tail |
| RISA-1206 | bug | live | fixes-bug | prd/fixes-bug | Backlog commit throws on a held .git/index.lock and leaves the main checkout's index stale |
| RISA-1207 | feature | live | private-planning-3 | prd/private-planning-3 | Private planning, part 3: the writers put PRDs and plans in the store (the planner's landing, the orchestrator's Status saved there, status-trim, fixes topics' appended slices, a PRD worktree pulled at start), the readers in land.sh, rm.sh, landed.mjs and dispatch.mjs read through the plan's home, risa backlog to-store moves the existing plans, and the docs. After part 2. |
| RISA-1208 | bug | live | fixes-tooling | prd/fixes-tooling | Risa sessions get no permission rules, so auto mode refuses their own lifecycle commands |
| RISA-1209 | bug | live | fixes-tooling | prd/fixes-tooling | risa check's silence limit counts time queued for a browser lease |
| RISA-1210 | bug | live | fixes-tooling | prd/fixes-tooling | backlog-lock.test.mjs 'two waiters on a stale lock' still flakes in CI after RISA-1173 |
| RISA-1211 | bug | live | fixes-tooling | prd/fixes-tooling | Two waiters on a crashed taker's stale lock guard: the slower one's rmdir can remove the guard the faster one just made |
| RISA-1212 | bug | live | fixes-tooling | prd/fixes-tooling | dispatch.mjs's takeover guard may have the stale-guard rmdir race RISA-1211 fixed in the backlog locks |
| RISA-1213 | bug | live | fixes-tooling | prd/fixes-tooling | dispatch.mjs takeLock judges a takeover guard's age by Date.now(), not the filesystem's clock as the backlog locks do (RISA-1210) |
| RISA-1214 | feature | in-progress | private-planning-4 | prd/private-planning-4 | Private planning, part 4: risa backlog to-store moves a project's existing PRDs, plans and histories into the store (a project already on inbox.planning too), skipping a topic that is running or being planned (a prd/ or plan/ branch) and naming it, so no topic is both in the store and the repo; a rerun moves the skipped ones. After part 3. |
| RISA-1215 | feature | in-progress | web-console | prd/web-console | Risa web interface, installed as a PWA with web push: answer asks, see the fleet's live state, and chat with the backlog session, from the phone instead of the Claude iPhone app |
| RISA-1216 | feature | dropped | web-console-2 |  | Risa console, part 2: send a message to any running Risa agent from the console (delivered by its hook on its next tool call; one waiting in the background gets it when it wakes), and start the console at login and after a reboot, so web push keeps running. After web-console (RISA-1215). |
| RISA-1217 | feature | triaged | fleet-placement-3 |  | Fleet placement, part 3: move a running lane to another machine at rotation (its prd/ and slice branches pushed to origin, the claim moved, the worktree made from origin's branch) and placed planners (a planner on another machine, its plan branch landed through origin). After fleet-placement-2. |
| RISA-1218 | bug | live | fixes-bug | prd/fixes-bug | With inbox.planning on, an unreachable store reads as empty: planHome calls a store topic a repo topic, plans pull prints nothing to pull without a warning, and pull --new in a plan worktree starts a new store topic for one the store already holds |
| RISA-1219 | bug | triaged | fixes-tooling |  | land-unsynced.test.mjs 'a failure that is all dev's lands unsynced' times out at 20s under full-suite load |
| RISA-1220 | bug | triaged | fleet-placement-2 |  | Away from home, the resume step can stall a claimed lane behind an unclaimed limited session: it opens one session a tick, the home gate holds the unclaimed one, and the claimed lane marked resuming isn't reopened |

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

- status: live
- prd: asks-relay-2
- owner: prd/asks-relay-2
- commit: 4c952ec2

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

### RISA-1036 · plan · A queue-tender role: a session whose only job is keeping the lanes moving (nudging stalled orchestrators, closing idle topics, restarting the dispatcher, reordering by the user's priorities), acting on its own and asking the user only when an action risks major work, data or something critical; today the backlog session does this between other work

- status: live
- prd: queue-tender
- owner: prd/queue-tender
- commit: d6adf533

- 2026-11-28 (Robert Bo Davis): The user, 2026-11-28, beside the keep-queues-moving rule now held by the backlog session. asks-relay already plans the backlog session as go-between for every agent's questions; its planner weighs a separate queue-tender against folding this into the backlog role, alongside RISA-1033 and RISA-1034's stall detection.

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

### RISA-1194 · feature · Machine- and account-agnostic dispatch: one global queue from the fleet ranks across projects; each…

- status: in-progress
- prd: fleet-placement-2
- owner: prd/fleet-placement
- commit: d21ee6b9

- 2026-11-29 (Robert Bo Davis): From the inbox: Machine- and account-agnostic dispatch: one global queue from the fleet ranks across projects; each machine's dispatcher publishes its capacity (load, free slots, set-up projects, capability tags) and claims the top start it can run by a compare-and-swap in the inbox store with a heartbeat lease; each start opens on the account with the most headroom; a home becomes a preference; a running lane moves only at rotation; a per-machine readiness check per project (inbox key 91a96a7f3622)
- 2026-11-29 (Robert Bo Davis): The user, 2026-11-29: 'Is there a path to machine/account agnostic dispatch? Where one dispatcher runs and is aware of all the machine. All code for all projects is installed on all machines. The dispatcher looks at the cross project priority list, choose the machine with the lowest load or an open spot, and the claude account with the most room to spare and fills the slot?' Filed as fleet-placement after asks-relay on the user's pick. Caretook's checkout on NacMacFeegle (~/git/caretook/caretook.com) is in machine.json with work off.
- 2026-11-29 (plan/fleet-placement): Planned as fleet-placement (6 slices: readiness, machine records, claims, account per start and per lane, the home's claims and offers); placement away from home, moving a lane at rotation and placed planners go to fleet-placement-2 (ask a207).
- 2026-11-29 (prd/fleet-placement): fleet-placement slice 1 merged (74575ea0): risa ready readiness per project
- 2026-11-29 (prd/fleet-placement): fleet-placement done at its last wave (PR #155); stays in-progress for fleet-placement-2 (placement away from home)
- 2026-11-29 (plan/fleet-placement-2): Planned as fleet-placement-2 (2026-11-29, 4 slices: the queue and risa fleet queue; rotation, then reopen, ask and resume of a claimed lane away from home; placement). Moving a lane at rotation and placed planners cut to fleet-placement-3. Skeptics s95 (send-back), s96 (go).

### RISA-1197 · bug · Dispatcher restarts a closed topic (from caretook, v0.3.0): an orchestrator that closes its topic…

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 766f0145

- 2026-11-29 (Robert Bo Davis): From the inbox: Dispatcher restarts a closed topic (from caretook, v0.3.0): an orchestrator that closes its topic without risa rm or flags+=done leaves the row planned, and the pick restarts it. Caretook's med-intervals landed all 6 waves by 06:43 2026-11-29; its close-out commit (docs status 'Topic closed') stayed unlanded, so landedWhy() in dispatch-pick.mjs saw +1 ahead and at 18:21 logged 'start med-intervals: planned, and nothing stops it'; the fresh session idled 30+ min holding a lane and blocking 4 After= topics. Fixes: (1) orchestrator close-out sets flags+=done and runs rm itself, or refuses to end with the row still planned; (2) the pick treats a topic whose plan says every wave landed, or whose only unlanded commits are docs, as closed; (3) a restarted topic with no runnable slice closes out instead of idling. Caretook wants word when it ships. (inbox key 5620d8abdd5d)
- 2026-11-29 (Robert Bo Davis): From caretook (m16): wrong behaviour, a closed topic restarted and held a lane, so fixes-bug. Kin of RISA-1193 (idle lanes). Tell caretook when it ships.
- 2026-11-29 (Robert Bo Davis): Landed in main as 0b9c35d0 (PR #161). At the next release tag (the one cut after private planning lands): risa message caretook that the tag carries this fix.

### RISA-1198 · feature · Private planning, part 1: a per-project setting keeps the backlog, the PRD registry and research in…

- status: live
- prd: private-planning
- owner: prd/private-planning
- commit: 3bca3613

- 2026-11-29 (Robert Bo Davis): From the inbox: Private planning, part 1: a per-project setting keeps the backlog, the PRD registry and research in the private inbox store instead of the code repo, so a public repo carries no planning and main loses its backlog-commit churn (over half of main's commits last week were docs/chore). Old history stays as it is; no rewrite. (inbox key ecf5a2f7f11b)
- 2026-11-29 (Robert Bo Davis): The user, 2026-11-29: file both topics; it comes before the next project joins the fleet. Topic: planning files move from the code repo to the private store.

### RISA-1199 · feature · Private planning, part 2: with the same setting, PRDs and plans live in the private store, a record…

- status: in-progress
- prd: private-planning-2
- owner: prd/private-planning-2
- commit:

- 2026-11-29 (Robert Bo Davis): From the inbox: Private planning, part 2: with the same setting, PRDs and plans live in the private store, a record per topic; the orchestrator writes its Status hand-over there instead of on the PRD branch; the docs budget and heading checks read the store. After part 1. (inbox key 46e12b8fcd1a)
- 2026-11-29 (Robert Bo Davis): The user, 2026-11-29: file both topics, before the next project joins the fleet.

### RISA-1200 · bug · risa bye can't end a PRD orchestrator session whose worktree is already gone (from caretook,…

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: ffbd4583

- 2026-11-29 (Robert Bo Davis): From the inbox: risa bye can't end a PRD orchestrator session whose worktree is already gone (from caretook, 2026-11-29): after risa rm removed the topic's worktree, the orchestrator's 'bye' couldn't run risa bye, said 'this session ends' and stayed idle until the user closed the tab. risa land <topic> --local also refuses with no worktree (it asks for risa sync --force and risa check inside the missing worktree), so a leftover docs commit had to be cherry-picked by hand. Expected: bye and land handle a removed worktree, taking the verdict from the branch and registry, then end the session. (inbox key 43f2f555c2a9)
- 2026-11-29 (Robert Bo Davis): From caretook (m17): wrong behaviour at close-out, so fixes-bug. Kin of RISA-1197 (closed topic restarted). Tell caretook when it ships.
- 2026-11-29 (Robert Bo Davis): Landed in main as 0b9c35d0 (PR #161). At the next release tag (the one cut after private planning lands): risa message caretook that the tag carries this fix.

### RISA-1201 · feature · Planners delegate exploration and landing to save context

- status: live
- prd: planner-context
- owner: prd/planner-context
- commit: 8baa6010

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
- 2026-11-29 (Robert Bo Davis): User (2026-11-29): cut the release after private planning lands; one tag carries land.batchWindow and inbox.planning.

### RISA-1204 · bug · loops/land-gate.test.mjs is flaky: it failed once in a slice check on a docs-only change, then passed

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 9e39248b

- 2026-11-29 (prd/private-planning): Seen 2026-11-29 in private-planning slice 5's fix check (commit 1a1acfde, docs only); no failure output kept.
- 2026-11-29 (prd/private-planning): Also 2026-11-29, full pnpm test on prd/private-planning 0ef98344 (docs only): land-gate 'a dev brake refuses naming its item…' timed out (21 s) and land-batch 'prints fallback with why when the outcome falls back' got 'fallback prd/a is in no batch' instead of 'fallback a batch of one'; both files pass alone (62/62).

### RISA-1205 · bug · risa rm can't mark a closed topic done when its plan has no slice table, and needs a worktree to land a docs tail

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 489884bb

- 2026-11-29 (prd/fixes-bug): From fixes-bug wave 25 (slices 64, 65): landedTopics now reads a no-table plan with code landed as finished (RISA-1197), but rm.sh's slices-left path still refuses ('has no _Status_ slice table', loops/rm-done.test.mjs), and rm refuses with no worktree ('no worktree at $dir'), so land's hint for a Markdown tail is 'risa start <topic> && risa rm <topic>'. Make rm agree with landedTopics and land a docs tail from the branch without a worktree.

### RISA-1206 · bug · Backlog commit throws on a held .git/index.lock and leaves the main checkout's index stale

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: 5776a2bd

- 2026-11-29 (Robert Bo Davis): From the inbox: From caretook (v0.4.0): risa backlog prd move hit .git/index.lock held by another git process at commitContents' update-index (backlog/backlog.mjs:337). The commit had landed, but it threw and left the index stale (plans/backlog.md MM, working file equal to the trunk). Caretook repaired it with git add after checking the file matched HEAD. Fix: retry update-index on the lock, or repair the index before throwing. (inbox key 1f26aefc871c)
- 2026-11-29 (Robert Bo Davis): From caretook (2026-11-29): wrong state left in the index after a commit that landed, so fixes-bug. Tell caretook when a release ships it.

### RISA-1207 · feature · Private planning, part 3: the writers put PRDs and plans in the store (the planner's landing, the orchestrator's Status saved there, status-trim, fixes topics' appended slices, a PRD worktree pulled at start), the readers in land.sh, rm.sh, landed.mjs and dispatch.mjs read through the plan's home, risa backlog to-store moves the existing plans, and the docs. After part 2.

- status: live
- prd: private-planning-3
- owner: prd/private-planning-3
- commit: 5c11d845

- 2026-11-29 (plan/private-planning-2): Cut from RISA-1199 by the private-planning-2 planner (2026-11-29): part 2 built the plan's home, risa backlog plans pull/save and the readers off running topics' hot files, inert until this part. RISA-1199's 'docs budget and heading checks read the store' was read as the plan's own size checks (anchors, check-plan --plan), which read the pulled copy: docs:budget and docs:headings read no plan. Mind: the move must leave no topic both in the store and the repo (a pulled tracked file shows modified).
- 2026-11-29 (plan/private-planning-3): Planned by private-planning-3 (2026-11-29): six slices (plans pull --new; new's PRD and plan worktree pulls; the save rule in the orchestrator and plan prompts; land, rm and landed.mjs, dispatch's publishedPlan read a store topic). The move of the existing plans was cut to RISA-1214 (private-planning-4).

### RISA-1208 · bug · Risa sessions get no permission rules, so auto mode refuses their own lifecycle commands

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 015de16e

- 2026-11-29 (Robert Bo Davis): From the inbox: loops/context-settings.json, the settings every Risa session opens with, carries only hooks and no permissions.allow. In auto mode the safety classifier then judges each command by its look and refuses risa rm <topic> (worktree and branch removal) in an unattended orchestrator, so a finished PRD sits idle holding a lane until the user approves it (fleet-placement, 2026-11-29). The same is likely behind backlog sessions' denied pushes of main. Fix: add an allow list of Risa's own lifecycle commands (risa rm, risa land, risa end, risa rotate, the backlog push of the trunk) to the session settings, scoped to Risa's commands only; document it in machinery. (inbox key f296c6caddbf)
- 2026-11-29 (Robert Bo Davis): User (2026-11-29): go ahead. Wrong behaviour in Risa's tooling (sessions stall), fixes-tooling.

### RISA-1209 · bug · risa check's silence limit counts time queued for a browser lease

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: c2c97534

- 2026-11-29 (Robert Bo Davis): From the inbox: From caretook's prd-fixes-ui (2026-11-29): slice 141's quick check (caretook commit accb5eed3) was killed as a hang (exit 124, 798 s) in its components step while both browser leases were held by main's web:components. No test failed; the same file then passed 33/33 alone. Fix: time spent waiting for a browser lease doesn't count as silence. (inbox key 3d42b9164eca)
- 2026-11-29 (Robert Bo Davis): From caretook (2026-11-29): a false hang kill in the check, fixes-tooling. Tell caretook when a release ships it.

### RISA-1210 · bug · backlog-lock.test.mjs 'two waiters on a stale lock' still flakes in CI after RISA-1173

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 8ca04460

- 2026-11-29 (prd/queue-tender): RISA-1173 (archived) covered this test. It failed again on prd/queue-tender 0c2d38cd (run 46334128511) after passing on the same branch one run earlier; the only change between the two was loops/dispatch.mjs. Looks like a remaining race in the stale-lock waiter test.
- 2026-11-29 (slice/fixes-tooling/87): Real lock bug, not test timing: the failing test in run 46334128511 was loops/backlog-lock.test.mjs (lib.sh), failing in about 1 s on the first run and again on the rerun on the same runner. Both locks compared mtimes with the system clock, so file times more than 10 s behind date made a live takeover guard look crashed, and two waiters both took the lock. Reproduced with a 15 s date shim. Fixed in slice 87 (48ea4199): ages are measured on the file clock via a probe file.

### RISA-1211 · bug · Two waiters on a crashed taker's stale lock guard: the slower one's rmdir can remove the guard the faster one just made

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: d69b347a

- 2026-11-29 (prd/fixes-tooling): Found by slice 87 (RISA-1210): both lib.sh with_backlog_lock and backlog/lock.mjs judge a crashed guard old in two waiters at once; the slower rmdir removes the faster one's fresh guard, so both hold the lock. Needs a crashed guard plus concurrent waiters.

### RISA-1212 · bug · dispatch.mjs's takeover guard may have the stale-guard rmdir race RISA-1211 fixed in the backlog locks

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: 5cc6cc94

- 2026-11-29 (prd/fixes-tooling): Found by slice 88 (RISA-1211): loops/dispatch.mjs (~731) removes an old takeover guard as a crashed taker's, the same rule that let two waiters both hold the backlog lock; check and fix it the same way (owner file in the guard).

### RISA-1213 · bug · dispatch.mjs takeLock judges a takeover guard's age by Date.now(), not the filesystem's clock as the backlog locks do (RISA-1210)

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: dce0f088

- 2026-11-29 (prd/fixes-tooling): Found by slice 89 (RISA-1212): loops/dispatch.mjs guardOld compares Date.now() with the owner file's mtime; a skewed filesystem clock can misjudge a guard stale or fresh. Mirror backlog/lock.mjs fsNow (probe file).

### RISA-1214 · feature · Private planning, part 4: risa backlog to-store moves a project's existing PRDs, plans and histories into the store (a project already on inbox.planning too), skipping a topic that is running or being planned (a prd/ or plan/ branch) and naming it, so no topic is both in the store and the repo; a rerun moves the skipped ones. After part 3.

- status: in-progress
- prd: private-planning-4
- owner: prd/private-planning-4
- commit:

- 2026-11-29 (plan/private-planning-3): Cut from RISA-1207 by the private-planning-3 planner (2026-11-29): part 3 turns the writers on and teaches land, rm, landed.mjs and dispatch.mjs; moving the existing plans is this part. Mind: to-store today refuses once inbox.planning is set; part 3 leaves status-trim's code unchanged (it edits the pulled copy).

### RISA-1215 · feature · Risa web interface, installed as a PWA with web push: answer asks, see the fleet's live state, and chat with the backlog session, from the phone instead of the Claude iPhone app

- status: in-progress
- prd: web-console
- owner: prd/web-console
- commit:

- 2026-11-29 (Robert Bo Davis): User (2026-11-29): "We need to talk about a web interface for riza in the morning with an installed PWA. The claude iphone app is painful." User (2026-11-29): "installed pwa if it will give me push. all three. go ahead and get a planner working on it on hold." Context from the backlog session: iOS 16.4+ gives Home Screen web apps Web Push (VAPID, Apple push service), no Apple developer account; needs HTTPS the phone reaches (proposed: tailnet-only via tailscale serve, plus a login, since it can act on the fleet); push permission needs a tap in the installed app; pushes from the ask hook (RISA_ASK_NOTIFY). Verify current iOS limits before planning. "All three" = asks to answer, fleet state, chat with the backlog session. Plan it, land the plan held: the build waits for the user.
- 2026-11-29 (Robert Bo Davis): User (2026-11-29): "I also need to be able to see total context at a glance all the time for any chat i'm looking at. And the ability to see and interact with all risa based agents running"
- 2026-11-29 (Robert Bo Davis): User (2026-11-29): "List of agents should have total context use as well for a quick glance"

### RISA-1216 · feature · Risa console, part 2: send a message to any running Risa agent from the console (delivered by its hook on its next tool call; one waiting in the background gets it when it wakes), and start the console at login and after a reboot, so web push keeps running. After web-console (RISA-1215).

- status: dropped
- prd: web-console-2
- owner:
- commit:

- 2026-11-29 (plan/web-console): Cut from RISA-1215 by the web-console planner (2026-11-29): the item's 'interact with all risa based agents running' beyond answering their asks and reading their conversations, which part 1 does; part 1 sends only to backlog sessions.
- 2026-11-29 (plan/web-console): Also from RISA-1215 (the user, 2026-11-29, a290): answering and dismissing asks in the app, which part 1 leaves out: 'I don't want to answer them in app (yet)'.
- 2026-11-29 (Robert Bo Davis): Amended (the user, 2026-11-29, on the hold question: 'Can we get "asks" click button style interface in the chat in the first version?'): part 1 now answers questions from cards in the backlog chat; what stays here is answering and dismissing on the Asks tab.

### RISA-1217 · feature · Fleet placement, part 3: move a running lane to another machine at rotation (its prd/ and slice branches pushed to origin, the claim moved, the worktree made from origin's branch) and placed planners (a planner on another machine, its plan branch landed through origin). After fleet-placement-2.

- status: triaged
- prd: fleet-placement-3
- owner:
- commit:

- 2026-11-29 (plan/fleet-placement-2): Cut from RISA-1194 by the fleet-placement-2 planner (2026-11-29): a PRD stays small.

### RISA-1218 · bug · With inbox.planning on, an unreachable store reads as empty: planHome calls a store topic a repo topic, plans pull prints nothing to pull without a warning, and pull --new in a plan worktree starts a new store topic for one the store already holds

- status: live
- prd: fixes-bug
- owner: prd/fixes-bug
- commit: ecbb4952

- 2026-11-29 (prd/private-planning-3): Found by slice 2 of private-planning-3: inbox.repo pointing at a missing store makes the store read return nothing quietly. Proposal: a store read that fails (clone/fetch error) is an error to planHome, so pull warns and --new refuses.
- 2026-11-29 (prd/private-planning-3): Moved from private-planning-3 at its last landing (18c1bf31) to fixes-bug: wrong behaviour, a small fix in plan-home's store read; the PRD's own scope is done.

### RISA-1219 · bug · land-unsynced.test.mjs 'a failure that is all dev's lands unsynced' times out at 20s under full-suite load

- status: triaged
- prd: fixes-tooling
- owner:
- commit:

- 2026-11-29 (prd/web-console): 2026-11-29, web-console post-sync quick check: timed out at 23.2s (limit 20s) in the full run; the file alone passes 45/45 in 200s. Flake under load.

### RISA-1220 · bug · Away from home, the resume step can stall a claimed lane behind an unclaimed limited session: it opens one session a tick, the home gate holds the unclaimed one, and the claimed lane marked resuming isn't reopened

- status: triaged
- prd: fleet-placement-2
- owner:
- commit:

- 2026-11-29 (prd/fleet-placement-2): Found by slice 3's agent (wave 2). Fix: limit resumePrep to lane sessions when away. Proposed for fleet-placement-2 (slice 4 or a fix); user reviews.
