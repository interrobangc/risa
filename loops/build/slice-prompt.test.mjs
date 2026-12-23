// The prompt of a slice's agent (./slice-prompt.ts): which facts it gathers, from the plan, the PRD,
// the backlog, the slice's worktree and its rerun log, by the sections each turns on and the values it
// carries, never its words (RISA-2879). The brief it embeds: slice-brief.test.mjs; the slot a
// continued one takes: slot-wait.test.mjs; the words each section stands for: ../roles/prompt.test.mjs.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { promptSources } from "../commands/prompt-sources.ts";
import { readClaims, slicePath } from "../scheduling/slice-claims.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { promptRepo } from "./prompt-fixture.ts";
import { slicePrompt } from "./slice-prompt.ts";

const T_PLAN = `# Plan: T

## Status

| Slice | Wave | State |
| ----- | ---- | ----- |
| 1     | 1    | not started |

## Slice 1: Stackless

Stack: no · Reads: docs/loops.md · Tests: unit

## Slice 2: Needs a stack

Stack: yes · Reads: none · Tests: e2e:invites

## Slice 3: No tests named

Stack: no · Reads: none

## Slice 4: Bad model

Stack: no · Reads: none · Tests: unit · Model: tiny

## Slice 5: Side work

Stack: no · Reads: none · Tests: unit · Repo: side

Side text.

## Slice 6: Elsewhere

Stack: no · Reads: none · Tests: unit · Repo: nowhere

## Slice 7: Mechanical

Stack: no · Reads: none · Tests: unit · Model: sonnet

Rename.
`;

// A topic with a PRD: slices cite its parts, and one decision row names an item.
const V_PLAN = `# Plan: V

## Architectural decisions

- **Tooling only:** every slice follows this.

## Slice 1: The store

Stack: no · Reads: docs/agents/machinery.md · Tests: unit

**User stories:** US 1 to 2.

**Build:** the PRD's _The store_ and the _Quiet rule_ row (B-9).

## Slice 2: The brief

Stack: no · Reads: none · Tests: unit

**Build:** the PRD's _The brief_, nothing else.
`;

const V_PRD = `# PRD: V

## Decisions

| Decision                         | Why    | Source     | Cost |
| -------------------------------- | ------ | ---------- | ---- |
| **Quiet rule:** stores are quiet | asked  | assumed    | low  |
| Briefs are short                 | budget | item B-9   | low  |

## User stories

1. As a loop, I want a store, so that I keep things.
2. As a loop, I want it quiet, so that I hear nothing.
3. As a loop, I want a brief, so that I know things.

## Implementation decisions

- **The store** keeps one file per record.
- **The brief:** prints a short text.
`;

// A fixes topic, its slices under wave headings and no PRD.
const FIXES_PLAN = `# Plan: fixes-w

## Wave 1

The first wave's intro.

### Slice 3: An old fix

Stack: no · Reads: plans/fixes-rules.md · Tests: unit

Old fix text.

## Wave 2

The second wave's intro: slice 4 goes first.

### Slice 4: A new fix (B-40)

Stack: no · Reads: plans/fixes-rules.md · Tests: unit

New fix text.

### Slice 5: Another fix

Stack: no · Reads: plans/fixes-rules.md · Tests: unit

Another fix text.
`;

/** @type {import("./prompt-fixture.ts").PromptRepo} */ let repo;
/** @type {string[]} */ let said;
const cwd = process.cwd();

beforeAll(() => {
  repo = promptRepo(tempDir("slice-prompt-"), {
    "plans/T-plan.md": T_PLAN,
    "plans/T-prd.md": "# PRD: T\n",
    "plans/V-plan.md": V_PLAN,
    "plans/V-prd.md": V_PRD,
    "plans/fixes-w-plan.md": FIXES_PLAN,
  });
  process.chdir(repo.main);
});
afterAll(() => {
  process.chdir(cwd);
  removeTemp(repo.root);
});
beforeEach(() => {
  said = [];
  vi.spyOn(console, "error").mockImplementation((line) => void said.push(line));
});
afterEach(() => void vi.restoreAllMocks());

