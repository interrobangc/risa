// The watch module (job-watch.ts) alone: parsing, the role table, the declared record,
// the poll with injected readers and clock, the told-once tell into temp mailboxes, and
// the live/untold/told rules. Nothing here starts a runner.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { newRecord, readRecord, writeRecord, liveWait as live } from "../jobs/door.ts";
import {
  declare,
  main,
  parseCondition,
  poll,
  sameWatch,
  sessionOf,
  tell,
  told,
  untold,
  waitMessage,
  withDeadline,
  ciLookups,
} from "./job-watch.ts";
import { ciMet } from "./job-watch-conditions.ts";
import * as ciRuns from "../../ci/ci-runs.mjs";
import { ON_HUB, backlogMailbox, listMessages, mailboxDir, markDone } from "../asks/messages.ts";
import { connect } from "../store/hub-db.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const NOW = new Date("2026-06-01T10:00:00Z");
const MAIN = "/tmp/sample-main";

afterEach(() => vi.unstubAllEnvs());

/** A watch record built through declare and newRecord, with FIELDS over it. */
const watchRecord = (/** @type {string[]} */ args, /** @type {any} */ fields = {}, main = MAIN) => {
  const d = declare(args, { main, now: NOW });
  return {
    ...newRecord({
      id: fields.id ?? "w1",
      label: d.label,
      cmd: d.cmd,
      cwd: d.cwd,
      owner: "main",
      now: NOW,
      then: d.then,
      rearm: true,
    }),
    watch: d.watch,
    ...(d.topic ? { topic: d.topic } : {}),
    ...fields,
    ...(fields.watch ? { watch: { ...d.watch, ...fields.watch } } : {}),
  };
};
const CMD = [
  "--for",
  "cmd",
  "--tell",
  "orchestrator:sample",
  "--note",
  "then land",
  "--",
  "test",
  "-f",
  "flag",
];

describe("parseCondition", () => {
  it("reads cmd, fixes time:+5m once, and refuses an unknown kind naming the kinds", () => {
    expect(parseCondition("cmd", ["test", "-f", "x"])).toMatchObject({
      kind: "cmd",
      cmd: ["test", "-f", "x"],
    });
    const first = parseCondition("time:+5m", [], NOW);
    expect(first.text).toBe("time:2026-06-01T10:05:00.000Z");
    expect(parseCondition(first.text, [], new Date("2026-06-02T00:00:00Z")).text).toBe(first.text);
    expect(() => parseCondition("nonsense:x")).toThrow(/time:<when>.*cmd -- <command>/);
    expect(() => parseCondition("cmd", [])).toThrow(/command/);
  });
});

describe("sessionOf", () => {
  it("maps the three roles and refuses a fourth", () => {
    expect(sessionOf("backlog")).toBe("backlog");
    expect(sessionOf("orchestrator:sample")).toBe("prd-sample");
    expect(sessionOf("planner:sample")).toBe("plan-sample");
    expect(() => sessionOf("slice:sample")).toThrow(/backlog, orchestrator:<topic> or planner:<topic>/);
  });
});

describe("declare", () => {
  it("sets topic for orchestrator:<topic> and a slice declarer only", () => {
    const d = declare(CMD, { main: MAIN, now: NOW, head: "abc" });
    expect(d).toMatchObject({ topic: "sample", label: "cmd", cwd: MAIN, rearm: true });
    expect(d.watch).toEqual({
      condition: "cmd -- test -f flag",
      tell: "orchestrator:sample",
      note: "then land",
      since: "abc",
    });
    expect(d.cmd.slice(2)).toEqual(["poll", "--for", "cmd", "--", "test", "-f", "flag"]);
    const fromSlice = declare(["--for", "time:+5m", "--tell", "backlog"], {
      main: MAIN,
      branch: "slice/sample/3",
      now: NOW,
    });
    expect(fromSlice.topic).toBe("sample");
    expect(fromSlice.cmd.slice(2)).toEqual(["poll", "--for", "time:2026-06-01T10:05:00.000Z"]);
    expect(
      declare(["--for", "time:+5m", "--tell", "planner:sample"], { main: MAIN, now: NOW }),
    ).not.toHaveProperty("topic");
    expect(
      declare(["--for", "time:+5m", "--tell", "backlog"], { main: MAIN, branch: "prd/sample", now: NOW }),
    ).not.toHaveProperty("topic");
  });
});

