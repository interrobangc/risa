// The finish step's pick of topics and its act (step-finish.ts) on a fake door: no folder, no process. Its
// decision is finish.test.mjs's, a whole tick of it finish-tick.test.mjs's.
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testTempDir } from "../test-support/test-temp.mjs";
import { applyFinish } from "./finish-act.ts";
import { failedKey, finishPick } from "./finish.ts";
import { GitUnread } from "./finish-facts.ts";
import { fakeDoor } from "./step-door-fixture.ts";
import {
  actOnFinish,
  finishFirst,
  finishReadStep,
  fromAnywhere,
  leftTopics,
  readOrWait,
  unfiledStep,
} from "./step-finish.ts";

/** The time each part of the finish's read was given (ms), and what it takes of it. */
const reads = vi.hoisted(() => ({ on: false, given: /** @type {any[]} */ ([]), take: (_ms = 0) => {} }));
vi.mock("../landing/door.ts", async (original) => {
  const real = /** @type {any} */ (await original());
  /** NAME's answer on the topics ANSWERS holds, after MS. */
  const slow = (/** @type {string} */ name, /** @type {number} */ ms, /** @type {any} */ answers) => ({
    [name]: (/** @type {any[]} */ ...a) => {
      if (!reads.on) return real[name](...a);
      reads.given.push([name, (name === "landedTopics" ? a[3].bounds : a[3]).ms]);
      reads.take(ms);
      return answers;
    },
  });
  return {
    ...real,
    ...slow("landedTopics", 70_000, { a: { sha: "1" } }),
    ...slow("landedWithCode", 45_000, { b: { sha: "2" } }),
  };
});
vi.mock("./finish-facts.ts", async (original) => {
  const real = /** @type {any} */ (await original());
  return {
    ...real,
    gatherFinish: (/** @type {string} */ topic, /** @type {any} */ opts) => {
      reads.given.push(["gatherFinish", opts.limit]);
      reads.take(4_000);
      throw new real.GitUnread(`${topic} is slow`);
    },
  };
});
/** What answers each command run() is given; null: the real one. */
const runs = vi.hoisted(() => ({ next: /** @type {null | ((args: string[]) => any)} */ (null) }));
vi.mock("./run.ts", async (original) => {
  const real = /** @type {any} */ (await original());
  return {
    ...real,
    run: (/** @type {any[]} */ ...a) => (runs.next ? runs.next(a[1]) : real.run(...a)),
  };
});
afterEach(() => {
  reads.on = false;
  runs.next = null;
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const act = /** @type {any} */ ({
  kind: "act",
  topic: "a",
  end: ["prd-a"],
  judged: ["prd-a:1.1:1"],
  rm: true,
  why: "landed",
});
const report = /** @type {any} */ ({
  kind: "report",
  topic: "a",
  key: "a\tcode\tabc",
  reasons: [],
  why: "tail",
});
const candidate = (/** @type {any} */ decision) => ({ topic: "a", tip: "abc", name: "a-tree", decision });

/** @param {any} decision @param {{ reported?: string[], answers?: Parameters<typeof fakeDoor>[0] }} [more] */
const finish = (decision, { reported = [], answers = {} } = {}) => {
  const fake = fakeDoor(answers, { finish: { reported } });
  /** @type {string[]} */ const lines = [];
  const candidates = [candidate(decision)];
  const picked = decision ? candidates[0] : null;
  const acted = actOnFinish(picked, { candidates, reported }, fake.door, (l) => lines.push(l));
  return { acted, lines, calls: fake.calls, reported: fake.state.finish?.reported };
};

describe("the finish step", () => {
  it("looks at the topics with a worktree, a slot or a row not done, row order first, never a standing one", () => {
    const rows = [
      { topic: "z", flags: [] },
      { topic: "gone", flags: ["done"] },
      { topic: "keep", flags: ["standing"] },
    ];
    const left = leftTopics(rows, new Set(["t", "gone", "keep"]), new Set(["s", "plan-p", "slice/x", ""]));
    expect(left).toEqual(["z", "gone", "t", "s"]);
  });

  it("finishes the picked topic by its worktree's name and says each line of its report", () => {
    const answers = {
      finished: { ok: true, ended: ["prd-a"], filed: true, kept: false, report: "done\nrm: gone" },
    };
    const { acted, lines, calls, reported } = finish(act, { answers });
    expect([acted, calls, reported]).toEqual([true, [["finish", "act", "a-tree"]], []]);
    expect(lines).toEqual(["finish: done", "  rm: gone"]);
  });

  it("keeps the key of a report filed, and of an act that failed", () => {
    expect(finish(report).reported).toEqual([report.key]);
    const failed = { finished: { ok: false, ended: [], filed: true, kept: false, report: "rm failed" } };
    expect(finish(act, { answers: failed }).reported).toEqual([failedKey("a", "abc")]);
  });

  it("files nothing for a topic kept for a session that came up there, and goes on to the next (RISA-5882)", () => {
    const kept = { ok: true, ended: [], filed: false, kept: true, report: "kept a-tree: prd-a is starting" };
    const { lines, reported } = finish(act, { answers: { finished: kept } });
    expect([lines, reported]).toEqual([["finish: kept a-tree: prd-a is starting"], []]);
    const both = [candidate(act), { ...candidate({ ...act, topic: "b" }), topic: "b", name: "b-tree" }];
    const fake = fakeDoor({}, { finish: { reported: [] } });
    /** @type {typeof fake.door.finish} */
    const door = (d, name) => ({ ...fake.door.finish(d, name), kept: d.topic === "a" });
    const next = (/** @type {any[]} */ left) => finishPick(left, { reported: [] });
    finishFirst(next, { candidates: both, reported: [] }, { ...fake.door, finish: door }, () => {});
    expect(fake.calls.map((c) => c[2])).toEqual(["a-tree", "b-tree"]);
  });

  it("goes on to the next topic past a report that couldn't be filed, and keeps it for the next tick (RISA-5585)", () => {
    const both = [candidate(report), { ...candidate({ ...act, topic: "b" }), topic: "b", name: "b-tree" }];
    const fake = fakeDoor({}, { finish: { reported: [] } });
    // applyFinish's own answers: a report unfiled isn't ok, and B's act goes well.
    /** @type {typeof fake.door.finish} */
    const finish = (d, name) => {
      const did = fake.door.finish(d, name);
      return d.kind === "report" ? { ...did, ok: false, filed: false, report: "kept" } : did;
    };
    const door = { ...fake.door, finish };
    const next = (/** @type {any[]} */ left) => finishPick(left, { reported: [] });
    expect(finishFirst(next, { candidates: both, reported: [] }, door, () => {})).toBe(true);
    expect(fake.calls).toEqual([
      ["finish", "report", "a-tree"],
      ["finish", "act", "b-tree"],
    ]);
    expect(fake.state.finish?.reported).toEqual([]);
    // The next tick, B gone, files it.
    expect(finishFirst(next, { candidates: [both[0]], reported: [] }, fake.door, () => {})).toBe(true);
    expect(fake.state.finish?.reported).toEqual([report.key]);
  });

  it("lets a topic that can't be read wait, holding up no other (RISA-5585)", () => {
    const read = (/** @type {string} */ topic) => {
      if (topic === "hung") throw new GitUnread("git status gave no answer in 120 s");
      return { ...candidate(act), topic };
    };
    /** @type {string[]} */ const said = [];
    const both = ["hung", "b"].map((t) => readOrWait(t, read, (l) => said.push(l)));
    expect(both.map((c) => c.decision?.kind)).toEqual(["wait", "act"]);
    expect(both[0]?.decision?.why).toContain("no answer in 120 s");
    expect(finishPick(both, { reported: [] })?.topic).toBe("b");
    expect(said).toEqual([expect.stringMatching(/^finish: hung waits .*no answer in 120 s/)]);
    // Any other fault is the step's own, not taken for an unread topic.
    const broken = () => {
      throw new Error("a bug");
    };
    expect(() => readOrWait("a", broken)).toThrow("a bug");
  });

  it("reads the landed topics from any one on, so hung ones first in the rows never use up every tick's time", () => {
    const topics = ["a", "b", "c"];
    const orders = [0, 0.34, 0.99].map((at) => fromAnywhere(topics, at).join(""));
    expect(orders).toEqual(["abc", "bca", "cab"]);
    expect(fromAnywhere([])).toEqual([]);
  });

  it("drops a key whose topic is no candidate any more, with nothing to finish", () => {
    const { acted, calls, reported } = finish(null, { reported: ["a\tcode\tabc", "old\tcode\tdef"] });
    expect([acted, calls, reported]).toEqual([false, [], ["a\tcode\tabc"]]);
  });
});

it("gives all parts of the finish's read one limit together (RISA-5694)", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("RISA_DISPATCH_RUN_SECS", "120");
  Object.assign(reads, { on: true, given: [], take: (ms = 0) => vi.setSystemTime(Date.now() + ms) });
  const main = testTempDir("step-finish-");
  const row = (/** @type {string} */ topic) => ({ topic, flags: [] });
  const facts = /** @type {any} */ ({
    p: { main, loops: main, sessions: main },
    g: { facts: { rows: [row("a"), row("b")], worktrees: [], now: 0 }, processes: () => new Map() },
    env: {},
    handed: { sendNotices: () => {}, orderItems: () => ({ items: new Map(), unread: [] }) },
    mode: {},
  });
  finishReadStep.step(facts, /** @type {any} */ ({ drain: { state: "normal" } }), () => {});
  expect(reads.given).toEqual([
    ["landedTopics", 120_000],
    ["landedWithCode", 50_000],
    ["gatherFinish", 5_000],
    ["gatherFinish", 1_000],
  ]);
  // Each is unread for its own cause (RISA-5695).
  expect(facts.g.facts.landedUnread.own.toSorted()).toEqual(["a", "b"]);
});

it("files an act's report that couldn't be, on a later tick, one that never files holding up none behind it (RISA-5675)", () => {
  const main = testTempDir("step-finish-");
  const loops = join(main, ".loops");
  mkdirSync(loops);
  /** @type {string[]} */ const asked = [];
  /** @type {string[]} */ let refused = [];
  /** @type {any} */ const answer = { code: 0, out: "", err: "" };
  runs.next = (args) => {
    if (!args.includes("--report")) return { ...answer, ok: false, code: 1, err: "rm: busy" };
    const topic = args[args.indexOf("--topic") + 1];
    asked.push(topic);
    return { ...answer, ok: !refused.includes(topic) };
  };
  const env = { ...process.env, RISA_ASKS_DIR: join(loops, ".asks") };
  const finished = (/** @type {string} */ topic, tip = "abc") =>
    applyFinish({ ...act, topic }, { main, env, tip });
  const kept = () =>
    readdirSync(join(loops, ".finish-unfiled")).map((f) => join(loops, ".finish-unfiled", f));
  refused = ["a", "b"];
  expect(finished("a")).toMatchObject({ ok: false, filed: false });
  finished("b");
  // The same failure is one report; at another tip it is another.
  finished("a");
  finished("a", "def");
  expect(kept()).toHaveLength(3);
  // A report of a kept topic is made again by the next tick itself.
  applyFinish(report, { main, env });
  expect(kept()).toHaveLength(3);

  /** @type {string[]} */ const said = [];
  const tick = () => {
    asked.length = 0;
    const facts = /** @type {any} */ ({ p: { main, loops, asks: env.RISA_ASKS_DIR }, env, mode: {} });
    unfiledStep.step(facts, {}, (l) => said.push(l));
    return [...asked];
  };
  // Just tried: left alone for now.
  expect(tick()).toEqual([]);
  for (const f of kept()) utimesSync(f, new Date(0), new Date(0));
  refused = ["a"];
  expect([tick(), tick(), tick(), tick()].flat().toSorted()).toEqual(["a", "a", "b"]);
  expect(kept()).toHaveLength(2);
  for (const f of kept()) utimesSync(f, new Date(0), new Date(0));
  refused = [];
  tick();
  tick();
  expect(kept()).toEqual([]);
  // Nowhere to keep it: what was done is still told, with the whole text.
  rmSync(join(loops, ".finish-unfiled"), { recursive: true });
  writeFileSync(join(loops, ".finish-unfiled"), "");
  refused = ["a"];
  expect(finished("a")).toMatchObject({ filed: false, report: expect.stringContaining("rm: busy") });
});
