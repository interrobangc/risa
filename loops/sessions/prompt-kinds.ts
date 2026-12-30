// prompt-kinds.ts: the standing roles whose prompts are gathered in standing-prompt.ts, and a prompt's
// refusal: what a caller needs without the gathering (the door loads that on a call).

/** Words the command refuses, or a fact a prompt can't do without: one line, and no prompt. */
export class PromptRefusal extends Error {}

/** The kinds whose prompts are gathered in standing-prompt.ts. */
export const STANDING_KINDS = [
  "backlog",
  "inbox",
  "recover",
  "tidy",
  "tender",
  "coordinator",
  "researcher",
  "lead",
  "task",
  "hotfix",
] as const;
export type StandingKind = (typeof STANDING_KINDS)[number];
