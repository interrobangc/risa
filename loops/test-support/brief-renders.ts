// brief-renders.ts: each brief Risa builds in code, rendered from fictional arguments, by its
// builder's name (RISA-1935). Every input a caller sources from a doc (rules and doc
// sections, principles, a card, evidence, plan or PRD text) is fictional, so a render holds
// only the prose the code owns, never a quote of a doc. Read by help-named.test.mjs (each
// command and flag a render names answers --help). SKIPPED_BRIEFS names the builders left
// out, each with its reason.
import { skepticBrief } from "../review/door.ts";
import { skepticAgents } from "../review/skeptic-agents.ts";
import { briefPrompt } from "../commands/fleet-brief.ts";
import { promptLines } from "../commands/fleet-prompt-lines.ts";
import { EXCEPTIONS } from "../build/lander-exceptions.ts";
import { wakePrompt } from "../build/lander-wake.ts";
import { reviewPrompt } from "../build/lander-review.ts";
import { releaseWord } from "../fleet/pin-bump.ts";
import { headlessPrompt } from "../build/door.ts";
import { carryOnPrompt } from "../sessions/open-choice.ts";
import { agentPrompt } from "../sessions/agent-job-prompt.ts";
import { helperPrompt } from "../dispatch/session-line.ts";
import { shipBrief } from "../landing/ship-request.ts";
import { draftPrompt } from "../../release/ship.ts";

const TOPIC = "bakery-shelves";
const TIP = "0123456789abcdef0123456789abcdef01234567";

/** A fictional readRules: every doc-sourced field a placeholder. */
const RULES = {
  preferences: "Fictional preferences.",
  neverList: "a fictional never item",
  whatToAsk: "Fictional what-to-ask text.",
  fixesRules: "Fictional fix-topic rules.",
  sliceRules: [
    "# Fictional slice rules",
    "",
    "## Sonnet's four tests",
    "",
    "Fictional tests.",
    "",
    "## No-go areas",
    "",
    "Fictional areas.",
    "",
    "## Code checks",
    "",
    "Fictional checks.",
    "",
  ].join("\n"),
};

/** Fictional commandments (skepticBrief reads `principles`; its input type omits it). */
const PRINCIPLES = { principles: "Fictional principles." };

const PLAN_TEXT = "## Slice 1: Fictional shelf\n\nModel: sonnet\n\nFictional slice text.\n";

/** Each skeptic brief kind, from fictional evidence, rules, plan and principles. */
const skepticBriefs = (): Record<string, string> => {
  const base = { evidence: "Fictional evidence.", rules: RULES };
  const code = (round: 1 | 2) =>
    skepticBrief("code", {
      ...base,
      plan: { topic: TOPIC, text: PLAN_TEXT, prd: null },
      ...PRINCIPLES,
      earlier: round === 2 ? "Fictional earlier blockers." : undefined,
      code: {
        tip: TIP,
        round,
        diffStat: "fictional.ts | 1 +",
        from: round === 2 ? TIP : null,
        merged: new Set(),
        hot: { ok: true, running: [{ topic: "orchard-paths", state: "running", hot: ["src/fictional.ts"] }] },
      },
    });
  return {
    "skepticBrief ask": skepticBrief("ask", base),
    "skepticBrief land": skepticBrief("land", base),
    "skepticBrief plan": skepticBrief("plan", {
      ...base,
      plan: { topic: TOPIC, text: null, prd: null },
      ...PRINCIPLES,
      earlier: "Fictional first-pass redesign.",
    }),
    "skepticBrief stall": skepticBrief("stall", base),
    "skepticBrief hard": skepticBrief("hard", base),
    "skepticBrief code 1": code(1),
    "skepticBrief code 2": code(2),
  };
};

/** Each skeptic agent definition's prompt, by agent name. */
const agentRenders = (): Record<string, string> =>
  Object.fromEntries(Object.entries(skepticAgents()).map(([name, a]) => [`skepticAgents ${name}`, a.prompt]));

/** The lander's wake prompt for each exception case. */
const wakeRenders = (): Record<string, string> =>
  Object.fromEntries(
    Object.keys(EXCEPTIONS).map((c) => [
      `wakePrompt ${c}`,
      wakePrompt(TOPIC, { id: "e1", case: c, slice: 1, answered: "a1", answer: "fictional answer" }),
    ]),
  );

/** Each carry-on variant: kind by usage limit or reopen. */
const carryOnRenders = (): Record<string, string> =>
  Object.fromEntries(
    (["prd", "plan", "hotfix"] as const).flatMap((k) =>
      [true, false].map((usageLimit) => [
        `carryOnPrompt ${k} ${usageLimit ? "usage" : "reopen"}`,
        carryOnPrompt(k, TOPIC, { usageLimit }),
      ]),
    ),
  );

/** Each code-built brief's text, keyed `<builder>[ <variant>]`. */
export async function briefRenders(): Promise<Record<string, string>> {
  return {
    ...skepticBriefs(),
    ...agentRenders(),
    briefPrompt: briefPrompt({ digests: {}, now: Date.parse("2026-01-02T00:00:00Z") }),
    promptLines: promptLines({ projects: { orchard: {} }, ranks: null } as any, "bakery", "risa"),
    ...wakeRenders(),
    reviewPrompt: reviewPrompt({
      topic: TOPIC,
      n: 1,
      head: TIP,
      item: { id: "BAKE-1", title: "Fictional shelf", notes: [] },
      criteria: "Fictional criteria.",
      // None: they are the skeptics' briefs' own part, rendered there.
      orders: "",
      diff: "fictional diff",
    }),
    releaseWord: releaseWord("v0.0.2", "0.0.1").text,
    headlessPrompt: await headlessPrompt({ prompt: "Fictional slice prompt." }),
    ...carryOnRenders(),
    agentPrompt: agentPrompt("Fictional job prompt.", "j1"),
    helperPrompt: helperPrompt("Fictional notice."),
    shipBrief: shipBrief("0.0.2", ["BAKE-1"], "2026-01-02T00:00:00Z"),
    draftPrompt: draftPrompt([{ subject: "feat(bakery): a fictional shelf (BAKE-1)" }], "v0.0.1"),
  };
}

/** The code-built briefs briefRenders leaves out, each with its reason. */
export const SKIPPED_BRIEFS: Record<string, string> = {
  codeBlockerBrief:
    "async, reads a recorded code review's findings from the skeptic records on disk; its prose is one line around the findings",
  sliceBrief: "the slice prompt's brief: renderPrompts' slice case, which help-named.test.mjs already reads",
};
