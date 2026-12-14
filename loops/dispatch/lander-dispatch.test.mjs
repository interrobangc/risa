// The dispatcher and the lander (fix-lander slice 8, RISA-2064): rule 2's lander cases in the
// pick, the opener's fresh start for a marked record, the lander tick's session mark by marker,
// and the dispatcher's lander tick (after the job tick; paused or not, RISA-2305; never in the outage tick;
// a failure or a timeout one line) on dispatch-fixture.mjs's repo, with a stand-in lander.ts
// and, for a wave stepped after `risa lander start`, the real one on a hub (freshHub). All
// fictional: a bakery project, topic `crust`, machine oven-a.
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { toolCmd } from "../config/config.ts";
import { pick } from "./dispatch-pick.mjs";
import {
  HERE,
  T0,
  askFile,
  calls,
  deadRecord,
  dstate,
  env as fixtureEnv,
  loops,
  main,
  ok,
  openCalls,
  scripts,
  sessions,
  setRows,
  useDispatchRepo,
  worktree,
} from "./dispatch-fixture.mjs";
import { HubDown } from "../store/hub-db.ts";
import { newWave } from "./lander-plan.ts";
import { commands as startCommands } from "./lander-start.ts";
import { readMarker, readWave, writeMarker, writeWave } from "./lander-store.ts";
import { tickAll } from "./lander.ts";
import { chooseCommand } from "../sessions/open-session.ts";
import { readRecord, writeRecord } from "../sessions/sessions.ts";
import { ROOT } from "../test-support/test-backlog-files.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const NOW = Date.parse("2026-12-04T09:00:00.000Z");
const iso = (/** @type {number} */ ms) => new Date(ms).toISOString();

// ---- the pick ------------------------------------------------------------------------------

const crust = (/** @type {Record<string, any>} */ extra = {}) => ({
  topic: "crust",
  flags: ["standing", "lander"],
  after: [],
  hot: [],
  state: "running",
  waiting: 1,
  open: 1,
  ...extra,
});
const facts = (/** @type {Record<string, any>} */ s, /** @type {Record<string, any>} */ more = {}) => ({
  now: NOW,
  rows: [crust(more.row)],
  worktrees: [{ name: "crust", branch: "prd/crust" }],
  sessions: [{ name: "prd-crust", live: false, managed: true, ...s }],
  ...more.facts,
});

describe("rule 2's lander cases", () => {
  it("running: not reopened, with the PRD's reason; open: a reopen with counted false, but not on a held row", () => {
    const running = pick(facts({ lander: "running" }));
    expect(running.action).not.toBe("reopen");
    expect(running.reasons.find((r) => r.topic === "crust")?.why).toBe(
      `its wave is run by the lander (\`${toolCmd.prd} lander state crust\`): not reopened`,
    );
    expect(pick(facts({ lander: "open" }))).toMatchObject({
      action: "reopen",
      topic: "crust",
      session: "prd-crust",
      counted: false,
    });
    // A held row's closer stays down too (RISA-2571).
    const held = pick(facts({ lander: "open" }, { row: { flags: ["standing", "lander", "hold"] } }));
    expect(held.action).not.toBe("reopen");
    expect(held.reasons.find((r) => r.topic === "crust")?.why).toMatch(/^on hold/);
    // Past the reopen limit too: that count is not its.
    expect(pick(facts({ lander: "open" }, { facts: { reopens: { "prd-crust": 2 } } }))).toMatchObject({
      action: "reopen",
      counted: false,
    });
    // Marked opened (the closer was taken): an ordinary death, counted.
    const opened = pick(facts({ lander: "opened" }));
    expect(opened.action).toBe("reopen");
    expect(opened.counted).toBeUndefined();
  });

  it("open on a standing row with no item open and no slice worktree: still a reopen", () => {
    expect(pick(facts({ lander: "open" }, { row: { waiting: 0, open: 0 } }))).toMatchObject({
      action: "reopen",
      counted: false,
    });
    expect(pick(facts({}, { row: { waiting: 0, open: 0 } })).action).toBe("none");
  });

  it("a record that isn't managed: open is reopened, running is not", () => {
    expect(pick(facts({ lander: "open", managed: false }))).toMatchObject({
      action: "reopen",
      counted: false,
    });
    expect(pick(facts({ lander: "running", managed: false })).action).toBe("none");
  });

  it("a drain and a usage stall pass the closer over as any reopen", () => {
    const drain = { state: /** @type {const} */ ("draining"), why: "five-hour at 91%" };
    expect(pick(facts({ lander: "open" }, { facts: { drain } })).action).toBe("none");
    expect(pick(facts({ lander: "open", stalled: true })).action).toBe("none");
  });
});

