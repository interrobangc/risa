# Plan: central-backlog

> Source PRD: [`plans/central-backlog-prd.md`](central-backlog-prd.md). User-story numbers (US) refer to it. Item RISA-794. Topic `central-backlog`.

## Hand-over

From the user, relayed by the backlog session (2026-11-28): "Can you ask them to handoff when it is safe for them to do so."

- **Done:** PRD and plan written and committed (three commits on `plan/central-backlog`). Skeptic s47 sent it back, the plan was reworked, and the retry s48 sent it back too. Those fixes (keeper before pins, handshake only while the keeper's backlog isn't held, slice 3 as one prompt block, US 6's lever) are committed. The row is flagged `hold` with its hot files set, and the `risa ask` for s48 is a109 (`--waits`), already pushed.
- **Left:**
  - Run `risa ask --wait a109` in the background and act on the answer. "Land with the fixes, still held": delete this section, land plain (`risa land plan/central-backlog -m "docs(central-backlog): PRD and plan for one backlog session per machine (RISA-794)"`), file the report, then `risa rm plan-central-backlog`. "Rework further": rework as it says, then land held. "Drop": ask the backlog session.
  - The report names the assumed rows (the handshake and the keeper rule first), both skeptics' changes, and that the topic is held: lift with `risa backlog prd set central-backlog flags-=hold`.

## Status

| Slice | Wave | State   | Merge into `prd/central-backlog` |
| ----- | ---- | ------- | -------------------------------- |
| 1     | 1    | planned | —                                |
| 2     | 2    | planned | —                                |
| 3     | 2    | planned | —                                |
| 4     | 3    | planned | —                                |

**From the user** (2026-11-28, relayed by the backlog session): "Can you ask them to handoff when it is safe for them to do so." Handed over at the a109 wait.

**Backlog:** claim RISA-794 as slice 1 starts; it is `done` when slice 4 lands.

## Architectural decisions

- **One module knows the rule.** `loops/central.mjs` (new) is the only code that decides the keeper and the served projects. The dispatcher and the prompt call it and never recompute any part of it.
- **No network on a read.** The module reads the homes file's last fetched copy (`fetch: false`), as `loops/peers.mjs` does, so a tick or a prompt render never waits on git.
- **Off is today.** With fewer than two served repos, every caller behaves byte for byte as now: no keep-alive line changes, and the prompt is unchanged (the sample golden renders with no machine config and must not change).
- **Each project on its own commands.** The prompt names each served project's `tool.backlog` and `tool.prd` from its own config, never the keeper's.
- **Hermetic tests:** temp repos and a temp `RISA_MACHINE_CONFIG`; never the real `~/.risa`.

## How to run this plan

- **Waves:** wave 1 is slice 1 (the module and `risa central`). Wave 2 runs slices 2 and 3 at once: slice 2 owns `loops/dispatch.mjs` and slice 3 owns `loops/prompts/backlog.sh`, and they share no file and no `Check:`. Wave 3 is slice 4 (the docs, after 2 and 3).
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing.
- **Other topics:** the row's hot files are `loops/central`, `loops/dispatch.mjs`, `loops/prompts/backlog.sh`, `loops/prd.sh`, `loops/docs/backlog.md`, `loops/docs/machinery.md` and `README.md`. Running topics:
  - Slice 1 (`loops/prd.sh`) and slice 4 (`loops/docs`, `README.md`) touch only `usage-aware-drain`'s hot files.
  - Slice 2 (`loops/dispatch.mjs`) touches only `usage-aware-drain`'s.
  - Slice 3 (`loops/prompts/backlog.sh`, under the `loops/prompt` prefix) touches only `fixes-perf`'s, and only as one added block.
  - No slice touches `flavor-packs`' (`loops/flavor`, `loops/captain`).

## Slice 1: The central module and `risa central`

Stack: no · Reads: loops/peers.mjs, loops/home.mjs, loops/machine.mjs, loops/sessions.mjs, backlog/inbox-store.mjs · Tests: integration · Blocked by: none · Check: loops/central.test.mjs

**User stories:** US 2, 8, 9.

**Build:** PRD _Implementation decisions_, _The central module_.

- `loops/central.mjs` (new): `centralOf(main, env, warn)` returns `{ on, keeper, served, self, left }`. It loads the machine config (unloadable: off, one warning), each repo's project config the way the peers module's `configOf` does (unloadable: left out, one warning), and each repo's work switch with `RISA_WORK_SELF` stripped, as the home module's `inboxKeeper` does. It reads the homes file's last copy through the inbox store with no fetch, as the peers module reads it: a repo homed on another machine is left out, and one without `inbox` counts as here. It picks the keeper first: the first repo with the work switch on and its home here. Only then does it leave out a repo whose `risaVersion` is older than the keeper's release: the keeper's own `risaVersion`, else, for a `tool.self` keeper, its checkout's `package.json` version, else no pin rule; `major.minor.patch` compared. Never the asking process's release. It marks `ownSession` from the repo's `.loops/.sessions/backlog.json` record being live, read the way the sessions module reads one. It names each repo by `storeNameOf` and takes `backlog` and `prd` from `config.tool`. Each repo left out goes into `left` with its reason.
- The module's CLI (`--main <m> [--json]`): the PRD's text and JSON forms.
- `loops/prd.sh`: a new `risa central` command that execs the module with `--main "$main"`, plus its help line.

**Acceptance criteria:**

- Integration test, a new `loops/central.test.mjs`: two work-on repos give `on`, the first as keeper, `self` true from its main and false from the other's. A work-off repo is not served. A repo homed on another machine (a temp store clone with a homes file) is not served, and one homed here is. One served repo, no machine config (`RISA_MACHINE_CONFIG` empty) and an unloadable machine config are all `on: false`. An unloadable repo config is left out with one warning. A repo pinning an older release than the keeper's own pin is in `left`, and one pinning the same or newer is served. Three repos pinning different releases give the same keeper and served set from each repo's main. A live `backlog` record in a served repo sets its `ownSession`.
- Same file: the CLI prints the keeper line, one line per served project (`a peer for now` on one with its own session live) and one per repo left out, `--json` round-trips the object, and a bad argument exits 2.

**Blocked by:** nothing. **Blocks:** 2, 3.

## Slice 2: Only the keeper's dispatcher keeps the backlog session

Stack: no · Reads: loops/keep-alive.mjs, loops/dispatch-fixture.mjs · Tests: integration · Blocked by: 1 · Check: loops/dispatch-central.test.mjs

**User stories:** US 1, 3, 9.

**Build:** PRD _Implementation decisions_, _The keep-alive_. In `loops/dispatch.mjs`'s tick, where `unready` is built for the keep-alive (beside `if (homeBlocked) unready.backlog = homeBlocked`), call `centralOf(p.main, env)` from slice 1's module.

- **As the keeper** (`on && self`): after the keep-alive decision, write `central: { pid, serves, at }` into its own state with `updateState` (not on `--dry-run`), but only when its backlog decision isn't held: no `unready.backlog`, not paused, not draining or limited, and not `stopped` in its keep-alive state. On any other tick, or when it is no longer the keeper, remove the entry.
- **Otherwise, with `on`:** read the keeper's state (`readState` on `pathsOf(keeper.main).state`) and its lock (`lockHolder` on the keeper's dispatch lock). Set `unready.backlog` to the PRD's `kept by …` reason only when the holder is live, equals `central.pid`, and `serves` names this project. Otherwise leave it unset and, on `--dry-run`, print the PRD's `keeps its own: …` line.
- A throw logs one `keep-alive backlog:` line and leaves `unready` as it was. Nothing else in the tick changes.

