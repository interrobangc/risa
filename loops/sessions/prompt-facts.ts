// What every prompt takes (RISA-4803), gathered for agent roles, which reads nothing itself: the
// project's names from its config, which program runs the session and its skeptics, the live waits
// that will tell a session, and who a session is. A fact that can't be read leaves a prompt without
// its line, never without the prompt.
import { MachineConfigError, loadMachineConfig } from "../config/machine.ts";
import type { Machine } from "../config/machine.ts";
import { loadConfig } from "../config/config.ts";
import { CLAUDE, CODEX } from "../config/host.ts";
import { DEFAULT_FLAVOR, flavorOf } from "../roles/door.ts";
import type { CommonFacts, PersonaFacts, Wait } from "../roles/door.ts";
import { readRecords } from "../jobs/door.ts";
import { told, toldOf } from "../asks/wait-rules.ts";
import { agentFor } from "./agent-cli.ts";
import { machinePersona } from "./captain.ts";

export type Env = Record<string, string | undefined>;

/** The project a prompt is for: its config, where its paths start, and the config's file. */
export type Project = { config: Record<string, any>; root: string; path: string };

/** What the gatherers of one prompt share: the project, its main checkout, and the machine's config. */
export type Gathering = { env: Env; project: Project; main: string; machine: Machine | null };

/** The machine's config; one that doesn't load is said on stderr, and reads as none. */
function machineHere(env: Env): Machine | null {
  try {
    return loadMachineConfig({ env });
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    console.error(`machine config: ${e.problems.join("; ")}`);
    return null;
  }
}

/** ENV: the shell's, where shared/lib.sh has found the project (RISA_MAIN, RISA_CONFIG). */
export function gathering(env: Env): Gathering {
  const main = env.RISA_MAIN;
  if (!main) throw new Error("no main checkout (RISA_MAIN): loops/prompt.sh finds it");
  return { env, project: loadConfig({ env }), main, machine: machineHere(env) };
}

/** The facts every kind takes. */
export function commonFacts({ env, project, main, machine }: Gathering): CommonFacts {
  const { config, root } = project;
  const { commands, paths, branches } = config;
  return {
    commands: {
      prd: config.tool.prd,
      backlog: config.tool.backlog,
      check: commands.check,
      toolingTests: commands.toolingTests ?? commands.check,
      log: commands.log ?? "git log",
      docBudget: commands.docBudget,
      format: commands.format,
    },
    paths: {
      agentsDoc: paths.agentsDoc,
      plans: paths.plans,
      docs: paths.docs,
      inbox: paths.inbox,
      preferences: paths.preferences,
    },
    prefixes: { id: `${config.backlog.idPrefix}-`, ...branches.prefixes },
    project: config.name,
    trunk: env.TRUNK || branches.trunk,
    main,
    loopsDir: `${main}/.loops`,
    roleDocs: { config, root },
    prefsInStore: config.inbox?.planning === true,
    noAgentTool: env.RISA_AGENT_CLI === CODEX,
    skepticRuns: agentFor("skeptic", machine).cli !== CLAUDE,
  };
}

/** The live waits that will tell SESSION (RISA-1708); none when they can't be read. */
export function waitsFor(session: string, { env }: Gathering): Wait[] {
  try {
    return told(readRecords({ env, cwd: process.cwd() }), session).map((r) => {
      const { note } = toldOf(r);
      return { id: r.id, condition: r.watch?.condition ?? "", ...(note ? { note } : {}) };
    });
  } catch (e) {
    console.error(`prompt: the live waits can't be read: ${e instanceof Error ? e.message : String(e)}`);
    return [];
  }
}

/** Who the ROLE session NAME is on this machine, past the names other live sessions wear; null: it can't be told. */
export function personaFor(role: string, name: string, { machine }: Gathering): PersonaFacts | null {
  try {
    const flavor = machine ? flavorOf(machine) : DEFAULT_FLAVOR;
    return { persona: machinePersona(role, name, flavor, { machine }), flavor };
  } catch (e) {
    console.error(`prompt: ${name}'s persona can't be told: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}
