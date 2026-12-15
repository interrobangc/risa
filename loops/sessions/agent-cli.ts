// The agent adapter: the only code that names `codex` or builds a one-shot `claude -p`
// line. Which CLI and model a role runs on is the machine config's `agents` key
// (config/machine.ts); a role it doesn't name runs on Claude as it did before.
//
// CLI: node agent-cli.ts cli <role>   prints the role's CLI (`claude` or `codex`), for
//                                     the prompt scripts; exit 2 on a bad role or file
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { OUTBOX } from "../asks/outbox.ts";
import { codexHooks } from "./codex-hooks.ts";
import { CLAUDE, CODEX, claudeBin, roleOfKind } from "../config/host.ts";
import {
  AGENT_ROLES,
  MACHINE_DIR,
  MachineConfigError,
  headlessKinds,
  loadMachineConfig,
  permissionModeOf,
  type AgentCli,
  type AgentRole,
  type Machine,
} from "../config/machine.ts";

export { AGENT_ROLES };

/** The hook a one-shot Codex run's hooks run by default: the context watch, its kill guard and heartbeat. */
export const DEFAULT_HOOK = join(dirname(fileURLToPath(import.meta.url)), "context.ts");

/** The CLI and model ROLE runs on: Claude, with no model, when MACHINE names none. */
export function agentFor(
  role: string,
  machine: Machine | null | undefined,
): { cli: AgentCli; model?: string } {
  const entry = machine?.agents?.[role as AgentRole];
  if (!entry) return { cli: CLAUDE };
  return { cli: entry.cli, ...(entry.model ? { model: entry.model } : {}) };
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

/** The kinds a Codex role runs headless (a Codex session has no tab). */
const CODEX_HEADLESS = ["slice", "prd", "plan"];

/** The session kinds that run headless on MACHINE: its `headless` list, plus each of `slice`, `prd` and `plan` whose role runs on Codex. */
export function headlessHere(machine: Machine | null | undefined): string[] {
  const kinds: string[] = [...headlessKinds(machine as Machine)];
  for (const kind of CODEX_HEADLESS)
    if (agentFor(agentRoleOfKind(kind), machine).cli === CODEX) kinds.push(kind);
  return [...new Set(kinds)];
}

/** What goes before a Codex prompt: the Claude tools the role prompts name, and their stand-ins. */
export const codexPreface = () =>
  [
    "You are running on the Codex CLI, not Claude Code. The prompt below may name Claude tools you don't have:",
    "- AskUserQuestion, PushNotification, SendMessage and the Agent tool are not available.",
    "- Put a question to the user with `risa ask`.",
    "- Send a message to another session with `risa message`.",
    "- Where the prompt asks for a subagent, do its work yourself, in place.",
    "- Background runs (`run_in_background`) and Monitor are not available: a command the prompt runs in the background runs in the foreground, and its wait is that run.",
    "- Your run ends with your turn: put a question for your orchestrator with `risa message` and go on, never by ending your turn.",
  ].join("\n");

/**
 * The one folder under Risa's home a workspace-write Codex run may write: the outbox `risa ask`
 * and `risa message` send through. The rest of the home (the installed releases, the machine
 * config and key) stays outside the sandbox: code there runs outside it later.
 */
export const outboxFolder = (env: Record<string, string | undefined> = process.env) =>
  join(env.HOME || homedir(), MACHINE_DIR, OUTBOX);

/**
 * The argv of a one-shot run of PROMPT that leaves its final message in LASTMESSAGE.
 * Codex writes that file itself; for Claude the caller sends stdout to it. A Codex run
 * also gets Risa's hooks (codex-hooks.ts), through its arguments: no file is written.
 */
export function oneShot({
  cli,
  model,
  prompt,
  cwd,
  sandbox,
  lastMessage,
  writable = [],
  env = process.env,
  machine,
  hook = DEFAULT_HOOK,
}: {
  cli: AgentCli;
  model?: string;
  prompt: string;
  cwd: string;
  sandbox: "read-only" | "workspace-write";
  lastMessage: string;
  /** Folders a workspace-write Codex run may write beside CWD and the outbox under Risa's home; unused otherwise. */
  writable?: string[];
  env?: Record<string, string | undefined>;
  /** The machine config (default: loadMachineConfig's), for Claude's permission mode. */
  machine?: Machine | null;
  /** The hook script a Codex run's hooks run (default: context.ts); unused for Claude. */
  hook?: string;
}): string[] {
  if (cli === CLAUDE) {
    const mode = permissionModeOf(machine === undefined ? loadMachineConfig({ env }) : machine);
    return [claudeBin(env), "-p", ...(model ? ["--model", model] : []), "--permission-mode", mode, prompt];
  }
  if (!model) throw new Error("oneShot: a codex run needs a model");
  // A workspace-write run reaches the hub and writes the outbox under Risa's home (`risa ask`, `risa message`).
  const writes =
    sandbox === "workspace-write"
      ? [
          "-c",
          "sandbox_workspace_write.network_access=true",
          ...[outboxFolder(env), ...writable].flatMap((dir) => ["--add-dir", dir]),
        ]
      : [];
  const hooks = codexHooks({ hook });
  return [
    CODEX,
    "exec",
    "-m",
    model,
    "--sandbox",
    sandbox,
    "-C",
    cwd,
    "--skip-git-repo-check",
    "--output-last-message",
    lastMessage,
    ...writes,
    ...hooks.args,
    `${codexPreface()}\n\n${prompt}`,
  ];
}

/**
 * The argv of a long headless Codex run of PROMPT in CWD (headless.ts's Codex launch): the
 * workspace-write sandbox with network, the outbox under Risa's home and WRITABLE beside CWD,
 * Risa's hooks running HOOK and STOP's commands at its Stop (codex-hooks.ts), and `--json`,
 * whose first event names the session's id.
 */
export function longRun({
  model,
  prompt,
  cwd,
  writable = [],
  hook,
  stop = [],
  env = process.env,
}: {
  /** The model; "" leaves Codex its own default (RISA-4044). */
  model: string;
  prompt: string;
  cwd: string;
  /** Folders the run may write beside CWD and the outbox. */
  writable?: string[];
  /** The hook script the hooks run (a slice's slice-context.ts). */
  hook: string;
  /** Commands Codex's Stop hook runs too (a slice's hand-off writer). */
  stop?: string[];
  env?: Record<string, string | undefined>;
}): string[] {
  return [
    CODEX,
    "exec",
    ...(model ? ["-m", model] : []),
    "--sandbox",
    "workspace-write",
    "-C",
    cwd,
    "--skip-git-repo-check",
    "--json",
    "-c",
    "sandbox_workspace_write.network_access=true",
    ...[outboxFolder(env), ...writable].flatMap((dir) => ["--add-dir", dir]),
    ...codexHooks({ hook, stop }).args,
    `${codexPreface()}\n\n${prompt}`,
  ];
}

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
