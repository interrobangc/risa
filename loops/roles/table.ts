// The role table: what each kind of agent gets, as data (PAGE.md, RISA-4803). describe.ts answers
// from it; nothing here reads or decides. Where today's programs disagree, each answer stands
// under its occasion, and PAGE.md lists the pairs (RISA-4812 settles them).
import { namesOf } from "../config/names.ts";
import type { AgentCli, Effort } from "../config/machine.ts";

/** When a role's facts are asked for: started afresh, started again, handed on, asked for by another session, or run once as a job. */
export type Occasion = "open" | "reopen" | "rotate" | "request" | "job";

/**
 * What may name a role's model, tried in the order a rule lists them, before its usual one:
 *   - `machine`: the machine's `agents` entry for the role;
 *   - `asked`: the model a person or a program named for this start, or for an earlier one of the session;
 *   - `flags`: the topic row's flags (the rule's `flags`);
 *   - `configured`: the setting that names this role's model (the inbox's, the tender's);
 *   - `flagged`: on a row with the rule's `flag`, the `configured` setting, else the usual one;
 *   - `recorded`: the model the session last ran on, unless a row's setting since taken off put it there.
 */
export type Source = "machine" | "asked" | "flags" | "configured" | "flagged" | "recorded";

export type ModelRule = {
  /** The model with nothing else to go by; null: the account's own default. */
  usual: string | null;
  from?: readonly Source[];
  /** The flags that name a model, and the one each names. */
  flags?: Readonly<Record<string, string>>;
  /** The flag that puts the session on its setting's model (`flagged`). */
  flag?: string;
};

/** A session's context limits in tokens; `hard` null: it is never held to one. */
export type Limits = { soft: number; urgent: number; hard: number | null };

/**
 * The tools of one provider a session has: `allowed`, those it uses without asking, and `only`, the
 * ones it has at all (null: every one, the rest being refused).
 */
export type Tools = { allowed: readonly string[]; only: readonly string[] | null };

/** What a session leaves out of its account's own load (a project may keep some, by these words). */
export type Drop = "connectors" | "plugins" | "skills";

/**
 * The settings a session starts from, by name: `context`, the context watch and the usage status
 * line with their permissions; `watch`, the same without the permissions; `inbox`, the inbox's own.
 */
export type SettingsName = "context" | "watch" | "inbox";

/**
 * How a session hands its work on. `status`: through its plan's _Status_; `plan`: through its saved
 * PRD and plan; `brief`: through a brief it writes; `line`: with a line to the user and no brief;
 * `branch`: through its worktree's commits. Null: it hands nothing on, it ends.
 */
export type HandOff = "status" | "plan" | "brief" | "line" | "branch";

/** The role it counts as: in a project's `roles`, for its account and login at a start, in a machine's `agents`. */
export type As = { project: string; login: string; machine: string };

/**
 * A session kind's names: `own`, a whole name; `lead`, what goes before a topic, a job or a label;
 * `topic`, it is a topic, the one the session works on; `numbered`, then `-<n>`.
 */
export type Naming = { own?: string; lead?: string; topic?: true; numbered?: true };

export type Role = {
  /** The session kind it runs as; none: it is no session. */
  kind?: string;
  names?: Naming;
  as: As;
  limits: Limits;
  /** Whether a project's `roles.<role>.context` sets its limits. */
  limitsSet: boolean;
  tools: Readonly<Record<AgentCli, { allowed: readonly string[]; only: "any" | "setting" | "none" }>>;
  drops: readonly Drop[];
  /** Null: none of its own. */
  settings: { tab: SettingsName | null; background: SettingsName | null };
  /** Whether a person talks with it; `starter`: when the user started it; `marked`: when the user asked for it as interactive. */
  attended: boolean | "starter" | "marked";
  handsOff: HandOff | null;
  /** The model wanted of each provider, by occasion; an occasion not named is `otherwise`. */
  models: Readonly<Record<AgentCli, Readonly<Partial<Record<Occasion | "otherwise", ModelRule>>>>>;
  /**
   * The models a review of this role runs on with nothing set, in order of choice: the first that
   * another program than the work's author runs is taken (review's skepticModel). No program is
   * named: whoever runs the model is asked of the providers.
   */
  reviewers?: readonly Reviewer[];
};

