// What a role gets, from the table (table.ts) and the facts handed in (PAGE.md). It reads nothing:
// a fact the answer depends on comes from the caller, and a role the table lacks is a fault.
import type { AgentCli } from "../config/machine.ts";
import { AGENTS, OTHER, ROLES } from "./table.ts";
import type {
  Agent,
  AgentName,
  As,
  Drop,
  HandOff,
  Limits,
  ModelRule,
  Naming,
  Occasion,
  Reviewer,
  Role,
  RoleName,
  SettingsName,
  Source,
  Tools,
} from "./table.ts";

export type { AgentName, Limits, Occasion, Reviewer, RoleName, SettingsName };

/** Who chose a model: a person or a program that named it, or the topic's row (a flag, the lander's setting). */
export type ModelBy = "asked" | "row";

export type RoleFacts = {
  when: Occasion;
  /** The topic row's flags, as the registry holds them; null: the row wasn't read, so nothing was taken off it. */
  flags?: readonly string[] | null;
  /** The model named for this one start. */
  asked?: string | null;
  /** The setting that names this role's model: the inbox's, the tender's, a lander topic's orchestrator's. */
  configured?: string | null;
  /** The model the session last ran on, its provider, and who chose it (none: nobody, or not known). */
  recorded?: { provider: AgentCli; model?: string | null; by?: ModelBy | null } | null;
  /** The machine's `agents` entry for the role. */
  machine?: { cli: AgentCli; model?: string } | null;
  /** The setting that names the only tools this role has: the tender's, comma-separated. */
  tools?: string | null;
  /** The project's `roles`: what a role keeps of what it would drop. */
  roles?: Record<string, { session?: { keep?: unknown } }> | null;
  /** Who started it, as its session was told. */
  by?: string | null;
  /** Its mark: whether the user asked for it as interactive; none: a session from before there were marks, which talks to the user. */
  interactive?: boolean | null;
};

/** The model wanted of each provider; one left out: the account's own default there. */
export type WantedModels = Partial<Record<AgentCli, string>>;

/** What a role gets. A session's settings depend on where it runs: a tab or the background. */
export type RoleGets = {
  model: WantedModels;
  /** Who chose each, for the caller to keep with the session; none: its usual one, the machine's, or one carried over unmarked. */
  modelBy: Partial<Record<AgentCli, ModelBy>>;
  /** The session kind it runs as, or null: it is no session. */
  kind: string | null;
  as: As;
  limits: Limits;
  /** Whether a project's `roles.<role>.context` sets its limits. */
  limitsSet: boolean;
  tools: Record<AgentCli, Tools>;
  agents: Readonly<Record<AgentName, Agent>>;
  drops: Drop[];
  settings: Role["settings"];
  attended: boolean;
  handsOff: HandOff | null;
  /** The models a review of this role runs on with nothing set, in order of choice; none for a role that reviews nothing. */
  reviewers: readonly Reviewer[];
};

const roleOf = (name: string): Role => {
  if (!Object.hasOwn(ROLES, name)) throw new Error(`agent roles: no role or kind "${name}"`);
  return ROLES[name as RoleName];
};

/** The model FACTS' session last ran on, on PROVIDER. */
const ranOn = (f: RoleFacts, provider: string) =>
  f.recorded?.provider === provider ? f.recorded.model : undefined;

/** What each source answers for PROVIDER under RULE; undefined or empty: nothing, so the next is asked. */
const ANSWERS: Record<
  Source,
  (facts: RoleFacts, rule: ModelRule, provider: string) => string | null | undefined
> = {
  machine: (f, _rule, provider) => (f.machine?.cli === provider ? f.machine.model : undefined),
  // One asked for lasts through every later start of the session, whatever its row says.
  asked: (f, _rule, provider) => f.asked || (f.recorded?.by === "asked" ? ranOn(f, provider) : undefined),
  flags: (f, rule) => {
    // By the table's order, never the row's.
    const flag = Object.keys(rule.flags ?? {}).find((name) => f.flags?.includes(name));
    return flag === undefined ? undefined : rule.flags?.[flag];
  },
  configured: (f) => f.configured,
  // A row's flag may carry words after its name.
  flagged: (f, rule) =>
    f.flags?.some((flag) => flag.split(/\W/, 1)[0] === rule.flag) ? f.configured || rule.usual : undefined,
  // One the row chose counts no longer once the row, read, chooses it no more.
  recorded: (f, _rule, provider) =>
    f.recorded?.by === "row" && f.flags !== null ? undefined : ranOn(f, provider),
};

/** Whose choice a model is, by the source that named it; `recorded` keeps its mark. */
const CHOSE: Partial<Record<Source, ModelBy>> = { asked: "asked", flags: "row", flagged: "row" };

/** The model wanted of each provider for ROLE, given FACTS, and who chose it. */
function modelsOf(role: Role, facts: RoleFacts): Pick<RoleGets, "model" | "modelBy"> {
  const model: WantedModels = {};
  const modelBy: RoleGets["modelBy"] = {};
  // One the table names no models for is asked of only where a fact names it.
  const others = [facts.machine?.cli, facts.recorded?.provider]
    .filter((p): p is string => !!p && !Object.hasOwn(role.models, p))
    .map((p): [string, typeof OTHER] => [p, OTHER]);
  for (const [provider, rules] of [...Object.entries(role.models), ...others]) {
    const rule = rules[facts.when] ?? rules.otherwise;
    if (!rule) continue;
    let wanted = rule.usual;
    for (const source of rule.from ?? []) {
      const answer = ANSWERS[source](facts, rule, provider);
      if (!answer) continue;
      wanted = answer;
      const by = source === "recorded" ? facts.recorded?.by : CHOSE[source];
      if (by) modelBy[provider as AgentCli] = by;
      break;
    }
    if (wanted) model[provider as AgentCli] = wanted;
  }
  return { model, modelBy };
}

