# PRD: risa-next-3-2

Item RISA-820 (cross-repo topics: a Risa topic can change a configured subproject's code, each side passing its own repo's checks). Topic `risa-next-3-2`. Plan: [`plans/risa-next-3-2-plan.md`](risa-next-3-2-plan.md).

## Decisions

| Decision                                                                                                                                                                                                                                                                                                 | Why                                                                                                                                                                                  | Source                                  | Cost to change later                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------- | ----------------------------------------------------- |
| A slice names the repo it changes with an optional `Repo: <project name>` field (a project's config `name`); left out, it is the topic's own repo. A topic's subproject sides are the set of its slices' `Repo` fields; there is no PRD-row or `risa.json` key for it                                    | the slice is where the work and its worktree are decided; a field keeps every existing plan valid                                                                                    | assumed                                 | medium: plans written with the field                  |
| Only a `tool.self` repo's topic (Risa's) may have a slice in another repo; any other refuses, naming that a subproject topic needing a Risa change files a Risa item                                                                                                                                     | the item's own words: one direction only                                                                                                                                             | assumed (the item, the user 2026-11-25) | low: one refusal                                      |
| The subproject side's commands run with the topic's Risa code, `<home topic worktree>/bin/risa …` (run from a checkout, `risa` ignores the pin), not the subproject's pinned release                                                                                                                     | the subproject is checked against the Risa it will pin; its pinned release may not know the change yet                                                                               | assumed                                 | medium: the slice prompt and the orchestrator's steps |
| The subproject must be listed in this machine's `machine.json`, with work on; the topic runs on its home machine. Otherwise the slice refuses, naming the line to add                                                                                                                                    | `risa-next`'s rule (a worktree per repo on the topic's home machine); a cross-machine topic is far bigger                                                                            | assumed                                 | low: a refusal                                        |
| In the subproject the side is named `<home>-<topic>` (worktree `.loops/<home>-<topic>`, branch `<its prd prefix><home>-<topic>`; slices `.loops/<home>-<topic>-<n>` on `<its slice prefix><home>-<topic>/<n>`), with a marker file `.loops/.cross/<home>-<topic>.json` (home, home main checkout, topic) | names are unique per repo (the item's note 2): the home's name keeps a side from meeting the subproject's own topics; the marker tells the subproject's `land` and `rm` it is a side | assumed                                 | medium: worktrees and markers in another repo         |
| Leases stay per repo: the side takes the subproject's check and browser leases and slots, and its topic worktree counts toward the subproject's PRD cap; only the load gate is machine-wide                                                                                                              | the item's note 1; a machine-wide budget is RISA-1170's (central-backlog-2)                                                                                                          | assumed                                 | low                                                   |
| The home topic lands only when every side's topic branch is clean, contains its trunk and passed a full check on its tip; `--force` doesn't skip that, `--force --by-user` does                                                                                                                          | the item: the topic lands only when all pass                                                                                                                                         | assumed (the item)                      | low: one gate                                         |
| After the home lands, the orchestrator asks the user to ship a release (a `--waits` question), never ships itself; the side then lands with its `risaVersion` bumped to that release, and its `land` refuses until that release is installed and its tag contains the home's landing                     | the item: Risa lands and releases first; only the user's word starts a ship (ship doc)                                                                                               | preference                              | low                                                   |
| `risa rm <topic>` in the home removes each side (its slice worktrees, topic worktree and marker, by the subproject's own teardown) once the side has landed in its trunk; an unlanded side refuses unless `--force`                                                                                      | a finished topic leaves nothing behind in another repo; an unlanded side is unmerged work                                                                                            | assumed                                 | low                                                   |
| No new command, no dispatcher change: the subproject's registry, backlog and dispatcher never see the side (no row there); the side's slices merge, sync and check with the existing commands                                                                                                            | `risa-next-3`'s rule: never write another project's backlog; `loops/prd.sh` and `loops/lib.sh` are running topics' hot files                                                         | assumed                                 | low                                                   |
| No docs slice: the orchestrator folds the `Repo` field and the cross landing order into the planner, orchestrator and machinery docs at landing                                                                                                                                                          | the handbook's docs-at-landing rule                                                                                                                                                  | assumed                                 | low                                                   |

**What the skeptic changed:** its go (plan skeptic) noted three minors, all taken: a side worktree already removed by the side's own `tidy` is skipped by `rm`; a side slice's check runs the side's whole suite (_Notes_); a new role-doc heading at landing adds this topic's own `CHANGELOG.md` line.

**Asked:** nothing. No `risa.json` or `machine.json` key is added, renamed or removed; no existing command's output changes for a topic without a `Repo` field; no existing file changes meaning; no dependency; the subproject's pin bump is the item's own design.

## Problem

A Risa change sometimes needs a matching change in a project that runs on Risa (Caretook): a new config key Risa reads, a hook it calls, a check it moves. Today that is two topics in two repos, planned and landed by hand in the right order: the Risa topic can't touch Caretook's code, Caretook's topic can't see Risa's unreleased code, and nothing stops one side landing while the other fails its checks.

## Solution

A Risa topic's plan can say that a slice changes a subproject (`Repo: caretook`). Starting that slice opens a worktree in the subproject's own repo, beside a topic worktree there for the side, and the slice agent works and checks there with the subproject's own checks, run by the topic's Risa code. The Risa side lands only when every side has passed its full check. Then the user ships a Risa release, the side's pin moves to it, and the side lands through the subproject's own pull request, review and CI. When the topic ends, its worktrees in the subproject go too.

## User stories

1. As a planner, I want to mark a slice as changing a subproject's code, so that one topic carries both sides of a change (RISA-820).
2. As an orchestrator, I want starting such a slice to open its worktree in the subproject, from a topic branch there, so that the slice works in that repo's own tree (RISA-820).
3. As an orchestrator, I want a slice in a repo this machine doesn't list, or whose work is off, refused with the line to fix it, so that nothing starts half set up (RISA-820).
4. As the user, I want a subproject topic that tries to change Risa refused, so that changes flow one way: Risa first (RISA-820).
5. As a slice agent in a subproject, I want my prompt to name my worktree, branch and the Risa command to run, so that I check the subproject against the Risa it will pin (RISA-820).
6. As the user, I want the Risa side to land only after each side passed its full check, so that a topic never lands half working (RISA-820).
7. As the user, I want the side to land only on a released Risa that carries the topic's Risa change, so that the subproject never pins a release without it (RISA-820).
8. As an orchestrator, I want `rm` at the end to remove the side's worktrees and marker, and refuse while a side hasn't landed, so that no work is lost and nothing is left behind (RISA-820).
9. As the subproject's dispatcher, I want the side's worktrees to count toward my PRD cap and take my leases, so that my machine's limits hold (RISA-820).

## Implementation decisions

### The cross module

A new deep module, `cross`, holds everything a topic knows about its sides, behind a small CLI the shell scripts call:

- `projectNamed(name)`: the machine config's repo whose project config has that `name`, as `{ main, configPath, config }`; or a refusal line: not listed on this machine (naming the `machine.json` line to add), or its work switch is off (the work switch's own line).
- `sliceRepo(planText, n)`: the slice's `Repo` field, or null (the slice-fields reader learns `Repo` as an optional field, printed only when set, with `--get repo`; a value that isn't a lowercase slug is a fields error).
- `sideRepos(planText)`: every distinct `Repo` field of the plan's slices.
- `sideNames(home, topic, sideConfig)`: the side's topic name `<home>-<topic>`, its worktree names, and its prd and slice branches from the side's own prefixes.
- Markers: `writeMarker(sideMain, { home, homeMain, topic })`, `readMarker(sideMain, sideTopic)`, `markerFor(sideMain, branch)` (the marker of a side branch, or null), `dropMarker`. A marker is JSON at `<side main>/.loops/.cross/<home>-<topic>.json`.
- CLI: `cross.mjs project <name>` (prints `main=` and `config=` lines, or the refusal on stderr, exit 1), `cross.mjs repo <n>` and `cross.mjs repos` (the plan on stdin), `cross.mjs names <home> <topic> --main <side main>` (`key=value` lines), `cross.mjs mark|marker|unmark …`.

### Starting a slice in a subproject

`new.sh slice <topic> <n>` reads the slice's `Repo` from the committed plan, as it reads `Stack`. A `Repo` naming another project:

- refuses unless the home's config sets `tool.self`, and refuses on `projectNamed`'s line;
- creates the side's topic worktree first when it is missing: this release's `new.sh prd <home>-<topic>` run from the side's main checkout (so it finds the side's config, trunk, prefixes, cap, stack hooks and install), then writes the marker;
- then this release's `new.sh slice <home>-<topic> <n>` there, taking the slice's fields from the home's plan text (a new `--plan-file` option) instead of the side's branch; inside the side, a `Repo` naming the side itself is its own repo, so it never recurses;
- prints the side's worktree, branch and the command to run there: `<home topic worktree>/bin/risa`. The side's topic worktree prints no orchestrator line: the home's orchestrator runs it.

