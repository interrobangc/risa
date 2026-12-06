// The trimmed role prompts keep their rules (ddd-command-router-1-5, RISA-1955): the backlog
// and coordinator prompts (prompts/backlog.sh, prompts/coordinator.sh) moved their flag lists
// and usage syntax to each command's `--help`, keeping every when/who rule and every rule
// inside a flag. Rendered (prompt-render.mjs) on the sample project's config, in a temp dir:
// each kept phrase is in its prompt, each prompt is under its size before the trim, and each
// has one _Commands_ block ending with the `--help` line.
import { describe, expect, it } from "vitest";
import { renderPrompts } from "./prompt-render.mjs";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";

/** Each trimmed prompt: its kept phrases (as rendered for the sample config) and its ceiling. */
const PROMPTS = {
  backlog: {
    // The render's length before the trim. A later topic that adds a rule raises it, saying why here.
    ceiling: 11063,
    kept: [
      "coordinating is its job, never yours",
      "Pass each to it by SendMessage, citing the ledger entry",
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
    ceiling: 15361,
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
};

const rendered = Object.fromEntries(
  Object.keys(PROMPTS).map((kind) => [kind, renderPrompts(SAMPLE_CONFIG, { cases: [[kind]] })]),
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
