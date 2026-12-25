// The prompts of a topic's planner, orchestrator and builder (./topic-prompt.ts): which facts they are
// given, from the topic's row, its plan files, where those are kept and this machine's lander, by the
// sections each turns on and the values it carries, never its words (RISA-2879). What each fact turns
// on: ../roles/prompt.test.mjs.
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CITATION, NOT_HANDBOOK, sectionHeadings } from "../checks/docs-headings.ts";
import { promptSources } from "../commands/prompt-sources.ts";
import { loadConfig, planningStore } from "../config/config.ts";
import { landerDir, writeMarker } from "./lander-store.ts";
import { pullPlan as pull, writePlans } from "../planning/door.ts";
import { planPath } from "../planning/plan-home.ts";
import { storeFor } from "../store/private-store-write.ts";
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
  afar: "builder",
};

/** @type {import("./prompt-fixture.ts").PromptRepo} */ let repo;
/** @type {string[]} */ let said;
const cwd = process.cwd();

beforeAll(() => {
  const here = Object.keys(ROWS).filter((t) => t !== "afar");
  const files = Object.fromEntries(here.map((t) => [`plans/${t}-plan.md`, PLAN]));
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
const make = (kind, args, env) => topicPrompt(kind, args.split(" "), { ...repo.env, ...env }, promptSources);
const session = (/** @type {string} */ args, env = {}) => make("orchestrator", args, env);
const plan = (/** @type {string} */ args, env = {}) => make("plan", args, env);

describe("which prompt a topic's session has", () => {
  it("is its builder's by the row, and by the plan's shape where no row can be read (RISA-4686)", async () => {
    expect((await session("lamp")).sections[0]).toBe("builder");
    expect((await session("fixes-lamp")).sections).toEqual(
      expect.arrayContaining(["builder", "fixes-builder"]),
    );
    for (const topic of ["T", "fixes-wick"]) expect((await session(topic)).sections[0]).toBe("orchestrator");
    expect(said).toEqual([]);
    const unread = repo.configured("unread", (c) => (c.paths.backlog = "plans/torn.md"));
    expect((await session("unrowed", unread)).sections[0]).toBe("builder");
    expect(said).toEqual([expect.stringContaining("unrowed")]);
  });

  it("refuses what neither takes", async () => {
    await expect(session("T --bogus")).rejects.toThrow("orchestrator takes --auto and --resume, not --bogus");
    await expect(session("lamp --bogus")).rejects.toThrow("--bogus");
    await expect(session("")).rejects.toThrow("orchestrator <topic>");
    await expect(plan("")).rejects.toThrow("plan <topic>");
  });
});

describe("the orchestrator", () => {
  it("is attended and fresh, unattended or taking over by its flags, in either order", async () => {
    expect((await session("T")).sections.slice(-2)).toEqual(["attended", "ask-first"]);
    expect((await session("T --auto")).sections).toContain("run-through");
    expect((await session("T --resume")).sections).toEqual(expect.arrayContaining(["resume", "attended"]));
    expect(await session("T --resume --auto")).toEqual(await session("T --auto --resume"));
  });

  it("names its plan files, its slices' worktrees and the backlog session by the main checkout's folder", async () => {
    const { text } = await session("T --resume");
    for (const said of [
      "orchestrator start T",
      "plans/T-prd.md",
      "plans/T-plan.md",
      `${repo.main}/.loops/T-<n>`,
      "`main-<n>`",
      "backlog (fixture)",
    ])
      expect(text).toContain(said);
    expect((await session("steady")).text).toContain(
      "(there's no plans/steady-prd.md: the plan is the whole spec)",
    );
  });

  it("reviews by its row: a standing one's pull request, another's code, by a skeptic's run that picks its own model", async () => {
    expect((await session("steady")).sections).toContain("standing");
    expect((await session("steady")).sections).not.toContain("code-review");
    for (const topic of ["T", "draft", "fast", "code", "both"]) {
      const { sections, text } = await session(topic);
      expect(sections).toContain("code-review");
      // Whatever the row's flags, the prompt names no model: the run reads the row itself.
      expect(text).toContain("skeptic run --kind code");
      expect(text).not.toMatch(/model: "|subagent_type/);
    }
  });

  it("leaves its waves to the lander by its row, or holds them by this machine's marker alone", async () => {
    const waves = async (/** @type {string} */ topic) =>
      (await session(topic)).sections.filter((s) =>
        ["lander", "lander-hold", "standing", "code-review"].includes(s),
      );
    const mark = (/** @type {string} */ topic) =>
      writeMarker(topic, { wave: 2, startedAt: "2026-01-01T00:00:00Z" }, { cwd: repo.main, env: {} });
    expect(await waves("run")).toEqual(["lander", "standing"]);
    mark("run");
    mark("steady");
    expect(await waves("run")).toEqual(["lander", "standing"]);
    expect(await waves("steady")).toEqual(["lander-hold"]);
    // A marker that can't be read holds them all the same.
    writeFileSync(join(landerDir({ cwd: repo.main, env: {} }), "steady.json"), "{");
    expect(await waves("steady")).toEqual(["lander-hold"]);
    expect(await waves("T")).toEqual(["code-review"]);
  });
});

describe("the builder", () => {
  it("carries its PRD's card word for word", async () => {
    const { text, sections } = await session("lamp --auto");
    expect(sections).toContain("card");
    expect(text).toContain("**What it does:** lights a `lamp` & {{more}}.\n\n**Won't do:** wicks.");
    expect(said).toEqual([]);
  });

  it("is sent to a card that can't be read, which stderr says too, and has none where its PRD has none", async () => {
    expect((await session("smudged")).sections).toContain("bad-card");
    expect(said).toEqual([expect.stringContaining("smudged's card can't be read from its PRD")]);
    said = [];
    for (const topic of ["bare", "fixes-lamp"]) expect((await session(topic)).sections).toContain("no-card");
    expect(said).toEqual([]);
  });
});

describe("the planner", () => {
  it("has its ids by value, a former prefix's as the current one's, and refuses any other", async () => {
    expect((await plan("T B-1 B-2")).text).toContain("B-1 B-2");
    expect(await plan("T --auto B-1")).toEqual(await plan("T B-1 --auto"));
    const env = repo.configured("former", (c) =>
      Object.assign(c.backlog, { idPrefix: "RISA", formerIdPrefix: "B", zoneOverflowItem: "RISA-750" }),
    );
    expect((await plan("T B-1 RISA-2", env)).text).toContain("RISA-1 RISA-2");
    await expect(plan("T C-1", env)).rejects.toThrow("plan takes --auto and RISA-<n> ids, not C-1");
    await expect(plan("T --resume")).rejects.toThrow("not --resume");
  });

  it("plans parts for a builder topic", async () => {
    expect((await plan("lamp")).sections).toContain("builder");
    expect((await plan("T")).sections).not.toContain("builder");
  });

  it("has the review's checklist, or goes without it where the project has no preferences (RISA-1661)", async () => {
    expect((await plan("T")).sections).toContain("checklist");
    expect(said).toEqual([]);
    const env = repo.configured("no-preferences", () => {});
    expect((await plan("T", env)).sections).not.toContain("checklist");
    expect(said).toEqual([expect.stringMatching(/^prompt: the plan's checklist is left out: \S/)]);
  });

  it("runs its review through the command with its topic, whose row names the model, never in the prompt", async () => {
    for (const topic of ["T", "code", "fast", "draft", "both"]) {
      const { text } = await plan(topic);
      expect(text).toContain(`skeptic run --kind plan --topic ${topic} `);
      expect(text).not.toMatch(/subagent_type|risa-plan-skeptic/);
    }
  });

  it("cites only headings the planner's handbook has (RISA-1435)", async () => {
    const headings = sectionHeadings(readFileSync(new URL("../docs/planner.md", import.meta.url), "utf8"));
    const cited = [...(await plan("T --auto B-1")).text.matchAll(CITATION)].map((m) => m[1]);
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
  it("gives a builder the card of a PRD not pulled here, from the store, and says so (RISA-4700)", async () => {
    const env = { ...repo.env, ...store.on };
    const { config } = loadConfig({ path: store.on.RISA_CONFIG, env });
    const files = { prd: CARD('Ask a12 · answered: "Go"'), plan: PARTS };
    writePlans(config, "afar", () => files, "plans", { env, log: () => {} });
    // Its row is the store's too, as the project's backlog is.
    const home = /** @type {NonNullable<ReturnType<typeof planningStore>>} */ (planningStore(config));
    const rows = readFileSync(join(repo.main, "plans/backlog.md"), "utf8");
    storeFor(home.repo, { env }).writeFiles([home.backlog], () => ({ [home.backlog]: rows }), "rows", {
      log: () => {},
    });
    const { sections, text } = await session("afar", store.on);
    expect(sections).toContain("card");
    expect(text).toContain("lights a `lamp`");
    expect(said).toContainEqual(expect.stringContaining("backlog plans pull afar"));
  });

  it("never says a builder has no card when its PRD can't be read, its row and plan whole (RISA-5421)", async () => {
    const own = { ...store.on, RISA_INBOX_STORE: join(repo.root, "clones-torn") };
    const env = { ...repo.env, ...own };
    const { config } = loadConfig({ path: own.RISA_CONFIG, env });
    const home = /** @type {NonNullable<ReturnType<typeof planningStore>>} */ (planningStore(config));
    // The clone is made by a read of the rows alone; then the PRD's text is lost from it.
    expect(storeFor(home.repo, { env }).read(home.backlog)).toContain("afar");
    const clone = join(own.RISA_INBOX_STORE, readdirSync(own.RISA_INBOX_STORE)[0]);
    const at = `refs/remotes/origin/main:${planPath(config, "afar", "prd")}`;
    const id = runGroup("git", ["-C", clone, "rev-parse", at], { encoding: "utf8" }).stdout.trim();
    rmSync(join(clone, "objects", id.slice(0, 2), id.slice(2)));
    const { sections } = await session("afar", own);
    expect(sections).toContain("bad-card");
    expect(sections).not.toContain("no-card");
    expect(said).toContainEqual(expect.stringContaining("PRD can't be read from the store"));
  });

  it("never says a topic has no PRD while the store can't be read (RISA-4700)", async () => {
    const gone = repo.configured("planning-unread", (c) => {
      c.inbox = { ...c.inbox, repo: join(repo.root, "nowhere.git"), planning: true };
    });
    const { config } = loadConfig({ path: gone.RISA_CONFIG, env: { ...repo.env, ...store.on, ...gone } });
    expect(planningStore(config)).not.toBeNull();
    const { text } = await session("afar", { ...store.on, ...gone });
    expect(text).not.toContain("there's no plans/afar-prd.md");
    expect(said).toContainEqual(expect.stringContaining("where afar's plan is kept can't be read"));
  });

  const saves = (/** @type {string} */ topic) => `backlog plans save ${topic} -m`;

  it("is saved there, by its planner in a detached checkout, its copy saved, edited or not begun", async () => {
    for (const topic of ["kept", "edited"]) {
      expect((await session(topic, store.on)).text, topic).toContain(saves(topic));
      expect((await plan(topic, store.on)).text, topic).toContain(saves(topic));
    }
    for (const topic of ["kept", "edited", "new"])
      expect((await plan(topic, store.on)).sections, topic).toEqual(
        expect.arrayContaining(["store-planner", "store-topic"]),
      );
  });

  it("is a repo topic with its files committed, and with the setting off", async () => {
    for (const { text, sections } of [
      await session("T", store.on),
      await plan("T", store.on),
      await session("kept", store.off),
      await plan("kept", store.off),
    ]) {
      expect(text).not.toContain("plans save");
      expect(sections).not.toContain("store-planner");
    }
  });

  it("has its planner save a preference there too", async () => {
    expect((await plan("kept", store.on)).text).toContain("backlog prefs save -m");
    expect((await plan("kept", store.off)).text).not.toContain("backlog prefs");
  });

  it("opens its planner without the checklist while the store can't be reached and has no copy here", async () => {
    const gone = repo.configured("planning-gone", (c) => {
      c.inbox = { ...c.inbox, repo: join(repo.root, "gone.git"), planning: true };
    });
    const { sections } = await plan("T", { ...store.on, ...gone });
    expect(sections).toContain("plan");
    expect(sections).not.toContain("checklist");
    expect(said).toContainEqual(expect.stringMatching(/^prompt: the plan's checklist is left out: \S/));
  });
});
