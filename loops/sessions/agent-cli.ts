// The agent adapter: the only code that names `codex` or builds a one-shot `claude -p`
// line. Which CLI and model a role runs on is the machine config's `agents` key
// (config/machine.ts); a role it doesn't name runs on Claude as it did before.
//
// CLI: node agent-cli.ts cli <role>   prints the role's CLI (`claude` or `codex`), for
//                                     the prompt scripts; exit 2 on a bad role or file
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { OUTBOX } from "../asks/outbox.ts";
import { skepticAgents } from "../asks/skeptic-agents.ts";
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
  type CodexEffort,
  type Machine,
} from "../config/machine.ts";

export { AGENT_ROLES };
export type { CodexEffort };

/** The hook a one-shot Codex run's hooks run by default: the context watch, its kill guard and heartbeat. */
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

/** The reasoning effort of a Codex run whose role names none (the user's pick, RISA-4428). */
export const DEFAULT_EFFORT: CodexEffort = "medium";

/**
 * The arguments that set a Codex run's reasoning effort: every Codex run Risa starts passes them, since
 * the CLI's own default may be none. Both `codex exec` and `codex app-server` take them after the subcommand.
 */
export const effortArgs = (effort: CodexEffort = DEFAULT_EFFORT): string[] => [
  "-c",
  `model_reasoning_effort=${effort}`,
];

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
 * What goes before a Codex prompt: the Claude tools the role prompts name, and their stand-ins. RUN is its shape: a
 * `long` run (a session on its driver) waits by ending its turn; a `one-shot` run (`codex exec`: skeptic, review,
 * one-shot planner) ends with it.
 */
export const codexPreface = (run: "long" | "one-shot") =>
  [
    "You are running on the Codex CLI, not Claude Code. The prompt below may name Claude tools you don't have:",
    "- AskUserQuestion, PushNotification, SendMessage and the Agent tool are not available.",
    "- Put a question to the user with `risa ask`.",
    "- Send a message to another session with `risa message`.",
    "- Where the prompt asks for a subagent, do its work yourself, in place.",
    "- Background runs (`run_in_background`) and Monitor are not available: a command the prompt runs in the background runs in the foreground, and its wait is that run.",
    run === "long" ? LONG_RUN_TURN_LINE : ONE_SHOT_TURN_LINE,
  ].join("\n");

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

/**
 * The git folder of the worktree CWD is in, when its `.git` is a pointer file (`gitdir: <path>`),
 * else null (a main checkout, or no checkout). Codex's workspace-write sandbox makes a writable
 * root's pointed-to gitdir read-only, even under a writable `.git` (RISA-4381): only the gitdir
 * named as a root of its own takes commits, so a run in a worktree lists it.
 */
export function worktreeGitdir(cwd: string): string | null {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const dotGit = join(dir, ".git");
    if (existsSync(dotGit)) {
      if (!statSync(dotGit).isFile()) return null;
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8"));
      return m ? resolve(dir, m[1] as string) : null;
    }
    if (dirname(dir) === dir) return null;
  }
}

/**
 * The argv of a one-shot run of PROMPT that leaves its final message in LASTMESSAGE.
 * Codex writes that file itself; for Claude the caller sends stdout to it. A Codex run
 * also gets Risa's hooks (codex-hooks.ts), through its arguments: no file is written.
 */
export function oneShot({
  cli,
  model,
  effort,
  agent,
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
  /** A Codex run's reasoning effort (default: DEFAULT_EFFORT); unused for Claude. */
  effort?: CodexEffort;
  /** The skeptic agent (skeptic-agents.ts) a Claude run is, with that agent's tools and no others; unused for Codex, whose SANDBOX holds it. */
  agent?: string;
  prompt: string;
  cwd: string;
  sandbox: "read-only" | "workspace-write";
  lastMessage: string;
  /** Folders a workspace-write Codex run may write beside CWD and Risa's home folders (homeFolders); unused otherwise. */
  writable?: string[];
  env?: Record<string, string | undefined>;
  /** The machine config (default: loadMachineConfig's), for Claude's permission mode. */
  machine?: Machine | null;
  /** The hook script a Codex run's hooks run (default: context.ts); unused for Claude. */
  hook?: string;
}): string[] {
  if (cli === CLAUDE) {
    const mode = permissionModeOf(machine === undefined ? loadMachineConfig({ env }) : machine);
    const as = agent ? ["--agents", JSON.stringify(skepticAgents()), "--agent", agent] : [];
    return [
      claudeBin(env),
      "-p",
      ...(model ? ["--model", model] : []),
      ...as,
      "--permission-mode",
      mode,
      prompt,
    ];
  }
  if (!model) throw new Error("oneShot: a codex run needs a model");
  // A workspace-write run reaches the hub and writes Risa's home folders (homeFolders: `risa ask`, `risa message`, `risa check`),
  // In a worktree whose gitdir is under a WRITABLE folder (a planner's main `.git`; never a review's), that gitdir as a
  // root of its own, which Codex protects otherwise: a planner's commits, plans save's base, its own rm (RISA-4373, RISA-4378).
  const own = sandbox === "workspace-write" ? worktreeGitdir(cwd) : null;
  const gitdir = own && writable.some((dir) => own.startsWith(`${resolve(dir)}/`)) ? own : null;
  const writes =
    sandbox === "workspace-write"
      ? [
          "-c",
          "sandbox_workspace_write.network_access=true",
          ...[...homeFolders(env), ...writable, ...(gitdir ? [gitdir] : [])].flatMap((dir) => [
            "--add-dir",
            dir,
          ]),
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
    ...effortArgs(effort),
    ...hooks.args,
    `${codexPreface("one-shot")}\n\n${prompt}`,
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