### The slice prompt

`prompt slice <topic> <n>` for a slice in another repo names the side's slice worktree and branch (from `sideNames`), says every Risa command there runs as `<home topic worktree>/bin/risa` (plain `risa` runs the subproject's pinned release), takes the formatter and stack line from the side's config and worktree, and keeps the rest. A slice with no `Repo` gets today's prompt, byte for byte.

### The land gates

A new module, `cross-gate`, answers `land` before its CI gate, after its sync refusal:

- **Home:** a `prd/` branch of a `tool.self` repo whose plan has sides: for each side, its topic branch exists, its worktree is clean, it contains the side's trunk, and its full check record (the `<name>-checked` file in its git dir, `full`) is on its tip. Otherwise it refuses, naming the side and the step (`sync`, `check`) to run there with the home's Risa command. `--force` keeps the gate; `--force --by-user` skips it and the report says so.
- **Side:** a branch with a marker: the home's trunk holds the topic's last landing (the landed module's `lastLanding`); the side's `risaVersion` at its tip names a release that is installed (`~/.risa/releases/v<x>`) and whose tag in the home repo contains that landing. Otherwise it refuses, naming what's missing (land the home first, ship a release, bump `risaVersion`, `risa install <x>`).
- Neither applies to a branch with no sides and no marker: those land as today.

### Ending the topic

`rm.sh <topic>` on the home's PRD worktree, for a topic whose plan has sides: for each side with a marker, refuses while its topic branch isn't merged into the side's trunk (unless `--force`); otherwise runs this release's `rm.sh` from the side's main checkout for each of the side's slice worktrees, then its topic worktree, then drops the marker. A side with no marker (never started) is skipped. A slice worktree in a side is removed during the topic the same way, from the side's main checkout with the home's Risa command (the orchestrator's steps).

### The orchestrator's order (folded into the orchestrator doc at landing)

1. Slices in a side merge into the side's topic branch in its worktree (`git merge --no-ff`), as home slices merge into `prd/<topic>`.
2. Before the home lands: in each side's topic worktree, `<home risa> sync` then `<home risa> check` (full).
3. Land the home as usual.
4. Ask the user to ship a release (`risa ask … --waits`), wait for it.
5. In each side: `risa install <x>`, set `risaVersion` to it, commit, `sync`, full check, `pr`, review, `land` (the subproject's own PR, review and CI).
6. `risa rm <topic>` in the home.

## Testing decisions

- **The cross module:** unit tests on throwaway repos with a machine config (`RISA_MACHINE_CONFIG`) and two project configs: lookup, refusals, `Repo` parsing, names from each side's prefixes, markers. Prior art: `loops/machine.test.mjs`, `loops/slice-fields.test.mjs`.
- **Starting a slice in a subproject:** `loops/new.test.mjs`'s throwaway repo with a second repo beside it (stub hooks, fake pnpm): the side's topic worktree, marker and slice worktree, and each refusal, making nothing.
- **The slice prompt:** `loops/prompt.test.mjs`: a `Repo` slice names the side's worktree, branch and the home's Risa command; the golden prompt (`loops/prompt-golden.test.mjs`) is unchanged.
- **The land gates:** a new `loops/land-cross.test.mjs` on the land fixture (`loops/land-fixture.mjs`, prior art `loops/land-gate.test.mjs`), home and side, each refusal and each pass, and a branch with neither untouched.
- **Ending the topic:** a new `loops/rm-cross.test.mjs` (prior art `loops/rm-done.test.mjs`).

## Out of scope

- Cross-machine topics (a side on a machine other than the topic's home).
- Machine-wide leases and lane budgets across repos (RISA-1170).
- A subproject topic changing Risa (refused: it files a Risa item).
- The subproject's registry, dispatcher or hot-file clash check seeing the side.
- A new command; shipping the release (the user's word).

## Notes

- Caretook today runs on another machine: a cross-repo topic touching it runs where both checkouts are listed (clone Caretook here and list it, or run the topic there).
- A side slice's `check --quick` finds no plan in the side's repo, so it has no `Check:` file and runs the side's whole suite (new.sh's RISA-1015 rule): correct, slower. A narrower side check is a follow-up.
- The item's notes on leases and names (2026-11-25) are answered by the leases and names rows above.
