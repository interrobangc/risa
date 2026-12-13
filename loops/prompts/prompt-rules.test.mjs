// The trimmed role prompts (ddd-command-router-1-5, RISA-1955): the backlog, coordinator,
// orchestrator and tender prompts, and since ddd-command-router-1-5-2 the slice, hotfix and plan
// prompts (prompts/<role>.md), moved their flag lists and usage syntax to each command's `--help`.
// Rendered (prompts/prompt-render.ts) on the sample project's config, in a temp dir: each prompt renders
// and has one _Commands_ block ending with the `--help` line; its length goes to the log (RISA-2885).
// No phrase of a prompt is pinned here (RISA-2879): its rules are its role doc's, and the briefs
// below are checked over every kind the renderer's CASES render, by the sections each chose.
import { describe, expect, it } from "vitest";
import { CASES, renderSections } from "./prompt-render.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { headlessPrompt } from "../sessions/slice-session.ts";

/** The orchestrator variants the record renders: each one's arguments. */
const ORCHESTRATORS = [
  ["T"],
  ["T", "--auto"],
  ["T", "--resume"],
  ["T", "--resume", "--auto"],
  ["fixes-x"],
  ["fixes-x", "--auto"],
];

/** The slice variants the record renders: each one's arguments. */
const SLICES = [
  ["T", "1"],
  ["T", "1", "--continue"],
  ["T", "2"],
  ["T", "3"],
  ["W", "2"],
  ["fixes-x", "1"],
  ["fixes-x", "1", "--continue"],
];

/** The hotfix variants the record renders: each one's arguments. */
const HOTFIXES = [["h"], ["h", "the menu closes twice"], ["r", "the menu closes twice"]];

/** The plan variants the record renders: each one's arguments. */
const PLANS = [["T"], ["T", "SAM-1", "SAM-22"], ["T", "--auto"], ["T", "--auto", "SAM-1"], ["fixes-x"]];

/**
 * Each trimmed prompt, by the kind its `=====` line names. No length is asserted (RISA-2885): each
 * render's length is printed to the test's log instead.
 */
const PROMPTS = [
  "backlog",
  "coordinator",
  "tender",
  ...ORCHESTRATORS.map((args) => `orchestrator ${args.join(" ")}`),
  ...SLICES.map((args) => `slice ${args.join(" ")}`),
  ...HOTFIXES.map((args) => `hotfix ${args.join(" ")}`),
  ...PLANS.map((args) => `plan ${args.join(" ")}`),
];

// Every case CASES name, rendered once: each with its arguments, keyed by its `=====` line's.
const renders = renderSections(SAMPLE_CONFIG).map((render, i) => ({ ...render, args: CASES[i] }));
/** @type {Record<string, string>} */
const rendered = Object.fromEntries(
  renders.map(({ text }) => [text.slice(6, text.indexOf("\n")).replace(/ \(exit \d+\)$/, ""), text]),
);

