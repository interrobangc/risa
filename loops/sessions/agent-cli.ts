// Which program, model and effort a role runs on: the machine config's `agents` key
// (config/machine.ts); a role it doesn't name runs on Claude. And what a caller hands every
// program it starts: the hook script, Risa's own folders, and what ending a turn means. The
// programs themselves are behind loops/providers/door.ts.
//
// CLI: node agent-cli.ts cli <role>   prints the role's CLI (`claude` or `codex`), for
//                                     the prompt scripts; exit 2 on a bad role or file
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { OUTBOX } from "../asks/outbox.ts";
import { CLAUDE, CODEX, roleOfKind } from "../config/host.ts";
import {
  AGENT_ROLES,
  MACHINE_DIR,
  MachineConfigError,
  headlessKinds,
  loadMachineConfig,
  type AgentCli,
  type AgentRole,
  type CodexEffort,
  type Machine,
} from "../config/machine.ts";

export { AGENT_ROLES };

/** The hook script a one-shot run's hooks run: the context watch, its kill guard and heartbeat. */
export const DEFAULT_HOOK = join(dirname(fileURLToPath(import.meta.url)), "context.ts");

/** The CLI, model and Codex reasoning effort ROLE runs on: Claude, with neither, when MACHINE names none. */
export function agentFor(
  role: string,
  machine: Machine | null | undefined,
): { cli: AgentCli; model?: string; effort?: CodexEffort } {
  const entry = machine?.agents?.[role as AgentRole];
  if (!entry) return { cli: CLAUDE };
  return {
    cli: entry.cli,
    ...(entry.model ? { model: entry.model } : {}),
    ...(entry.effort ? { effort: entry.effort } : {}),
  };
}

/**
 * The agent role a session of KIND runs as: host.ts's roleOfKind, but for a topic planner
 * (`plan`), whose role here is `topic-planner`: `planner` names the one-shot planner job.
 */
export const agentRoleOfKind = (kind: string): string => {
  const role = roleOfKind(kind);
  return role === "planner" ? "topic-planner" : role;
};

/**
 * The model a session of KIND starts on when it runs on Codex: its role's `agents` entry's
 * on MACHINE (default this machine's config), else FALLBACK (a Codex record's own model, when
 * the machine no longer names Codex for it).
 */
export const codexModelOfKind = (
  kind: string,
  machine: Machine | null = loadMachineConfig(),
  fallback?: string,
): string | undefined => {
  const agent = agentFor(agentRoleOfKind(kind), machine);
  return (agent.cli === CODEX ? agent.model : undefined) ?? fallback;
};

/** The session kinds that run headless on MACHINE: every kind (the `headless` list is ignored). */
export function headlessHere(machine: Machine | null | undefined): string[] {
  return headlessKinds(machine);
}

/** The never-end-your-turn line: a one-shot run (`codex exec`) ends with its turn. */
export const ONE_SHOT_TURN_LINE =
  "- Your run ends with your turn: put a question for your orchestrator with `risa message` and go on, never by ending your turn.";

/** The long-run line: a session's driver (codex-driver.ts) wakes its idle thread on new mail or its timer. */
export const LONG_RUN_TURN_LINE =
  "- Ending your turn is how you wait: your session sleeps until a message arrives for you (read it with `risa messages`) or a timer wakes you to carry on. Put a question for your orchestrator with `risa message`, go on with what doesn't need its answer, and end your turn when you have nothing left to do but wait.";

/**
 * The outbox under Risa's home, the folder `risa ask` and `risa message` send through: one of
 * homeFolders. The rest of the home (the installed releases, the machine config and key) stays
 * outside the sandbox: code there runs outside it later.
 */
export const outboxFolder = (env: Record<string, string | undefined> = process.env) =>
  join(env.HOME || homedir(), MACHINE_DIR, OUTBOX);

/**
 * The folders under Risa's home a workspace-write Codex run may write (RISA-4381): the outbox,
 * the inbox-store clones `risa message`, `risa report` and the backlog commands write
 * (inbox-store-write.ts storeRoot, not imported: its graph has a top-level await), and the
 * test-worker registry `risa check` claims from (load-gate.ts workersDir: RISA_WORKERS_DIR, else
 * the home's `workers`; os.homedir() there reads the run's HOME, as ENV's here). The installed releases and the
 * machine config and key stay outside the sandbox, as outboxFolder says.
 */
export const homeFolders = (env: Record<string, string | undefined> = process.env): string[] => [
  outboxFolder(env),
  resolve(env.RISA_INBOX_STORE || join(env.HOME || homedir(), MACHINE_DIR, "inbox-store")),
  env.RISA_WORKERS_DIR || join(env.HOME || homedir(), MACHINE_DIR, "workers"),
];

if (isMain(import.meta.url)) {
  const [verb, role] = process.argv.slice(2);
  if (verb !== "cli" || !(AGENT_ROLES as readonly string[]).includes(role ?? "")) {
    console.error(`usage: agent-cli.ts cli <${AGENT_ROLES.join("|")}>`);
    process.exit(2);
  }
  try {
    console.log(agentFor(role!, loadMachineConfig()).cli);
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    console.error(`machine config: ${e.problems.join("; ")}`);
    process.exit(2);
  }
}
