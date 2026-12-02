// cost.mjs: the pure parser, attribution, merge and summary, and the CLI against a
// temp projects folder (RISA_CLAUDE_PROJECTS), main checkout (RISA_MAIN) and, for the
// ledger, a `pglite:` hub folder (RISA_HUB_URL). Every transcript here is made up.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CI_COMMAND, attribute, formatCi, mergeRows, parseTranscript, summarise } from "./cost.mjs";
import { loadConfig } from "./config.mjs";
import { projectFolder } from "./host.mjs";
import { costRows } from "./hub-cost.mjs";
import { connect, migrate } from "./hub-db.mjs";
import { tempDir } from "./test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const OPUS = "claude-opus-5-5";
const HAIKU = "claude-haiku-5-5";

/** An assistant line of message ID. */
const reply = (
  id,
  { model = OPUS, input = 1, output = 2, read = 3, write = 4, branch = "", bash = [] } = {},
) =>
  JSON.stringify({
    type: "assistant",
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

  it("keeps the first prompt and branch, and leaves out synthetic replies", () => {
    const p = parseTranscript(
      jsonl(user("go", "prd/t"), reply("m1", { model: "<synthetic>" }), reply("m2")),
      {
        file: "f",
        worktree: "t",
        meta: { description: "t slice 3" },
      },
    );
    expect(p).toMatchObject({ prompt: "go", branch: "prd/t" });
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
      const env = { ...process.env, RISA_MAIN: main, RISA_CLAUDE_PROJECTS: join(root, "projects") };
      const run = (...args) =>
        spawnSync(process.execPath, [join(HERE, "cost.mjs"), "report", ...args], { encoding: "utf8", env });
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
        ...rows(jsonl(reply("a")), { worktree: "t", meta: { description: "t slice 2" } }),
        ...rows(jsonl(user("worktree /x/.loops/t-4 is yours"), reply("b")), { worktree: "t", meta: {} }),
        ...rows(jsonl(user("review the diff"), reply("c")), {
          worktree: "t",
          meta: { description: "review" },
        }),
        ...rows(jsonl(reply("d")), { worktree: "t" }),
        ...rows(jsonl(reply("e")), { worktree: "plan-t", meta: { description: "slice 1" } }),
        ...rows(jsonl(reply("f")), { worktree: "t-5" }),
        // Another topic's worktree named in a prompt isn't a slice of this one.
        ...rows(jsonl(user("see .loops/t-2-1"), reply("g")), { worktree: "t", meta: {} }),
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
      ["cacheRead", "cacheWrite", "id", "input", "line", "model", "output"].sort(),
    );
  });

  it("leaves a plan-<topic> worktree's rows out when plan-<topic> is a topic of its own", () => {
    const text = jsonl(reply("p"));
    const plan = rows(text, { worktree: "plan-t" });
    expect(attribute(plan, "t")[0].line).toBe("planning");
    expect(attribute(plan, "t", { planTopic: true })).toEqual([]);
    expect(attribute(rows(text, { worktree: "plan-t" }), "plan-t")[0].line).toBe("orchestration");
  });

  it("keeps a ledger row's line", () => {
    expect(
      attribute(
        [{ id: "x", model: OPUS, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, line: "slice 9" }],
        "t",
      )[0].line,
    ).toBe("slice 9");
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

describe("cost.mjs report and ledger", () => {
  let root, main, projects, env;
  const folderOf = (worktree) => join(projects, projectFolder(join(main, ".loops", worktree)));
  const put = (path, text) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
  };
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [join(HERE, "cost.mjs"), ...args], { encoding: "utf8", env });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    return r.stdout;
  };

  beforeAll(async () => {
    root = tempDir("cost-");
    main = join(root, "main.repo");
    projects = join(root, "projects");
    mkdirSync(main, { recursive: true });
    const hub = join(root, "hub");
    mkdirSync(hub);
    const db = await connect(`pglite:${hub}`);
    try {
      await migrate(db);
    } finally {
      await db.end();
    }
    env = { ...process.env, RISA_MAIN: main, RISA_CLAUDE_PROJECTS: projects, RISA_HUB_URL: `pglite:${hub}` };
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
  }, 60_000);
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

  it("ledger puts the topic's rows on the hub, writing no file; run again with nothing on disk, keeps them", () => {
    const project = loadConfig({ env }).config.name;
    expect(cli("ledger", "demo")).toMatch(/6 messages/);
    expect(existsSync(join(main, ".loops/.cost"))).toBe(false);
    const rows = costRows(project, { topic: "demo" }, { env });
    expect(rows.map((r) => [r.id, r.line]).sort()).toEqual([
      ["a1", "slice 1"],
      ["b1", "slice 2"],
      ["c1", "orchestration"],
      ["o1", "orchestration"],
      ["o2", "orchestration"],
      ["p1", "planning"],
    ]);
    for (const w of ["demo", "plan-demo"]) rmSync(folderOf(w), { recursive: true });
    cli("ledger", "demo");
    expect(costRows(project, { topic: "demo" }, { env })).toEqual(rows);
  }, 60_000);
});

describe("cost.mjs with a topic named plan-<x> beside <x>", () => {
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
    return (topic) => {
      const r = spawnSync(process.execPath, [join(HERE, "cost.mjs"), "report", topic, "--json"], {
        encoding: "utf8",
        env,
      });
      expect(r.stderr).toBe("");
      return Object.fromEntries(JSON.parse(r.stdout).lines.map((l) => [l.line, l.messages]));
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
