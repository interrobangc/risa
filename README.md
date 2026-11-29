# Risa

Risa runs Claude sessions in the repos a machine config names: an orchestrator per
PRD, a loop per slice, planners, a backlog captain and an inbox. It keeps worktrees,
leases and test stacks apart, and lands their work through a project's own checks.

Each repo has a `risa.json` (its trunk, branches, checks, hooks and test projects) and
its own backlog and plans. The machine config, `~/.risa/machine.json`, lists the repos
and says which ones may start work. In a worktree, risa reads that worktree's
`risa.json` (else the main checkout's) unless `RISA_CONFIG` pins another; stack hooks
and the backlog stay the main checkout's.

## Layout

- `loops/`: the orchestration: `prd.sh` (every command but the backlog), the
  sessions, worktrees, leases, landing and the dispatcher; `loops/docs/` holds the
  generic role docs, which a project's own additions extend
- `backlog/`: the backlog and the PRD registry (`backlog.mjs`)
- `ci/`: the CI parts a project's workflow calls (gates, verdicts, promotion)
- `loops/sample-project/`, `loops/fixture-project/`: the configs the tests run on
- `bin/risa`: the one command. `risa backlog …` is the backlog; any other
  `risa …` goes to `loops/prd.sh`

## Install a release

Risa needs git 2.28 or newer; the third step refuses an older one.

```sh
git -C ~/git/risa worktree add ~/.risa/releases/v0.1.0 v0.1.0   # or a clone at the tag
ln -sf ~/.risa/releases/v0.1.0/bin/risa ~/.local/bin/risa
node ~/.risa/releases/v0.1.0/loops/machine.mjs check
```

## Start a project

In a repo with no config, `risa init --name <slug> [--trunk <branch>] [--check <command>]
[--prefix <kind>=<prefix>]...` writes `.risa/config.json` (with a check hook running
`--check`, and the branch prefixes each `--prefix` names, of `prd`, `slice`, `plan` and
`hotfix`, over the defaults `prd/`, `slice/`, `plan/`, `hotfix/`), the folder's tier data
and check plan rules, an empty backlog, inbox and archive under `plans/`, and, keeping any
already there, the skeptic brief's docs (`docs/preferences.md`, `docs/planner.md`,
`plans/fixes-rules.md`), then prints the steps it can't guess, the machine config line to
add and the commit to make. `risa config check` then checks the config of the repo you
are in and names the file it checked (`config ok: <file>`). A repo with a `risa.json`
moves to the folder with `risa config migrate` (`--dry-run` first): it stages the moves
and commits nothing.

## Accounts

The machine config's `accounts` names the Claude accounts sessions may open on: at least
two `{ "name", "dir" }`, each `dir` a Claude Code config folder (absolute or `~/…`;
`~/.claude` is Claude Code's default), the first the main one. Sessions open on the current
account's folder unless `RISA_CLAUDE_CONFIG_DIR` or the repo's own `claudeConfigDir` names
another; `~/.risa/account.json` keeps which is current (missing: the first).
`risa account` (`status`, `--json`) shows each account, the current one, its plan and
usage, and the repos pinned to a folder. With no `accounts`, nothing changes.

To add a backup account, list it in `accounts`, sign in once with `CLAUDE_CONFIG_DIR` set
to its folder (that makes the folder: setup refuses a missing one), then run
`risa account setup <name>` (it links the main folder's shared settings, skills, commands
and memory into the backup's; a real file there is reported, never replaced). `risa account swap [<name>] [--why <text>]` makes another account
current (no name: the other one with the lowest usage reading); the current one is
refused. Nothing is ended: new sessions and each rotation open on the new account, and
each orchestrator, planner, backlog and inbox session still on the old one is told once,
at its next tool call, how to hand off. The backlog session runs the swap on the user's
word, from the phone too. `risa account use <name>` makes another account current with no
swap step: running sessions stay where they are; it prints how to verify one new session's
login and folder (`risa account status`, a fresh session's `/status`), and that sessions on
different accounts can't message each other (rotate the backlog session with the inbox).

The dispatcher swaps by itself when the current account's 5-hour or weekly window reaches
the swap line, `RISA_USAGE_SWAP` (99%), and another account is usable: under its own drain
line, no rate-limit stall, and not one an automatic swap left before its reset.

## Develop

Node 24 and pnpm 12.21.0. `pnpm install`, then `pnpm check` (prettier, eslint, the
docs budget and the tests). `pnpm test:browser-harness` runs the browser gate's test.
There are no runtime dependencies.