/** A model a review runs on, and the reasoning effort it is given there. */
export type Reviewer = { model: string; effort?: Effort };

const OPUS = "opus";
const SONNET = "sonnet";
const FABLE = "fable";
/** The other provider's model, for a review and for the topic whose row asks for it. */
const ASTRA = "gpt-6.3-astra";

/**
 * Which flags put a planner, a plan's review and a wave's code review on another model (RISA-2674, RISA-2677). Of
 * two on one row the first here counts: the planner's own flag beside `design-fable` leaves that the reviews (RISA-6374).
 */
const PLANNER_FLAGS = { "planner-codex": ASTRA, "design-fable": FABLE };
const PLAN_REVIEW_FLAGS = { "plan-skeptic-fable": FABLE, "skeptic-fable": FABLE, "design-fable": FABLE };
const CODE_REVIEW_FLAGS = { "code-skeptic-fable": FABLE, "skeptic-fable": FABLE, "design-fable": FABLE };
/** The flags that put a topic's own session (its builder, `prd-<topic>`) on another model (RISA-5141, RISA-6374); a row takes one. */
const BUILDER_FLAGS = { "builder-fable": FABLE, "builder-codex": ASTRA };

/**
 * The reviewers of a plan, a question and code: the other provider's model first, so with nothing set
 * the reviewer is not of the author's provider (the user, 2026-12-24, card a3733); the next one runs
 * while that provider is out (the user, 2026-12-25).
 */
const REVIEWERS: readonly Reviewer[] = [{ model: ASTRA, effort: "high" }, { model: OPUS }];

/** A one-shot job: the machine's own model for the role, else the one asked for, else MODEL (none: no usual one; RISA-2116). */
const job = (model: string | null, flags?: ModelRule["flags"]): ModelRule => ({
  usual: model,
  from: ["machine", "asked", "flags"],
  ...(flags ? { flags } : {}),
});

/** Each role's models on a provider Risa names none for: the one asked for, else the machine's, else the session's last; a job's, the machine's first. */
export const OTHER: Rules = {
  job: { usual: null, from: ["machine", "asked", "recorded"] },
  otherwise: { usual: null, from: ["asked", "machine", "recorded"] },
};

/** What every session may run without asking: the reader each of Risa's skills opens with. */
const DOC_TOOLS = ["Bash(risa doc *)"];
/** A backlog session's usual commands (RISA-2678): Risa's own and read-only git. */
const BACKLOG_TOOLS = [
  "Bash(risa *)",
  "Bash(git status *)",
  "Bash(git log *)",
  "Bash(git diff *)",
  "Bash(git show *)",
  "Bash(git rev-parse *)",
  "Bash(git ls-files *)",
  "Bash(git merge-base *)",
  "Bash(git worktree list *)",
];

const EVERYTHING: readonly Drop[] = ["connectors", "plugins", "skills"];
const NO_SETTINGS = { tab: null, background: null };
const CONTEXT = { tab: "context", background: "context" } as const;
/** In the background nobody sees the session, so its state and size are read from the watch (RISA-6061). */
const BACKGROUND_WATCH = { tab: null, background: "watch" } as const;

const K = 1000;
const PLAN_LIMITS: Limits = { soft: 160 * K, urgent: 200 * K, hard: 250 * K };
const TALK_LIMITS: Limits = { soft: 90 * K, urgent: 125 * K, hard: null };

/** What a role gets unless its entry says otherwise. */
const PLAIN = {
  limits: PLAN_LIMITS,
  limitsSet: false,
  tools: { claude: { allowed: DOC_TOOLS, only: "any" } },
  drops: [],
  settings: NO_SETTINGS,
  attended: false,
  handsOff: null,
} as const satisfies Omit<Role, "as" | "models">;

type Rules = Partial<Record<Occasion | "otherwise", ModelRule>>;
type Entry = Partial<Omit<Role, "models" | "as">> & { as?: Partial<As>; models?: Rules };

/**
 * The role NAME as ENTRY says, PLAIN for the rest. Its `models` are the ones Risa names, a one-shot
 * job with none of its own on Sonnet; it counts as itself wherever `as` names no other.
 */