/** Whether section A comes before section B, both present. @param {string[]} sections @param {string} a @param {string} b */
const inOrder = (sections, a, b) => sections.includes(a) && sections.indexOf(a) < sections.indexOf(b);
/** The prompt for ARGS, with nothing on stderr. @param {string} args @param {Record<string, string>} [env] */
const slice = async (args, env = {}) => {
  const made = await slicePrompt(args.split(" "), { ...repo.env, ...env }, promptSources);
  expect(said).toEqual([]);
  return made;
};
const refused = (/** @type {string} */ args, env = {}) =>
  slicePrompt(args.split(" ").filter(Boolean), { ...repo.env, ...env }, promptSources).then(
    () => "not refused",
    (e) => `${e.constructor.name}: ${e.message}`,
  );

describe("a slice's part of the plan", () => {
  it("is its fields, and its own section last", async () => {
    const { text, sections } = await slice("T 1");
    expect(sections).toEqual(["slice", "format", "brief"]);
    expect(text).toContain("  - Stack: no\n  - Reads: docs/loops.md\n  - Tests: unit\n");
    expect(text).toContain("## Slice 1: Stackless");
    expect(text).not.toContain("## Slice 2");
    for (const said of [`${repo.main}/.loops/T-1`, "slice/T/1", "prd/T", "plans/T-prd.md"])
      expect(text).toContain(said);
  });

  it("continued, adds the continue section before its own section, and no other", async () => {
    const plain = await slice("T 2");
    const more = await slice("T 2 --continue");
    expect(plain.sections).toContain("stack");
    expect(more.sections).toEqual([...plain.sections.slice(0, -1), "continue", "brief"]);
    const own = plain.text.slice(plain.text.indexOf("## Slice 2: Needs a stack"));
    expect(more.text.endsWith(own)).toBe(true);
  });

  it("brings the wave's intro and no other slice's text", async () => {
    const { text } = await slice("fixes-w 4");
    for (const said of [
      "The second wave's intro: slice 4 goes first.",
      "### Slice 4: A new fix (B-40)",
      "New fix text.",
      "(slice 4, B-40)",
    ])
      expect(text).toContain(said);
    for (const other of ["first wave's intro", "Old fix text", "Slice 5", "Another fix text"])
      expect(text).not.toContain(other);
  });

  it("brings the PRD parts it cites and the whole Decisions table, not the uncited parts", async () => {
    const { text } = await slice("V 1");
    for (const said of [
      "- **Tooling only:** every slice follows this.",
      "| **Quiet rule:** stores are quiet | asked | assumed | low |",
      "| Briefs are short | budget | item B-9 | low |",
      "- **The store** keeps one file per record.",
      "1. As a loop, I want a store",
      "2. As a loop, I want it quiet",
    ])
      expect(text).toContain(said);
    for (const other of ["prints a short text", "I want a brief", "Slice 2: The brief"])
      expect(text).not.toContain(other);
  });

  it("is left out where the plan has none: the agent reads the files", async () => {
    const { text, sections } = await slice("T 9");
    expect(sections).not.toContain("brief");
    expect(text).toContain("plans/T-plan.md");
  });

  it("comes from the topic's branch when this checkout has no copy", async () => {
    repo.git("checkout", "-q", "-b", "prd/away");
    writeFileSync(
      join(repo.main, "plans/away-plan.md"),
      "# Plan: away\n\n## Slice 1: Far\n\nStack: no · Reads: none · Tests: unit\n\nFar text.\n",
    );
    repo.git("add", ".");
    repo.git("commit", "-q", "--no-verify", "-m", "docs: plan");
    repo.git("checkout", "-q", "dev");
    expect(existsSync(join(repo.main, "plans/away-plan.md"))).toBe(false);
    expect((await slice("away 1")).text).toContain("Far text.");
  });

  it("warns of a missing field, and names the Check: field's files only where one file can be run (RISA-1381)", async () => {
    const { text, sections } = await slice("T 3");
    expect(sections).toContain("fields-warning");
    expect(text).toContain("no Tests field");
    expect(sections).not.toContain("test-file");
    const one = repo.configured("test-file", (c) => (c.commands.testFile = "echo test file:"));
    expect((await slice("T 1", one)).sections).toContain("test-file");
  });
});

