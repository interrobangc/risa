# Planning

The page accepted by rewrite-review on 2026-12-22 under the user's delegation (RISA-4925). Every change here is read against it.

**What it is:** planning turns a topic into a plan others can build from. It keeps where a plan lives and its working copies, reads a plan's parts, their fields and their state, checks a plan before it is built, says how a topic is to be built (the planner's model, one builder or slices), and holds the card's text. It starts nothing and asks nobody.

**Its door** (`door.ts`, the only thing other code may use):

- **Where a plan is:** its home, the private store or the repo (`planHome`), its path in the store (`planPath`) and in the repo (`planFile`; `planFileIn` by a checkout's own config), its text, at a commit too (`planText`), as every machine sees it (`publishedPlan`; `PlanUnread` where the repo's can't be read), its kinds (`PLAN_KINDS`), which topics have one in the store (`storeTopics`), and the write of its files (`writePlans`); and the fix topics' rules, which stay in the repo (`fixRules`).
- **A working copy:** `pullPlan`, `savePlan`, `copyStatus` and `showPlan` (`risa backlog plans pull|save|status|show`, which `loops/commands/backlog-front.ts` runs), with what a status says of the plan's home (`planAnswer`), the copy's path (`localPath`), its text as its project's Prettier has it (`formatted`), a copy formatted again (`reformat`), the one lock under which any command writes a copy (`withCopies`), the store's plan now with the bringing up of a copy to it, for a slice's session that goes on (`storedPlan`), and the refusal they throw (`PlanError`).
- **A plan's parts:** which kind it is cut into, slices or parts (`planKind`), each one's section (`sliceSections`), fields (`sliceFields`, printed by `formatFields`) and line-number anchors (`lineAnchors`), a fields line read alone (`isFieldsLine`, `parseFieldsLine`, `opusReason`), the rows of its slice tables, a history's too (`sliceRows`), and which are merged (`mergedSlices`) or landed (`landedParts`).
- **Its _Status_:** the rows of its slice or part tables, each with its state and wave (`statusRows`), what is left to run (`slicesLeft`), the landing mode (`runsThrough`), the section without its landed rows and with the open ones (`openRows`), the user's lines (`fromUserLines`), and the writes of rows (`writeRows`) and a wave's line (`writeWaveLine`).
- **The one-time move to the store:** `checkPlans`, `movePlans`, and which topics are too busy to move (`busyTopics`, `busyBranches`).
- **What a plan needs of a machine:** its `Needs:` line, as the needs' ids or why it can't be taken (`planNeeds`).
- **The check of a plan before it is built:** `planCli`, the whole of `check-plan.mjs --plan`, told which topics run and what they hold (`RunningRead`), and `anchorsRun`, the files and names a plan gives against a base.
- **How a topic is built:** its row's flags, which may name its sessions' model (`flagsOrNull`, null when it didn't read; `finished` reads an archived row too), whether one builder session builds it whole (`builderTopic`, with its flags `topicFlags`, `rowFlags`), and whether a start gives it one (`markBuilder`, by the setting `builderDefault` reads).

- **The card's text:** the PRD's _Card_ section written (`cardSection`, `acceptorText`), found (`cardIn`, its lines by `cardAt`), read back (`readCard`) and replaced (`withCard`), an answer as one line (`oneLine`), the row flag that lets a plan go on without the answer (`NO_CARD_WAIT`), where a field ends (`opensField`) and splits (`splitOutside`), and the later parts read (`laterOf`) and filed through the backlog command the caller hands in (`fileLater`).
- **The card's gate**, over the asks a caller hands in (`AskPort`) and the words that wait on one (`WaitLine`): the topic's card (`findCard`), why a second is refused (`secondCard`), whether an answer is the user's go (`isGo`, `whyNoGo` in words) or their own words, no go until the planner reads them as one (`isUnread`), the PRD's section checked against its ask (`verifyCard`) and the finished plan stamped on it (`stampCard`).
- **The running topics' hot files** a draft or a slice can clash with (`runningHot`, `hotTopics`, `isStanding`), over the registry's rows and the landed topics handed in.
- **What the card's answer means:** whether an answer given after the plan finished is one still to act on (`isLateCard`, over the ask's fields handed in), the one answer that isn't (`AS_CARDED`, `CARD_BUILDS`), and the words on an ask that are the planner's to read (`ownWords`).

Other code gets parsed parts and rows, never a path built by hand or a pattern over the plan's text.

**Run by path** (`entries` in `seal.json`): `plan-sync.ts`, `slice-fields.ts` (`--get`, from `loops/check-hook.sh`), `status-trim.ts`, `anchors.ts` (`risa anchors`) and `builder-topic.ts` (a session's start).

## What it must never know

Each rule prevents a mistake already made once.

- How an ask is stored, numbered or answered, or who waits. _Mistake: the card's ask and its gate create, answer and dismiss asks._
- Whether a topic landed, or what its branch holds: the caller hands it in. _Mistake: the builder's default imports landing's `holdsCode`._
- A skeptic's verdict, or where skeptics write. _Mistake: the card's section holds the skeptic records' folder, so callers wanting only that import the card._
- What runs next, on which machine, or the lanes: scheduling knows.
- How the backlog stores items and topics: it asks backlog's door.
- Which tests a change needs, or the context map's file: handed in.

Others must never:

- Build a plan's path by hand. _Mistake: `risa rm` and a landing read `plans/` whatever `paths.plans` said, and the published plan's read existed twice._
- Parse a plan's text. _Mistake: three readers of *Status* that differed._

## How to abstract here

A fact of another area is a value the caller hands in: whether the branch holds code, the running topics' hot paths, a way to run the backlog, the config. Missing one, a function refuses; it never reads the other area.

## Modules

- `door.ts`: all others import. It loads with `require()`, and nothing it loads ends the process.
- `plan-home.ts`: a plan's home, its text and the write of its files. `plan-copy.ts`: its copy in a worktree. `plan-sync.ts`: a branch's plan files through a sync.
- `slice-fields.ts`: the grammar of a plan's slices and parts: their headings, fields and table rows.
- `status.ts`: the one reader and writer of _Status_: outside fences, with either line ending, columns found by name.
- `status-trim.ts`: the trim of a plan's _Status_ into its history.
- `plan-check.ts`: a slice's or part's budget and the rules beside it, and `--plan`'s run over a file; `loops/check-plan.ts` hands it the running topics, hot files spelled out as path prefixes.
- `plan-needs.ts`: the one line that says what a plan needs of a machine.
- `anchors.ts`: a plan's file and symbol names against a base.
- `planner-model.ts`, `builder-topic.ts`: the topic's row, read through backlog's door: its flags, and what it says of the builder. As a program `builder-topic.ts` ends on a broken config with one line.
- `builder-default.ts`: the rule for a start's `builder` mark; `loops/commands/builder-default.ts` is the program round it, and asks landing whether the branch holds code.
- `card-gate.ts`: the gate a finish and a second card pass. `hot-topics.ts`: the running topics' hot files.
- `card-text.ts`: the card's section and its fields' marks. `card-later.ts`: its later parts, read and filed.
- `plans-move.ts`: the plans' half of the one-time move to the store (`risa backlog to-store`), and which topics are too busy to move. `loops/commands/backlog-moves.ts` joins it to the backlog's half and hands in who claims a topic.

## Not here yet

Each stays where it is, takes only the door, and waits:

- `loops/landing/plan-finish.ts` (its command hands it the asks) and `land.sh`'s plan text: landing's round.
- `loops/build/slice-brief.ts` and `slice-prompt.ts`: build's.
- The shell scripts that name a plan's path: their own domains' rounds.
- `plans-move.ts` goes when every project is on the hub.
- Held, not built: the size score (RISA-1756), which sits beside sizing, and the model override (RISA-2114), beside the planner's flags. The door must not block them.

## Imports

The base (config, the store module its seal names, the shared helpers), backlog's door and agent roles' door; nothing of asks, landing, sessions, build, dispatch, fleet or checks. Both doors are loaded on a call (`on-call.ts`): prompts, hooks and jobs run where no `backlog/` lies beside `loops/`, and few of them ask anything of agent roles. Other code imports only its door. `pnpm contexts` fails on either, by `seal.json`; a module still imported past the list is under its `leaving`, with the part that ends it.

## Formats that must not change

- `<topic>-prd.md`, `-plan.md` and `-history.md`, in the store and under `paths.plans`.
- `risa-plans/<topic>.base` and `.aside` in the git dir, and the `info/exclude` lines.
- A plan's _Status_ tables (Slice or Part, Item, State, Merge), its Slice and Part sections and their fields, and the PRD's _Card_.
- The words `risa backlog plans pull|save|status|show` (`planAnswer` reads `status`), `risa card`, `risa status-trim`, `risa anchors`; the path `loops/check-plan.mjs`; the builder's default's `mark <why>` line.
- The config keys `paths.plans`, `inbox.planning` and `planning.card`.

Caretook keeps its own copy of the _Status_ reading (`scripts/project/status-trim.mjs`), not ours to change here.

## What keeps this page true

`page.test.mjs`, on what `seal.json` lists: the door's names, that it loads with no `backlog/` beside `loops/`, the imports, that no module here names an ask's, a landing's or a skeptic's module, and that no file outside looks for a _Status_ heading, builds a plan's path or names the card's section (those still to come are listed there with a reason).
