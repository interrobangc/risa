// The standing roles' prompts (RISA-4803): `risa prompt`'s words for them read, each kind's facts
// gathered, and the text asked of agent roles, which gathers nothing. A read that a prompt can do
// without (the peers, the fleet, the memory notice, a hotfix's record) leaves out its line; one it
// can't (a brief, the inbox store's projects) refuses.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { configIn } from "../config/config.ts";
import { sh } from "../dispatch/base.ts";
import { peersOf } from "../fleet/peers.ts";
import { GUIDE_TASKS, prompt } from "../roles/door.ts";
import type { Prompt, PromptFacts } from "../roles/door.ts";
import { commonFacts, gathering, personaFor, waitsFor } from "./prompt-facts.ts";
import type { Env, Gathering } from "./prompt-facts.ts";
import { defaultDir, readRecord } from "./sessions.ts";

/** The kinds whose prompts are gathered here. */
export const STANDING_KINDS = [
  "backlog",
  "inbox",
  "recover",
  "tidy",
  "tender",
  "coordinator",
  "researcher",
  "task",
  "hotfix",
] as const;
export type StandingKind = (typeof STANDING_KINDS)[number];

/** Words the command refuses, or a fact a prompt can't do without: one line, and no prompt. */
export class PromptRefusal extends Error {}

/** This tool's install: the folder above loops/. A test that runs a copy of loops/ alone names the one it copied. */
const toolDir = (env: Env) =>
  env.RISA_TOOL_DIR || fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");

/**
 * SCRIPT's output without its last newlines; null when it failed, which is said on stderr as WHAT.
 * SAYS: all the script says there is this command's too.
 */
const outputOf = (
  what: string,
  script: string,
  args: string[],
  { env, cwd, says }: { env: Env; cwd?: string; says?: boolean },
) =>
  new Promise<string | null>((done) => {
    const options = { env: env as NodeJS.ProcessEnv, cwd, maxBuffer: 64 * 1024 * 1024 };
    execFile(
      process.execPath,
      [script, ...args],
      options,
      (error: Error | null, stdout: string, stderr: string) => {
        if (says) process.stderr.write(stderr);
        else if (error) {
          const why = stderr.trim().split("\n").at(-1) || error.message.split("\n")[0];
          console.error(`prompt: ${what} can't be read: ${why}`);
        }
        done(error ? null : stdout.replace(/\n+$/, ""));
      },
    );
  });

/** The brief at FILE, without its last newlines. */
function briefAt(file: string | undefined): string {
  if (!file) throw new PromptRefusal("--brief <file>");
  let text: string;
  try {
    text = readFileSync(file, "utf8").replace(/\n+$/, "");
  } catch (e) {
    throw new PromptRefusal(`can't read the brief ${file} (${e instanceof Error ? e.message : String(e)})`);
  }
  if (!text.trim()) throw new PromptRefusal(`the brief ${file} is empty`);
  return text;
}

/** The running dispatcher's pid (its lock); null: none runs. */
function dispatcherPid({ main }: Gathering): string | null {
  try {
    const pid = readFileSync(join(main, ".loops", ".dispatch.lock"), "utf8").trim();
    if (!/^\d+$/.test(pid)) return null;
    process.kill(Number(pid), 0);
    return pid;
  } catch {
    // fallback: no lock, or one a dead dispatcher left, so none runs.
    return null;
  }
}

/** The other projects a backlog session can reach (RISA-984), and a line on stderr for one that can't be read whole. */
function peersHere({ main, env }: Gathering) {
  try {
    return peersOf(main, env);
  } catch (e) {
    console.error(`prompt: the peers can't be read: ${e instanceof Error ? e.message : String(e)}`);
    return [];
  }
}

/** The fleet's rule and this project's ranks, from the store's last fetched copy (RISA-794). */
const fleetLine = async ({ main, env }: Gathering) =>
  (await outputOf(
    "the fleet",
    fileURLToPath(new URL("../fleet/fleet.ts", import.meta.url)),
    ["prompt-lines", "--main", main],
    { env },
  )) ?? "";

/**
 * What is still to move from the project's Claude memory (RISA-1957), asked in the main checkout of
 * the install's `risa backlog`, told the project's config: from another checkout it would read its
 * own. With no inbox store there is nothing to ask (RISA-3624), and no process starts.
 */
async function memoryLine({ main, env, project }: Gathering): Promise<string> {
  let config = env.RISA_CONFIG ?? "";
  if (!config)
    try {
      config = configIn(main) ?? "";
    } catch {
      // fallback: two configs there, which the command says when it is run by hand.
    }
  const same = Boolean(env.RISA_CONFIG) || config === project.path;
  if (same && !project.config.inbox?.repo) return "";
  const script = join(toolDir(env), "loops/commands/backlog-front.ts");
  return (
    (await outputOf("the memory notice", script, ["memory", "notice"], {
      env: { ...env, RISA_CONFIG: config },
      cwd: main,
    })) ?? ""
  );
}

