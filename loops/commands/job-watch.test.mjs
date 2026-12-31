// `risa job watch` (commands/job-watch.ts, RISA-1708): its words read into a wait, and the command
// itself in a temp git repo (the fictional project `sample`), its `cmd` condition a flag file. The
// wait's own life is jobs/waits.test.mjs's, the telling messaging/wait-tell.test.mjs's.
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { lineWith } from "../test-support/line-with.ts";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listMessages, sessionMailbox } from "../messaging/messages.ts";
import { jobState, readRecord, readRecords } from "../jobs/door.ts";
import { processLive } from "../shared/live.ts";
import { jobsIn, tickNow } from "../test-support/job-record.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { waitRecord } from "../test-support/wait-record.ts";
import { BARE, declare, parseCondition, sameWatch, tellLine } from "./job-watch.ts";

const NOW = new Date("2026-06-01T10:00:00Z");
const MAIN = "/tmp/sample-main";
const CMD = [
  ...["--for", "cmd", "--tell", "orchestrator:sample", "--note", "then land"],
  ...["--", "test", "-f", "flag"],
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

  it("reads commit:, ci: and review:, and refuses ci: with no SHA", () => {
    expect(parseCondition("commit:RISA-150")).toMatchObject({ kind: "commit", value: "RISA-150" });
    expect(parseCondition(`ci:${"A".repeat(40)}`)).toMatchObject({ kind: "ci", value: "a".repeat(40) });
    expect(parseCondition("review:sample")).toMatchObject({ kind: "review", value: "sample" });
    expect(() => parseCondition("ci:")).toThrow(/ci:<sha>/);
    expect(parseCondition("job:land-1a")).toMatchObject({
      kind: "job",
      value: "land-1a",
      text: "job:land-1a",
    });
    expect(() => parseCondition("job:")).toThrow(/job:<id>/);
  });
});

describe("declare", () => {
  const TREE = "/tmp/sample-slice";
  /** What a wait for CONDITION checks. */
  const checkOf = (/** @type {string} */ condition, from = {}) =>
    /** @type {any} */ (
      declare(["--for", condition, "--tell", "backlog"], { now: NOW, checkout: TREE, head: "abc", ...from })
        .check
    );

  it("keeps whom to tell as the wait's data, and its condition's words", () => {
    const d = declare(CMD, { checkout: TREE, head: "abc", now: NOW });
    expect(d).toMatchObject({ label: "cmd", condition: "cmd -- test -f flag" });
    expect(d.about).toBe("for cmd -- test -f flag, tell orchestrator:sample");
    expect(d.data).toEqual({
      topic: "sample",
      watch: {
        tell: "orchestrator:sample",
        note: "then land",
        since: "abc",
        checkout: TREE,
        tellKey: expect.stringMatching(/^[0-9a-f]{16}$/),
      },
    });
  });

  it("keeps a wait by order's two names, and refuses one without the other (RISA-5239)", () => {
    const names = ["--blocked", "the landing", "--meanwhile", "oven's wave 2"];
    const args = (/** @type {string[]} */ extra) => [...CMD.slice(0, 6), ...extra, ...CMD.slice(6)];
    expect(declare(args(names), { now: NOW }).data.named).toEqual({
      blocked: "the landing",
      meanwhile: "oven's wave 2",
    });
    expect(declare(CMD, { now: NOW }).data.named).toBeUndefined();
    expect(() => declare(args(names.slice(0, 2)), { now: NOW })).toThrow(
      /--blocked and --meanwhile together/,
    );
    expect(() => declare(args(names.slice(2)), { now: NOW })).toThrow(/--blocked and --meanwhile together/);
    // A bare twin isn't the named wait: attaching to it would leave the alarm on.
    const bare = waitRecord(CMD, { main: MAIN, now: NOW });
    expect(sameWatch(bare, "running", declare(args(names), { now: NOW }))).toBe(false);
  });

  it("sets a topic for orchestrator:<topic> and a slice declarer only", () => {
    const topic = (/** @type {string} */ tell, branch = "prd/sample") =>
      declare(["--for", "time:+5m", "--tell", tell], { branch, now: NOW }).data.topic;
    expect(topic("backlog", "slice/sample/3")).toBe("sample");
    expect(topic("planner:sample")).toBeUndefined();
    expect(topic("backlog")).toBeUndefined();
  });

  it("turns each condition into a time or a command: a cmd's own in the declaring worktree (RISA-2418)", () => {
    expect(checkOf("time:+5m")).toEqual({ at: "2026-06-01T10:05:00.000Z" });
    expect(declare(CMD, { checkout: TREE, now: NOW }).check).toEqual({
      cmd: ["test", "-f", "flag"],
      cwd: TREE,
    });
    const commit = checkOf("commit:feat");
    expect(commit.cwd).toBeUndefined();
    expect(commit.cmd.at(-4)).toMatch(/\/loops\/landing\/wait-check\.ts$/);
    expect(commit.cmd.slice(-3)).toEqual(["commit", "feat", "abc"]);
    expect(checkOf("commit:feat", { head: null }).cmd.slice(-2)).toEqual(["commit", "feat"]);
    expect(checkOf("ci:abcdef1").cmd.at(-2)).toMatch(/\/ci\/wait-check\.ts$/);
    expect(checkOf("review:sample").cmd("/jobs/w1.d").slice(-3)).toEqual([
      "review",
      "sample",
      "/jobs/w1.d/review.json",
    ]);
  });
});

