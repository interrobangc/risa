// cost-standing.ts (cost-measure-3 slice 4): the pure choice of tagged transcripts, the
// sweep against temp transcripts (RISA_CLAUDE_PROJECTS) and one hub for this file
// (freshHub: a test Postgres database, else a `pglite:` folder; a dead port stands in for
// a down hub, another freshHub migrated short of cost-kinds for an old one), `ledger --standing` by path, and session.sh starting it for standing
// kinds only. Every session, transcript and event here is made up.
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { loadConfig } from "../config/config.ts";
import {
  STALE_LOCK_MS,
  backfillNamed,
  standingTranscripts,
  sweepPaths,
  sweepStanding,
  unsweptHotfixRows,
} from "./cost-standing.ts";
import { writeLedger } from "./ledger.ts";
import { FACTS } from "./transcript-fixture.ts";
import { appendEvent, runLogPath } from "../landing/run-log.ts";
import { claudeTag } from "../sessions/heartbeat.ts";
import { projectFolder } from "../test-support/transcripts.ts";
import { costKindsSchema, costRows } from "./hub-cost.ts";
import { MIGRATIONS_DIR, connect, migrate, migrationFiles } from "../store/hub-db.ts";
import { hubCall } from "../store/hub.ts";
import { ROOT, copyBacklog } from "../test-support/test-backlog-files.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { SESSION_SH, copyLoops } from "../test-support/test-loops-files.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { lineWith } from "../test-support/line-with.ts";

const compileCache = useCompileCache();

vi.setConfig({ testTimeout: scaledWait(60_000), hookTimeout: scaledWait(BASE.hookTimeout) });

const COST = join(import.meta.dirname, "../commands/cost-front.ts");
const OPUS = "claude-opus-5-5";
// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";

// The file's one hub.
const hubRoot = tempDir("cost-standing-hub-");
let HUB = "";
let dropHub = async () => {};
beforeAll(async () => {
  ({ url: HUB, drop: dropHub } = await freshHub(hubRoot));
});
afterAll(() => dropHub());
afterAll(() => removeTemp(hubRoot));

/** The sweep and the backfill on the run log ENV names, as the command calls them. */
const sweep = (/** @type {any} */ opts) => sweepStanding({ log: opts.env.RISA_RUN_LOG, ...opts });
const backfill = (/** @type {string} */ main, /** @type {any} */ opts) => {
  const log = opts.env.RISA_RUN_LOG;
  const tag = (/** @type {object} */ fields) => appendEvent(log, "session-claude", fields, { once: ["id"] });
  return backfillNamed(main, { log, tag, ...opts });
};

/** An assistant line of message ID. */
const reply = (/** @type {string} */ id, input = 1) =>
  JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-01T10:00:00.000Z",
    message: {
      id,
      model: OPUS,
      role: "assistant",
      usage: {
        input_tokens: input,
        output_tokens: 2,
        cache_read_input_tokens: 3,
        cache_creation_input_tokens: 4,
      },
    },
  });
const user = (/** @type {string} */ text) =>
  JSON.stringify({ type: "user", message: { role: "user", content: text } });
const jsonl = (/** @type {string[]} */ ...lines) => `${lines.join("\n")}\n`;
const put = (/** @type {string} */ path, /** @type {string} */ text) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
/** An hour ago, so a run's own start is never on a file's mtime. */
const age = (/** @type {string} */ path) => {
  const t = new Date(Date.now() - 3_600_000);
  utimesSync(path, t, t);
};
const event = (
  /** @type {string} */ sessionKind,
  /** @type {string} */ id,
  /** @type {string} */ transcript,
  name = sessionKind,
) =>
  JSON.stringify({
    time: "2026-12-01T09:00:00.000Z",
    kind: "session-claude",
    sessionKind,
    name,
    id,
    transcript,
  });

