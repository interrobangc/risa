# Backlog tracker

Agents keep this file; you review it. **Add new things in [inbox.md](inbox.md)**, not here. Each item below came from an inbox line (or an agent), and has an id, a status, the PRD it belongs to, and notes.

**Statuses:** inbox (new, not triaged) → triaged (a PRD proposed: check it) → in-progress (claimed) → ready (done in its PRD branch) → landed (in `main`), or dropped.

## PRDs

The PRD registry: **row order is the priority**. Edit it only with `risa backlog prd` (`add`, `set`, `move`); `risa backlog prd list` shows each topic's state.

`Flags`: `hold` (waits on the user), `done`, `standing` (never finishes; runs while it has waiting items), `alone` (nothing else runs beside it). `After`: the topics it comes after. `Hot files`: repo path prefixes it shares.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| `web-console` | done | — | `loops/message.mjs`, `loops/messages.mjs`, `loops/context.mjs`, `loops/prompts/backlog.sh`, `loops/sample-project/prompt-golden.txt`, `loops/docs/backlog.md` | RISA-1215; plan it now, land the plan held (user, 2026-11-29: a planner on it, on hold) |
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
| `fixes-perf` | standing | — | `loops/check-plan.mjs`, `loops/check-plan.test.mjs` | Standing fixes topic for speed and load (plans/fixes-rules.md); added 2026-11-28 on the user's word so its items get a lane. |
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
| `self-recovery-7` | done | `self-recovery-6`, `fleet-placement` | `loops/headless.mjs`, `loops/machine.mjs`, `loops/session.sh`, `loops/drain.mjs`, `loops/resume.mjs`, `loops/job`, `loops/tidy-cli.mjs`, `loops/dispatch.mjs`, `loops/prompts/orchestrator.sh`, `loops/prompts/backlog.sh`, `loops/sample-project/prompt-golden.txt`, `loops/prd.sh` | — |
| `private-planning-4` | done | `private-planning-3` | `backlog/plans-move.mjs`, `backlog/plans-move.test.mjs`, `backlog/backlog-move.mjs`, `backlog/backlog-move.test.mjs`, `backlog/backlog.mjs`, `loops/docs/inbox.md`, `CHANGELOG.md` | — |
| `web-console-2` | done | `web-console` | — | RISA-1216; part 2 of the console |

## Summary

<!-- Generated by `risa backlog` on every write: don't edit this table by hand. -->

