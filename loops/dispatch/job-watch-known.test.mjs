// A declared wait is a known wait (RISA-1708): the dispatcher's stall check and the
// slice watch read a live wait (job-watch.ts) as a reason to wait, by its topic alone.
// Fictional records built through declare and newRecord; no runner, no real session.
import { describe, expect, it } from "vitest";
import { liveJobs, sliceJob, stallOf, topicJob } from "./dispatch-stuck.ts";
import { idNameOf, ownerOf } from "../shared/checkout.ts";
import { newId, newRecord } from "../jobs/door.ts";
import { declare } from "./job-watch.ts";
import { decide, settingsFrom, watchFacts } from "../sessions/watch.ts";

const NOW = new Date("2026-06-01T10:00:00Z");
const MAIN = "/tmp/sample-main";
const SLICE_DIR = `${MAIN}/.loops/sample-2`;
const ORCH_DIR = `${MAIN}/.loops/sample`;
const M = 60_000;
const at = (/** @type {number} */ min) => new Date(NOW.getTime() - min * M).toISOString();
const CMD = ["--for", "cmd", "--tell"];

/**
 * A wait as `job watch` writes it: declared from DIR (on BRANCH) by SESSION, with FIELDS over it.
 * @param {{ tell: string, dir?: string, branch?: string | null, session?: string, label?: string, hex: string }} o
 * @param {object} [fields]
 */
const wait = ({ tell, dir = MAIN, branch = null, session = "", label, hex }, fields = {}) => {
  const env = session ? { RISA_SESSION_NAME: session } : {};
  const d = declare([...CMD, tell, ...(label ? ["--label", label] : []), "--", "true"], {
    main: MAIN,
    branch,
    now: NOW,
  });
  return {
    ...newRecord({
      id: newId(idNameOf(env, dir, MAIN), NOW, hex),
      label: d.label,
      cmd: d.cmd,
      cwd: d.cwd,
      owner: ownerOf(env, dir, MAIN),
      now: NOW,
      then: d.then,
      rearm: d.rearm,
      watch: d.watch,
    }),
    ...(d.topic ? { topic: d.topic } : {}),
    ...fields,
  };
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
  ...newRecord({
    id: newId(idNameOf({}, SLICE_DIR, MAIN), NOW, "bb01"),
    label: "slice check",
    cmd: ["risa", "check"],
    cwd: SLICE_DIR,
    owner: "prd-sample",
    now: NOW,
  }),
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

  it("gives no stall with the wait running, and the quiet stall without it", () => {
    expect(stall([forOrch()])).toBeNull();
    expect(stall([])).toMatchObject({ kind: "quiet" });
    expect(stall([planners, orchForBacklog])).toMatchObject({ kind: "quiet" });
  });

  it("a wait whose runner is gone still quiets it; a stop-stamped one or a lost plain job does not", () => {
    expect(stall([forOrch({ runner: GONE })])).toBeNull();
    expect(stall([forOrch({ watch: { ...forOrch().watch, stopAsked: at(1) } })])).toMatchObject({
      kind: "quiet",
    });
    expect(stall([plainJob({ runner: GONE, topic: "sample" })])).toMatchObject({ kind: "quiet" });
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