describe.each(PROMPTS)("the %s prompt, trimmed", (kind) => {
  const text = rendered[kind] ?? "";

  it("renders", () => {
    console.log(`${kind}: ${text.length} characters`);
    expect(text).toMatch(new RegExp(`^===== ${kind} \\(exit 0\\)\\n`));
  });

  it("has one Commands block, one line per command, ending with the --help line", () => {
    const lines = text.split("\n");
    const heads = lines.flatMap((l, i) => (l.startsWith("**Commands**") ? [i] : []));
    expect(heads).toHaveLength(1);
    const block = [];
    for (let i = heads[0] + 1; lines[i]?.startsWith("- "); i++) block.push(lines[i]);
    expect(block.length).toBeGreaterThan(2);
    expect(block.at(-1)).toBe("- Every command has `--help`.");
    for (const line of block.slice(0, -1)) expect(line).toMatch(/^- `risa [a-z]/);
  });
});

// A long slice check is waited on once, in the background (RISA-3675): a foreground re-wait on
// each 75 spent a turn of context every three minutes.
it("every slice brief waits in the background on 75, never again on each 75", () => {
  for (const args of SLICES) {
    const text = rendered[["slice", ...args].join(" ")] ?? "";
    expect(text).toMatch(/on 75 run `risa job wait <id>` once, in the background \(`run_in_background`\)/);
    expect(text).not.toContain("on each 75");
  }
});

// An item a fixes orchestrator leaves unsliced never stays triaged (RISA-2759): the rule keeps the
// declared wait for one a watch would release and the exact dropped spelling (RISA-2856).
it("the fixes orchestrator's left-unsliced rule names the declared wait and status=dropped", () => {
  for (const args of [["fixes-x"], ["fixes-x", "--auto"]]) {
    const text = rendered[["orchestrator", ...args].join(" ")] ?? "";
    const rule = text.match(/left unsliced never stays triaged[^.]*\./)?.[0] ?? "";
    expect(rule).toContain("declared wait");
    expect(rule).toContain("`risa job watch`");
    expect(rule).toContain("`status=dropped");
  }
});

// Briefs name the address (direct-messaging, slice 10): mail (a question, a note, a relay) is
// `risa message <project> --to <name>`, and an addressed session watches for it. Checked over
// every kind the renderer's CASES render (RISA-2494), never a hand-kept list of them: a kind is
// the first section its render chose (prompt.sh records it), so a kind CASES gains is checked
// too. A headless slice's brief is the slice prompt as slice-session.ts wraps it, which adds its watch.
describe("the briefs that reach another session", () => {
  const briefs = renders
    .filter(({ text }) => /^===== .* \(exit 0\)\n/.test(text))
    .map((render) =>
      render.sections[0] === "slice"
        ? { ...render, text: headlessPrompt({ prompt: render.text, n: 1 }) }
        : render,
    );
  const kinds = [...new Set(briefs.map(({ sections }) => sections[0]))];

  /**
   * The kinds whose brief keeps no mail watch, each with why. Any other kind CASES render, a new
   * one included, keeps it in every render.
   * @type {Record<string, string>}
   */
  const NO_WATCH = {
    backlog: "its hook delivers its mail, and its opening names no watch (RISA-1556)",
    inbox: "the user's own session over the inbox store: no session mails it",
    tender: "the reports left to it come by its tend cycle's items (sessions/tend.ts), not a watch",
    plan: "a planner is told by `job watch --tell planner:<topic>`, yet keeps no watch: the gap RISA-2494 found, reported",
  };

  it("each render's first section is the kind its case names", () => {
    expect(briefs.filter(({ args, sections }) => sections[0] !== args[0])).toEqual([]);
  });

  it("never names SendMessage without the `risa message … --to` line beside it", () => {
    const bare = briefs.flatMap(({ text }) =>
      text
        .split("\n")
        .filter((line) => line.includes("SendMessage") && !/risa message \S+ --to /.test(line))
        .map((line) => `${text.split("\n")[0]} ${line}`),
    );
    expect(bare).toEqual([]);
  });

  it("names a reason for each kind kept off the mail watch that CASES still render", () => {
    expect(Object.keys(NO_WATCH).filter((kind) => !kinds.includes(kind))).toEqual([]);
  });

  it("keeps a mail watch in the background in every other kind's every render", () => {
    const unwatched = briefs
      .filter(({ sections }) => !(sections[0] in NO_WATCH))
      .filter(
        ({ text }) => !/`risa messages --wait` running in the background \(`run_in_background`\)/.test(text),
      )
      .map(({ text }) => text.split("\n")[0]);
    expect(unwatched).toEqual([]);
  });
});

// The planner's skeptic passes (RISA-3037): each spawn of the plan skeptic names its agent type.
it("every plan-skeptic spawn in the planner brief names risa-plan-skeptic", () => {
  for (const args of PLANS) {
    const text = rendered[["plan", ...args].join(" ")] ?? "";
    const spawns = text.match(/(?:prompt skeptic plan|--earlier)[^\n]*?one fresh agent/g) ?? [];
    const names = text.match(/subagent_type: "risa-plan-skeptic"/g) ?? [];
    expect(spawns.length).toBeGreaterThanOrEqual(2);
    expect(names).toHaveLength(spawns.length);
  }
});
