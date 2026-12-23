// The prompts of a topic's planner, orchestrator and builder (./topic-prompt.ts): which facts they are
// given, from the topic's row, its plan files, where those are kept and this machine's lander, by the
// sections each turns on and the values it carries, never its words (RISA-2879). What each fact turns
// on: ../roles/prompt.test.mjs.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CITATION, NOT_HANDBOOK, sectionHeadings } from "../checks/docs-headings.ts";
import { loadConfig } from "../config/config.ts";
import { landerDir, writeMarker } from "../dispatch/lander-store.ts";
import { pull } from "../planning/plan-copy.ts";
import { writePlans } from "../planning/plan-home.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { promptRepo } from "./prompt-fixture.ts";
import { topicPrompt } from "./topic-prompt.ts";

const PLAN = "# Plan\n\n## Slice 1: A\n\nStack: no · Reads: none · Tests: unit\n";
const PARTS = "# Plan\n\n## Part 1: A\n\nText.\n";
const CARD = (/** @type {string} */ state) =>
  `# PRD\n\n## Card\n\n${state}\n\n> **What it does:** lights a \`lamp\` & {{more}}.\n>\n> **Won't do:** wicks.\n\n## Decisions\n`;
/** Topic → its row's flags. */
const ROWS = {
  T: "design",
  fast: "design-fable",
  code: "code-skeptic-fable",
  draft: "plan-skeptic-fable",
  both: "skeptic-fable",
  steady: "standing",
  run: "standing, lander",
  lamp: "builder",
  smudged: "builder",
  bare: "builder",
  "fixes-lamp": "standing, builder",
  "fixes-wick": "standing",
};

/** @type {import("./prompt-fixture.ts").PromptRepo} */ let repo;
/** @type {string[]} */ let said;
const cwd = process.cwd();

