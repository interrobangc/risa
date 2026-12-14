// The lander's runner (fix-lander slice 2): stepWave, doJob, tickAll and dispatcherRunning on a
// throwaway repo with a topic worktree and two slice branches, a hub (freshHub: the test Postgres), fake `risa`
// commands and fake jobs. All fictional: a bakery project, topic `crust`.
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { applyResult, newWave, openMerge } from "./lander-plan.ts";
import { askBack, readMarker, readWave, writeMarker, writeWave } from "./lander-store.ts";
import {
  HANDLERS,
  FRONT,
  defaultDeps,
  dispatcherRunning,
  doJob,
  gatherFacts,
  stepWave,
  tickAll,
} from "./lander.ts";
import { frontDoor } from "../commands/launch.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const T0 = Date.parse("2026-12-04T09:00:00.000Z");
const iso = (/** @type {number} */ t) => new Date(t).toISOString();
const GIT_ENV = {
  GIT_AUTHOR_NAME: "Baker",
  GIT_AUTHOR_EMAIL: "baker@example.test",
  GIT_COMMITTER_NAME: "Baker",
  GIT_COMMITTER_EMAIL: "baker@example.test",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

let hubUrl = "";
let projects = 0;
beforeAll(async () => {
  const folder = tempDir("lander-run-hub-");
  afterAll(() => removeTemp(folder));
  const hub = await freshHub(join(folder, "hub"));
  afterAll(() => hub.drop());
  hubUrl = hub.url;
});

const git = (/** @type {string} */ cwd, /** @type {string[]} */ args) => {
  const r = runGroup("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
  return { status: r.status, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
};
const gitOut = (/** @type {string} */ cwd, /** @type {string[]} */ args) => git(cwd, args).stdout.trim();

/** The hub's records.put and records.list, in memory, each record copied as JSON. */
function memoryHub() {
  /** @type {Map<string, { kind: string, key: string, record: string }>} */
  const rows = new Map();
  return (/** @type {string} */ op, /** @type {any} */ a) => {
    if (op === "records.put") {
      rows.set(`${a.kind}\0${a.key}`, { kind: a.kind, key: a.key, record: JSON.stringify(a.record) });
      return { written: true };
    }
    if (op === "records.list")
      return [...rows.values()]
        .filter((r) => r.kind === a.kind)
        .sort((x, y) => (x.key < y.key ? -1 : 1))
        .map((r) => ({ key: r.key, record: JSON.parse(r.record) }));
    throw new Error(`no hub op ${op}`);
  };
}

/**
 * A bakery repo: main, prd/crust in .loops/crust, slices 1 and 2 in .loops/crust-<n>, each
 * with a commit (FILES: slice → path; default its own file), a final hand-off and (CHECKED) a
 * passing check record at its head. A wave on the hub (machine oven-a) and fake effects. The
 * project's config (RISA_CONFIG) is the fixture project's on trunk main, with PREFIXES for the
 * branches and PATHS added to its paths; JUDGMENT, when given, is passed in the deps instead.
 * @param {{ slices?: number[], files?: Record<number, string>, checked?: boolean, judgment?: string[],
 *   prefixes?: { prd?: string, slice?: string }, paths?: Record<string, any>,
 *   machine?: string, row?: { status: number, flags?: string[] }, hub?: any, seams?: any[], pglite?: boolean }} [o]
 */
function fixture(o = {}) {
  const ns = o.slices ?? [1, 2];
  const root = testTempDir("lander-run-");
  const main = join(root, "bakery");
  mkdirSync(main);
  const base = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const prefixes = { ...base.branches.prefixes, ...o.prefixes };
  const config = {
    ...base,
    paths: { ...base.paths, ...o.paths },
    branches: { ...base.branches, trunk: "main", protected: ["release"], prefixes },
  };
  const configFile = join(root, "config", "risa.json");
  mkdirSync(dirname(configFile));
  writeFileSync(configFile, JSON.stringify(config));
  const prd = `${prefixes.prd}crust`;
  git(main, ["init", "-q", "-b", "main"]);
  writeFileSync(join(main, "README.md"), "bakery\n");
  writeFileSync(join(main, ".gitignore"), ".loops/\n");
  git(main, ["add", "-A"]);
  git(main, ["commit", "-q", "-m", "init"]);
  git(main, ["branch", prd]);
  const topicDir = join(main, ".loops", "crust");
  git(main, ["worktree", "add", "-q", topicDir, prd]);
  const sliceDir = (/** @type {number} */ n) => join(main, ".loops", `crust-${n}`);
  const project = `bakery${++projects}`;
  /** @type {Record<number, string>} */
  const heads = {};
  for (const n of ns) {
    git(main, ["worktree", "add", "-q", "-b", `${prefixes.slice}crust/${n}`, sliceDir(n), prd]);
    const file = o.files?.[n] ?? `loaf-${n}.txt`;
    mkdirSync(dirname(join(sliceDir(n), file)), { recursive: true });
    writeFileSync(join(sliceDir(n), file), `loaf ${n}\n`);
    git(sliceDir(n), ["add", "-A"]);
    git(sliceDir(n), ["commit", "-q", "-m", `loaf ${n}`]);
    heads[n] = gitOut(sliceDir(n), ["rev-parse", "HEAD"]);
    handoff(n, heads[n]);
    if (o.checked !== false) check(n, heads[n]);
  }
  function handoff(/** @type {number} */ n, /** @type {string} */ head) {
    const dir = join(main, ".loops", ".handoffs", "crust");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `${n}.json`),
      JSON.stringify({ at: iso(T0), head, final: true, text: `Hand-off: slice ${n}` }),
    );
  }
  function check(/** @type {number} */ n, /** @type {string} */ head) {
    const gitDir = gitOut(sliceDir(n), ["rev-parse", "--absolute-git-dir"]);
    writeFileSync(join(gitDir, `${project}-checked`), `${head} quick\n`);
  }
  const landerDir = join(root, "lander");
  const cache = join(root, "hub-cache");
  const env = {
    ...process.env,
    ...GIT_ENV,
    RISA_CONFIG: configFile,
    RISA_HUB_URL: hubUrl,
    RISA_MACHINE_CONFIG: "",
    RISA_MACHINE_NAME: o.machine ?? "oven-a",
    RISA_LANDER_DIR: landerDir,
    RISA_SESSIONS_DIR: join(root, "sessions"),
    RISA_JOBS_DIR: join(root, "jobs"),
    RISA_WATCH_DIR: join(root, "watch"),
    RISA_RUN_LOG: join(root, "run-log.jsonl"),
  };
  // The real hub (pglite: true) where a test is about the hub; else the same records.put/list in memory (fast).
  const hub = o.pglite
    ? { env, dir: cache, log: () => {} }
    : { env, dir: cache, log: () => {}, hub: memoryHub() };
  const wave = newWave({
    project,
    topic: "crust",
    wave: 1,
    slices: ns.map((n) => ({ n, id: `BAKE-${n}`, title: `loaf ${n}` })),
    machine: "oven-a",
    now: T0,
  });
  writeWave(wave, hub);
  /** @type {{ args: string[], cwd?: string }[]} */
  const runs = [];
  /** @type {{ id: string, label: string, cmd: string[], cwd: string }[]} */
  const started = [];
  /** @type {string[]} */
  const stopped = [];
  /** @type {Record<string, { id: string, state: string, exit?: number }>} */
  const jobs = {};
  /** @type {string[]} */
  const lines = [];
  /** @type {Record<number, any>} */
  const watch = {};
  let t = T0 + 60_000;
  const row = o.row ?? { status: 0, flags: ["standing", "lander"] };
  const deps = /** @type {any} */ ({
    env,
    now: () => (t += 1000),
    log: (/** @type {string} */ l) => lines.push(l),
    mainDir: main,
    project,
    machine: o.machine ?? "oven-a",
    topicDir: () => topicDir,
    sliceDir: (/** @type {string} */ _t, /** @type {number} */ n) => sliceDir(n),
    run: (/** @type {string[]} */ args, /** @type {any} */ opts = {}) => {
      runs.push({ args, cwd: opts.cwd });
      if (args[0] === "backlog" && args[1] === "prd")
        return {
          status: row.status,
          stdout: row.status === 0 ? JSON.stringify({ topic: "crust", flags: row.flags }) : "",
          stderr: "",
        };
      return { status: 0, stdout: "", stderr: "" };
    },
    git: (/** @type {string[]} */ args, /** @type {string} */ cwd) => git(cwd, args),
    job: {
      start: (/** @type {any} */ a) => {
        const id = `j${started.length + 1}`;
        started.push({ id, ...a });
        return id;
      },
      list: () => Object.values(jobs),
      stop: (/** @type {string} */ id) => void stopped.push(id),
    },
    hub: o.hub ?? hub,
    seams: o.seams ?? [],
    ...(o.judgment ? { judgment: o.judgment } : {}),
    watch: () => watch,
    session: () => ({ live: true, started: iso(T0 - 3_600_000) }),
    limitMark: () => false,
    asks: () => ({}),
  });
  const read = () => readWave(project, "crust", hub);
  const commits = () => gitOut(topicDir, ["log", "--format=%s", prd]).split("\n");
  return {
    root,
    main,
    topicDir,
    sliceDir,
    project,
    heads,
    env,
    hub,
    deps,
    wave,
    read,
    runs,
    started,
    stopped,
    jobs,
    lines,
    watch,
    handoff,
    check,
    commits,
  };
}

const openCases = (/** @type {any} */ w) =>
  w.exceptions
    .filter((/** @type {any} */ e) => e.state === "open")
    .map((/** @type {any} */ e) => `${e.case}:${e.slice}`);

describe("a slice's path to its merge", () => {
  it(
    "merges each ready slice with the PRD's subject, marks its item done, and a second step changes nothing",
    async () => {
      const f = fixture({ pglite: true });
      await stepWave("crust", f.deps);
      expect(f.commits().slice(0, 2)).toEqual([
        "fix(crust): loaf 2 (slice 2, BAKE-2)",
        "fix(crust): loaf 1 (slice 1, BAKE-1)",
      ]);
      const w = f.read();
      expect(w.slices.map((/** @type {any} */ s) => s.state)).toEqual(["done", "done"]);
      for (const s of w.slices) {
        expect(f.runs.map((r) => r.args.join(" "))).toContain(`backlog done ${s.id} --commit ${s.mergeSha}`);
        expect(
          w.lines.some((/** @type {any} */ l) => l.step === "merge" && l.result === `merged ${s.mergeSha}`),
        ).toBe(true);
        expect(w.lines.some((/** @type {any} */ l) => l.step === "done" && l.slice === s.n)).toBe(true);
      }
      const before = JSON.stringify(f.read());
      expect(await stepWave("crust", f.deps)).toEqual([]);
      expect(JSON.stringify(f.read())).toBe(before);
    },
    scaledWait(120_000),
  );

  it(
    "with no passing record starts one check job; 0 merges next, 1 raises red-check",
    async () => {
      for (const [exit, want] of /** @type {const} */ ([
        [0, null],
        [1, "red-check:1"],
      ])) {
        const f = fixture({ slices: [1], checked: false });
        await stepWave("crust", f.deps);
        expect(f.started).toHaveLength(1);
        expect(f.started[0]).toMatchObject({
          cmd: [...FRONT, "check", "--quick", "lander: slice 1"],
          cwd: f.sliceDir(1),
        });
        await stepWave("crust", f.deps);
        expect(f.started).toHaveLength(1);
        f.jobs.j1 = { id: "j1", state: exit === 0 ? "done" : "failed", exit };
        await stepWave("crust", f.deps);
        const w = f.read();
        if (want) {
          expect(openCases(w)).toEqual([want]);
          expect(w.slices[0].mergeSha).toBeNull();
        } else expect(w.slices[0].state).toBe("done");
      }
    },
    scaledWait(180_000),
  );

  it(
    "a hand-off head that isn't the tip and a dirty worktree raise unrecognised; a slice the watch flags raises stalled",
    async () => {
      const f = fixture();
      writeFileSync(join(f.sliceDir(1), "more.txt"), "more\n");
      git(f.sliceDir(1), ["add", "-A"]);
      git(f.sliceDir(1), ["commit", "-q", "-m", "more"]);
      writeFileSync(join(f.sliceDir(2), "crumbs.txt"), "crumbs\n");
      await stepWave("crust", f.deps);
      expect(openCases(f.read())).toEqual(["unrecognised:1", "unrecognised:2"]);
      expect(f.commits()[0]).toBe("init");

      const g = fixture({ slices: [1] });
      writeFileSync(join(g.main, ".loops", ".handoffs", "crust", "1.json"), "{}");
      g.watch[1] = { action: "nudge", since: iso(T0) };
      await stepWave("crust", g.deps);
      expect(openCases(g.read())).toEqual(["stalled:1"]);
    },
    scaledWait(120_000),
  );

  it(
    "a conflicting second slice leaves prd/<topic> clean at the first merge and raises conflict",
    async () => {
      const f = fixture({ files: { 1: "dough.txt", 2: "dough.txt" } });
      await stepWave("crust", f.deps);
      expect(f.commits()[0]).toBe("fix(crust): loaf 1 (slice 1, BAKE-1)");
      expect(gitOut(f.topicDir, ["status", "--porcelain"])).toBe("");
      const w = f.read();
      expect(openCases(w)).toEqual(["conflict:2"]);
      expect(w.exceptions[0].evidence.files).toEqual(["dough.txt"]);
    },
    scaledWait(60_000),
  );

  it(
    "a second slice clashing by case alone is refused as a conflict before the merge touches the worktree",
    async () => {
      const f = fixture({ files: { 1: "oven/Heat.txt", 2: "oven/heat.txt" } });
      await stepWave("crust", f.deps);
      expect(f.commits()[0]).toBe("fix(crust): loaf 1 (slice 1, BAKE-1)");
      expect(gitOut(f.topicDir, ["status", "--porcelain"])).toBe("");
      expect(gitOut(f.topicDir, ["ls-tree", "-r", "--name-only", "HEAD", "oven"])).toBe("oven/Heat.txt");
      const w = f.read();
      expect(openCases(w)).toEqual(["conflict:2"]);
      expect(w.exceptions[0].evidence.files).toEqual(["oven/Heat.txt vs oven/heat.txt"]);
    },
    scaledWait(60_000),
  );

  it(
    "a step with no handler (wake) leaves the exception open and the record unchanged but for one line",
    async () => {
      const f = fixture({ slices: [1], files: { 1: "oven/heat.txt" }, judgment: ["oven/"] });
      const raised = applyResult(
        f.wave,
        {
          kind: "raise",
          case: "judgment-path",
          slice: 1,
          evidence: { paths: ["oven/heat.txt"] },
          key: `judgment@${f.heads[1]}`,
        },
        {},
        T0 + 1000,
      );
      writeWave(raised, f.hub);
      await stepWave("crust", f.deps);
      await stepWave("crust", f.deps);
      const w = f.read();
      expect(w.lines).toHaveLength(raised.lines.length + 1);
      expect(w.lines.at(-1)).toMatchObject({ step: "wake", result: expect.stringMatching(/^no handler/) });
      expect({ ...w, lines: [] }).toEqual({ ...raised, lines: [] });
    },
    scaledWait(60_000),
  );
});

describe("a kill", () => {
  it(
    "after the first of two merges: the hub holds the first merge, and the next step merges only the second",
    async () => {
      const f = fixture({ pglite: true });
      let merges = 0;
      const killing = {
        ...f.deps,
        handlers: {
          merge: (/** @type {any} */ step, /** @type {any} */ ctx) => {
            if (++merges === 2) throw new Error("killed");
            return HANDLERS.merge(step, ctx);
          },
        },
      };
      await expect(stepWave("crust", killing)).rejects.toThrow("killed");
      const w = f.read();
      expect(
        w.lines
          .filter((/** @type {any} */ l) => /^merged /.test(l.result))
          .map((/** @type {any} */ l) => l.slice),
      ).toEqual([1]);
      await stepWave("crust", f.deps);
      expect(f.commits().filter((s) => s.startsWith("fix("))).toEqual([
        "fix(crust): loaf 2 (slice 2, BAKE-2)",
        "fix(crust): loaf 1 (slice 1, BAKE-1)",
      ]);
    },
    scaledWait(60_000),
  );

  it(
    "a merge half done after its begun line is aborted, then merged, with other lines after the begun one",
    async () => {
      const f = fixture();
      let w = applyResult(
        f.wave,
        { kind: "merge", slice: 1, head: f.heads[1], subject: "x" },
        { begun: "m1" },
        T0 + 1000,
      );
      w = applyResult(
        w,
        { kind: "check", slice: 2, head: "feed", key: "check:9" },
        { job: "j-old" },
        T0 + 2000,
      );
      writeWave(w, f.hub);
      git(f.topicDir, ["merge", "--no-ff", "--no-commit", `slice/crust/1`]);
      expect(existsSync(join(f.main, ".git", "worktrees", "crust", "MERGE_HEAD"))).toBe(true);
      await stepWave("crust", f.deps);
      const after = f.read();
      expect(after.lines.some((/** @type {any} */ l) => l.merge === "m1" && l.result === "aborted")).toBe(
        true,
      );
      expect(after.slices.map((/** @type {any} */ s) => s.state)).toEqual(["done", "done"]);
      expect(gitOut(f.topicDir, ["status", "--porcelain"])).toBe("");
    },
    scaledWait(60_000),
  );

  it(
    "a half-done merge with no begun line and a live wake is left alone: nothing aborted, nothing merged",
    async () => {
      const f = fixture();
      let w = applyResult(
        f.wave,
        { kind: "raise", case: "conflict", slice: 1, evidence: { files: ["x"] } },
        {},
        T0 + 1000,
      );
      w = applyResult(
        w,
        { kind: "wake", exception: w.exceptions[0].id, slice: 1 },
        { agent: "w1" },
        T0 + 2000,
      );
      writeWave(w, f.hub);
      git(f.topicDir, ["merge", "--no-ff", "--no-commit", `slice/crust/1`]);
      const head = gitOut(f.topicDir, ["rev-parse", "HEAD"]);
      await stepWave("crust", f.deps);
      expect(existsSync(join(f.main, ".git", "worktrees", "crust", "MERGE_HEAD"))).toBe(true);
      expect(gitOut(f.topicDir, ["rev-parse", "HEAD"])).toBe(head);
      expect(f.read().lines.filter((/** @type {any} */ l) => l.step === "merge")).toEqual([]);
    },
    scaledWait(60_000),
  );
});

describe("job steps", () => {
  /** A wave whose slices are all done, and a seam with a fake two-part `pr` job step. */
  const landing = () => {
    /** @type {string[]} */
    const ran = [];
    const seam = {
      steps: {},
      commands: {},
      jobSteps: {
        pr: [
          { name: "push", run: () => void ran.push("push") },
          { name: "open", run: () => void ran.push("open") },
        ],
      },
    };
    const f = fixture({ slices: [1], seams: [seam] });
    const w = structuredClone(f.wave);
    w.slices[0].state = "done";
    w.slices[0].mergeSha = f.heads[1];
    writeWave(w, f.hub);
    return { f, ran };
  };

  it(
    "a kind in jobSteps starts one job running this release's front door; do run twice does each part once",
    async () => {
      const { f, ran } = landing();
      await stepWave("crust", f.deps);
      await stepWave("crust", f.deps);
      expect(f.started).toHaveLength(1);
      expect(f.started[0].cmd).toEqual([...frontDoor(join(HERE, "..", "..")), "lander", "do", "crust", "pr"]);
      expect(await doJob("crust", "pr", f.deps)).toBe(0);
      expect(ran).toEqual(["push", "open"]);
      f.jobs.j1 = { id: "j1", state: "running" };
      const halfway = f.read();
      halfway.lines = halfway.lines.filter((/** @type {any} */ l) => l.ended == null);
      writeWave(halfway, f.hub);
      expect(await doJob("crust", "pr", f.deps)).toBe(0);
      expect(ran).toEqual(["push", "open"]);
    },
    scaledWait(60_000),
  );

  it(
    "a do job whose part can't get the lock exits 75; the next step starts it again with no exception",
    async () => {
      const { f, ran } = landing();
      await stepWave("crust", f.deps);
      const holder = spawnGroup("sleep", ["30"]);
      mkdirSync(f.env.RISA_LANDER_DIR, { recursive: true });
      writeFileSync(
        join(f.env.RISA_LANDER_DIR, "crust.lock"),
        JSON.stringify({ pid: holder.pid, startedAt: iso(Date.now() + 5000) }),
      );
      expect(await doJob("crust", "pr", { ...f.deps, partLockMs: 0 })).toBe(75);
      expect(ran).toEqual([]);
      holder.kill("SIGKILL");
      await new Promise((r) => holder.once("exit", r));
      f.jobs.j1 = { id: "j1", state: "failed", exit: 75 };
      await stepWave("crust", f.deps);
      expect(f.started.map((s) => s.id)).toEqual(["j1", "j2"]);
      expect(openCases(f.read())).toEqual([]);
    },
    scaledWait(60_000),
  );
});

describe("dispatcherRunning", () => {
  it("is false with its why for no lock, a dead pid, stopped and stuck; true otherwise, paused too", () => {
    const loopsDir = testTempDir("lander-dispatch-");
    const now = Date.now();
    // The lock as the dispatcher writes it: its bare pid (m1021: read as the tender's JSON, a
    // live dispatcher's lock named a dead pid).
    const lock = (/** @type {number} */ pid) => writeFileSync(join(loopsDir, ".dispatch.lock"), `${pid}\n`);
    const state = (/** @type {any} */ s) =>
      writeFileSync(join(loopsDir, ".dispatch.json"), JSON.stringify(s));
    const at = () => dispatcherRunning({}, now, { loopsDir });
    expect(at()).toMatchObject({ running: false, why: expect.stringMatching(/no lock/) });
    const dead = runGroup("true", []).pid;
    lock(/** @type {number} */ (dead));
    expect(at()).toMatchObject({ running: false, why: expect.stringMatching(/dead pid/) });
    lock(process.pid);
    state({ lastTickAt: now, stopped: { pid: process.pid, why: "by hand" } });
    expect(at()).toMatchObject({ running: false, why: expect.stringMatching(/stopped/) });
    state({ lastTickAt: now, paused: { at: iso(now), why: "the user's break" } });
    // A paused dispatcher still steps waves (RISA-2305).
    expect(at()).toMatchObject({ running: true });
    state({ lastTickAt: now - 3_600_000 });
    expect(at()).toMatchObject({ running: false, why: expect.stringMatching(/not ticking/) });
    state({ lastTickAt: now });
    expect(at()).toMatchObject({ running: true });
  });
});

describe("defaultDeps", () => {
  it("run goes through this release's bin/risa, so front commands such as backlog run too (m1021)", () => {
    const at = testTempDir("lander-run-bin-");
    const r = defaultDeps({ mainDir: at, env: { ...process.env, RISA_CONFIG: "" } }).run(["--root"]);
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe(join(HERE, "..", ".."));
  });

  it("job.list throws on a failed listing, never reading it as no jobs (RISA-2153)", () => {
    const run = () => ({ status: null, stdout: "", stderr: "spawnSync risa ENOBUFS" });
    expect(() => defaultDeps({ run }).job.list(["crust-1-20261204-090000-ab1"])).toThrow(
      /risa job list failed \(exit null\): spawnSync risa ENOBUFS/,
    );
  });

  it("a config that won't load: the project is the folder's name as before, and one lander line names the file (RISA-2817)", () => {
    const at = join(testTempDir("lander-run-config-"), "bakery");
    mkdirSync(at);
    const file = join(at, "risa.json");
    writeFileSync(file, "{ not json");
    /** @type {string[]} */
    const lines = [];
    const deps = defaultDeps({
      mainDir: at,
      env: { ...process.env, RISA_CONFIG: file },
      log: (/** @type {string} */ l) => void lines.push(l),
    });
    expect([deps.project, deps.project]).toEqual(["bakery", "bakery"]);
    expect(lines).toHaveLength(1);
    expect(lines[0].startsWith("lander: ")).toBe(true);
    expect(lines[0]).toContain(file);
  });
});

describe("read errors report themselves (RISA-3441, RISA-3442)", () => {
  it("a marker that can't be read or isn't JSON logs once; a missing one is null with no line", () => {
    const dir = testTempDir("lander-run-marker-");
    /** @type {string[]} */
    const lines = [];
    const at = {
      env: { ...process.env, RISA_LANDER_DIR: dir },
      log: (/** @type {string} */ l) => void lines.push(l),
    };
    expect(readMarker("crust", at)).toBeNull();
    expect(lines).toEqual([]);
    mkdirSync(join(dir, "crust.json"));
    expect(readMarker("crust", at)).toBeNull();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(join(dir, "crust.json"));
    writeFileSync(join(dir, "rye.json"), "{ half");
    expect(readMarker("rye", at)).toBeNull();
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(join(dir, "rye.json"));
  });

  it("naming a wave's jobs in a lander folder that can't be written logs through the deps' log, and the listing carries on", () => {
    const blocker = join(testTempDir("lander-run-jobs-"), "a-file");
    writeFileSync(blocker, "");
    /** @type {string[]} */
    const lines = [];
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const deps = defaultDeps({
        env: { ...process.env, RISA_LANDER_DIR: join(blocker, "lander") },
        run: () => ({ status: 0, stdout: "[]", stderr: "" }),
        log: (/** @type {string} */ l) => void lines.push(l),
      });
      expect(deps.job.list(["crust-1-20261204-090000-ab1"], "crust")).toEqual([]);
      expect(lines.filter((l) => l.includes("crust's jobs"))).toHaveLength(1);
      expect(err).not.toHaveBeenCalled();
    } finally {
      err.mockRestore();
    }
  });
});

