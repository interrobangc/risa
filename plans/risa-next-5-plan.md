# Plan: risa-next-5

> Source PRD: [`plans/risa-next-5-prd.md`](risa-next-5-prd.md). User-story numbers (US) refer to it. Items RISA-1017 (its hosts half is `risa-next-5-2`), RISA-1092. Topic `risa-next-5`.

## Status

**From the user:** (none yet)

**Landing mode:** run everything through (run-through start, 2026-11-29): start every ready slice, land each green wave, ask only real questions.

**Now:** all five slices merged (1 bb80276, 3 f9e5e41, 2 d38e4fd, 4 74eb765 `feat!` with BREAKING CHANGE footer, 5 6198ad7). `risa sync` skipped (no shared files with main). Tier none: the gate is a full `risa check` on the tip. Full checks so far: timeouts under load (load 15-29) plus one real fail, `loops/dispatch-release.test.mjs:49` (linkedRoot null with the pin route), fixed by slice 4 (64887f3: pin step fails open), merged 8bfb678. Gate: `risa ci run unit` (tier now unit: LICENSE). Then: `risa pr`, `risa review`, land all five in one landing (the last), docs at landing, `risa rm`.

| Slice | Wave | State  | Merge into `prd/risa-next-5` |
| ----- | ---- | ------ | ---------------------------- |
| 1     | 1    | merged | bb80276                      |
| 3     | 1    | merged | f9e5e41                      |
| 2     | 2    | merged | d38e4fd                      |
| 4     | 2    | merged | 74eb765                      |
| 5     | 3    | merged | 6198ad7                      |

**On landing:** message `prd-fixes-bug` (Capt Saru) that the pin is in main: RISA-1103 waits on it.

**Slice models:** all five opus (each is real logic or prose judgment).

**Backlog:** claim each slice's item as it starts. Slices 1 and 2: RISA-1092 (`done` after 2). Slices 3, 4 and 5: RISA-1017 (`done` after 5).

## Architectural decisions

- **One module knows where the config is** (`loops/config.mjs`); the pin and setup modules ask it (`configIn`, `configPath`), never build a config path themselves.
- **One pure decision for the pin** (`loops/pin.mjs`): none, run `<folder>` or missing. `bin/risa` only acts on it; no env guard (PRD _Decisions_).
- **`bin/risa`'s order:** `install` first (no config, no pin), then the pin, then `--root`, `backlog`, `init`/`config`, `prd.sh`. Slices 3 and 4 both edit it, in that order.
- **No network and never this checkout's config in tests:** temp `HOME`, temp repos, `file://` sources, `RISA_MACHINE_CONFIG` empty or a temp file.
- **Breaking:** slice 4's commit is `feat(pin)!: …` with a `BREAKING CHANGE:` footer; slice 5's CHANGELOG line says what a project does before taking the release.

## How to run this plan