// ---- the opener ----------------------------------------------------------------------------

describe("the opener's choice for a marked record", () => {
  it("is fresh with the resume prompt, never the saved conversation, tab or headless", () => {
    const base = {
      dir: "/w/.loops/crust",
      branch: "prd/crust",
      conversation: true,
      runThrough: true,
      wrapper: "/o/session.sh",
    };
    for (const lander of ["open", "opened", "running"]) {
      const tab = chooseCommand({ ...base, record: { managed: true, lander } });
      expect(tab.mode).toBe("fresh");
      expect(tab.command).toContain(`"$(/o/prompt.sh orchestrator crust --resume --auto)"`);
      const headless = chooseCommand({
        ...base,
        record: { managed: true, lander, headless: true, sessionId: "s1", configDir: "/c" },
        headless: { live: false, configDir: "/c", transcript: true },
      });
      expect(headless.mode).toBe("fresh");
      expect(headless.command).toContain("--resume --auto)");
    }
    expect(chooseCommand({ ...base, record: { managed: true } }).mode).toBe("continue");
  });
});

// ---- the lander tick's session mark --------------------------------------------------------

/** The hub's records.put and records.list in memory, each call counted. */
function memoryHub() {
  /** @type {Map<string, any>} */
  const rows = new Map();
  const fn = (/** @type {string} */ op, /** @type {any} */ a) => {
    fn.calls++;
    if (op === "records.put") {
      rows.set(`${a.kind}\0${a.key}`, { key: a.key, kind: a.kind, record: JSON.stringify(a.record) });
      return { written: true };
    }
    if (op === "records.list")
      return [...rows.values()]
        .filter((r) => r.kind === a.kind)
        .map((r) => ({ key: r.key, record: JSON.parse(r.record) }));
    throw new Error(`no hub op ${op}`);
  };
  fn.calls = 0;
  return fn;
}

/**
 * A bakery main folder, prd-crust's record, wave 1 on an in-memory hub in STATE (none: no wave)
 * and a marker for wave MARKER, with fake effects.
 * @param {{ state?: string | null, marker?: number | null, record?: Record<string, unknown>,
 *   wave?: Record<string, any>, jobs?: any[] }} [o]
 */
function markFixture(o = {}) {
  const root = testTempDir("lander-mark-");
  const main = join(root, "bakery");
  mkdirSync(main);
  const sessionsDir = join(root, "sessions");
  const env = {
    ...process.env,
    RISA_CONFIG: FIXTURE_CONFIG,
    RISA_HUB_URL: "pglite:/nowhere",
    RISA_MACHINE_NAME: "oven-a",
    RISA_LANDER_DIR: join(root, "lander"),
    RISA_SESSIONS_DIR: sessionsDir,
    RISA_JOBS_DIR: join(root, "jobs"),
    RISA_WATCH_DIR: join(root, "watch"),
    RISA_RUN_LOG: join(root, "run-log.jsonl"),
  };
  const call = memoryHub();
  const hub = { env, dir: join(root, "hub-cache"), log: () => {}, hub: call };
  if (o.state !== null) {
    const w = newWave({
      project: "bakery",
      topic: "crust",
      wave: 1,
      slices: [{ n: 1, id: "BAKE-1", title: "the crust browns" }],
      machine: "oven-a",
      now: NOW,
    });
    writeWave({ ...w, state: o.state ?? "running", ...o.wave }, hub);
  }
  if (o.marker !== null)
    writeMarker("crust", { wave: o.marker ?? 1, startedAt: iso(NOW) }, { env, cwd: main });
  if (o.record !== undefined)
    writeRecord(sessionsDir, "prd-crust", { kind: "prd", topic: "crust", ...o.record });
  /** @type {string[]} */
  const lines = [];
  const none = join(root, "none");
  const deps = /** @type {any} */ ({
    env,
    now: () => NOW + 60_000,
    log: (/** @type {string} */ l) => lines.push(l),
    mainDir: main,
    project: "bakery",
    machine: "oven-a",
    topicDir: () => none,
    sliceDir: () => none,
    run: (/** @type {string[]} */ args) =>
      args[0] === "backlog"
        ? { status: 0, stdout: JSON.stringify({ topic: "crust", flags: ["standing", "lander"] }), stderr: "" }
        : { status: 0, stdout: "", stderr: "" },
    git: () => ({ status: 1, stdout: "", stderr: "" }),
    job: { start: () => "j1", list: () => o.jobs ?? [], stop: () => {} },
    hub,
    seams: [],
    watch: () => ({}),
    session: () => ({ live: true, started: iso(NOW) }),
    limitMark: () => false,
    asks: () => ({}),
  });
  const rec = () => readRecord(sessionsDir, "prd-crust");
  const marker = () => readMarker("crust", { env, cwd: main });
  return { root, env, hub, call, deps, lines, rec, marker, sessionsDir };
}

