// A session's one wait (wait-any.ts, RISA-4702), run as a session runs it, over its real child
// waits, on a project of files: an asks folder, a jobs folder and the sessions' mailboxes. Each case
// files, answers, sends or ends something and reads what the wait printed and how it exited.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  watch,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ON_HUB } from "../attention/asks-store.ts";
import { answerAsk, createAsk, dismissAsk, getAsk, setVerdict } from "../attention/door.ts";
import { backlogMailbox, createMessage, ownMailbox, sessionMailbox } from "../messaging/messages.ts";
import { recordVerdict } from "../review/door.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { writeRecord } from "../test-support/job-record.ts";
import { liveProcess } from "../test-support/mailbox-fixture.ts";
import { HUB_TIMEOUT_MS, callLimit } from "../store/hub-db.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { TURN_CALLS, killAfter } from "./wait-any.ts";
import { alive, runGroup, runShort, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { HEARD_MS, heardFile, readHeard } from "./heard.ts";

vi.setConfig({ testTimeout: scaledWait(60_000) });

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "wait-any.ts");
const ASK = join(HERE, "../commands/ask-front.ts");
const JOB = join(HERE, "../commands/job-front.ts");
const DAY = 86_400_000;
const ago = (/** @type {number} */ ms) => new Date(Date.now() - ms).toISOString();

/** @type {string} */ let main;
/** @type {string} */ let asks;
/** @type {Record<string, string | undefined>} */ let env;

beforeEach(() => {
  main = testTempDir("wait-any-");
  asks = join(main, ".loops/.asks");
  for (const d of [".asks", ".sessions", ".jobs"]) mkdirSync(join(main, ".loops", d), { recursive: true });
  runShort("git", ["init", "-q", main]);
  env = {
    ...process.env,
    HOME: join(main, "home"),
    RISA_ASKS_DIR: asks,
    RISA_SKEPTIC_DIR: join(main, ".loops/.skeptic"),
    RISA_SESSIONS_DIR: join(main, ".loops/.sessions"),
    RISA_JOBS_DIR: join(main, ".loops/.jobs"),
    RISA_MESSAGES_WATCH: "off",
    RISA_SESSION_NAME: "prd-demo",
    RISA_SESSION: "",
    RISA_ASK_POLL: "0.2",
    RISA_JOB_POLL_MS: "200",
    RISA_MESSAGES_POLL_MS: "200",
    RISA_WAIT_ANY_POLL_MS: "300",
  };
  session("prd-demo", "prd");
});

const session = (/** @type {string} */ name, /** @type {string} */ kind, started = ago(0)) =>
  writeFileSync(
    join(main, ".loops/.sessions", `${name}.json`),
    JSON.stringify({ pid: liveProcess().pid, kind, started }),
  );
const question = (/** @type {object} */ extra = {}) =>
  createAsk(asks, {
    kind: "question",
    topic: "demo",
    text: "Keep the old column?",
    options: ["keep", "drop"],
    asker: "prd-demo",
    ...extra,
  }).id;
const box = (/** @type {string} */ name) =>
  sessionMailbox(main, name, /** @type {NodeJS.ProcessEnv} */ (env));
const send = (/** @type {string} */ text, dir = box("prd-demo")) =>
  createMessage(dir, { from: { project: "sample", machine: "here", session: "tender" }, to: "sample", text });
/** A job of OWNER's: running under a live process, or with EXTRA's end. */
const job = (/** @type {string} */ id, /** @type {object} */ extra = {}, owner = "prd-demo") => {
  const checkout = runShort("git", ["rev-parse", "--show-toplevel"], { cwd: main, encoding: "utf8" });
  const runnerPid = liveProcess().pid;
  const record = { id, label: "the suite", cmd: ["true"], cwd: main, owner, started: ago(60_000), runnerPid };
  const dir = join(main, ".loops/.jobs");
  const full = { ...record, checkout: String(checkout.stdout).trim(), state: "running" };
  writeFileSync(join(dir, `${id}.log`), "first line\nthe last line\n");
  writeRecord(dir, { ...full, ...extra });
  return () =>
    writeRecord(dir, { ...full, state: "failed", exit: 4, ended: new Date().toISOString(), ...extra });
};
/** A job's good end, now. */
const ended = () => ({ state: "done", exit: 0, ended: ago(0) });

