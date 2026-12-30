# Risa's check additions

Printed at the end of the check skill (`risa doc check`).

## Which command

- `pnpm check` (every lint, budget and type check, then the tests) before handing off. GitHub Actions (`.github/workflows/ci.yml`) runs the same on pushes and PRs to `main` and on `risa ci run`'s `ci/` refs.
- **A change to Markdown only** (a plan, a PRD, a doc; never a prompt's words) runs just `pnpm format:check` (it fixes and names badly formatted files, which you then commit; in CI it only checks), `pnpm docs:budget` and `pnpm docs:headings`. A role doc (`loops/docs/*.md`) is read by three tests as well, so also run `pnpm exec vitest run loops/checks/duplicate-rules.test.mjs loops/roles/doc-sections.test.mjs loops/roles/docs.test.mjs` (RISA-4667).
- **A change to prompts' words alone, or with docs** (`loops/roles/words/*.md`, `loops/roles/persona.md`, a `words.md`) runs just `pnpm check:prompts`: the docs checks and the tests that read the words. Its landing runs the same tests in place of the whole suite (RISA-6000).
- **Scratch tests** (`*.scratch.test.mjs`, never landed) run only in the `scratch` project: `RISA_SCRATCH=1 pnpm exec vitest run --project scratch <file>`.

## The context map and pairs

- Only a new, renamed or removed `loops/` module outside a context's folder (`loops/<context>/`), or an exception another context lists exactly, changes `docs/context-map.json`, in the same change. The map is docs to the test gates (no tier, no tests); the context check alone reads it.
- An import opening a context pair not in `loops/checks/context-pairs.json` fails `pnpm contexts`. Each pair carries its crossing-import count, edited in the same change that moves it; a move that empties a pair deletes its line in the same change; a new pair is added only with the change that needs it.

## Types

- A type error in a file not on `tsconfig.json`'s `checkJsSkip` is fixed, never added to the list, which only shrinks, except that a topic cut before the type check landed may add its own failing files once, naming them in its landing report.
- The contexts on `tsconfig.json`'s `strictContexts` key type-check their `.ts` files under `--strict --noImplicitAny`; the list only grows, and the check names a context to add.

## A test that runs a copy of Risa

Most of a process test's seconds are Node starts, so a copy must load as fast as the checkout does (RISA-5657):

- Its env takes the run's compile cache: `useCompileCache()` (`loops/test-support/compile-cache.ts`), called once a file, with each copy's root.
- A case about what a command does, not how its process ends, runs it in the test's own process (`inProcess`, `loops/test-support/in-process.ts`).
- Its folders say they hold ES modules: `copyLoops`, `copyLoopsFolders` and `copyBacklog` do it, and a copy made by hand calls `sayModules(repo)` (`loops/test-support/test-backlog-files.mjs`).

## The durations table

`ci/test-times.json` holds:

- per-file seconds from CI's reports, a slower run's divided by its speed against the table;
- the per-file ceiling (120 s at first), lowered on each refresh to the slowest file plus the tiers' margin and never raised, reported, never failing a landing;
- each test tier's seconds ceiling, lowered on each refresh and never raised: a CI run over it warns, naming the files that grew, and never fails a landing.

CI's sixteen shards split by it, longest first, through `ci/test-shards.mjs`, and a missing table fails the run.

**A topic that adds or splits test files** refreshes it (`node ci/test-times.mjs refresh --run <id>`) on its own branch from its own latest `ci/` run before its last landing, so it reaches `main` by landing, never any other way.