describe("the lander tick's session mark, by marker", () => {
  it("a landed wave and a back wave each set open and clear the marker once; only the back one leaves landerBack", async () => {
    for (const state of ["landed", "back"]) {
      const f = markFixture({ state, record: { lander: "running" } });
      await tickAll(f.deps);
      expect(f.rec()?.lander).toBe("open");
      expect(f.marker()).toBeNull();
      if (state === "back") expect(f.rec()?.landerBack).toBe(1);
      else expect(f.rec()).not.toHaveProperty("landerBack");
      expect(f.lines).toHaveLength(1);
      // The second tick: nothing, and no hub call.
      const called = f.call.calls;
      await tickAll(f.deps);
      expect(f.call.calls).toBe(called);
      expect(f.lines).toHaveLength(1);
    }
  });

  it("a marker with no wave of its number (a crashed start): open, the marker cleared", async () => {
    for (const o of [{ state: null }, { marker: 2 }]) {
      const f = markFixture({ ...o, record: { lander: "running" } });
      await tickAll(f.deps);
      expect(f.rec()?.lander).toBe("open");
      expect(f.marker()).toBeNull();
    }
  });

  it("a running wave whose mark a session start cleared gets running back; one asked back with its landing job live stays running", async () => {
    const f = markFixture({ record: { managed: true } });
    await tickAll(f.deps);
    expect(f.rec()?.lander).toBe("running");
    expect(f.marker()).not.toBeNull();

    const g = markFixture({
      record: { lander: "running" },
      wave: {
        backAsked: { why: "the user asked", by: "oven-a", at: iso(NOW) },
        jobs: { land: { id: "j9", lost: 0 } },
      },
      jobs: [{ id: "j9", state: "running" }],
    });
    await tickAll(g.deps);
    expect(g.rec()?.lander).toBe("running");
    expect(g.marker()).not.toBeNull();
    expect(readWave("bakery", "crust", g.hub).state).toBe("running");
  });

  it("a dead hub leaves marker and mark as they were", async () => {
    const f = markFixture({ record: { lander: "running" } });
    f.hub.hub = /** @type {any} */ (
      () => {
        throw new HubDown("connect ECONNREFUSED 127.0.0.1:1");
      }
    );
    await tickAll(f.deps);
    expect(f.lines).toEqual([expect.stringMatching(/hub is down/)]);
    expect(f.rec()?.lander).toBe("running");
    expect(f.marker()).not.toBeNull();
  });

  it("a record marked running with no marker is set open with one line, and no hub is called", async () => {
    const f = markFixture({ marker: null, record: { lander: "running" } });
    f.hub.hub = /** @type {any} */ (
      () => {
        throw new Error("the hub was called");
      }
    );
    await tickAll(f.deps);
    expect(f.rec()?.lander).toBe("open");
    expect(f.lines).toEqual([expect.stringContaining("prd-crust")]);
    await tickAll(f.deps);
    expect(f.lines).toHaveLength(1);
  });
});

// ---- the dispatcher --------------------------------------------------------------------------

useDispatchRepo();

