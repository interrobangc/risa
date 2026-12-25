// The prompts of the sessions that carry a whole topic (RISA-4803): `risa prompt`'s words for them
// read, their facts gathered from the topic's row, its plan files and the worktree it is run in, and
// the text asked of agent roles, which gathers nothing.
//
//   orchestrator <topic> [--auto] [--resume]   the builder's prompt instead for a builder topic
//     (RISA-4686), decided here, where every start, reopen and rotation of a topic's session renders
//   plan <topic> [--auto] [<id> …]             its planner's
//
// A read a prompt can do without (the row, the plan's home, the checklist) leaves out its part.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { isFixTopic, planChecklist, readRules } from "../review/door.ts";
import { backlogIds, configPath, loadConfig, planningStore, toolCmd } from "../config/config.ts";
import {
  cardIn,
  copyStatus,
  fixRules,
  planAnswer,
  planFile,
  planText,
  readCard,
  topicFlags,
} from "../planning/door.ts";
import { describe, prompt } from "../roles/door.ts";
import type { Prompt, PromptFacts } from "../roles/door.ts";
import "../config/config-or-exit.ts";
import { commonFacts, gathering, PromptRefusal, waitsFor } from "../sessions/door.ts";
import type { Env, Gathering } from "../sessions/door.ts";

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The top of the checkout the command runs in, else MAIN: a topic's plan files are read there. */
export function checkoutHere(main: string): string {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    // fallback: outside any repo, the project's main checkout
    return main;
  }
}

/** TOPIC's PRD in the checkout HERE, or null: a fix topic has none, and its plan is the whole spec. */
export function prdAt({ project }: Gathering, here: string, topic: string): string | null {
  const file = join(here, planFile(project.config, topic, "prd"));
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

/** The config the project's plans are kept by: the main checkout's own, wherever the command runs. */
export const planningConfig = ({ env, main }: Gathering) =>
  loadConfig({ path: configPath(env, main), env }).config;

/**
 * Whether TOPIC's plan files in HERE are the store's copies, a new topic's with none written yet too
 * (RISA-3821). One that can't be told is null, said on stderr.
 */
function storeTopic(g: Gathering, here: string, topic: string): boolean | null {
  if (planningStore(g.project.config) === null) return false;
  try {
    return (
      planAnswer(copyStatus(planningConfig(g), topic, here, { env: g.env }).lines.join("\n")) === "store"
    );
  } catch (e) {
    console.error(`prompt: where ${topic}'s plan is kept can't be read: ${said(e)}`);
    return null;
  }
}

/** The model a one-shot run of ROLE takes for the topic row's FLAGS. */
const reviewModel = (role: "review" | "skeptic", flags: string[]) =>
  describe(role, { when: "job", flags }).model.claude ?? "";

/** The card in PRD, word for word. */
function builderCard(prd: string | null, topic: string): PromptFacts["builder"]["card"] {
  const card = prd === null ? null : readCard(prd);
  if (card?.text) return { text: card.text };
  if (prd === null || cardIn(prd) === null) return null;
  console.error(`prompt: ${topic}'s card can't be read from its PRD; the prompt sends the builder to it`);
  return "unreadable";
}

/** What a topic's prompts need of another area, each asked only by the prompt that says it. */
export type TopicSources = {
  /** Whether this machine's lander holds TOPIC. */
  landerHolds: (topic: string, at: { env: Env; cwd: string }) => Promise<boolean>;
  /** The command that checks a plan, as a shell reads it. */
  planChecker: () => Promise<string>;
};

/**
 * TOPIC's PRD, or null with none: the copy in HERE, else, for a topic kept in the store, the store's own
 * (RISA-4700), stderr saying it isn't pulled. "unread": the store couldn't say, which is never "there is none".
 */
function prdOf(g: Gathering, here: string, topic: string, inStore: boolean | null): string | null | "unread" {
  const copy = prdAt(g, here, topic);
  if (copy !== null || inStore === false || isFixTopic(topic)) return copy;
  if (inStore === null) return "unread";
  try {
    const prd = planText(planningConfig(g), g.main, topic, "prd", { env: g.env });
    if (prd !== null)
      console.error(
        `prompt: ${topic}'s PRD isn't pulled into ${here}, so it is read from the store: ${toolCmd.prd} backlog plans pull ${topic}`,
      );
    return prd;
  } catch (e) {
    console.error(`prompt: ${topic}'s PRD can't be read from the store: ${said(e)}`);
    return "unread";
  }
}

async function topicSession(
  topic: string,
  args: string[],
  g: Gathering,
  { landerHolds }: TopicSources,
): Promise<Prompt> {
  const other = args.find((a) => a !== "--auto" && a !== "--resume");
  if (other !== undefined) throw new PromptRefusal(`orchestrator takes --auto and --resume, not ${other}`);
  const { env, main } = g;
  const here = checkoutHere(main);
  const { flags, builder } = topicFlags(topic, main, { env });
  const inStore = storeTopic(g, here, topic);
  const read = prdOf(g, here, topic, inStore);
  const prd = read === "unread" ? null : read;
  const facts = {
    ...commonFacts(g),
    topic,
    hasPrd: read !== null,
    storeTopic: inStore === true,
    fixes: isFixTopic(topic),
    auto: args.includes("--auto"),
    resume: args.includes("--resume"),
    waits: waitsFor(`prd-${topic}`, g),
  };
  if (builder)
    return prompt("builder", { ...facts, card: read === "unread" ? "unreadable" : builderCard(prd, topic) });
  // Code runs a lander topic's waves: its row says so, or this machine
  // holds its marker while the row doesn't, or can't be read.
  const marked = await landerHolds(topic, { env, cwd: main });
  return prompt("orchestrator", {
    ...facts,
    // As Claude Code names a session: lowercased, each other character a dash.
    backlogSession: basename(main)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "-"),
    waves: flags.includes("lander") ? "lander" : marked ? "held" : "itself",
    // A row that can't be read counts as no fix topic's, as land's code gate takes it.
    standing: flags.includes("standing"),
    reviewModel: reviewModel("review", flags),
  });
}