describe("a slice's refusals", () => {
  it.each([
    ["T", "slice <topic> <n>"],
    ["T x", "slice <topic> <n>"],
    ["T 1 --bogus", "slice takes --continue, not --bogus"],
    ["T 4", 'error: slice 4: Model must be opus or sonnet, not "tiny"'],
    // status-trim moved it to the history (RISA-2546).
    ["fixes-w 99", "slice 99 is not in plans/fixes-w-plan.md: a landed slice is in plans/fixes-w-history.md"],
  ])("%s", async (args, why) => {
    expect(await refused(args)).toContain(`PromptRefusal: ${why}`);
  });

  it("never refuses a fix slice for a plan that can't be read", async () => {
    expect((await slice("fixes-unread 1")).sections).not.toContain("brief");
  });

  it("refuses a slice that runs as a session of its own, but not that session's own start (RISA-912)", async () => {
    const records = join(repo.main, ".loops/.sessions");
    mkdirSync(records, { recursive: true });
    // A stand-in for the session: this process, by its own start.
    const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
    const record = {
      kind: "slice",
      topic: "fixes-w",
      headless: "true",
      cli: "codex",
      pid: process.pid,
      started,
    };
    writeFileSync(join(records, "slice-fixes-w-4.json"), JSON.stringify(record));
    try {
      expect(await refused("fixes-w 4")).toContain(
        "slice 4 runs headless as slice-fixes-w-4: spawn no agent",
      );
      expect((await slice("fixes-w 4", { RISA_SLICE_HEADLESS: "1" })).sections).toContain("headless");
    } finally {
      writeFileSync(join(records, "slice-fixes-w-4.json"), "{}");
    }
  });
});

describe("a slice's stack", () => {
  it("is what its worktree has, else what its plan says", async () => {
    const tree = join(repo.main, ".loops/V-2");
    mkdirSync(tree, { recursive: true });
    writeFileSync(join(tree, ".env.loop"), "SLOT=3\n");
    expect((await slice("V 2")).sections).toContain("stack");
    mkdirSync(join(repo.main, ".loops/T-2"), { recursive: true });
    writeFileSync(join(repo.main, ".loops/T-2/.env.loop"), "SLOT=\n");
    try {
      expect((await slice("T 2")).sections).not.toContain("stack");
    } finally {
      writeFileSync(join(repo.main, ".loops/T-2/.env.loop"), "SLOT=2\n");
    }
  });
});

