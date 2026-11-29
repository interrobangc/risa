# Plan: risa-next-5-2

> Source PRD: [`plans/risa-next-5-2-prd.md`](risa-next-5-2-prd.md). User-story numbers (US) refer to it. Item RISA-1102. Topic `risa-next-5-2`.

## Status

**From the user:** (none yet)

**Landing mode:** run everything through (started run-through; land each green wave, ask only real questions).

**Now:** wave 2 landed in main as b343e33 via PR #90 (2026-11-29, --no-review: Codex out of credits; tier none; landed on an unsynced tip, typecheck only, main's 6 commits share no file). Slice 2 worktree removed. Next session: start wave 3 (slice 3, opus, Markdown only): `risa sync` first, then `risa slice risa-next-5-2 3`; its gate is `pnpm format:check`, `pnpm docs:budget`, `pnpm docs:headings`; open the PR with `risa pr` and land without `risa review` (docs only). Then `risa backlog done RISA-1102`, file the plan's On-landing fixes-nit (already RISA-1164), and `risa rm risa-next-5-2`. For slice 3: `loops/watchdog.mjs`'s header still says "The LaunchAgent" (code comment, not Markdown: leave it, or note RISA-1164). Slice 2 departures: `WorkingDirectory` unquoted (systemd doesn't unquote it), `%`/`$` escaped. Known: the full check flakes under load (3 unnamed failures, twice; rerun green). Codex out of credits: land with --no-review while that holds. RISA-1172 (tmux session prefix match) filed as fixes-bug.

