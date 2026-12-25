// Telling a role that its wait ended (wait-tell.ts, wait-rules.ts; RISA-1708): the message in temp
// mailboxes, once however often it is tried, and the whole way, a real wait on a real command whose
// follow-up it is, with the tick running a failed one again.
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { nameOf } from "../roles/door.ts";
import { jobWatch } from "../commands/job-watch.ts";
import { readRecord, readRecords, waitJob } from "../jobs/door.ts";
import { ON_HUB, backlogMailbox, listMessages, mailboxDir, markDone, sessionMailbox } from "./messages.ts";
import { connect } from "../store/hub-db.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { jobsIn, tickNow as tickIn, writeRecord } from "../test-support/job-record.ts";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { waitRecord } from "../test-support/wait-record.ts";
import { waitMessage } from "./wait-message.ts";
import { sessionOf, told } from "./wait-rules.ts";
import { tell } from "./wait-tell.ts";

afterEach(() => vi.unstubAllEnvs());

const CMD = [
  ...["--for", "cmd", "--tell", "orchestrator:sample", "--note", "then land"],
  ...["--", "test", "-f", "flag"],
];
const TIME = ["--for", "time:+5m", "--tell", "backlog", "--note", "go on"];

/** The mains whose backlog session is live. */
const live = new Set();
const facts = { nameOf, backlogLive: (/** @type {string} */ main) => live.has(main) };

describe("sessionOf", () => {
  it("maps each role and refuses any other", () => {
    expect(sessionOf("coordinator", nameOf)).toBe("coordinator");
    expect(sessionOf("backlog", nameOf)).toBe("backlog");
    expect(sessionOf("orchestrator:sample", nameOf)).toBe("prd-sample");
    expect(sessionOf("planner:sample", nameOf)).toBe("plan-sample");
    expect(() => sessionOf("slice:sample", nameOf)).toThrow(
      /backlog, coordinator, orchestrator:<topic> or planner:<topic>/,
    );
  });
});

