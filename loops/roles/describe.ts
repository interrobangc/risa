// What a role gets, from the table (table.ts) and the facts handed in (PAGE.md). It reads nothing:
// a fact the answer depends on comes from the caller, and a role the table lacks is a fault.
import type { AgentCli } from "../config/machine.ts";
import { ROLES } from "./table.ts";
import type { ModelRule, Occasion, Role, RoleName, Source } from "./table.ts";

export type { Occasion, RoleName };

export type RoleFacts = {
  when: Occasion;
  /** The topic row's flags, as the registry holds them. */
  flags?: readonly string[];
  /** The model named for this one start. */
  asked?: string | null;
  /** The setting that names this role's model: the inbox's, the tender's, a lander topic's orchestrator's. */
  configured?: string | null;
  /** The model the session last ran on, and its provider. */
  recorded?: { provider: AgentCli; model?: string | null } | null;
  /** The machine's `agents` entry for the role. */
  machine?: { cli: AgentCli; model?: string } | null;
};

/** The model wanted of each provider; one left out: the account's own default there. */
export type WantedModels = Partial<Record<AgentCli, string>>;

const roleOf = (name: string): Role => {
  if (!Object.hasOwn(ROLES, name)) throw new Error(`agent roles: no role or kind "${name}"`);
  return ROLES[name as RoleName];
};

/** What each source answers for PROVIDER under RULE; undefined or empty: nothing, so the next is asked. */
const ANSWERS: Record<
  Source,
  (facts: RoleFacts, rule: ModelRule, provider: string) => string | null | undefined
> = {
  machine: (f, _rule, provider) => (f.machine?.cli === provider ? f.machine.model : undefined),
  asked: (f) => f.asked,
  flags: (f, rule) => {
    const flag = f.flags?.find((name) => Object.hasOwn(rule.flags ?? {}, name));
    return flag === undefined ? undefined : rule.flags?.[flag];
  },
  configured: (f) => f.configured,
  lander: (f, rule) =>
    f.flags?.some((flag) => /^lander\b/.test(flag)) ? f.configured || rule.usual : undefined,
  recorded: (f, _rule, provider) => (f.recorded?.provider === provider ? f.recorded.model : undefined),
};

/** What ROLE (a role or a session kind) gets, given FACTS. Throws on a role the table lacks. */
export function describe(role: string, facts: RoleFacts): { model: WantedModels } {
  const model: WantedModels = {};
  for (const [provider, rules] of Object.entries(roleOf(role).models)) {
    const rule = rules[facts.when] ?? rules.otherwise;
    if (!rule) continue;
    let wanted = rule.usual;
    for (const source of rule.from ?? []) {
      const answer = ANSWERS[source](facts, rule, provider);
      if (!answer) continue;
      wanted = answer;
      break;
    }
    if (wanted) model[provider as AgentCli] = wanted;
  }
  return { model };
}

/** Whether FLAGS put any role on another model than its usual one. */
export const flagsChangeModel = (flags: readonly string[]): boolean =>
  Object.values(ROLES as Record<string, Role>).some((role) =>
    Object.values(role.models).some((rules) =>
      Object.values(rules).some((rule) => flags.some((flag) => Object.hasOwn(rule.flags ?? {}, flag))),
    ),
  );
