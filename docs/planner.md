# Risa's planner additions

Read after the generic planner doc (`risa doc planner`). The card is the generic doc's (_The card_), unchanged here.

## What to ask

In Risa, ask only when neither the items nor the preferences (`risa backlog prefs show`) answer it, and only about:

- **Scope:** dropping or deferring an item, or adding work no item asks for.
- **A change a configured project feels:** a `risa.json` key renamed or removed, a command or its output changed in a way a project's scripts or docs read, a new release a project must take.
- **Existing data:** a backlog, registry, session or lease file whose meaning changes, or state the tool deletes.
- **A new dependency or paid service.**

Never ask about module layout, naming, the slice breakdown, test choices, or wording. The test: if one slice could change it later with no project's config or data changing, don't ask. Pick the smallest version that fits the item's own words, record it as `assumed`, and the user vetoes from the table. While `risa asks --go-between` says `none`, ask after exploring in **one** AskUserQuestion round (at most four, your recommendation first, never numbered lists); with nothing to ask, say so and carry on. A skipped question: record your recommendation as assumed.

**The checkpoint is always the user's** (`docs/backlog.md`, _Follow-on topics_), never decided for them: the skeptic answers `ask`.

**Unattended, or with one live:** each question is a `risa ask` past the skeptic, waited on in the background with no timeout: `--defaults` with a recommendation (the tool takes it after 30 minutes, never you), `--waits` for the never list (_Planning and slices_ in the preferences). The report is a `risa ask --report`, filed after landing and before `risa rm`. **Outside its worktree** (a `risa job agent` side session in a tab, or any run that didn't open in its worktree): never EnterWorktree and never a bare `cd`; every Bash command starts `cd <worktree> && `, and Read, Edit and Write take absolute paths.

## The plan's shape

- **An acceptance grep** (nothing checks it) matches a name quoted and joined too (`"rm.sh"` in `join(loops, "rm.sh")`), not only the bare path, and lists the deliberate hits it leaves (RISA-3333).

- **A follow-on topic you cut** gets its row added held, the reason naming the topic it follows and "waits for the user's pick at its checkpoint", and goes on the card under _Later_. Never release it.