/** `wait any` started as NAME: its output so far, its exit, and the child waits it runs. */
const start = (
  name = "prd-demo",
  /** @type {string[]} */ args = [],
  /** @type {object} */ extra = {},
  cwd = main,
) => {
  const child = spawnGroup(process.execPath, [CLI, "--main", main, ...args], {
    cwd,
    env: { ...env, RISA_SESSION_NAME: name, ...extra },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const w = { child, out: "", exit: new Promise((r) => child.on("close", (code) => r(code))) };
  child.stdout?.on("data", (d) => (w.out += d));
  child.stderr?.on("data", (d) => (w.out += d));
  return w;
};
/** A whole wait, ended by what is there already or SECS. */
const wait = async (name = "prd-demo", secs = 4, /** @type {object} */ extra = {}) => {
  const w = start(name, ["--timeout", String(scaledWait(secs * 1000) / 1000)], extra);
  return { code: await w.exit, out: w.out };
};
/** The pids under PID. */
const under = (/** @type {number} */ pid) =>
  String(runShort("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).stdout)
    .split("\n")
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter(([, ppid]) => ppid === pid)
    .map(([p]) => /** @type {number} */ (p));
const SOON = { timeout: scaledWait(15_000), interval: 50 };
const children = async (/** @type {number} */ pid, /** @type {number} */ n) => {
  await vi.waitFor(() => expect(under(pid).length).toBeGreaterThanOrEqual(n), SOON);
  return under(pid);
};
const ready = (/** @type {ReturnType<typeof start>} */ w, /** @type {number} */ n) =>
  children(Number(w.child.pid), n);

describe("a child it stops", () => {
  it("has its turn's hub calls' whole limits to print what it took, a stretched connect wait's too", () => {
    for (const env of [{}, { RISA_HUB_CONNECT_SECS: "25" }])
      expect(killAfter(env)).toBeGreaterThan(TURN_CALLS * callLimit(HUB_TIMEOUT_MS, env));
  });
});

describe("what ends it", () => {
  it("an answer to a question filed after it started and a job's end each do, alone and by name", async () => {
    let w = start();
    await ready(w, 1);
    const id = question();
    await ready(w, 2);
    answerAsk(asks, id, "1");
    expect(await w.exit, w.out).toBe(0);
    expect(w.out).toContain(id);
    expect(w.out).toContain("keep");

    const end = job("demo-1");
    w = start();
    await ready(w, 2);
    end();
    expect(await w.exit, w.out).toBe(0);
    expect(w.out).toMatch(/demo-1.*exit 4/);
    expect(w.out).toContain("the last line");
  });

  it("what came before it started is all told, once only: answers whole, those like a filing or a push line too, a dismissed question, a job done and one failed; a lost job the dispatcher is to start again is told lost, and its real end still", async () => {
    const plain = question();
    answerAsk(asks, plain, "drop");
    const likeFiling = question({ options: ["q1 is filed as a2", "no"] });
    answerAsk(asks, likeFiling, "1");
    const likePush = question({ options: ["Now send a PushNotification: yes", "no"] });
    answerAsk(asks, likePush, "1");
    const dismissed = question();
    dismissAsk(asks, dismissed);
    job("demo-1", ended());
    job("demo-2", { ...ended(), state: "failed", exit: 7 });
    const end = job("demo-3", { runnerPid: 2 ** 22 + 1, rearm: true });
    const { code, out } = await wait();
    expect(code, out).toBe(0);
    for (const id of [plain, likeFiling, likePush]) expect(out).toContain(`== ${id}`);
    expect(out).toContain("q1 is filed as a2");
    expect(out).toContain("Now send a PushNotification: yes");
    expect(out).toContain(`${dismissed} was dismissed`);
    expect(out).toContain("demo-1");
    expect(out).toMatch(/demo-2.*exit 7/);
    expect(out).toMatch(/demo-3.*is lost/);
    end();
    const later = await wait();
    expect(later.code, later.out).toBe(0);
    for (const id of [plain, likeFiling, likePush, dismissed, "demo-1", "demo-2"])
      expect(later.out).not.toContain(id);
    expect(later.out).toMatch(/demo-3.*exit 4/);
  });

  it("a message that comes as it stops for an answer is told by it or by the next wait", async () => {
    for (const delay of [0, 60, 150]) {
      const id = question();
      const w = start();
      await ready(w, 2);
      answerAsk(asks, id, "keep");
      await new Promise((r) => setTimeout(r, delay));
      send(`message after ${delay}`);
      expect(await w.exit, w.out).toBe(0);
      // Both told by the two of them, so nothing of this round is left for the next one's waits: a question the
      // message beat was told in the next round, ahead of that round's message (RISA-4824).
      const message = `message after ${delay}`;
      const whole = w.out.includes(message) && w.out.includes(`== ${id}`);
      const told = whole ? w.out : w.out + (await wait()).out;
      expect(told).toContain(message);
      expect(told).toContain(`== ${id}`);
    }
  });

  it("a due default is applied and told", async () => {
    const id = question({ recommended: "keep", defaults: true, waitMin: 0.01 });
    const { code, out } = await wait();
    expect(code, out).toBe(0);
    expect(out).toContain("defaulted");
    expect(getAsk(asks, id)?.answer).toBe("keep");
  });

  it("the asker's own push is told, and the next wait waits on the question again", async () => {
    const id = question({ push: "go-between" });
    setVerdict(asks, id, "now");
    const { code, out } = await wait("prd-demo", 4, { RISA_ASK_RELAY_MIN: "0" });
    expect(code, out).toBe(0);
    expect(out).toContain("PushNotification");
    const w = start();
    await ready(w, 2);
    answerAsk(asks, id, "keep");
    expect(await w.exit, w.out).toBe(0);
    expect(w.out).toContain(id);
  });
});

describe("what doesn't", () => {
  it("another session's question or job, a question a skeptic decided, and an answer over 7 days old or from before the first wait's session", async () => {
    answerAsk(asks, question({ asker: "prd-other" }), "keep");
    job("other-1", ended(), "prd-other");
    question({ chose: "keep", skeptic: { id: "s1", verdict: "decide", why: "cheap" } });
    const old = Date.now() - HEARD_MS - DAY;
    const id = question({ now: old });
    answerAsk(asks, id, "keep", { now: old });
    const before = question({ now: Date.now() - DAY });
    answerAsk(asks, before, "keep", { now: Date.now() - DAY });
    expect((await wait("prd-demo", 2)).code).toBe(75);
    // With the file there from long ago, only the age keeps the old one out.
    const file = join(main, ".loops/.waits/prd-demo.json");
    const heard = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...heard, since: ago(30 * DAY) }));
    const { out } = await wait();
    expect(out).toContain(before);
    expect(out).not.toContain(`${id},`);
  });
});

describe("whose questions", () => {
  it.each([
    ["coordinator", "coordinator", []],
    ["backlog", "backlog", []],
    ["hotfix-trim", "hotfix", ["--here-session", "prd-hotfix-trim"]],
  ])("%s's own, filed with no --session, ends its wait", async (name, kind, here) => {
    session(name, kind);
    const text = "Trim the last row?";
    const skeptic = recordVerdict(String(env.RISA_SKEPTIC_DIR), {
      ...{ kind: "ask", verdict: "ask", why: "the user's call", topic: "demo" },
      ...{ question: text, offers: ["trim", "keep"], askerClass: "waits" },
    }).id;
    const options = ["--option", "trim", "--option", "keep", "--waits", "--skeptic", skeptic];
    const filed = runGroup(
      process.execPath,
      [ASK, "ask", "--topic", "demo", "--question", text, ...options, ...here],
      { cwd: main, encoding: "utf8", env: { ...env, RISA_SESSION_NAME: name, PATH: "/usr/bin:/bin" } },
    );
    expect(filed.status, String(filed.stderr)).toBe(0);
    const id = String(filed.stdout).split("\n")[0] ?? "";
    answerAsk(asks, id, "trim");
    const { code, out } = await wait(name);
    expect(code, out).toBe(0);
    expect(out).toContain(id);
  });

  it("the main backlog session's wait ends on another session's question to relay, and on its own mail; one filed after that is told by the next", async () => {
    session("backlog", "backlog");
    const relayed = () => question({ asker: "prd-other", push: "go-between" });
    let w = start("backlog");
    await ready(w, 2);
    // Its watch has seeded on what stands as it starts: the question comes to a running watch.
    await vi.waitFor(() => expect(existsSync(join(asks, ".watch-seen.json"))).toBe(true), {
      timeout: scaledWait(15_000),
    });
    const live = relayed();
    expect(await w.exit, w.out).toBe(0);
    expect(w.out).toContain(live);

    w = start("backlog");
    await ready(w, 2);
    send("a word for the backlog", backlogMailbox(main));
    expect(await w.exit, w.out).toBe(0);
    expect(w.out).toContain("a word for the backlog");
    const between = relayed();
    expect((await wait("backlog")).out).toContain(between);
    expect(ownMailbox(main)).toBeTruthy();
  });
});

describe("how it ends", () => {
  it("the timeout and a signal each leave no child running, and nothing recorded: a later session of the name is told it", async () => {
    const id = question();
    for (const code of [75, 143]) {
      const w = start("prd-demo", code === 75 ? ["--timeout", "3"] : []);
      const kids = await ready(w, 2);
      if (code === 143) process.kill(Number(w.child.pid), "SIGTERM");
      expect(await w.exit, w.out).toBe(code);
      expect(kids.filter(alive)).toEqual([]);
    }
    answerAsk(asks, id, "keep");
    session("prd-demo", "prd", new Date(Date.now() + 1000).toISOString());
    const later = await wait();
    expect(later.code, later.out).toBe(0);
    expect(later.out).toContain(id);
  });

  it("a later one of the session takes its place, from another checkout too, and it ends itself; a slice's agent has its own (RISA-5646)", async () => {
    const [own, agent] = [{ CLAUDE_CODE_SESSION_ID: "c-own" }, { CLAUDE_CODE_SESSION_ID: "c-slice" }];
    const first = start("prd-demo", [], own);
    const kids = await ready(first, 1);
    const slice = join(main, ".loops", "demo-1");
    runShort("git", ["init", "-q", slice]);
    const beside = start("prd-demo", [], agent, slice);
    await ready(beside, 1);
    expect(first.child.exitCode).toBe(null);
    const second = start("prd-demo", [], own, slice);
    expect(await first.exit, first.out).toBe(0);
    expect(first.out).toContain("took this one's place");
    expect(first.out).not.toContain("Start the next wait");
    expect(kids.filter(alive)).toEqual([]);
    expect(beside.child.exitCode).toBe(null);
    process.kill(Number(beside.child.pid), "SIGTERM");
    await beside.exit;
    send("for the later one");
    expect(await second.exit, second.out).toBe(0);
    expect(second.out).toContain("for the later one");
  });

  it("a hub that takes a query and never answers it holds up no end", async () => {
    const held = new Set();
    let queried = false;
    const hub = createServer((c) => {
      held.add(c);
      c.on("error", () => {});
      // Let in (AuthenticationOk, ReadyForQuery), then nothing more.
      c.once("data", () => {
        c.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0, 0x5a, 0, 0, 0, 5, 0x49]));
        c.on("data", () => (queried = true));
      });
    });
    await new Promise((r) => hub.listen(0, "127.0.0.1", () => r(null)));
    const { port } = /** @type {import("node:net").AddressInfo} */ (hub.address());
    writeFileSync(join(asks, ON_HUB), "");
    copyFileSync(FIXTURE_CONFIG, join(main, "risa.json"));
    try {
      const w = start("prd-demo", [], { RISA_HUB_URL: `postgres://risa@127.0.0.1:${port}/risa` });
      // Its own read of the hub is under way.
      await vi.waitFor(() => expect(queried, w.out).toBe(true), { timeout: scaledWait(15_000) });
      const at = Date.now();
      process.kill(Number(w.child.pid), "SIGTERM");
      expect(await w.exit, w.out).toBe(143);
      expect(Date.now() - at).toBeLessThan(scaledWait(10_000));
    } finally {
      for (const c of held) c.destroy();
      hub.close();
    }
  });

  it("its shell's end ends it and its children", async () => {
    question();
    const shell = spawnGroup("sh", ["-c", `"${process.execPath}" "${CLI}" --main "${main}" & sleep 600`], {
      cwd: main,
      env,
      stdio: "ignore",
    });
    /** @type {number[]} */ let kids = [];
    /** @type {number | undefined} */ let pid;
    await vi.waitFor(
      () => {
        pid = under(Number(shell.pid)).find((p) => under(p).length >= 2);
        expect(pid).toBeTruthy();
        kids = under(Number(pid));
      },
      { timeout: scaledWait(15_000), interval: 100 },
    );
    process.kill(Number(shell.pid), "SIGKILL");
    await vi.waitFor(() => expect([Number(pid), ...kids].filter(alive)).toEqual([]), {
      timeout: scaledWait(15_000),
      interval: 100,
    });
  });

  it("an ended session's wait stops with 3, and a shell with no session is refused", async () => {
    writeFileSync(
      join(main, ".loops/.sessions/prd-demo.json"),
      JSON.stringify({ pid: process.pid, kind: "prd", started: ago(1000), ended: ago(0) }),
    );
    expect((await wait()).code).toBe(3);
    expect((await wait("")).code).toBe(1);
  });
});