describe("tell", () => {
  /** A jobs dir and a main checkout, the record of ended wait `w1` written, its result `ok`. */
  const setup = (/** @type {string[]} */ args, state = "done", from = {}, exit = 0) => {
    const main = join(testTempDir("risa-wait-tell-"), "main");
    const dir = join(main, ".loops", ".jobs");
    mkdirSync(dir, { recursive: true });
    writeRecord(dir, waitRecord(args, { main, ...from }, { state, exit }));
    writeFileSync(join(dir, "w1.log"), "wait met: ok\n--- then: tell\n");
    return { main, dir };
  };
  const opts = (/** @type {string} */ dir) => ({
    ...facts,
    jobs: jobsIn(dir),
    project: "sample",
    machine: "box",
  });
  const texts = (/** @type {string} */ box) => listMessages(box).map((m) => m.text);

  it("writes one message to the role's session mailbox, and none on a second try", () => {
    const { main, dir } = setup(CMD);
    const m = tell("w1", opts(dir));
    const box = join(main, ".loops", ".messages-to", "prd-sample");
    expect(listMessages(box)).toMatchObject([
      { id: m?.id, via: "wait", text: "wait w1 (cmd) ended: ok. then land" },
    ]);
    expect(tell("w1", opts(dir))).toBeNull();
    markDone(box, m?.id ?? "");
    expect(tell("w1", opts(dir))).toBeNull();
    expect(listMessages(box, { done: true })).toHaveLength(1);
  });

  it("tells backlog into the project's mailbox, whatever the environment names", () => {
    vi.stubEnv("RISA_MESSAGES_DIR", testTempDir("risa-watch-other-"));
    vi.stubEnv("RISA_SESSION_NAME", "prd-other");
    const { main, dir } = setup(TIME);
    tell("w1", opts(dir));
    expect(texts(mailboxDir(main))).toEqual(["wait w1 (time) ended: ok. go on"]);
    expect(listMessages(process.env.RISA_MESSAGES_DIR ?? "")).toEqual([]);
  });

  it("tells the coordinator in the project's mailbox, the one it reads (RISA-4622)", () => {
    const { main, dir } = setup(["--for", "time:+5m", "--tell", "coordinator", "--note", "ship"]);
    expect(tell("w1", opts(dir))?.to).toBe("coordinator");
    expect(texts(mailboxDir(main))).toEqual(["wait w1 (time) ended: ok. ship"]);
  });

  it("writes the failed message with its exit code; a stopped or stop-asked one tells nothing", () => {
    const failed = setup(CMD, "failed", {}, 127);
    tell("w1", opts(failed.dir));
    expect(texts(join(failed.main, ".loops", ".messages-to", "prd-sample"))).toEqual([
      "wait w1 (cmd) failed (exit 127): risa job show w1. then land",
    ]);
    expect(tell("w1", opts(setup(CMD, "stopped").dir))).toBeNull();
    const asked = setup(CMD);
    const r = readRecord(jobsIn(asked.dir), "w1");
    writeRecord(asked.dir, { ...r, watch: { ...r.watch, stopAsked: "x" } });
    expect(tell("w1", opts(asked.dir))).toBeNull();
  });

  it("writes a message waitMessage knows by its key alone", () => {
    const { main, dir } = setup(CMD);
    tell("w1", opts(dir));
    const [m] = listMessages(join(main, ".loops", ".messages-to", "prd-sample"));
    const read = (/** @type {string} */ id) => readRecord(jobsIn(dir), id);
    expect(waitMessage(m, read)).toBe(true);
    for (const over of [
      { storeId: "wait:w9:abcd" },
      { storeId: "wait:w1:abcd" },
      { storeId: null },
      { via: undefined },
    ])
      expect(waitMessage({ ...m, ...over }, read)).toBe(false);
  });

  describe("a backlog-owned wake across the backlog's two folders (RISA-2210)", () => {
    const BACKLOG = ["--for", "time:+5m", "--tell", "backlog"];
    const all = (/** @type {string} */ box) => listMessages(box, { done: true });

    it("written into the project mailbox, then the backlog session live: the retry writes nothing", () => {
      const { main, dir } = setup(BACKLOG, "done", { owner: "backlog" });
      tell("w1", opts(dir));
      live.add(main);
      expect(tell("w1", opts(dir))).toBeNull();
      expect(all(mailboxDir(main))).toHaveLength(1);
      expect(all(backlogMailbox(main))).toEqual([]);
    });

    it("written into the backlog folder and marked done, then the session gone: the retry writes nothing", () => {
      const { main, dir } = setup(BACKLOG, "done", { owner: "backlog" });
      live.add(main);
      const m = tell("w1", opts(dir));
      expect(m).toBeTruthy();
      markDone(backlogMailbox(main), m?.id ?? "");
      live.delete(main);
      expect(tell("w1", opts(dir))).toBeNull();
      expect(all(backlogMailbox(main))).toHaveLength(1);
      expect(all(mailboxDir(main))).toEqual([]);
    });
  });
});

