# Hotfix handbook

One contained fix for real breakage (`risa:sessions`, _Which kind_), outside the PRD rules and cap: `.loops/hotfix-<name>` on `{{hotfix}}<name>` from the trunk, stackless.

**The path**, in order:

1. **Open:** `{{prd}} hotfix <name>`, then work only in the worktree (absolute paths). `--open "<the fix>"` starts a session (`RISA_OPEN_HERE=1`: in place); `{{prd}} open hotfix-<name>` resumes it. One session per hotfix: `--open` refuses while its session is live or starting.
2. **Read the item** (`{{backlog}} show <id>`, if any). `--item <id>` at the open briefs from it and claims it; a done or held item refuses.
3. **Fix it with a named test:** the tests it changes or covers (shape changes first), named one by one, and lint and format on the changed files; anything heavier (the typecheck, a whole lint) as a job, which queues it for a check lease: `{{prd}} job start --label "<what>" -- <command>`.
4. **Commit** on `{{hotfix}}<name>` (Conventional Commits; `fix(<area>): …` by default).
5. **Land it, mark its item done and remove it:** the `risa:landing` skill, _A hotfix_ (`{{prd}} doc landing`).

**Two modes**, by its starter (`{{prd}} hotfix --by`; default `user` from a terminal outside Claude, else `agent`). An agent passes `--interactive`, on the user's word "interactive" alone, to make it theirs; a rerun never changes it:

- **Ask-first** (the user's): asks before slow or shared steps and a test run past the named ones. On their word it runs through (answering "PR or local?"): design questions to the user, others to the coordinator (`coordinator: none`: the user).
- **Run-through** (any other): with no `--item`, files an urgent item its commits cite; questions past its code (design too) to its starter (`coordinator: none`: the main backlog session), never the user, who is answered where they write; its own `rm`, last and unasked, ends it too (nothing to fix: `bye` on its starter's go).
- **Either**, told to do the backlog's or coordinator's job, talks first.
- **Talk it through first** on a judgement call: ask by the `risa:asking` skill (`{{prd}} doc asking`).
- Background agents: in its worktree only.
- **Bye:** just 'bye' runs `{{prd}} bye`; an unlanded fix it lists stays only on the user's word.
