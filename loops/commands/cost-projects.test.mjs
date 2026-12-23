// `risa cost --project <name>` and `--all` (RISA-1895): the cost.projects operation on one
// migrated in-memory PGlite, and the report in process from the sample project's config
// (RISA_CONFIG) over an injected hub call holding two projects' rows, with one live
// transcript of the sample project's own in a temp projects folder. A fixture machine.json
// lists the sample checkout and a "ct" checkout. Every project, topic and row is made up.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { report } from "./cost-front.ts";
import { projectFolder } from "../test-support/transcripts.ts";
import { connect, migrate } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

const OPUS = "claude-opus-5-5";

const row = (/** @type {string} */ id, /** @type {number} */ input, topic = "jam") => ({
  id,
  topic,
  line: "orchestration",
  model: OPUS,
  input,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  at: "2026-12-01T10:00:00.000Z",
  kind: null,
  subagent: false,
});

describe("the cost.projects operation on PGlite", () => {
  /** @type {any} */
  let db;
  beforeAll(async () => {
    db = await connect("pglite:", { cache: true });
    await migrate(db);
  });
  afterAll(async () => db?.end());

  it("returns each project with rows once, sorted", async () => {
    const put = (/** @type {string} */ project, /** @type {string} */ topic, /** @type {any[]} */ rows) =>
      OPS["cost.put"](db, { project, topic, rows });
    await put("pantry", "jam", [row("a1", 1), row("a2", 2)]);
    await put("bakery", "rye", [row("b1", 1)]);
    await put("bakery", "sourdough", [row("b2", 1)]);
    expect(await OPS["cost.projects"](db, {})).toEqual(["bakery", "pantry"]);
  });
});

