# Prototype handbook

A prototype is a design the user steers by hand in an outside tool, such as Codex, on its own branch `review/<name>` in its own worktree `.loops/review-<name>`; Risa then plans and builds it. Start one with `{{prd}} prototype <name>`. Fill each prompt's placeholders before pasting: `<worktree>` is the worktree's absolute path, `<branch>` is `review/<name>`, `<trunk>` the project's trunk branch.

## The opening prompt

Paste it into the outside tool as the prototype's first message:

```text
You are building a design prototype, "<name>", with me. I steer it by hand; a separate system plans and builds the real version from it later.

Where you work:
- Work only in <worktree>, on the branch <branch>. Run every command from there, and edit no file outside it. If it is on any other branch, stop and tell me.
- Never open or edit another worktree under `.loops/` (a live PRD's or slice's above all) or the main checkout: other agents are working there now.

Running and checking:
- Start the project's own dev server from <worktree>; the project's README or docs name the command. If its port is taken, use another port; never stop a server you didn't start.
- Check by looking at the result and with tests targeted at what you changed. Never run the full test suite.

Git:
- Commit only to <branch>. Never commit to <trunk>.
- Never merge or rebase, in either direction, and never switch branches.
- Never push, and never open a pull request.

Commands you never run: `{{prd}} land`, `{{prd}} slice` and `{{prd}} rm`. They act on running work and on <trunk>.

If one of these rules, or a permission, blocks you, stop and tell me; never work around it.

As we go, keep a running list of each design decision I make, with its reason, and of all wording I approve, word for word. I will ask for both when we freeze the prototype.

Start by confirming the folder and branch you are on, then ask me what we are building.
```

## The freeze prompt

Paste it into the same session when the design is settled:

```text
We are freezing the prototype "<name>". Change nothing more in the design. Do these steps in order:

1. In <worktree>, commit all of the prototype's work to <branch>. Leave out HANDOFF.md, secrets and .env files. Don't merge, push or commit to <trunk>.
2. Write HANDOFF.md at the root of <worktree>, replacing any earlier one. Never commit it. Its reader has not seen our conversation, so make it complete on its own. Give it these sections:
   ## Decisions: each design decision I made and its reason, with what we tried and rejected.
   ## Approved wording: all wording I approved, word for word, and where each piece appears. List wording I haven't approved separately.
   ## What must keep working: the behaviour the real version must keep, the prototype's own and what was there before, with how you checked each.
   ## Unfinished: what is missing, faked, hard-coded, broken or untested, and any question still open.
   ## Pinned commit: the full SHA of the last commit on <branch>.
   ## Left uncommitted: each file step 1 left out that `git status` still shows, and why, or "none".
3. Run `git status`: HANDOFF.md must be the only uncommitted file, apart from those its Left uncommitted section lists. Correct that section if it differs, and name those files to me.
4. Tell me the path of HANDOFF.md and the pinned commit, then stop. Make no more changes.
```

## The Codex permission profile

Tested on codex-cli 0.177.4; a newer Codex may read it differently. A sample for a file of its own, `~/.codex/prototype.config.toml`, which Risa never installs; replace the project path (the main checkout's) and the folder names:

```toml
default_permissions = "prototype"
approval_policy = "on-request"

[permissions.prototype]
extends = ":workspace"

[permissions.prototype.filesystem]
"~/path/to/project/**/.env" = "deny"
"~/path/to/project/**/.env.local" = "deny"

[permissions.prototype.filesystem.":workspace_roots"]
"migrations" = "read"
```

Start Codex in the worktree with `codex -p prototype -c model_reasoning_effort=medium`: the worktree is the one folder the profile lets it write besides temp folders. Don't paste the sample into `~/.codex/config.toml`: its first two keys would change every Codex session on the machine.

- **Project folders it must not change are `read`, never `deny`:** a deny stops every process, not only Codex's edits, so the project's check command fails with EPERM on a folder it only reads (it did on `migrations/meta`).
- **`.env` and `.env.local` files are denied** at any depth of the main checkout and every worktree in its `.loops`. Give any other secret file its own line: Codex can read everything else on the machine, other projects' `.env` files included.
- **No GitHub in the sandbox:** the backlog session pushes the branch (_The hand-off_). A commit writes the main checkout's `.git`, outside the sandbox too, so Codex asks: approve each one, with no standing rule.
- **The inbox store isn't writable,** so the hand-off is a local file, `HANDOFF.md`.
- **`127.0.0.1` and `ps` fail with EPERM:** nothing Codex runs can listen there, reach a dev server or a local test Postgres, or list processes. Run the dev server and look at it yourself; for a check whose tests need a port or the database, approve that one command.
- **The worktree sits inside `.loops`** so that its tests get their own test database.
- **No broad allow rules for `{{prd}}` or the package manager:** an allowed command runs outside the sandbox, with everything it starts.

## The hand-off

The user points the backlog session at a frozen prototype. The backlog session then:

1. **Reads `HANDOFF.md`** in `.loops/review-<name>`, and checks that its pinned commit is the tip of `review/<name>`. It also runs `git status` there: `HANDOFF.md` must be the only uncommitted file, apart from those its _Left uncommitted_ section lists, since removing the worktree deletes the rest with no warning. If any of this fails, or a section is missing, it asks the user before going on.
2. **Pushes the branch:** `git push origin review/<name>`, never forced.
3. **Files the items and a draft PRD** from the hand-off, the PRD naming `review/<name>` and the pinned commit as its source. `HANDOFF.md` is never committed and goes with the worktree, so the PRD carries its decisions, approved wording, what must keep working and what is unfinished.

It never merges the review branch: the prototype is a source to build from, not code to land. Once the PRD is planned, the user removes the worktree with `{{prd}} rm review-<name> --force` (`HANDOFF.md`, uncommitted, makes it refuse without `--force`); the unmerged branch stays.
