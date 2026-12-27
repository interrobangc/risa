// A declared wait is a known wait (RISA-1708): the dispatcher's stall check and the
// slice watch read a live wait (commands/job-watch.ts) as a reason to wait, by its topic alone; the
// stall check and the pick's reopen only one by order, with its two names (RISA-5239, RISA-5225).
// Fictional records built by the wait's own declaration; no runner, no real session.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stallOf } from "./dispatch-stuck.ts";
import { waitsOf, wordsOf } from "./facts.ts";
import { WAIT_HOLD_MS, laneWaits, liveJobs, sliceJob, topicJob, waitHolds } from "./live-work.ts";
import { idNameOf, ownerOf } from "../shared/checkout.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { waitRecord } from "../test-support/wait-record.ts";
import { decide } from "../build/watch-decision.ts";
import { watchFacts } from "../build/watch-facts.ts";
import { settingsFrom } from "../build/watch-settings.ts";

const NOW = new Date("2026-06-01T10:00:00Z");
const MAIN = "/tmp/sample-main";
const SLICE_DIR = `${MAIN}/.loops/sample-2`;
const ORCH_DIR = `${MAIN}/.loops/sample`;
const M = 60_000;
const at = (/** @type {number} */ min) => new Date(NOW.getTime() - min * M).toISOString();
/** An id as jobs makes one. */
const newId = (/** @type {string} */ name, /** @type {string} */ hex) => `${name}-20260601-100000-${hex}`;
// A wait by order's two names; BARE as a field gives a wait without them.
const NAMES = ["--blocked", "the landing", "--meanwhile", "oven's wave 2"];
const BARE = { data: null };

/**
 * A wait as `job watch` writes it: declared from DIR (on BRANCH) by SESSION, with FIELDS over it.
 * @param {{ tell: string, dir?: string, branch?: string | null, session?: string, label?: string, hex: string, cond?: string[] }} o
 * @param {{ [field: string]: any }} [fields]
 */
const wait = (
  { tell, dir = MAIN, branch = null, session = "", label, hex, cond },
  { data, ...fields } = {},
) => {
  const env = session ? { RISA_SESSION_NAME: session } : {};
  const names = data === null ? [] : NAMES;
  return waitRecord(
    [
      ...(cond ?? ["--for", "cmd"]),
      "--tell",
      tell,
      ...names,
      ...(label ? ["--label", label] : []),
      ...(cond ? [] : ["--", "true"]),
    ],
    {
      id: newId(idNameOf(env, dir, MAIN), hex),
      main: MAIN,
      owner: ownerOf(env, dir, MAIN),
      branch,
      now: NOW,
    },
    data ? { ...fields, data } : fields,
  );
};

// The backlog declares a wait for the sample orchestrator: it carries `topic: sample`.
const forOrch = (/** @type {object} */ f = {}) =>
  wait({ tell: "orchestrator:sample", session: "backlog", hex: "aa01" }, f);
// The planner's wait, labelled with the topic: no topic of its own.
const planners = wait({
  tell: "planner:sample",
  session: "plan-sample",
  label: "review sample",
  hex: "aa02",
});
// The orchestrator's own wait for the backlog, from its worktree: its owner and id name the topic.
const orchForBacklog = wait({
  tell: "backlog",
  dir: ORCH_DIR,
  branch: "prd/sample",
  session: "prd-sample",
  hex: "aa03",
});
// A slice's wait, from its worktree on its slice branch.
const sliceWait = (/** @type {object} */ f = {}) =>
  wait(
    {
      tell: "orchestrator:sample",
      dir: SLICE_DIR,
      branch: "slice/sample/2",
      session: "prd-sample",
      hex: "aa04",
    },
    f,
  );
// A plain job of the slice (its check), not a wait.
const plainJob = (/** @type {object} */ f = {}) => ({
  id: newId(idNameOf({}, SLICE_DIR, MAIN), "bb01"),
  kind: "command",
  label: "slice check",
  cmd: ["risa", "check"],
  cwd: SLICE_DIR,
  owner: "prd-sample",
  started: NOW.toISOString(),
  state: "running",
  ...f,
});

const GONE = "gone";
/** liveJobs with a runner alive unless the record is marked GONE. @param {any[]} records */
const read = (records) => liveJobs(records, (r) => r.runner !== GONE);
const S = { name: "prd-sample", topic: "sample" };

describe("topicJob: a wait counts by its topic alone", () => {
  it("returns another owner's wait for the topic, and not once it is done", () => {
    expect(topicJob(S, read([forOrch()]))?.id).toBe(forOrch().id);
    expect(topicJob(S, read([forOrch({ state: "done" })]))).toBeNull();
  });

  it("never a planner's labelled wait or the orchestrator's own wait for the backlog", () => {
    expect(orchForBacklog.id).toMatch(/^sample-\d{8}-/);
    expect(orchForBacklog.owner).toBe("prd-sample");
    expect(topicJob(S, read([planners, orchForBacklog]))).toBeNull();
  });
});