// One hub for the file (freshHub: a test Postgres database, else a PGlite folder), for the real lander's wave.
const hubRoot = tempDir("lander-dispatch-hub-");
let hubUrl = "";
let dropHub = async () => {};
afterAll(() => dropHub());
beforeAll(async () => {
  ({ url: hubUrl, drop: dropHub } = await freshHub(join(hubRoot, "hub")));
  // The hub child the copy's store spawns, the hub's migrations it reads its schema from, and
  // the packages it loads.
  copyLoops(main, { roots: ["loops/store/hub-ops.ts"] });
  cpSync(join(ROOT, "db", "migrations"), join(main, "db", "migrations"), { recursive: true });
  if (!existsSync(join(main, "node_modules")))
    symlinkSync(join(ROOT, "node_modules"), join(main, "node_modules"));
}, scaledWait(120_000));
afterAll(() => removeTemp(hubRoot));

// A stand-in lander.ts: records its arguments, prints a line, exits STUB_LANDER_EXIT, sleeps
// STUB_LANDER_SLEEP seconds first.
const LANDER_STUB = `import { appendFileSync } from "node:fs";
appendFileSync(process.env.STUB_STATE + "/lander.calls", process.argv.slice(2).join(" ") + "\\n");
const exit = Number(process.env.STUB_LANDER_EXIT || 0);
const sleep = Number(process.env.STUB_LANDER_SLEEP || 0);
setTimeout(() => {
  console.log("lander crust: stepped");
  if (exit) console.error("the lander broke");
  process.exit(exit);
}, sleep * 1000);
`;
// The stand-in, and a marker so the dispatcher spawns it (no marker and no running mark: no child).
const STUB_MARKER = () => join(loops, ".lander", "crust-stub.json");
const useStub = () => {
  writeFileSync(scripts("dispatch/lander.ts"), LANDER_STUB);
  mkdirSync(dirname(STUB_MARKER()), { recursive: true });
  writeFileSync(STUB_MARKER(), JSON.stringify({ topic: "crust-stub", wave: 1, startedAt: iso(T0 * 1000) }));
};
const useReal = () => cpSync(join(HERE, "lander.ts"), scripts("dispatch/lander.ts"));

/** @type {NodeJS.ProcessEnv} */
let saved;
let cwd = "";
beforeEach(() => {
  saved = { ...process.env };
  Object.assign(process.env, fixtureEnv, { RISA_MACHINE_NAME: "oven-a", RISA_MESSAGES_WATCH: "off" });
  cwd = process.cwd();
  process.chdir(main);
});
afterEach(() => {
  rmSync(STUB_MARKER(), { force: true });
  process.chdir(cwd);
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
});

/** A stand-in home.mjs: the home held here. */
const homeHere = {
  homeTick: () => ({
    name: "bakery",
    me: "oven-a",
    away: {},
    unknown: [],
    lines: [],
    blocked: null,
    inboxWhy: null,
    state: {},
  }),
};

/** One tick in this process with EXTRA in its environment; its result. */
const tick = async (
  /** @type {Record<string, any>} */ opts = {},
  /** @type {Record<string, string>} */ extra = {},
) => {
  const { pathsOf, tick: run } = await import(scripts("dispatch.mjs"));
  for (const k of ["STUB_BACKLOG_EXIT", "STUB_BACKLOG_ERR", "STUB_LANDER_EXIT", "STUB_LANDER_SLEEP"])
    delete process.env[k];
  Object.assign(process.env, extra);
  const e = { ...process.env };
  return run(pathsOf(main, e), {
    env: e,
    say: () => {},
    releases: () => [],
    outage: null,
    fleet: null,
    home: homeHere,
    backlogHub: () => false,
    pinMarks: () => null,
    ...opts,
  });
};

/** A job record a reboot left (its runner gone): the job tick says it was lost. */
function lostJob(/** @type {string} */ dir) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "proof.json"),
    JSON.stringify({
      id: "proof",
      label: "proof",
      cmd: ["true"],
      cwd: main,
      owner: "main",
      started: iso(T0 * 1000 - 60_000),
      state: "running",
      runnerPid: 999_999,
      pid: 999_999,
    }),
  );
}

