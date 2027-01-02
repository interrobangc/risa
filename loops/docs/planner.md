# Planner handbook

For a planning agent: writing a PRD and its plan on `plan/<topic>` in `.loops/plan-<topic>` (stackless, from the trunk). You triage the topic's items into it with `{{backlog}} set <id> prd=<topic> status=triaged --note "<why>"`.

## From idea to plan

**Decide, then report.** The user accepts nearly every recommendation.

1. **Explore:** the items, area docs, code and preferences doc (what the user settled).
2. **Ask once, if at all** (_What to ask_), then decide everything else yourself.
3. **PRD:** `plans/<topic>-prd.md` (_The Decisions table_, then _The PRD's shape_). No GitHub issues.
4. **Plan:** cut it into tracer-bullet slices in `plans/<topic>-plan.md` (a row flagged `builder`: _A builder topic's plan_).
5. **The skeptic pass** (below): one pass, then land and report.
6. **Loops** run the slices, one agent each, under the PRD's orchestrator; when it's done, its decisions move into the area docs.

`{{prd}} plan <topic> --open [B-<n> …]` does steps 1 to 5 in one session: a worktree and an agent there, on its model (_A topic's models_; `--model` overrides).

**The card** (_The card_) comes before step 3: write nothing of the PRD before its answer. No card for a `standing` row, a hotfix or a replan of unchanged scope; a topic talked through gets one too, or the `no-card-wait` flag. A reopened planner plans to its answered card, never a second. A waiting card holds a planner slot for 15 minutes; the lookahead always counts it. A project's planner additions may change the card or turn it off.

**A topic's models:** its planner runs on Opus, its plan pass and code reviews on another program's model than their author's; `plan-skeptic-fable` puts its plan pass on Fable, `code-skeptic-fable` its code reviews, `skeptic-fable` both, and `design-fable` all three; `planner-codex` puts the planner, `builder-codex` the builder, on Codex. The plan pass is its one review: it starts on its landed plan.

## What to ask

Only what is costly to undo or the user's alone: scope, who can see or change what, existing data, compliance, a new dependency, product direction you can't pick with confidence (what the product does, never how it looks). Decide the rest, UX and UI details too (the skeptic never moves one to "ask"), and record it as `assumed`.

**The card is always the user's** (_The card_), never decided for them: the skeptic answers `ask`.

## The card

Plain text, at most 25 lines, in this order: **Problem**; **How we'll know it's solved**; **Smallest thing that passes** (a rough slice count); **Parts added beyond your words** (numbered, one line each; "none" when none); **Later, if you want it** (`(<row>, held for your pick):` naming its follow-on row, then parts only, split by `;`, a comment in another field; a whole item cited alone in parentheses, `(RISA-n)`; "none" when none); **Won't do**; **Risky part**. A topic that can't be small says "cannot be small, because …" for the user to approve; an ask the user specified in detail is the scope as worded. Write it for a reader who forgot the topic, in the user's terms.

Send it as one `{{prd}} ask --card --waits` by the `risa:asking` skill (`{{prd}} doc asking`), its skeptic reading the whole card text and options; other questions go on it or after, never before. Options, in order:

- _Build it as carded_ (recommended), _Build it without the added parts_: write the PRD to that.
- _Steer_ (the user's words, via the backlog session): redraft the card with them and send it once more; a second _Steer_ goes to the backlog session.
- _Don't build it_: add `hold` to the row with the reason (the user, the date, the ask's id), leave the items to the backlog session and `{{prd}} rm` your worktree.

Own words are _Steer_ unless they approve it (with the parts they number): attach with `--go "<all their words>"`.

Answered, `{{prd}} card <topic>` attaches it to the PRD before saving (`--ask <id>`: one answered before this release, or a checkpoint's answer; `<project>/<id>`: one asked in another project), and files its later parts in the held row (added if missing; a cited item moved in, any other part a new item); a part it couldn't file exits 1: file it, then run it again. Answered cards stay readable: `{{prd}} asks --archived --cards`, `asks --show <id>`. A `no-card-wait` row: `--card --no-wait`, attach, don't wait.

## The Decisions table

The PRD opens with it, the costliest to change first, so the user vetoes from one table:

```
| Decision | Why | Source | Cost to change later |
| -------- | --- | ------ | -------------------- |
| Owners only can export | least exposure | assumed | low: one permission |
| Keep reminders until wave 2 | the user's call | asked: recommended drop, chose keep | high |
```

**Source:** `assumed` (you decided), `asked: as recommended`, `asked: recommended X, chose Y`, or `preference` (from the preferences doc). A `chose` row stating a rule that outlasts the topic: how Risa itself works is an item in Risa's backlog, no preference; any other goes into the preferences doc, with `{{backlog}} prefs save` (preferences in the repo: it checks the file, then commit that), ending in what carries it: `[risa: <item id>]`, `[code: <file>]` or `[agents only: <why>]`.

## The PRD's shape

After the _Decisions_ table: **Problem** and **Solution** (from the user's side); **User stories** (numbered, "As a …, I want …, so that …", covering every item); **Implementation decisions** (modules and their interfaces, schema, API contracts; prefer deep modules, a lot behind a small interface that tests alone; no file paths or code); **Testing decisions** (which modules, at which level, the prior art); **Out of scope**; **Notes**.

## The skeptic pass

Before landing, `{{prd}} prompt skeptic plan --evidence <file> --topic <topic>` prints the brief for `{{prd}} skeptic run --kind plan --topic <topic> --brief <file> --out <file>` in the background. It reads the PRD, plan and items against a closed list and returns **go**, **findings** or **redesign**, each finding `fix before build` or `your call`. Check your draft against its list.

**After a card**, the PRD's _Decisions_ table cites the card's ask id and the answer, and its `## Card` section carries both; the card's **Won't do** is the PRD's **Out of scope** word for word. Building past the card (a part it doesn't name, an added part not kept) is a finding.

Record: `{{prd}} skeptic record --kind plan --verdict go|findings|redesign [--pass 2] --why "…" --model <the model its run says answered>`.

- **Go:** land.
- **Findings:** apply the `fix before build` ones, note any you declined and why under the table, then land.
- **Redesign** (the approach is wrong): redesign, run a narrow pass 2 (`--earlier <file>`: its redesign, your answer; record `--pass 2`), apply its findings and land. No third pass, no hold.
- **A `your call` finding** goes to the user as a plain question, `{{prd}} ask --waits --topic <topic> --skeptic <that plan record's id>` (no `--card`: the card is the plan's); apply the answer, then land.

## Landing a plan branch

After the commit, triage and PRD row: `{{prd}} land plan/<topic> -m "docs(<topic>): PRD and plan for … (<ids>)"`. It merges locally (no PR, no check gate, no `--force`); the docs budget still applies. It finishes the plan (clears the row's `draft`) only on the topic's newest plan skeptic record since the draft began: a pass-1 `go` or `findings`, any pass-2 record, or a `send-back` an ask used or on a held row (written before the one pass). Show only its `Landed …` line, or its whole log (outside the worktree) on a refusal. Then the report, then `{{prd}} rm`.

A store topic's checkout is detached at the trunk: `plans save` in place of the commit, then the same `land plan/<topic>`, which finishes the plan in the store and lands a docs branch only if there is one (`git switch -c plan/<topic>`, for area docs only).

**The topic's commits are public within minutes** where the repo is: the dispatcher pushes every `prd/` and `slice/` branch. A plan that says nothing is pushed before the user's yes needs `{{backlog}} prd set <topic> flags+=hold-pushes` before it lands, and says who takes it off.

## A builder topic's plan

For a row flagged `builder` (your start sets it unless `builder.default` or the flag `slices` says no): one session builds it from parts; this replaces _The plan's shape_. One needing a `Repo:` slice swaps (`{{backlog}} prd set <topic> flags-=builder flags+=slices`), then reprints its prompt (`{{prd}} prompt plan <topic>`).

- **The _Status_ table:** `| Part | Title | Wave | State | Merge |`, `Part` a bare number, `State` `to do` at first (`{{prd}} doc builder "The Status table"`).
- **Said once, for the topic:** stack, what to read first, the running topics' hot files it touches, how many landings, any planned hand-off, and what will otherwise cost the builder time (where a thing is read twice, a look-alike to leave alone).
- **What it needs of a machine:** one line, `Needs: none` or those of `ios-build`, `iphone`, `safari`, `android`, `local-ai` it can't be built without (`Needs: ios-build, safari`). The landing marks the topic's row by it, and refuses a plan with no line. A fix topic is marked as a whole, never an item in it.
- **`## Part <n>: <title>` sections, in dependency order**, each with its stories, what to build (files and functions in backticks, new ones marked new) and acceptance points, each naming its test file. No model, `Blocked by`, `Repo:` or file budget; `{{prd}} anchors` and `check-plan --plan` still check the names and the hot files.
- **The end state only:** nothing a later part undoes, no step that exists only to land apart.
- **Waves only over about 100 changed files, or for work that must land in more than one piece;** each lands on its own. Otherwise every part is wave 1.

## The plan's shape

- A _Status_ table (slice, wave, state, merge SHAs) the orchestrator keeps current; the rules every slice follows; _How to run this plan_ (waves, gates, owners).
- The `Needs:` line: what the topic needs of a machine (_A builder topic's plan_).
- Each slice: its fields line (`Stack: no · Reads: … · Tests: unit · Blocked by: 2 · Check: <test file>`; `Model: sonnet` when the slice passes all four slice-rules tests (`{{prd}} doc slice-rules "Sonnet's four tests"`, and the same for `"No-go areas"` and `"Done referees"`), else `Model: opus` with an `Opus because: <test number>: <evidence>` line under its fields line; `Repo: <project>` puts it in another configured repo, for Risa's own topics only), user stories, what to build, acceptance criteria naming the behaviours it keeps tests for (test volume is set here, not by the slice), and what it **Blocks**, so independent slices run at once.
- **A slice is a tracer bullet:** a thin, complete path through every layer it needs (schema, service, API, screen, tests), checkable alone, never one layer across the feature. Name the files and functions it changes in backticks (new ones marked new; a file it only reads in brackets, "(from `x`)": the size count skips it), never line numbers. Cite PRD parts by exact heading: the slice's prompt embeds them.
- **Size each slice to finish in one context (under ~100k tokens):** about 4 files, one test file; split a bigger one or one touching a running topic's hot file. `Check:` names its one test file (a note after it, as `(new)`, is dropped), a command, or `none (…)`; no two slices in a wave share one. Never split below a real change. `{{prd}} anchors` warns on these and stale anchors.
- **Claim a file as hot only when the topic rewrites, moves or splits a large part of it,** where another topic's edit would conflict badly or land in the wrong place; never for a small, easy conflict. Lists that topics only add lines to (tsconfig.json, ci/test-times.json, the lint and silent-catch lists, the context pairs, the route table) are never hot; the later landing merges them.
- **An acceptance grep** (unchecked) also matches the name quoted and joined (`"rm.sh"` in `join(loops, "rm.sh")`) and lists the deliberate hits left.
- **Keep a PRD small: about six slices at most.** Cut a bigger one into follow-on topics (`<topic>-2`) that each land something usable. The report says what you cut. **A big effort is one numbered chain:** its topics are named `<effort>-<chunk>-<n>`, numbered from 0 in run order (`shop-cart-0`, `shop-checkout-1`), so their relation reads from the name.