// A job the session watched end in its foreground (`job run`, `job wait`) isn't told again (RISA-5186).
describe("a job waited on in the foreground", () => {
  /** `risa job wait ID` in the session's foreground: its exit and what it printed. */
  const foreground = (/** @type {string} */ id, /** @type {string[]} */ more = [], verb = "wait") => {
    const r = runGroup(process.execPath, [JOB, verb, id, ...more], { cwd: main, env, encoding: "utf8" });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  /** `risa job list --mine --all` in the session: what it printed. */
  const list = (/** @type {string[]} */ ...more) =>
    String(
      runGroup(process.execPath, [JOB, "list", "--mine", "--all", ...more], {
        cwd: main,
        env,
        encoding: "utf8",
      }).stdout,
    );
  /** A foreground wait's mark on job ID, of the process PID. */
  const mark = (/** @type {string} */ id, /** @type {number} */ pid) => {
    const dir = join(main, ".loops/.waits/prd-demo.watching");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.${pid}`), "");
  };

  it("its end, printed there, is heard, its own exit 75 too: the next wait tells nothing; a mark that can't be read keeps its job untold, which the wait says once, with the cause (RISA-5217)", async () => {
    job("demo-1", ended());
    const seen = foreground("demo-1");
    expect(seen.code, seen.out).toBe(0);
    expect(seen.out).toContain("the last line");
    // An exit of 75 is the job's own here: only the wait's own timeout (demo-5, below) isn't heard.
    job("demo-2", { ...ended(), state: "failed", exit: 75 });
    expect(foreground("demo-2").code).toBe(75);
    const dir = join(main, ".loops/.waits/prd-demo.watching");
    expect(readdirSync(dir)).toEqual([]);
    job("demo-3", ended());
    // A mark nothing can stat, root neither: a link to itself.
    const pid = liveProcess().pid;
    symlinkSync(`demo-3.${pid}`, join(dir, `demo-3.${pid}`));
    const { code, out } = await wait("prd-demo", 2);
    expect(code, out).toBe(75);
    expect(out).not.toMatch(/demo-[12]/);
    const said = out.split("\n").filter((l) => l.includes("job demo-3 isn't told"));
    expect(said, out).toHaveLength(1);
    expect(said[0]).toMatch(new RegExp(`\\(pid ${pid}\\).*couldn't be read: .*can't be read \\(ELOOP\\)`));
    expect(readdirSync(dir)).toEqual([`demo-3.${pid}`]);
  });

  it("`job show` of an ended job is its end heard, of a running one nothing (RISA-5933)", () => {
    job("demo-1", ended());
    job("demo-2");
    for (const id of ["demo-1", "demo-2"]) expect(foreground(id, [], "show").code).toBe(0);
    expect(Object.keys(readHeard(heardFile(main, "prd-demo"))?.heard ?? {})).toEqual(["demo-1"]);
    expect(readdirSync(join(main, ".loops/.waits/prd-demo.watching"))).toEqual([]);
  });

  it.each([[[]], [["--json"]]])(
    "a passed job the session listed (list %j) ends no wait while another runs, its timeout's neither, and is told with that one's end (RISA-5933)",
    async (as) => {
      job("demo-1", ended());
      const end = job("demo-2");
      expect(list(...as)).toContain("demo-1");
      // Its child may still run as the first timeout passes, and has ended by the second, in which a job nobody listed is told.
      expect((await wait("prd-demo", 0.7)).code).toBe(75);
      const early = await wait();
      expect([early.code, early.out]).toEqual([75, ""]);
      end();
      const { code, out } = await wait();
      expect(code, out).toBe(0);
      expect(out).toContain("demo-1");
      expect(out).toMatch(/demo-2.*exit 4/);
    },
  );

  /** The pid of W's child wait whose command ends with ARGS. */
  const childOf = (/** @type {ReturnType<typeof start>} */ w, /** @type {string} */ args) =>
    vi.waitFor(() => {
      const table = String(runShort("ps", ["-axwwo", "pid=,ppid=,args="], { encoding: "utf8" }).stdout);
      const found = new RegExp(`^ *(\\d+) +${w.child.pid} .*${args} *$`, "m").exec(table);
      expect(found, args).not.toBeNull();
      return Number(found?.[1]);
    }, SOON);
  it.each([[["demo-1"]], [["demo-1", "demo-2"]]])(
    "listed jobs %j that ended between two looks aren't the running job an end waits for: the way out tells each (RISA-6197, RISA-6219)",
    async (ids) => {
      for (const id of ids) job(id);
      // One look, then none; and its children on the jobs are held still, so that they never see the end.
      const w = start("prd-demo", [], { RISA_WAIT_ANY_POLL_MS: "600000" });
      const messages = await childOf(w, `message-front\\.ts messages --wait --main ${main}`);
      const held = /** @type {number[]} */ ([]);
      try {
        for (const id of ids) held.push(await childOf(w, `job-front\\.ts wait ${id}`));
        for (const pid of held) process.kill(pid, "SIGSTOP");
        for (const id of ids) job(id, ended());
        expect(ids.filter((id) => !list().includes(id))).toEqual([]);
        w.child.kill("SIGTERM");
        // The wait sends all its children their TERM at once: the one on messages gone, the held ones have theirs.
        await vi.waitFor(() => expect(alive(messages)).toBe(false), SOON);
      } finally {
        for (const pid of held) process.kill(pid, "SIGCONT");
      }
      await w.exit;
      for (const id of ids) expect(w.out).toMatch(new RegExp(`${id}.*exit 0`));
    },
  );

  it.each([
    [
      "beside a declared wait alone, which may last for days",
      {},
      { watch: { condition: "the release is out" } },
    ],
    ["beside one put off to a time", {}, { state: "waiting", at: ago(-DAY) }],
    ["when it began hours ago", { started: ago(3 * 3_600_000) }, {}],
    ["when it failed", { state: "failed", exit: 4 }, {}, 4],
  ])("a listed job's end is told at once %s (RISA-5933)", async (_, end, beside, exit = 0) => {
    job("demo-1", { ...ended(), ...end });
    job("demo-2", beside);
    list();
    const { code, out } = await wait();
    expect(code, out).toBe(0);
    expect(out).toMatch(new RegExp(`demo-1.*exit ${exit}`));
  });

  it("a first heard file is made under the lock: what a foreground wait recorded meanwhile is kept (RISA-5211)", async () => {
    const file = heardFile(main, "prd-demo");
    const since = ago(DAY);
    job("demo-1", ended());
    // A foreground wait holds the file's lock as the session's first wait starts, and finds no file.
    mkdirSync(`${file}.lock`, { recursive: true });
    // The wait is at the lock once it has asked the lock's age: its clock probe, beside the lock.
    let asked = false;
    const watcher = watch(dirname(file), (_, name) => (asked ||= String(name).includes(".lock.clock.")));
    try {
      const w = start();
      await vi.waitFor(() => expect(asked, w.out).toBe(true), SOON);
      // Held off, it has written no file of its own; the foreground wait records its job and lets go.
      expect(existsSync(file)).toBe(false);
      writeFileSync(file, JSON.stringify({ since, heard: { "demo-1": ago(0) } }));
      rmSync(`${file}.lock`, { recursive: true });
      // A message ends it. A job it found unheard would be told with it: what is over is let finish.
      await ready(w, 1);
      send("the wave landed");
      expect(await w.exit, w.out).toBe(0);
      expect(w.out).toContain("the wave landed");
      expect(w.out).not.toContain("demo-1");
    } finally {
      watcher.close();
    }
    const kept = readHeard(file);
    expect(kept?.since).toBe(since);
    expect(Object.keys(kept?.heard ?? {})).toEqual(["demo-1"]);
  });

  it("a running wait doesn't end on a job a live foreground wait watches, and tells one whose watcher is gone, or timed out with the job running on", async () => {
    const end = job("demo-1");
    const w = start();
    await ready(w, 2);
    const watcher = liveProcess();
    mark("demo-1", watcher.pid);
    end();
    // Its child on the job has seen the end (the messages' alone is left): the wait goes on, over several of its looks.
    await vi.waitFor(() => expect(under(Number(w.child.pid))).toHaveLength(1), SOON);
    await new Promise((r) => setTimeout(r, 1000));
    expect([w.child.exitCode, w.out]).toEqual([null, ""]);
    // The watcher went without recording the end (killed at its tool's limit): the wait tells it.
    watcher.stop();
    expect(await w.exit, w.out).toBe(0);
    expect(w.out).toMatch(/demo-1.*exit 4/);
    expect(readdirSync(join(main, ".loops/.waits/prd-demo.watching"))).toEqual([]);

    job("demo-2", ended());
    mark("demo-2", liveProcess().pid);
    // A mark an hour older than the process with its pid: a killed wait's, its number taken since (RISA-5210).
    job("demo-4", ended());
    const taker = liveProcess().pid;
    mark("demo-4", taker);
    const before = Date.now() / 1000 - 3600;
    utimesSync(join(main, `.loops/.waits/prd-demo.watching/demo-4.${taker}`), before, before);
    job("demo-3", ended());
    mark("demo-3", 2 ** 22 + 1);
    // A foreground wait that timed out took its mark away and recorded nothing: the end is the one wait's to tell.
    const endLater = job("demo-5");
    expect(foreground("demo-5", ["--timeout", "0.5"]).code).toBe(75);
    endLater();
    const { code, out } = await wait();
    expect(code, out).toBe(0);
    expect(out).toContain("demo-3");
    expect(out).toContain("demo-4");
    expect(out).toMatch(/demo-5.*exit 4/);
    expect(out).not.toContain("demo-2");
    expect(readdirSync(join(main, ".loops/.waits/prd-demo.watching"))).toHaveLength(1);
  });
});
