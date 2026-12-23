// cost.ts: the summary, and the CLI against a
// temp projects folder (RISA_CLAUDE_PROJECTS), main checkout (RISA_MAIN) and one hub for
// the file (freshHub: a test Postgres database, else a `pglite:` folder; RISA_HUB_URL),
// which the report and the ledger read and write; another freshHub migrated short of
// cost-kinds stands in for an old hub, a dead port for a down one. Every transcript here
// is made up.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { formatCi, summarise } from "./cost.ts";
import { costFacts } from "../commands/cost-facts.ts";
import { loadConfig } from "../config/config.ts";
import { projectFolder } from "../test-support/transcripts.ts";
import { FACTS, jsonl, parseTranscript, reply, user } from "../usage/transcript-fixture.ts";
import { attribute } from "../usage/rows.ts";
import { writeLedger } from "../usage/door.ts";
import { ceilings, docMeasures, tierMeasures } from "./ceilings.ts";
import { costKindsSchema, costRows, putCostRows } from "../usage/hub-cost.ts";
import { makeRepo, sampleData } from "../sample-project/repo.mjs";
import { MIGRATIONS_DIR, connect, migrate, migrationFiles } from "../store/hub-db.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const OPUS = "claude-opus-5-5";
const HAIKU = "claude-haiku-5-5";
// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";

// The file's one hub.
const hubRoot = tempDir("cost-hub-");
let HUB = "";
let dropHub = async () => {};
beforeAll(async () => {
  ({ url: HUB, drop: dropHub } = await freshHub(hubRoot));
});
afterAll(() => dropHub());
afterAll(() => removeTemp(hubRoot));