describe("sameWatch", () => {
  const from = (checkout = "/tmp/sample-a") => ({ checkout, now: NOW });
  const record = (/** @type {object} */ fields = {}, args = CMD) =>
    waitRecord(args, { main: MAIN, ...from() }, fields);
  const declared = declare(CMD, from());

  it("matches a live or lost twin; not a done or stop-stamped one, nor another note", () => {
    expect(sameWatch(record(), "running", declared)).toBe(true);
    expect(sameWatch(record(), "lost", declared)).toBe(true);
    expect(sameWatch(record({ state: "done" }), "done", declared)).toBe(false);
    const { condition } = declared;
    expect(sameWatch(record({ watch: { condition, stopAsked: "x" } }), "lost", declared)).toBe(false);
    const other = CMD.map((w) => (w === "then land" ? "other" : w));
    expect(sameWatch(record({}, other), "running", declared)).toBe(false);
  });

  it("reads a twin declared from another checkout as its own wait (RISA-2418)", () => {
    expect(sameWatch(record(), "running", declare(CMD, from("/tmp/sample-b")))).toBe(false);
    expect(sameWatch(record(), "running", declare(CMD, { now: NOW }))).toBe(false);
  });
});

const CLI = new URL("./job-front.ts", import.meta.url).pathname;
const BOUND = `const o=${process.pid};setInterval(()=>{try{process.kill(o,0)}catch(e){if(e.code==="ESRCH")process.kill(process.pid,"SIGKILL")}},200).unref();`;
const BOUND_IMPORT = `--import=data:text/javascript,${encodeURIComponent(BOUND)}`;

/** @type {string} */ let root;
/** @type {string} */ let main;
/** @type {string} */ let dir;
/** @type {string} */ let asks;
/** @type {string} */ let flag;
/** @type {Record<string, string | undefined>} */ let env;

