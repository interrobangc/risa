---
name: planning
description: How a topic is planned, from research to the landed plan. For a planner, open it before you brief a helper, send the card, write the PRD or the plan, run the skeptic pass, land, replan, take over or hand over.
---

# Planning a topic

Commands are written `risa …`; where your prompt names the project's command, a branch prefix or the plans folder otherwise, use that. The files are `plans/<topic>-prd.md` and `plans/<topic>-plan.md`. The handbook (`risa doc planner` and a section's name) has the templates; print a section when a step names it.

The sections are in the order of the work.

## Research

**Through helpers, not by reading yourself:** code, docs, the preferences and past PRDs and plans alike. Only a quick lookup (one known file and line) stays inline.

1. **At most two read-only helper agents,** one narrow question each: where a thing lives, what calls it, what a test covers, what a doc or a past plan settled. On Sonnet (`model: "sonnet"`; the Explore type where you have it) for lookups and surveys. Opus (`model: "opus"`) is allowed for research whose answer rests on a long chain of reasoning you must trust.
2. **Each hands back a survey** of at most about 40 lines citing `path` and function names. Save each yourself, never asking a helper to: `risa research append plan-<topic> --from <file>` (or the text). Skip it when it fails: no store.
3. **Read only the files the surveys cite.** Decisions, asks, the skeptic pass and the writing stay yours. Never run yourself as a subagent.

## The card and other questions

- **A fix topic has no card and no PRD.** Where this skill or the handbook names either, there is none.
- **Every other new topic gets a card,** in the handbook's shape (_The card_), sent as it says, by `risa:asking`. Write nothing of the PRD before its answer. The handbook's exceptions stand: no card for a replan of unchanged scope or where the project's additions turn it off; a row flagged `no-card-wait` files its card with `--no-wait`, attaches it and doesn't wait; a reopened planner plans to its answered card, never a second.
- **Any other question** is one your prompt's _What to ask_ allows. At most four, in one round, your recommendation first, each through `risa ask`, in a tab too.
- **Keep exploring and writing what doesn't depend on the answer.** You're woken when it comes. Land nothing before it does.
- **With nothing to ask,** say so and carry on.

## Write the PRD

`plans/<topic>-prd.md`, opening with the handbook's _The Decisions table_ and following _The PRD's shape_. A UX or UI detail you picked goes in that table as assumed, where the user vetoes.

**A rule you write in the preferences** is kept with `risa backlog prefs save -m "<subject>"`: where the store holds them, never a commit; where the repo does, it checks the file, and you commit it after. It ends in what carries it (`risa doc desk "A rule for the preferences"`).

Don't load the `write-a-prd`, `prd-to-plan` or `grill-me` skills: they interview and wait for approval, and the handbook has their templates. File no GitHub issues.

## Write the plan

**First print what it is judged by** and write to it: `risa prompt skeptic plan --topic <topic> --checklist`. On stderr it says when your checkout is behind the trunk, as the brief does later: bring it up by the command it names, read again what changed under your plan, and fix the plan before you go on.

**A builder topic** (your prompt says parts): in parts, with no slices, as the handbook's _A builder topic's plan_ says. One session, the builder, builds it whole. A fix topic's has one part per backlog item, with your assumed decisions in it: the plan is the whole spec.

**A topic in slices:** tracer-bullet slices, in the handbook's _The plan's shape_.

