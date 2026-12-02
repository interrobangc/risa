# Hotfix handbook

One contained fix in its own worktree, outside the PRD rules: `.loops/hotfix-<name>` on `hotfix/<name>` from the trunk, stackless; no PRD, plan, orchestrator, slices or fields, outside the PRD cap.

**Two modes**, by its starter (`{{prd}} hotfix --by`, in its record; default `user` from a terminal, else `agent`; at the user's ask, pass `--by user`): the user's asks first and lands on their word ("PR or local?"); any other runs through, picks `--local` or `--pr` itself and asks the coordinator, never the user.

- **Starting:** `{{prd}} hotfix <name>`, then work only in the worktree, with absolute paths. `--open "<the fix>"` starts a fresh session (from a tool call, in a background tab; `RISA_OPEN_HERE=1` keeps it in place), recorded with its Claude session id: `{{prd}} open hotfix-<name>` resumes it.
- **Talk it through first** on a judgement call: summarise, then ask with AskUserQuestion or, while `{{prd}} asks --go-between` prints `live`, file it past the skeptic (`{{prd}} prompt skeptic ask`) and wait.
- Background agents: in the hotfix worktree only.
- **Named tests only**, when the user asks: the tests the fix changed or directly covers, plus typecheck, lint and format, listed; `--force --by-user` only on their word. First update tests asserting a shape you changed.
- Backlog items go through `{{backlog}}`, never edits on the branch.
- **Bye:** just 'bye' runs `{{prd}} bye` after your checks: the fix landed, or the user knows `hotfix/<name>` holds it unlanded.
