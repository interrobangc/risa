// cost.ts: the pure parser, attribution, merge and summary, and the CLI against a
// temp projects folder (RISA_CLAUDE_PROJECTS), main checkout (RISA_MAIN) and one hub for
// the file (freshHub: a test Postgres database, else a `pglite:` folder; RISA_HUB_URL),
// which the report and the ledger read and write; another freshHub migrated short of
// cost-kinds stands in for an old hub, a dead port for a down one. Every transcript here
// is made up.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  BUILDER_OPENING,
  CI_COMMAND,
  ORCHESTRATOR_OPENING,
  attribute,
  collect,
  findTopics,
  folderTopic,
  formatCi,
  isTopic,
  mergeRows,
  summarise,
  writeLedger,
} from "./cost.ts";
import { loadConfig } from "../config/config.ts";
import { projectFolder } from "../test-support/transcripts.mjs";
import { parseTranscript } from "./transcript-fixture.mjs";
import { ceilings, docMeasures, tierMeasures } from "./ceilings.ts";
import { costKindsSchema, costRows, putCostRows } from "./hub-cost.ts";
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

/** An assistant line of message ID (at time AT when given). */
const reply = (
  id,
  { model = OPUS, input = 1, output = 2, read = 3, write = 4, branch = "", bash = [], at = "" } = {},
) =>
  JSON.stringify({
    type: "assistant",
    ...(at ? { timestamp: at } : {}),
    ...(branch ? { gitBranch: branch } : {}),
    message: {
      id,
      model,
      role: "assistant",
      ...(bash.length
        ? {
            content: bash.map((command, i) => ({
              type: "tool_use",
              id: `${id}-t${i}`,
              name: "Bash",
              input: { command },
            })),
          }
        : {}),
      usage: {
        input_tokens: input,
        output_tokens: output,
        cache_read_input_tokens: read,
        cache_creation_input_tokens: write,
      },
    },
  });
const user = (text, branch = "") =>
  JSON.stringify({
    type: "user",
    ...(branch ? { gitBranch: branch } : {}),
    message: { role: "user", content: text },
  });
const jsonl = (...lines) => `${lines.join("\n")}\n`;

describe("parseTranscript", () => {
  it("counts a message streamed over three lines once, its last line winning", () => {
    const { rows } = parseTranscript(
      jsonl(reply("m1", { output: 1 }), reply("m1", { output: 5 }), reply("m1", { output: 9 })),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "m1",
      model: OPUS,
      input: 1,
      output: 9,
      cacheRead: 3,
      cacheWrite: 4,
    });
  });

  it("counts malformed lines and skips them", () => {
    const p = parseTranscript(jsonl(reply("m1"), "{not json", "", "[1,", reply("m2")));
    expect(p.malformed).toBe(2);
    expect(p.rows.map((r) => r.id)).toEqual(["m1", "m2"]);
  });

  it("keeps the first prompt, and leaves out synthetic replies", () => {
    const p = parseTranscript(
      jsonl(user("go", "prd/t"), reply("m1", { model: "<synthetic>" }), reply("m2")),
      {
        file: "f",
        worktree: "t",
        agent: true,
        description: "t slice 3",
      },
    );
    expect(p).toMatchObject({ prompt: "go" });
    expect(p.rows).toEqual([
      expect.objectContaining({
        id: "m2",
        file: "f",
        worktree: "t",
        subagent: true,
        description: "t slice 3",
      }),
    ]);
  });
});