- **Waves:** wave 1 runs slices 1 (`loops/config.mjs`) and 3 (`loops/install.mjs`, `bin/risa`). Wave 2 runs slices 2 (`loops/setup.mjs`, after 1: `config check` from a release) and 4 (`loops/pin.mjs`, `bin/risa`, after 3: the route order and the install line). Wave 3 is slice 5 (README, LICENSE, CHANGELOG, after 1 to 4: it documents them).
- **Gate:** `risa check --quick "slice hand-off"` before each hand-off; `pnpm check` once on the merged tip at landing.
- **Other topics:** the row's hot files are `loops/config`, `loops/setup`, `loops/install`, `loops/pin`, `bin/risa`, `loops/docs/project-config.md`, `README.md`, `LICENSE`, `CHANGELOG.md` and `package.json`. No running topic holds any of them (cross-machine-messages: `loops/prd.sh`, `loops/dispatch`, …; fixes-bug: `loops/ship`, `release/`, …). No slice edits `loops/prd.sh`, `loops/dispatch.mjs` or anything under `release/`; slice 4 runs `release/ship-smoke.test.mjs` to show ship's notify still reaches an older-pinned project. Planned or held rows that meet these files: `usage-aware-drain` (`README.md`, `loops/docs`) and `risa-next-3` (`README.md`, held); if either starts first, slice 5 waits for its README edit to land.
- **Answered:** a85 (the pin picks the release, by default) and a86 (MIT, the user's answer).
- **Docs:** each new module's header comment; `loops/docs/project-config.md` gains one line on `risaVersion` (slice 4, within its budget); slice 5 writes the README.

## Slice 1: The loader from a release reads the repo you are in

Stack: no · Reads: loops/docs/project-config.md · Tests: unit · Blocked by: none · Check: loops/config.test.mjs

**User stories:** US 7.

**Build:** PRD _Implementation decisions_, _The loader from a release_. In `loops/config.mjs` `configPath`, the branch that today fires for a tool folder under `node_modules` also fires for one whose parent is `$HOME/.risa/releases` (resolve symlinks; `HOME` from the env passed in, so tests give a temp one; don't import `loops/pin.mjs`, which imports this module). In the CLI, `check` prints `config ok: <file>` on success. Update the header comment.

**Acceptance criteria:**

- Unit test (`loops/config.test.mjs`, beside its `node_modules` cases): a tool folder at `<tmp HOME>/.risa/releases/v9.9.9` with its own config picks a temp repo's config when cwd is in that repo (main checkout and a subfolder), its own when cwd is outside any checkout; `RISA_CONFIG` wins; a tool folder elsewhere is unchanged.
- The same file: `node loops/config.mjs check` on a good config prints `config ok: <file>` and exits 0; on a bad one, unchanged.

**Blocked by:** none. **Blocks:** 2, 5.

## Slice 2: `risa init --prefix` and `risa config check`

Stack: no · Reads: loops/docs/project-config.md · Tests: unit · Blocked by: 1 · Check: loops/setup.test.mjs

**User stories:** US 6, 7.

**Build:** PRD _Implementation decisions_, _Init's prefixes_ and _The loader from a release_. In `loops/setup.mjs`: `cli` accepts `--prefix <kind>=<prefix>` for `init` any number of times (kinds `prd`, `slice`, `plan`, `hotfix`); `initFiles` takes the prefixes and writes them over the defaults; an unknown kind or a value with no `=` exits 2 with the usage line; a prefix the loader refuses exits 2 with its line (the existing `configProblems` path), writing nothing. `cli` gains `config check`: loads the config as `config.mjs check` does from the current directory (`configPath` with the process env and cwd) and returns the same lines and exit. Update the usage line and the header comment, and the README's _Start a project_ sentence.

**Acceptance criteria:**

- Unit test (`loops/setup.test.mjs`): `init --name acme --prefix prd=feature/ --prefix slice=part/` writes those two and the default `plan/` and `hotfix/`, and the config passes `config check`; `--prefix nope=x/`, `--prefix prd` and a prefix the loader refuses each exit 2 with one line and write nothing.
- The same file: `cli(["config", "check"], <temp repo>)` with `RISA_CONFIG` unset names that repo's config file in `config ok: <file>`; a broken config there exits 2 with its problem lines.

**Blocked by:** 1. **Blocks:** 5.

## Slice 3: `risa install <version>`

Stack: no · Reads: README.md · Tests: unit · Blocked by: none · Check: loops/install.test.mjs

**User stories:** US 1, 2.

**Build:** PRD _Implementation decisions_, _Install_. `loops/install.mjs` (new): a pure `installPlan({ version, from, origin, home })` (the folder, the source, or the refusal) and a CLI `install <version> [--from <url>]` that runs `git clone --depth 1 --branch v<version> -c advice.detachedHead=false <source> <folder>`, reuses a folder already at the tag's commit (`git ls-remote` the tag against the folder's `HEAD`), refuses one at another commit, an unknown tag (git's failure, one line, the folder removed), and a missing source; runs `node <folder>/loops/machine.mjs check`; prints `install=` (or `reused=`) and `link=`. Exit 2 on a refusal. Route `risa install` in `bin/risa` first, before every other route (PRD _Architectural decisions_ order).

**Acceptance criteria:**

- Unit test (`loops/install.test.mjs` (new)): a temp source repo holding a copy of `bin/`, `loops/` and `backlog/` tagged `v9.9.9`, a temp `HOME`, `RISA_MACHINE_CONFIG` empty: `bin/risa install 9.9.9 --from file://<src>` clones it, prints both lines, and `<HOME>/.risa/releases/v9.9.9/bin/risa --root`, run from a temp directory outside any checkout (never the test's own cwd, which is this checkout), answers that folder; the reuse check compares the tag's peeled commit with the folder's `HEAD`; a second run prints `reused=`; a folder at another commit and an unknown tag each exit 2 with one line; `<HOME>/.local/bin` doesn't exist after any run. `installPlan`'s refusals without `--from` and with no origin.

**Blocked by:** none. **Blocks:** 4, 5.

## Slice 4: The pin picks the release

Stack: no · Reads: loops/docs/project-config.md · Tests: unit · Blocked by: 3 · Check: loops/pin-target.test.mjs

**User stories:** US 3, 4.

**Build:** PRD _Implementation decisions_, _The pin_. In `loops/pin.mjs`: `pinTarget({ toolRoot, env, cwd, home })` (new, pure apart from reading the config and whether the pinned folder exists) returns `{ kind: "none" }`, `{ kind: "run", root }` or `{ kind: "missing", line }`; the config is `env.RISA_CONFIG`'s when it is a pin (one equal to `env.RISA_CONFIG_FOUND` is an inherited found mark, as `loops/lib.sh` `find_repo` reads it, and counts as unset), else `configIn` of the cwd's checkout (none: no pin; one that doesn't load: none); `runningRelease(toolRoot, home)` null (a checkout) or equal to the pin: none; it takes the command's first word, and `ask` or `asks` with the pinned release missing is none, not missing (PRD _Decisions_: the asks queue passes a missing pin). A CLI verb `target` prints the folder (run), nothing (none), or the line on stderr with exit 2 (missing); the existing no-verb warning stays. In `bin/risa`, after the install route and before `--root`: run `node "$root/loops/pin.mjs" target`; exit 2 passes its line through; a folder execs `"$folder/bin/risa" "$@"`. Add one line on `risaVersion` to `loops/docs/project-config.md` (within its budget). Commit as `feat(pin)!` with a `BREAKING CHANGE:` footer. Every `risa` call now starts one more Node process (`pin.mjs target`); keep the verb's imports small.

**Acceptance criteria:**

- Unit test (`loops/pin-target.test.mjs` (new)): `pinTarget` for no pin, a checkout tool folder, a release already at the pin, an installed pinned release (run, its folder), an uninstalled one (missing, the line naming `risa install <pin>`), `v`-prefixed and bare pins, `RISA_CONFIG` over the cwd, and a `RISA_CONFIG` equal to `RISA_CONFIG_FOUND` (another project's found mark) ignored for the cwd's config.
- The same file, integration: two fake release folders under a temp `HOME` (copies of `bin/` and `loops/`), a temp project pinning the older: `<newer>/bin/risa --root` from the project prints the older folder; with the older removed it exits 2 with the line; from a folder outside any project it prints the newer; with the older removed, `<newer>/bin/risa asks --json` from the project runs (no refusal); with the pinned release missing, `<newer>/bin/risa install 9.9.9 --from …` from the project still runs (install comes before the pin).
- `release/ship-smoke.test.mjs` passes unchanged (run it; don't edit anything under `release/`, fixes-bug's hot file): its notify case files into a project pinning a release that isn't installed.
- `pnpm docs:budget` passes.

**Blocked by:** 3. **Blocks:** 5.

## Slice 5: The README for outsiders, the license, the changelog

Stack: no · Reads: README.md, loops/docs/project-config.md · Tests: none · Blocked by: 1, 2, 3, 4 · Check: none (Markdown, `LICENSE` and one `package.json` field: `pnpm format:check`, `pnpm docs:budget`, `pnpm docs:headings`)

**User stories:** US 5, 8.

**Build:** PRD _Implementation decisions_, _Docs for outsiders_. Rewrite `README.md` for a reader who has never seen Risa, in this order: what Risa is; requirements (macOS and iTerm2 today, other hosts in `risa-next-5-2`; Claude Code, `gh`, git 2.28+, Node 24); install (the public clone `git clone --depth 1 --branch v<x> https://github.com/interrobangc/risa.git ~/.risa/releases/v<x>`, the link, the machine check; later releases with `risa install`); the machine config (one example); a first project (`risa init` with its flags, the machine config line, `risa config check`, `risa backlog add`, `risa plan <topic> --open`); versions and pins (`risaVersion` picks the release; the refusal and its fix); the role docs (`risa doc <role>`); license. Keep _Layout_ and _Develop_ at the end. `LICENSE` (new: MIT, a86; the copyright holder is the GitHub owner, `interrobangc`, as `package.json` names no author) and `"license": "MIT"` in `package.json`. `CHANGELOG.md` _Unreleased_: `risa install`, `risa init --prefix`, `risa config check`, and the pin's change (a project pinning a release not installed on its machine installs it, `risa install <pin>`, or bumps its pin before taking this release).

**Acceptance criteria:**

- `pnpm format:check`, `pnpm docs:budget` and `pnpm docs:headings` pass.
- Every command the README shows exists with the flags it shows (`bin/risa install`, `init --prefix`, `config check`, `doc`, `backlog add`, `plan`); the reviewer runs `risa <cmd> --help` or the usage line for each.

**Blocked by:** 1, 2, 3, 4. **Blocks:** none.