describe("standingTranscripts", () => {
  const b = "/fixture/projects/-fixture-main/b1.jsonl";
  const t = "/fixture/projects/-fixture-main/t1.jsonl";
  const sub = "/fixture/projects/-fixture-main/t1/subagents/agent-x.jsonl";
  const events = [
    { kind: "session-claude", sessionKind: "backlog", name: "backlog", id: "b1", transcript: b },
    { kind: "rotate", name: "backlog" },
    { kind: "session-claude", sessionKind: "tender", name: "tender", id: "t1", transcript: t },
    // A second hook's event for the same id: the path is read once.
    { kind: "session-claude", sessionKind: "tender", name: "tender", id: "t1", transcript: t },
  ];
  const agents = new Map([[t, [sub]]]);
  const files = new Map([
    [b, 1000],
    [t, 2000],
    [sub, 3000],
    ["/fixture/projects/-fixture-main/t1/subagents/agent-x.meta.json", 3000],
    ["/fixture/projects/-fixture-main/untagged.jsonl", 3000],
  ]);

  it("gives each tagged transcript and its subagents' files, with kinds and marks, one per path", () => {
    expect(standingTranscripts(events, { since: null, files, agents })).toEqual([
      { path: b, kind: "backlog", subagent: false },
      { path: t, kind: "tender", subagent: false },
      { path: sub, kind: "tender", subagent: true },
    ]);
  });

  it("leaves out files older than since, and files that don't exist", () => {
    expect(standingTranscripts(events, { since: 5000, files, agents })).toEqual([]);
    expect(standingTranscripts(events, { since: 2500, files, agents })).toEqual([
      { path: sub, kind: "tender", subagent: true },
    ]);
    // A file whose mtime equals the stamp is read.
    expect(standingTranscripts(events, { since: 3000, files, agents })).toEqual([
      { path: sub, kind: "tender", subagent: true },
    ]);
    expect(standingTranscripts(events, { since: null, files: new Map([[t, 1]]) })).toEqual([
      { path: t, kind: "tender", subagent: false },
    ]);
  });
});

/** A checkout with a run log tagging a backlog and a tender transcript (the tender with one subagent). */
function fixture(hub = HUB) {
  const root = testTempDir("cost-standing-");
  const main = join(root, "main");
  const projects = join(root, "projects");
  const folder = join(projects, "-fixture-main");
  const files = {
    backlog: join(folder, "b1.jsonl"),
    tender: join(folder, "t1.jsonl"),
    sub: join(folder, "t1", "subagents", "agent-x.jsonl"),
  };
  put(files.backlog, jsonl(user("hello"), reply("sb-b1", 10), reply("sb-b2", 20)));
  put(files.tender, jsonl(user("tend"), reply("sb-t1", 30)));
  put(files.sub, jsonl(user("look"), reply("sb-x1", 40)));
  put(join(folder, "t1", "subagents", "agent-x.meta.json"), JSON.stringify({ description: "look" }));
  // A transcript no event tags stays out.
  put(join(folder, "manual.jsonl"), jsonl(user("mine"), reply("sb-m1")));
  for (const f of [...Object.values(files), join(folder, "manual.jsonl")]) age(f);
  const log = join(main, ".loops", ".run-log.jsonl");
  put(log, jsonl(event("backlog", "b1", files.backlog), "{oops", event("tender", "t1", files.tender)));
  const env = {
    ...process.env,
    ...compileCache(root),
    RISA_MAIN: main,
    RISA_CLAUDE_PROJECTS: projects,
    RISA_RUN_LOG: log,
    RISA_HUB_URL: hub,
  };
  delete env.RISA_SESSIONS_DIR;
  return {
    root,
    main,
    files,
    log,
    env,
    stamp: sweepPaths(main, env.RISA_RUN_LOG).stamp,
    lock: sweepPaths(main, env.RISA_RUN_LOG).lock,
  };
}

let projects = 0;
const project = () => `standing-${++projects}`;
const shape = (/** @type {any[]} */ rows) =>
  rows.map((r) => [r.id, r.topic, r.kind, r.subagent, r.line, r.input]).sort();

