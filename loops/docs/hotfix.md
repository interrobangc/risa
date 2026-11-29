# Hotfix handbook

One contained fix in its own worktree, outside the PRD rules, when the user asks for it there rather than straight onto the trunk: `.loops/hotfix-<name>` on `hotfix/<name>` from the trunk, stackless, worked by the session the user asked in; no PRD, plan, orchestrator, slices or fields, and it doesn't count toward the PRD cap.

- **Starting:** a session in the main checkout runs `{{prd}} hotfix <name>` and from then on works only in the worktree, with absolute paths. For a fresh session, `{{prd}} hotfix <name> --open "<the fix>"` (without `--open` it prints the command). A session started that way is recorded with its Claude session id, and `{{prd}} open hotfix-<name>` reopens it with `--resume <id>` (`--continue` for an older record with no id); one worked in the asking session stays unrecorded.
- **Talk it through first** when the fix is a judgement call: summarise what's there, then ask with AskUserQuestion.
- Background agents are allowed, in the hotfix worktree only.
- **Named tests only**, when the user asks: run the tests the fix changed and those that directly cover it, plus typecheck, lint and format; list them; land with `--force --by-user` only on their word. First update tests asserting an exact shape you changed.
- Backlog items go through `{{backlog}}`, never edits on the branch.
- **Bye:** a message of just 'bye' runs `{{prd}} bye` after your own checks: the fix landed, or the user knows `hotfix/<name>` holds it unlanded.