describe("a cmd wait runs in its declaring checkout (RISA-2418)", () => {
  const ELSEWHERE = "/tmp/sample-slice";

  it("declare: a cmd poll carries --cwd <checkout>, the record's cwd stays main; other kinds none", () => {
    const d = declare(CMD, { main: MAIN, checkout: ELSEWHERE, now: NOW });
    expect(d.cwd).toBe(MAIN);
    expect(d.watch.checkout).toBe(ELSEWHERE);
    expect(d.cmd.slice(2)).toEqual(["poll", "--cwd", ELSEWHERE, "--for", "cmd", "--", "test", "-f", "flag"]);
    const time = declare(["--for", "time:+5m", "--tell", "backlog"], {
      main: MAIN,
      checkout: ELSEWHERE,
      now: NOW,
    });
    expect(time.cmd).not.toContain("--cwd");
    const commit = declare(["--for", "commit:feat", "--tell", "backlog"], {
      main: MAIN,
      checkout: ELSEWHERE,
      head: "abc",
      now: NOW,
    });
    expect(commit.cmd.slice(2)).toEqual(["poll", "--since", "abc", "--for", "commit:feat"]);
    expect(declare(CMD, { main: MAIN, now: NOW }).cmd).not.toContain("--cwd");
  });

  /** Two temp dirs, the first holding `flag`. */
  const dirs = () => {
    const root = testTempDir("risa-watch-cwd-");
    const [flagged, other] = [join(root, "flagged"), join(root, "other")];
    mkdirSync(flagged);
    mkdirSync(other);
    writeFileSync(join(flagged, "flag"), "");
    return { root, flagged, other };
  };
  const FLAG = parseCondition("cmd", ["test", "-f", "flag"]);
  /** A sleep that ends the poll at its second call. */
  const ender = () => {
    const s = { calls: 0 };
    const sleep = async () => {
      if (++s.calls >= 2) throw new Error("ended");
    };
    return { s, sleep };
  };

  it("poll runs the command in its cwd: met in the flagged dir, not in the other", async () => {
    const { flagged, other } = dirs();
    const out = vi.fn();
    expect(await poll(FLAG, { cwd: flagged, sleep: async () => {}, out })).toBe(0);
    expect(out).toHaveBeenCalledWith("wait met: exit 0\n");
    const { s, sleep } = ender();
    const quiet = vi.fn();
    await expect(poll(FLAG, { cwd: other, sleep, out: quiet })).rejects.toThrow("ended");
    expect(s.calls).toBe(2);
    expect(quiet).not.toHaveBeenCalled();
  });

  it("poll in a cwd that no longer exists runs the command in the main checkout, never throwing", async () => {
    const { root, flagged } = dirs();
    const out = vi.fn();
    const cond = parseCondition("cmd", ["test", "-f", join(flagged, "flag")]);
    await expect(poll(cond, { cwd: join(root, "gone"), sleep: async () => {}, out })).resolves.toBe(0);
    expect(out).toHaveBeenCalledWith("wait met: exit 0\n");
  });

  it("the poll CLI's --cwd runs the command in that dir", async () => {
    const { flagged } = dirs();
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      expect(await main(["poll", "--cwd", flagged, "--for", "cmd", "--", "test", "-f", "flag"])).toBe(0);
      expect(write).toHaveBeenCalledWith("wait met: exit 0\n");
    } finally {
      write.mockRestore();
    }
  });
});

describe("poll", () => {
  it("reads a throwing reader as not met, and prints the result line once met", async () => {
    let calls = 0;
    const out = vi.fn();
    const cmd = async () => {
      if (++calls <= 2) throw new Error("gh down");
      return "all green";
    };
    const code = await poll(parseCondition("cmd", ["x"]), { readers: { cmd }, sleep: async () => {}, out });
    expect(code).toBe(0);
    expect(calls).toBe(3);
    expect(out).toHaveBeenCalledWith("wait met: all green\n");
  });

  it("ends a check past its limit, reads it as not met and runs the next", async () => {
    let calls = 0;
    let ended = false;
    const out = vi.fn();
    /** @type {any} */
    const cmd = (_c, { signal }) => {
      if (++calls === 1)
        return new Promise(() => {
          signal.addEventListener("abort", () => (ended = true));
        });
      return "ok";
    };
    await poll(parseCondition("cmd", ["x"]), { readers: { cmd }, sleep: async () => {}, out, limitMs: 50 });
    expect(ended).toBe(true);
    expect(calls).toBe(2);
    expect(out).toHaveBeenCalledWith("wait met: ok\n");
  });
});

