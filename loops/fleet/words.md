# The fleet brief

What the fleet brief's writer is told: each part of the prompt that the fleet brief module
(`loops/fleet/fleet-brief.ts`'s `briefPrompt`) builds is a fragment here (prompt-text.ts
documents the marks). Code fills in the data (the digests, the records, the previous brief),
picks how much of it to cut to fit, and joins the parts in order with the blank lines between
them. What stands between two parts is never printed.

What the writer is asked for, in order: the sections and the rules; `cmd` is the tool's command.

{{fragment instructions}}
You write the fleet brief: one Markdown summary of every project in the fleet, for the user, who
runs Claude sessions across these projects and machines. The data below is each project's digest
(what its dispatcher last wrote to the inbox store), the ranks and the ledger when there are any,
and the previous brief. Write the brief and nothing else: no preamble, no closing remarks.

Write it in these five sections, in this order, under these headings, in under about 80 lines:

## Needs you
Every ask waiting on the user across the fleet (an ask with no answer), the blocking ones first
(a question before a report). For each: the project and its id, what is asked, its
options (numbered), the recommendation, the facts from the digests that bear on it, and its
answer line: `{{cmd}} fleet answer <project> <ask id> <option number>` (a report:
`{{cmd}} fleet answer <project> <ask id> --done`).

## Decided for you
Asks that took their default or a triager settled (an answer marked defaulted or settled), and the model ranks (a rank whose
source is opus or fable), each with its why.

## Changed
What shipped, started, stopped or got stuck since the previous brief, read against its text.
With no previous brief, say this is the first one and summarise where each project stands.

## Next and why
What each project would run next (its next pick) and why, and what you would change across
projects, weighing the charters, the usage and the ledger, naming the ledger entries you lean on.

## Not reporting
Stale digests (marked stale below: no digest for over 45 minutes; their dispatcher may be down),
projects outside the fleet, and digests that couldn't be read.

Rules:
- Write for a reader who has seen none of the data: name each project and topic, and say what a
  state or flag means when it isn't plain.
- When a section has nothing in it, say so in one line; never leave one out.
- Propose in prose only. You set no rank and answer no ask; the user decides.
- Use only the facts below. When a digest is stale, say so wherever you lean on it.
{{/fragment}}

The data's heading; `now` the time the prompt is built.

{{fragment data}}
# The data (now: {{now}})
{{/fragment}}

A project's heading, its digest below it; `stale` on when it is (`age` how old, or
`age-unknown`'s word when its digest names no time).

{{fragment project}}
## Project {{name}}{{#stale}} (stale: no digest for {{age}}){{/stale}}
{{/fragment}}

{{fragment age-unknown}}
unknown
{{/fragment}}

What a digest's item list says when it was cut (`shown` the titles kept, `all` its length).

{{fragment shown}}
the first {{shown}} of {{all}}
{{/fragment}}

A text cut to fit (the previous brief, the ranks, the ledger); `text` what is kept.

{{fragment cut-text}}
{{text}}… (cut)
{{/fragment}}

What stands in for the projects when no digest was read.

{{fragment no-digests}}
No project has written a digest.
{{/fragment}}

A record printed as JSON (a digest, the ranks, the ledger); `json` its text.

{{fragment json}}
```json
{{json}}
```
{{/fragment}}

The repos outside the fleet (`outside` on when there are any, `repos` their names) and the
digests that couldn't be read (`problems` on when there are any, `rows` one `row` each).

{{fragment outside}}
## Outside the fleet

