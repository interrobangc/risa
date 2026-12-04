# Planner handbook

For a planning agent: writing a PRD and its plan on `plan/<topic>` in `.loops/plan-<topic>` (stackless, from the trunk). Read `{{prd}} doc backlog` too: you triage items into the topic.

## From idea to plan

**Decide, then report.** The user accepts nearly every recommendation.

1. **Explore:** the items, area docs, code and preferences doc (what the user settled).
2. **Ask once, if at all** (_What to ask_), then decide everything else yourself.
3. **PRD:** `plans/<topic>-prd.md`, opening with a _Decisions_ table (below), then _The PRD's shape_. No GitHub issues.
4. **Plan:** cut it into tracer-bullet slices in `plans/<topic>-plan.md`.
5. **The skeptic pass** (below), then land and report.
6. **Loops** run the slices, one agent per slice, under the PRD's orchestrator (`{{prd}} doc orchestrator`). When it's done, its decisions move into the area docs.

`{{prd}} plan <topic> --open [B-<n> …]` does steps 1 to 5 in one session: a worktree and an agent there, on opus, or Fable for a `design-fable` row (`--model` overrides).

**The card** (_The card_) comes before step 3: write nothing of the PRD before its answer. No card for a `standing` row, a hotfix, a replan of unchanged scope, a card the user answered in talk with the backlog session (the item's note quotes them), or a card ask `{{prd}} asks` shows answered (a planner reopened after a rotation or a crash plans to that answer, citing its id; never a second card). A waiting card holds its planner, counted in the planner cap: two unanswered cards can stop automatic planning. A project's planner additions may change the card (its fields, its options, when it is skipped) or turn it off.

**A `design` topic** (`design-fable` too) waits on a fresh Fable's go for its plan as saved (the prompt's `prompt skeptic design`). Findings: revise, re-ask (`--earlier`); a third round's are the user's, a fourth needs their answer or `--by-user`. Conflict: the user's.

## What to ask

Only what is costly to undo or the user's alone: scope, who can see or change what, existing data, compliance, a new dependency, product direction you can't pick with confidence (what the product does, never how it looks). Decide the rest, UX and UI details too, and record it as `assumed`.

**The card is always the user's** (_The card_), never decided for them: the skeptic answers `ask`.

## The card

Plain text, at most about 25 lines, in this order: **Problem**; **How we'll know it's solved**; **Smallest thing that passes** (a rough slice count); **Parts added beyond your words** (numbered, one line each; "none" when none); **Later, if you want it**; **Won't do**; **Risky part**. Plan the smallest thing that passes; a topic that can't be small says "cannot be small, because …" for the user to approve; an ask the user specified in detail is the scope as worded. Write it for a reader who forgot the topic, in the user's terms, no name the topic invented.

Send it as one `{{prd}} ask --waits` past the ask skeptic, waited on in the background; other questions go on it or after, never before. Options, in order:

- _Build it as carded_ (recommended), _Build it without the added parts_: write the PRD to that.
- _Steer_ (the user's words, via the backlog session): redraft the card with them and send it once more; a second _Steer_ goes to the backlog session.
- _Don't build it_: add `hold` to the row with the reason (the user, the date, the ask's id), leave the items to the backlog session and `{{prd}} rm` your worktree.

An answer in the user's own words that names added parts by number builds with them; any other wording is _Steer_.

## The Decisions table

The PRD opens with it, the costliest to change first, so the user vetoes from one table:

```
| Decision | Why | Source | Cost to change later |
| -------- | --- | ------ | -------------------- |
| Owners only can export | least exposure | assumed | low: one permission |
| Keep reminders until wave 2 | the user's call | asked: recommended drop, chose keep | high |
```

**Source:** `assumed` (you decided), `asked: as recommended`, `asked: recommended X, chose Y`, or `preference` (from the preferences doc). A `chose` row stating a rule that outlasts the topic goes into the preferences doc: on your branch, or with `{{backlog}} prefs save` when the store holds it.

