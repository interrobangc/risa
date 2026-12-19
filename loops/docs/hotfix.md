# Hotfix handbook

One contained fix, outside the PRD rules and cap: `.loops/hotfix-<name>` on `{{hotfix}}<name>` from the trunk, stackless.

**The path**, in order:

1. **Open:** `{{prd}} hotfix <name>`, then work only in the worktree (absolute paths). `--open "<the fix>"` starts a session (`RISA_OPEN_HERE=1`: in place); `{{prd}} open hotfix-<name>` resumes it. One session per hotfix: `--open` refuses while its session is live or starting.
2. **Read the item** (`{{backlog}} show <id>`, if any). `--item <id>` at the open briefs from it and claims it; a done or held item refuses.
3. **Fix it with a named test:** the tests it changes or covers (shape changes first), typecheck, lint, format.
4. **Commit** on `{{hotfix}}<name>` (Conventional Commits; `fix(<area>): …` by default).
5. **The CI tier**, no local quick check first: `{{prd}} tier` proposes it; `{{prd}} ci run <tier> --wait` runs it. Tier none (docs, tooling only): just the tooling tests (`{{prd}} doc orchestrator "The check gate"`).
6. **Land:** ask-first asks the user "PR or local?"; run-through picks `--local` for a docs or tooling-only fix or a one-file fix with green CI, else `--pr`. A PR: `{{prd}} pr {{hotfix}}<name>`, then Codex's review (`{{prd}} review {{hotfix}}<name> --wait`, each finding fixed or filed, `--again` until clean). Out of credits, or off in `codexReview` (exit 4): the code skeptic's go on the tip (`{{prd}} prompt skeptic code`; not on Claude: `{{prd}} skeptic run --brief <file> --out <file>`), recorded with `{{prd}} skeptic record --kind code`, then `--no-review`; a land skeptic's go does not stand in for it. Then `{{prd}} land {{hotfix}}<name> --pr` or `--local`, `-m "fix(<area>): …"`.
7. **Mark the item done:** `{{backlog}} done <id>`, if any (never by branch edits).
8. **Remove it:** `{{prd}} rm hotfix-<name>`.

**Two modes**, by its starter (`{{prd}} hotfix --by`; default `user` from a terminal outside Claude, else `agent`; agents never pass `--by user`):

- **Ask-first** (the user's): asks before slow or shared steps; `--force`, `--no-review` or a test run past the named ones only on their word (`--by-user`). On their word it runs through (answering "PR or local?"): design questions to the user, others to the coordinator (`coordinator: none`: the user).
- **Run-through** (any other): with no `--item`, files an urgent item its commits cite; questions past its code (design too) to its starter, never the user; `--force` (exact tip) needs a land skeptic's go (`--skeptic <id>`); `--no-review` (carries over a plain sync), Codex out of credits, the code skeptic's (step 6, `skeptic record --kind code`), else a land skeptic's; `bye` right after its own `rm`, unasked (nothing to fix: on its starter's go).
- **Either**, told to do the backlog's or coordinator's job, talks first.
- **Talk it through first** on a judgement call: AskUserQuestion or, while `{{prd}} asks --go-between` prints `live`, file it past the skeptic (`{{prd}} prompt skeptic ask`; not on Claude: `{{prd}} skeptic run`, as in step 6) and wait.
- Background agents: in its worktree only.
- **Bye:** just 'bye' runs `{{prd}} bye`; an unlanded fix it lists stays only on the user's word.
