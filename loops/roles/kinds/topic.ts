// The prompts of the sessions that carry a whole topic: its planner, its orchestrator, and the
// builder, which builds a topic from a plan in parts (RISA-4686).
import type { CommonFacts, Composer, Prompt, Wait } from "../compose.ts";

const BUILDER = new URL("../words/builder.md", import.meta.url);
const ORCHESTRATOR = new URL("../words/orchestrator.md", import.meta.url);
const PLAN = new URL("../words/plan.md", import.meta.url);

type TopicFacts = CommonFacts & {
  topic: string;
  /** Its plan files in the worktree are the store's copies: saved there, never committed. */
  storeTopic: boolean;
  /** It runs unattended: no person watches it, so its questions are filed. */
  auto: boolean;
  waits: readonly Wait[];
};

type BuildingFacts = TopicFacts & {
  /** Without one, its plan is the whole spec. */
  hasPrd: boolean;
  /** A standing fix topic: it never finishes, and takes its waiting fixes in batches. */
  fixes: boolean;
  /** It takes over from a session that stopped. */
  resume: boolean;
};

export type OrchestratorFacts = BuildingFacts & {
  /** What a backlog session started before names were qualified is called, before its number. */
  backlogSession: string;
  /** Who runs its waves: `lander`, code; `held`, code has one now but the row doesn't say so; `itself`. */
  waves: "lander" | "held" | "itself";
  /** Its waves are reviewed on their pull request alone, not by a code review first. */
  standing: boolean;
  /** The model a wave's code review runs on. */
  reviewModel: string;
};

export type BuilderFacts = BuildingFacts & {
  /** The card the user answered, word for word; `unreadable`: there is one that can't be read; null: none. */
  card: { text: string } | "unreadable" | null;
};

export type PlanFacts = TopicFacts & {
  /** Its plan has parts, built by one session, not slices. */
  builder: boolean;
  /** A fix topic: its plan is the whole spec, with no PRD and no card. */
  fixes: boolean;
  /** The backlog ids it was opened for. */
  items: readonly string[];
  /** The model the plan's review runs on. */
  reviewModel: string;
  /** The plan check, as a shell word. */
  checkPlan: string;
  /** What the plan's review judges by; null: it can't be read, and the prompt goes without. */
  checklist: string | null;
};

const capitalised = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

export function orchestrator(c: Composer, facts: OrchestratorFacts): Prompt {
  c.fill({ topic: facts.topic, session_base: facts.backlogSession, code_model: facts.reviewModel });
  if (facts.hasPrd) c.switch("has-prd");
  if (facts.fixes) c.choose("fixes-topic");
  if (facts.paths.preferences) c.choose("prefs-line");
  c.fixTopics();
  if (facts.storeTopic) c.switch("store-topic");
  if (facts.commands.docBudget) c.switch("doc-budget");
  // How a wave runs: none of it here while code has one that the row doesn't name.
  if (facts.waves === "held") c.choose("lander-hold");
  else {
    if (facts.waves === "lander") c.choose("lander");
    c.choose(facts.standing ? "standing" : "code-review");
  }
  c.bye("orchestrator");
  if (facts.resume) c.choose("resume");
  if (facts.auto) c.choose("run-through");
  else {
    c.choose("attended");
    if (!facts.resume) c.choose("ask-first");
  }
  return c.print(ORCHESTRATOR, { waits: facts.waits });
}

export function builder(c: Composer, facts: BuilderFacts): Prompt {
  const { card } = facts;
  c.fill({ topic: facts.topic });
  if (facts.hasPrd) c.switch("has-prd");
  // Word for word: its _Won't do_ stops the builder.
  if (card === null) c.choose("no-card");
  else if (card === "unreadable") c.choose("bad-card");
  else {
    c.choose("card");
    c.fill({ card_text: card.text });
  }
  if (facts.fixes) c.choose("fixes-builder");
  if (facts.paths.preferences) {
    c.choose(facts.prefsInStore ? "prefs-store" : "prefs-doc");
    c.switch("prefs-line");
  }
  if (facts.storeTopic) c.switch("store-topic");
  c.bye("builder");
  if (facts.resume) c.choose("resume");
  c.choose(facts.auto ? "run-through" : "attended");
  return c.print(BUILDER, { waits: facts.waits });
}

export function plan(c: Composer, facts: PlanFacts): Prompt {
  const { items, checklist } = facts;
  c.fill({
    topic: facts.topic,
    plan_model: facts.reviewModel,
    plan_model_name: capitalised(facts.reviewModel),
    check_plan: facts.checkPlan,
  });
  // Its checkout is detached at the trunk: a branch only for area docs.
  if (facts.storeTopic) c.choose("store-planner");
  if (facts.paths.preferences && facts.prefsInStore) c.switch("preferences-saved");
  if (facts.auto) c.choose("run-through");
  if (facts.builder) c.choose("builder");
  if (facts.fixes) c.choose("fix-plan");
  if (checklist) {
    c.choose("checklist");
    c.fill({ plan_checklist: checklist });
  }
  if (facts.storeTopic) c.choose("store-topic");
  if (items.length) {
    c.switch("ids");
    c.fill({ items: items.join(" ") });
  }
  c.bye("planner");
  return c.print(PLAN, { waits: facts.waits });
}
