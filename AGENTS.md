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
- **Checks:** `pnpm check` before handing off (a prompt's words alone: `pnpm check:prompts`; other Markdown alone: `pnpm format:check`, `pnpm docs:budget` and
  `pnpm docs:headings`; for a role doc, `loops/docs/*.md`, its three tests too). Before your first check, and before adding a module, an import across contexts or a test file, open
  the skill `risa:check` (`risa doc check` where skills aren't listed): `docs/check.md` holds the rules.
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
How a project extends Risa: `docs/extension-patterns.md`. A rebuilt domain has its page beside its code, read before changing it (one a line, in order, so two topics' additions merge):

- `backlog/PAGE.md`
- `loops/attention/PAGE.md`
- `loops/build/PAGE.md`
- `loops/dispatch/PAGE.md`
- `loops/fleet/PAGE.md`
- `loops/jobs/PAGE.md`
- `loops/landing/PAGE.md`
- `loops/messaging/PAGE.md`
- `loops/planning/PAGE.md`
- `loops/providers/PAGE.md`
- `loops/queueing/PAGE.md`
- `loops/review/PAGE.md`
- `loops/roles/PAGE.md`
- `loops/sessions/PAGE.md`
- `loops/testing/PAGE.md`
- `loops/usage/PAGE.md`