describe("sweepStanding", () => {
  it("puts the tagged rows with kinds; a second run puts nothing new and the totals match", () => {
    const fx = fixture();
    const p = project();
    expect(sweep({ main: fx.main, project: p, env: fx.env })).toEqual({
      status: "put",
      rows: 4,
      files: 3,
    });
    const rows = costRows(p, {}, { env: fx.env });
    expect(shape(rows)).toEqual([
      ["sb-b1", "backlog", "backlog", false, "orchestration", 10],
      ["sb-b2", "backlog", "backlog", false, "orchestration", 20],
      ["sb-t1", "tender", "tender", false, "orchestration", 30],
      ["sb-x1", "tender", "tender", true, "subagent", 40],
    ]);
    const stamped = JSON.parse(readFileSync(fx.stamp, "utf8")).since;
    expect(Number.isFinite(Date.parse(stamped))).toBe(true);
    expect(existsSync(fx.lock)).toBe(false);

    const calls = [];
    const hub = (/** @type {string} */ op, /** @type {any} */ a) => (
      calls.push(op),
      hubCall(op, a, { env: fx.env })
    );
    expect(sweep({ main: fx.main, project: p, env: fx.env, hub })).toEqual({ status: "nothing" });
    expect(calls).toEqual([]);
    expect(costRows(p, {}, { env: fx.env })).toEqual(rows);
    expect(JSON.parse(readFileSync(fx.stamp, "utf8")).since).toBe(stamped);
  });

  it("with no events, or no hub configured, exits quietly: no hub call, no stamp", () => {
    const fx = fixture();
    const calls = [];
    const hub = (/** @type {string} */ op) => (calls.push(op), { put: 0 });
    writeFileSync(fx.log, "");
    expect(sweep({ main: fx.main, project: project(), env: fx.env, hub })).toEqual({
      status: "nothing",
    });
    const none = fixture("");
    expect(sweep({ main: none.main, project: project(), env: none.env, hub })).toEqual({
      status: "no-hub",
    });
    expect(calls).toEqual([]);
    expect(existsSync(fx.stamp) || existsSync(none.stamp)).toBe(false);
    for (const env of [fx.env, none.env]) {
      const r = runGroup(process.execPath, [COST, "ledger", "--standing"], {
        encoding: "utf8",
        env,
      });
      expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
    }
    expect(existsSync(fx.stamp) || existsSync(none.stamp)).toBe(false);
  });

  it("reads a transcript written after its start but before its end on the next run", () => {
    const fx = fixture();
    const p = project();
    // The run's clock a minute ahead of the filesystem's: the write's mtime falls below
    // now() at the start, as a coarse filesystem clock's can (RISA-1850).
    const now = () => Date.now() + 60_000;
    let wrote = false;
    const hub = (/** @type {string} */ op, /** @type {any} */ a) => {
      if (!wrote) appendFileSync(fx.files.backlog, `${reply("sb-b3", 50)}\n`);
      wrote = true;
      return hubCall(op, a, { env: fx.env });
    };
    expect(sweep({ main: fx.main, project: p, env: fx.env, hub, now })).toMatchObject({
      status: "put",
      rows: 4,
    });
    expect(costRows(p, { topic: "backlog" }, { env: fx.env }).map((r) => r.id)).toEqual(["sb-b1", "sb-b2"]);
    expect(sweep({ main: fx.main, project: p, env: fx.env, now })).toEqual({
      status: "put",
      rows: 3,
      files: 1,
    });
    expect(costRows(p, { topic: "backlog" }, { env: fx.env }).map((r) => r.id)).toEqual([
      "sb-b1",
      "sb-b2",
      "sb-b3",
    ]);
  });

  it("a down hub fails the sweep and leaves the stamp; ledger --standing exits non-zero", () => {
    const fx = fixture(DEAD);
    put(fx.stamp, `${JSON.stringify({ since: "2026-01-01T00:00:00.000Z" })}\n`);
    const before = readFileSync(fx.stamp, "utf8");
    expect(() => sweep({ main: fx.main, project: project(), env: fx.env })).toThrow(
      expect.objectContaining({ name: "HubDown" }),
    );
    const r = runGroup(process.execPath, [COST, "ledger", "--standing"], {
      encoding: "utf8",
      env: fx.env,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^cost: the hub is down, and the standing rows weren't put/);
    expect(readFileSync(fx.stamp, "utf8")).toBe(before);
    expect(existsSync(fx.lock)).toBe(false);
  });

  it("a hub below cost-kinds refuses the put with HubOld and leaves no stamp", async () => {
    const dir = testTempDir("cost-standing-old-migrations-");
    for (const f of migrationFiles())
      if (f.n < costKindsSchema()) copyFileSync(join(MIGRATIONS_DIR, f.file), join(dir, f.file));
    const hub = await freshHub(join(testTempDir("cost-standing-old-hub-"), "hub"), undefined, {
      migrate: false,
    });
    onTestFinished(() => hub.drop());
    const db = await connect(hub.url);
    try {
      await migrate(db, { dir });
    } finally {
      await db.end();
    }
    const fx = fixture(hub.url);
    expect(() => sweep({ main: fx.main, project: project(), env: fx.env })).toThrow(
      expect.objectContaining({ name: "HubOld" }),
    );
    expect(existsSync(fx.stamp)).toBe(false);
  });

  it("a fresh held lock exits 0 with no put; a lock older than 10 minutes is taken", () => {
    const fx = fixture();
    const calls = [];
    const hub = (/** @type {string} */ op, /** @type {any} */ a) => (
      calls.push(op),
      hubCall(op, a, { env: fx.env })
    );
    mkdirSync(fx.lock, { recursive: true });
    const p = project();
    expect(sweep({ main: fx.main, project: p, env: fx.env, hub })).toEqual({ status: "running" });
    const r = runGroup(process.execPath, [COST, "ledger", "--standing"], {
      encoding: "utf8",
      env: fx.env,
    });
    expect([r.status, r.stdout, r.stderr]).toEqual([0, "cost: sweep running\n", ""]);
    expect(calls).toEqual([]);
    expect(existsSync(fx.stamp)).toBe(false);
    expect(existsSync(fx.lock)).toBe(true);
    const old = new Date(Date.now() - STALE_LOCK_MS - 60_000);
    utimesSync(fx.lock, old, old);
    expect(sweep({ main: fx.main, project: p, env: fx.env, hub })).toMatchObject({
      status: "put",
      rows: 4,
    });
    expect(calls).toEqual(["cost.put", "cost.put"]);
    expect(existsSync(fx.lock)).toBe(false);
  });

  it("finds the hooks' run log beside RISA_SESSIONS_DIR (the inbox's), outside main; the lock beside it, the stamp in main", () => {
    const fx = fixture();
    const home = join(fx.root, "inbox-home");
    const sessions = join(home, ".sessions");
    const log = join(home, ".run-log.jsonl");
    put(log, readFileSync(fx.log, "utf8"));
    writeFileSync(fx.log, "");
    const env = { ...fx.env, RISA_SESSIONS_DIR: sessions };
    delete env.RISA_RUN_LOG;
    expect(runLogPath(env, fx.main)).toBe(log);
    expect(sweepPaths(fx.main, log)).toEqual({
      stamp: join(fx.main, ".loops", ".cost-sweep.json"),
      lock: join(home, ".cost-sweep.lock"),
    });
    const p = project();
    let lockHeld = false;
    const hub = (/** @type {string} */ op, /** @type {any} */ a) => {
      lockHeld ||= existsSync(join(home, ".cost-sweep.lock"));
      return hubCall(op, a, { env });
    };
    expect(sweep({ main: fx.main, project: p, log, env, hub })).toEqual({
      status: "put",
      rows: 4,
      files: 3,
    });
    expect(lockHeld).toBe(true);
    expect(existsSync(fx.stamp)).toBe(true);
    expect(existsSync(join(home, ".cost-sweep.json"))).toBe(false);
    expect(costRows(p, { topic: "backlog" }, { env }).map((r) => r.id)).toEqual(["sb-b1", "sb-b2"]);
    // With neither variable, the main checkout's own.
    const bare = { ...env };
    delete bare.RISA_SESSIONS_DIR;
    expect(runLogPath(bare, fx.main)).toBe(join(fx.main, ".loops", ".run-log.jsonl"));
  });

  it("ledger --standing puts the rows under the checkout's project", () => {
    const fx = fixture();
    const name = loadConfig({ env: fx.env }).config.name;
    const r = runGroup(process.execPath, [COST, "ledger", "--standing"], {
      encoding: "utf8",
      env: fx.env,
    });
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(r.stdout).toEqual(lineWith(/^cost: 4\b/, /\b3\b/, name));
    expect(
      costRows(name, { topic: "tender" }, { env: fx.env }).map((x) => [x.id, x.kind, x.subagent]),
    ).toEqual([
      ["sb-t1", "tender", false],
      ["sb-x1", "tender", true],
    ]);
  });
});

describe("hotfix, side and recovery sessions (cost-measure-4)", () => {
  it("claudeTag tags a hotfix, a side and a recovery record, not a slice or prd one", () => {
    const input = { session_id: "c1", transcript_path: "/fixture/projects/-fixture-main/c1.jsonl" };
    const tag = (/** @type {string} */ kind, /** @type {string} */ name) =>
      claudeTag({ kind }, name, input)?.sessionKind ?? null;
    expect([
      tag("hotfix", "hotfix-demo"),
      tag("side", "side-j1"),
      tag("recovery", "recover"),
      tag("slice", "slice-demo-1"),
      tag("prd", "prd-demo"),
    ]).toEqual(["hotfix", "side", "recovery", null, null]);
  });

  /** A checkout whose run log tags a hotfix (with a subagent), a side and a recovery transcript, and a side one in plan-demo's worktree folder. */
  function named(tag = "nm") {
    const root = testTempDir("cost-standing-named-");
    const main = join(root, "main");
    const projects = join(root, "projects");
    const folder = join(projects, projectFolder(main));
    const plan = join(projects, projectFolder(join(main, ".loops", "plan-demo")));
    const files = {
      hotfix: join(folder, "h1.jsonl"),
      sub: join(folder, "h1", "subagents", "agent-y.jsonl"),
      side: join(folder, "s1.jsonl"),
      recovery: join(folder, "r1.jsonl"),
      planned: join(plan, "p1.jsonl"),
    };
    put(files.hotfix, jsonl(user("fix"), reply(`${tag}-h1`, 10)));
    put(files.sub, jsonl(user("look"), reply(`${tag}-y1`, 20)));
    put(files.side, jsonl(user("job"), reply(`${tag}-s1`, 30)));
    put(files.recovery, jsonl(user("heal"), reply(`${tag}-r1`, 40)));
    const onPlan = JSON.stringify({
      type: "user",
      gitBranch: "plan/demo",
      message: { role: "user", content: "x" },
    });
    put(files.planned, jsonl(onPlan, reply(`${tag}-p1`, 50)));
    for (const f of Object.values(files)) age(f);
    const log = join(main, ".loops", ".run-log.jsonl");
    put(
      log,
      jsonl(
        event("hotfix", "h1", files.hotfix, "hotfix-demo"),
        event("side", "s1", files.side, "side-j1"),
        event("recovery", "r1", files.recovery, "recover"),
        event("side", "p1", files.planned, "side-j2"),
        // The same transcript reached twice (a second hook's event).
        event("hotfix", "h1", files.hotfix, "hotfix-demo"),
      ),
    );
    const env = {
      ...process.env,
      RISA_MAIN: main,
      RISA_CLAUDE_PROJECTS: projects,
      RISA_RUN_LOG: log,
      RISA_HUB_URL: HUB,
    };
    delete env.RISA_SESSIONS_DIR;
    return { root, main, env, files };
  }

  it("puts them under topic and kind = the session kind, line = the session's name, each row once; skips a topic worktree's", () => {
    const fx = named();
    const p = project();
    expect(sweep({ main: fx.main, project: p, env: fx.env })).toEqual({
      status: "put",
      rows: 4,
      files: 4,
    });
    expect(shape(costRows(p, {}, { env: fx.env }))).toEqual([
      ["nm-h1", "hotfix", "hotfix", false, "hotfix-demo", 10],
      ["nm-r1", "recovery", "recovery", false, "recover", 40],
      ["nm-s1", "side", "side", false, "side-j1", 30],
      ["nm-y1", "hotfix", "hotfix", true, "hotfix-demo", 20],
    ]);
  });

  it("a side transcript in plan-demo's folder ends under the topic with no kind, its ledger written before or after the sweep", () => {
    // The hub keys a row by its message id alone: each order has its own fixture's ids.
    const one = named("pa");
    const after = project();
    sweep({ main: one.main, project: after, env: one.env });
    writeLedger(one.main, after, "demo", { ...FACTS, env: one.env });
    const two = named("pb");
    const before = project();
    writeLedger(two.main, before, "demo", { ...FACTS, env: two.env });
    sweep({ main: two.main, project: before, env: two.env });
    expect(
      [after, before].map((p) =>
        costRows(p, {}, { env: one.env })
          .filter((r) => r.id.endsWith("-p1"))
          .map((r) => [r.topic, r.kind ?? null]),
      ),
    ).toEqual([[["demo", null]], [["demo", null]]]);
  });
});

describe("unsweptHotfixRows (RISA-5241)", () => {
  it("reads what a hotfix wrote since the last sweep, putting and stamping nothing", () => {
    const fx = fixture();
    const h1 = join(dirname(fx.files.backlog), "h1.jsonl");
    put(h1, jsonl(user("fix"), reply("un-h1", 10)));
    age(h1);
    appendFileSync(fx.log, `${event("hotfix", "h1", h1, "hotfix-demo")}\n`);
    const unswept = (from = 0) => unsweptHotfixRows(fx.main, fx.log, from);
    // Never swept: the hotfix's rows alone, as the hub would hold them, and none older than FROM.
    expect(shape(unswept())).toEqual([["un-h1", "hotfix", "hotfix", false, "hotfix-demo", 10]]);
    expect(unswept(Date.now() - 60_000)).toEqual([]);
    expect(existsSync(fx.stamp) || existsSync(fx.lock)).toBe(false);
    // Swept: nothing, until it works again.
    sweep({ main: fx.main, project: project(), env: fx.env });
    expect(unswept()).toEqual([]);
    appendFileSync(h1, `${reply("un-h2", 20)}\n`);
    expect(shape(unswept()).map(([id]) => id)).toContain("un-h2");
  });
});

describe("backfillNamed (RISA-1813)", () => {
  it("tags once by path too, through the command's own writer (`ledger --standing --backfill`)", () => {
    const root = testTempDir("cost-standing-backfill-cli-");
    const main = join(root, "main");
    const projects = join(root, "projects");
    const log = join(root, "run-log.jsonl");
    const title = JSON.stringify({ type: "custom-title", customTitle: "researcher - shape-up (risa)" });
    put(join(projects, projectFolder(main), "n1.jsonl"), jsonl(user("shape"), title, reply("bf-cli")));
    // No hub: the backfill tags before the sweep needs one.
    const env = {
      ...process.env,
      RISA_MAIN: main,
      RISA_CONFIG: FIXTURE_CONFIG,
      RISA_CLAUDE_PROJECTS: projects,
      RISA_RUN_LOG: log,
      RISA_HUB_URL: "",
    };
    for (const tagged of [1, 0]) {
      const r = runGroup(process.execPath, [COST, "ledger", "--standing", "--backfill"], {
        env,
        encoding: "utf8",
      });
      expect([r.status, r.stderr]).toEqual([0, ""]);
      expect(r.stdout).toContain(`tagged ${tagged} of 1 `);
      const events = readFileSync(log, "utf8").trim().split("\n");
      expect(events.map((l) => JSON.parse(l))).toMatchObject([
        { kind: "session-claude", sessionKind: "backlog", name: "researcher-shape-up", id: "n1" },
      ]);
    }
  });

  it("tags a named backlog transcript once, leaves the others out and removes the stamp", () => {
    const root = testTempDir("cost-standing-backfill-");
    const main = join(root, "main");
    const projects = join(root, "projects");
    const folder = join(projects, projectFolder(main));
    const log = join(main, ".loops", ".run-log.jsonl");
    const env = { ...process.env, RISA_CLAUDE_PROJECTS: projects, RISA_RUN_LOG: log };
    const title = (/** @type {string} */ t) => JSON.stringify({ type: "custom-title", customTitle: t });
    const named = join(folder, "n1.jsonl");
    put(named, jsonl(user("shape"), title("backlog - shape-up (risa)"), reply("bf-n1")));
    put(join(folder, "p1.jsonl"), jsonl(title("backlog"), reply("bf-p1")));
    put(join(folder, "o1.jsonl"), jsonl(title("velocity"), reply("bf-o1")));
    const { stamp } = sweepPaths(main, env.RISA_RUN_LOG);
    put(stamp, JSON.stringify({ since: "2026-12-01T00:00:00.000Z" }));

    expect(backfill(main, { env })).toEqual({ status: "tagged", tagged: 1, found: 1 });
    const events = () =>
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));
    expect(
      events().map(({ kind, sessionKind, name, id, transcript }) => ({
        kind,
        sessionKind,
        name,
        id,
        transcript,
      })),
    ).toEqual([
      {
        kind: "session-claude",
        sessionKind: "backlog",
        name: "backlog-shape-up",
        id: "n1",
        transcript: named,
      },
    ]);
    expect(existsSync(stamp)).toBe(false);
    expect(existsSync(sweepPaths(main, env.RISA_RUN_LOG).lock)).toBe(false);
    expect(backfill(main, { env })).toEqual({ status: "tagged", tagged: 0, found: 1 });
    expect(events()).toHaveLength(1);
  });

  it("waits out a fresh sweep's lock a bounded time, then refuses; takes it once freed, or once stale (RISA-1845)", () => {
    const root = testTempDir("cost-standing-backfill-lock-");
    const main = join(root, "main");
    const projects = join(root, "projects");
    const log = join(main, ".loops", ".run-log.jsonl");
    const env = { ...process.env, RISA_CLAUDE_PROJECTS: projects, RISA_RUN_LOG: log };
    const title = JSON.stringify({ type: "custom-title", customTitle: "backlog - shape-up" });
    put(join(projects, projectFolder(main), "n1.jsonl"), jsonl(title, reply("bl-n1")));
    const { stamp, lock } = sweepPaths(main, env.RISA_RUN_LOG);
    put(stamp, JSON.stringify({ since: "2026-12-01T00:00:00.000Z" }));
    mkdirSync(lock, { recursive: true });

    // A fresh run holds it throughout: bounded tries, nothing tagged, the stamp and lock stay.
    const waits = [];
    const held = backfill(main, { env, pause: (ms) => waits.push(ms) });
    expect(held).toEqual({ status: "running" });
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(STALE_LOCK_MS);
    expect(waits.length).toBeGreaterThan(0);
    expect(existsSync(log)).toBe(false);
    expect(existsSync(stamp)).toBe(true);
    expect(existsSync(lock)).toBe(true);

    // The run ends during the wait (its lock folder goes): the backfill takes the lock and runs.
    const freed = backfill(main, { env, pause: () => rmSync(lock, { recursive: true }) });
    expect(freed).toEqual({ status: "tagged", tagged: 1, found: 1 });
    expect(existsSync(stamp)).toBe(false);
    expect(existsSync(lock)).toBe(false);

    // A stale lock is taken over at once, as the sweep does.
    put(stamp, JSON.stringify({ since: "2026-12-01T00:00:00.000Z" }));
    mkdirSync(lock);
    const old = new Date(Date.now() - STALE_LOCK_MS - 60_000);
    utimesSync(lock, old, old);
    const stale = backfill(main, {
      env,
      pause: () => {
        throw new Error("waited on a stale lock");
      },
    });
    expect(stale).toEqual({ status: "tagged", tagged: 0, found: 1 });
    expect(existsSync(stamp)).toBe(false);
    expect(existsSync(lock)).toBe(false);
  });

  it("claudeTag tags a named backlog session as backlog", () => {
    const input = { session_id: "c1", transcript_path: "/fixture/projects/-fixture-main/c1.jsonl" };
    expect(claudeTag({ kind: "backlog" }, "backlog-shape-up", input)?.sessionKind).toBe("backlog");
  });
});