| Id | Type | Status | PRD | Owner | Title |
| -- | ---- | ------ | --- | ----- | ----- |
| RISA-404 | feature | triaged | staging-ship |  | One command to ship dev to staging: push dev, open the dev into staging PR, wait for Codex's review, triage its findings into the backlog (verified against the code, duplicates noted on the existing item), merge the PR when nothing is a blocker, and notify the user only when something is |
| RISA-430 | feature | triaged | staging-ship |  | Codex findings on a PRD pull request become backlog items by tool: verified against the code, duplicates noted on the existing item, as B-404 does for the staging PR |
| RISA-436 | feature | triaged | staging-ship |  | A to-test report for a staging ship, like the landing reports of B-410 |
| RISA-584 | chore | triaged | staging-ship |  | Backlog prompt: "deploy staging" trigger that promotes dev and notifies my phone |
| RISA-1191 | bug | triaged | self-recovery-4 |  | risa context CLI says 'isn't in a session' in a headless session's shell (RISA_SESSION_PID empty) |
| RISA-1194 | feature | in-progress | fleet-placement-2 | prd/fleet-placement | Machine- and account-agnostic dispatch: one global queue from the fleet ranks across projects; each… |
| RISA-1199 | feature | in-progress | private-planning-2 | prd/private-planning-2 | Private planning, part 2: with the same setting, PRDs and plans live in the private store, a record… |
| RISA-1202 | plan | live | self-recovery-7 | prd/self-recovery-7 | Long work as jobs, part 2: side agents as headless sessions (risa job agent, a side kind the machine config lists), triggers the dispatcher fires (re-arming a job a reboot left lost, time triggers), the dispatcher's usage kill, account swap and reopen for headless slice records, job cleanup in risa tidy, and the risa --help lines for risa job, slice --restart and watch --handoff |
| RISA-1203 | chore | inbox | fixes-tooling |  | risa.json: land.batchWindow 15 once an installed release knows the key |
| RISA-1214 | feature | live | private-planning-4 | prd/private-planning-4 | Private planning, part 4: risa backlog to-store moves a project's existing PRDs, plans and histories into the store (a project already on inbox.planning too), skipping a topic that is running or being planned (a prd/ or plan/ branch) and naming it, so no topic is both in the store and the repo; a rerun moves the skipped ones. After part 3. |
| RISA-1215 | feature | live | web-console | prd/web-console | Risa web interface, installed as a PWA with web push: answer asks, see the fleet's live state, and chat with the backlog session, from the phone instead of the Claude iPhone app |
| RISA-1217 | feature | triaged | fleet-placement-3 |  | Fleet placement, part 3: move a running lane to another machine at rotation (its prd/ and slice branches pushed to origin, the claim moved, the worktree made from origin's branch) and placed planners (a planner on another machine, its plan branch landed through origin). After fleet-placement-2. |
| RISA-1219 | bug | live | fixes-tooling | prd/fixes-tooling | land-unsynced.test.mjs 'a failure that is all dev's lands unsynced' times out at 20s under full-suite load |
| RISA-1220 | bug | triaged | fleet-placement-3 |  | Away from home, the resume step can stall a claimed lane behind an unclaimed limited session: it opens one session a tick, the home gate holds the unclaimed one, and the claimed lane marked resuming isn't reopened |
| RISA-1221 | bug | live | fixes-tooling | prd/fixes-tooling | stack.test.mjs 'refuse with the hook's line and the reset…' (RISA-1179) fails under full-suite load |
| RISA-1222 | bug | live | fixes-tooling | prd/fixes-tooling | lease.sh's lease_kill_tree signals children before their parent, so a shell in the tree can print 'Terminated: 15' under load |
| RISA-1223 | bug | live | self-recovery-7 | prd/self-recovery-7 | job tick: a lost agent job reads its group dead (the pid is session.sh's launcher), so a re-arm can open a second side session while the first lives |
| RISA-1224 | bug | ready | fixes-perf | prd/fixes-perf | check-plan's sliceWaves (loops/check-plan.mjs, depth() about line 504) is exponential in wave… |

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

### RISA-1191 · bug · risa context CLI says 'isn't in a session' in a headless session's shell (RISA_SESSION_PID empty)

- status: triaged
- prd: self-recovery-4
- owner:
- commit:

- 2026-11-29 (prd/self-recovery-4): Found by slice 2: context.mjs cli() (context, context --keep) still requires RISA_SESSION_PID; headless shells have it empty. Could match RISA_SESSION_ID against the record's sessionId via sessionPidFor.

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

### RISA-1199 · feature · Private planning, part 2: with the same setting, PRDs and plans live in the private store, a record…

- status: in-progress
- prd: private-planning-2
- owner: prd/private-planning-2
- commit:

- 2026-11-29 (Robert Bo Davis): From the inbox: Private planning, part 2: with the same setting, PRDs and plans live in the private store, a record per topic; the orchestrator writes its Status hand-over there instead of on the PRD branch; the docs budget and heading checks read the store. After part 1. (inbox key 46e12b8fcd1a)
- 2026-11-29 (Robert Bo Davis): The user, 2026-11-29: file both topics, before the next project joins the fleet.

### RISA-1202 · plan · Long work as jobs, part 2: side agents as headless sessions (risa job agent, a side kind the machine config lists), triggers the dispatcher fires (re-arming a job a reboot left lost, time triggers), the dispatcher's usage kill, account swap and reopen for headless slice records, job cleanup in risa tidy, and the risa --help lines for risa job, slice --restart and watch --handoff

- status: live
- prd: self-recovery-7
- owner: prd/self-recovery-7
- commit: a11e2f53

- 2026-11-29 (plan/self-recovery-6): Split from RISA-913 by the self-recovery-6 planner (2026-11-29): machine.mjs, dispatch.mjs and prd.sh are hot files of the running fleet-placement and fixes-tooling. Carry the risk from RISA-913's audit note: the usage kill (drain.mjs, KEPT_KINDS) would end a managed:true headless slice record. See plans/self-recovery-6-prd.md, Out of scope.
- 2026-11-30 (prd/self-recovery-7): slice 2 hand-off: dispatch.mjs limited tick skips its can't-read-process-table refusal when only unmanaged slices are live (harmless: no landing under a slice); swapOf builds expected only from live sessions, so a slice whose prd-<topic> isn't live falls back to its own role's account. Weigh in slice 5.
- 2026-11-30 (slice/self-recovery-7/5): slice 5 hand-off: dispatch.mjs jobStep runs node <HERE>/job.mjs tick --drain <facts.drain.state> (a swap hold counts as draining) after the drain step, paused or not, dry ticks too; dispatch-fixture.mjs copies every loops/job*.mjs (so job-agent.mjs and its imports must stay among the fixture's copied files, else every dispatch test gains a 'jobs: the job tick failed' line). Slice 2's notes weighed: no change needed for the job tick.

### RISA-1203 · chore · risa.json: land.batchWindow 15 once an installed release knows the key

- status: inbox
- prd: fixes-tooling
- owner:
- commit:

- 2026-11-29 (prd/ci-churn-3): From ci-churn-3 wave 4 (RISA-1118): installed v0.4.0 refuses risa.json with 'land: unknown key', and risa.json pins no risaVersion, so the key was held out of slice 6. Blocked on the release tag that carries the land schema (in main since ci-churn-3 wave 1). Add "land": { "batchWindow": 15 } to risa.json once that tag is installed.
- 2026-11-29 (Robert Bo Davis): Parked at inbox by the backlog session (2026-11-29) so no fixes-tooling lane opens on it before the tag: re-triage to fixes-tooling once a release with the land schema is installed on every machine.
- 2026-11-29 (Robert Bo Davis): User (2026-11-29): cut the release after private planning lands; one tag carries land.batchWindow and inbox.planning.

### RISA-1214 · feature · Private planning, part 4: risa backlog to-store moves a project's existing PRDs, plans and histories into the store (a project already on inbox.planning too), skipping a topic that is running or being planned (a prd/ or plan/ branch) and naming it, so no topic is both in the store and the repo; a rerun moves the skipped ones. After part 3.

- status: live
- prd: private-planning-4
- owner: prd/private-planning-4
- commit: 5294876e

- 2026-11-29 (plan/private-planning-3): Cut from RISA-1207 by the private-planning-3 planner (2026-11-29): part 3 turns the writers on and teaches land, rm, landed.mjs and dispatch.mjs; moving the existing plans is this part. Mind: to-store today refuses once inbox.planning is set; part 3 leaves status-trim's code unchanged (it edits the pulled copy).

### RISA-1215 · feature · Risa web interface, installed as a PWA with web push: answer asks, see the fleet's live state, and chat with the backlog session, from the phone instead of the Claude iPhone app

- status: live
- prd: web-console
- owner: prd/web-console
- commit: 5497fc1e

- 2026-11-29 (Robert Bo Davis): User (2026-11-29): "We need to talk about a web interface for riza in the morning with an installed PWA. The claude iphone app is painful." User (2026-11-29): "installed pwa if it will give me push. all three. go ahead and get a planner working on it on hold." Context from the backlog session: iOS 16.4+ gives Home Screen web apps Web Push (VAPID, Apple push service), no Apple developer account; needs HTTPS the phone reaches (proposed: tailnet-only via tailscale serve, plus a login, since it can act on the fleet); push permission needs a tap in the installed app; pushes from the ask hook (RISA_ASK_NOTIFY). Verify current iOS limits before planning. "All three" = asks to answer, fleet state, chat with the backlog session. Plan it, land the plan held: the build waits for the user.
- 2026-11-29 (Robert Bo Davis): User (2026-11-29): "I also need to be able to see total context at a glance all the time for any chat i'm looking at. And the ability to see and interact with all risa based agents running"
- 2026-11-29 (Robert Bo Davis): User (2026-11-29): "List of agents should have total context use as well for a quick glance"

### RISA-1217 · feature · Fleet placement, part 3: move a running lane to another machine at rotation (its prd/ and slice branches pushed to origin, the claim moved, the worktree made from origin's branch) and placed planners (a planner on another machine, its plan branch landed through origin). After fleet-placement-2.

- status: triaged
- prd: fleet-placement-3
- owner:
- commit:

- 2026-11-29 (plan/fleet-placement-2): Cut from RISA-1194 by the fleet-placement-2 planner (2026-11-29): a PRD stays small.

### RISA-1219 · bug · land-unsynced.test.mjs 'a failure that is all dev's lands unsynced' times out at 20s under full-suite load

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: a528523d

- 2026-11-29 (prd/web-console): 2026-11-29, web-console post-sync quick check: timed out at 23.2s (limit 20s) in the full run; the file alone passes 45/45 in 200s. Flake under load.

### RISA-1220 · bug · Away from home, the resume step can stall a claimed lane behind an unclaimed limited session: it opens one session a tick, the home gate holds the unclaimed one, and the claimed lane marked resuming isn't reopened

- status: triaged
- prd: fleet-placement-3
- owner:
- commit:

- 2026-11-29 (prd/fleet-placement-2): Found by slice 3's agent (wave 2). Fix: limit resumePrep to lane sessions when away. Proposed for fleet-placement-2 (slice 4 or a fix); user reviews.
- 2026-11-30 (prd/fleet-placement-2): Moved from fleet-placement-2 to fleet-placement-3 at wave 3's landing (ask a304, defaulted to the recommendation): fleet-placement-3 works the same resume/reopen region. Fix: limit resumePrep to lane sessions when away.

### RISA-1221 · bug · stack.test.mjs 'refuse with the hook's line and the reset…' (RISA-1179) fails under full-suite load

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: a528523d

- 2026-11-30 (prd/web-console): 2026-11-30, web-console post-sync quick check: failed at 7.6s in the full run; the file alone passes 24/24. Flake under load, like RISA-1219.
- 2026-11-30 (slice/fixes-tooling/92): slice 92: cause was browser.sh's kill_tree killing children before the parent; the watcher subshell reaped its TERMed sleep and printed 'Terminated: 15' on stderr under load (the test wants empty stderr). Fixed: parent-first over tree_pids. 6/6 failed under a 40-yes burner before, 8/8 pass after.

### RISA-1222 · bug · lease.sh's lease_kill_tree signals children before their parent, so a shell in the tree can print 'Terminated: 15' under load

- status: live
- prd: fixes-tooling
- owner: prd/fixes-tooling
- commit: e456e3cc

- 2026-11-30 (prd/fixes-tooling): 2026-11-30 (prd/fixes-tooling): slice 92 (RISA-1221) found browser.sh's kill_tree printing 'Terminated: 15' on stderr under load: children were signalled before the parent shell, which reaped one and reported it. Fixed there by signalling the parent first (as stop_tree does). lease.sh's lease_kill_tree has the same children-first order; no flake seen from it yet.

### RISA-1223 · bug · job tick: a lost agent job reads its group dead (the pid is session.sh's launcher), so a re-arm can open a second side session while the first lives

- status: live
- prd: self-recovery-7
- owner: prd/self-recovery-7
- commit: 2b82cb1f

- 2026-11-30 (prd/self-recovery-7): From slice 4's hand-off: an agent record's pid is the launcher's, gone once the session is up; tickActions' groupAlive should read the side session's isLive for kind agent. Fix before slice 6 lands, or in slice 6's wave.

### RISA-1224 · bug · check-plan's sliceWaves (loops/check-plan.mjs, depth() about line 504) is exponential in wave…

- status: ready
- prd: fixes-perf
- owner: prd/fixes-perf
- commit: 67942522

- 2026-11-30 (Robert Bo Davis): From the inbox: check-plan's sliceWaves (loops/check-plan.mjs, depth() about line 504) is exponential in wave count: it walks every Blocked by path with a copied seen set and no memo, about 3x per wave (14 waves 1.2 s; caretook's 21-wave i18n plan takes minutes of CPU). Reached by check-plan --plan and risa anchors through planBudget. Fix: memoize depth per slice, keep the cycle guard (don't cache a result computed inside a cycle), and add a test with a wide 20-wave plan. From caretook (m22). (inbox key 1a48eb76b6be)
- 2026-11-30 (Robert Bo Davis): CPU time grows exponentially with plan depth: memoize depth() per slice (fixes-perf)