const role = (name: string, { as, models, ...entry }: Entry = {}): Role => ({
  ...PLAIN,
  ...entry,
  as: { project: name, login: as?.project ?? name, machine: as?.project ?? name, ...as },
  models: { claude: { job: job(SONNET), ...models } },
});

const orchestrator = role("prd", {
  kind: "prd",
  names: { lead: "prd-", topic: true },
  as: { project: "orchestrator" },
  // The row (a lander row's setting, then its model flag) wins over the model it last ran on, so a flag set
  // while it runs counts from its next fresh start or hand-over (a resume keeps its model).
  models: {
    otherwise: {
      usual: OPUS,
      from: ["asked", "flagged", "flags", "recorded"],
      flag: "lander",
      flags: BUILDER_FLAGS,
    },
  },
  limits: { soft: 120 * K, urgent: 175 * K, hard: 225 * K },
  limitsSet: true,
  drops: EVERYTHING,
  settings: CONTEXT,
  handsOff: "status",
});
const topicPlanner = role("plan", {
  kind: "plan",
  names: { lead: "plan-", topic: true },
  as: { project: "planner", machine: "topic-planner" },
  models: { otherwise: { usual: OPUS, from: ["asked", "flags", "recorded"], flags: PLANNER_FLAGS } },
  limitsSet: true,
  drops: EVERYTHING,
  settings: CONTEXT,
  handsOff: "plan",
});
const backlog: Entry = {
  kind: "backlog",
  names: { own: "backlog", lead: "backlog-" },
  as: { project: "backlog" },
  models: { otherwise: { usual: OPUS, from: ["asked", "recorded"] } },
  limits: TALK_LIMITS,
  limitsSet: true,
  tools: { claude: { allowed: BACKLOG_TOOLS, only: "any" } },
  drops: EVERYTHING,
  settings: CONTEXT,
  attended: "marked",
  handsOff: "brief",
};
/** The tender and the coordinator: roles of their own, but the backlog's for the account and the login. */
const standing: Entry = {
  as: { login: "backlog" },
  limitsSet: true,
  drops: EVERYTHING,
  settings: CONTEXT,
};

/**
 * Every role and session kind Risa starts. `orchestrator` and `topic-planner` are the kinds `prd` and
 * `plan`; `researcher`, `lead` and `task` are backlog sessions with a role, and names, of their own.
 */
