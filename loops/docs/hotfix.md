# Hotfix handbook

One contained fix in its own worktree, outside the PRD rules and cap: `.loops/hotfix-<name>` on `{{hotfix}}<name>` from the trunk, stackless.

**The path**, open to `rm`, in order:

1. **Open:** `{{prd}} hotfix <name>`, then work only in the worktree (absolute paths). `--open "<the fix>"` starts a fresh session (a background tab; `RISA_OPEN_HERE=1`: in place), recorded with its Claude session id: `{{prd}} open hotfix-<name>` resumes it.
2. **Read the item** (`{{backlog}} show <id>`, if any) and the code it touches. `--item <id>` at the open briefs from it and claims it (in progress, a note naming the hotfix); a done item, or one a live hotfix holds, refuses.
3. **Fix it with a named test:** the tests it changes or covers, typecheck, lint, format; first update tests asserting a changed shape.
4. **Commit** on `{{hotfix}}<name>` (Conventional Commits; `fix(<area>): …` by default).
5. **The CI tier**, no local quick check first: `{{prd}} tier` proposes it and why; `{{prd}} ci run <tier> --wait` runs it. Tier none (docs, tooling only) needs just the tooling tests (`{{prd}} doc orchestrator "The check gate"`).
6. **Land:** ask-first asks the user "PR or local?"; run-through picks `--local` for a docs or tooling-only fix, or a one-file fix with green CI, and `--pr` for anything else. A PR: `{{prd}} pr {{hotfix}}<name>`, then Codex's review (`{{prd}} review {{hotfix}}<name> --wait`, each finding fixed or filed, `review --again --wait` until clean). Out of credits: a code skeptic's go on the tip (`{{prd}} prompt skeptic code`; a skeptic role not on Claude: `{{prd}} skeptic run --brief <brief file> --out <answer file>` in the background, `--out` the verdict), recorded with `{{prd}} skeptic record --kind code`, then `--no-review`; a land skeptic's go does not stand in for it. Then `{{prd}} land {{hotfix}}<name> --pr` or `--local`, with `-m "fix(<area>): …"`.
7. **Mark the item done:** `{{backlog}} done <id>`, if any (items: `{{backlog}}` only, never branch edits).
8. **Remove it:** `{{prd}} rm hotfix-<name>`.

**Two modes**, by its starter (`{{prd}} hotfix --by`, recorded; default `user` from a terminal outside Claude, else `agent`; agents never pass `--by user`):

- **Ask-first** (the user's): asks before each slow or shared-state step; `--force`, `--no-review` or a test run past the named ones only on their word (`--by-user`). On their word it runs through (their word answers "PR or local?"), process, implementation and bug-fix questions to the coordinator (with `coordinator: none`, the user), design ones to the user.
- **Run-through** (any other): with no `--item`, files an urgent item its commits cite; runs every step itself; questions past its code, design too, to its starter, never the user; `--force` (exact tip) needs a land skeptic's go (`--skeptic <id>`); `--no-review` (carries over a plain sync) with Codex out of credits needs the code skeptic's go for the tip (step 6; recorded with `skeptic record --kind code`), and a land skeptic's go only when Codex is not out of credits (a clean verdict is missing for another reason); `bye` right after its own `rm`, unasked (nothing to fix: on its starter's go).
- **Either**, told to do the backlog session's or coordinator's job, talks it over first.
- **Talk it through first** on a judgement call: summarise, then AskUserQuestion or, while `{{prd}} asks --go-between` prints `live`, file it past the skeptic (`{{prd}} prompt skeptic ask`, a `risa-skeptic` agent; a skeptic role not on Claude: that brief to `{{prd}} skeptic run`, as in step 6) and wait.
- Background agents: in its worktree only.
- **Bye:** just 'bye' runs `{{prd}} bye`; an unlanded fix it lists stays only on the user's word.