describe("the CI turns", () => {
  // A CI run, the message reading it, and two others: half the tokens are CI's.
  const fixture = jsonl(
    reply("c1", { bash: ["cd /x && risa ci run unit --wait"] }),
    reply("c2"),
    reply("c3", { bash: ["git status"] }),
    reply("c4"),
  );

  it("summarise gives the CI tokens, their share and the tokens per run", () => {
    const s = summarise(attribute(parseTranscript(fixture, { worktree: "t" }).rows, "t", FACTS));
    expect(s.ci).toEqual({ input: 2, output: 4, cacheRead: 6, cacheWrite: 8 });
    expect(s.ciShare).toBe(0.5);
    expect(s.ciRuns).toBe(1);
    expect(formatCi("t", s)).toBe("t: CI turns 20 (50%), 1 run, 20 per run");
  });

  it("a ledger row without ci counts as not CI", () => {
    const s = summarise([
      { id: "x", model: OPUS, input: 5, output: 5, cacheRead: 0, cacheWrite: 0, line: "slice 1" },
    ]);
    expect(s).toMatchObject({
      ci: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      ciShare: 0,
      ciRuns: 0,
    });
    expect(formatCi("t", s)).toBe("t: CI turns 0 (0%), 0 runs, - per run");
  });

  it("report --ci on a temp main with one topic prints its line", () => {
    const root = tempDir("cost-ci-");
    try {
      const main = join(root, "main.repo");
      const folder = join(root, "projects", projectFolder(join(main, ".loops", "demo")));
      mkdirSync(folder, { recursive: true });
      mkdirSync(main, { recursive: true });
      writeFileSync(join(folder, "s.jsonl"), jsonl(user("go", "prd/demo"), fixture));
      const env = {
        ...process.env,
        RISA_MAIN: main,
        RISA_CLAUDE_PROJECTS: join(root, "projects"),
        RISA_HUB_URL: HUB,
      };
      const run = (...args) =>
        spawnSync(process.execPath, [join(HERE, "cost.ts"), "report", ...args], { encoding: "utf8", env });
      const line = "demo: CI turns 20 (50%), 1 run, 20 per run\n";
      expect(run("--ci")).toMatchObject({ status: 0, stderr: "", stdout: line });
      expect(run("demo", "--ci")).toMatchObject({ status: 0, stderr: "", stdout: line });
      expect(JSON.parse(run("demo", "--ci", "--json").stdout)).toMatchObject({ ciShare: 0.5, ciRuns: 1 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("summarise", () => {
  it("totals by model, each line in order", () => {
    const s = summarise([
      { id: "1", model: OPUS, input: 1, output: 1, cacheRead: 1, cacheWrite: 1, line: "slice 10" },
      { id: "2", model: HAIKU, input: 2, output: 2, cacheRead: 2, cacheWrite: 2, line: "slice 2" },
      { id: "3", model: OPUS, input: 3, output: 3, cacheRead: 3, cacheWrite: 3, line: "orchestration" },
      { id: "4", model: HAIKU, input: 4, output: 4, cacheRead: 4, cacheWrite: 4, line: "planning" },
    ]);
    expect(s.lines.map((l) => l.line)).toEqual(["planning", "orchestration", "slice 2", "slice 10"]);
    expect(s.total).toEqual({
      messages: 4,
      models: {
        [OPUS]: { input: 4, output: 4, cacheRead: 4, cacheWrite: 4 },
        [HAIKU]: { input: 6, output: 6, cacheRead: 6, cacheWrite: 6 },
      },
    });
    const one = { id: "1", model: OPUS, input: 1, output: 0, cacheRead: 0, cacheWrite: 0 };
    const lines = ["slice 2", "builder", "planning"].map((line) => ({ ...one, line }));
    expect(summarise(lines).lines.map((l) => l.line)).toEqual(["planning", "builder", "slice 2"]);
  });
});

describe("cost.ts report and ledger", () => {
  let root, main, projects, env;
  const folderOf = (worktree) => join(projects, projectFolder(join(main, ".loops", worktree)));
  const put = (path, text) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
  };
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [join(HERE, "cost.ts"), ...args], { encoding: "utf8", env });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    return r.stdout;
  };

  beforeAll(() => {
    root = tempDir("cost-");
    main = join(root, "main.repo");
    projects = join(root, "projects");
    mkdirSync(main, { recursive: true });
    env = { ...process.env, RISA_MAIN: main, RISA_CLAUDE_PROJECTS: projects, RISA_HUB_URL: HUB };
    const orch = folderOf("demo");
    // The orchestrator's session and its --continue copy, with a malformed line.
    put(join(orch, "s1.jsonl"), jsonl(user("start", "prd/demo"), reply("o1", { input: 10 }), "{oops"));
    put(
      join(orch, "s2.jsonl"),
      jsonl(user("again", "prd/demo"), reply("o1", { input: 10 }), reply("o2", { input: 5 })),
    );
    // Its subagents: slice 1 by description, slice 2 by prompt, a helper by neither.
    const subs = join(orch, "s1", "subagents");
    put(
      join(subs, "agent-a.jsonl"),
      jsonl(user("brief"), reply("a1", { output: 100 }), reply("a1", { output: 120 })),
    );
    put(join(subs, "agent-a.meta.json"), JSON.stringify({ description: "demo slice 1" }));
    put(
      join(subs, "agent-b.jsonl"),
      jsonl(user(`work in ${main}/.loops/demo-2`), reply("b1", { model: HAIKU, read: 50 })),
    );
    put(join(subs, "agent-b.meta.json"), JSON.stringify({ description: "build it" }));
    put(join(subs, "agent-c.jsonl"), jsonl(user("look around"), reply("c1", { write: 40 })));
    put(join(subs, "agent-c.meta.json"), JSON.stringify({ description: "explore" }));
    // The planner's worktree.
    put(join(folderOf("plan-demo"), "p.jsonl"), jsonl(user("plan", "plan/demo"), reply("p1", { input: 7 })));
    // Another topic whose name is demo-<n>: not demo's slice 3.
    put(join(folderOf("demo-3"), "x.jsonl"), jsonl(user("other", "prd/demo-3"), reply("x1")));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const expected = {
    planning: { [OPUS]: { input: 7, output: 2, cacheRead: 3, cacheWrite: 4 } },
    orchestration: { [OPUS]: { input: 16, output: 6, cacheRead: 9, cacheWrite: 48 } },
    "slice 1": { [OPUS]: { input: 1, output: 120, cacheRead: 3, cacheWrite: 4 } },
    "slice 2": { [HAIKU]: { input: 1, output: 2, cacheRead: 50, cacheWrite: 4 } },
  };
  const byLine = (report) => Object.fromEntries(report.lines.map((l) => [l.line, l.models]));

  it("report --json gives each line's and the total's counts", () => {
    const report = JSON.parse(cli("report", "demo", "--json"));
    expect(byLine(report)).toEqual(expected);
    expect(report.total).toEqual({
      messages: 6,
      models: {
        [OPUS]: { input: 24, output: 128, cacheRead: 15, cacheWrite: 56 },
        [HAIKU]: { input: 1, output: 2, cacheRead: 50, cacheWrite: 4 },
      },
    });
    expect(report.malformed).toBe(1);
    expect(cli("report", "demo")).toMatch(
      /^demo \(6 messages\)\n[\s\S]*slice 2\s+claude-haiku-5-5\s+1\s+2\s+50\s+4/,
    );
  });

  it("with no topic, prints one total line per topic", () => {
    expect(cli("report").trim().split("\n")).toEqual([
      expect.stringMatching(/^demo: 6 messages; claude-haiku-5-5 input 1, /),
      expect.stringMatching(
        /^demo-3: 1 messages; claude-opus-5-5 input 1, output 2, cache read 3, cache write 4$/,
      ),
    ]);
  });

  const marks = {
    a1: ["slice 1", true],
    b1: ["slice 2", true],
    c1: ["orchestration", true],
    o1: ["orchestration", false],
    o2: ["orchestration", false],
    p1: ["planning", false],
  };

  it(
    "writeLedger puts the topic's rows on a hub below cost-kinds, without their marks",
    async () => {
      const dir = testTempDir("cost-kinds-old-migrations-");
      for (const f of migrationFiles())
        if (f.n < costKindsSchema()) copyFileSync(join(MIGRATIONS_DIR, f.file), join(dir, f.file));
      const hub = await freshHub(join(testTempDir("cost-kinds-old-hub-"), "hub"), undefined, {
        migrate: false,
      });
      onTestFinished(() => hub.drop());
      const db = await connect(hub.url);
      try {
        await migrate(db, { dir });
      } finally {
        await db.end();
      }
      const old = { ...env, RISA_HUB_URL: hub.url };
      expect(writeLedger(main, "fixture", "demo", { ...costFacts(main), env: old })).toBe(6);
      const stored = costRows("fixture", { topic: "demo" }, { env: old });
      expect(stored.map((r) => [r.id, r.line, r.subagent]).sort()).toEqual(
        Object.entries(marks).map(([id, [line]]) => [id, line, null]),
      );
    },
    scaledWait(60_000),
  );

  it(
    "ledger puts the topic's rows on the hub, writing no file; run again with nothing on disk, keeps them",
    () => {
      const project = loadConfig({ env }).config.name;
      const report = cli("report", "demo");
      const json = cli("report", "demo", "--json");
      expect(cli("ledger", "demo")).toMatch(/6 messages/);
      expect(existsSync(join(main, ".loops/.cost"))).toBe(false);
      const rows = costRows(project, { topic: "demo" }, { env });
      expect(Object.fromEntries(rows.map((r) => [r.id, [r.line, r.subagent]]))).toEqual(marks);
      // The marks change nothing risa cost prints.
      expect(cli("report", "demo")).toBe(report);
      expect(cli("report", "demo", "--json")).toBe(json);
      for (const w of ["demo", "plan-demo"]) rmSync(folderOf(w), { recursive: true });
      cli("ledger", "demo");
      expect(costRows(project, { topic: "demo" }, { env })).toEqual(rows);
    },
    scaledWait(60_000),
  );
});

describe("risa cost by day and by range, from the hub", () => {
  const root = tempDir("cost-range-");
  const main = join(root, "main.repo");
  const projects = join(root, "projects");
  /** @type {NodeJS.ProcessEnv} */
  let env;
  afterAll(() => removeTemp(root));
  const run = (/** @type {string[]} */ args, e = env) =>
    spawnSync(process.execPath, [join(HERE, "cost.ts"), "report", ...args], { encoding: "utf8", env: e });
  const cli = (/** @type {string[]} */ ...args) => {
    const r = run(args);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    return r.stdout;
  };
  const json = (/** @type {string[]} */ ...args) => JSON.parse(cli(...args, "--json"));
  const row = (/** @type {string} */ id, /** @type {number} */ input, /** @type {string | null} */ at) => ({
    id,
    line: "orchestration",
    model: OPUS,
    input,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    at,
  });

  beforeAll(() => {
    env = { ...process.env, RISA_MAIN: main, RISA_CLAUDE_PROJECTS: projects, RISA_HUB_URL: HUB, HOME: root };
    const project = loadConfig({ env }).config.name;
    // The hub: tally's rows on three days and one undated.
    putCostRows(
      project,
      "tally",
      [
        row("h1", 1, "2026-11-20T10:00:00.000Z"),
        row("h2", 10, "2026-11-21T23:59:59.000Z"),
        row("h3", 100, "2026-11-22T00:00:00.000Z"),
        row("u1", 1000, null),
      ],
      { env },
    );
    // tally's live orchestrator: h2 again (on the hub too) and a new row on the 22nd.
    const folder = join(projects, projectFolder(join(main, ".loops", "tally")));
    mkdirSync(folder, { recursive: true });
    const live = (/** @type {string} */ id, /** @type {number} */ input, /** @type {string} */ at) =>
      reply(id, { input, output: 0, read: 0, write: 0, at });
    writeFileSync(
      join(folder, "s.jsonl"),
      jsonl(
        user("go", "prd/tally"),
        live("h2", 10, "2026-11-21T23:59:59.000Z"),
        live("l1", 10000, "2026-11-22T05:00:00.000Z"),
      ),
    );
    // Ledger files: tally's (its rows on the hub) and stale's (never imported).
    mkdirSync(join(main, ".loops/.cost"), { recursive: true });
    for (const t of ["tally", "stale"])
      writeFileSync(join(main, ".loops/.cost", `${t}.json`), JSON.stringify({ topic: t, rows: [] }));
  });

  const input = (/** @type {any} */ report) => report.total.models[OPUS]?.input ?? 0;

  it(
    "--day and --since/--until give exactly the matching rows' totals",
    () => {
      expect(input(json("tally", "--day", "2026-11-21"))).toBe(10);
      expect(input(json("tally", "--since", "2026-11-21", "--until", "2026-11-22"))).toBe(10110);
      expect(input(json("tally", "--since", "2026-11-22"))).toBe(10100);
      // An undated row is in no range, --until alone too.
      expect(input(json("tally", "--until", "2026-11-20"))).toBe(1);
      expect(input(json("tally", "--day", "2026-11-19"))).toBe(0);
    },
    scaledWait(60_000),
  );

  it(
    "counts a live transcript row and a hub row with the same id once",
    () => {
      const all = json("tally");
      expect(all.total.messages).toBe(5);
      expect(input(all)).toBe(11111);
    },
    scaledWait(60_000),
  );

  it(
    "--by-day prints one line per day in order, the undated last, then the not-imported line",
    () => {
      const lines = cli("tally", "--by-day").trimEnd().split("\n");
      expect(lines).toEqual([
        expect.stringMatching(/^tally 2026-11-20: 1 messages; claude-opus-5-5 input 1,/),
        expect.stringMatching(/^tally 2026-11-21: 1 messages; claude-opus-5-5 input 10,/),
        expect.stringMatching(/^tally 2026-11-22: 2 messages; claude-opus-5-5 input 10100,/),
        expect.stringMatching(/^tally undated: 1 messages; claude-opus-5-5 input 1000,/),
        "not in the hub yet: stale (risa cost import)",
      ]);
      // Every topic in total, in a range: the dated days only.
      const days = json("--by-day", "--since", "2026-11-20", "--until", "2026-11-22");
      expect(days.days.map((/** @type {any} */ d) => [d.day, d.total.messages])).toEqual([
        ["2026-11-20", 1],
        ["2026-11-21", 1],
        ["2026-11-22", 2],
      ]);
      expect(days.notImported).toEqual(["stale"]);
    },
    scaledWait(60_000),
  );

  it(
    "a dead hub: non-zero exit, the hub-down line, no table",
    () => {
      for (const args of [["tally"], ["--by-day"]]) {
        const r = run(args, { ...env, RISA_HUB_URL: DEAD });
        expect(r.status).not.toBe(0);
        expect(r.stdout).toBe("");
        expect(r.stderr.trim()).toMatch(/^cost: the hub is down, and nothing was reported: .+$/);
      }
    },
    scaledWait(60_000),
  );

  it("no hub configured: says it needs one, exit non-zero", () => {
    const r = run(["tally"], { ...env, RISA_HUB_URL: "" });
    expect(r).toMatchObject({ status: 1, stdout: "", stderr: "risa cost needs a hub (hub.url)\n" });
  });

  it("refuses a bad date and --day with --since", () => {
    expect(run(["--day", "2026-13-01"]).status).toBe(2);
    expect(run(["--day", "2026-11-20", "--since", "2026-11-20"]).status).toBe(2);
  });
});

describe("the report's size and speed numbers (RISA-2923)", () => {
  it("lists a doc over budget and a tier under its ceiling, and an unreadable source as unknown", () => {
    const root = tempDir("cost-ceilings-");
    try {
      const docs = join(root, "docs");
      mkdirSync(docs);
      mkdirSync(join(root, "ci"));
      writeFileSync(join(docs, "loop.md"), "x".repeat(50));
      writeFileSync(
        join(root, "ci/test-times.json"),
        JSON.stringify({
          ceiling: 120,
          tiers: { "core:unit": { ceiling: 20 } },
          files: { "ci/a.test.mjs": 7 },
        }),
      );
      const list = JSON.stringify([{ file: join(root, "ci/a.test.mjs"), projectName: "core:unit" }]);
      const vitest = () => ({ ok: true, out: list });
      expect(docMeasures(docs, { "loop.md": 40 })).toEqual([
        { kind: "doc-bytes", name: "loop.md", value: 50, ceiling: 40, over: true },
      ]);
      expect(tierMeasures(root, vitest)).toEqual([
        { kind: "tier-seconds", name: "core:unit", value: 7, ceiling: 20, over: false },
      ]);
      // Unreadable: no docs folder, a failing tier map, no table.
      const unknown = { value: null, over: null, why: expect.any(String) };
      expect(docMeasures(join(root, "gone"))).toEqual([expect.objectContaining(unknown)]);
      expect(tierMeasures(root, () => ({ ok: false, out: "" }))).toEqual([
        expect.objectContaining({ ...unknown, name: "core:unit", ceiling: 20 }),
      ]);
      expect(tierMeasures(docs, vitest)).toEqual([expect.objectContaining(unknown)]);
      // No prompt-length row: its ceilings are gone, so it would always be unknown (RISA-2955).
      const all = ceilings(root, { docs, vitest });
      expect(new Set(all.map((m) => m.kind))).toEqual(new Set(["doc-bytes", "tier-seconds"]));
    } finally {
      removeTemp(root);
    }
  });

  it("takes a doc's over flag from docSizes, not its own comparison (RISA-2961)", async () => {
    // Under its budget by the numbers, so only docSizes' flag can make it over.
    const row = { name: "loop.md", bytes: 1, budget: 40, over: true };
    vi.resetModules();
    vi.doMock("../docs-budget.ts", () => ({ BUDGETS: {}, docSizes: () => [row] }));
    try {
      const fresh = await import("./ceilings.ts");
      expect(fresh.docMeasures("docs")).toEqual([expect.objectContaining({ name: "loop.md", over: true })]);
    } finally {
      vi.doUnmock("../docs-budget.ts");
      vi.resetModules();
    }
  });
});

describe("risa cost --items lane-hours with a range edge inside a run (RISA-2248)", () => {
  const root = tempDir("cost-items-edge-");
  const main = join(root, "main.repo");
  /** @type {NodeJS.ProcessEnv} */
  let env;
  afterAll(() => removeTemp(root));
  const hours = (/** @type {string[]} */ ...range) => {
    const r = runGroup(process.execPath, [join(HERE, "cost.ts"), "report", "--items", "--json", ...range], {
      encoding: "utf8",
      env,
      cwd: main,
    });
    expect(r).toMatchObject({ status: 0, stderr: "" });
    return Math.round(JSON.parse(r.stdout).review.featureHours * 60);
  };

  beforeAll(() => {
    const items = (/** @type {string} */ name) => `# ${name}\n\n## Items\n`;
    makeRepo(main, {
      files: { ...sampleData(), "work/backlog.md": items("Backlog"), "work/archive.md": items("Archive") },
    });
    env = {
      ...process.env,
      RISA_MAIN: main,
      RISA_CONFIG: join(main, "risa.json"),
      RISA_CLAUDE_PROJECTS: join(root, "projects"),
      RISA_HUB_URL: HUB,
      HOME: root,
    };
    mkdirSync(join(root, "projects"), { recursive: true });
    const project = loadConfig({ path: env.RISA_CONFIG }).config.name;
    // One run of a feature topic: two minutes before midnight, three after.
    const times = [
      "2026-11-21T23:58:00Z",
      "2026-11-21T23:59:00Z",
      "2026-11-22T00:01:00Z",
      "2026-11-22T00:03:00Z",
    ];
    putCostRows(
      project,
      "orchard",
      times.map((at, i) => ({
        id: `e${i}`,
        line: "orchestration",
        model: OPUS,
        input: 1,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        at,
      })),
      { env },
    );
  });

  it(
    "counts the run's in-range minutes, the whole run cut at the edge",
    () => {
      expect(hours("--since", "2026-11-21", "--until", "2026-11-22")).toBe(5);
      expect(hours("--since", "2026-11-22")).toBe(3);
      expect(hours("--until", "2026-11-21")).toBe(2);
      expect(hours("--since", "2026-11-23")).toBe(0);
    },
    scaledWait(60_000),
  );
});

describe("cost.ts report import and a broken machine config", () => {
  const root = tempDir("cost-forms-");
  const main = join(root, "main.repo");
  afterAll(() => removeTemp(root));
  const cli = (/** @type {string[]} */ args, /** @type {NodeJS.ProcessEnv} */ env) =>
    runGroup(process.execPath, [join(HERE, "cost.ts"), ...args], {
      encoding: "utf8",
      env: { ...process.env, RISA_MAIN: main, HOME: root, ...env },
    });

  it(
    "import says each ledger file's rows and how many are dated; a dead hub is told, nothing imported",
    () => {
      const row = {
        id: "f1",
        model: OPUS,
        input: 1,
        output: 2,
        cacheRead: 3,
        cacheWrite: 4,
        line: "planning",
      };
      const env = { RISA_CLAUDE_PROJECTS: join(root, "projects") };
      mkdirSync(join(main, ".loops/.cost"), { recursive: true });
      mkdirSync(env.RISA_CLAUDE_PROJECTS);
      writeFileSync(join(main, ".loops/.cost/coffee.json"), JSON.stringify({ topic: "coffee", rows: [row] }));
      const dead = cli(["report", "import"], { ...env, RISA_HUB_URL: DEAD });
      expect([dead.status, dead.stdout]).toEqual([1, ""]);
      expect(dead.stderr.trim()).toMatch(
        /^cost: the hub is down, and nothing was imported: the cost rows are kept on it \(.+\)$/,
      );
      expect(cli(["report", "import"], { ...env, RISA_HUB_URL: HUB })).toMatchObject({
        status: 0,
        stderr: "",
        stdout: "coffee: 1 rows, 0 dated\n",
      });
    },
    scaledWait(60_000),
  );

  it("a broken machine config fails the report and the ledger, naming it", () => {
    const broken = join(root, "broken.json");
    writeFileSync(broken, "{ not json");
    for (const args of [["report", "demo"], ["report"], ["ledger", "demo"]]) {
      const r = cli(args, { RISA_MACHINE_CONFIG: broken, RISA_CLAUDE_PROJECTS: "", RISA_HUB_URL: DEAD });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(broken);
    }
  });
});