describe("how a slice's commit subjects end", () => {
  /** @type {string} */ let itemsFile;
  beforeAll(() => {
    itemsFile = join(repo.root, "topic-items.json");
  });

  it("is by the topic's items a start has read already", async () => {
    writeFileSync(itemsFile, JSON.stringify([{ id: "B-31", status: "in-progress", title: "x", notes: "" }]));
    expect((await slice("T 1", { RISA_SLICE_ITEMS: itemsFile }, promptSources)).text).toContain(
      "(slice 1, B-31)",
    );
  });

  it("asks where they can't be read, saying why here and in the prompt, never guessing an id", async () => {
    writeFileSync(itemsFile, "{nope");
    const { text } = await slicePrompt(
      ["T", "1"],
      { ...repo.env, RISA_SLICE_ITEMS: itemsFile },
      promptSources,
    );
    expect(said).toEqual([expect.stringMatching(/^prompt: no backlog items for the commit tail: .*JSON/)]);
    expect(text).toMatch(/couldn't be read \(the list .*JSON.*\): ask your orchestrator/);
  });

  it("reads them from the backlog otherwise, and carries on without them when that fails", async () => {
    const env = { ...repo.env, RISA_SLICE_ITEMS: "" };
    await slicePrompt(["T", "1"], env, promptSources);
    expect(said).toEqual([]);
    const broken = join(repo.main, "plans/backlog.md");
    const was = readFileSync(broken, "utf8");
    writeFileSync(broken, "no backlog\n");
    try {
      const { text } = await slicePrompt(["T", "1"], env, promptSources);
      expect(said).toEqual([expect.stringMatching(/^prompt: T's backlog items can't be read: \S/)]);
      expect(text).toContain("couldn't be read (");
    } finally {
      writeFileSync(broken, was);
    }
  });

  it("is in the ids of the project whose plan it is (RISA-3202)", async () => {
    const widget = repo.configured("widget", (c) => {
      c.backlog.idPrefix = "WIDGET";
      delete c.backlog.formerIdPrefix;
    });
    writeFileSync(
      join(repo.main, "plans/fixes-widget-plan.md"),
      "# Plan: fixes-widget\n\n## Slice 4: Fix it (WIDGET-114)\n\nStack: no · Reads: none · Tests: unit\n",
    );
    expect((await slice("fixes-widget 4", widget)).text).toContain("(slice 4, WIDGET-114)");
  });
});

// A Sonnet slice (RISA-2851, RISA-2852): slice 7 was cut after slice 9 merged, committed, merged into
// prd/T, and slice 8 merged after it; its rerun is recorded.
describe("a slice built again on a stronger model", () => {
  /** @type {string} */ let before;
  /** @type {Record<string, string>} */ let rerun;
  beforeAll(() => {
    const { git } = repo;
    const merged = (/** @type {number} */ n) => {
      git("checkout", "-q", "-b", `slice/T/${n}`, "prd/T");
      git("commit", "-q", "--no-verify", "--allow-empty", "-m", `feat: slice ${n}`);
      git("checkout", "-q", "prd/T");
      git("merge", "-q", "--no-ff", "--no-verify", "-m", `merge ${n}`, `slice/T/${n}`);
    };
    git("checkout", "-q", "-b", "prd/T", "dev");
    merged(9);
    before = git("rev-parse", "HEAD");
    merged(7);
    git("tag", "sonnet-attempt/T/7", "slice/T/7");
    merged(8);
    git("checkout", "-q", "dev");
    const watch = join(repo.root, "watch-rerun");
    mkdirSync(join(watch, "T"), { recursive: true });
    writeFileSync(join(watch, "T/redo.jsonl"), `${JSON.stringify({ slice: 7, why: "stepped-up" })}\n`);
    rerun = { RISA_WATCH_DIR: watch };
  });

  it("is told how to step up only before that, and only on the lesser model", async () => {
    const fresh = await slice("T 7");
    expect(fresh.sections).toContain("step-up");
    expect(fresh.sections).not.toContain("rerun");
    expect((await slice("T 1")).sections).not.toContain("step-up");
    expect((await slice("T 7", rerun)).sections).not.toContain("step-up");
  });

  it("reviews the attempt from the base its merge into the topic's branch had, plain and continued", async () => {
    for (const args of ["T 7", "T 7 --continue"]) {
      const { text, sections } = await slice(args, rerun);
      expect(inOrder(sections, "rerun", "brief")).toBe(true);
      expect(text).toContain(`git log --oneline ${before}..sonnet-attempt/T/7`);
    }
  });

  it("has nothing to review where its attempt left no tag", async () => {
    writeFileSync(
      join(rerun.RISA_WATCH_DIR, "T/redo.jsonl"),
      [7, 1].map((n) => `${JSON.stringify({ slice: n, why: "stepped-up" })}\n`).join(""),
    );
    const { sections } = await slice("T 1", rerun);
    expect(sections).not.toContain("rerun");
  });
});

// A slice whose code is in another project: its Repo names one a machine config lists beside the home.
describe("a slice in a side project", () => {
  /** @type {string} */ let side;
  /** @type {Record<string, string>} */ let env;
  beforeAll(() => {
    side = join(repo.root, "side");
    mkdirSync(side, { recursive: true });
    const base = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const prefixes = { ...base.branches.prefixes, prd: "feature/", slice: "task/" };
    const commands = { ...base.commands, check: "npm run verify", format: "npx biome format --write" };
    writeFileSync(
      join(side, "risa.json"),
      JSON.stringify({ ...base, name: "side", branches: { ...base.branches, prefixes }, commands }),
    );
    const machine = join(repo.root, "machine-side.json");
    writeFileSync(
      machine,
      JSON.stringify({ repos: [{ path: repo.main }, { path: side, work: true }], flavor: "none" }),
    );
    env = { RISA_MACHINE_CONFIG: machine };
  });

  it("names the side's worktree, branches, check and formatter, and this topic's own command", async () => {
    const { text, sections } = await slice("T 5", env);
    const risa = join(repo.main, "bin/risa");
    expect(sections).toContain("side");
    for (const said of [
      `${side}/.loops/fixture-T-5`,
      "task/fixture-T/5",
      "feature/fixture-T",
      `${risa} check`,
      `${risa} job run`,
      `\`${risa} report "`,
      "npm run verify",
      "npx biome format --write",
      "feat(fixture-T)",
      // Its items live in the home's backlog: its note runs from the home's worktree.
      `(cd ${repo.main} && pnpm backlog note`,
      "Side text.",
    ])
      expect(text).toContain(said);
    for (const home of ["prd/T", "pnpm prd"]) expect(text).not.toContain(home);
  });

  it("continued, takes its slot on the side's worktree, not the home's (RISA-2912)", async () => {
    const queue = join(repo.root, "queue-side");
    // The tests turn the load gate off, and with it the budget: on again here.
    const budget = { RISA_LOAD_GATE: "", RISA_MAX_SLICES: "1", RISA_SLICE_QUEUE: queue };
    expect((await slice("T 5 --continue", { ...env, ...budget })).sections).toContain("continue");
    expect(readClaims(queue).map((c) => c.path)).toEqual([slicePath(join(side, ".loops/fixture-T-5"))]);
  });

  it("leaves a home slice of the same plan in the home", async () => {
    const { text, sections } = await slice("T 1", env);
    expect(sections).not.toContain("side");
    expect(text).toContain("pnpm prd check");
    for (const other of ["fixture-T", "(cd "]) expect(text).not.toContain(other);
  });

  it("refuses a project that isn't here", async () => {
    expect(await refused("T 6", env)).toContain(
      `slice: ${env.RISA_MACHINE_CONFIG} lists no repo named "nowhere"`,
    );
  });
});

it("the printed format step runs no formatter with no file changed, and gives it the changed ones (RISA-2384)", async () => {
  const step = /`([^`]*--diff-filter=d prd\/T[^`]*)`/.exec((await slice("T 1")).text)?.[1] ?? "";
  expect(step).not.toBe("");
  const dir = promptRepo(testTempDir("format-step-"), { "a.mjs": "1\n" });
  // The fixture's formatter is `pnpm exec …`: a stand-in that logs its files, then reads stdin to its end.
  const log = join(dir.root, "format-step.log");
  dir.git("branch", "prd/T");
  const run = () =>
    runGroup("bash", ["-c", `pnpm() { echo "$@" >> '${log}'; cat; }\n${step}`], { cwd: dir.main }).status;
  expect(run()).toBe(0);
  expect(existsSync(log)).toBe(false);
  writeFileSync(join(dir.main, "a.mjs"), "2\n");
  expect(run()).toBe(0);
  expect(readFileSync(log, "utf8").trim().split(" ").at(-1)).toBe("a.mjs");
});
