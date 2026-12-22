// The triage lines' fix topics (RISA-1324): the backlog guide and the orchestrator
// brief name the generic fixes-<cat> list, unless the project's backlog additions
// have a "## Fix topics" section, which replaces it: then both point there instead.
// Each case runs prompt.sh in a throwaway repo, on a copy of the fixture project's
// config with or without those additions.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
import { copyLoops } from "./test-support/test-loops-files.mjs";
import { testTempDir } from "./test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const FIXTURE_DIR = join(FIXTURE_CONFIG, "..");
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

const PLAN = `# Plan: T

## Status

| Slice | Wave | State |
| ----- | ---- | ----- |
| 1     | 1    | not started |

## Slice 1: Stackless

Stack: no · Reads: none · Tests: unit
`;

// A project's own fix topics, as Risa's docs/backlog.md has them: no fixes-ui, no fixes-tooling.
const ADDITIONS = `<!-- The backlog role's additions: \`pnpm prd doc backlog\` prints them merged. -->

# Backlog: this project

## Fix topics

Files fixes by urgency, not by kind. These rules replace the generic list:

- **\`fixes-bug-urgent\`:** a fix that should run before other work.
- **\`fixes-bug\`:** any other fix, at normal urgency.
`;

const GENERIC = [
  "`fixes-bug` (wrong behaviour or data)",
  "`fixes-perf` (speed and load)",
  "`fixes-ui` (look, layout, wording, flow)",
  "`fixes-tooling` (scripts, checks, tests, flakes)",
  "`fixes-nit` (a small tidy users won't notice)",
];
const POINTER =
  'this project\'s own fix topics replace the generic list: file into the one _Fix topics_ in `pnpm prd doc backlog "Fix topics"` names';

/**
 * A throwaway repo with the prompt scripts copied in, and its config: the fixture
 * project's, with backlog additions holding ADDITIONS when OWN (or none at all).
 * ROWS: its PRD table's rows, topic → flags (no table without).
 * @param {{ own: boolean, additions?: string, rows?: Record<string, string> }} opts
 */
