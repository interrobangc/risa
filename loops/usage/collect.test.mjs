// A topic's rows from its sessions' logs (collect.ts) as the ledger joins them with the hub's
// (projectRows), against temp projects folders (RISA_CLAUDE_PROJECTS): one folder with two topics'
// sessions, the builder's line, a plan worktree, and a range. The hub is an injected call. Every
// transcript here is made up.
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { projectFolder } from "../test-support/transcripts.ts";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { findTopics, folderTopic } from "./collect.ts";
import { projectRows } from "./ledger.ts";
import { FACTS, jsonl, reply, user } from "./transcript-fixture.ts";

const HERE = import.meta.dirname;
const OPUS = "claude-opus-5-5";

/** ROWS' sum of OF by line. */
const byLine = (rows, of) => {
  const out = {};
  for (const r of rows) out[r.line] = (out[r.line] ?? 0) + of(r);
  return out;
};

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
  const read = (topic, hub = () => []) =>
    projectRows(main, "p", { ...FACTS, ...(topic ? { topic } : {}), env, hub }).rows;
  const tokens = (topic, hub) => byLine(read(topic, hub), (r) => r.input);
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
  const builder = 'You are the builder for "demo": one session builds it.';
  const orchestrator = 'You are the PRD orchestrator for "demo".';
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
    const { rows } = projectRows(s.main, "p", {
      ...FACTS,
      topic: "demo",
      since: "2026-12-01",
      env,
      hub: () => [],
    });
    expect(rows.map((r) => [r.id, r.line])).toEqual([["r1", "builder"]]);
  });

  it("isn't told by a prompt that only speaks of a builder", () => {
    const s = sandbox("cost-quoted-");
    s.put("demo", "a.jsonl", session(`Read this: ${builder}`, "10", 1));
    expect(s.tokens("demo")).toEqual({ orchestration: 1 });
  });
});

describe("a plan-<x> worktree beside topic <x>", () => {
  /** topic a's orchestrator, and a plan-a folder whose session is on BRANCH; each topic's messages by line. */
  const lines = (branch, isTopic) => {
    const s = sandbox("cost-plan-");
    s.put("a", "o.jsonl", jsonl(user("orchestrate", "prd/a"), reply("o1", { input: 10 })));
    s.put("plan-a", "p.jsonl", jsonl(user("go", branch), reply("p1", { input: 7 })));
    return (topic) =>
      byLine(projectRows(s.main, "p", { ...FACTS, isTopic, topic, env: s.env, hub: () => [] }).rows, () => 1);
  };

  it("counts to plan-a, not to a's planning, when the caller says plan-a is a topic", () => {
    const asked = [];
    const of = lines("prd/plan-a", (name) => (asked.push(name), name === "plan-a"));
    expect(of("a")).toEqual({ orchestration: 1 });
    expect(of("plan-a")).toEqual({ orchestration: 1 });
    expect(asked).toEqual(["plan-a", "plan-plan-a"]);
  });

  it("counts as a's planning when it says it isn't", () => {
    expect(lines("plan/a", () => false)("a")).toEqual({ planning: 1, orchestration: 1 });
  });
});

describe("projectRows with a range skips transcripts last written before it (RISA-1618)", () => {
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
    const got = projectRows(main, "p", { ...FACTS, topic: "keep", since: "2026-11-21", env, hub });
    expect(got.files).toBe(1);
    expect(ids(got)).toEqual(["n2"]);
    expect(input(got)).toBe(1000);
  });

  it("with no topic, a topic with no file written since isn't read at all", () => {
    const got = projectRows(main, "p", { ...FACTS, since: "2026-11-21", env, hub });
    expect(got.files).toBe(1);
    expect(ids(got)).toEqual(["n2"]);
  });

  it("a file written on the since day itself is read", () => {
    const got = projectRows(main, "p", { ...FACTS, since: "2026-11-25", env, hub });
    expect(got.files).toBe(1);
    expect(ids(got)).toEqual([]); // n1 and n2 are dated before the 25th; o1's file wasn't read
  });

  it("with no range, reads every file", () => {
    expect(projectRows(main, "p", { ...FACTS, topic: "keep", env, hub })).toMatchObject({ files: 3 });
    const all = projectRows(main, "p", { ...FACTS, env, hub });
    expect(all.files).toBe(4);
    expect(ids(all)).toEqual(["g1", "n1", "n2", "o1", "s1"]);
  });

  it("with --until alone, still reads every file", () => {
    const got = projectRows(main, "p", { ...FACTS, topic: "keep", until: "2026-11-24", env, hub });
    expect(got.files).toBe(3);
    expect(ids(got)).toEqual(["n1", "n2"]);
  });
});

describe("what collecting loads", () => {
  it("gives a log's rows by the facts handed in, with no backlog, run log or role module loaded", () => {
    const s = sandbox("cost-loads-");
    s.put("demo", "a.jsonl", jsonl(user("lead it", "prd/demo"), reply("m1", { input: 5 })));
    s.put("plan-demo", "p.jsonl", jsonl(user("plan", "plan/demo"), reply("p1", { input: 7 })));
    const script = `
      import { registerHooks } from "node:module";
      const loaded = [];
      registerHooks({ load: (url, context, next) => (loaded.push(url), next(url, context)) });
      const { transcriptRows } = await import(${JSON.stringify(join(HERE, "collect.ts"))});
      const isTopic = (name) => name === "plan-demo";
      const roleOf = (prompt) => (prompt === "lead it" ? "builder" : null);
      const { rows } = transcriptRows(${JSON.stringify(s.main)}, "demo", { isTopic, roleOf });
      console.log(JSON.stringify({ loaded, rows: rows.map((r) => [r.id, r.line, r.input]) }));`;
    const r = runGroup(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      env: s.env,
    });
    expect(r.stderr).toBe("");
    const { loaded, rows } = JSON.parse(r.stdout);
    expect(rows).toEqual([["m1", "builder", 5]]);
    expect(loaded.filter((u) => u.endsWith("/loops/usage/rows.ts"))).toHaveLength(1);
    expect(loaded.filter((u) => /\/backlog\/|\/loops\/(?:roles|landing|sessions|asks)\//.test(u))).toEqual(
      [],
    );
  });
});
