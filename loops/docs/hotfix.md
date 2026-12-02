# Hotfix handbook

One contained fix in its own worktree, outside the PRD rules: `.loops/hotfix-<name>` on `{{hotfix}}<name>` from the trunk, stackless; no PRD, plan, orchestrator, slices or fields, outside the PRD cap.

**The path**, open to `rm`, in order:

1. **Open:** `{{prd}} hotfix <name>`, then work only in the worktree, with absolute paths. `--open "<the fix>"` starts a fresh session (from a tool call, in a background tab; `RISA_OPEN_HERE=1` keeps it in place), recorded with its Claude session id: `{{prd}} open hotfix-<name>` resumes it.
2. **Read the item** (`{{backlog}} show <id>`, if it has one) and the code the fix touches. `{{prd}} hotfix <name> --item <id>` at the open briefs from it and claims it (in progress, a note naming the hotfix); a done item, or one a live hotfix holds, refuses.
3. **Fix it with a named test:** the tests the fix changed or directly covers, plus typecheck, lint and format, listed; first update tests asserting a shape you changed.
4. **Commit** on `{{hotfix}}<name>` (Conventional Commits; `fix(<area>): …` by default).
5. **The CI tier**, with no local quick check before it: `{{prd}} tier` proposes the tier and why; `{{prd}} ci run <tier> --wait` runs it. Tier none (docs and tooling only) needs just the tooling tests (`{{prd}} doc orchestrator "The check gate"`).
6. **Land:** ask-first asks the user "PR or local?"; run-through picks `--local` for a docs or tooling-only fix, or a one-file fix with green CI, and `--pr` for anything else. A PR: `{{prd}} pr {{hotfix}}<name>`, then Codex's review (`{{prd}} review {{hotfix}}<name> --wait`, each finding fixed or filed, `review --again` until clean). Then `{{prd}} land {{hotfix}}<name> --pr` or `--local`, with `-m "fix(<area>): …"`.
7. **Mark the item done:** `{{backlog}} done <id>`, if it has one.
8. **Remove it:** `{{prd}} rm hotfix-<name>`.

**Two modes**, by its starter (`{{prd}} hotfix --by`, in its record; default `user` from a terminal, else `agent`; at the user's ask, pass `--by user`):

- **Ask-first** (the user's): asks before each step that takes time or changes shared state and lands on their word; `--force`, `--no-review` or a test run past the named ones only on their word (`--by-user`).
- **Run-through** (any other): runs every step itself and asks the coordinator, never the user; `--force` or `--no-review` takes a land skeptic's go (`--skeptic <id>`), never `--by-user`.

- **Talk it through first** on a judgement call: summarise, then ask with AskUserQuestion or, while `{{prd}} asks --go-between` prints `live`, file it past the skeptic (`{{prd}} prompt skeptic ask`) and wait.
- Background agents: in the hotfix worktree only.
- Backlog items go through `{{backlog}}`, never edits on the branch.
- **Bye:** just 'bye' runs `{{prd}} bye` after your checks: the fix landed, or the user knows `{{hotfix}}<name>` holds it unlanded.
