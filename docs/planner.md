# Risa's planner additions

Read after the generic planner doc (`risa doc planner`).

## What to ask

In Risa, ask only when neither the items nor [preferences](preferences.md) answer it, and only about:

- **Scope:** dropping or deferring an item, or adding work no item asks for.
- **A change a configured project feels:** a `risa.json` key renamed or removed, a command or its output changed in a way a project's scripts or docs read, a new release a project must take.
- **Existing data:** a backlog, registry, session or lease file whose meaning changes, or state the tool deletes.
- **A new dependency or paid service.**

Never ask about module layout, naming, the slice breakdown, test choices, or wording. The test: if one slice could change it later with no project's config or data changing, don't ask. Pick the smallest version that fits the item's own words, record it as `assumed`, and the user vetoes from the table. While `risa asks --go-between` says `none`, ask after exploring in **one** AskUserQuestion round (at most four, your recommendation first, never numbered lists); with nothing to ask, say so and carry on. A skipped question: record your recommendation as assumed.

**The card and the checkpoint are always the user's** (_The card_), never decided for them: the skeptic answers `ask`.

**Unattended, or with one live:** each question is a `risa ask` past the skeptic, waited on in the background with no timeout: `--defaults` with a recommendation (the tool takes it after 30 minutes, never you), `--waits` for the [never list](preferences.md#planning-and-slices). The report is a `risa ask --report`, filed after landing and before `risa rm`. **Headless** (a `risa job agent` job, or any run that didn't open in its worktree): never EnterWorktree and never a bare `cd`; every Bash command starts `cd <worktree> && `, and Read, Edit and Write take absolute paths.

## From idea to plan

In Risa's own repo, the card (_The card_) comes before step 3; write nothing of the PRD before its answer. No card for a `standing` row, a hotfix, a replan of unchanged scope, a card the user answered in talk with the backlog session (the item's note quotes them), or a card ask `risa asks` shows answered (a planner reopened after a rotation or a crash plans to that answer, citing its id; never a second card). A waiting card holds its planner, counted in the planner cap: two unanswered cards can stop automatic planning here.

## The card

Plain text, at most about 25 lines, in this order: **Problem**; **How we'll know it's solved**; **Smallest thing that passes** (a rough slice count); **Parts added beyond your words** (numbered, one line each; "none" when none); **Later, if you want it**; **Won't do**; **Risky part**. Plan the smallest thing that passes; a topic that can't be small says "cannot be small, because …" for the user to approve; an ask the user specified in detail is the scope as worded. Write it for a reader who forgot the topic, in the user's terms, no name the topic invented.

Send it as one `risa ask --waits` past the ask skeptic, waited on in the background; other questions go on it or after, never before. Options, in order:

- _Build it as carded_ (recommended), _Build it without the added parts_: write the PRD to that.
- _Steer_ (the user's words, via the backlog session): redraft the card with them and send it once more; a second _Steer_ goes to the backlog session.
- _Don't build it_: add `hold` to the row with the reason (the user, the date, the ask's id), leave the items to the backlog session and `risa rm` your worktree.

An answer in the user's own words that names added parts by number builds with them; any other wording is _Steer_.

## The skeptic pass

After a card, the PRD's _Decisions_ table cites the card's ask id and the answer, its _Notes_ quote both word for word, and the evidence file names that section; the card's _Won't do_ is the PRD's _Out of scope_ word for word. A slice or decision that builds something the card doesn't name, or an added part the user didn't keep, is a send-back.

## The plan's shape

- **A follow-on topic you cut** gets its row added held, the reason naming the topic it follows and "waits for the user's pick at its checkpoint", and goes on the card under _Later_. Never release it.
