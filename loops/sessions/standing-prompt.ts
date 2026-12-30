// The standing roles' prompts (RISA-4803): `risa prompt`'s words for them read, each kind's facts
// gathered, and the text asked of agent roles, which gathers nothing. A read that a prompt can do
// without (the peers, the fleet, the memory notice, a hotfix's record) leaves out its line; one it
// can't (a brief, the inbox store's projects) refuses.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { configIn, storeNameOf } from "../config/config.ts";
import { shWord } from "../config/host.ts";
import { GUIDE_SECTION } from "../config/names.ts";
import { nameOf, prompt } from "../roles/door.ts";
import type { Prompt, PromptFacts } from "../roles/door.ts";
import { leadNotes } from "./area-leads.ts";
import { PromptRefusal } from "./prompt-kinds.ts";
import type { StandingKind } from "./prompt-kinds.ts";
import { commonFacts, gathering, outputOf, personaFor, waitsFor } from "./prompt-facts.ts";
import type { Env, Gathering } from "./prompt-facts.ts";
import { defaultDir, readRecord } from "./record.ts";
import { userFacing } from "./captain.ts";
import { hasHub } from "./hand-over.ts";

/** This tool's install: the folder above loops/. A test that runs a copy of loops/ alone names the one it copied. */
const toolDir = (env: Env) =>
  env.RISA_TOOL_DIR || fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");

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

/**
 * What `--guide <task>` printed before those rules were skills (RISA-4692, RISA-5736), and what prints
 * them now: a session opened before that still asks for them.
 */
export const GUIDE_MOVED: Record<string, { doc: string; section?: string }> = {
  handoff: { doc: "handoff" },
  session: { doc: "sessions" },
  prd: { doc: "desk", section: "Write a PRD" },
  run: { doc: "desk", section: "What to run next" },
  issue: { doc: "desk", section: "A new issue" },
  directive: { doc: "desk", section: "A directive for a running topic" },
  memory: { doc: "desk", section: GUIDE_SECTION },
};

/** What a prompt says of other areas, handed in by its front (commands/prompt-front.ts). */
export type StandingGiven = {
  /** The running dispatcher's pid in MAIN; null: none runs. */
  dispatcherPid: (main: string) => string | null;
  /** The other projects a backlog session of MAIN can reach (RISA-984). */
  peers: (main: string, env: Env) => PromptFacts["backlog"]["peers"];
  /** The projects that share the backlog chat of the project ENV's config is (agent-roles-2). */
  sharing: (env: Env) => string[];
  /** The project whose backlog chat MAIN's shares; null: it has its own. */
  chat: (main: string, env: Env) => string | null;
};

