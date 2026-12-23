// What every prompt takes (RISA-4803), gathered for agent roles, which reads nothing itself: the
// project's names from its config, which program runs the session and its skeptics, the live waits
// that will tell a session, and who a session is. A fact that can't be read leaves a prompt without
// its line, never without the prompt.
import { execFile } from "node:child_process";
import { MachineConfigError, loadMachineConfig } from "../config/machine.ts";
import type { Machine } from "../config/machine.ts";
import { loadConfig } from "../config/config.ts";
import { DEFAULT_FLAVOR, flavorOf, nameOf } from "../roles/door.ts";
import type { CommonFacts, PersonaFacts, Wait } from "../roles/door.ts";
import { readRecords } from "../jobs/door.ts";
import { told, toldOf } from "../messaging/door.ts";
import { can } from "../providers/door.ts";
import { AGENT_CLI_VAR, agentFor } from "./agent-cli.ts";
import { machinePersona } from "./captain.ts";

export type Env = Record<string, string | undefined>;

/** Words the command refuses, or a fact a prompt can't do without: one line, and no prompt. */
export class PromptRefusal extends Error {}

/** What a script printed, without its last newlines, and on stderr; FAILED: why it didn't end well, null when it did. */
type Ran = { out: string; err: string; failed: string | null };

/** SCRIPT run by this Node, its output kept. */
export const runScript = (script: string, args: string[], { env, cwd }: { env: Env; cwd?: string }) =>
  new Promise<Ran>((done) => {
    const options = { env: env as NodeJS.ProcessEnv, cwd, maxBuffer: 64 * 1024 * 1024 };
    execFile(process.execPath, [script, ...args], options, (error: Error | null, out: string, err: string) =>
      done({ out: out.replace(/\n+$/, ""), err, failed: error?.message ?? null }),
    );
  });

/**
 * Why a script failed, in one line of what it said on stderr: the error it threw, not the lines Node
 * puts round it, else its last line; "" when it said nothing.
 */
export function whyOf(err: string): string {
  const said = err.split("\n").map((l) => l.trim());
  const thrown = said.find((l) => /^(?:Uncaught )?[A-Za-z]*Error\b[^:]*:/.test(l));
  return thrown ?? said.filter((l) => l && !/^Node\.js v\d/.test(l)).at(-1) ?? "";
}

/** SCRIPT's output; null when it failed, which is said on stderr as WHAT. SAYS: all it says there is this command's too. */
export async function outputOf(
  what: string,
  script: string,
  args: string[],
  { says, ...at }: { env: Env; cwd?: string; says?: boolean },
): Promise<string | null> {
  const { out, err, failed } = await runScript(script, args, at);
  if (says) process.stderr.write(err);
  else if (failed !== null)
    console.error(`prompt: ${what} can't be read: ${whyOf(err) || failed.split("\n")[0]}`);
  return failed === null ? out : null;
}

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
    noAgentTool: !can(env[AGENT_CLI_VAR], "agents"),
    skepticRuns: !can(agentFor("skeptic", machine).cli, "agents"),
  };
}

/** The live waits that will tell SESSION (RISA-1708); none when they can't be read. */
export function waitsFor(session: string, { env }: Gathering): Wait[] {
  try {
    return told(readRecords({ env, cwd: process.cwd() }), session, nameOf).map((r) => {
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
