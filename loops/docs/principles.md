# Principles

The commandments: the code rules and the planning rules every agent works by and every skeptic judges by. A project adds its own rules through `roles.principles.additions`.

## Global code

These rules apply to all code changes. Each rule has a reason. When a case is not covered, follow the reason. If a change cannot meet a rule, name the rule and why in the slice report and carry on; the code skeptic judges it. Stop only when the breach breaks a card promise, a real-run path or a project pinned to an older release.

1. **One module, one job.** You can state the module's job in one sentence without "and". When a change pushes a module past the configured line limit (`checks.lineLimit`, 600 by default), check that this is still true; if not, `{{prd}} land` files the split item; don't split it in the task. Modules already over the limit are left alone. Other code uses a module only through its exports. Its files and data are private unless it declares them public. A boundary is the set of exports through which one module uses another. A change that crosses modules names each boundary it crosses in the change description.
   Why: a module with one job and a declared surface can be changed or replaced without reading the rest of the codebase.
2. **One source of truth.** Each fact is stored in one place. Everything else reads it from there or derives it, and never keeps a copy.
   Why: copies drift, and then two parts of the system act on different values with no error raised.
3. **Every state ends.** Every claim, every lock, every wait and every running process has a defined end. This includes the cases where the owner crashes, is killed, or times out.
   Why: a state with no end after a crash blocks all later work until a human finds and clears it.
4. **Every loop has a limit.** Every retry, wait and poll has a limit and a defined action for when the limit is hit.
   Why: an unbounded loop hides a failure as a hang and consumes time and resources without reporting anything.
5. **Test the real path.** Tests sit beside their module, use their own data, and run in seconds. Every boundary has at least one test that runs both sides for real; other tests may stub it. A project may set a seconds ceiling per test tier in its own durations table, lowered on each refresh and never raised; a CI run over it warns, naming the files that added the time.
   Why: most real failures happen where two parts meet. A boundary that only ever meets stubs passes while the system is broken.
6. **Commit only tests that guard.** A committed test catches a real bug that no other test catches. A scratch test is one written to explore the code or to prove a point during a change. It is marked as scratch, runs only on its own, and never lands. No text-to-text test: never test rendered text against a stored or expected copy; test the behaviour. No pins: a test never hard-codes what a deliberate change must update (an exact constant, a size or length ceiling, a hand-kept list of names or files, a wall-clock bound). Test what the value drives, derive lists from the source, and report sizes and times instead of failing on them. When a check forces a test to be split, moved or reworded, fix the check.
   Why: each committed test costs run time and maintenance on every change. Tests that guard nothing slow the suite and hide the ones that matter. A text test fails on every wording or environment change, and a pin on every deliberate change, each forcing a dev cycle while guarding nothing.
7. **Fail loudly.** An error is raised or reported with a message that says what failed and where. No catch that discards the error. A fallback is allowed only when it is part of the design and leaves a trace: a log line or a status the caller can see.
   Why: a hidden failure surfaces later, somewhere else, as wrong data or a confusing symptom, and costs far more to trace.
8. **Safe to repeat.** Any operation that can be retried, or re-run after a crash, produces the same result the second time as the first. No duplicate writes and no double-processed work.
   Why: rules 3 and 4 make retries and recovery normal. Without this rule, each retry can corrupt or duplicate data.
9. **Change only what the task needs.** No refactors, features or fixes outside the task. No leftovers: dead code, commented-out code, or compatibility code for something that no longer exists. If you find a problem outside the task, report it instead of fixing it.
   Why: unrequested changes make a diff hard to review, and they break things nobody was watching.

## Global planning

These rules apply to every card, plan and slice list. When a case isn't covered, follow the reason.

1. **Smallest change that fits the ask; suggest the rest.** When an agent sees a wider option, it takes it to the user, in the card talk or in a later ask. It never leaves it only in a plan, and never builds it unasked.
   Why: the user doesn't read PRDs, so an option left only in a plan is never seen. Building past the ask spends lanes and tokens on work nobody chose.
2. **Each slice lands on its own.** Merged alone, a slice leaves the trunk green and finished. The plan names any order the slices must land in.
   Why: slices land at different times and some are dropped. A slice that needs another to make sense leaves main broken or half-built whenever that other slice is late.
3. **Flag what breaks others.** When a change breaks an interface, a command, a config or stored data, the plan names who it breaks, and the user decides in the card or an ask. Prefer a compatible change.
   Why: other projects and older pins rely on these. A break nobody named surfaces in another project as a fault with no obvious cause.
4. **Stay out of the harness's way.** Don't build what Claude Code or Codex already does. How-to goes in skills, not prompts. A rule that must never slip is enforced by a command. One builder is the default for a frontier model; slices stay supported and tested, for trying others.
   Why: the harness improves by itself, and a copy of it here is one more thing to keep up. A prompt is paid for in every session and still forgotten.