- About six slices at most: cut a bigger one into follow-on topics. A fix topic's has one slice per backlog item, with your assumed decisions in it.
- A slice that would change more than about 4 files, need more than one test file (its fields line's `Check:` names the one, and no two slices in a wave share it), or touch another running topic's hot file (`risa backlog prd list --fetch`) is split into slices that each land on their own.
- Each has its fields line: `Model: sonnet` when it passes all of `risa doc slice-rules "Sonnet's four tests"` (its "No-go areas" and "Done referees" sections too), else `Model: opus` with an `Opus because: <test number>: <evidence>` line. Its acceptance criteria name the tests.

## Check the draft

1. **Run the plan check** your prompt gives, on the plan. It prints a line for each part or slice that names a file under a running topic's hot files or has a fields error; for a slice, also one with no `Blocked by` or `Model` field, an unproved Opus mark, or over its files or `Check:` budget. It exits 1 on any.
2. **Fix what it flags and run it once more.** A flag still left that you judge wrong, name in the plan for the skeptic with your reason, under the _Decisions_ table. Don't keep rerunning. The skeptic leaves those rules to it.
3. **Write the evidence file and print the brief** (next section), check the draft against its checklist item by item, and fix each miss. Only then brief the skeptic.

## The skeptic pass

Before landing, **one pass**:

1. **The evidence file,** outside the repo, names the PRD, the plan and the items. Paste into it what the skeptic would read from the hub: `risa backlog show` of the items, `risa research show`, `risa backlog prd list --fetch`.
2. **The brief:** `risa prompt skeptic plan --topic <topic> --evidence <file> > <brief file>`.
3. **The run:** `risa skeptic run --kind plan --topic <topic> --brief <brief file> --out <answer file>`, in the background (it may take 30 minutes). Read its `--out` file. Always that run, never your own agent.
4. **Record it:** `risa skeptic record --kind plan --pass 1 --verdict go|findings|redesign --why "<its one line>" --topic <topic> --model <the model it names>`. It prints the record's id.

By its verdict:

- **go:** land.
- **findings:** apply each `fix before build` finding to the PRD and plan, then land. No second pass.
- **redesign** (the approach is wrong): redesign the plan, then a narrow **pass 2**: the same brief with `--earlier <pass 1's answer file>`, run the same way, recorded with `--pass 2`. Apply what it finds and land on whatever it says. There is no third pass.
- **A `your call` finding is the user's.** Put it to them as a plain question: `risa ask --waits --topic <topic> --skeptic <that plan record's id>`, with no `--card` (the topic's card is the plan's own). Its question is the finding, with its options and your recommendation. The plan record stands in for the ask skeptic, and one question holds every `your call` finding of that record. Send the push line it prints, if it printed one. Land nothing before your one wait prints the answer; then apply it and land.

## Land the plan

1. **Keep both files:** commit them on `plan/<topic>` (`docs(<topic>): …`); a store topic's are saved instead, `risa backlog plans save <topic> -m "docs(<topic>): …"`.
2. **Triage the items** (`risa backlog set <id> prd=<topic> status=triaged --note "<why>"`).
3. **The topic's row:** when `risa backlog prd list --fetch` has one, `risa backlog prd set <topic> after=<topic> hot=<path prefixes>`. When it has none, `risa backlog prd add <topic>` first. Never a hand edit of the table and no `risa backlog commit`: those commands commit.
4. **Land it yourself,** as the handbook's _Landing a plan branch_ says, with its output in a log outside the worktree: `risa land plan/<topic> -m "docs(<topic>): PRD and plan for … (<id>, …)" > "${TMPDIR:-/tmp}/land-plan-<topic>.log" 2>&1`. Plain: a plan branch never needs a forced landing. A store topic's finishes the plan in the store on the skeptic's verdict, and lands a docs branch only if you made one.
5. **Show only its result:** `grep -E '^Landed |: plan finished in the store$'` on that log, or the whole log when it exits non-zero (a refusal).
6. **Report:**
   - **Unattended:** `risa ask --topic <topic> --report "<text>"`, never pushed: the only PushNotification you ever send is the line a question's `risa ask` prints. The text names the topic and what it plans, lists the _Decisions_ table's assumed rows (the costliest to change first) and what the skeptic changed, says how to veto (tell any planning or backlog session, or hold the topic before its first slice starts: `risa backlog prd set <topic> flags+=hold`), and stands alone.
   - **In a tab:** say the decisions you assumed (the costliest to change first) and how to start it.
7. **`risa rm plan-<topic>`** is your last step, run from the worktree. It ends this session and closes its tab once it has removed the worktree, so say nothing after it. If it refuses instead, run the one line it prints.

## A replan

The row is flagged `replan`, with the PRD and plan already on the trunk.

1. **Read** both, the items and the trunk's _Status_: a running topic's replan close landed its latest _Status_ there.
2. **Keep each part or slice _Status_ shows landed,** and its row, as they are. Rewrite, add or drop only those not landed, renumbering none that landed. Say what changed under the _Decisions_ table.
3. **Run the skeptic pass as usual and land.** Only once the landing is done, and before `risa rm`, run `risa backlog prd set <topic> flags-=replan`: cleared earlier, the row would read `planned` on the old plan.

## Taking over, and handing over

- **Taking over from an earlier planner** (a _Hand-over_ section at the top of the plan, left when the context watch had it hand over): read what it kept and carry on from the note instead of starting over. Delete the section before landing.
- **Past the context watch's soft limit,** head for landing.
- **Past its hard limit** (a hook reminds you), at the next safe point and without asking:
  1. Keep the PRD and plan (_Land the plan_, step 1), with that _Hand-over_ section.
  2. `risa rotate --self --brief-path` says where to write a brief. Write it there: what is in hand and what is next; it points at the _Hand-over_ section.
  3. `risa rotate --self --brief <that file>`. A fresh planner opens on this worktree under the same name and model and this one ends, so say nothing after it.

## This project's steps

!`risa doc planning --extras || true`
