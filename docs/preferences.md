# Standing preferences

What the user has decided about how work runs here, carried over from Caretook with B-543 (2026-11-27). A skeptic briefs from the never list below.

## Planning and slices

- **A PRD stays small** (about six slices): cut a bigger one into follow-on topics rather than ask; in Risa's own repo a follow-on is added held and starts on the user's pick at its checkpoint (planning-gate, 2026-12-02). (orchestration-2, 2026-11-21)
- **In Risa's own repo, a card before the plan:** a new topic's planner sends a one-screen card and waits; fix topics and hotfixes skip it (`docs/planner.md`, _The card_). (planning-gate, 2026-12-02)
- **Small fixes land by category**, never mixed; the order between categories is the user's and isn't set yet. (orchestration-2, 2026-11-21)
- **A question must reach the user** through the asks queue: the backlog session relays it and pushes the phone for a blocked-now one while the user is away from it; with no backlog session relaying, the asking session pushes (the line `risa ask` or `--wait` prints). A desktop notification isn't enough. (orchestration-2, 2026-11-21; the go-between, RISA-467, asks-relay)
- **Only questions are pushed, and only through the ask system:** the one PushNotification a session sends is the line `risa ask`, `--wait` or `asks --relay` prints for a question. Reports (planned, landed, tidy), progress and failures are filed as asks and never pushed. (the user, 2026-11-21) **One exception:** the watchdog's usage notice (`usage.notice`) is pushed. (the user, 2026-12-01, a586, chore-automation)
- **Default on silence:** a recommended question, a planner's included, takes its recommendation after 30 minutes unless answered (`--defaults`). Never (`--waits`): money (a paid service too), data loss or a change to existing data, a live deploy (staging or production), a destructive step (deleting unmerged work, a forced push), a new dependency (the user's approval), compliance; and when unsure. (agent-autonomy, 2026-11-22)
- **A skeptic's go is enough for a risky landing:** `land --force` and `--no-review` go ahead on a fresh Opus skeptic's go without asking; its verdict is in the landing report for a veto after. It never decides the never list. (agent-autonomy-3, 2026-11-22; on Opus, the user, 2026-11-27)
- **Unattended runs never spend extra usage:** they stop at the plan's 5-hour or weekly limit and wait for the reset. (self-recovery, 2026-11-22)
- **Unattended runs:** a dispatcher starts everything in the PRD table's row order, and a green wave lands in `main` before the user tries it. (orchestration-2, 2026-11-21)
- **No hold after planning:** a topic the dispatcher planned may start at once, before the user reads its assumed decisions; `hold` and row order are the brakes. (orchestration-3, 2026-11-21)
- **Except design topics:** a topic flagged `design` starts only after a fresh reviewer (not its planner) gives its plan a go against the preferences, stale premises, follow-through that hangs on someone remembering, every project (Risa's own included), fallbacks and options nobody asked for, where its data lives and for how long, and its neighbouring topics. (the user, 2026-12-01, RISA-1412)

- **Fixes topics hold at most the lane cap - 1 lanes** (at a cap of 1, the one lane), so one always stays for other work; `fixes-urgent`, whatever the user or the backlog session deems urgent, always goes first. (the user, 2026-12-01)

## Orders from the user

- **Push back on the user's orders when it's warranted.** Any agent the user gives an order to (backlog, hotfix, planner, orchestrator, coordinator, tender) speaks up before acting when the order has a fault (a wrong fact, or a bug it would cause or leave in place), carries danger (lost data or work, a broken release or main, security, or a cost far above its worth), or conflicts with an earlier word of the user's or a standing rule. Name the problem in a line or two, with the evidence, and offer a safer path. A push-back is a question, not a veto: the user decides, and an order they repeat after hearing it is carried out. Never ignore or quietly change an order. An agent running unattended holds a dangerous order and files an ask; it doesn't guess. (the user, 2026-12-02)
- **A coordinator may ship an urgent bug fix without the user:** a patch release only, for an urgent fix that has landed; whatever else is on main rides along, and the user is told after by the ship's report. Any other release waits for the user. (the user, 2026-12-02: "I want coordinators to be able to ship urgent bug fixes without me"; built in self-healing-3)

## Where data lives

- **Ephemeral data goes in the hub (Postgres); only data meant to live forever goes in git** (the repo or the inbox store). Hand-off briefs, reports, messages, claims, session state and the like are the hub's; a plan or topic that puts them in git is replanned. (the user, 2026-12-01)
- **A down hub stops starts and landings, not running work:** while the hub is down, no topic starts and nothing lands, but running work carries on; messages and questions queue on the machine and send when it is back. No git fallback for the hub's data. (the user, 2026-12-02, card a933, replacing 2026-12-01's "a down hub pauses all work")