describe("tell in a moved checkout", () => {
  // Nothing listens on port 1.
  const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
  /** @type {{ url: string, drop: () => Promise<void> }} */ let hub;
  /** @type {string} */ let hubRoot;
  beforeAll(async () => {
    hubRoot = tempDir("risa-watch-hub-");
    hub = await freshHub(join(hubRoot, "hub"));
  });
  afterAll(async () => {
    await hub?.drop();
    removeTemp(hubRoot);
  });

  /** A moved checkout of PROJECT with a finished wait, and the env its tell runs in. */
  const moved = (
    /** @type {string} */ project,
    /** @type {string[]} */ args,
    /** @type {string} */ url,
    from = {},
  ) => {
    const root = testTempDir("risa-watch-moved-");
    const main = join(root, "main");
    const dir = join(main, ".loops", ".jobs");
    mkdirSync(dir, { recursive: true });
    mkdirSync(mailboxDir(main), { recursive: true });
    writeFileSync(join(mailboxDir(main), ON_HUB), JSON.stringify({ v: 1, project, machine: "box" }));
    writeRecord(dir, waitRecord(args, { main, ...from }, { state: "done", exit: 0 }));
    writeFileSync(join(dir, "w1.log"), "wait met: ok\n");
    const env = {
      ...process.env,
      HOME: join(root, "home"),
      RISA_MACHINE_NAME: "box",
      RISA_MACHINE_KEY: join(root, "box.key"),
      RISA_HUB_URL: url,
    };
    return { main, dir, opts: { ...facts, jobs: jobsIn(dir), project, machine: "box", env } };
  };

  it("run twice leaves one hub row for its session, and no file", async () => {
    const { main, opts } = moved("studio", CMD, hub.url);
    tell("w1", opts);
    tell("w1", opts);
    const db = await connect(hub.url);
    try {
      const found = await db.query("select record from messages where to_project = $1", ["studio"]);
      expect(
        found.map((r) => (typeof r.record === "string" ? JSON.parse(r.record) : r.record)),
      ).toMatchObject([{ session: "prd-sample", via: "wait" }]);
    } finally {
      await db.end();
    }
    expect(
      readdirSync(join(main, ".loops"), { recursive: true }).filter((f) => /m\d+\.json$/.test(String(f))),
    ).toEqual([]);
  });

  it("queues a backlog-owned wake while the hub is down: told", () => {
    const { opts } = moved("bakery", ["--for", "time:+5m", "--tell", "backlog"], DEAD, {
      owner: "backlog",
    });
    expect(tell("w1", opts)).toMatchObject({ to: "backlog", queued: true });
  });
});

describe("told", () => {
  it("names the session's live waits, a lost one too, not a stamped or ended one", () => {
    const main = "/tmp/sample-main";
    const wait = (/** @type {string} */ id, args = CMD, fields = {}) =>
      waitRecord(args, { id, main }, fields);
    const records = [
      wait("running"),
      wait("lost", CMD, { read: "lost" }),
      wait("stamped", CMD, { watch: { condition: "x", stopAsked: "x" } }),
      wait("done", CMD, { state: "done" }),
      wait("planner", ["--for", "time:+5m", "--tell", "planner:sample"]),
      { ...wait("bare"), data: undefined },
    ];
    const ids = (/** @type {string} */ session) =>
      told(records, session, nameOf, (r) => r.read ?? r.state).map((r) => r.id);
    expect(ids("prd-sample")).toEqual(["running", "lost"]);
    expect(ids("plan-sample")).toEqual(["planner"]);
  });
});

