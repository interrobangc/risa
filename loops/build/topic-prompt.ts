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
import { fileURLToPath } from "node:url";
import { readCard, sectionOf } from "../asks/card-section.ts";
import { planChecklist } from "../asks/skeptic-briefs.ts";
import { SkepticError, readRules } from "../asks/skeptics.ts";
import { backlogIds, configPath, loadConfig, planningStore } from "../config/config.ts";
import { sh } from "../dispatch/base.ts";
import { planAnswer, status } from "../planning/plan-copy.ts";
import { describe, prompt } from "../roles/door.ts";
import type { Prompt, PromptFacts } from "../roles/door.ts";
import { topicFlags } from "../sessions/builder-topic.ts";
import { PromptRefusal, commonFacts, gathering, waitsFor } from "../sessions/prompt-facts.ts";
import type { Env, Gathering } from "../sessions/prompt-facts.ts";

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
  const file = join(here, project.config.paths.plans, `${topic}-prd.md`);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

/** The config the project's plans are kept by: the main checkout's own, wherever the command runs. */
export const planningConfig = ({ env, main }: Gathering) =>
  loadConfig({ path: configPath(env, main), env }).config;

/**
 * Whether TOPIC's plan files in HERE are the store's copies, a new topic's with none written yet too
 * (RISA-3821). One that can't be told is said on stderr, and reads as the repo's.
 */
function storeTopic(g: Gathering, here: string, topic: string): boolean {
  if (planningStore(g.project.config) === null) return false;
  try {
    return planAnswer(status(planningConfig(g), topic, here, { env: g.env }).lines.join("\n")) === "store";
  } catch (e) {
    console.error(`prompt: where ${topic}'s plan is kept can't be read: ${said(e)}`);
    return false;
  }
}

/** The model a one-shot run of ROLE takes for the topic row's FLAGS. */
const reviewModel = (role: "review" | "skeptic", flags: string[]) =>
  describe(role, { when: "job", flags }).model.claude ?? "";

/** Whether TOPIC is a standing fix topic, by its name. */
export const isFixes = (topic: string) => topic.startsWith("fixes-");

/** The card in PRD, word for word. */
function cardIn(prd: string | null, topic: string): PromptFacts["builder"]["card"] {
  const card = prd === null ? null : readCard(prd);
  if (card?.text) return { text: card.text };
  if (prd === null || sectionOf(prd) === null) return null;
  console.error(`prompt: ${topic}'s card can't be read from its PRD; the prompt sends the builder to it`);
  return "unreadable";
}

function topicSession(topic: string, args: string[], g: Gathering): Prompt {
  const other = args.find((a) => a !== "--auto" && a !== "--resume");
  if (other !== undefined) throw new PromptRefusal(`orchestrator takes --auto and --resume, not ${other}`);
  const { env, main } = g;
  const here = checkoutHere(main);
  const { flags, builder } = topicFlags(topic, main, { env });
  const prd = prdAt(g, here, topic);
  const facts = {
    ...commonFacts(g),
    topic,
    hasPrd: prd !== null,
    storeTopic: storeTopic(g, here, topic),
    fixes: isFixes(topic),
    auto: args.includes("--auto"),
    resume: args.includes("--resume"),
    waits: waitsFor(`prd-${topic}`, g),
  };
  if (builder) return prompt("builder", { ...facts, card: cardIn(prd, topic) });
  // Code runs a lander topic's waves (dispatch/lander-store.ts): its row says so, or this machine
  // holds its marker while the row doesn't, or can't be read.
  const marked = existsSync(join(env.RISA_LANDER_DIR || join(main, ".loops", ".lander"), `${topic}.json`));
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
    readRules(root, config, { env });
    return planChecklist(builder);
  } catch (e) {
    if (!(e instanceof SkepticError)) throw e;
    console.error(`prompt: the plan's checklist is left out: ${e.message}`);
    return null;
  }
}

function planner(topic: string, args: string[], g: Gathering): Prompt {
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
    storeTopic: storeTopic(g, checkoutHere(main), topic),
    auto: args.includes("--auto"),
    builder,
    items,
    reviewModel: reviewModel("skeptic", flags),
    checkPlan: sh(fileURLToPath(new URL("../check-plan.mjs", import.meta.url))),
    checklist: checklist(g, builder),
    waits: waitsFor(`plan-${topic}`, g),
  });
}

/** The prompt of KIND for the command's ARGS after it, in ENV as shared/lib.sh leaves it. */
export function topicPrompt(kind: "orchestrator" | "plan", [topic, ...args]: string[], env: Env): Prompt {
  if (!topic) throw new PromptRefusal(`${kind} <topic>`);
  const g = gathering(env);
  return kind === "plan" ? planner(topic, args, g) : topicSession(topic, args, g);
}
