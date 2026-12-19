# Risa: Project Context

Risa runs Claude sessions in the repos a machine config names (README.md). This repo is
Risa's own code, and a configured repo of its own (`risa.json`): its sessions read the
generic role docs in `loops/docs/` (`risa doc <role>`), with two additions: the planner's _What to ask_ (`docs/planner.md`; the card is the generic doc's, `risa doc planner "The card"`), which the skeptic brief reads, and the backlog's _Fix topics_ and _Follow-on topics_ (`docs/backlog.md`).

## Working rules

- **Build only what the user asks for.** Planned work is in the backlog (`risa backlog`); start an
  item only when the user says so. Work here is off by default on every machine
  (`tool.self`): `"work": true` for this repo in `~/.risa/machine.json`, or
  `RISA_WORK_SELF=1` for one shell, turns it on.
- **Follow-on checkpoints:** at each landing and each catch-up the backlog session checks held rows for a checkpoint (`risa doc backlog "Follow-on topics"`).
- **No new dependencies without the user's approval**, and no runtime dependencies at
  all: projects install Risa from a git tag. Pin dev dependencies exactly.
- **Commit only when the user explicitly asks.** Exceptions: loops on their `slice/`
  branch; `risa backlog`; an orchestrator's `risa land` on the user's word.
- **`main` is the trunk and the only long-lived branch.** `prd/`, `slice/`, `plan/` and
  `hotfix/` branches land into `main` by PR; `release/` branches (`risa ship`) merge back into it. There is no `dev` and no `staging`.
- **Checks:** `pnpm check` (every lint, budget and type check, then the tests) before handing off. Only a new, renamed or removed `loops/` module
  outside a context's folder (`loops/<context>/`), or an exception another context lists exactly, changes `docs/context-map.json`, in the same change. The map is docs to the test gates (no tier, no tests); the context check alone reads it. A type error in a file not
  on `tsconfig.json`'s `checkJsSkip` is fixed, never added to the list, which only shrinks,
  except that a topic cut before the type check landed may add its own failing files once,
  naming them in its landing report. The contexts on `tsconfig.json`'s `strictContexts` key type-check their `.ts` files under `--strict --noImplicitAny`; the list only grows, and the check names a context to add. An import opening a context pair not in `loops/checks/context-pairs.json` fails `pnpm contexts`; each pair carries its crossing-import count, edited in the same change that moves it; a move that empties a pair deletes its line in the same change; a new pair is added only with the change that needs it. A change to Markdown only (a plan, a PRD, a doc; never a prompt's words, `loops/prompts/*.md`, which runs `pnpm check`) runs just `pnpm format:check` (it fixes and names badly formatted files, which you then commit; in CI it only checks),
  `pnpm docs:budget` and `pnpm docs:headings`: the tests read no Markdown but `loops/prompts/*.md`. GitHub Actions (`.github/workflows/ci.yml`) runs the same `pnpm check` on pushes
  and PRs to `main` and on `risa ci run`'s `ci/` refs; scratch tests (`*.scratch.test.mjs`, never landed) run only in the `scratch` project: `RISA_SCRATCH=1 pnpm exec vitest run --project scratch <file>`. `ci/test-times.json` is the durations table (per-file seconds from CI's reports, a slower run's divided by its speed against the table; the per-file ceiling (120 s at first), lowered on each refresh to the slowest file plus the tiers' margin and never raised, reported, never failing a landing; and each test tier's seconds ceiling, lowered on each refresh and never raised: a CI run over it warns, naming the files that grew, and never fails a landing; CI's sixteen shards split by it, longest first, through `ci/test-shards.mjs`, and a missing table fails the run), refreshed with `node ci/test-times.mjs refresh --run <id>`: a topic that adds or splits test files refreshes it on its own branch from its own latest `ci/` run before its last landing, so it reaches `main` by landing, never any other way.
- **New modules are `.ts`:** a new non-test module under `loops/` is TypeScript; tests stay `.mjs`, and existing `.mjs` modules are left alone (`pnpm modules:check` refuses a new one, RISA-2459). A `.mjs` beside its `.ts` is a door (`DOORS`, `loops/checks/new-modules.ts`): edit the `.ts`, import the `.mjs` only from a `.mjs`.
- **Commit subjects are Conventional Commits:** `<type>(<scope>)!: <description>`, backlog
  ids in parentheses at the end (`RISA-n`).
- **Releases are tags** (`v0.1.0`), cut with `risa ship <version>`, which bumps
  `package.json`, tags, installs, tries and tells. A project pins one exactly; a change breaking its config or commands says so
  (`!`, `BREAKING CHANGE:`). Risa's own config sets a new key only once an installed release reads it.
- **All test data is fictional**, the sample and fixture projects standing in for a real one.
  Tests make temp dirs and child processes through `loops/test-support/test-temp.mjs` (`testTempDir`,
  `runGroup`), so nothing outlives a killed test, and their own hub on the test Postgres through `loops/test-support/test-hub.ts` (`freshHub`), never a PGlite folder per call; a fixture copies `backlog/` with
  `loops/test-support/test-backlog-files.mjs` (`copyBacklog`, with the `loops/` modules it imports) and
  `loops/` modules with `copyLoops` (`loops/test-support/test-loops-files.mjs`, from entry points, subfolders
  kept); a flat copy of `loops/` adds `copyLoopsFolders`; never a list of its own.

## Ids

Items moved in from Caretook kept their numbers: `B-772` there is `RISA-772` here, and a
lookup reads either (`backlog.formerIdPrefix`). New ids start above Caretook's highest.

## Layout

`loops/` (orchestration, the front door `commands/cli.ts`, role docs in `loops/docs/`), `backlog/` (the backlog and
PRD registry), `ci/` (CI parts a project's workflow calls), `bin/risa` (the command).