export const ROLES = {
  prd: orchestrator,
  orchestrator,
  plan: topicPlanner,
  "topic-planner": topicPlanner,
  hotfix: role("hotfix", {
    kind: "hotfix",
    names: { lead: "hotfix-", topic: true },
    models: { otherwise: { usual: OPUS, from: ["asked", "recorded"] } },
    settings: BACKGROUND_WATCH,
    attended: "starter",
  }),
  slice: role("slice", {
    kind: "slice",
    names: { lead: "slice-", topic: true, numbered: true },
    models: { otherwise: { usual: OPUS } },
    drops: EVERYTHING,
    settings: { tab: null, background: "context" },
    handsOff: "branch",
  }),
  backlog: role("backlog", backlog),
  researcher: role("researcher", { ...backlog, names: { lead: "researcher-" } }),
  // The lead of an area (RISA-1427). The user talks with it in its own chat (RISA-6049), and its limits are its own:
  // a project's for its backlog session say nothing of it.
  lead: role("lead", {
    ...backlog,
    names: { lead: "lead-" },
    limits: PLAN_LIMITS,
    limitsSet: false,
    attended: true,
  }),
  task: role("task", {
    ...backlog,
    names: { lead: "task-" },
    models: { otherwise: { usual: SONNET, from: ["asked", "recorded"] } },
    attended: false,
    handsOff: null,
  }),
  recovery: role("recovery", {
    kind: "recovery",
    names: { own: "recover" },
    models: { otherwise: { usual: null, from: ["recorded"] } },
    settings: BACKGROUND_WATCH,
  }),
  inbox: role("inbox", {
    kind: "inbox",
    names: { own: "inbox" },
    models: { otherwise: { usual: SONNET, from: ["configured"] } },
    limits: TALK_LIMITS,
    limitsSet: true,
    drops: EVERYTHING,
    settings: { tab: "inbox", background: "inbox" },
    attended: true,
    handsOff: "line",
  }),
  tender: role("tender", {
    ...standing,
    kind: "tender",
    names: { own: "tender" },
    models: { otherwise: { usual: SONNET, from: ["configured"] } },
    // It has no urgent step: its urgent limit is its hard one.
    limits: { soft: 60 * K, urgent: 90 * K, hard: 90 * K },
    tools: { claude: { allowed: DOC_TOOLS, only: "setting" } },
  }),
  coordinator: role("coordinator", {
    ...standing,
    kind: "coordinator",
    names: { own: "coordinator" },
    models: { otherwise: { usual: OPUS } },
    // Its hand-off is its own call: no hard limit.
    limits: { soft: 250 * K, urgent: 325 * K, hard: null },
  }),
  side: role("side", {
    kind: "side",
    names: { lead: "side-" },
    models: { otherwise: { usual: SONNET } },
    limits: { soft: 175 * K, urgent: 300 * K, hard: 300 * K },
    drops: EVERYTHING,
    settings: { tab: "watch", background: "context" },
  }),
  // The one-shot jobs. The lander asks for a slice's review itself, on Sonnet.
  planner: role("planner", { models: { job: job(OPUS) } }),
  // A review names no usual model: it runs on the first of its reviewers another program than the author's
  // runs, unless one is set (the machine's, the one asked for, a row's flag).
  skeptic: role("skeptic", { models: { job: job(null, PLAN_REVIEW_FLAGS) }, reviewers: REVIEWERS }),
  review: role("review", {
    models: { job: job(null, CODE_REVIEW_FLAGS), request: { usual: SONNET } },
    reviewers: REVIEWERS,
  }),
  /** The agent the lander wakes for what it can't settle. */
  wake: role("wake", { models: { job: job(OPUS) } }),
  /** It goes as the tender's, whose print run it is; on the backlog's account. */
  "fleet-brief": role("fleet-brief", {
    as: { project: "tender", login: "backlog" },
    tools: { claude: { allowed: [], only: "none" } },
    drops: EVERYTHING,
  }),
  changelog: role("changelog"),
  /** A session of a kind not named here: one opened by hand, or another release's. */
  unknown: role("unknown"),
} as const satisfies Record<string, Role>;

export type RoleName = keyof typeof ROLES;

// The configs and the openers check a name against names.json: one with no entry here would be let
// through and fail at a start.
for (const list of ["kinds", "headless", "agents"])
  for (const name of namesOf(list))
    if (!Object.hasOwn(ROLES, name))
      throw new Error(`agent roles: "${name}" (names.json) has no table entry`);

/** A helper agent a session may start: its orders and tools. `bare`: it is given none of the project's own instructions. */
export type Agent = { description: string; prompt: string; tools: readonly string[]; bare: boolean };

const STANDING = [
  "You are a fresh skeptic with no stake in the work you are given.",
  "Change nothing: no edits, commits, landings or asks. Use Bash only for read-only commands (reading items, lists and git objects).",
  "Judge only by the closed list the brief prints.",
  "Answer in the brief's format.",
];

const skeptic = (description: string, extra: readonly string[] = []): Agent => ({
  description,
  prompt: [...STANDING, ...extra].join("\n"),
  tools: ["Read", "Grep", "Glob", "Bash"],
  bare: true,
});

/**
 * Risa's skeptic agents (RISA-2324), which every session may start: a skeptic's standing role and
 * tools. The closed list it judges by stays in the brief each kind prints, and its model is named
 * where it is started.
 */
export const AGENTS = {
  "risa-plan-skeptic": skeptic("Fresh skeptic that reviews a plan against the brief's closed list."),
  "risa-skeptic": skeptic("Fresh skeptic that checks a question, a landing or a stall against the brief."),
  "risa-code-skeptic": skeptic("Fresh skeptic that reviews code against the brief's closed list.", [
    "Run only a test file a finding names, never the whole suite.",
  ]),
} as const satisfies Record<string, Agent>;

export type AgentName = keyof typeof AGENTS;
