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
3. Run `git status`: HANDOFF.md must be the only uncommitted file, apart from anything you left out in step 1. Name those files to me.
4. Tell me the path of HANDOFF.md and the pinned commit, then stop. Make no more changes.
```

## The Codex permission profile

Tested on codex-cli 0.177.4; a newer Codex may read it differently. A sample for `~/.codex/config.toml`, which Risa never installs; replace the project path and the folder names:

```toml
default_permissions = "prototype"
approval_policy = "on-request"

[permissions.prototype]
extends = ":workspace"

[permissions.prototype.filesystem]
"~/path/to/project/.env" = "deny"

[permissions.prototype.filesystem.":workspace_roots"]
"migrations" = "read"
"**/.env" = "deny"
"**/.env.local" = "deny"
```

Start Codex in the worktree, the one folder the profile lets it write besides temp folders.

- **Project folders it must not change are `read`, never `deny`:** a deny stops every process, not only Codex's edits, so the project's check command fails with EPERM on a folder it only reads (it did on `migrations/meta`).
- **`.env` files are denied,** the main checkout's too: the profile otherwise lets Codex read outside the worktree.
- **No GitHub in the sandbox:** the backlog session pushes the branch (_The hand-off_). A commit writes the main checkout's `.git`, outside the sandbox too, so Codex asks: approve each one, with no standing rule.
- **The inbox store isn't writable,** so the hand-off is a local file, `HANDOFF.md`.
- **`127.0.0.1` and `ps` fail with EPERM:** Codex can't open the dev server or list processes. Run the server and look at it yourself, or approve that one command.
- **The worktree sits inside `.loops`** so that its tests get their own test database.
- **No broad allow rules for `{{prd}}` or the package manager:** an allowed command runs outside the sandbox, with everything it starts.

## The hand-off

The user points the backlog session at a frozen prototype. The backlog session then:

1. **Reads `HANDOFF.md`** in `.loops/review-<name>`, and checks that its pinned commit is the tip of `review/<name>`. It also runs `git status` there: `HANDOFF.md` must be the only uncommitted file, apart from files the freeze named, since removing the worktree deletes the rest with no warning. If any of this fails, or a section is missing, it asks the user before going on.
2. **Pushes the branch:** `git push origin review/<name>`, never forced.
3. **Files the items and a draft PRD** from the hand-off, the PRD naming `review/<name>` and the pinned commit as its source. `HANDOFF.md` is never committed and goes with the worktree, so the PRD carries its decisions, approved wording, what must keep working and what is unfinished.

It never merges the review branch: the prototype is a source to build from, not code to land. Once the PRD is planned, the user removes the worktree with `{{prd}} rm review-<name> --force` (`HANDOFF.md`, uncommitted, makes it refuse without `--force`); the unmerged branch stays.
