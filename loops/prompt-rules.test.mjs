// The trimmed role prompts keep their rules (ddd-command-router-1-5, RISA-1955): the backlog,
// coordinator, orchestrator and tender prompts, and since ddd-command-router-1-5-2 the slice,
// hotfix and plan prompts (prompts/<role>.sh), moved their flag lists and usage syntax to each command's
// `--help`, keeping every when/who rule and every rule inside a flag. Rendered
// (prompt-render.mjs) on the sample project's config, in a temp dir: each kept phrase is in
// its prompt, each prompt is under its size before the trim, and each has one _Commands_
// block ending with the `--help` line.
import { describe, expect, it } from "vitest";
import { renderPrompts } from "./prompt-render.mjs";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";
import { headlessPrompt } from "./sessions/slice-session.ts";

// The orchestrator's rules, in every variant the prompt record renders: two from shared.sh, rendered into it.
const ORCHESTRATOR_KEPT = [
  "Work only there; never in the main checkout",
  "Wait, never poll.",
  "No rotation while a wave's run is out or a fix is in flight",
  "A merged slice keeps its worktree and branch until the wave's verdict is green",
  "Land on the user's word through the PR",
  // A topic row's wording; a standing row's ("`--force` and `--no-review` each need …") isn't in the record.
  "`--force` needs an Opus land skeptic's `go`",
  "One session per wave: drain, then rotate.",
  "Never call the EnterWorktree tool",
  "never run a bare `cd`",
  "A `--waits` question is never decided",
];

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