const cli = (/** @type {string[]} */ args, cwd = main) => {
  const r = runGroup("node", [CLI, ...args], { cwd, env, encoding: "utf8", limit: 60 });
  return { status: r.status, out: String(r.stdout), err: String(r.stderr).trim() };
};
const git = (/** @type {string[]} */ args, cwd = main) => {
  const who = ["-c", "user.name=Sample", "-c", "user.email=sample@example.test"];
  const r = runGroup("git", [...who, ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
};
const WATCH = (/** @type {string} */ file) => [
  "watch",
  "--for",
  "cmd",
  "--tell",
  "orchestrator:sample",
  "--note",
  "then land",
  "--",
  "test",
  "-f",
  file,
];
const declareJob = (cwd = main, file = flag) => {
  const r = cli(WATCH(file), cwd);
  expect(r.status, r.err).toBe(0);
  const [id, line] = r.out.trim().split("\n");
  expect(line).toEqual(lineWith(`risa job wait ${id}`));
  return id;
};
const kill = (/** @type {number} */ pid, sig = "SIGKILL") => {
  try {
    process.kill(pid, sig);
  } catch {
    // gone
  }
};
const pause = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const until = async (/** @type {() => boolean} */ ok, ms = scaledWait(10_000)) => {
  for (const end = Date.now() + ms; Date.now() < end; await pause(50)) if (ok()) return;
  throw new Error("timed out");
};
const mailbox = () => listMessages(sessionMailbox(main, "prd-sample", {}));
/** Kills a record's runner and its poll's group: a lost wait. */
const lose = (/** @type {string} */ id) => {
  const { runnerPid, pid } = readRecord(jobsIn(dir), id);
  kill(runnerPid);
  kill(-pid);
};
/** The repo and the folders of each of a describe's cases. */
const useRepo = () => {
  beforeEach(() => {
    root = realpathSync(tempDir("risa-job-watch-"));
    main = join(root, "sample");
    dir = join(root, "jobs");
    asks = join(root, "asks");
    flag = join(root, "flag");
    for (const d of [main, dir, asks]) mkdirSync(d);
    git(["init", "-q", "-b", "main"]);
    git(["commit", "-q", "--allow-empty", "-m", "init"]);
    env = {
      ...process.env,
      RISA_JOBS_DIR: dir,
      RISA_ASKS_DIR: asks,
      RISA_SESSIONS_DIR: join(root, "sessions"),
      RISA_JOB_POLL_MS: "50",
      RISA_WATCH_POLL_MS: "100",
      RISA_JOB_KILL_GRACE: "2",
      RISA_SIGNAL: "off",
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} ${BOUND_IMPORT}`.trim(),
    };
    for (const k of ["RISA_SESSION_NAME", "RISA_SESSION", "RISA_ASK_NOTIFY", "RISA_MESSAGES_DIR"])
      delete env[k];
  });
  afterEach(() => {
    for (const r of readRecords(jobsIn(dir))) {
      if (r.pid) kill(-r.pid);
      if (r.runnerPid) kill(r.runnerPid);
    }
    removeTemp(root);
  });
};

describe("risa job watch", () => {
  useRepo();

  it("declares a wait, which list and show print, that ends once the flag exists and tells the role's mailbox once", () => {
    const id = declareJob();
    expect(readRecord(jobsIn(dir), id).state).toBe("running");
    expect(cli(["list"]).out).toContain(`for cmd -- test -f ${flag}, tell orchestrator:sample`);
    const shown = cli(["show", id]).out;
    expect(shown).toContain(`watch.condition: cmd -- test -f ${flag}\n`);
    expect(shown).toContain("watch.tell: orchestrator:sample\n");
    writeFileSync(flag, "");
    expect(cli(["wait", id]).status).toBe(0);
    expect(readRecord(jobsIn(dir), id)).toMatchObject({ state: "done", then: { exit: 0 } });
    const box = mailbox();
    expect(box).toHaveLength(1);
    expect(box[0].text).toContain("then land");
  });

  it("tells it by the release the link names when the wait ends, else by its own; a failure is the line's (RISA-6244)", () => {
    const home = join(root, "linked");
    const link = join(home, "risa");
    /** A release NAME, its telling CODE; the link is moved to it. */
    const release = (/** @type {string} */ name, /** @type {string} */ code) => {
      mkdirSync(join(home, name, "bin"), { recursive: true });
      writeFileSync(join(home, name, "bin/risa"), "");
      if (code) {
        mkdirSync(join(home, name, "loops/commands"), { recursive: true });
        writeFileSync(join(home, name, "loops/commands/wait-tell.ts"), code);
      }
      rmSync(link, { force: true });
      symlinkSync(join(home, name, "bin/risa"), link);
    };
    const run = (line = tellLine(link)) =>
      runGroup("bash", ["-c", line], {
        ...{ cwd: main, encoding: "utf8", limit: 30 },
        env: { ...env, RISA_JOB_ID: "w1" },
      });
    release("newer", 'console.log("newer", ...process.argv.slice(2));');
    expect(run()).toMatchObject({ status: 0, stdout: "newer tell w1\n" });
    release("faulty", "process.exit(3);");
    expect(run().status).toBe(3);
    // Its own, which finds no such job here.
    release("without", "");
    for (const line of [tellLine(link), tellLine("")]) expect(run(line).stderr).toContain("no job w1");
    rmSync(link);
    expect(run().stderr).toContain("no job w1");
  });

  it("tells a topic's wait without its two names so, a slice's too, and no other wait (RISA-5295)", () => {
    const says = (/** @type {string} */ tell, /** @type {string[]} */ names = []) => {
      const r = cli(["watch", "--for", "time:+60m", "--tell", tell, "--note", tell, ...names]);
      expect(r.status, r.err).toBe(0);
      return r.err.includes(BARE);
    };
    expect(says("orchestrator:sample")).toBe(true);
    expect(says("orchestrator:sample", ["--blocked", "the landing", "--meanwhile", "wave 2"])).toBe(false);
    expect(says("backlog")).toBe(false);
    git(["checkout", "-q", "-b", "slice/sample/3"]);
    expect(says("backlog")).toBe(true);
  });

  it("attaches a second declaration to the first, also once its runner is lost", () => {
    const id = declareJob();
    expect(declareJob()).toBe(id);
    lose(id);
    expect(declareJob()).toBe(id);
    expect(readRecords(jobsIn(dir))).toHaveLength(1);
  });

  it("waits for another job's end, and refuses an id no job has (RISA-4333)", () => {
    const other = declareJob();
    const args = (/** @type {string} */ id) => ["watch", "--for", `job:${id}`, "--tell", "backlog"];
    const refused = cli(args("no-such-job"));
    expect(refused.status).toBe(1);
    expect(refused.err).toContain("no such job");
    const r = cli(args(other));
    expect(r.status).toBe(0);
    const id = r.out.split("\n")[0];
    expect(readRecord(jobsIn(dir), id).state).toBe("running");
    writeFileSync(flag, "");
    expect(cli(["wait", id]).status).toBe(0);
    expect(readRecord(jobsIn(dir), other).state).toBe("done");
  });
});

/** Job ID's state, its runner looked at. */
const stateOf = (/** @type {string} */ id) => jobState(/** @type {any} */ (readRecord(jobsIn(dir), id)));

describe("job wait on a wait", () => {
  useRepo();

  it("waits through a lost runner until the tick re-arms it and the condition is met", async () => {
    const id = declareJob();
    lose(id);
    await until(() => stateOf(id) === "lost");
    const waiter = spawnGroup("node", [CLI, "wait", id], {
      cwd: main,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      limit: 60,
    });
    let err = "";
    waiter.stderr?.on("data", (d) => (err += d));
    /** @type {number | null} */ let code = null;
    const exited = new Promise((resolve) => waiter.on("exit", (c) => resolve((code = c))));
    await until(() => /\brunner\b.*\bdispatcher\b/.test(err));
    await pause(300);
    expect(code).toBeNull();
    expect(tickNow(env, main)).toMatch(new RegExp(`re-armed ${id}`));
    writeFileSync(flag, "");
    await Promise.race([exited, pause(20_000)]);
    expect(code).toBe(0);
    expect(err.match(/the dispatcher restarts it/g)).toHaveLength(1);
  });
});

/** Declares, from CWD, a wait for ROLE on a flag file that never appears, one per NAME. */
const declareFor = (/** @type {string} */ role, /** @type {string} */ name, cwd = main) => {
  const words = ["watch", "--for", "cmd", "--tell", role, "--", "test", "-f", join(root, `never-${name}`)];
  const r = cli(words, cwd);
  expect(r.status, r.err).toBe(0);
  return r.out.split("\n")[0];
};

describe("job watch --stop-for and --stop-from", () => {
  useRepo();

  it("--stop-for stops the waits that tell the session, a lost one too, and leaves the planner's", async () => {
    const running = declareFor("orchestrator:sample", "a");
    const lost = declareFor("orchestrator:sample", "b");
    const planner = declareFor("planner:sample", "c");
    const { pid } = readRecord(jobsIn(dir), lost);
    lose(lost);
    await until(() => stateOf(lost) === "lost" && !processLive(-pid));
    const r = cli(["watch", "--stop-for", "prd-sample"]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain(running);
    expect(r.out).toContain(lost);
    expect(r.out).not.toContain(planner);
    for (const id of [running, lost])
      expect(readRecord(jobsIn(dir), id)).toMatchObject({
        state: "stopped",
        watch: { stopAsked: expect.any(String) },
      });
    expect(readRecord(jobsIn(dir), planner).state).toBe("running");
    expect(stateOf(planner)).toBe("running");
  });

  it("--stop-from stops the wait declared from that worktree exactly, not one from sample-30", () => {
    const trees = ["3", "30"].map((n) => {
      const wt = join(root, `sample-${n}`);
      git(["worktree", "add", "-q", "-b", `slice/sample/${n}`, wt]);
      return wt;
    });
    const [three, thirty] = trees.map((wt, k) => declareFor("orchestrator:sample", `s${k}`, wt));
    const topic = declareFor("orchestrator:sample", "main");
    expect(three.startsWith("sample-3-")).toBe(true);
    const r = cli(["watch", "--stop-from", "sample-3"], root);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain(three);
    expect(readRecord(jobsIn(dir), three).state).toBe("stopped");
    for (const id of [thirty, topic]) expect(readRecord(jobsIn(dir), id).state).toBe("running");
  });
});