## The PRD's shape

After the _Decisions_ table: **Problem** and **Solution** (from the user's side); **User stories** (numbered, "As a …, I want …, so that …", covering every item); **Implementation decisions** (modules and their interfaces, schema, API contracts; prefer deep modules, a lot behind a small interface that tests alone; no file paths or code); **Testing decisions** (which modules, at which level, the prior art); **Out of scope**; **Notes**.

## The skeptic pass

Before landing, `{{prd}} prompt skeptic plan --evidence <file>` briefs a fresh Opus agent (`model: "opus"`). It reads the PRD, plan and items cold and returns **go** or **send-back** with a list. The brief it prints holds the checklist of the reasons most plans are sent back: the planner reads it and checks its draft against it before handing it over.

**After a card**, the PRD's _Decisions_ table cites the card's ask id and the answer, its **Notes** quote both word for word, and the evidence file names that section; the card's **Won't do** is the PRD's **Out of scope** word for word. A slice or decision that builds something the card doesn't name, or an added part the user didn't keep, is a send-back.

The skeptic never moves a UX or UI detail to "ask". Record: `{{prd}} skeptic record --kind plan --verdict go|send-back --why "…"`.

- **Go:** fix what's right, note what you declined and why under the table, and ask only what it rightly moved to "ask".
- **Send-back:** rework, then rerun a fresh one with `--earlier <file>` (findings, fixes).
- **A second send-back** is the user's. First add `hold` to the row's flags, attended or not: the dispatcher skips it, and `land` takes a send-back only on a held row. Then AskUserQuestion, unless unattended or `{{prd}} asks --go-between` says `live`: then a `--waits` question, `--skeptic <its id>`. Land after the answer, `hold` on; the report says how to lift it.

## Landing a plan branch

After the commit, the triage and the topic's PRD row: `{{prd}} land plan/<topic> -m "docs(<topic>): PRD and plan for … (<ids>)"`. It merges locally (no PR, no check gate: no `--tier`, `--why` or `--fixes`) and never needs `--force`; the docs budget still applies. It finishes the plan (clears the row's `draft`) only on the topic's newest plan skeptic record since the draft began: a `go`, or a `send-back` on a held row. Show only its `Landed …` line, or its whole log (outside the worktree) on a refusal. Then the report, then `{{prd}} rm`.

A store topic's checkout is detached at the trunk, with no branch: `plans save` in place of the commit, then the same `land plan/<topic>`, which finishes the plan in the store and lands a docs branch only if there is one (`git switch -c plan/<topic>`, made only to change area docs).

## The plan's shape

- A _Status_ table (slice, wave, state, merge SHAs) the orchestrator keeps current; the rules every slice follows; _How to run this plan_ (waves, gates, owners).
- Each slice: its fields line (`Stack: no · Reads: … · Tests: unit · Blocked by: 2 · Check: <test file>`; `Model: sonnet` for no logic to work out (a rename, a move), else opus; `Repo: <project>` puts it in another configured repo, for Risa's own topics only), user stories, what to build, acceptance criteria naming the behaviours it keeps tests for (test volume is set here, not by the slice), and what it **Blocks**, so independent slices run at once.
- **A slice is a tracer bullet:** a thin, complete path through every layer it needs (schema, service, API, screen, tests), checkable alone, never one layer across the feature. Name the files and functions it changes in backticks (new ones marked new; a file it only reads in brackets, "(from `x`)": the size count skips it), never line numbers. Cite PRD parts by exact heading: the slice's prompt embeds them.
- **Size each slice to finish in one context (under ~100k tokens):** about 4 files, one test file; split a bigger one or one touching a running topic's hot file. `Check:` names its one test file (a note after it, as `(new)`, is dropped), a command, or `none (…)`; no two slices in a wave share one. Never split below a real change. `{{prd}} anchors` warns on these and stale anchors.
- **Keep a PRD small: about six slices at most.** Cut a bigger one into follow-on topics (`<topic>-2`) that each land something usable. The report says what you cut.