describe("withDeadline (RISA-1872)", () => {
  const OK = { ok: true, out: "x" };
  /** A fake Io recording each call's timeout, and a clock at T. */
  const fake = () => {
    const calls = [];
    const io = {
      gh: (args, t) => (calls.push(["gh", t]), OK),
      git: (args, input, t) => (calls.push(["git", t]), OK),
    };
    return { io, calls };
  };

  it("hands a call before the deadline the time left, or the caller's smaller timeout", () => {
    const { io, calls } = fake();
    const d = withDeadline(io, { deadline: 1000, now: () => 400 });
    expect(d.gh(["run", "list"])).toBe(OK);
    d.gh(["run", "download"], 100);
    d.git(["ls-remote"]);
    d.git(["ls-remote"], undefined, 5000);
    expect(calls).toEqual([
      ["gh", 600],
      ["gh", 100],
      ["git", 600],
      ["git", 600],
    ]);
  });

  it("answers not ok, never calling through, at or after the deadline or once aborted", () => {
    const { io, calls } = fake();
    expect(withDeadline(io, { deadline: 1000, now: () => 1000 }).gh([]).ok).toBe(false);
    expect(withDeadline(io, { deadline: 1000, now: () => 2000 }).git([]).ok).toBe(false);
    const ac = new AbortController();
    ac.abort();
    const aborted = withDeadline(io, { deadline: 1000, now: () => 0, signal: ac.signal });
    expect(aborted.gh([]).ok).toBe(false);
    expect(aborted.git([]).ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("ends ciMet's lookups as not met once a gh call runs past the deadline", () => {
    let t = 0;
    let ghCalls = 0;
    const io = {
      gh: () => {
        ghCalls++;
        t = 2000; // the call hung until its timeout, past the deadline
        return { ok: false, out: "", err: "timed out" };
      },
      git: () => ({ ok: false, out: "" }),
      log: () => {},
    };
    const d = withDeadline(io, { deadline: 1000, now: () => t });
    expect(ciMet("a".repeat(40), ciLookups(d, ciRuns))).toBeNull();
    expect(ghCalls).toBe(1);
  });
});

describe("tell", () => {
  /** A jobs dir and a main checkout, the record written. */
  const setup = (/** @type {string[]} */ args, /** @type {any} */ fields) => {
    const root = testTempDir("risa-watch-tell-");
    const main = join(root, "main");
    const dir = join(main, ".loops", ".jobs");
    mkdirSync(dir, { recursive: true });
    const record = watchRecord(args, fields, main);
    writeRecord(dir, record);
    return { main, dir, record };
  };
  const opts = (/** @type {string} */ dir) => ({ dir, project: "sample", machine: "box" });

  it("writes one message to the role's session mailbox, and none once stamped", () => {
    const { main, dir } = setup(CMD, { state: "done", exit: 0 });
    writeFileSync(join(dir, "w1.log"), "wait met: abc123 feat: sample\n--- then: tell\n");
    const m = tell("w1", opts(dir));
    const box = join(main, ".loops", ".messages-to", "prd-sample");
    const [only, ...rest] = listMessages(box);
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ id: m?.id, via: "wait" });
    expect(only.text).toBe("wait w1 (cmd) ended: abc123 feat: sample. then land");
    expect(readRecord(dir, "w1").watch.toldAt).toBeTruthy();
    expect(tell("w1", opts(dir))).toBeNull();
    expect(listMessages(box)).toHaveLength(1);
  });

  it("tells backlog into the project's mailbox, whatever the environment names", () => {
    vi.stubEnv("RISA_MESSAGES_DIR", testTempDir("risa-watch-other-"));
    vi.stubEnv("RISA_SESSION_NAME", "prd-other");
    const { main, dir } = setup(["--for", "time:+5m", "--tell", "backlog", "--note", "go on"], {
      state: "done",
      exit: 0,
      watch: { result: "2026-06-01T10:05:00.000Z" },
    });
    tell("w1", opts(dir));
    expect(listMessages(mailboxDir(main)).map((m) => m.text)).toEqual([
      "wait w1 (time) ended: 2026-06-01T10:05:00.000Z. go on",
    ]);
    expect(listMessages(process.env.RISA_MESSAGES_DIR ?? "")).toEqual([]);
  });

  it("writes the failed message with its exit code; a stopped one tells nothing", () => {
    const failed = setup(CMD, { state: "failed", exit: 127 });
    tell("w1", opts(failed.dir));
    expect(listMessages(join(failed.main, ".loops", ".messages-to", "prd-sample"))[0].text).toBe(
      "wait w1 (cmd) failed (exit 127): risa job show w1. then land",
    );
    const stopped = setup(CMD, { state: "stopped" });
    expect(tell("w1", opts(stopped.dir))).toBeNull();
  });

  it("writes one message across a crash before the stamp, and waitMessage knows only its key", () => {
    const { main, dir } = setup(CMD, { state: "done", exit: 0, watch: { result: "ok" } });
    tell("w1", opts(dir));
    const r = readRecord(dir, "w1");
    writeRecord(dir, { ...r, watch: { ...r.watch, toldAt: undefined } });
    tell("w1", opts(dir));
    const box = listMessages(join(main, ".loops", ".messages-to", "prd-sample"));
    expect(box).toHaveLength(1);
    const read = (/** @type {string} */ id) => readRecord(dir, id);
    expect(waitMessage(box[0], read)).toBe(true);
    expect(waitMessage({ ...box[0], storeId: "wait:w9:abcd" }, read)).toBe(false);
    expect(waitMessage({ ...box[0], storeId: "wait:w1:abcd" }, read)).toBe(false);
    expect(waitMessage({ ...box[0], storeId: null }, read)).toBe(false);
    expect(waitMessage({ ...box[0], via: undefined }, read)).toBe(false);
  });

  describe("a backlog-owned wake across the backlog's two folders (RISA-2210)", () => {
    const BACKLOG = ["--for", "time:+5m", "--tell", "backlog"];
    const fields = { state: "done", exit: 0, owner: "backlog", watch: { result: "ok" } };
    const sessions = (/** @type {string} */ main) => join(main, ".loops", ".sessions");
    /** The main backlog session live: this test process's own pid and start. */
    const goLive = (/** @type {string} */ main) => {
      mkdirSync(sessions(main), { recursive: true });
      const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
      writeFileSync(
        join(sessions(main), "backlog.json"),
        JSON.stringify({ pid: process.pid, kind: "backlog", started }),
      );
    };
    /** A crash between the message and the stamp. */
    const unstamp = (/** @type {string} */ dir) => {
      const r = readRecord(dir, "w1");
      writeRecord(dir, { ...r, watch: { ...r.watch, toldAt: undefined } });
    };
    const all = (/** @type {string} */ box) => listMessages(box, { done: true });

    it("written into the project mailbox, then the backlog session live: the retry writes nothing", () => {
      const { main, dir } = setup(BACKLOG, fields);
      tell("w1", opts(dir));
      unstamp(dir);
      goLive(main);
      expect(tell("w1", opts(dir))).toBeNull();
      expect(all(mailboxDir(main))).toHaveLength(1);
      expect(all(backlogMailbox(main))).toEqual([]);
      expect(readRecord(dir, "w1").watch.toldAt).toBeTruthy();
    });

    it("written into the backlog folder and marked done, then the session gone: the retry writes nothing", () => {
      const { main, dir } = setup(BACKLOG, fields);
      goLive(main);
      const m = tell("w1", opts(dir));
      expect(m).toBeTruthy();
      markDone(backlogMailbox(main), m?.id ?? "");
      unstamp(dir);
      rmSync(join(sessions(main), "backlog.json"));
      expect(tell("w1", opts(dir))).toBeNull();
      expect(all(backlogMailbox(main))).toHaveLength(1);
      expect(all(mailboxDir(main))).toEqual([]);
      expect(readRecord(dir, "w1").watch.toldAt).toBeTruthy();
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
    /** @type {any} */ fields = {},
  ) => {
    const root = testTempDir("risa-watch-moved-");
    const main = join(root, "main");
    const dir = join(main, ".loops", ".jobs");
    mkdirSync(dir, { recursive: true });
    mkdirSync(mailboxDir(main), { recursive: true });
    writeFileSync(join(mailboxDir(main), ON_HUB), JSON.stringify({ v: 1, project, machine: "box" }));
    writeRecord(dir, watchRecord(args, { state: "done", exit: 0, watch: { result: "ok" }, ...fields }, main));
    const env = {
      ...process.env,
      HOME: join(root, "home"),
      RISA_MACHINE_NAME: "box",
      RISA_MACHINE_KEY: join(root, "box.key"),
      RISA_HUB_URL: url,
    };
    return { main, dir, opts: { dir, project, machine: "box", env } };
  };
  const unstamp = (/** @type {string} */ dir) => {
    const r = readRecord(dir, "w1");
    writeRecord(dir, { ...r, watch: { ...r.watch, toldAt: undefined } });
  };

  it("run twice leaves one hub row for its session, and no file", async () => {
    const { main, dir, opts } = moved("studio", CMD, hub.url);
    tell("w1", opts);
    unstamp(dir);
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

  it("queues a backlog-owned wake while the hub is down, and stamps the wait told", () => {
    const { dir, opts } = moved("bakery", ["--for", "time:+5m", "--tell", "backlog"], DEAD, {
      owner: "backlog",
    });
    expect(tell("w1", opts)).toMatchObject({ to: "backlog", queued: true });
    expect(readRecord(dir, "w1").watch.toldAt).toBeTruthy();
  });
});

describe("live, untold, told, sameWatch", () => {
  const settled = { cmd: "tell", exit: 0 };
  const stateOf = (/** @type {any} */ r) => r.read ?? r.state;

  it("live: a running or lost wait without a stop stamp", () => {
    expect(live(watchRecord(CMD), "running")).toBe(true);
    expect(live(watchRecord(CMD), "lost")).toBe(true);
    expect(live(watchRecord(CMD, { state: "done" }), "done")).toBe(false);
    expect(live(watchRecord(CMD, { watch: { stopAsked: "x" } }), "running")).toBe(false);
    expect(
      live(newRecord({ id: "j", label: "j", cmd: ["x"], cwd: MAIN, owner: "main", now: NOW }), "running"),
    ).toBe(false);
  });

  it("untold: ended unstamped waits whose tell settled or whose runner is gone", () => {
    const records = [
      watchRecord(CMD, { id: "done-settled", state: "done", then: settled }),
      watchRecord(CMD, { id: "failed-gone", state: "failed" }),
      watchRecord(CMD, { id: "stamped", state: "done", then: settled, watch: { toldAt: "x" } }),
      watchRecord(CMD, { id: "gave-up", state: "done", then: settled, watch: { tellGaveUp: "x" } }),
      watchRecord(CMD, { id: "stop-asked", state: "done", then: settled, watch: { stopAsked: "x" } }),
      watchRecord(CMD, { id: "stopped", state: "stopped", then: settled }),
      watchRecord(CMD, { id: "running", state: "running" }),
      watchRecord(CMD, { id: "telling", state: "done" }),
    ];
    const alive = (/** @type {any} */ r) => r.id !== "failed-gone";
    expect(untold(records, alive).map((r) => r.id)).toEqual(["done-settled", "failed-gone"]);
  });

  it("told: the session's live waits, a lost one too, not a stamped one", () => {
    const records = [
      watchRecord(CMD, { id: "running" }),
      watchRecord(CMD, { id: "lost", read: "lost" }),
      watchRecord(CMD, { id: "stamped", watch: { stopAsked: "x" } }),
      watchRecord(CMD, { id: "done", state: "done" }),
      watchRecord(["--for", "time:+5m", "--tell", "planner:sample"], { id: "planner" }),
    ];
    expect(told(records, "prd-sample", stateOf).map((r) => r.id)).toEqual(["running", "lost"]);
    expect(told(records, "plan-sample", stateOf).map((r) => r.id)).toEqual(["planner"]);
  });

  it("sameWatch: a lost twin matches; a done or stop-stamped one, or another note, does not", () => {
    const declared = declare(CMD, { main: MAIN, now: NOW });
    expect(sameWatch(watchRecord(CMD), "lost", declared)).toBe(true);
    expect(sameWatch(watchRecord(CMD, { state: "done" }), "done", declared)).toBe(false);
    expect(sameWatch(watchRecord(CMD, { watch: { stopAsked: "x" } }), "lost", declared)).toBe(false);
    expect(sameWatch(watchRecord(CMD, { watch: { note: "other" } }), "running", declared)).toBe(false);
  });

  it("sameWatch: a twin declared from another checkout is its own wait (RISA-2418)", () => {
    const from = (/** @type {string} */ checkout) => declare(CMD, { main: MAIN, checkout, now: NOW });
    const record = watchRecord(CMD, { watch: { checkout: "/tmp/sample-a" } });
    expect(sameWatch(record, "running", from("/tmp/sample-a"))).toBe(true);
    expect(sameWatch(record, "running", from("/tmp/sample-b"))).toBe(false);
    expect(sameWatch(record, "running", declare(CMD, { main: MAIN, now: NOW }))).toBe(false);
    expect(sameWatch(watchRecord(CMD), "running", declare(CMD, { main: MAIN, now: NOW }))).toBe(true);
  });
});
