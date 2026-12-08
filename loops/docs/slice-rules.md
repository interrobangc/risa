# Slice rules

Which model a slice runs on, and what the code review checks in every slice: read by the planner, the plan review and the code review alike. A project appends to each section under its own `##` heading of the same name (`roles.slice-rules.additions`); it never replaces this doc or loosens a rule in it.

## Sonnet's four tests

A slice is planned on Sonnet when all four hold; any doubt is Opus. An Opus slice that passes all four says why in an `Opus because:` line under its fields line.

1. **Spelled out:** the plan spells out each edit, or the slice repeats a pattern an earlier slice set.
2. **No judgment about meaning:** the slice touches no no-go area (below).
3. **A referee:** a done referee (below) says when it is done.
4. **Small surface:** it fits one context and stays out of hot shared code.

## No-go areas

Work here takes judgment about meaning, so a slice touching it fails test 2:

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
- **An edit outside the slice's named files:** a follow-up; a blocker on another running topic's hot file.

A project's added checks keep the level they state.