describe("session.sh starts the sweep", () => {
  const STUB = `#!/usr/bin/env bash
printf '%s\\n' "$@" > "$STUB_STATE/args-$RISA_SESSION_NAME_STUB"
`;
  let root, tool, state, env, transcript;

  beforeAll(() => {
    root = realpathSync(tempDir("cost-standing-session-"));
    tool = join(root, "tool");
    state = join(root, "state");
    mkdirSync(tool, { recursive: true });
    mkdirSync(state);
    runGroup("git", ["init", "-q", "-b", "dev", tool]);
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(join(tool, "risa.json"), JSON.stringify({ ...config, name: "tool" }, null, 2));
    copyLoops(tool, {
      roots: [
        ...SESSION_SH.roots,
        "loops/commands/cost-front.ts",
        "loops/store/hub-ops.ts",
        "loops/sessions/context.ts",
        "loops/sessions/headless.ts",
      ],
      extra: SESSION_SH.extra,
    });
    copyBacklog(tool, { cli: false, roots: ["loops/commands/cost-front.ts", "loops/store/hub-ops.ts"] });
    symlinkSync(join(ROOT, "node_modules"), join(tool, "node_modules"));
    // A planner's worktree, where its job agents run (a side runs in its caller's cwd).
    const git = (/** @type {string[]} */ ...a) =>
      runGroup("git", ["-C", tool, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", ...a]);
    git("add", "risa.json");
    git("commit", "-q", "-m", "fixture");
    git("worktree", "add", "-q", "-b", "plan/demo", join(tool, ".loops", "plan-demo"));
    const stub = join(root, "claude-stub");
    writeFileSync(stub, STUB);
    chmodSync(stub, 0o755);
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: tool, claudeConfigDir: "/acct/tool" }] }));
    transcript = join(root, "projects", "-fixture-tool", "c1.jsonl");
    put(transcript, jsonl(user("hi"), reply("ss-c1")));
    const log = join(root, "run-log.jsonl");
    put(log, jsonl(event("backlog", "c1", transcript)));
    env = {
      ...process.env,
      RISA_MACHINE_CONFIG: machine,
      RISA_CLAUDE_BIN: stub,
      STUB_STATE: state,
      RISA_RUN_LOG: log,
      RISA_HUB_URL: DEAD,
    };
    for (const k of [
      "RISA_CONFIG",
      "RISA_CONFIG_FOUND",
      "RISA_MAIN",
      "RISA_SESSIONS_DIR",
      "CLAUDE_CONFIG_DIR",
    ])
      delete env[k];
  });

  const sessionLog = (/** @type {string} */ name) => join(tool, ".loops", ".sessions", `${name}.log`);
  const start = (/** @type {string} */ name) =>
    runGroup("bash", [join(tool, "loops/sessions/session.sh"), name, "--", "a prompt"], {
      cwd: tool,
      encoding: "utf8",
      env: { ...env, RISA_SESSION_NAME_STUB: name },
      hold: true,
    });
  const until = async (/** @type {() => boolean} */ ok, ms = scaledWait(30_000)) => {
    const end = Date.now() + ms;
    while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    return ok();
  };

  it("for a backlog session: the sweep runs (and fails on the dead hub), and the session starts", async () => {
    const r = start("backlog");
    try {
      expect(r.status).toBe(0);
      expect(readFileSync(join(state, "args-backlog"), "utf8")).toContain("a prompt");
      const record = JSON.parse(readFileSync(join(tool, ".loops", ".sessions", "backlog.json"), "utf8"));
      expect(record).toMatchObject({ kind: "backlog", exit: 0 });
      expect(
        await until(
          () =>
            existsSync(sessionLog("backlog")) &&
            /hub is down/.test(readFileSync(sessionLog("backlog"), "utf8")),
        ),
      ).toBe(true);
    } finally {
      r.stopGroup();
    }
  });

  // Claude Code's part, stubbed: a tab session's hook call under its environment; a --bg
  // launch's environment noted, the launch refused.
  const HOOK_STUB = `#!/usr/bin/env bash
for a in "$@"; do
  if [[ $a == --bg ]]; then node -e 'process.stdout.write(JSON.stringify(process.env))' > "$STUB_STATE/bg-env.json"; exit 1; fi
done
printf '{"session_id":"%s","transcript_path":"%s","hook_event_name":"PostToolUse","tool_name":"Bash","tool_input":{"command":"ls"}}' "$STUB_ID" "$STUB_TRANSCRIPT" | node "$RISA_CONTEXT_HOOK" hook
`;

  it("a side session's hook, tab or headless, started in a worktree, tags it in the main checkout's run log", () => {
    const stub = join(root, "claude-hook-stub");
    writeFileSync(stub, HOOK_STUB);
    chmodSync(stub, 0o755);
    const worktree = join(tool, ".loops", "plan-demo");
    const sideEnv = { ...env, RISA_CLAUDE_BIN: stub, STUB_TRANSCRIPT: transcript };
    delete sideEnv.RISA_RUN_LOG;
    const session = (/** @type {string} */ name, /** @type {string[]} */ flags, /** @type {object} */ more) =>
      runGroup(
        "bash",
        [join(tool, "loops/sessions/session.sh"), name, "--kind", "side", ...flags, "--", "a prompt"],
        {
          cwd: worktree,
          encoding: "utf8",
          env: { ...sideEnv, ...more },
        },
      );
    expect(session("side-tab", [], { STUB_ID: "side-tab-id" }).status).toBe(0);

    expect(session("side-bg", ["--headless"], {}).status).toBe(1);
    const bg = JSON.parse(readFileSync(join(state, "bg-env.json"), "utf8"));
    // The record session.sh writes once the launch is listed, then a hook call under the launch's environment.
    const set = runGroup(
      process.execPath,
      [
        join(tool, "loops/sessions/sessions.ts"),
        "set",
        "side-bg",
        "kind=side",
        "headless=true",
        `pid=${process.pid}`,
        `sessionId=${bg.RISA_SESSION_ID}`,
      ],
      { encoding: "utf8", env: bg },
    );
    expect(set.status).toBe(0);
    const input = JSON.stringify({
      session_id: bg.RISA_SESSION_ID,
      transcript_path: transcript,
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_input: { command: "ls" },
    });
    runGroup(process.execPath, [join(tool, "loops/sessions/context.ts"), "hook"], {
      input,
      encoding: "utf8",
      env: bg,
    });

    const events = readFileSync(join(tool, ".loops", ".run-log.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .filter((e) => e.kind === "session-claude");
    expect(events.map((e) => [e.sessionKind, e.name, e.transcript])).toEqual([
      ["side", "side-tab", transcript],
      ["side", "side-bg", transcript],
    ]);
  });

  // session.sh names the kinds that sweep, so one other kind stands for the rest.
  it("not for a hotfix session", async () => {
    const name = "hotfix-demo";
    const r = start(name);
    try {
      expect(r.status).toBe(0);
      expect(readFileSync(join(state, `args-${name}`), "utf8")).toContain("a prompt");
      // A sweep runs in the session's own process group: with nothing left there, none is still to write.
      const left = () => runGroup("pgrep", ["-g", String(r.pid)], { encoding: "utf8" }).stdout.trim();
      expect(await until(() => left() === ""), left()).toBe(true);
      // The log holds only session.sh's start trace (RISA-1963), nothing of a sweep's.
      const log = existsSync(sessionLog(name)) ? readFileSync(sessionLog(name), "utf8") : "";
      expect(log.split("\n").filter((l) => l && !/ session\.sh \S+ start: /.test(l))).toEqual([]);
    } finally {
      r.stopGroup();
    }
  });
});