describe("the dispatcher's lander tick", () => {
  it(
    "runs once after the job tick and logs its line; a paused tick too",
    async () => {
      useStub();
      const jobs = join(hubRoot, "jobs-proof");
      lostJob(jobs);
      const r = await tick({}, { RISA_JOBS_DIR: jobs });
      expect(calls("lander")).toEqual(["tick --drain normal"]);
      const jobAt = r.lines.findIndex((/** @type {string} */ l) => l.startsWith("jobs: "));
      const landerAt = r.lines.indexOf("lander: lander crust: stepped");
      expect(jobAt).toBeGreaterThanOrEqual(0);
      expect(landerAt).toBeGreaterThan(jobAt);

      writeFileSync(
        join(loops, ".dispatch.json"),
        JSON.stringify({ ...dstate(), paused: { why: "baking" } }),
      );
      const paused = await tick();
      expect(calls("lander")).toEqual(["tick --drain normal", "tick --drain normal"]);
      expect(paused.lines).toContain("lander: lander crust: stepped");
    },
    scaledWait(60_000),
  );

  it(
    "the outage tick doesn't run it, and still drains jobs",
    async () => {
      useStub();
      const jobs = join(hubRoot, "jobs-outage");
      lostJob(jobs);
      const r = await tick(
        { backlogHub: () => true },
        {
          RISA_JOBS_DIR: jobs,
          STUB_BACKLOG_EXIT: "69",
          STUB_BACKLOG_ERR:
            "backlog: the hub is down (connect ECONNREFUSED 127.0.0.1:1); nothing was read or written",
        },
      );
      expect(dstate().hubDown).toBe(true);
      expect(r.lines.some((/** @type {string} */ l) => l.startsWith("jobs: "))).toBe(true);
      expect(calls("lander")).toEqual([]);
    },
    scaledWait(60_000),
  );

  it(
    "a failing lander tick and one past its timeout are one line each, and the tick goes on",
    async () => {
      useStub();
      const failed = await tick({}, { STUB_LANDER_EXIT: "3" });
      expect(
        failed.lines.filter((/** @type {string} */ l) => l.startsWith("lander: the lander tick")),
      ).toEqual(["lander: the lander tick failed (exit 3): the lander broke"]);
      expect(dstate().lastTickAt).toBe(T0 * 1000);

      const { landerStep } = await import(scripts("dispatch.mjs"));
      const { pathsOf } = await import(scripts("dispatch.mjs"));
      /** @type {string[]} */
      const out = [];
      const env = { ...process.env, STUB_LANDER_SLEEP: "5" };
      landerStep(pathsOf(main, env), "normal", { dryRun: false, env, out: (l) => out.push(l), timeout: 500 });
      expect(out).toEqual([expect.stringMatching(/^lander: the lander tick ended: timed out after 0.5s/)]);
    },
    scaledWait(60_000),
  );
});

describe("the closer's reopen", () => {
  const closer = (/** @type {string} */ lander) => {
    worktree("crust", "prd/crust");
    deadRecord("prd-crust", { kind: "prd", topic: "crust", lander });
    setRows([{ topic: "crust", state: "running", flags: ["standing", "lander"], waiting: 1 }]);
  };

  it(
    "three planned cycles file no question and count no reopen; a closer that keeps dying is asked about",
    () => {
      useStub();
      closer("open");
      for (let i = 1; i <= 3; i++) {
        ok();
        expect(openCalls()).toHaveLength(i);
        expect(readRecord(sessions, "prd-crust")).toMatchObject({ lander: "opened", managed: true });
        expect(dstate().reopens?.["prd-crust"] ?? 0).toBe(0);
        // It ended and the lander marked it again, inside 30 minutes.
        writeRecord(sessions, "prd-crust", { lander: "open" });
      }
      expect(existsSync(join(loops, ".asks", "a1.json"))).toBe(false);

      // The record left `opened` each time: counted, then the question.
      writeRecord(sessions, "prd-crust", { lander: "opened" });
      ok();
      ok();
      expect(openCalls()).toHaveLength(5);
      expect(dstate().reopens["prd-crust"]).toBe(2);
      expect(ok()).toContain("ask prd-crust: prd-crust died again after 2 reopens");
      expect(askFile("a1")).toMatchObject({ topic: "crust", session: "dispatch" });
    },
    scaledWait(120_000),
  );
});