/** The fleet's rule and this project's ranks, from the store's last fetched copy (RISA-794). */
const fleetLine = async ({ main, env }: Gathering) =>
  (await outputOf(
    "the fleet",
    fileURLToPath(new URL("../commands/fleet-front.ts", import.meta.url)),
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

/** ARGS without `--interactive`, and whether it was there. */
function marked(args: string[]): { interactive: boolean; rest: string[] } {
  const rest = args.filter((a) => a !== "--interactive");
  return { interactive: rest.length < args.length, rest };
}

async function backlogPrompt(all: string[], g: Gathering, given: StandingGiven): Promise<Prompt> {
  const { interactive, rest } = marked(all);
  // An extra backlog session's own name; the main one has none.
  const extra = rest[0] === "--name" ? named("backlog", rest[1]) : null;
  const args = extra === null ? rest : rest.slice(2);
  const [flag, value] = args;
  const common = commonFacts(g);
  if (interactive && extra === null) throw new PromptRefusal("backlog --interactive goes with --name <name>");
  if (flag === "--guide") {
    if (value !== undefined) {
      const moved = Object.hasOwn(GUIDE_MOVED, value) ? GUIDE_MOVED[value] : undefined;
      throw new PromptRefusal(
        moved
          ? `that guide is a skill now: run \`${common.commands.prd} doc ${moved.doc}\`${moved.section ? ` and follow its section _${moved.section}_` : ""}`
          : `backlog --guide takes nothing after it, not ${value}: each task's rules are in ${common.commands.prd} doc desk`,
      );
    }
    return prompt("backlog-guide", { ...common, dispatcher: given.dispatcherPid(g.main) });
  }
  if (args.length && flag !== "--brief" && flag !== "--no-brief")
    throw new PromptRefusal(
      "backlog takes only [--name <name> [--interactive]] and --brief <file> or --no-brief, or --guide",
    );
  const brief = flag === "--brief" ? { text: briefAt(value) } : flag === "--no-brief" ? "none" : null;
  const [fleet, memory] = await Promise.all([fleetLine(g), memoryLine(g)]);
  // The main one's persona is the admiral drawn at its start; an extra one's its name gives, when interactive.
  const wears = extra === null ? g.env.RISA_CAPTAIN : interactive ? nameOf("backlog", extra) : null;
  const sharing = given.sharing(g.env);
  return prompt("backlog", {
    ...common,
    brief,
    // One that shares this chat has no backlog session to be a peer.
    peers: given.peers(g.main, g.env).filter((p) => !sharing.includes(p.name)),
    sharing,
    fleetLine: fleet,
    memoryLine: memory,
    waits: waitsFor(extra === null ? "backlog" : nameOf("backlog", extra), g),
    persona: wears ? personaFor("backlog", wears, g) : null,
    extra,
    interactive: extra === null || interactive,
    hub: hasHub(g.env),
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
  return { store, command: `node ${shWord(script)}`, projects };
}

/** NAME's hotfix: who started it, null for the user, `agent` when nobody said, and the item it fixes. */
function hotfixRecord(name: string): { by: string | null; item: string | null } {
  try {
    const record = readRecord(defaultDir(), `hotfix-${name}`) as { by?: string; item?: string } | null;
    const by = record?.by || "agent";
    const users = userFacing({ name: `hotfix-${name}`, kind: "hotfix", by });
    return { by: users ? null : by, item: record?.item || null };
  } catch {
    // Not a name a record can have: nobody said who started it.
    return { by: "agent", item: null };
  }
}

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** A session's name, and what it takes after it. */
function named(kind: "researcher" | "lead" | "task" | "backlog", name: string | undefined): string {
  if (name && NAME.test(name)) return name;
  const usage = {
    task: "task <name> --brief <file>",
    lead: "lead <area> [--brief <file>]",
    researcher: "researcher <name> [--interactive] [--brief <file>]",
    backlog: "backlog --name <name> [--interactive]",
  }[kind];
  throw new PromptRefusal(`${usage}: the name is lowercase words and dashes`);
}

function researcherPrompt(all: string[], g: Gathering): Prompt {
  const { interactive, rest: args } = marked(all);
  const name = named("researcher", args[0]);
  if (args.length > 1 && (args[1] !== "--brief" || args.length !== 3))
    throw new PromptRefusal("researcher <name> takes only --interactive and --brief <file>");
  const brief = args.length > 1 ? briefAt(args[2]) : null;
  const persona = interactive ? personaFor("researcher", nameOf("researcher", name), g) : null;
  return prompt("researcher", { ...commonFacts(g), name, brief, persona, interactive, hub: hasHub(g.env) });
}

/** The lead of an area: its brief is a rotation's, as what it was asked for with is in its record. */
function leadPrompt(args: string[], g: Gathering, given: StandingGiven): Prompt {
  const area = named("lead", args[0]);
  if (args.length > 1 && (args[1] !== "--brief" || args.length !== 3))
    throw new PromptRefusal(
      "lead <area> takes only --brief <file>: it reaches the user through the backlog session, so it has no --interactive",
    );
  const project = storeNameOf(g.project.config);
  const { charter, record } = leadNotes(project, area);
  return prompt("lead", {
    ...commonFacts(g),
    area,
    brief: args.length > 1 ? briefAt(args[2]) : null,
    notes: { charter, standing: record },
    chat: given.chat(g.main, g.env) ?? project,
  });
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
  return prompt("hotfix", {
    ...commonFacts(g),
    name,
    by,
    item,
    fix: fix || null,
    persona,
    hub: hasHub(g.env),
  });
}

/** Refuses ARGS for a kind that takes none. */
const takesNone = (kind: string, args: string[]) => {
  if (args.length) throw new PromptRefusal(`${kind} takes no topic or options`);
};

/** KIND's prompt for the command's ARGS, in ENV as shared/lib.sh leaves it. */
export async function standingPrompt(
  kind: StandingKind,
  args: string[],
  env: Env,
  given: StandingGiven,
): Promise<Prompt> {
  const g = gathering(env);
  switch (kind) {
    case "backlog":
      return backlogPrompt(args, g, given);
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
      return prompt("coordinator", {
        ...commonFacts(g),
        waits: waitsFor("backlog", g),
        chat: given.chat(g.main, g.env),
      });
    case "tender":
      takesNone(kind, args);
      return prompt("tender", commonFacts(g));
    case "recover":
      return prompt("recover", {
        ...commonFacts(g),
        notBack: args.filter((_, i) => i > 0 && args[i - 1] === "--not-back"),
      });
    case "tidy":
      return prompt("tidy", commonFacts(g));
    case "researcher":
      return researcherPrompt(args, g);
    case "lead":
      return leadPrompt(args, g, given);
    case "task":
      return taskPrompt(args, g);
    case "hotfix":
      return hotfixPrompt(args, g);
  }
}