function project({ own, additions = ADDITIONS, env = {}, rows }) {
  const root = realpathSync(testTempDir("fix-topics-prompt-"));
  const config = join(root, "project");
  cpSync(FIXTURE_DIR, config, { recursive: true });
  const raw = JSON.parse(readFileSync(join(config, "risa.json"), "utf8"));
  if (own) {
    writeFileSync(join(config, "docs/backlog.md"), additions);
    raw.roles = { ...raw.roles, backlog: { additions: "docs/backlog.md" } };
  }
  writeFileSync(join(config, "risa.json"), `${JSON.stringify(raw, null, 2)}\n`);
  const main = join(root, "main");
  mkdirSync(join(main, "loops"), { recursive: true });
  mkdirSync(join(main, "plans"), { recursive: true });
  copyLoops(main, {
    roots: [
      "loops/config/config.ts",
      "loops/sessions/builder-topic.ts",
      "loops/roles/role.ts",
      "loops/roles/doc.ts",
      "loops/prompts/slice-fields.ts",
      "loops/prompts/slice-brief.ts",
      "loops/landing/cross.ts",
    ],
    extra: ["prompt.sh", "shared/lib.sh"],
  });
  cpSync(join(HERE, "prompts"), join(main, "loops/prompts"), { recursive: true });
  writeFileSync(join(main, "plans/T-plan.md"), PLAN);
  writeFileSync(join(main, "plans/T-prd.md"), "# PRD: T\n");
  if (rows)
    writeFileSync(
      join(main, "plans/backlog.md"),
      `# Backlog tracker\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n${Object.entries(
        rows,
      )
        .map(([topic, flags]) => `| \`${topic}\` | ${flags} | — | — | notes |\n`)
        .join("")}\n## Items\n`,
    );
  git(root, "init", "-q", "-b", "dev", main);
  git(main, "add", ".");
  git(main, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--no-verify", "-m", "chore: init");
  /** @param {string[]} args */
  return (...args) => {
    const r = spawnSync("bash", [join(main, "loops/prompt.sh"), ...args], {
      cwd: main,
      encoding: "utf8",
      env: { ...process.env, RISA_CONFIG: join(config, "risa.json"), ...env },
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    return r.stdout;
  };
}

/** The guide's triage line and the brief's wave-boundary line, each the line naming small fixes. */
const smallFixLine = (out) =>
  out.split("\n").find((l) => l.includes("A small fix is `prd=fixes-<cat>`")) ?? "";

describe("the fix-topic lines", () => {
  it("point to the project's own _Fix topics_ when its backlog additions have them", () => {
    const prompt = project({ own: true });
    for (const out of [prompt("backlog", "--guide"), prompt("orchestrator", "T")]) {
      expect(smallFixLine(out)).toContain(POINTER);
      expect(out).not.toContain("fixes-ui");
      expect(out).not.toContain("fixes-tooling");
      expect(out).not.toContain("a tie-break for triage only");
    }
  });

  it("list the generic topics with no _Fix topics_ section, as before", () => {
    for (const prompt of [
      project({ own: false }),
      project({ own: true, additions: "# Backlog: this project\n\n## Triage\n\nAsk first.\n" }),
    ]) {
      for (const out of [prompt("backlog", "--guide"), prompt("orchestrator", "T")]) {
        const line = smallFixLine(out);
        for (const topic of GENERIC) expect(line).toContain(topic);
        expect(line).toContain("a tie-break for triage only (plans/fixes-rules.md)");
        expect(out).not.toContain("_Fix topics_");
        expect(out).not.toContain('doc backlog "Fix topics"');
      }
    }
  });
});

// The PRD table's readers that decide on it (RISA-2080): a plain `prd list` reads the
// store clone's last fetched copy, which a planning session's can be far behind.
/** The command words of every backticked `prd list` in OUT. */
const prdLists = (out) =>
  [...out.matchAll(/`([^`]*\bprd list\b[^`]*)`/g)].map((m) => m[1].trim().split(/\s+/));

describe("the prd list a planner, a slice cutter or a skeptic decides on", () => {
  it("fetches the store first", () => {
    const root = realpathSync(testTempDir("fix-topics-machine-"));
    const machine = join(root, "machine.json");
    // A Codex skeptic chooses the skeptic-run section, whose evidence file pastes the table.
    writeFileSync(machine, JSON.stringify({ repos: [], agents: { skeptic: { cli: "codex", model: "m" } } }));
    const prompt = project({ own: false, env: { RISA_MACHINE_CONFIG: machine } });
    const outs = {
      plan: prompt("plan", "T"),
      orchestrator: prompt("orchestrator", "T"),
      fixes: prompt("orchestrator", "fixes-x"),
    };
    const lists = Object.values(outs).flatMap(prdLists);
    // The plan's two, the evidence file in each, and the fixes topic's wave line.
    expect(prdLists(outs.plan).length).toBeGreaterThanOrEqual(3);
    expect(prdLists(outs.fixes).length).toBeGreaterThan(prdLists(outs.orchestrator).length);
    for (const words of lists) {
      expect(words, words.join(" ")).toContain("--fetch");
    }
  });
});

describe("a fix topic's builder (RISA-4689)", () => {
  it("takes a batch as parts and ends in a rotate; an unmarked one is the orchestrator's, and another topic's builder has none of it", () => {
    const prompt = project({
      own: false,
      rows: { "fixes-lamp": "standing, builder", "fixes-wick": "standing", lamp: "builder" },
    });
    const marked = prompt("orchestrator", "fixes-lamp", "--auto");
    expect(marked).toContain('You are the builder for "fixes-lamp"');
    for (const said of [
      "**This is a fix topic:**",
      "**The batch:**",
      "**The parts:**",
      "status-trim fixes-lamp --next",
    ])
      expect(marked).toContain(said);
    expect(marked).toContain("rotate fixes-lamp`");
    expect(marked).not.toContain("rm fixes-lamp`");
    expect(marked).not.toContain("claim the topic's items");
    expect(prompt("orchestrator", "fixes-lamp", "--resume")).toContain("with none, the next batch");

    const unmarked = prompt("orchestrator", "fixes-wick", "--auto");
    expect(unmarked).toContain('You are the PRD orchestrator for "fixes-wick"');
    expect(unmarked).not.toContain("**The batch:**");

    const other = prompt("orchestrator", "lamp", "--auto");
    expect(other).toContain('You are the builder for "lamp"');
    expect(other).toContain("rm lamp`");
    expect(other).not.toContain("This is a fix topic");
    expect(other).not.toContain("rotate lamp`");
  });
});
