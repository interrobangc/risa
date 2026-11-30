# Plan: private-planning-2

> Source PRD: [`plans/private-planning-2-prd.md`](private-planning-2-prd.md). User-story numbers (US) refer to it. Items RISA-1199. Topic `private-planning-2`.

## Status

**From the user:** none yet.

| Slice | Wave | State  | Merge into `prd/private-planning-2` |
| ----- | ---- | ------ | ----------------------------------- |
| 1     | 1    | landed | 357b761a                            |
| 2     | 2    | landed | 7ea6506d                            |
| 3     | 2    | landed | 37e3e564                            |
| 4     | 3    | merged | 8d393bc0                            |
| 5     | 3    | merged | 9ef755a1                            |

**Landing mode:** run everything through (started run-through): start every ready slice, land each green wave, ask only real questions.

**Wave 1:** landed in main through PR #165 (2026-11-29; unit green, run 46325005616; `--no-review`, Codex out of credits). Slice 1 worktree removed. Report filed.

**Wave 2:** landed in main as 1523f2f3 through PR #167 (2026-11-29; unit green, run 46327584122; `--no-review`, Codex out of credits; unsynced tip, main's 3 commits shared no file). Slice worktrees 2 and 3 removed. Report a272 filed.

**Wave 3 (this session, 2026-11-29):** synced (no merge needed: main's 26 commits share no file); slices 4 and 5 started at once (worktrees `private-planning-2-4`, `-5`), agents spawned on opus, watch running. Slice 5 handed off (9231edf5); its check failed only on this plan file's unformatted table, now formatted. Slice 4 handed off (3d11413d). Both merged (8d393bc0, 9ef755a1); Wave CI green (unit, run 46329787130, 2001103b); sync needed no merge; slice worktrees 4 and 5 removed. PR and review next. Notes from wave 2: `plans status` prints kinds (`unsaved: plan`, exit 1; `saved`; `in the repo`); `pull`/`save` return `{ code, lines }` and throw `BacklogError` on refusal; `save` without a pull refuses (`plans pull <topic> first`); a repo topic's pull prints `nothing to pull: …` and exits 0. A `loops/` module that other test fixtures load imports `backlog/` lazily (or the fixture's copy list gains it). No docs at landing until part 3. The last landing ends with `risa rm private-planning-2`.

**Backlog:** RISA-1199 stays open for part 3 (`private-planning-3`, its follow-on item RISA-1207); this topic leaves it `in-progress`.

## Architectural decisions

- **Off means today, and so does a repo topic:** without `inbox.planning`, or with it on and the store holding nothing of the topic, every reader reads what it reads now; the existing tests pass unchanged.
- **Nothing here writes a plan to the store** except `plans save`, which only a session that pulled runs; part 3 turns the writers on.
- **The plan's home (slice 1) is the only code that knows where a topic's planning lives;** the store module stays the only code that runs git in the store.
- **Store files are flat:** `<store>/<topic>-prd.md`, `-plan.md`, `-history.md`, `<store>` the project's planning folder (`planningStore(config).folder`).
- **Hermetic tests:** temp bare stores, `RISA_INBOX_STORE` and `RISA_CONFIG` in temp folders, as `backlog/backlog-store.test.mjs` does. No test reads the real `~/.risa`.

## How to run this plan

- **Waves:** 1 (the home); 2 runs slices 2 (the pulled copy and the command) and 3 (the plan check and the cross gate) at once: no shared file, two Check files; 3 runs slices 4 (`new` and the slice prompt) and 5 (`rotate`) at once.
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing. Tier: `risa tier` proposes it (`unit`).
- **Other topics:** no slice edits `loops/dispatch.mjs`, `loops/prd.sh`, `loops/land.sh`, `loops/rm.sh`, `loops/landed.mjs` or `loops/session.sh` (hot for running topics). `loops/prompts/slice.sh` is hot for the planned self-recovery-6: slice 4 changes only its fallback read.
- **Docs at landing:** none; the feature is inert until part 3, which carries the docs. Slice 2 adds the changelog line for the command.

## Slice 1: The plan's home

Stack: no · Reads: none · Tests: unit · Blocked by: none · Check: backlog/plan-home.test.mjs

**User stories:** US 1.