// The slice prompt's rules, in every variant the prompt record renders (ddd-command-router-1-5-2, slice 2).
const SLICE_KEPT = [
  "work only there",
  "Leave other slices' regions and files alone",
  "Run no other component test or browser check",
  "with a Bash timeout of 200000 ms",
  "**Wait, never poll.**",
  "a turn woken by nothing new ends at once",
  "**Never end your turn before your hand-off is written:**",
  "Don't claim, land or reassign items",
  "**A fix request is these steps and nothing else:**",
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

// The hotfix prompt's rules (ddd-command-router-1-5-2, slice 3): in every render, then the ask-first
// (user-started) renders' and the run-through render's own.
const HOTFIX_KEPT = [
  "Keep it to one contained change",
  "**Wait, never poll.**",
  "Background agents are allowed, in this worktree only",
  // Who to mail and how (direct-messaging, slice 10): the address, in the Commands block.
  "`risa message sample --to <name>`",
];
const HOTFIX_ASK_FIRST_KEPT = [
  ...HOTFIX_KEPT,
  "**Ask the user before every step that takes time or changes shared state**",
  "Reads, edits, a typecheck and one unit-test file need no ask.",
  "**Run it through on the user's word**",
  "`--force` and `--no-review` stay on their word",
  "design questions go to the user",
  "commit only when they ask",
];
const HOTFIX_RUN_THROUGH_KEPT = [...HOTFIX_KEPT, "never to the user (no AskUserQuestion)"];

/**
 * The hotfix variants the record renders: each one's arguments, its ceiling (the length before the
 * trim, direct-messaging's mail line included; +250 for the temp-files rule, RISA-2522) and its kept phrases.
 * The run-through's rose by 111 for its bye at once after its own rm, which takes its mailbox (RISA-2841).
 */
const HOTFIXES = [
  [["h"], 6902, HOTFIX_ASK_FIRST_KEPT],
  [["h", "the menu closes twice"], 6956, HOTFIX_ASK_FIRST_KEPT],
  [["r", "the menu closes twice"], 5751, HOTFIX_RUN_THROUGH_KEPT],
];

// The plan prompt's rules (ddd-command-router-1-5-2, slice 6): in every render, then the --auto renders' own.
const PLAN_KEPT = [
  "Decide, then report: no interview",
  "never in the main checkout",
  "Never ask about a UX or UI detail",
  "Research through helpers, not by reading yourself",
  "never run yourself as a subagent",
  "Keep each slice _Status_ shows landed, and its row, as they are",
  "there is no third pass",
  "A `your call` finding is the user's",
  "never a hand edit of the table",
  "Don't file GitHub issues.",
];
const PLAN_AUTO_KEPT = [...PLAN_KEPT, "Never put your own recommendation in place of an answer"];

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

/** Each trimmed prompt: its kept phrases (as rendered for the sample config) and its ceiling. */
const PROMPTS = {
  backlog: {
    // The render's length before the trim. A later topic that adds a rule raises it, saying why here.
    // direct-messaging, the `message … --to` addresses: the render's length.
    ceiling: 11433,
    kept: [
      "coordinating is its job, never yours",
      '--to coordinator "<text>"`, citing the ledger entry',
      "`--by user` on their quoted words",
      "with no ask of theirs, leave it",
      "make no code changes here unless they ask for a small one",
      "With `coordinator: none`, all of it is yours",
      "the hand-off waits in the mailbox",
      "Keep a report's `[signal <key>]` tag word for word",
      "only when the item's commit is in the release its evidence names",
      "Never answer for the user",
    ],
  },
  coordinator: {
    // The render's length before the trim. A later topic that adds a rule raises it, saying why here.
    // direct-messaging, the `message … --to` and `--reply` lines: the render's length.
    // fixes-bug slice 307 (RISA-2576), a note before the dispatcher's resume closed and the pause rule.
    ceiling: 16070,
    kept: [
      "Never use AskUserQuestion",
      "make no code changes and no commits but the ones the backlog commands make themselves",
      "`--by user` with their quoted words",
      "always passing `--by coordinator`",
      "a patch only, never a minor or major",
      "a ship is the user's",
      "Start none while a ship runs",
      "move a row only on a priority the user stated",
      "Never a hold lifted, never a start of your own",
      "Ask the user only for what the never list names",
      "never rotate",
    ],
  },
  tender: {
    // The render's length before the trim. A later topic that adds a rule raises it, saying why here.
    // direct-messaging, the `message … --to` lines: the render's length.
    ceiling: 10092,
    kept: [
      "never use AskUserQuestion",
      "talk to no one but the sessions you nudge and the coordinator",
      "make no code changes and no commits of your own",
      "A nudge goes once",
      "The close-out answer is the one route to closing a topic",
      "never `rotate it now`",
      "no `--force`",
      "never an urgent topic yourself",
      "send the coordinator one line opening `The tender: `",
      "Move a row only on a priority the user stated",
      "Keep a report's `[signal <key>]` tag word for word",
    ],
  },
  ...Object.fromEntries(
    ORCHESTRATORS.map(([args, ceiling]) => [
      `orchestrator ${args.join(" ")}`,
      { args: ["orchestrator", ...args], ceiling, kept: ORCHESTRATOR_KEPT },
    ]),
  ),
  // A ceiling is the render's length before the trim. A later topic that adds a rule raises it, saying why here.
  ...Object.fromEntries(
    SLICES.map(([args, ceiling]) => [
      `slice ${args.join(" ")}`,
      {
        args: ["slice", ...args],
        ceiling,
        kept: args.includes("--continue")
          ? [...SLICE_KEPT, "Don't start over, and don't redo committed work."]
          : SLICE_KEPT,
      },
    ]),
  ),
  // A ceiling is the render's length before the trim. A later topic that adds a rule raises it, saying why here.
  ...Object.fromEntries(
    HOTFIXES.map(([args, ceiling, kept]) => [
      `hotfix ${args.join(" ")}`,
      { args: ["hotfix", ...args], ceiling, kept },
    ]),
  ),
  // A ceiling is the render's length before the trim. A later topic that adds a rule raises it, saying why here.
  ...Object.fromEntries(
    PLANS.map(([args, ceiling]) => [
      `plan ${args.join(" ")}`,
      { args: ["plan", ...args], ceiling, kept: args.includes("--auto") ? PLAN_AUTO_KEPT : PLAN_KEPT },
    ]),
  ),
};

const rendered = Object.fromEntries(
  Object.entries(PROMPTS).map(([kind, { args }]) => [
    kind,
    renderPrompts(SAMPLE_CONFIG, { cases: [args ?? [kind]] }),
  ]),
);

describe.each(Object.entries(PROMPTS))("the %s prompt, trimmed", (kind, { ceiling, kept }) => {
  const text = rendered[kind] ?? "";

  it("renders", () => {
    expect(text).toMatch(new RegExp(`^===== ${kind} \\(exit 0\\)\\n`));
  });

  it("keeps every when/who rule and every rule inside a flag", () => {
    expect(kept.filter((phrase) => !text.includes(phrase))).toEqual([]);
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
    const text = renderPrompts(SAMPLE_CONFIG, { cases: [["orchestrator", ...args]] });
    const rule = text.match(/left unsliced never stays triaged[^.]*\./)?.[0] ?? "";
    expect(rule).toContain("declared wait");
    expect(rule).toContain("`risa job watch`");
    expect(rule).toContain("`status=dropped");
  }
});

// Briefs name the address (direct-messaging, slice 10): mail (a question, a note, a relay) is
// `risa message <project> --to <name>`, and an addressed session watches for it. A wake of a live
// session on this machine is not mail: SendMessage first, the address only when that fails.
describe("the briefs that reach another session", () => {
  const brief = (/** @type {string[]} */ ...args) => renderPrompts(SAMPLE_CONFIG, { cases: [args] });
  const addressable = {
    orchestrator: brief("orchestrator", "T"),
    hotfix: brief("hotfix", "h"),
    "run-through hotfix": brief("hotfix", "r"),
    task: brief("task", "t", "--brief", "<root>/brief.md"),
    recover: brief("recover"),
    tidy: brief("tidy"),
    backlog: brief("backlog"),
    coordinator: brief("coordinator"),
    slice: headlessPrompt({ prompt: brief("slice", "T", "1"), n: 1 }),
  };
  const all = {
    ...addressable,
    "orchestrator on a fix topic": brief("orchestrator", "fixes-x"),
    tender: brief("tender"),
    "backlog guide: session": brief("backlog", "--guide", "session"),
    "backlog guide: directive": brief("backlog", "--guide", "directive"),
  };

  it("never names SendMessage without the `risa message … --to` line beside it", () => {
    const bare = Object.entries(all).flatMap(([kind, text]) =>
      text
        .split("\n")
        .filter((line) => line.includes("SendMessage") && !/risa message \S+ --to /.test(line))
        .map((line) => `${kind}: ${line}`),
    );
    expect(bare).toEqual([]);
  });

  // A session being woken isn't reading its mailbox: mail alone would leave it stalled.
  it.each([
    ["tender", "  - `nudge`:", 2],
    ["recover", "- Find the live sessions", 1],
    ["orchestrator", "- **Watch the slice agents:**", 1],
  ])("the %s's wake is SendMessage first, the address its fallback", (kind, start, wakes) => {
    const line = all[kind].split("\n").find((l) => l.startsWith(start)) ?? "";
    expect(line.match(/SendMessage[^;]*\(?[^()]*if that fails, `risa message \S+ --to /g)).toHaveLength(
      wakes,
    );
  });

  it.each(["backlog", "coordinator"])("the %s's brief names --to backlog and --to coordinator", (kind) => {
    expect(all[kind]).toContain("--to backlog");
    expect(all[kind]).toContain("--to coordinator");
  });

  // Not the backlog's: its hook delivers its mail, and its opening names no watch (RISA-1556).
  const watching = Object.entries(addressable).filter(([kind]) => kind !== "backlog");

  it.each(watching)("the %s brief keeps a mail watch in the background", (_, text) => {
    expect(text).toMatch(/`risa messages --wait` running in the background \(`run_in_background`\)/);
  });
});