describe("the hub and other machines", () => {
  it(
    "a dead hub: one line, exit 0, nothing merged",
    async () => {
      const f = fixture();
      writeMarker("crust", { wave: 1, startedAt: f.wave.startedAt }, { env: f.env });
      const dead = {
        env: { ...f.env, RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet" },
        dir: join(f.root, "dead-cache"),
        log: () => {},
      };
      expect(await tickAll({ ...f.deps, hub: dead })).toBe(0);
      expect(f.lines).toHaveLength(1);
      expect(f.lines[0]).toMatch(/hub is down/);
      expect(f.commits()).toEqual(["init"]);
    },
    scaledWait(60_000),
  );

  it(
    "another machine's step is refused naming the first; its request is applied by the first; an earlier wave's is ignored",
    async () => {
      const f = fixture({ slices: [1], checked: false, pglite: true });
      await stepWave("crust", f.deps);
      expect(f.started).toHaveLength(1);
      const before = JSON.stringify(f.read());
      const b = { ...f.deps, machine: "oven-b" };
      await expect(stepWave("crust", b)).rejects.toThrow(/oven-a/);
      expect(JSON.stringify(f.read())).toBe(before);

      askBack({
        project: f.project,
        topic: "crust",
        wave: 0,
        startedAt: f.wave.startedAt,
        why: "old",
        by: "oven-b",
        ...f.hub,
      });
      await stepWave("crust", f.deps);
      expect(f.read().backAsked).toBeNull();

      askBack({
        project: f.project,
        topic: "crust",
        wave: 1,
        startedAt: f.wave.startedAt,
        why: "the user asked",
        by: "oven-b",
        ...f.hub,
        now: T0 + 120_000,
      });
      f.check(1, f.heads[1]);
      await stepWave("crust", f.deps);
      const w = f.read();
      expect(w.backAsked).toMatchObject({ why: "the user asked" });
      expect(f.stopped).toEqual(["j1"]);
      expect(w.slices[0].mergeSha).toBeNull();
      expect(f.commits()).toEqual(["init"]);
    },
    scaledWait(60_000),
  );
});

describe("the tick", () => {
  it("with no marker makes no hub call, runs no command and prints nothing, with a hub and with none", async () => {
    for (const url of [hubUrl, ""]) {
      const dir = testTempDir("lander-none-");
      const boom = () => {
        throw new Error("called");
      };
      /** @type {string[]} */
      const lines = [];
      const env = { ...process.env, RISA_HUB_URL: url, RISA_LANDER_DIR: join(dir, "lander") };
      const deps = /** @type {any} */ ({
        env,
        mainDir: dir,
        log: (/** @type {string} */ l) => lines.push(l),
        run: boom,
        git: boom,
        job: { start: boom, list: boom, stop: boom },
        hub: { env, hub: boom, dir, log: boom },
        seams: [],
        get project() {
          return boom();
        },
      });
      expect(await tickAll(deps)).toBe(0);
      expect(lines).toEqual([]);
    }
  });

  it(
    "a row read that exits 69: one line, no step; a row without the flag asks the wave back",
    async () => {
      const f = fixture({ slices: [1], row: { status: 69 } });
      writeMarker("crust", { wave: 1, startedAt: f.wave.startedAt }, { env: f.env });
      const before = JSON.stringify(f.read());
      await tickAll(f.deps);
      expect(f.lines).toHaveLength(1);
      expect(JSON.stringify(f.read())).toBe(before);

      const g = fixture({ slices: [1], row: { status: 0, flags: ["standing"] } });
      writeMarker("crust", { wave: 1, startedAt: g.wave.startedAt }, { env: g.env });
      await tickAll(g.deps);
      expect(g.read().backAsked).toMatchObject({ why: expect.stringMatching(/lost the lander flag/) });
      expect(g.commits()).toEqual(["init"]);
    },
    scaledWait(60_000),
  );

  it(
    "while another live process holds the topic's lock: one line naming the pid, no step",
    async () => {
      const f = fixture({ slices: [1] });
      writeMarker("crust", { wave: 1, startedAt: f.wave.startedAt }, { env: f.env });
      const holder = spawnGroup("sleep", ["30"]);
      writeFileSync(
        join(f.env.RISA_LANDER_DIR, "crust.lock"),
        JSON.stringify({ pid: holder.pid, startedAt: iso(Date.now() + 5000) }),
      );
      await tickAll(f.deps);
      expect(f.lines).toEqual([expect.stringContaining(`pid ${holder.pid}`)]);
      expect(f.commits()).toEqual(["init"]);
      holder.kill("SIGKILL");
    },
    scaledWait(60_000),
  );
});

describe("the review's fixes", () => {
  it(
    "a slice session ended while marked rotating: restarted once the grace from its marking is over (RISA-2059, RISA-2556)",
    async () => {
      for (const [ago, restarts] of /** @type {const} */ ([
        [3 * 3_600_000, 1],
        [0, 0],
      ])) {
        const f = fixture({ slices: [1] });
        const deps = { ...f.deps, session: undefined };
        const dir = f.env.RISA_SESSIONS_DIR;
        mkdirSync(dir, { recursive: true });
        const file = join(dir, "slice-crust-1.json");
        writeFileSync(file, JSON.stringify({ kind: "slice", started: iso(T0 + 1000), rotating: true }));
        utimesSync(file, (T0 - ago) / 1000, (T0 - ago) / 1000);
        const facts = await gatherFacts(f.read(), deps);
        expect(facts.slices[1].session).toMatchObject({ live: false, rotating: T0 - ago });
        await stepWave("crust", deps);
        expect(openCases(f.read())).toEqual([]);
        expect(f.runs.filter((r) => r.args.includes("--restart"))).toHaveLength(restarts);
        expect(f.commits()).toEqual(["init"]);
      }
    },
    scaledWait(60_000),
  );

  it(
    "tick --dry-run with a hand-back request writes nothing, saying what it would do (RISA-2060)",
    async () => {
      const f = fixture({ slices: [1] });
      askBack({
        project: f.project,
        topic: "crust",
        wave: 1,
        startedAt: f.wave.startedAt,
        why: "the user asked",
        by: "oven-b",
        ...f.hub,
        now: T0 + 120_000,
      });
      writeMarker("crust", { wave: 1, startedAt: f.wave.startedAt }, { env: f.env });
      const before = JSON.stringify(f.read());
      await tickAll({ ...f.deps, dryRun: true });
      expect(JSON.stringify(f.read())).toBe(before);
      expect(f.lines).toEqual([expect.stringMatching(/would take the hand-back asked by oven-b/)]);
      await tickAll(f.deps);
      expect(f.read().backAsked).toMatchObject({ why: "the user asked" });
    },
    scaledWait(60_000),
  );

  it(
    "a tick on a back wave stops its live wake and review agent before clearing the marker; a dry run only says so (RISA-2201)",
    async () => {
      const f = fixture({ slices: [1] });
      const w = f.read();
      w.state = "back";
      w.exceptions.push({
        id: "e1",
        case: "red-check",
        slice: 1,
        state: "open",
        wakes: ["w1", "w2"],
        tries: 2,
        ask: null,
      });
      w.slices[0].reviewAgent = { id: "r1", head: f.heads[1] };
      w.stopped = ["w1"];
      writeWave(w, f.hub);
      writeMarker("crust", { wave: 1, startedAt: f.wave.startedAt }, { env: f.env });
      await tickAll({ ...f.deps, dryRun: true });
      expect(f.stopped).toEqual([]);
      expect(f.lines.some((l) => /would stop r1, w2\b/.test(l))).toBe(true);
      /** @type {boolean[]} */
      const markerThere = [];
      await tickAll({
        ...f.deps,
        job: {
          ...f.deps.job,
          stop: (/** @type {string} */ id) => {
            markerThere.push(readMarker("crust", { env: f.env }) != null);
            f.stopped.push(id);
          },
        },
      });
      expect(f.stopped.sort()).toEqual(["r1", "w2"]);
      expect(markerThere).toEqual([true, true]);
      expect(readMarker("crust", { env: f.env })).toBeFalsy();
    },
    scaledWait(60_000),
  );

  describe("a wake whose job record ended while its side session runs (RISA-2172)", () => {
    /** A wave with slice 1's red-check open, its one wake w1's job record ended. */
    function endedWake(/** @type {any} */ o = {}) {
      const f = fixture({ slices: [1] });
      const w = f.read();
      w.wakes = 1;
      w.exceptions.push({
        id: "e1",
        case: "red-check",
        slice: 1,
        state: "open",
        wakes: ["w1"],
        tries: 1,
        ask: null,
      });
      writeWave(w, f.hub);
      f.jobs.w1 = { id: "w1", state: o.lost ? "lost" : "failed", exit: 1 };
      /** @type {any[]} */
      const woken = [];
      const deps = {
        ...f.deps,
        handlers: { wake: (/** @type {any} */ s) => (woken.push(s), { agent: `w${woken.length + 1}` }) },
      };
      return { f, deps, woken };
    }

    it(
      "while the session runs a tick starts no second wake; once it is gone the next does",
      async () => {
        for (const lost of [false, true]) {
          const { f, deps, woken } = endedWake({ lost });
          let live = true;
          const sideLive = (/** @type {string} */ id) => id === "w1" && live;
          await stepWave("crust", { ...deps, sideLive });
          expect(woken).toEqual([]);
          expect(f.read().exceptions[0]).toMatchObject({ state: "open", wakes: ["w1"], tries: 1 });
          expect(f.read().state).not.toBe("back");
          live = false;
          await stepWave("crust", { ...deps, sideLive });
          expect(woken).toHaveLength(1);
          expect(f.read().exceptions[0]).toMatchObject({ wakes: ["w1", "w2"], tries: 2 });
        }
      },
      scaledWait(60_000),
    );

    it(
      "a hand-back stops the ended-record wake whose session runs",
      async () => {
        const { f, deps, woken } = endedWake();
        askBack({
          project: f.project,
          topic: "crust",
          wave: 1,
          startedAt: f.wave.startedAt,
          why: "the user asked",
          by: "oven-b",
          ...f.hub,
          now: T0 + 120_000,
        });
        const sideLive = (/** @type {string} */ id) => id === "w1" && !f.stopped.includes(id);
        for (let i = 0; i < 4; i++) await stepWave("crust", { ...deps, sideLive });
        expect(f.stopped).toEqual(["w1"]);
        expect(woken).toEqual([]);
      },
      scaledWait(60_000),
    );

    it(
      "with no sideLive reads side-<id>.json: this process's pid is live, a dead pid's ended",
      async () => {
        const { f } = endedWake();
        const w = f.read();
        w.exceptions.push({
          id: "e2",
          case: "red-check",
          slice: 1,
          state: "open",
          wakes: ["w2"],
          tries: 1,
          ask: null,
        });
        f.jobs.w2 = { id: "w2", state: "failed", exit: 1 };
        const dead = runGroup(process.execPath, ["-e", ""]).pid;
        const dir = join(testTempDir("lander-side-"), "sessions");
        mkdirSync(dir);
        writeFileSync(join(dir, "side-w1.json"), JSON.stringify({ session: "side-w1", pid: process.pid }));
        writeFileSync(join(dir, "side-w2.json"), JSON.stringify({ session: "side-w2", pid: dead }));
        const facts = await gatherFacts(w, { ...f.deps, env: { ...f.env, RISA_SESSIONS_DIR: dir } });
        expect(facts.agents).toMatchObject({ w1: { state: "live" }, w2: { state: "ended" } });
        expect(facts.jobs).toMatchObject({ w1: { state: "ended" }, w2: { state: "ended" } });
      },
      scaledWait(60_000),
    );

    it(
      "with no sideLive a side record whose pid lives but whose start is an hour off reads ended (a reused pid, RISA-3880)",
      async () => {
        const { f } = endedWake();
        const w = f.read();
        w.exceptions.push({
          id: "e2",
          case: "red-check",
          slice: 1,
          state: "open",
          wakes: ["w2"],
          tries: 1,
          ask: null,
        });
        f.jobs.w2 = { id: "w2", state: "failed", exit: 1 };
        const born = Date.now() - process.uptime() * 1000;
        const dir = join(testTempDir("lander-side-"), "sessions");
        mkdirSync(dir);
        const side = (/** @type {string} */ id, /** @type {number} */ at) =>
          writeFileSync(
            join(dir, `side-${id}.json`),
            JSON.stringify({ session: `side-${id}`, pid: process.pid, started: new Date(at).toISOString() }),
          );
        side("w1", born);
        side("w2", born - 3_600_000);
        const facts = await gatherFacts(w, { ...f.deps, env: { ...f.env, RISA_SESSIONS_DIR: dir } });
        expect(facts.agents).toMatchObject({ w1: { state: "live" }, w2: { state: "ended" } });
      },
      scaledWait(60_000),
    );
  });

  it(
    "a merge retried after a kill closes the interrupted begun line; a later merge by hand is left alone (RISA-2061)",
    async () => {
      const f = fixture();
      const w = applyResult(
        f.wave,
        { kind: "merge", slice: 1, head: f.heads[1], subject: "x" },
        { begun: "m1" },
        T0 + 1000,
      );
      writeWave(w, f.hub);
      await stepWave("crust", f.deps);
      const after = f.read();
      expect(after.slices.map((/** @type {any} */ s) => s.state)).toEqual(["done", "done"]);
      expect(after.lines.some((/** @type {any} */ l) => l.merge === "m1" && l.result === "interrupted")).toBe(
        true,
      );
      expect(openMerge(after)).toBeNull();

      git(f.main, ["checkout", "-q", "-b", "rye"]);
      writeFileSync(join(f.main, "rye.txt"), "rye\n");
      git(f.main, ["add", "rye.txt"]);
      git(f.main, ["commit", "-q", "-m", "rye"]);
      git(f.topicDir, ["merge", "--no-ff", "--no-commit", "rye"]);
      const mergeHead = join(f.main, ".git", "worktrees", "crust", "MERGE_HEAD");
      expect(existsSync(mergeHead)).toBe(true);
      await stepWave("crust", f.deps);
      expect(existsSync(mergeHead)).toBe(true);
      expect(f.read().lines.filter((/** @type {any} */ l) => l.result === "aborted")).toEqual([]);
    },
    scaledWait(60_000),
  );

  it(
    "paths.judgment and the project's name come from the config RISA_CONFIG names (RISA-2062)",
    async () => {
      const f = fixture({ slices: [1], files: { 1: "oven/heat.txt" }, paths: { judgment: ["oven"] } });
      await stepWave("crust", f.deps);
      expect(openCases(f.read())).toEqual(["judgment-path:1"]);
      expect(f.commits()).toEqual(["init"]);
      expect(defaultDeps({ mainDir: f.main, env: f.env }).project).toBe("fixture");
    },
    scaledWait(60_000),
  );

  it(
    "the slice and PRD branches follow the config's prefixes: a slice's files are read from them (RISA-2063)",
    async () => {
      const prefixes = { prd: "topic/", slice: "part/" };
      const f = fixture({ slices: [1], prefixes, files: { 1: "oven/heat.txt" }, judgment: ["oven"] });
      await stepWave("crust", f.deps);
      expect(openCases(f.read())).toEqual(["judgment-path:1"]);
      expect(f.commits()).toEqual(["init"]);
      const g = fixture({ slices: [1], prefixes });
      await stepWave("crust", g.deps);
      expect(g.commits()[0]).toBe("fix(crust): loaf 1 (slice 1, BAKE-1)");
    },
    scaledWait(60_000),
  );
});
