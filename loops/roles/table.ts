// The role table: what each kind of agent gets, as data (PAGE.md, RISA-4803). describe.ts answers
// from it; nothing here reads or decides. Where today's programs disagree, each answer stands
// under its occasion, and PAGE.md lists the pairs (RISA-4812 settles them).
import type { AgentCli } from "../config/machine.ts";

/** When a role's facts are asked for: started afresh, started again, handed on, asked for by another session, or run once as a job. */
export type Occasion = "open" | "reopen" | "rotate" | "request" | "job";

/**
 * What may name a role's model, tried in the order a rule lists them, before its usual one:
 *   - `machine`: the machine's `agents` entry for the role;
 *   - `asked`: the model a person or a program named for this one start;
 *   - `flags`: the topic row's flags (the rule's `flags`);
 *   - `configured`: the setting that names this role's model (the inbox's, the tender's);
 *   - `lander`: on a row flagged `lander`, the setting for its orchestrator, else the usual one;
 *   - `recorded`: the model the session last ran on.
 */
export type Source = "machine" | "asked" | "flags" | "configured" | "lander" | "recorded";

export type ModelRule = {
  /** The model with nothing else to go by; null: the account's own default. */
  usual: string | null;
  from?: readonly Source[];
  /** The flags that name a model, and the one each names. */
  flags?: Readonly<Record<string, string>>;
};

export type Role = {
  /** The model wanted of each provider, by occasion; an occasion not named is `otherwise`. */
  models: Readonly<Partial<Record<AgentCli, Readonly<Partial<Record<Occasion | "otherwise", ModelRule>>>>>>;
};

const OPUS = "opus";
const SONNET = "sonnet";
const FABLE = "fable";

/** Which flags put a planner, a plan's review and a wave's code review on another model (RISA-2674, RISA-2677). */
const PLANNER_FLAGS = { "design-fable": FABLE };
const PLAN_REVIEW_FLAGS = { "plan-skeptic-fable": FABLE, "skeptic-fable": FABLE, "design-fable": FABLE };
const CODE_REVIEW_FLAGS = { "code-skeptic-fable": FABLE, "skeptic-fable": FABLE, "design-fable": FABLE };

/** A one-shot job: the machine's own model for the role, else the one asked for, else MODEL (RISA-2116). */
const job = (model: string, flags?: ModelRule["flags"]): ModelRule => ({
  usual: model,
  from: ["machine", "asked", "flags"],
  ...(flags ? { flags } : {}),
});

/** A provider Risa names no model for: the machine's, else the session's last. */
const OTHER: Role["models"][AgentCli] = {
  otherwise: { usual: null, from: ["machine", "asked", "recorded"] },
};

/** A role whose models are RULES where Risa names one. A one-shot job with none of its own runs on Sonnet. */
const role = (rules: Partial<Record<Occasion | "otherwise", ModelRule>>): Role => ({
  models: { claude: { job: job(SONNET), ...rules }, codex: OTHER },
});

const orchestrator = role({
  open: { usual: OPUS, from: ["lander"] },
  reopen: { usual: OPUS, from: ["lander", "recorded"] },
  otherwise: { usual: OPUS, from: ["recorded"] },
});
const topicPlanner = role({
  rotate: { usual: OPUS, from: ["recorded", "flags"], flags: PLANNER_FLAGS },
  otherwise: { usual: OPUS, from: ["flags"], flags: PLANNER_FLAGS },
});
const backlog = role({
  rotate: { usual: null, from: ["recorded"] },
  otherwise: { usual: OPUS, from: ["recorded"] },
});

/** Every role and session kind Risa starts. `orchestrator` and `topic-planner` are the kinds `prd` and `plan`. */
export const ROLES = {
  prd: orchestrator,
  orchestrator,
  plan: topicPlanner,
  "topic-planner": topicPlanner,
  hotfix: role({ otherwise: { usual: OPUS, from: ["recorded"] } }),
  slice: role({ otherwise: { usual: OPUS } }),
  backlog,
  researcher: backlog,
  task: role({
    request: { usual: SONNET },
    otherwise: { usual: OPUS, from: ["recorded"] },
  }),
  recovery: role({ otherwise: { usual: null, from: ["recorded"] } }),
  inbox: role({ otherwise: { usual: SONNET, from: ["configured"] } }),
  tender: role({ otherwise: { usual: SONNET, from: ["configured"] } }),
  coordinator: role({ otherwise: { usual: OPUS } }),
  helper: role({ otherwise: { usual: "haiku" } }),
  side: role({ otherwise: { usual: SONNET } }),
  // The one-shot jobs. The lander asks for a slice's review itself, on Sonnet.
  planner: role({ job: job(OPUS) }),
  skeptic: role({ job: job(OPUS, PLAN_REVIEW_FLAGS) }),
  review: role({ job: job(OPUS, CODE_REVIEW_FLAGS), request: { usual: SONNET } }),
  /** The agent the lander wakes for what it can't settle. */
  wake: role({ job: job(OPUS) }),
  "fleet-brief": role({}),
  changelog: role({}),
} as const satisfies Record<string, Role>;

export type RoleName = keyof typeof ROLES;
