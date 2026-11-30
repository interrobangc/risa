# Changelog

Each release's changes a project may need to act on. A change to a generic role doc's `##` headings or its last section (`loops/docs/*.md`; a project's additions name them) gets a line here naming the doc and the heading, or `pnpm check` fails (`loops/docs-headings.mjs`).

## Unreleased

## v0.5.0

- `inbox.planning: true` keeps the backlog, its PRD table and the archive in the inbox store; `risa backlog to-store` moves an existing backlog there (private store, one trunk commit).
- `risa backlog plans pull|save|status|show <topic>` keeps a store topic's plan as a pulled copy in a worktree, saved back in one store commit (refused when the store's copy changed since the pull); with `inbox.planning`, `prd list` counts a plan only in the store as planned.
- `risa backlog plans pull <topic> --new` gives a topic neither the trunk nor the worktree's HEAD holds an empty store copy (`new store topic: <topic>`); with `inbox.planning`, `land`, `rm`, the landed checks and the fleet's offer read a store topic's plan from the store, and `land` and `rm` refuse unsaved store edits; `new prd` and `new plan` pull the topic's copy at start, and the planner's and orchestrator's prompts save it to the store in place of committing it.
- `risa backlog to-store` also moves the plans folder's PRDs, plans and histories into the store (on a project already on `inbox.planning`, only those), skipping and naming a topic that is running or being planned; a rerun moves the skipped ones (RISA-1214).
- `risa message --console` files a signed console message (one JSON object `{ id, to, text, sentAt, sig }` on stdin, `to` `backlog`; HMAC-SHA256 with `console.key` in `RISA_CONSOLE_DIR`, else `~/.risa/console/`) in the project's mailbox with `via: "console"`. `messages` and the tool-call note print it `from the user (console)` only when its signature verifies; otherwise as a peer's, marked `(unverified console claim)`. The backlog prompt takes a verified one as the user's word and relays questions in console mode. `context --all --json` gives each row a `label`: the session's flavor label, `null` under flavor `none` (RISA-1215).

## v0.4.0

- `inbox.md` gains a last section, _Research notes_: where notes live in the inbox store and the four `research` verbs.
- New `risa research <list|show|edit|append>` keeps research notes (`research/<topic>.md`) in the inbox store, shared by every project and machine; the backlog prompt's hand-off rule points to it.
- Risa runs on Linux, or a Mac without iTerm2: sessions open as windows of a tmux session, `risa` (`tmux attach -t risa`), notifications go through `notify-send`, and `risa autostart` writes a systemd user service and timer; a Mac with iTerm2 is unchanged. `RISA_HOST_TABS=iterm|tmux` and `RISA_HOST_AUTOSTART=launchd|systemd` force a host (RISA-1102).
- `orchestrator.md` gains _Docs at landing_, the section the orchestrator prompt already cited: where a wave's decisions go, trimming, the docs budget, then `status-trim` (RISA-1130).
- `planner.md` gains _What to ask_, the section the planner prompt cited (a project's additions under the same heading now end it instead of following the doc) (RISA-1174).
- `planner.md` gains _Landing a plan branch_, the section the planner prompt cited: the plain local landing of a plan branch (RISA-1174).

## v0.3.0

- **Breaking: the pin picks the release.** Run from a release, `risa` in a project whose config sets `risaVersion` runs `~/.risa/releases/v<pin>`, whatever `~/.local/bin/risa` links to; when that release isn't installed it refuses (exit 2) with `risa: this project pins v<pin> (risaVersion) but it isn't installed: risa install <pin>`. Before taking this release, a project pinning a release not installed on its machine runs `risa install <pin>` there or bumps its pin; `risa ask` and `risa asks` still run (RISA-1017).
- `risa install <version> [--from <url>]` clones a release tag into `~/.risa/releases/v<version>`, runs the machine check there and prints `install=` and `link=` lines; it never relinks `~/.local/bin/risa` (RISA-1017).
- `risa init --prefix <kind>=<prefix>` (repeatable; kinds `prd`, `slice`, `plan`, `hotfix`) sets `branches.prefixes`, and `risa config check` checks the current repo's config and prints `config ok: <file>`; run from a release, the loader reads the current repo's config, not Risa's own (RISA-1092).
- Risa is MIT licensed (`LICENSE`), and the README is rewritten for someone new to it (RISA-1017).

## v0.2.8

## v0.2.7

## v0.2.6

## v0.2.5

- A new generic doc, `ship.md` (`risa doc ship`), for `risa ship <version>`: the title _# Ship_ only, no `##` headings, so _Ship_ is its last section (RISA-1053).
- New `##` sections others already pointed at: `machinery.md` gains _The dispatcher_, _The load gate_ and _Recorded sessions_; `orchestrator.md` gains _Rules across PRDs_ and _The check gate_ (RISA-1051).
- Role additions can target a section: an additions `## <Heading>` that names one of the generic doc's `##` headings ends that section instead of following the doc; the rest still follow it (`project-config.md`, RISA-1049).