/** What the plan's review judges by, before the planner writes (RISA-1661); null: its docs can't be read. */
function checklist({ env, project }: Gathering, builder: boolean): string | null {
  const { config, root } = project;
  if (!config.paths.preferences) return null;
  try {
    readRules(root, fixRules, config, { env });
    return planChecklist(builder);
  } catch (e) {
    // fallback: any fault, an unreachable store's too, costs the checklist alone, never the planner's session.
    console.error(`prompt: the plan's checklist is left out: ${said(e)}`);
    return null;
  }
}

async function planner(
  topic: string,
  args: string[],
  g: Gathering,
  { planChecker }: TopicSources,
): Promise<Prompt> {
  const ids = backlogIds(g.project.config);
  const own = [ids.prefix, ids.formerPrefix].filter((p): p is string => p !== null);
  const items = args.flatMap((a) => {
    if (a === "--auto") return [];
    if (!own.some((p) => a.startsWith(p) && /^\d/.test(a.slice(p.length))))
      throw new PromptRefusal(`plan takes --auto and ${ids.prefix}<n> ids, not ${a}`);
    return [ids.normalize(a)];
  });
  const { env, main } = g;
  const { flags, builder } = topicFlags(topic, main, { env });
  return prompt("plan", {
    ...commonFacts(g),
    topic,
    storeTopic: storeTopic(g, checkoutHere(main), topic) === true,
    auto: args.includes("--auto"),
    builder,
    fixes: isFixTopic(topic),
    items,
    reviewModel: reviewModel("skeptic", flags),
    checkPlan: await planChecker(),
    checklist: checklist(g, builder),
    waits: waitsFor(`plan-${topic}`, g),
  });
}

/** The prompt of KIND for the command's ARGS after it, in ENV as shared/lib.sh leaves it. */
export async function topicPrompt(
  kind: "orchestrator" | "plan",
  [topic, ...args]: string[],
  env: Env,
  sources: TopicSources,
): Promise<Prompt> {
  if (!topic) throw new PromptRefusal(`${kind} <topic>`);
  const g = gathering(env);
  return kind === "plan" ? planner(topic, args, g, sources) : topicSession(topic, args, g, sources);
}