describe("stallOf: a quiet orchestrator with the wait running", () => {
  const sess = {
    name: "prd-sample",
    pid: 100,
    kind: "prd",
    topic: "sample",
    managed: true,
    auto: true,
    live: true,
  };
  const own = {
    session: "prd-sample",
    pid: 100,
    agent: null,
    lastStart: at(41),
    lastEnd: at(40),
    stoppedAt: at(40),
    running: {},
  };
  const stall = (/** @type {any[]} */ records) => {
    const jobs = read(records);
    return stallOf(sess, [own], {
      busy: false,
      job: topicJob(sess, jobs) !== null,
      sliceJob: sliceJob("sample", jobs) !== null,
      openAsk: false,
      watch: null,
      marks: [],
      eff: (t) => t,
      limitMs: 30 * M,
      now: NOW.getTime(),
    });
  };

  it("gives no stall with the named wait running, and the quiet stall without it or with a bare one", () => {
    expect(stall([forOrch()])).toBeNull();
    expect(stall([])).toMatchObject({ kind: "quiet" });
    expect(stall([forOrch(BARE)])).toMatchObject({ kind: "quiet" });
    // An older record keeps one name only: as bare.
    const half = forOrch({ data: { ...forOrch().data, named: { blocked: "the landing" } } });
    expect(stall([half])).toMatchObject({ kind: "quiet" });
    expect(stall([planners, orchForBacklog])).toMatchObject({ kind: "quiet" });
  });

  it("a wait whose runner is gone still quiets it; a stop-stamped one or a lost plain job does not", () => {
    expect(stall([forOrch({ runner: GONE })])).toBeNull();
    expect(stall([forOrch({ watch: { ...forOrch().watch, stopAsked: at(1) } })])).toMatchObject({
      kind: "quiet",
    });
    expect(stall([plainJob({ runner: GONE, data: { topic: "sample" } })])).toMatchObject({ kind: "quiet" });
  });
});

describe("sliceJob: a wait a slice declared", () => {
  it("returns it, also lost, but not stop-stamped; a lost plain job is not", () => {
    expect(sliceWait().id).toMatch(/^sample-2-\d{8}-/);
    expect(sliceJob("sample", read([sliceWait()]))?.id).toBe(sliceWait().id);
    expect(sliceJob("sample", read([sliceWait({ runner: GONE })]))?.id).toBe(sliceWait().id);
    expect(topicJob(S, read([sliceWait({ runner: GONE })]))?.id).toBe(sliceWait().id);
    const stamped = sliceWait({ watch: { ...sliceWait().watch, stopAsked: at(1) } });
    expect(sliceJob("sample", read([stamped]))).toBeNull();
    expect(topicJob(S, read([stamped]))).toBeNull();
    expect(sliceJob("sample", read([plainJob({ runner: GONE })]))).toBeNull();
    expect(sliceJob("sample", read([sliceWait(BARE)]))).toBeNull();
  });
});

describe("waitHolds: a named wait holds its topic's reopen inside its own time (RISA-5225)", () => {
  const now = NOW.getTime();
  const timed = wait({ tell: "orchestrator:sample", hex: "cc01", cond: ["--for", "time:+90m"] });
  const commit = (/** @type {object} */ f = {}) =>
    wait({ tell: "orchestrator:sample", hex: "cc02", cond: ["--for", "commit:oven"] }, f);

  it("holds for a time wait and a commit wait, naming the wait and its two names; never a bare or ended one", () => {
    expect(waitHolds([timed], now, () => true).sample.line).toContain(timed.id);
    // A time wait keeps its own time, past a day too.
    const week = wait({ tell: "orchestrator:sample", hex: "cc03", cond: ["--for", "time:2026-06-08T10:00"] });
    expect(waitHolds([week], now + 2 * WAIT_HOLD_MS, () => true).sample.over).toBeUndefined();
    const held = waitHolds([commit()], now + WAIT_HOLD_MS - M, () => true).sample;
    expect(held.over).toBeUndefined();
    expect(held.line).toContain("the landing");
    expect(held.line).toContain("oven's wave 2");
    expect(waitHolds([commit(BARE)], now, () => true)).toEqual({});
    expect(waitHolds([commit({ state: "done" })], now, () => true)).toEqual({});
  });

  it("is over once a wait with no time of its own is a day old, and a wait still holding wins", () => {
    const late = now + WAIT_HOLD_MS + M;
    expect(waitHolds([commit()], late, () => true).sample).toMatchObject({ over: true });
    const fresh = commit({ id: "w-fresh", started: new Date(late).toISOString() });
    expect(waitHolds([commit(), fresh], late, () => true).sample.line).toContain("w-fresh");
  });
});