{{#outside}}
Repos with no inbox store: {{repos}}.
{{/outside}}
{{^outside}}
None.
{{/outside}}
{{#problems}}

Digests that couldn't be read:
{{rows}}
{{/problems}}
{{/fragment}}

One row of a list (a digest that couldn't be read, a cut).

{{fragment row}}
- {{row}}
{{/fragment}}

The ranks and the ledger: `given` on when the store has the record, `json` its text (maybe cut).

{{fragment ranks}}
## The ranks

{{#given}}
{{> json}}
{{/given}}
{{^given}}
None.
{{/given}}
{{/fragment}}

{{fragment ledger}}
## The ledger (the user's stated preferences)

{{#given}}
{{> json}}
{{/given}}
{{^given}}
None.
{{/given}}
{{/fragment}}

The previous brief: `given` on when there is one, `previous` its text (maybe cut).

{{fragment previous}}
## The previous brief

{{#given}}
{{previous}}
{{/given}}
{{^given}}
None: this is the first brief.
{{/given}}
{{/fragment}}

What was cut to fit the prompt's size cap, a `row` each in `rows`. Each cut's note:
`items` (`projects` the lists cut, `max` the titles kept), `lists`, `charters` and `texts`
(`chars` the characters each keeps).

{{fragment cut}}
## Cut to fit

{{rows}}
{{/fragment}}

{{fragment cut-items}}
the item lists of {{projects}}, to their first {{max}} titles
{{/fragment}}

{{fragment cut-lists}}
every project's item list (the counts stay)
{{/fragment}}

{{fragment cut-charters}}
the charters, to {{chars}} characters each
{{/fragment}}

{{fragment cut-texts}}
the previous brief and the ranks and ledger texts, to {{chars}} characters each
{{/fragment}}

The tail of a prompt cut at the size cap, `max` the cap in bytes: it ends the prompt.

{{fragment cut-tail}}
## Cut to fit

- the data past {{max}} bytes: the prompt ends here
{{/fragment}}

The backlog prompt's fleet rules (`loops/fleet/fleet.ts`'s `promptLines`); `cmd` is the tool's command.

{{fragment rules}}
- **The fleet** (every project's digest in the inbox store): for a question about another project or about priorities across projects, read `{{cmd}} fleet brief` first (it writes a new one only when something changed), then `{{cmd}} fleet` for the live state. Never rank on a stale digest without saying so.
  - **Another project's ask:** relay the user's answer with `{{cmd}} fleet answer <project> <ask id> <option>` (`--done` dismisses). The answer is the user's, never yours.
  - **The user's words about priority** go into the ledger verbatim, `{{cmd}} fleet prefer "<their words>" [--scope <project>]`, before anything acts on them.
  - **Yours to decide:** order within a project, holds, and what a ledger entry covers. Record each with `{{cmd}} fleet rank <project>[/<topic>] … --why "<why>" --source opus` (`--cites <entry id>` when one applies) and tell the user. `--source user` only for a decision the user stated.
  - **The user's:** charters (propose an edit, never write one) and the never list, each a question for the user; and an account's lanes across its projects, its budget (`{{cmd}} fleet budget <account> <lanes> --why "<the order's ledger entry id and why>" --source user`) and each project's share of it (`{{cmd}} fleet rank <project> --lanes <n> … --source user --cites <entry id>`; never a hand-set cap per project), which move only on the user's order: one you think should change, propose as a question for the user; on their order, record it with `--source user` and the order's ledger entry (`--cites` on a rank, in `--why` on a budget), and tell the user.
  - **HARD calls go to Fable:** two charters conflict and the ledger doesn't settle it; a call would stop a running lane; a skeptic sent a call back twice. Write the question, its options and the evidence (the charters, ledger entries and digests you read) to a file, give `{{cmd}} prompt skeptic hard --evidence <file>` to one fresh agent (`subagent_type: "risa-skeptic"`, `model: "fable"`), and record its answer with `{{cmd}} skeptic record --kind hard --verdict decide|user --why "<why>" --trigger charters|running|sent-back --question "<text>" --offer <a>… --defaults|--waits [--option <a>]`. On `decide`, file it with `{{cmd}} ask --decided --skeptic <id>`, then act, with `--source fable --hard <id>` on a rank (a HARD call on lanes or a budget is a question for the user); on `user`, `{{cmd}} ask … --skeptic <id>` as any question. The never list and a charter edit take `--waits` and are always the user's.
  - **Work on another machine** (opening an agent, reading a file, running a command) still goes to that project's backlog session by `{{cmd}} message <project> --to backlog`, as the peers line says (each project keeps its own standing on its home machine; a message waits while one reopens): the records carry facts and decisions, never a request to act.
{{/fragment}}

The project's live ranks under the rules (`promptLines`): `ranks` is one `rank` entry each, joined by code.

{{fragment project-ranks}}
- **Ranks set for {{project}}:** {{ranks}}.
{{/fragment}}

One rank entry of that line (`promptLines`).

{{fragment rank}}
{{id}} {{topic}}: {{settings}}, why: {{why}} ({{source}}, by {{by}})
{{/fragment}}

The brief of the hotfix that moves the pin from `from` to `to` (pin-bump.ts's `pinBumpBrief`). Its
first line is the title of the item the hotfix files.

{{fragment pin-bump}}
Move the Risa pin to {{to}}

Risa v{{to}} is out, and this project pins `risaVersion` {{from}}. Your dispatcher opened
this hotfix to move the pin:

1. `risa install {{to}}`.
2. Read the v{{to}} section (and those between v{{from}} and it) of the install's
   changelog, `~/.risa/releases/v{{to}}/CHANGELOG.md`: a breaking change (`!`,
   `BREAKING CHANGE:`) names what this project must change with it.
3. With no change the project must make by hand, run `risa upgrade {{to}}` from the main
   checkout, which it needs (it refuses in a worktree): `(cd ../.. && risa upgrade {{to}})`
   from your worktree's top. In a worktree of its own it moves the pin (`risaVersion`), runs
   the project's `hooks.postUpgrade`, commits and lands, then tells the peers. Its landing is
   this hotfix's: your own branch stays empty, with no check, commit or landing of its own.
   Then go to step 5.
4. Otherwise, in your worktree: `risa pin {{to}}`, the change step 2 named, and the project's
   `hooks.postUpgrade` command if it has one (with `RISA_UPGRADE_VERSION={{to}}`). Then
   commit, check and land as your handbook says.
5. Mark your item done (after step 3, `risa backlog done <id> --commit <sha>` with the
   upgrade's commit, now on the trunk), remove your worktree (`risa rm`) and end
   (`risa bye`), as your handbook says. If something stopped you, tell the coordinator what
   before you end.
{{/fragment}}