describe("the CI turns", () => {
  // A CI run, the message reading it, and two others: half the tokens are CI's.
  const fixture = jsonl(
    reply("c1", { bash: ["cd /x && risa ci run unit --wait"] }),
    reply("c2"),
    reply("c3", { bash: ["git status"] }),
    reply("c4"),
  );

  it("marks a CI command's message and the next one, counting the runs", () => {
    const { rows } = parseTranscript(fixture);
    expect(rows.map((r) => [r.id, !!r.ci, r.runs ?? 0])).toEqual([
      ["c1", true, 1],
      ["c2", true, 0],
      ["c3", false, 0],
      ["c4", false, 0],
    ]);
  });

  it("counts a land as a run, and marks a sync or a gate without one", () => {
    const { rows } = parseTranscript(
      jsonl(
        reply("l1", { bash: ["risa land"] }),
        reply("l2", { bash: ["git log -1"] }),
        reply("l3", { bash: ["loops/prd.sh sync"] }),
        reply("l4"),
        reply("l5", { bash: ["git status"] }),
      ),
    );
    expect(rows.map((r) => [r.id, !!r.ci, r.runs ?? 0])).toEqual([
      ["l1", true, 1],
      ["l2", true, 0],
      ["l3", true, 0],
      ["l4", true, 0],
      ["l5", false, 0],
    ]);
    for (const c of ["risa ci gate unit", "risa ci status", "risa sync"])
      expect(CI_COMMAND.test(c)).toBe(true);
    for (const c of ["git status", "pnpm check", "risa cost"]) expect(CI_COMMAND.test(c)).toBe(false);
  });

  it("keeps the marks through attribute and the ledger's merge", () => {
    const rows = mergeRows(attribute(parseTranscript(fixture, { worktree: "t" }).rows, "t"));
    expect(rows.find((r) => r.id === "c1")).toMatchObject({ ci: true, runs: 1 });
    expect(rows.find((r) => r.id === "c3")).not.toHaveProperty("ci");
  });

  it("summarise gives the CI tokens, their share and the tokens per run", () => {
    const s = summarise(attribute(parseTranscript(fixture, { worktree: "t" }).rows, "t"));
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

describe("attribute", () => {
  const rows = (text, opts) => parseTranscript(text, opts).rows;
  it("goes by description, then prompt, else orchestration; plan- is planning", () => {
    const out = attribute(
      [
        ...rows(jsonl(reply("a")), { worktree: "t", agent: true, description: "t slice 2" }),
        ...rows(jsonl(user("worktree /x/.loops/t-4 is yours"), reply("b")), { worktree: "t", agent: true }),
        ...rows(jsonl(user("review the diff"), reply("c")), {
          worktree: "t",
          agent: true,
          description: "review",
        }),
        ...rows(jsonl(reply("d")), { worktree: "t" }),
        ...rows(jsonl(reply("e")), { worktree: "plan-t", agent: true, description: "slice 1" }),
        ...rows(jsonl(reply("f")), { worktree: "t-5" }),
        // Another topic's worktree named in a prompt isn't a slice of this one.
        ...rows(jsonl(user("see .loops/t-2-1"), reply("g")), { worktree: "t", agent: true }),
      ],
      "t",
    );
    expect(Object.fromEntries(out.map((r) => [r.id, r.line]))).toEqual({
      a: "slice 2",
      b: "slice 4",
      c: "orchestration",
      d: "orchestration",
      e: "planning",
      f: "slice 5",
      g: "orchestration",
    });
    expect(Object.keys(out[0]).sort()).toEqual(
      ["cacheRead", "cacheWrite", "id", "input", "line", "model", "output", "subagent"].sort(),
    );
  });

  it("marks a subagent transcript's rows subagent and a session's not, the lines as before", () => {
    const out = attribute(
      [
        ...rows(jsonl(user("orchestrate"), reply("s1")), { worktree: "t" }),
        ...rows(jsonl(reply("a1")), { worktree: "t", agent: true, description: "t slice 3" }),
        ...rows(jsonl(reply("h1")), { worktree: "t", agent: true, description: "explore" }),
        ...rows(jsonl(reply("w1")), { worktree: "t-2" }),
      ],
      "t",
    );
    expect(out.map((r) => [r.id, r.line, r.subagent])).toEqual([
      ["s1", "orchestration", false],
      ["a1", "slice 3", true],
      ["h1", "orchestration", true],
      ["w1", "slice 2", false],
    ]);
    // A ledger row with no mark reads as not a subagent's, and keeps its line.
    expect(
      attribute(
        [{ id: "x", model: OPUS, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, line: "slice 9" }],
        "t",
      )[0],
    ).toMatchObject({ line: "slice 9", subagent: false });
  });

  it("leaves a plan-<topic> worktree's rows out when plan-<topic> is a topic of its own", () => {
    const text = jsonl(reply("p"));
    const plan = rows(text, { worktree: "plan-t" });
    expect(attribute(plan, "t")[0].line).toBe("planning");
    expect(attribute(plan, "t", { planTopic: true })).toEqual([]);
    expect(attribute(rows(text, { worktree: "plan-t" }), "plan-t")[0].line).toBe("orchestration");
  });
});

describe("mergeRows and summarise", () => {
  it("counts a message in a session and its --continue copy once", () => {
    const first = parseTranscript(jsonl(reply("m1"), reply("m2")), { worktree: "t" }).rows;
    const copy = parseTranscript(jsonl(reply("m1"), reply("m2"), reply("m3")), { worktree: "t" }).rows;
    const s = summarise(attribute(mergeRows(first, copy), "t"));
    expect(s.total.messages).toBe(3);
    expect(s.total.models[OPUS]).toEqual({ input: 3, output: 6, cacheRead: 9, cacheWrite: 12 });
  });

  it("keeps one row per id from a ledger and newer transcripts, the newer winning", () => {
    const ledger = [
      { id: "m1", model: OPUS, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, line: "slice 1" },
      { id: "old", model: OPUS, input: 7, output: 0, cacheRead: 0, cacheWrite: 0, line: "planning" },
    ];
    const fresh = attribute(
      parseTranscript(jsonl(reply("m1", { output: 8 }), reply("m2")), { worktree: "t-1" }).rows,
      "t",
    );
    const merged = mergeRows(ledger, fresh);
    expect(merged.map((r) => r.id).sort()).toEqual(["m1", "m2", "old"]);
    expect(merged.find((r) => r.id === "m1")?.output).toBe(8);
  });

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
      expect(writeLedger(main, "fixture", "demo", { env: old })).toBe(6);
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

describe("cost.ts with a topic named plan-<x> beside <x>", () => {
  let root;
  const REGISTRY = (topics) => `# Backlog

## PRDs

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
${topics.map((t) => `| \`${t}\` | — | — | — | notes |`).join("\n")}

## Items
`;
  /** A main checkout with a's orchestrator and a plan-a folder whose sessions are on BRANCH. */
  const setup = (name, branch, { rows = [], prdBranch = false } = {}) => {
    const main = join(root, name);
    const projects = join(root, `${name}-projects`);
    mkdirSync(join(main, "plans"), { recursive: true });
    if (rows.length) writeFileSync(join(main, "plans/backlog.md"), REGISTRY(rows));
    if (prdBranch) {
      const git = (...a) => execFileSync("git", ["-C", main, ...a], { stdio: "ignore" });
      git("init", "-q", "-b", "main");
      git(
        "-c",
        "user.email=t@example.com",
        "-c",
        "user.name=T",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "init",
      );
      git("branch", "prd/plan-a");
    }
    const folderOf = (w) => join(projects, projectFolder(join(main, ".loops", w)));
    for (const [w, file, text] of [
      ["a", "o.jsonl", jsonl(user("orchestrate", "prd/a"), reply("o1", { input: 10 }))],
      ["plan-a", "p.jsonl", jsonl(user("go", branch), reply("p1", { input: 7 }))],
    ]) {
      mkdirSync(folderOf(w), { recursive: true });
      writeFileSync(join(folderOf(w), file), text);
    }
    const env = { ...process.env, RISA_MAIN: main, RISA_CLAUDE_PROJECTS: projects };
    // The report's rows in process, no hub rows: the CLI cases above prove the command.
    return (topic) => {
      const { rows } = collect(main, "p", { topic, env, hub: () => [] });
      return Object.fromEntries(summarise(rows).lines.map((l) => [l.line, l.messages]));
    };
  };

  beforeAll(() => {
    root = tempDir("cost-plan-");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it.each([
    ["a registry row", "row", { rows: ["a", "plan-a"] }],
    ["a prd/plan-a branch", "branch", { prdBranch: true }],
  ])("with %s, plan-a's orchestrator counts to plan-a, not to a's planning", (_, name, opts) => {
    const report = setup(name, "prd/plan-a", opts);
    expect(report("a")).toEqual({ orchestration: 1 });
    expect(report("plan-a")).toEqual({ orchestration: 1 });
  });

  it("a plain planning worktree plan-a for topic a still counts as a's planning", () => {
    const report = setup("plain", "plan/a", { rows: ["a"] });
    expect(report("a")).toEqual({ planning: 1, orchestration: 1 });
  });
});

/** A temp main checkout and its projects folder: put(worktree, file, text), and tokens(topic), each line's input tokens. */
const sandbox = (name) => {
  const root = testTempDir(name);
  const main = join(root, "main.repo");
  const projects = join(root, "projects");
  mkdirSync(main, { recursive: true });
  const env = {
    ...process.env,
    RISA_MAIN: main,
    RISA_CLAUDE_PROJECTS: projects,
    RISA_CODEX_HOME: join(root, "codex"),
  };
  const folderOf = (w) => join(projects, projectFolder(join(main, ".loops", w)));
  const put = (worktree, file, text) => {
    const path = join(folderOf(worktree), file);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
    return path;
  };
  const read = (topic, hub = () => []) => collect(main, "p", { ...(topic ? { topic } : {}), env, hub }).rows;
  const tokens = (topic, hub) =>
    Object.fromEntries(
      summarise(read(topic, hub)).lines.map((l) => [
        l.line,
        Object.values(l.models).reduce((n, m) => n + m.input, 0),
      ]),
    );
  return { env, main, projects, folderOf, put, read, tokens };
};

describe("one folder with two topics' sessions (RISA-4712)", () => {
  /** .loops/demo-3 as demo's slice 3 left it, then topic demo-3's own; SLICE and OWN name the files. */
  const shared = (slice = "a", own = "b") => {
    const s = sandbox("cost-shared-");
    const sub = (id, input) => jsonl(user("brief"), reply(id, { input }));
    s.put("demo-3", `${slice}.jsonl`, jsonl(user("go", "slice/demo/3"), reply("s1", { input: 1 })));
    s.put("demo-3", `${slice}/subagents/agent-x.jsonl`, sub("s2", 10));
    s.put("demo-3", `${slice}/subagents/agent-x.meta.json`, JSON.stringify({ description: "demo slice 3" }));
    const path = s.put(
      "demo-3",
      `${own}.jsonl`,
      jsonl(user("go", "prd/demo-3"), reply("t1", { input: 100 })),
    );
    s.put("demo-3", `${own}/subagents/agent-y.jsonl`, sub("t2", 1000));
    s.put("demo", "o.jsonl", jsonl(user("go", "prd/demo"), reply("o1", { input: 10_000 })));
    return { ...s, path };
  };

  it.each([
    ["the slice's first", "a", "b"],
    ["the topic's first", "b", "a"],
  ])("each topic has its own log's tokens, its subagent's too: %s", (_, slice, own) => {
    const s = shared(slice, own);
    expect(s.tokens("demo")).toEqual({ orchestration: 10_000, "slice 3": 11 });
    expect(s.tokens("demo-3")).toEqual({ orchestration: 1100 });
    expect(findTopics(s.main, [{ cli: "claude", dir: s.projects }])).toEqual(["demo", "demo-3"]);
    expect(folderTopic(s.main, { cli: "claude", folder: s.folderOf("demo-3") })).toBe(
      slice === "a" ? "demo" : "demo-3",
    );
  });

  it("leaves out a row stored under the wrong topic while its log is there, writing nothing to the hub", () => {
    const s = shared();
    const ops = [];
    const row = (id, topic) => ({
      ...{ id, topic, line: "slice 3", model: OPUS, input: 100, output: 0, cacheRead: 0, cacheWrite: 0 },
      ...{ ci: false, runs: 0, at: null, kind: null, subagent: false },
    });
    // t1 is demo-3's, stored under demo; old's log is gone.
    const stored = [row("t1", "demo"), row("old", "demo")];
    const hub = (op, args) => {
      ops.push(op);
      return op === "cost.rows" ? stored.filter((r) => !args.topic || r.topic === args.topic) : [];
    };
    expect(s.tokens("demo", hub)).toEqual({ orchestration: 10_000, "slice 3": 111 });
    const all = Object.fromEntries(s.read(undefined, hub).map((r) => [r.id, r.topic]));
    expect(all).toEqual({ o1: "demo", s1: "demo", s2: "demo", old: "demo", t1: "demo-3", t2: "demo-3" });
    rmSync(s.path);
    expect(s.tokens("demo", hub)["slice 3"]).toBe(211);
    expect(ops.filter((op) => op !== "cost.rows")).toEqual([]);
  });

  it.each([
    ["no branch", ""],
    ["a detached checkout's HEAD", "HEAD"],
  ])("a log naming %s stays the folder's topic's", (_, branch) => {
    const s = sandbox("cost-nameless-");
    s.put("demo-3", "a.jsonl", jsonl(user("look", branch), reply("n1", { input: 5 })));
    s.put("demo-3", "b.jsonl", jsonl(user("go", "prd/demo-3"), reply("t1", { input: 100 })));
    expect(s.tokens("demo-3")).toEqual({ orchestration: 105 });
    expect(s.tokens("demo")).toEqual({});
  });
});

describe("the builder line (RISA-4690)", () => {
  const builder = `${BUILDER_OPENING}demo": one session builds it.`;
  const orchestrator = `${ORCHESTRATOR_OPENING}demo".`;
  /** A session of demo's on PROMPT that starts at HOUR, its one message INPUT tokens. */
  const session = (prompt, hour, input) =>
    jsonl(
      JSON.stringify({
        type: "user",
        timestamp: `2026-12-01T${hour}:00:00.000Z`,
        gitBranch: "prd/demo",
        message: { role: "user", content: prompt },
      }),
      reply(`m${input}`, { input }),
    );

  it("has the builder's sessions, its subagents whatever they're called, and the reviewers started after it", () => {
    const s = sandbox("cost-builder-");
    s.put("demo", "z.jsonl", session(builder, "10", 1));
    s.put("demo", "z/subagents/agent-a.jsonl", jsonl(user("brief"), reply("sub", { input: 10 })));
    s.put("demo", "z/subagents/agent-a.meta.json", JSON.stringify({ description: "slice 2" }));
    s.put("demo", "y.jsonl", session(`# Where it stands\n\nPart 2 is next.\n\n${builder}`, "12", 100));
    s.put("demo", "a.jsonl", session("You are a skeptic.", "11", 1000));
    s.put("plan-demo", "p.jsonl", jsonl(user(builder, "plan/demo"), reply("p1", { input: 7 })));
    s.put("demo-2", "q.jsonl", jsonl(user(builder, "slice/demo/2"), reply("q1", { input: 8 })));
    expect(s.tokens("demo")).toEqual({ planning: 7, builder: 1111, "slice 2": 8 });
    expect(summarise(s.read("demo")).lines.map((l) => l.line)).toEqual(["planning", "builder", "slice 2"]);
  });

  it("has each reviewer follow the builder or orchestrator before it, and one before both on orchestration", () => {
    const s = sandbox("cost-both-");
    s.put("demo", "a.jsonl", session("You are a skeptic.", "13", 1));
    s.put("demo", "b.jsonl", session(builder, "12", 10));
    s.put("demo", "c.jsonl", session("You are a skeptic.", "11", 100));
    s.put("demo", "d.jsonl", session(orchestrator, "10", 1000));
    s.put("demo", "e.jsonl", session("You are a skeptic.", "09", 10_000));
    expect(s.tokens("demo")).toEqual({ orchestration: 11_100, builder: 11 });
  });

  it("has a reviewer in the range follow a builder under another account, its folder last written before it", () => {
    const s = sandbox("cost-accounts-");
    const [a, b] = ["a", "b"].map((n) => join(s.main, "..", `account-${n}`));
    const folder = projectFolder(join(s.main, ".loops", "demo"));
    for (const dir of [a, b]) mkdirSync(join(dir, "projects", folder), { recursive: true });
    const old = join(a, "projects", folder, "b.jsonl");
    writeFileSync(old, session(builder, "08", 1));
    utimesSync(old, new Date("2026-11-30T12:00:00Z"), new Date("2026-11-30T12:00:00Z"));
    writeFileSync(
      join(b, "projects", folder, "r.jsonl"),
      jsonl(
        JSON.stringify({
          type: "user",
          timestamp: "2026-12-01T11:00:00.000Z",
          gitBranch: "prd/demo",
          message: { role: "user", content: "You are a skeptic." },
        }),
        reply("r1", { input: 10, at: "2026-12-01T11:00:01.000Z" }),
      ),
    );
    const machine = join(s.main, "..", "machine.json");
    writeFileSync(
      machine,
      JSON.stringify({
        repos: [],
        accounts: [
          { name: "one", dir: a },
          { name: "two", dir: b },
        ],
      }),
    );
    const env = { ...s.env, RISA_MACHINE_CONFIG: machine, HOME: join(s.main, "..") };
    delete env.RISA_CLAUDE_PROJECTS;
    const { rows } = collect(s.main, "p", { topic: "demo", since: "2026-12-01", env, hub: () => [] });
    expect(rows.map((r) => [r.id, r.line])).toEqual([["r1", "builder"]]);
  });

  it("isn't told by a prompt that only speaks of a builder", () => {
    const s = sandbox("cost-quoted-");
    s.put("demo", "a.jsonl", session(`Read this: ${builder}`, "10", 1));
    expect(s.tokens("demo")).toEqual({ orchestration: 1 });
  });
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

describe("collect with a range skips transcripts last written before it (RISA-1618)", () => {
  const root = tempDir("cost-since-");
  const main = join(root, "main.repo");
  const projects = join(root, "projects");
  const env = { ...process.env, RISA_MAIN: main, RISA_CLAUDE_PROJECTS: projects };
  /** No hub rows: only the transcripts count. */
  const hub = () => [];
  const OLD = new Date("2026-11-20T12:00:00Z");
  const NEW = new Date("2026-11-25T12:00:00Z");
  const put = (/** @type {string} */ path, /** @type {string} */ text, /** @type {Date} */ mtime) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
    utimesSync(path, mtime, mtime);
  };
  const live = (/** @type {string} */ id, /** @type {number} */ input, /** @type {string} */ at) =>
    reply(id, { input, output: 0, read: 0, write: 0, at });
  afterAll(() => removeTemp(root));

  beforeAll(() => {
    mkdirSync(main, { recursive: true });
    const folder = join(projects, projectFolder(join(main, ".loops", "keep")));
    // Last written on the 20th, yet holding a row dated the 25th: read, it would count.
    put(join(folder, "old.jsonl"), jsonl(user("go", "prd/keep"), live("o1", 1, "2026-11-25T01:00:00Z")), OLD);
    // A subagent of the old session, also last written on the 20th.
    put(
      join(folder, "old", "subagents", "agent-a.jsonl"),
      jsonl(user("help"), live("s1", 10, "2026-11-25T02:00:00Z")),
      OLD,
    );
    // Written on the 25th: a row on the 19th (before any range here) and one on the 24th.
    put(
      join(folder, "new.jsonl"),
      jsonl(
        user("again", "prd/keep"),
        live("n1", 100, "2026-11-19T00:00:00Z"),
        live("n2", 1000, "2026-11-24T00:00:00Z"),
      ),
      NEW,
    );
    // A topic whose one transcript was last written on the 20th.
    put(
      join(projects, projectFolder(join(main, ".loops", "gone")), "g.jsonl"),
      jsonl(user("go", "prd/gone"), live("g1", 10000, "2026-11-20T00:00:00Z")),
      OLD,
    );
  });

  const ids = (/** @type {{ rows: { id: string }[] }} */ got) => got.rows.map((r) => r.id).sort();
  const input = (/** @type {{ rows: { input: number }[] }} */ got) =>
    got.rows.reduce((n, r) => n + r.input, 0);

  it("with --since, leaves out a file written before it and reads one written after", () => {
    const got = collect(main, "p", { topic: "keep", since: "2026-11-21", env, hub });
    expect(got.files).toBe(1);
    expect(ids(got)).toEqual(["n2"]);
    expect(input(got)).toBe(1000);
  });

  it("with no topic, a topic with no file written since isn't read at all", () => {
    const got = collect(main, "p", { since: "2026-11-21", env, hub });
    expect(got.files).toBe(1);
    expect(ids(got)).toEqual(["n2"]);
  });

  it("a file written on the since day itself is read", () => {
    const got = collect(main, "p", { since: "2026-11-25", env, hub });
    expect(got.files).toBe(1);
    expect(ids(got)).toEqual([]); // n1 and n2 are dated before the 25th; o1's file wasn't read
  });

  it("with no range, reads every file", () => {
    expect(collect(main, "p", { topic: "keep", env, hub })).toMatchObject({ files: 3 });
    const all = collect(main, "p", { env, hub });
    expect(all.files).toBe(4);
    expect(ids(all)).toEqual(["g1", "n1", "n2", "o1", "s1"]);
  });

  it("isTopic reads the registry it is given (collect shares one read across topics) for a name with no prd branch", () => {
    let reads = 0;
    const registry = () => (reads++, new Set(["keep"]));
    expect(isTopic(main, "keep", undefined, registry)).toBe(true);
    expect(isTopic(main, "gone", undefined, registry)).toBe(false);
    expect(reads).toBe(2);
  });

  it("with --until alone, still reads every file", () => {
    const got = collect(main, "p", { topic: "keep", until: "2026-11-24", env, hub });
    expect(got.files).toBe(3);
    expect(ids(got)).toEqual(["n1", "n2"]);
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
