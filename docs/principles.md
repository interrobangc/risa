# Risa's principles additions

Read after the generic principles doc (`risa doc principles`).

## Risa

1. **Pinned releases keep working.** A project pinned to an older Risa release keeps running after newer releases ship. Risa adds no runtime dependencies.
   Why: projects pin so that they are not broken by changes they did not choose. Each runtime dependency is another thing that can break them.
2. **Assume nothing about where it runs.** Code never relies on this checkout, this machine, or the hub being up. It works from a clean install on another machine with the hub unreachable, or fails with a clear message.
   Why: Risa runs in several projects on more than one machine, each pinned to its own release. Code that leans on one checkout, one machine or the hub breaks the others.
3. **Agents stay lean and scripts do the bookkeeping.** An agent is given only the context and responsibilities its task needs; record-keeping (status updates, counters, logs) is done by scripts, not agents, in the plan and in the code.
   Why: scripts do bookkeeping the same way every time at no context cost. Agents doing it spend context and make occasional errors.
4. **New modules are TypeScript.** A new module under `loops/` is a `.ts` file; tests stay `.mjs` for now, and existing `.mjs` modules are left alone. `pnpm modules:check` refuses a new non-test `.mjs` module there.
   Why: the code is moving to TypeScript; each new `.mjs` module is one more to convert later.
5. **Ephemeral data lives in the hub, lasting data in git.** Hand-off briefs, reports, messages, claims, session state, the backlog and its topic table are the hub's (Postgres). Plans, PRDs, preferences and research stay in git (the repo or the inbox store). The hub's data has no git fallback: while the hub is down nothing starts or lands, running work goes on, and messages, questions and filings queue on the machine. A plan that puts the hub's kinds in git is replanned.
   Why: state in git makes a commit of every change and drifts between machines, and a second home for it is a second truth.
