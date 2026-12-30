// What a caller hands every program it starts: the hook script, Risa's own folders, and what
// ending a turn means. Which program a start runs on is program-choice.ts's; the programs
// themselves are behind loops/providers/door.ts.
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { OUTBOX } from "../messaging/door.ts";
import { MACHINE_DIR, headlessKinds, type Machine } from "../config/machine.ts";
import { namesOf } from "../config/names.ts";
import { machineLeases } from "../shared/lease-root.ts";

/** The roles the machine config's `agents` may name (loops/roles/names.json). */
export const AGENT_ROLES = namesOf("agents");

/** The hook script a one-shot run's hooks run: the context watch, its kill guard and heartbeat. */
export const DEFAULT_HOOK = join(dirname(fileURLToPath(import.meta.url)), "context.ts");

/** The shell script a Codex run's hooks run through (context-link.sh), as Claude's settings name it. */
export const CONTEXT_LINK = fileURLToPath(new URL("./context-link.sh", import.meta.url));

/** The session kinds that run headless on MACHINE: every kind (the `headless` list is ignored). */
export function headlessHere(machine: Machine | null | undefined): string[] {
  return headlessKinds(machine);
}

/** The never-end-your-turn line: a one-shot run (`codex exec`) ends with its turn. */
export const ONE_SHOT_TURN_LINE =
  "- Your run ends with your turn: put a question for your orchestrator with `risa message` and go on, never by ending your turn.";

/** The long-run line: a session's driver wakes its idle thread on new mail (codex-companion.ts) or its timer. */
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
 * (private-store-write.ts storeRoot, not imported: its graph has a top-level await), and the
 * test-worker registry `risa check` claims from (worker-share.ts workersDir: RISA_WORKERS_DIR, else
 * the home's `workers`; os.homedir() there reads the run's HOME, as ENV's here), and the machine's
 * leases, which a check takes (shared/lease-root.ts). The installed releases and the
 * machine config and key stay outside the sandbox, as outboxFolder says.
 */
export const homeFolders = (env: Record<string, string | undefined> = process.env): string[] => [
  outboxFolder(env),
  resolve(env.RISA_INBOX_STORE || join(env.HOME || homedir(), MACHINE_DIR, "inbox-store")),
  env.RISA_WORKERS_DIR || join(env.HOME || homedir(), MACHINE_DIR, "workers"),
  ...[env.RISA_LEASE_ROOT || machineLeases(env)].flatMap((dir) => dir ?? []),
];

/** The variable that tells prompt.sh whose prompt it renders: its session's program, when not the default one. */
export const AGENT_CLI_VAR = "RISA_AGENT_CLI";