async function backlogPrompt(args: string[], g: Gathering): Promise<Prompt> {
  const [flag, value] = args;
  const common = commonFacts(g);
  if (flag === "--guide") {
    const tasks = GUIDE_TASKS.join(" ");
    if (args.length > 2) throw new PromptRefusal(`backlog --guide takes at most one task (${tasks})`);
    // Two guides became skills (RISA-4692): a session opened before that still asks for them.
    const skill = value === "handoff" ? "handoff" : value === "session" ? "sessions" : null;
    if (skill)
      throw new PromptRefusal(
        `that guide is now the ${skill} skill: run ${common.commands.prd} doc ${skill}`,
      );
    const task = GUIDE_TASKS.find((t) => t === value) ?? null;
    if (value && !task) throw new PromptRefusal(`backlog --guide takes one of ${tasks}, not ${value}`);
    return prompt("backlog-guide", { ...common, task, dispatcher: dispatcherPid(g) });
  }
  if (args.length && flag !== "--brief" && flag !== "--no-brief")
    throw new PromptRefusal("backlog takes only --brief <file>, --no-brief or --guide [<task>]");
  const brief = flag === "--brief" ? { text: briefAt(value) } : flag === "--no-brief" ? "none" : null;
  const [fleet, memory] = await Promise.all([fleetLine(g), memoryLine(g)]);
  // Its persona is the admiral drawn at its start, not one its name gives.
  const admiral = g.env.RISA_CAPTAIN;
  return prompt("backlog", {
    ...common,
    brief,
    peers: peersHere(g),
    fleetLine: fleet,
    memoryLine: memory,
    waits: waitsFor("backlog", g),
    persona: admiral ? personaFor("backlog", admiral, g) : null,
  });
}

/** The tool's command as it runs on the main checkout from anywhere: a pnpm script through -C, any other after a cd. */
const inMain = (command: string, main: string) =>
  command.startsWith("pnpm ") ? `pnpm -s -C ${main} ${command.slice(5)}` : `cd ${main} && ${command}`;

async function inboxFacts(g: Gathering): Promise<PromptFacts["inbox"]["inbox"]> {
  const { env, main, project } = g;
  const store: string | undefined = project.config.inbox?.repo;
  if (!store) return { command: inMain(project.config.tool.backlog, main) };
  const script = join(toolDir(env), "backlog/inbox/inbox-store-cli.ts");
  const listed = await outputOf("the inbox store", script, ["projects"], { env, says: true });
  if (listed === null) throw new PromptRefusal("inbox couldn't list the inbox store's projects");
  const projects = listed.split("\n").flatMap((line) => {
    const [name, own, at] = line.split("\t");
    return name ? [{ project: name, name: own || null, main: at || null }] : [];
  });
  return { store, command: `node ${sh(script)}`, projects };
}

/** NAME's hotfix: who started it, null for the user or nobody said, and the item it fixes. */
function hotfixRecord(name: string): { by: string | null; item: string | null } {
  try {
    const record = readRecord(defaultDir(), `hotfix-${name}`) as { by?: string; item?: string } | null;
    const by = record?.by || null;
    return { by: by === "user" ? null : by, item: record?.item || null };
  } catch {
    // Not a name a record can have: nobody said who started it.
    return { by: null, item: null };
  }
}

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** A session's name, and what it takes after it. */
function named(kind: "researcher" | "task", name: string | undefined): string {
  if (name && NAME.test(name)) return name;
  const usage = kind === "task" ? "--brief <file>" : "[--brief <file>]";
  throw new PromptRefusal(`${kind} <name> ${usage}: the name is lowercase words and dashes`);
}

function researcherPrompt(args: string[], g: Gathering): Prompt {
  const name = named("researcher", args[0]);
  if (args.length > 1 && (args[1] !== "--brief" || args.length !== 3))
    throw new PromptRefusal("researcher <name> takes only --brief <file>");
  const brief = args.length > 1 ? briefAt(args[2]) : null;
  const persona = personaFor("researcher", `backlog-${name}`, g);
  return prompt("researcher", { ...commonFacts(g), name, brief, persona });
}

function taskPrompt(args: string[], g: Gathering): Prompt {
  const name = named("task", args[0]);
  if (args[1] !== "--brief" || args.length !== 3)
    throw new PromptRefusal(
      "task <name> --brief <file>: a task is its brief, so it takes one and nothing else",
    );
  return prompt("task", { ...commonFacts(g), name, brief: briefAt(args[2]) });
}

function hotfixPrompt([name, fix]: string[], g: Gathering): Prompt {
  if (!name) throw new PromptRefusal('hotfix <name> ["<the fix>"]');
  const { by, item } = hotfixRecord(name);
  // One an agent started talks to no user, so it wears no persona (RISA-1688).
  const persona = by === null ? personaFor("hotfix", `hotfix-${name}`, g) : null;
  return prompt("hotfix", { ...commonFacts(g), name, by, item, fix: fix || null, persona });
}

/** Refuses ARGS for a kind that takes none. */
const takesNone = (kind: string, args: string[]) => {
  if (args.length) throw new PromptRefusal(`${kind} takes no topic or options`);
};

/** KIND's prompt for the command's ARGS, in ENV as shared/lib.sh leaves it. */
export async function standingPrompt(kind: StandingKind, args: string[], env: Env): Promise<Prompt> {
  const g = gathering(env);
  switch (kind) {
    case "backlog":
      return backlogPrompt(args, g);
    case "inbox": {
      takesNone(kind, args);
      const common = commonFacts(g);
      return prompt("inbox", {
        ...common,
        mainPrd: inMain(common.commands.prd, g.main),
        inbox: await inboxFacts(g),
        persona: personaFor("inbox", "inbox", g),
      });
    }
    case "coordinator":
      takesNone(kind, args);
      return prompt("coordinator", { ...commonFacts(g), waits: waitsFor("backlog", g) });
    case "tender":
      takesNone(kind, args);
      return prompt("tender", commonFacts(g));
    case "recover":
      return prompt("recover", commonFacts(g));
    case "tidy":
      return prompt("tidy", commonFacts(g));
    case "researcher":
      return researcherPrompt(args, g);
    case "task":
      return taskPrompt(args, g);
    case "hotfix":
      return hotfixPrompt(args, g);
  }
}