/** ROLE's tools per provider; SETTING: the only ones it has, where its entry leaves that to a setting. */
const toolsOf = (role: Role, setting: string | null | undefined): RoleGets["tools"] =>
  Object.fromEntries(
    Object.entries(role.tools).map(([provider, { allowed, only }]) => [
      provider,
      { allowed, only: only === "none" ? [] : only === "setting" && setting ? setting.split(",") : null },
    ]),
  );

/** What ROLE (a role or a session kind) gets, given FACTS. Throws on a role the table lacks. */
export function describe(role: string, facts: RoleFacts): RoleGets {
  const entry = roleOf(role);
  const { kind = null, as, limits, limitsSet, settings, attended, handsOff } = entry;
  const kept = facts.roles?.[as.project]?.session?.keep;
  return {
    ...modelsOf(entry, facts),
    kind,
    as,
    limits,
    limitsSet,
    tools: toolsOf(entry, facts.tools),
    agents: AGENTS,
    drops: entry.drops.filter((d) => !(Array.isArray(kept) && kept.includes(d))),
    settings,
    attended:
      attended === "starter"
        ? facts.by === "user"
        : attended === "marked"
          ? facts.interactive !== false
          : attended,
    handsOff,
    reviewers: entry.reviewers ?? [],
  };
}

/**
 * The model a run of ROLE on MODEL is done again on when that wasn't enough, or null: it is on that one
 * already. A model as a plan names it.
 */
export function stepsUpTo(role: string, model: string): string | null {
  // Given no facts, it is the models the table itself names.
  const again = Object.values(describe(role, { when: "reopen" }).model);
  return again.includes(model) ? null : (again[0] ?? null);
}

/** Whether the table has NAME. A session may hold a kind it lacks: another release's, or none. */
export const isRole = (name: string | null | undefined): name is RoleName =>
  typeof name === "string" && Object.hasOwn(ROLES, name);

/** The role KIND counts as in each place (table.ts As); a kind the table lacks counts as itself. */
export const countsAs = (kind: string): As =>
  isRole(kind) ? ROLES[kind].as : { project: kind, login: kind, machine: kind };

/**
 * The table's name for a session of KIND with ROLE, as its session holds them: a backlog session's
 * role is its own entry, any other's its kind.
 */
export const roleOfSession = (kind: string, role?: string | null): string =>
  role && isRole(role) && ROLES[role].kind === kind ? role : kind;

/** What a session's name says: its kind, the topic (or job, or label) after the lead, and a slice's number. */
export type NameParts = { kind: string; topic: string | null; n: number | null };

/** Whether NAME, whose entry is R, only names a kind again (`orchestrator`): it has that kind's own names. */
const isAlias = (name: string, r: Role) => r.kind !== name && r.names === ROLES[r.kind as RoleName]?.names;

/**
 * Each entry with names of its own, once, as the kind it runs as: a researcher's and a task's name
 * read as a backlog session's.
 */
const NAMED: [string, Naming][] = Object.entries(ROLES as Record<string, Role>).flatMap(([name, r]) =>
  r.names && r.kind && !isAlias(name, r) ? [[r.kind, r.names] as [string, Naming]] : [],
);

/** What NAME says of its session, or null: no kind has names like it. */
export function readName(name: string): NameParts | null {
  for (const [kind, { own, lead, numbered }] of NAMED) {
    if (name === own) return { kind, topic: null, n: null };
    if (!lead || !name.startsWith(lead) || name.length === lead.length) continue;
    const topic = name.slice(lead.length);
    if (!numbered) return { kind, topic, n: null };
    const m = /^(.+)-(\d+)$/.exec(topic);
    if (m) return { kind, topic: m[1] as string, n: Number(m[2]) };
  }
  return null;
}

/** NAME's session kind, or null. */
export const kindOfName = (name: string): string | null => readName(name)?.kind ?? null;

/** The topic (or job, or label) in NAME when it is a session's of KIND, else null. */
export const topicOfName = (name: string, kind: string): string | null => {
  const parts = readName(name);
  return parts?.kind === kind ? parts.topic : null;
};

/** The topic a session called NAME works on, or null: a job's or a label after its kind's lead is none. */
export const topicWorkedOn = (name: string): string | null => {
  const parts = readName(name);
  return parts && roleOf(parts.kind).names?.topic ? parts.topic : null;
};

/** The name of KIND's (or a role's) session on TOPIC (a slice's: with N); with no topic, its whole name. */
export function nameOf(kind: string, topic?: string | null, n?: string | number): string {
  const { own, lead } = roleOf(kind).names ?? {};
  const name = topic ? lead && `${lead}${topic}${n === undefined ? "" : `-${n}`}` : own;
  if (!name)
    throw new Error(`agent roles: ${kind} has no name ${topic ? `for ${topic}` : "without a topic"}`);
  return name;
}

/** Whether FLAGS put any role on another model than its usual one. */
export const flagsChangeModel = (flags: readonly string[]): boolean =>
  Object.values(ROLES as Record<string, Role>).some((role) =>
    Object.values(role.models).some((rules) =>
      Object.values(rules).some((rule) => flags.some((flag) => Object.hasOwn(rule.flags ?? {}, flag))),
    ),
  );
