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
import { CLAUDE, CODEX, claudeBin } from "../config/host.ts";
import {
  AGENT_ROLES,
  MACHINE_DIR,
  MachineConfigError,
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

/** What goes before a Codex prompt: the Claude tools the role prompts name, and their stand-ins. */
export const codexPreface = () =>
  [
    "You are running on the Codex CLI, not Claude Code. The prompt below may name Claude tools you don't have:",
    "- AskUserQuestion, PushNotification, SendMessage and the Agent tool are not available.",
    "- Put a question to the user with `risa ask`.",
    "- Send a message to another session with `risa message`.",
    "- Where the prompt asks for a subagent, do its work yourself, in place.",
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
 * also gets Risa's hooks (codex-hooks.ts): their file is written beside LASTMESSAGE
 * (`<lastMessage>.hooks.json`), so it goes with that file's folder.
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
  const hooks = codexHooks({ hook, file: `${lastMessage}.hooks.json` });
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