beforeAll(() => {
  const files = Object.fromEntries(Object.keys(ROWS).map((t) => [`plans/${t}-plan.md`, PLAN]));
  repo = promptRepo(
    tempDir("topic-prompt-"),
    {
      ...files,
      "plans/T-prd.md": "# PRD: T\n",
      "plans/lamp-prd.md": CARD('Ask a12 · answered: "Go"'),
      "plans/smudged-prd.md": CARD("Answered, somehow"),
      "plans/bare-prd.md": "# PRD: bare\n",
      "plans/unrowed-plan.md": PARTS,
      "plans/torn.md": "# Backlog\n\n## PRDs\n\n| Torn |\n| --- |\n",
    },
    ROWS,
  );
  repo.git("branch", "prd/unrowed");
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

/** @param {"orchestrator" | "plan"} kind @param {string} args @param {Record<string, string>} env */
const make = (kind, args, env) => topicPrompt(kind, args.split(" "), { ...repo.env, ...env });
const session = (/** @type {string} */ args, env = {}) => make("orchestrator", args, env);
const plan = (/** @type {string} */ args, env = {}) => make("plan", args, env);

describe("which prompt a topic's session has", () => {
  it("is its builder's by the row, and by the plan's shape where no row can be read (RISA-4686)", () => {
    expect(session("lamp").sections[0]).toBe("builder");
    expect(session("fixes-lamp").sections).toEqual(expect.arrayContaining(["builder", "fixes-builder"]));
    for (const topic of ["T", "fixes-wick"]) expect(session(topic).sections[0]).toBe("orchestrator");
    expect(said).toEqual([]);
    const unread = repo.configured("unread", (c) => (c.paths.backlog = "plans/torn.md"));
    expect(session("unrowed", unread).sections[0]).toBe("builder");
    expect(said).toEqual([expect.stringContaining("unrowed")]);
  });

  it("refuses what neither takes", () => {
    expect(() => session("T --bogus")).toThrow("orchestrator takes --auto and --resume, not --bogus");
    expect(() => session("lamp --bogus")).toThrow("--bogus");
    expect(() => session("")).toThrow("orchestrator <topic>");
    expect(() => plan("")).toThrow("plan <topic>");
  });
});

describe("the orchestrator", () => {
  it("is attended and fresh, unattended or taking over by its flags, in either order", () => {
    expect(session("T").sections.slice(-2)).toEqual(["attended", "ask-first"]);
    expect(session("T --auto").sections).toContain("run-through");
    expect(session("T --resume").sections).toEqual(expect.arrayContaining(["resume", "attended"]));
    expect(session("T --resume --auto")).toEqual(session("T --auto --resume"));
  });

  it("names its plan files, its slices' worktrees and the backlog session by the main checkout's folder", () => {
    const { text } = session("T --resume");
    for (const said of [
      "orchestrator start T",
      "plans/T-prd.md",
      "plans/T-plan.md",
      `${repo.main}/.loops/T-<n>`,
      "`main-<n>`",
      "backlog (fixture)",
    ])
      expect(text).toContain(said);
    expect(session("steady").text).toContain("(there's no plans/steady-prd.md: the plan is the whole spec)");
  });

  it("reviews by its row: a standing one's pull request, another's code, on the model it names", () => {
    expect(session("steady").sections).toContain("standing");
    expect(session("steady").sections).not.toContain("code-review");
    for (const topic of ["T", "draft"]) {
      expect(session(topic).sections).toContain("code-review");
      expect(session(topic).text).not.toContain('model: "fable"');
    }
    for (const topic of ["fast", "code", "both"]) expect(session(topic).text).toContain('model: "fable"');
  });

  it("leaves its waves to the lander by its row, or holds them by this machine's marker alone", () => {
    const waves = (/** @type {string} */ topic) =>
      session(topic).sections.filter((s) => ["lander", "lander-hold", "standing", "code-review"].includes(s));
    const mark = (/** @type {string} */ topic) =>
      writeMarker(topic, { wave: 2, startedAt: "2026-01-01T00:00:00Z" }, { cwd: repo.main, env: {} });
    expect(waves("run")).toEqual(["lander", "standing"]);
    mark("run");
    mark("steady");
    expect(waves("run")).toEqual(["lander", "standing"]);
    expect(waves("steady")).toEqual(["lander-hold"]);
    // A marker that can't be read holds them all the same.
    writeFileSync(join(landerDir({ cwd: repo.main, env: {} }), "steady.json"), "{");
    expect(waves("steady")).toEqual(["lander-hold"]);
    expect(waves("T")).toEqual(["code-review"]);
  });
});

describe("the builder", () => {
  it("carries its PRD's card word for word", () => {
    const { text, sections } = session("lamp --auto");
    expect(sections).toContain("card");
    expect(text).toContain("**What it does:** lights a `lamp` & {{more}}.\n\n**Won't do:** wicks.");
    expect(said).toEqual([]);
  });

  it("is sent to a card that can't be read, which stderr says too, and has none where its PRD has none", () => {
    expect(session("smudged").sections).toContain("bad-card");
    expect(said).toEqual([expect.stringContaining("smudged's card can't be read from its PRD")]);
    said = [];
    for (const topic of ["bare", "fixes-lamp"]) expect(session(topic).sections).toContain("no-card");
    expect(said).toEqual([]);
  });
});

describe("the planner", () => {
  it("has its ids by value, a former prefix's as the current one's, and refuses any other", () => {
    expect(plan("T B-1 B-2").text).toContain("B-1 B-2");
    expect(plan("T --auto B-1")).toEqual(plan("T B-1 --auto"));
    const env = repo.configured("former", (c) =>
      Object.assign(c.backlog, { idPrefix: "RISA", formerIdPrefix: "B", zoneOverflowItem: "RISA-750" }),
    );
    expect(plan("T B-1 RISA-2", env).text).toContain("RISA-1 RISA-2");
    expect(() => plan("T C-1", env)).toThrow("plan takes --auto and RISA-<n> ids, not C-1");
    expect(() => plan("T --resume")).toThrow("not --resume");
  });

  it("plans parts for a builder topic", () => {
    expect(plan("lamp").sections).toContain("builder");
    expect(plan("T").sections).not.toContain("builder");
  });

  it("has the review's checklist, or goes without it where the project has no preferences (RISA-1661)", () => {
    expect(plan("T").sections).toContain("checklist");
    expect(said).toEqual([]);
    const env = repo.configured("no-preferences", () => {});
    expect(plan("T", env).sections).not.toContain("checklist");
    expect(said).toEqual([expect.stringMatching(/^prompt: the plan's checklist is left out: \S/)]);
  });

  it("names the model its review runs on by its row (RISA-2207, RISA-2677)", () => {
    for (const topic of ["T", "code"]) expect(plan(topic).text).not.toContain('model: "fable"');
    for (const topic of ["fast", "draft", "both"]) expect(plan(topic).text).toContain('model: "fable"');
  });

  it("cites only headings the planner's handbook has (RISA-1435)", () => {
    const headings = sectionHeadings(readFileSync(new URL("../docs/planner.md", import.meta.url), "utf8"));
    const cited = [...plan("T --auto B-1").text.matchAll(CITATION)].map((m) => m[1]);
    expect(cited.length).toBeGreaterThan(0);
    expect(cited.filter((s) => !NOT_HANDBOOK.has(s) && !headings.has(s))).toEqual([]);
  });
});

// A project that keeps its plans in the store (inbox.planning): `kept` is pulled and saved, `edited`
// pulled and changed since, `new` has nothing written yet, and T is still the repo's own.
describe("a topic whose plan is kept in the store", () => {
  /** @type {{ on: Record<string, string>, off: Record<string, string> }} */ let store;
  beforeAll(() => {
    const remote = join(repo.root, "store.git");
    expect(runGroup("git", ["init", "-q", "--bare", remote]).status).toBe(0);
    const identity = {
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
    };
    const clones = { ...identity, RISA_INBOX_STORE: join(repo.root, "clones") };
    const planning = (/** @type {boolean} */ on) =>
      repo.configured(`planning-${on}`, (c) => (c.inbox = { ...c.inbox, repo: remote, planning: on }));
    store = { on: { ...clones, ...planning(true) }, off: { ...clones, ...planning(false) } };
    const env = { ...repo.env, ...store.on };
    const { config } = loadConfig({ path: store.on.RISA_CONFIG, env });
    for (const topic of ["kept", "edited"]) {
      writePlans(config, topic, () => ({ prd: `# PRD: ${topic}\n`, plan: PLAN }), "plans", {
        env,
        log: () => {},
      });
      pull(config, topic, repo.main, { env });
    }
    writeFileSync(join(repo.main, "plans/edited-plan.md"), `${PLAN}\nMore.\n`);
    pull(config, "new", repo.main, { env, fresh: true });
  });
  const saves = (/** @type {string} */ topic) => `backlog plans save ${topic} -m`;

  it("is saved there, by its planner in a detached checkout, its copy saved, edited or not begun", () => {
    for (const topic of ["kept", "edited"]) {
      expect(session(topic, store.on).text, topic).toContain(saves(topic));
      expect(plan(topic, store.on).text, topic).toContain(saves(topic));
    }
    for (const topic of ["kept", "edited", "new"])
      expect(plan(topic, store.on).sections, topic).toEqual(
        expect.arrayContaining(["store-planner", "store-topic"]),
      );
  });

  it("is a repo topic with its files committed, and with the setting off", () => {
    for (const { text, sections } of [
      session("T", store.on),
      plan("T", store.on),
      session("kept", store.off),
      plan("kept", store.off),
    ]) {
      expect(text).not.toContain("plans save");
      expect(sections).not.toContain("store-planner");
    }
  });

  it("has its planner save a preference there too", () => {
    expect(plan("kept", store.on).text).toContain("backlog prefs save -m");
    expect(plan("kept", store.off).text).not.toContain("backlog prefs");
  });

  it("opens its planner without the checklist while the store can't be reached and has no copy here", () => {
    const gone = repo.configured("planning-gone", (c) => {
      c.inbox = { ...c.inbox, repo: join(repo.root, "gone.git"), planning: true };
    });
    const { sections } = plan("T", { ...store.on, ...gone });
    expect(sections).toContain("plan");
    expect(sections).not.toContain("checklist");
    expect(said).toContainEqual(expect.stringMatching(/^prompt: the plan's checklist is left out: \S/));
  });
});