**Acceptance criteria:**

- Integration test, a new `loops/dispatch-central.test.mjs`, on the dispatcher fixture repo plus a second repo made with `makeRepo` (`loops/sample-project/repo.mjs`), both in a temp machine config:
  - The fixture repo as the keeper: `--once` writes `central` with both names into its state, and the backlog keep-alive opens as in `loops/dispatch-keep-alive.test.mjs`. A paused `--once` removes `central`.
  - The fixture repo as the second served repo:
    - With a live pid in the first repo's dispatch lock and that pid in its state's `central`, naming the fixture project: `--dry-run` prints `keep-alive backlog: kept by <first>'s dispatcher …` and `--once` opens no backlog session.
    - With no live lock holder, with a keeper state that has no `central` (an older release), or with one whose `serves` leaves the fixture project out: it opens its own, and `--dry-run` says which `keeps its own` reason applies.
  - The only repo: unchanged.
- `loops/dispatch-keep-alive.test.mjs` passes unchanged.

**Blocked by:** 1. **Blocks:** 4.

## Slice 3: The backlog prompt serves every project

Stack: no · Reads: loops/peers.test.mjs, loops/prompt-render.mjs · Tests: integration · Blocked by: 1 · Check: loops/central-prompt.test.mjs

**User stories:** US 4, 5, 6, 7.