describe("risa cost report --project and --all", () => {
  const root = tempDir("cost-projects-");
  const main = join(root, "sample.repo");
  const ctRepo = join(root, "ct.repo");
  const projects = join(root, "projects");
  const machine = join(root, "machine.json");
  /** The hub's rows by project: the sample project's own, and ct's. */
  const stored = { sample: [row("s1", 100, "demo")], ct: [row("c1", 7, "jam"), row("c2", 5, "jam")] };
  /** @type {string[]} */
  const calls = [];
  const hub = (/** @type {string} */ op, /** @type {any} */ a) => {
    calls.push(op);
    const of = (/** @type {string} */ p) => /** @type {any} */ (stored)[p] ?? [];
    if (op === "cost.projects") return Object.keys(stored).sort();
    if (op === "cost.rows")
      return of(a.project).filter((/** @type {any} */ r) => !a.topic || r.topic === a.topic);
    if (op === "cost.topics") return [...new Set(of(a.project).map((/** @type {any} */ r) => r.topic))];
    throw new Error(`unexpected op ${op}`);
  };

  /** @type {string[]} */ let out;
  /** @type {string[]} */ let err;

  beforeAll(() => {
    mkdirSync(main, { recursive: true });
    copyFileSync(SAMPLE_CONFIG, join(main, "risa.json"));
    // A trunk with one commit, for --items' landings.
    const git = (/** @type {string[]} */ args) => {
      const r = runGroup("git", ["-C", main, ...args], { encoding: "utf8", limit: 30 });
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    };
    git(["init", "-q", "-b", "main"]);
    git([
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "chore: start",
    ]);
    mkdirSync(ctRepo, { recursive: true });
    const ct = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
    writeFileSync(join(ctRepo, "risa.json"), JSON.stringify({ ...ct, name: "ct" }));
    writeFileSync(machine, JSON.stringify({ repos: [{ path: main }, { path: ctRepo }] }));
    // The sample project's live orchestrator transcript (its topic branch topic/demo).
    const folder = join(projects, projectFolder(join(main, ".loops", "demo")));
    mkdirSync(folder, { recursive: true });
    const reply = JSON.stringify({
      type: "assistant",
      timestamp: "2026-12-01T11:00:00Z",
      gitBranch: "topic/demo",
      message: { id: "live1", model: OPUS, usage: { input_tokens: 1000 } },
    });
    writeFileSync(join(folder, "s.jsonl"), `${reply}\n`);
  });
  afterAll(() => removeTemp(root));

  beforeEach(() => {
    calls.length = 0;
    out = [];
    err = [];
    vi.stubEnv("RISA_CONFIG", join(main, "risa.json"));
    vi.stubEnv("RISA_MAIN", main);
    vi.stubEnv("RISA_CLAUDE_PROJECTS", projects);
    vi.stubEnv("RISA_MACHINE_CONFIG", machine);
    vi.stubEnv("RISA_HUB_URL", "postgres://fleet:secret@127.0.0.1:1/fleet");
    vi.spyOn(console, "log").mockImplementation((s) => void out.push(String(s)));
    vi.spyOn(console, "error").mockImplementation((s) => void err.push(String(s)));
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
  });

  /** The report's flags, as parseArgs sets them. */
  const flags = (/** @type {any} */ f = {}) => ({
    json: false,
    ci: false,
    byDay: false,
    items: false,
    since: undefined,
    until: undefined,
    day: undefined,
    project: undefined,
    all: false,
    ...f,
  });
  const run = (/** @type {string | undefined} */ topic, /** @type {any} */ f) =>
    report(main, topic, flags(f), { hub });

  it("--project ct prints ct's totals from hub rows only, none of this checkout's live rows", async () => {
    await run(undefined, { project: "ct" });
    const text = out.join("\n");
    expect(text).toContain("cost: ct: hub rows only");
    expect(text).toContain("jam: 2 messages");
    expect(text).toContain("input 12");
    expect(text).not.toMatch(/demo|1000|1100/);
  });

  it("the current project still reads its live transcripts beside the hub's rows", async () => {
    await run(undefined, {});
    const text = out.join("\n");
    expect(text).toContain("demo: 2 messages");
    expect(text).not.toContain("hub rows only");
  });

  it("--all prints each project under its heading, only the other one hub rows only", async () => {
    await run(undefined, { all: true });
    const text = out.join("\n");
    const ct = text.indexOf("== ct ==");
    const sample = text.indexOf("== sample ==");
    expect(ct).toBeGreaterThanOrEqual(0);
    expect(sample).toBeGreaterThan(ct);
    expect(text.slice(ct, sample)).toContain("cost: ct: hub rows only");
    expect(text.slice(ct, sample)).toContain("jam: 2 messages");
    expect(text.slice(sample)).toContain("demo: 2 messages");
    expect(text.slice(sample)).not.toContain("hub rows only");
  });

  it("--items with --all or another project exits 1 with the line, naming that project's checkout", async () => {
    await expect(run(undefined, { items: true, project: "ct" })).rejects.toThrow("exit 1");
    expect(err).toEqual([`cost: --items reads this checkout's project only; run it in ${ctRepo}`]);
    err.length = 0;
    await expect(run(undefined, { items: true, project: "attic" })).rejects.toThrow("exit 1");
    expect(err).toEqual(["cost: --items reads this checkout's project only; run it in its checkout"]);
    err.length = 0;
    await expect(run(undefined, { items: true, all: true })).rejects.toThrow("exit 1");
    expect(err[0]).toMatch(/^cost: --items reads this checkout's project only; run it in /);
    expect(calls).toEqual([]);
  });

  it("--items --project <this project> runs as --items", async () => {
    await run(undefined, { items: true });
    const plain = out.join("\n");
    out = [];
    await run(undefined, { items: true, project: "sample" });
    expect(err).toEqual([]);
    expect(out.join("\n")).toBe(plain);
    expect(plain).not.toBe("");
  });
});

describe("parseArgs: --project with --all", () => {
  it("is a usage error", () => {
    const r = runGroup(
      process.execPath,
      [new URL("./cost-front.ts", import.meta.url).pathname, "report", "--project", "ct", "--all"],
      { encoding: "utf8", env: { ...process.env, RISA_HUB_URL: "" }, limit: 30 },
    );
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("--project");
  });
});
