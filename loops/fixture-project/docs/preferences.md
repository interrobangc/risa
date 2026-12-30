# Standing preferences

The fixture project's preferences, for the core's tests: what the user has decided.

## Planning and slices

- **A PRD stays small** (about six slices). (fixture, 2026-01-01) [agents only: a planner sizes it]
- **Default on silence:** a recommended question takes its recommendation after 30 minutes unless answered (`--defaults`). Never (`--waits`): money, data loss, a live deploy, a new dependency; and when unsure. (fixture, 2026-01-01)
  - [code: risa:loops/review/review-rules.ts]