**Build:** PRD _Implementation decisions_, _The prompt_. `loops/prompts/backlog.sh` is under fixes-perf's loops/prompt hot prefix, so all of this goes in **one new block**, placed after `messages_line` is set and before the final `cat`. The block overrides `first_line`, `messages_line` and `peer_line`, and the bye text it passes. No existing line is edited. In it, read `node "$(dirname "$0")/central.mjs" --main "$main" --json` (stderr dropped, failure means off), as the peer rule reads `peers.mjs`. When on and this checkout is the keeper:

- a **Projects you serve** line with each served project's name, main checkout, and backlog and prd commands, plus three rules: the subshell rule, the read-its-instructions-first rule, and the run-`risa central`-first rule (a project `a peer for now` is messaged, never written);
- the commands named for a served project are only those `v0.2.5` has (PRD _The prompt_);
- `first_line` runs `asks --short` in each served project;
- the `--guide` lines take the PRD's per-project catch-up, triage, what-runs-next and planning rules;
- `messages_line` names one `messages --wait` per served project;
- `peer_line` rebuilt without served names (filter the already-built list, never edit the loop);
- the bye line covers every served project.

When on and this checkout is served but isn't the keeper, add the one hand-opened line. When off, change nothing. Keep each added line short: the prompt's budget is its length.

**Acceptance criteria:**

- Integration test, a new `loops/central-prompt.test.mjs` (two `makeRepo` repos in a temp machine config, rendered with `prompt.sh backlog` and `--guide` as `loops/peers.test.mjs` renders its prompt case):
  - The keeper's prompt names both projects' main checkouts and commands, runs `asks --short` in both, and lists no served project among its peers.
  - The keeper's guide carries the per-project rules and the peer-for-now rule.
  - The other repo's prompt has the hand-opened line.
  - A single-repo machine config renders byte-equal to the render with `RISA_MACHINE_CONFIG` empty.
- `loops/prompt-golden.test.mjs` passes with `loops/sample-project/prompt-golden.txt` unchanged.

**Blocked by:** 1. **Blocks:** 4.

## Slice 4: The docs

Stack: no · Reads: plans/central-backlog-prd.md · Tests: none · Blocked by: 2, 3 · Check: none (Markdown: `pnpm format:check`, `pnpm docs:budget`, `pnpm docs:headings`) · Model: sonnet

**User stories:** US 1, 2.

**Build:** the PRD's _Notes_ are the source.

- `loops/docs/backlog.md`, _Deciding what's next_: one sentence saying that on a machine with several served projects one backlog session, the keeper's, serves them all (`{{prd}} central`), and orders each project's own table.
- `loops/docs/machinery.md`, _The dispatcher_: append to the keep-alive bullet that another repo's dispatcher leaves the backlog session to a live keeper whose state names it, and keeps its own otherwise.
- `README.md`: after the paragraph on the machine config, one sentence naming `risa central` and the move steps from the PRD's _Notes_.
- Trim as much as you add, to stay in the docs budget.

**Acceptance criteria:**

- `pnpm format:check`, `pnpm docs:budget` and `pnpm docs:headings` pass.
- Each of the three files names `central` once, and the PRD's _Notes_ steps are in `README.md`.

**Blocked by:** 2, 3. **Blocks:** nothing.