describe("a real wait on a command, and its telling", () => {
  /** A repo with a wait declared in it for prd-sample, and what the cases do with it. */
  const setup = () => {
    const root = realpathSync(testTempDir("risa-wait-both-"));
    const main = join(root, "sample");
    const [dir, asks, flag] = [join(root, "jobs"), join(root, "asks"), join(root, "flag")];
    const stubs = join(root, "bin");
    for (const d of [main, dir, asks, stubs]) mkdirSync(d);
    for (const name of ["osascript", "notify-send"])
      writeFileSync(join(stubs, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    runGroup("git", ["init", "-q", "-b", "main"], { cwd: main });
    /** @type {Record<string, string | undefined>} */
    const env = {
      ...process.env,
      RISA_JOBS_DIR: dir,
      RISA_ASKS_DIR: asks,
      RISA_SESSIONS_DIR: join(root, "sessions"),
      RISA_JOB_POLL_MS: "50",
      RISA_WATCH_POLL_MS: "50",
      RISA_SIGNAL: "off",
      PATH: `${stubs}:${process.env.PATH}`,
    };
    for (const k of ["RISA_SESSION_NAME", "RISA_SESSION", "RISA_ASK_NOTIFY", "RISA_MESSAGES_DIR"])
      delete env[k];
    let said = "";
    const words = [
      ...["--for", "cmd", "--tell", "orchestrator:sample", "--note", "then land"],
      ...["--", "test", "-f", flag],
    ];
    jobWatch(words, env, main, (s) => (said += s));
    const id = said.split("\n")[0];
    const finish = () => {
      writeFileSync(flag, "");
      return waitJob(id, { env, cwd: main, out: () => {}, err: () => {} });
    };
    const tickNow = () => tickIn(env, main);
    const reports = () =>
      readdirSync(asks, { recursive: true })
        .map(String)
        .filter((f) => f.endsWith(".json"))
        .map((f) => readFileSync(join(asks, f), "utf8"))
        .filter((s) => s.includes('"report"'));
    const box = sessionMailbox(main, "prd-sample", {});
    const then = () => /** @type {any} */ (readRecord(jobsIn(dir), id)).then;
    return { id, main, dir, box, finish, tickNow, reports, then };
  };

  it("puts one message in the role's mailbox once the command passes", () => {
    const s = setup();
    expect(s.finish()).toBe(0);
    expect(s.then().exit).toBe(0);
    expect(listMessages(s.box).map((m) => m.text)).toEqual([`wait ${s.id} (cmd) ended: exit 0. then land`]);
    expect(s.tickNow()).toBe("");
    expect(listMessages(s.box)).toHaveLength(1);
  });

  it("writes no second one when the tick runs again a telling that wrote it and then died", () => {
    const s = setup();
    s.finish();
    const [r] = readRecords(jobsIn(s.dir));
    writeRecord(s.dir, { ...r, then: { cmd: r.then.cmd }, runnerPid: 999_999 });
    expect(s.tickNow()).toMatch(new RegExp(`ran ${s.id}'s follow-up again: done`));
    expect(s.then().exit).toBe(0);
    expect(listMessages(s.box)).toHaveLength(1);
  });

  it("is told by the tick's own copy once the declarer's is gone, nothing reported (RISA-4793)", () => {
    const s = setup();
    const [r] = readRecords(jobsIn(s.dir));
    const gone = r.then.cmd.replace("/loops/commands/", "/gone/loops/commands/");
    expect(gone).not.toBe(r.then.cmd);
    s.finish();
    rmSync(s.box, { recursive: true, force: true });
    writeRecord(s.dir, { ...readRecords(jobsIn(s.dir))[0], then: { cmd: gone, exit: 1, tries: 2 } });
    expect(s.tickNow()).toMatch(new RegExp(`gave up on ${s.id}'s follow-up .*told orchestrator:sample`));
    expect(listMessages(s.box).map((m) => m.text)).toEqual([`wait ${s.id} (cmd) ended: exit 0. then land`]);
    expect(s.reports()).toEqual([]);
    expect(s.tickNow()).toBe("");
  });

  it("is tried three times more when it fails, then reported once", () => {
    const s = setup();
    mkdirSync(join(s.main, ".loops", ".messages-to"), { recursive: true });
    writeFileSync(s.box, "not a folder");
    s.finish();
    expect(s.then().exit).toBe(1);
    for (const n of [1, 2]) expect(s.tickNow()).toContain(`(try ${n} of 3)`);
    expect(s.reports()).toEqual([]);
    expect(s.tickNow()).toMatch(new RegExp(`gave up on ${s.id}'s follow-up`));
    const filed = s.reports();
    expect(filed).toHaveLength(1);
    expect(filed[0]).toContain(`risa job show ${s.id}`);
    expect(filed[0]).toMatch(/telling orchestrator:sample failed 3 times \([^)]+\)/);
    expect(s.tickNow()).toBe("");
  });
});