describe("a flagged wave after `risa lander start` (RISA-2064)", () => {
  it(
    "is stepped by the next dispatcher tick",
    async () => {
      useReal();
      worktree("crust", "prd/crust");
      const config = join(main, "risa.json");
      writeFileSync(
        config,
        JSON.stringify({ ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")), name: "bakery" }),
      );
      // The front door (commands/cli.ts, a Node file `node` runs) and bin/risa (the lander's `risa`, m1021)
      // answer the row read with the flag; everything else as the fixture's stub.
      const stub = `#!/usr/bin/env bash
echo "$*" >> "$STUB_STATE/prd.calls"
if [[ $1 == backlog && $2 == prd && $3 == show ]]; then echo '{"topic":"crust","flags":["standing","lander"]}'; exit 0; fi
if [[ $1 == job && $2 == list ]]; then echo '[]'; exit 0; fi
if [[ $1 == job && $2 == start ]]; then echo "job j1"; exit 0; fi
echo "dev-sync: dev already has origin/dev"
`;
      const frontStub = `const { appendFileSync } = process.getBuiltinModule("node:fs");
const a = process.argv.slice(2);
appendFileSync(process.env.STUB_STATE + "/prd.calls", a.join(" ") + "\\n");
if (a[0] === "backlog" && a[1] === "prd" && a[2] === "show") console.log('{"topic":"crust","flags":["standing","lander"]}');
else if (a[0] === "job" && a[1] === "list") console.log("[]");
else if (a[0] === "job" && a[1] === "start") console.log("job j1");
else console.log("dev-sync: dev already has origin/dev");
`;
      const risaBin = join(main, "bin", "risa");
      mkdirSync(dirname(risaBin), { recursive: true });
      writeFileSync(scripts("commands/cli.ts"), frontStub);
      writeFileSync(risaBin, stub);
      chmodSync(risaBin, 0o755);
      const machine = join(hubRoot, "machine.json");
      writeFileSync(machine, JSON.stringify({ repos: [], headless: ["prd", "slice", "side"] }));
      const env = {
        ...process.env,
        RISA_HUB_URL: hubUrl,
        RISA_CONFIG: config,
        RISA_SESSIONS_DIR: sessions,
        RISA_MACHINE_CONFIG: machine,
      };
      writeRecord(sessions, "prd-crust", { kind: "prd", topic: "crust", auto: true, managed: true });
      const hub = { env, log: () => {} };
      /** @type {string[]} */
      const said = [];
      const code = await startCommands.start(
        ["crust", "--wave", "1", "--slices", "1:BAKE-1"],
        /** @type {any} */ ({
          env,
          now: () => T0 * 1000,
          log: (/** @type {string} */ l) => said.push(l),
          mainDir: main,
          project: "bakery",
          machine: "oven-a",
          hub,
          dispatcher: () => ({ running: true, why: "the dispatcher runs" }),
          sliceSession: () => ({ live: true, headless: true }),
          run: (/** @type {string[]} */ args) =>
            args[0] === "backlog" && args[1] === "prd"
              ? {
                  status: 0,
                  stdout: JSON.stringify({ topic: "crust", flags: ["standing", "lander"] }),
                  stderr: "",
                }
              : { status: 0, stdout: args[1] === "list" ? "[]" : "", stderr: "" },
        }),
      );
      expect(code, said.join("\n")).toBe(0);
      expect(readRecord(sessions, "prd-crust")?.lander).toBe("running");
      expect(readWave("bakery", "crust", hub)).toMatchObject({ state: "running", exceptions: [] });

      // Slice 1's session ended with no final hand-off: the lander's first step restarts it (RISA-2556).
      deadRecord("slice-crust-1", { kind: "slice", topic: "crust" });
      const r = await tick({}, { RISA_HUB_URL: hubUrl, RISA_CONFIG: config });
      const lines = r.lines.filter((/** @type {string} */ l) => l.startsWith("lander: "));
      expect(lines.length, r.lines.join("\n")).toBeGreaterThan(0);
      const after = readWave("bakery", "crust", hub);
      expect(after.exceptions, lines.join("\n")).toEqual([]);
      expect(after.slices[0].deadRestartAt, lines.join("\n")).not.toBeNull();
      // Not reopened while its wave is the lander's.
      expect(openCalls()).toEqual([]);
      expect(readRecord(sessions, "prd-crust")?.lander).toBe("running");
    },
    scaledWait(180_000),
  );
});