**Build:** PRD _Implementation decisions_, _The plan's home_. `loops/config.mjs` `planningStore`: add `folder` (`<store>`, the stem it already computes) to what it returns; the header comment names the plan files. New `backlog/plan-home.mjs` (beside the backlog's home, its model): `planPath(config, topic, kind)` (the topic's file in the planning folder, named as on the trunk), `planHome(config, topic, { env, fetch })` (`"store"` with `planningStore` and the store's `read` finding the topic's plan or PRD, else `"repo"`), `planText(config, main, topic, kind, { ref, dir, env, fetch })` (store topic: the store's copy; else, with `dir`, the file under that folder's plans path; else the file at `ref` in MAIN (git show); null when missing), `writePlans(config, topic, edit, message, opts)` (the store module's `writeFiles` on the topic's three files, EDIT given `{ prd, plan, history }`; throws without the setting) and `storeTopics(config, opts)` (`notes(folder)` names ending `-plan.md`, the suffix stripped).

**Acceptance criteria:**

- Unit test (new `backlog/plan-home.test.mjs`, temp bare store): `planningStore` gives `folder` with the setting (an `inbox.file` of "other.md" gives `other`); `planHome` is `"repo"` without the setting, `"repo"` with it and nothing in the store, and `"store"` once the store holds topic t's plan.
- Same file: `planText` reads the store's copy for a store topic, the file at `ref` for a repo topic, and the file under `dir` with `dir`; null for a missing kind.
- Same file: `writePlans` changing the plan and the history makes one store commit touching exactly those two paths; `storeTopics` lists `t` and not `backlog` (a store holding "backlog.md" and "t-plan.md").

**Blocked by:** nothing. **Blocks:** 2, 3.

## Slice 2: `risa backlog plans`: the pulled copy

Stack: no · Reads: none · Tests: unit · Blocked by: 1 · Check: backlog/plan-copy.test.mjs

**User stories:** US 2, 3, 4.

**Build:** PRD _Implementation decisions_, _The pulled copy_ and _Readers_ (the registry). New `backlog/plan-copy.mjs`: `pull(config, topic, dir, opts)`, `save(config, topic, dir, message, opts)`, `status(config, topic, dir, opts)` and `show(config, main, topic, kind, { ref })` as the PRD says, through slice 1's home. The base: one line per file (`<kind> <store blob or ->`) in `git -C <dir> rev-parse --git-path risa-plans/<topic>.base`; the exclude lines (`/<paths.plans>/<topic>-<kind>.md`) appended once to `git rev-parse --git-common-dir`'s `info/exclude`. `backlog/backlog.mjs`: the `plans` command routes to it (usage lines in the header comment); `registryFacts` adds `storeTopics(config)` to `plans` when `planningStore(config)`. `CHANGELOG.md`: one line under the unreleased heading naming `risa backlog plans` (inert until part 3).

**Acceptance criteria:**

- Unit test (new `backlog/plan-copy.test.mjs`, the CLI with `RISA_CONFIG` naming a temp project with `inbox.planning: true`, a temp bare store holding "t-prd.md" and "t-plan.md", and a git worktree): `plans pull t` writes both files under `plans/`, `git status --porcelain` shows nothing, and `status t` prints `saved`.
- Same file: an edited plan makes `status t` print `unsaved: plan` (exit 1); `save t -m m` makes one store commit with the new text, after which `status t` is `saved`; with a second clone saving the plan between the pull and this save, `save` refuses with the pull line and the store is unchanged.
- Same file: `pull t` over an unsaved edit refuses and leaves the file; `pull u` for a topic only in the repo prints the nothing-to-pull line and exits 0; `show t plan` prints the store's text.
- Same file: `prd list` reads a row whose plan is only in the store as `planned`.
- `backlog/backlog.test.mjs` and `backlog/backlog-store.test.mjs` pass unchanged.

**Blocked by:** 1. **Blocks:** 4, 5.

## Slice 3: The plan check and the cross gate read a store plan

Stack: no · Reads: none · Tests: unit · Blocked by: 1 · Check: loops/plan-store-readers.test.mjs

**User stories:** US 5.

**Build:** PRD _Implementation decisions_, _Readers_. `loops/check-plan.mjs` `capped`: the plan text through `planText(config, main, topic, "plan", { ref: head })` instead of its `git show`. `loops/cross-gate.mjs` `run`: the same with `ref: opts.branch`. Both already load the config.

**Acceptance criteria:**

- Unit test (new `loops/plan-store-readers.test.mjs`, a temp project and bare store with `inbox.planning: true`): with a topic's plan only in the store, `capped` caps the last wave's tier as it does for that plan on the branch, and the cross gate reads that plan's sides.
- Same file: with the setting off, both read the branch's file as before.
- `loops/check-plan.test.mjs` and `loops/cross.test.mjs` pass unchanged.

**Blocked by:** 1. **Blocks:** nothing.

## Slice 4: A slice of a store topic gets its plan

Stack: no · Reads: none · Tests: unit · Blocked by: 2 · Check: loops/new.test.mjs

**User stories:** US 6.

**Build:** PRD _Implementation decisions_, _Readers_. `loops/new.sh`, the plan read before the slice cut: without `--plan-file`, when `backlog_run plans show <topic> plan` prints a plan from the store, it is the plan text and `plan_ref` names the store (`inbox store: <topic>-plan.md`); after the slice worktree is made, `backlog_run plans pull <topic> --dir <worktree>` fills its copies (a repo topic's pull prints nothing to pull and changes nothing). Neither call ever blocks a cut: a store that can't be reached (no fetch) falls back to the repo read as today, and a failed pull warns and goes on. `loops/prompts/slice.sh`: the fallback read after the worktree file is `backlog_run plans show` before the `git show` of the PRD branch.

**Acceptance criteria:**

- `loops/new.test.mjs` gains: with `inbox.planning: true` and a topic whose plan is only in a temp store, `new` cuts slice 1 (its Stack and Model fields read from the store's plan; the fixture plan supplies a `Model: sonnet` line), the slice worktree holds `plans/<topic>-plan.md` and `-prd.md` with the store's text, and `git status --porcelain` there is clean; a plan with no `Slice 2` section refuses slice 2 naming the store.
- Its existing cases pass unchanged; `loops/prompt-golden.test.mjs` passes unchanged.

**Blocked by:** 2. **Blocks:** nothing.

## Slice 5: Rotate holds on an unsaved store plan

Stack: no · Reads: none · Tests: unit · Blocked by: 2 · Check: loops/rotate.test.mjs

**User stories:** US 7.

**Build:** PRD _Implementation decisions_, _Readers_. `loops/rotate.sh`, the check that refuses while the plan has uncommitted changes: for a topic whose `backlog_run plans status <topic>` (run in the PRD worktree) prints `unsaved: …`, refuse the same way, naming `risa backlog plans save <topic>`; `in the repo` keeps today's git check.

**Acceptance criteria:**

- `loops/rotate.test.mjs` gains: an orchestrator rotate for a store topic with an unsaved pulled plan refuses naming the save, and goes ahead once saved.
- Its existing cases pass unchanged.

**Blocked by:** 2. **Blocks:** nothing.