| Slice | Wave | State  | Merge into `prd/risa-next-5-2` |
| ----- | ---- | ------ | ------------------------------ |
| 1     | 1    | landed | d150a9f (PR #85)               |
| 2     | 2    | landed | e555374 (PR #90)               |
| 3     | 3    | ready  |                                |

**Slice models:** 1 and 2 opus (backend logic and stubs to work out); 3 opus (prose for outsiders).

**Backlog:** claim RISA-1102 as slice 1 starts; `done` after slice 3.

## Architectural decisions

- **The host layer stays the one door** (`loops/host.mjs`): only it runs `osascript`, `tmux`, `notify-send`, `launchctl` or `systemctl`. Callers use `canOpenTabs`, `openTab`, `notify`, `autostartHost` and `hostTools`, never a backend's name.
- **A Mac with iTerm2 is unchanged:** the same AppleScript, the same opener sentences, the same plist and launchctl calls. Existing tests pass with at most an added `RISA_HOST_AUTOSTART=launchd` in their env.
- **Under Vitest no real host program runs:** tmux, notify-send and systemctl are found only through `RISA_TMUX`, `RISA_NOTIFY_SEND` and `RISA_SYSTEMCTL` (with `RISA_SYSTEMD_USER_DIR`); the autostart host must be named (`RISA_HOST_AUTOSTART`) or `autostartHost` throws, as `launchd` does today.
- **No running topic's hot file:** nothing under `loops/dispatch`, `loops/rotate`, `loops/prompts`, `loops/sample-project` or `release/`. The no-tabs message keeps its start, `iTerm2 isn't here (`, which `loops/rotate-fixture.mjs` matches.

## How to run this plan

- **Waves:** wave 1 is slice 1 (tabs and notifications: `loops/host.mjs`, `loops/open-session.sh`, `loops/ask.mjs`). Wave 2 is slice 2 (autostart: `loops/host.mjs`, `loops/autostart.mjs`; after 1: `hostTools` reads `tabsHost`). Wave 3 is slice 3 (README and CHANGELOG, after 1 and 2: it documents them).
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing.
- **Other topics:** the row's hot files are `loops/host`, `loops/open-session.sh`, `loops/ask.mjs`, `loops/autostart`, `README.md` and `CHANGELOG.md`. No running topic holds them (self-recovery-3: `loops/dispatch`, `loops/rotate`, …; fixes-bug: `release/ship`). Held or planned rows that meet them: `asks-relay` (held: `loops/host.mjs`, `loops/ask`), `staging-ship` (held: `loops/ask`), `risa-next-3` (held: `README.md`) and `research-store` (planned: `CHANGELOG.md`); if either starts first, the slice editing that file waits for its edit to land.
- **On landing:** file the `fixes-nit` item for the dispatcher's two "needs iTerm2" refusals the recover prompt's "an iTerm2 tab", and the "macOS notification" wording in `loops/prd.sh`'s help and `loops/dispatch.mjs`'s header (name tmux and notify-send too), after self-recovery-3 (PRD _Decisions_).
- **Docs:** `loops/host.mjs` and `loops/autostart.mjs` header comments (slices 1 and 2); slice 3 writes the README and CHANGELOG.

## Slice 1: Tabs in tmux, notifications through notify-send

Stack: no · Reads: README.md · Tests: unit · Blocked by: none · Check: loops/host.test.mjs

**User stories:** US 1, 2, 3, 4, 5.

**Build:** PRD _Implementation decisions_, _The tabs backend_ and _Notifications_. In `loops/host.mjs`: new `tabsHost(env)` (`RISA_HOST_TABS`, then iTerm2 as `canOpenTabs` checks today, then tmux: `RISA_TMUX`, else `tmux` on the PATH unless `env.VITEST`); `canOpenTabs` from it; `openTab` runs the AppleScript for `iterm` (unchanged) or the tmux commands for `tmux` (session `RISA_TMUX_SESSION`, default `risa`; `has-session`, then `new-session -d` for the first window or `new-window` with `-d` only in the background; `-n <title>`, `-e PATH=<env.PATH>`, the line as the window's command). The CLI's `tab` prints the kind on stdout on success and `tabsHost`'s `where` on `NO_TABS` (iTerm2's folder, then `, and no tmux on the PATH`). `notify`: `osascript` as now, else `notify-send` (`RISA_NOTIFY_SEND`, else on the PATH unless `env.VITEST`), bounded the same way. Update the header comment (the host list, the env). In `loops/open-session.sh`: read the kind; for `tmux` say `Opened <session> in a new tmux window in session <s> (tmux attach -t <s>) (<how>).` (`background` before `tmux` when it is); the iTerm2 sentences and the `iTerm2 isn't here (…)` line unchanged. In `loops/ask.mjs` `tell`: "the desktop notification" for "the macOS notification".

**Acceptance criteria:**

- Unit test (`loops/host.test.mjs`, beside its tabs cases): `tabsHost` picks iTerm2 when its folder and a stub osascript are there, a stub tmux (`RISA_TMUX`) when iTerm2 isn't, none with neither; `RISA_HOST_TABS=tmux` wins over iTerm2; with `VITEST` set and no `RISA_TMUX`, a `tmux` on the PATH is not found.
- The same file: a logging stub tmux sees `has-session`, then `new-session -d -s risa -n <title> -e PATH=<path> <line>` for the first tab and `new-window -t risa: -n <title> -e PATH=<path> <line>` (with `-d` only for the background) once the session exists; `RISA_TMUX_SESSION` renames it.
- The same file: `host.mjs tab` prints `tmux` (or `iterm`) on success; `NO_TABS` prints the iTerm2 folder and `and no tmux on the PATH`; `notify` with no osascript and a logging stub notify-send runs it with the title and text, and returns null with neither.
- `loops/open-session.test.mjs` and `loops/rotate-self.test.mjs` pass unchanged.

**Blocked by:** none. **Blocks:** 2, 3.

## Slice 2: Autostart as systemd user units

Stack: no · Reads: loops/docs/recovery.md · Tests: unit · Blocked by: 1 · Check: loops/autostart.test.mjs

**User stories:** US 6, 7.

**Build:** PRD _Implementation decisions_, _Autostart_. In `loops/host.mjs`: new `autostartHost(env)` (`RISA_HOST_AUTOSTART`, else `process.platform`: `darwin` launchd, `linux` systemd, else throws naming the platform; under Vitest it must be named), returning `{ kind, dir, fileOf, loaded, load, unload }` by label; the launchd backend is today's `launchd` (keep it exported) with `load` taking the label; the systemd backend uses `RISA_SYSTEMD_USER_DIR` (else `$XDG_CONFIG_HOME/systemd/user`, else `~/.config/systemd/user`) and `RISA_SYSTEMCTL` (else `systemctl`), always with `--user`: `loaded` is `is-active <label>.timer`, `load` is `daemon-reload`, `enable --now <label>.timer`, `start --no-block <label>.service` (the oneshot runs once now without waiting, as RunAtLoad), `unload` is `disable --now <label>.timer` then `stop <label>.service`; both required under Vitest. New `hostTools(env)`: `["osascript"]` for iTerm2, `["tmux"]` for tmux, `[]` for none; drop `HOST_TOOLS`. In `loops/autostart.mjs`: new pure `units({ main, path, label, tool })` (the service: `Type=oneshot`, `WorkingDirectory`, `Environment=PATH=…`, `ExecStart=/bin/bash <tool>/prd.sh watchdog`, `KillMode=process`, `StandardOutput=append:<log>`, `StandardError=append:<log>`; the timer: `OnStartupSec=30s`, `OnUnitActiveSec=300s`, `WantedBy=timers.target`); `install`, `remove` and `status` write, check and delete the host's files (the plist, or the service and timer) through `autostartHost`; `status`'s release check reads the service's `ExecStart`, and its tool check the service's `Environment=PATH=` (as `pathOf` reads the plist's), on systemd; quote `ExecStart`'s and `WorkingDirectory`'s paths in the unit text so a folder with spaces works; `TOOLS` uses `hostTools`; the Automation line only for launchd with iTerm2, the lingering line (`loginctl enable-linger $USER` keeps it running after logout) only for systemd; the messages name a LaunchAgent or the systemd units by kind. Update the header comment.

**Acceptance criteria:**

- Unit test (`loops/autostart.test.mjs`): `units` gives a service and timer with the lines above for a temp main and tool folder (pure).
- The same file: with `RISA_HOST_AUTOSTART=systemd`, a temp `RISA_SYSTEMD_USER_DIR` and a logging stub `RISA_SYSTEMCTL`, `install` writes both files and calls `--user daemon-reload`, `enable --now <label>.timer`, `start --no-block <label>.service` and prints the lingering line; `status` reports installed and active (exit 0) or not active (exit 1); `remove` disables, stops and deletes both.
- The same file: the test's env sets `RISA_HOST_TABS` (or `RISA_ITERM_APP`) so its tool list is the same on a Mac and on Ubuntu CI; the existing launchd cases pass with `RISA_HOST_AUTOSTART=launchd`; with `VITEST` set and no `RISA_HOST_AUTOSTART`, and with `RISA_HOST_AUTOSTART=nope`, `install` fails with one line; with tmux as the tabs host, `tmux` is among the tools on the job's PATH.
- `loops/host.test.mjs`'s launchd cases pass unchanged.

**Blocked by:** 1. **Blocks:** 3.

## Slice 3: The README and CHANGELOG name both hosts

Stack: no · Reads: README.md, loops/docs/recovery.md · Tests: none · Blocked by: 1, 2 · Check: none (Markdown only: `pnpm format:check`, `pnpm docs:budget`, `pnpm docs:headings`)

**User stories:** US 8.

**Build:** PRD _Solution_ and _Decisions_. In `README.md` _Requirements_: macOS with iTerm2, or Linux (or macOS without iTerm2) with tmux 3.0 or newer (`tmux attach -t risa` to watch the sessions); notify-send optional for desktop notifications; for `risa autostart`, launchd on macOS or systemd on Linux, with the lingering note; drop the line naming this topic. Where the README tells how to watch sessions or install autostart, say it for both hosts in a sentence each. In `CHANGELOG.md` _Unreleased_: one line, not breaking: tmux windows, notify-send and systemd user units on Linux or a Mac without iTerm2; a Mac with iTerm2 unchanged; `RISA_HOST_TABS` and `RISA_HOST_AUTOSTART` (RISA-1102).

**Acceptance criteria:**

- `pnpm format:check`, `pnpm docs:budget` and `pnpm docs:headings` pass.
- The README's requirements name both hosts and what each needs; the CHANGELOG has the one line.

**Blocked by:** 1, 2. **Blocks:** none.
