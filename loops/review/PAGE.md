# Review

The page rewrite-review accepted on 2026-12-23 under the user's delegation (the user has not read it). Every change here is read against it.

**What it is:** review gives a second reading before something that is hard to take back: a fresh reviewer's verdict on a plan, a question to the user, a risky landing, a stall, or a topic's diff. It builds the reviewer's brief, runs the reviewer, reads its answer, and keeps the verdict as a record that can be spent once. It answers what was said, about what, in which round, and whether it is still unspent; it never decides what follows.

## Its door

The only thing other code may use; `seal.json` lists its names.

- **Records:** record a verdict, validated (`recordVerdict`), get one (`getRecord`), list them (`listRecords`, as lines by `formatRecords`), and record a reviewer's whole answer, if it may be (`recordAnswer`: the round's refusal, its findings, its goals, and what a blockers record says next); every refusal is a `SkepticError` with a code (`ANSWER_REFUSED`: the answer's own fault, which the next review is told of; `risa skeptic` exits `ANSWER_REFUSED_EXIT` on it). The design kind is retired (`DESIGN_RETIRED`).
- **Spending:** check a record against what it is wanted for, by kind, action, tip, hash and age (`checkRecord`), check a Fable decision (`checkFable`), use one once (`useRecord`). The hash a question's record is bound to: `questionHash`.
- **Rounds of a code review:** the next round (`codeNextRound`) and its two refusals (`FIX_FIRST`, `NO_ROUND_4`). A project's reviews may be short (RISA-6229): two rounds, three where the answer's area line names a change that keeps them (`code-area.ts`). Each record keeps how many it left (`rounds`), and the round is read from the records alone, never from the config. Also the records since the last landing (`codeRecordsSince`), and the trailer of a landing's own commit, which is no fix (`PREPARE_TRAILER`).
- **Past the rounds** (RISA-5627, RISA-5745): the coordinator's and a Fable skeptic's yes to landing one tip (`pastRoundsYes`, in words `yesesLine`; the records' action is `PAST_ROUNDS`); a no from either refuses. The coordinator's is taken only from its own session, the skeptic's only from its own run's answer (`landAnswer`), on its own model (`PAST_ROUNDS_MODEL`, `checkReader`), under a name no older release records (`PAST_ROUNDS_SKEPTIC`), to the question that run puts itself (`pastRoundsQuestion`) of one full tip (`FULL_SHA`). Which tip still stands, and what a session is (`Speaker`), is told by the caller.
- **Marks:** a plan's start stamp and the verdict that counts since it (`markPlanStart`, `planVerdict`), a topic's landed mark (`markLanded`, `lastLanded`).
- **Goals and answers:** a card's goals (`cardGoals`), the answers to them (`parseGoals`), the last whole answer of a reviewer that gave two (`lastAnswer`), refused where it leaves out a finding given above it, where a finding stands above the first whole one, or where it is a go with any line beside its form. Why a code review's was refused is kept in the file its caller names, for the brief of the topic's next one.
- **Briefs:** a brief from what it is handed (`briefParts`, `joinParts`, `skepticBrief`), a code brief's own part (`codePart`: whether its round may run, the commit it starts from, `codeBriefStart`, the diff's stat, and the test cases the diff adds), the parts (`codeParts`) or slices (`codeSlices`) of a plan it shows, the plan checklist (`planChecklist`), the rules a reviewer judges by (`readRules`), the user's standing orders as a plan's and a code review's brief and the lander's review of a slice give them (`ordersText`: the project's own from those rules, the other projects' handed in, `OtherOrders`), whether a topic is a fix topic (`isFixTopic`).
- **Runs:** a reviewer run once on a brief (`runSkeptic`), a question's skeptic (`askSkeptic`), a topic's diff reviewed (`codeReview`), which says how it went and leaves the landing's answer to its caller. How a reviewer is started on this machine is handed in, with whose work it reads. **A skeptic is always a run of its own,** never an agent of the session that asks: its model (`skeptic-model.ts`) is the one asked for, else the machine's `agents` entry, else the row's flag, else the first of the role's reviewer models on another program than the author's; with every program an author's, the first of them. A program that is out (logged out, its allowance used up, not installed: the adapter's word) is passed over for the next reviewer, on every kind; the launch is told of it, and the record keeps the model that answered (`model`). A run that fails for any other reason says its program and model and tries no other. The three agent definitions (`skeptic-agents.ts`) are a run's alone.
- **The folder:** where the records are (`skepticDir`), and the folder the front door named (`namedSkepticDir`).
- **The move** of a machine's folder to the hub (`moveSkeptics`, `formatMove`), and the project whose records are there (`hubProject`).

**Taken by path**, never through the door (`entering` in `seal.json`): `skeptic-dir.ts` by the front door and its route table, on every command; `hub-skeptics.ts`, the nine operations the hub serves, by the store's list of them. Each loads for every caller, and may load no more than it needs.

**Run by path** (`entries` in `seal.json`): `skeptic-agents.ts json`. The commands are fronts: `loops/commands/skeptic-front.ts` (`risa skeptic`, `risa prompt skeptic`), with `review-facts.ts` for what it tells of a topic, and `loops/commands/code-review-front.ts`, the landing's; how a reviewer is started is `reviewer-launch.ts`'s, an item's text `item-texts.ts`'s.

## What it must never know

- What a landing, a plan's finish or a filing does with a verdict. _Mistake: the code review wrote landing's answer file._
- How a plan, a card, a backlog row, a hotfix or a session is stored or found. _Mistake: the command ran the programs of three other areas and read the list of worktrees._
- Slice branch names and commit subjects. _Mistake: the records' module read which slices a merge brought._
- A CLI's flags or a session's environment. _Mistake: a run listed the variables a session sets._
- Which CI paths exist, which rows are flagged, or whether the project's reviews are short: that is told. _Mistake: the code review read both._

**Others must never:**

- Read or write a record, a use mark, a stamp or a landed mark by path, or read `RISA_SKEPTIC_DIR` themselves. _Mistake: the ask command and the fleet's ledger did._
- Decide a round, an age or whether a record is spent from its fields.
- Keep a twin of a hash. _Mistake: the backlog had the plan's; both are `loops/shared/plan-hash.ts` now._
- Build a reviewer's brief or run a reviewer outside the door.
- Reach past the door.

## How to abstract here

Review knows texts and verdicts, never work. What is reviewed arrives as text and facts (the plan, the card, the diff, the evidence, the flags); a fact that is slow to read or can fail is a function, called only where it is needed. What leaves is a record and values about it (a round, a refusal, unspent or not). A new kind of review is a brief and a row of the validation table, never a branch in a caller; a new gate is a caller of `checkRecord`, never a rule here.

## Modules

- `verdict-values.ts`: the kinds, the error, a record's shape, the rounds' refusals. `findings.ts`: a finding's line, parsed and counted. `code-area.ts`: a short review's area line, and the rounds it leaves.
- `record-store.ts`: the folder and the hub behind one store. `records.ts`: a verdict validated and recorded. `record-answer.ts`: a reviewer's answer recorded. `past-rounds.ts`: the yeses to a landing past its rounds. `spending.ts`, `marks.ts`, `rounds.ts`.
- `review-rules.ts`: the rules a reviewer judges by. `skeptic-briefs.ts` with `words.md`: the briefs; `brief-words.ts` reads the words, and holds the orders' text, which the lander's review shares. `code-brief.ts`, `card-goals.ts`, `last-answer.ts`, `code-diff.ts`, `added-cases.ts` (the test cases a diff adds; which files are slow is the caller's to say).
- `skeptic-run.ts`: a reviewer's process. `skeptic-model.ts`: the model it runs on. `ask-skeptic.ts`: a question's. `code-review.ts`: a diff's.
- `skeptic-move.ts`, `hub-skeptics.ts`: the move to the hub, and what the hub serves.

## Not here yet

Each stays where it is, takes only the door, and waits:

- The `--redo` line a blockers record prints for a slice (`findings.ts`): build's round.
- Two git helpers the command takes here (`gitOut`, `trunkRef`): landing's round.
- Landing's gates (`land-skeptic.ts`, `check-and-land.ts`, `plan-finish.ts`, `file-findings.ts`), Codex and CodeRabbit: landing's round.
- `loops/build/lander-review.ts`: build's, with the lander. `loops/cost/skeptic-rates.ts`: cost's.
- The plan-start stamps and the landed marks, kept in review's store.

## Imports

The base (config, shared, and of the store the modules the seal names) and the doors of roles, providers and planning. `pnpm contexts` fails on any other, and on one past this door.

## Formats that must not change

Older releases read and write the same rows and folder.

- **The folder:** `.loops/.skeptic/` with `s<n>.json`, `s<n>.used`, `plan-start-<topic>`, `.landed-<encoded topic>`; moved, `.skeptic.moved` and `.skeptic.moved-<n>`.
- **The hub:** `skeptic_records`, `skeptic_plan_starts`, `skeptic_landed`, `skeptic_seq`, and the operations `skeptic.record`, `get`, `list`, `use`, `planStart`, `planStartOf`, `landed`, `landedAt`, `import`.
- **The variables:** `RISA_SKEPTIC_DIR`, `RISA_SKEPTIC_MAX_MIN`, `RISA_ASK_SKEPTIC_MIN`.
- **The commands:** `risa skeptic record`, `list`, `brief`, `goals`, `run`, `move` and `gate`, and `risa prompt skeptic <kind>`, with every flag, exit and line.
- **An answer's lines:** the verdict, the why, a finding's line, `goal <n> …`, a short review's `area: …`; and the agents `risa-skeptic`, `risa-plan-skeptic`, `risa-code-skeptic`.
- **A code review's files:** `code-review.diff`, `-evidence.md`, `-earlier.md`, `-brief.md`, `-answer.md`; what one keeps for the next, `risa-review-refused` in the git folder of the builder's worktree; and the trailer `Risa-Land-Prepare`.

## What keeps this page true

`seal.json` and `page.test.mjs` in this folder: the door's names, that it loads with `require()` on a missing or broken config and never reaches the store's `hub-ops.ts`, what it loads only on a call, its imports, that no module names a slice's branch, a worktree's list or another area's program but the two listed, who takes a module by path, and who else names the records' folder or its variable, each with a reason.