describe("laneWaits: to an idle lane every declared wait is one (RISA-5240)", () => {
  const now = NOW.getTime();
  const bare = (/** @type {string[]} */ cond, hex = "dd01") =>
    wait({ tell: "orchestrator:sample", hex, cond }, BARE);

  it("reads a bare wait, over past its day; a time wait is over at its own time, and none once it ended", () => {
    const commit = bare(["--for", "commit:oven"]);
    expect(laneWaits([commit], now, () => true)).toEqual([
      { id: commit.id, topic: "sample", line: expect.stringContaining("commit:oven") },
    ]);
    expect(laneWaits([commit], now + WAIT_HOLD_MS + M, () => true)[0]).toMatchObject({ over: true });
    expect(laneWaits([commit], now + WAIT_HOLD_MS + M, () => true)[0]).not.toHaveProperty("timed");
    const timed = bare(["--for", "time:+90m"], "dd02");
    expect(laneWaits([timed], now + 89 * M, () => true)[0]).not.toHaveProperty("over");
    expect(laneWaits([timed], now + 91 * M, () => true)[0]).toMatchObject({ over: true, timed: true });
    expect(laneWaits([{ ...commit, state: "done" }], now, () => true)).toEqual([]);
  });

  it("says which was declared with its two names, the only kind a session's own end rests on", () => {
    expect(laneWaits([forOrch()], now, () => true)[0]).toMatchObject({ named: true });
    expect(laneWaits([bare(["--for", "commit:oven"])], now, () => true)[0]).not.toHaveProperty("named");
  });

  it("names a record that is there and can't be read, so its wait isn't taken for ended", () => {
    const main = testTempDir("wait-unread-");
    const jobs = join(main, ".loops", ".jobs");
    mkdirSync(jobs, { recursive: true });
    const lost = forOrch();
    writeFileSync(join(jobs, `${lost.id}.json`), JSON.stringify(lost));
    writeFileSync(join(jobs, "sample-cut.json"), "{ cut");
    const read = waitsOf(main, {}, now);
    // Its runner is gone and the jobs tick starts it again under its id: still a wait.
    expect(read.laneWaits?.map((w) => w.id)).toEqual([lost.id]);
    expect(read.unreadWaits).toEqual(["sample-cut"]);
  });
});

describe("the slice watch: a running wait is a known wait", () => {
  // Active a minute ago, but no commit for 100 minutes: past the busy-stale limit (90).
  const facts = {
    name: "sample-2",
    dir: SLICE_DIR,
    branch: "slice/sample/2",
    agents: [
      {
        session: "prd-sample",
        agent: "a1",
        firstAt: at(120),
        lastActivityAt: at(1),
        stoppedAt: null,
        running: [],
      },
    ],
    unknown: false,
    lastActivityAt: at(1),
    stopped: false,
    running: [],
    leases: [],
    changes: [],
    lastProgressAt: at(100),
  };
  const of = (/** @type {any[]} */ records) => {
    const { workers } = watchFacts({
      topic: "sample",
      facts: [facts],
      plan: {},
      asks: [],
      jobs: read(records),
    });
    return decide({
      now: NOW.getTime(),
      workers,
      orchestrator: null,
      marks: {},
      usual: null,
      settings: settingsFrom({}),
    }).workers[0];
  };
  const condition = sliceWait().watch.condition;

  it("takes no action with the wait running or lost, naming the wait and its condition", () => {
    for (const records of [[sliceWait()], [sliceWait({ runner: GONE })], [sliceWait(), plainJob()]])
      expect(of(records)).toMatchObject({
        action: "none",
        reason: `waiting on wait ${sliceWait().id} (${condition})`,
      });
  });

  it("goes to the skeptic with a plain running job, and once the wait is done", () => {
    expect(of([plainJob()])).toMatchObject({ state: "no-progress", action: "skeptic" });
    expect(of([sliceWait({ state: "done" })])).toMatchObject({ state: "no-progress", action: "skeptic" });
  });
});

describe("the messages that bring a topic back", () => {
  const sent = at(10);
  const end = { at: at(5), items: [] };
  const words = (/** @type {object} */ idleEnd) => {
    const record = { kind: "prd", topic: "sample", idleEnd };
    const read = (/** @type {any[]} */ ...[, , since]) => (Date.parse(sent) > since ? ["m1"] : []);
    return wordsOf(MAIN, /** @type {any} */ ([{ name: "prd-sample", live: false, record }]), {}, read);
  };

  it("count one delivered after a session's own end though sent before it (RISA-5225)", () => {
    expect(words({ ...end, self: true })).toEqual({ sample: "m1" });
    expect(words(end)).toEqual({});
  });
});
