// The trimmed role prompts (ddd-command-router-1-5, RISA-1955): the backlog, coordinator,
// orchestrator and tender prompts, and since ddd-command-router-1-5-2 the slice, hotfix and plan
// prompts (prompts/<role>.sh), moved their flag lists and usage syntax to each command's `--help`.
// Rendered (prompt-render.mjs) on the sample project's config, in a temp dir: each prompt is
// under its size before the trim and has one _Commands_ block ending with the `--help` line.
// No phrase of a prompt is pinned here (RISA-2879): its rules are its role doc's, and the briefs
// below are checked over every kind the renderer's CASES render, by the sections each chose.
import { describe, expect, it } from "vitest";
import { CASES, renderSections } from "./prompt-render.mjs";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";
import { headlessPrompt } from "./sessions/slice-session.ts";

/**
 * The orchestrator variants the record renders: each one's arguments and its ceiling, the length
 * before the trim; direct-messaging's addresses and mail watch put it at the render's length.
 * Every ceiling here rose by 250 for the temp-files rule (shared.sh tmp_rule, RISA-2522), and
 * by 50 for the code review's general-purpose agent and its --findings record (RISA-2751).
 * fixes-x's rose by 175 for the left-unsliced items' blocked-or-dropped rule (topic.sh fix_line, RISA-2759).
 * Every ceiling rose by 215 for the code review's `--redo` lines, run as printed (RISA-2117),
 * and by the rendered bytes (159 for T, 165 for fixes-x) for a `rerun on opus` hand-off's --redo (RISA-2117).
 * Every ceiling rose by the rendered bytes (423 for T, 441 for fixes-x) for a fix request to an
 * ended headless slice going by `slice … --restart`, which reads its mailbox first (to_slice, RISA-2823).
 */
const ORCHESTRATORS = [
  [["T"], 22204],
  [["T", "--auto"], 22867],
  [["T", "--resume"], 24454],
  [["T", "--resume", "--auto"], 25325],
  [["fixes-x"], 23399],
  [["fixes-x", "--auto"], 24074],
];

/**
 * The slice variants the record renders: each one's arguments and its length before the trim.
 * T's and W's rose by 100 for the stderr line saying why the topic's backlog items couldn't be
 * read (the throwaway repo has no backlog/: slice.sh, RISA-2776); fixes-x 1's had the room. Each
 * --continue rose by that line and by its mailbox-first bullet (386 for T, 401 for fixes-x, RISA-2823).
 */
const SLICES = [
  [["T", "1"], 7065],
  [["T", "1", "--continue"], 8558],
  [["T", "2"], 6875],
  [["T", "3"], 7235],
  [["W", "2"], 7073],
  [["fixes-x", "1"], 7083],
  [["fixes-x", "1", "--continue"], 8694],
];

/**
 * The hotfix variants the record renders: each one's arguments, its ceiling (the length before the
 * trim, direct-messaging's mail line included; +250 for the temp-files rule, RISA-2522).
 * The run-through's rose by 111 for its bye at once after its own rm, which takes its mailbox (RISA-2841).
 */
const HOTFIXES = [
  [["h"], 6902],
  [["h", "the menu closes twice"], 6956],
  [["r", "the menu closes twice"], 5751],
];

/**
 * The plan variants the record renders: each one's arguments and its ceiling, the length before the
 * trim (the temp-files rule, RISA-2522, included).
 * Every ceiling here rose by 180 for each slice naming its model by the slice rules (plan.sh, RISA-2117).
 */
const PLANS = [
  [["T"], 12450],
  [["T", "SAM-1", "SAM-22"], 12478],
  [["T", "--auto"], 12969],
  [["T", "--auto", "SAM-1"], 12983],
  [["fixes-x"], 12630],
];

/** Each trimmed prompt: its arguments and its ceiling. */
const PROMPTS = {
  backlog: {
    // The render's length before the trim. A later topic that adds a rule raises it, saying why here.
    // direct-messaging, the `message … --to` addresses: the render's length.
    ceiling: 11433,
  },
  coordinator: {
    // The render's length before the trim. A later topic that adds a rule raises it, saying why here.
    // direct-messaging, the `message … --to` and `--reply` lines: the render's length.
    // fixes-bug slice 307 (RISA-2576), a note before the dispatcher's resume closed and the pause rule.
    ceiling: 16070,
  },
  tender: {
    // The render's length before the trim. A later topic that adds a rule raises it, saying why here.
    // direct-messaging, the `message … --to` lines: the render's length.
    ceiling: 10092,
  },
  ...Object.fromEntries(
    ORCHESTRATORS.map(([args, ceiling]) => [
      `orchestrator ${args.join(" ")}`,
      { args: ["orchestrator", ...args], ceiling },
    ]),
  ),
  // A ceiling is the render's length before the trim. A later topic that adds a rule raises it, saying why here.
  ...Object.fromEntries(
    SLICES.map(([args, ceiling]) => [`slice ${args.join(" ")}`, { args: ["slice", ...args], ceiling }]),
  ),
  // A ceiling is the render's length before the trim. A later topic that adds a rule raises it, saying why here.
  ...Object.fromEntries(
    HOTFIXES.map(([args, ceiling]) => [`hotfix ${args.join(" ")}`, { args: ["hotfix", ...args], ceiling }]),
  ),
  // A ceiling is the render's length before the trim. A later topic that adds a rule raises it, saying why here.
  ...Object.fromEntries(
    PLANS.map(([args, ceiling]) => [`plan ${args.join(" ")}`, { args: ["plan", ...args], ceiling }]),
  ),
};

// Every case CASES name, rendered once: each with its arguments, keyed by its `=====` line's.
const renders = renderSections(SAMPLE_CONFIG).map((render, i) => ({ ...render, args: CASES[i] }));
/** @type {Record<string, string>} */
const rendered = Object.fromEntries(
  renders.map(({ text }) => [text.slice(6, text.indexOf("\n")).replace(/ \(exit \d+\)$/, ""), text]),
);

describe.each(Object.entries(PROMPTS))("the %s prompt, trimmed", (kind, { ceiling }) => {
  const text = rendered[kind] ?? "";

  it("renders", () => {
    expect(text).toMatch(new RegExp(`^===== ${kind} \\(exit 0\\)\\n`));
  });

  it("is shorter than before the trim", () => {
    expect(
      text.length,
      `${kind}'s prompt grew past ${ceiling}: a topic that adds a rule raises the ceiling, with its reason`,
    ).toBeLessThan(ceiling);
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
