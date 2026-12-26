# Slice rules

Which model a slice runs on, and what the code review checks in every slice: read by the planner, the plan review and the code review alike. A project appends to each section under its own `##` heading of the same name (`roles.slice-rules.additions`); it never replaces this doc or loosens a rule in it.

## Sonnet's four tests

A slice is planned on Sonnet when all four hold; any doubt is Opus, written down. Every Opus slice proves it in an `Opus because: <test number>: <evidence>` line under its fields line: the test it fails and the evidence (the no-go area it touches, the hot file by path, the missing done referee, or the edit the plan can't spell out). `check-plan --plan` refuses an unmarked slice and an Opus one without the line; the plan review judges whether the evidence holds.

1. **Spelled out:** the plan spells out each edit, or the slice repeats a pattern an earlier slice set.
2. **No judgment about meaning:** the slice touches no no-go area (below).
3. **A referee:** a done referee (below) says when it is done.
4. **Small surface:** it fits one context, and no file it edits is another running topic's hot file (`{{backlog}} prd list --fetch`).

## No-go areas

Work here takes judgment about meaning, so a slice that changes how one of these works fails test 2. A slice that moves, renames or calls such code, or reads what it returns, without changing what it does, passes.

- data migrations;
- auth and permissions;
- sync or concurrency;
- a new interaction design.

## Done referees

What says a slice is done without a judgment (test 3):

- the slice's `Check:` test;
- a lint rule;
- a golden file;
- a type-error list.

## Code checks

The code review checks each slice against its own plan section, whatever its model:

- **A missed acceptance criterion:** a blocker.
- **A test weakened, skipped or removed** without the slice asking, an unasked snapshot or golden update included: a blocker.
- **Edits outside the slice's named files:** one follow-up for all of them, naming each file, and none for those the plan or a commit's message explains; a blocker on another running topic's hot file.

A project's added checks keep the level they state.
