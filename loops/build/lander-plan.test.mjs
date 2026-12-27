// The lander's steps, exception list and wave record (fix-lander slice 1): nextSteps and
// applyResult on tables of waves and facts, landRefusal, the record on a hub (freshHub: the test Postgres), the
// per-topic lock, the markers, and paths.judgment in the config's shape. All fictional: a
// bakery project, topic `crust`.
import { readFileSync, existsSync, utimesSync, writeFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { CONFIG_NAME, configProblems } from "../config/config.ts";
import { HubDown } from "../store/hub-db.ts";
import { landingOf, reviewOf } from "../landing/door.ts";
import { EXCEPTIONS, STUCK_MS, WAKE_CAP, exceptionBrief, landRefusal } from "./lander-exceptions.ts";
import { JOB_KINDS, applyResult, judgmentHits, newWave, nextSteps, writeStatusRows } from "./lander-plan.ts";
import {
  LockBusy,
  OtherMachine,
  askBack,
  clearMarker,
  listMarkers,
  listWaves,
  ownWave,
  readBack,
  readMarker,
  readWave,
  withLock,
  writeMarker,
  writeWave,
} from "./lander-store.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIN = 60_000;
const T0 = Date.parse("2026-12-04T09:00:00.000Z");
const at = (/** @type {number} */ m) => new Date(T0 + m * MIN).toISOString();

/** A wave of the bakery's `crust` topic, slices N… (default 1 and 2). */
const wave = (/** @type {number[]} */ ns = [1, 2]) =>
  newWave({
    project: "bakery",
    topic: "crust",
    wave: 1,
    slices: ns.map((n) => ({ n, id: `BAKE-${n}`, title: `loaf ${n}` })),
    machine: "oven-a",
    now: T0,
  });

/** A slice's facts: a final hand-off at HEAD, the tip, clean, a passing check, its session live. */
const ready = (/** @type {string} */ head, more = {}) => ({
  handoff: { final: true, head, at: at(5) },
  tip: head,
  clean: true,
  check: { head, pass: true },
  session: { live: true, started: at(0) },
  files: [],
  ...more,
});
const facts = (more = {}) => ({
  now: T0 + 10 * MIN,
  row: { lander: true },
  slices: {},
  jobs: {},
  agents: {},
  asks: {},
  ...more,
});
/** A slice whose session ended a minute before NOW while rotating: inside its grace, no step. */
const rotatingNow = (/** @type {number} */ now) => ({
  session: { live: false, started: at(0), rotating: new Date(now - MIN).toISOString() },
});
const kinds = (/** @type {any[]} */ steps) => steps.map((s) => s.kind);
const apply = (/** @type {any} */ w, /** @type {any} */ step, result = {}, m = 10) =>
  applyResult(w, step, result, T0 + m * MIN);
/** The one step NEXTSTEPS gives. */
/** An ended job's fact: a landing's and a review's with what landing's door says the exit came to. */
const ended = (/** @type {string} */ kind, /** @type {number} */ exit) => ({
  state: "ended",
  exit,
  ...(kind === "land" ? { outcome: landingOf([], "prd/crust", null, exit) } : {}),
  ...(kind === "codex"
    ? { outcome: reviewOf([], { topic: "crust", pr: null, head: null, since: null, exit }) }
    : {}),
});
const only = (/** @type {any} */ w, /** @type {any} */ f) => {
  const steps = nextSteps(w, f);
  expect(kinds(steps)).toHaveLength(1);
  return steps[0];
};

/** A one-slice wave taken to its merge and marked done, at the landing. */
function landing(markdownOnly = false) {
  let w = wave([1]);
  const f = facts({ slices: { 1: ready("a1") }, markdownOnly });
  w = apply(w, only(w, f), { sha: "m1" });
  w = apply(w, only(w, f));
  return { w, f };
}

describe("nextSteps: a slice's path and the wave's", () => {
  it("a slice with no hand-off gives none; a final hand-off at the tip gives merge, or review with the Codex mark", () => {
    const w = wave([1]);
    expect(nextSteps(w, facts({ slices: { 1: { session: { live: true, started: at(0) } } } }))).toEqual([]);
    expect(only(w, facts({ slices: { 1: ready("a1") } }))).toMatchObject({
      kind: "merge",
      slice: 1,
      head: "a1",
    });
    expect(only(w, facts({ codexOut: true, slices: { 1: ready("a1") } }))).toMatchObject({
      kind: "review",
      slice: 1,
    });
    const other = { head: "a0", verdict: "pass", at: at(6) };
    expect(only(w, facts({ codexOut: true, slices: { 1: ready("a1", { review: other }) } })).kind).toBe(
      "review",
    );
    const pass = { head: "a1", verdict: "pass", at: at(6) };
    expect(only(w, facts({ codexOut: true, slices: { 1: ready("a1", { review: pass }) } })).kind).toBe(
      "merge",
    );
  });

  it("two ready slices merge lowest number first, with the item's subject", () => {
    const steps = nextSteps(wave([2, 1]), facts({ slices: { 2: ready("b2"), 1: ready("a1") } }));
    expect(steps.map((s) => [s.kind, s.slice])).toEqual([
      ["merge", 1],
      ["merge", 2],
    ]);
    expect(steps[0].subject).toBe("fix(crust): loaf 1 (slice 1, BAKE-1)");
  });

  it("every slice merged gives pr, then codex, then land, then after-land, and the wave is landed", () => {
    let { w, f } = landing();
    const job = (/** @type {string} */ kind, /** @type {string} */ id, exit = 0) => {
      const s = only(w, f);
      expect(s.kind).toBe(kind);
      w = apply(w, s, { job: id });
      expect(nextSteps(w, f)).toEqual([]);
      f = { ...f, jobs: { ...f.jobs, [id]: ended(kind, exit) } };
      w = apply(w, only(w, f));
    };
    job("pr", "j-pr");
    expect(w.state).toBe("landing");
    job("codex", "j-cx");
    job("land", "j-land");
    job("after-land", "j-after");
    expect(w.state).toBe("landed");
    expect(nextSteps(w, f)).toEqual([]);
  });

  it("a Markdown-only wave gives no codex: pr, then land", () => {
    let { w, f } = landing(true);
    w = apply(w, only(w, f), { job: "j-pr" });
    f = { ...f, jobs: { "j-pr": { state: "ended", exit: 0 } } };
    w = apply(w, only(w, f));
    expect(only(w, f).kind).toBe("land");
  });
});

describe("each case of the exception list is raised", () => {
  /** The check job for slice 1 ended with EXIT: the steps then. */
  const checkEnded = (/** @type {number} */ exit) => {
    let w = wave([1]);
    const f = facts({ slices: { 1: ready("a1", { check: null }) } });
    w = apply(w, only(w, f), { job: "j1" });
    return nextSteps(w, { ...f, jobs: { j1: { state: "ended", exit } } });
  };
  /** At the landing, the job of KIND ended with EXIT (and CAUSE): the steps then. */
  const landingEnded = (/** @type {string} */ kind, /** @type {number} */ exit, cause = null) => {
    let { w, f } = landing();
    for (const k of ["pr", "codex", "land"]) {
      const s = only(w, f);
      w = apply(w, s, { job: `j-${k}` });
      f = { ...f, jobs: { ...f.jobs, [`j-${k}`]: { ...ended(k, k === kind ? exit : 0), cause } } };
      if (k === kind) return nextSteps(w, f);
      w = apply(w, only(w, f));
    }
    return [];
  };
  const raised = (/** @type {any[]} */ steps) => steps.filter((s) => s.kind === "raise").map((s) => s.case);

  it.each(["codex", "land"])("starts a lost %s job once more, then wakes a model (RISA-5276)", (kind) => {
    let { w, f } = landing();
    for (const k of ["pr", "codex", "land"]) {
      w = apply(w, only(w, f), { job: `j-${k}` });
      if (k === kind) break;
      f = { ...f, jobs: { ...f.jobs, [`j-${k}`]: ended(k, 0) } };
      w = apply(w, only(w, f));
    }
    const again = only(w, { ...f, jobs: { ...f.jobs, [`j-${kind}`]: { state: "lost" } } });
    expect(again).toMatchObject({ kind, lost: true });
    w = apply(w, again, { job: "j-again" });
    const twice = nextSteps(w, { ...f, jobs: { ...f.jobs, "j-again": { state: "lost" } } });
    expect(raised(twice)).toEqual(["unrecognised"]);
  });

  it.each([
    ["red-check", () => checkEnded(1)],
    [
      "stalled",
      () => nextSteps(wave([1]), facts({ slices: { 1: { watch: { action: "nudge", since: at(3) } } } })),
    ],
    [
      "send-back",
      () =>
        nextSteps(
          wave([1]),
          facts({
            codexOut: true,
            slices: { 1: ready("a1", { review: { head: "a1", verdict: "send-back", at: at(6) } }) },
          }),
        ),
    ],
    [
      "judgment-path",
      () =>
        nextSteps(
          wave([1]),
          facts({
            judgment: ["db/migrations/"],
            slices: { 1: ready("a1", { files: ["db/migrations/009-oven.sql"] }) },
          }),
        ),
    ],
    ["review-finding", () => landingEnded("codex", 1)],
    ["land-refused", () => landingEnded("land", 1, "skeptic")],
    ["unrecognised", () => landingEnded("pr", 3)],
  ])("%s", (name, steps) => {
    expect(raised(steps())).toEqual([name]);
  });

  it("review-finding records the head Codex reviewed, so a pass can be held to it", () => {
    let { w, f } = landing();
    w = apply(w, only(w, f), { job: "j-pr" });
    f = { ...f, jobs: { "j-pr": { state: "ended", exit: 0 } } };
    w = apply(w, only(w, f));
    w = apply(w, only(w, f), { job: "j-cx" });
    f = { ...f, jobs: { ...f.jobs, "j-cx": { ...ended("codex", 1), head: "c0dex01" } } };
    const s = only(w, f);
    expect(s).toMatchObject({ kind: "raise", case: "review-finding", head: "c0dex01" });
    expect(apply(w, s).exceptions[0]).toMatchObject({ case: "review-finding", head: "c0dex01" });
  });

  it("conflict: a merge's conflict opens it", () => {
    const w = wave([1]);
    const s = only(w, facts({ slices: { 1: ready("a1") } }));
    const after = apply(w, s, { id: "g1", conflict: ["bread.md"] });
    expect(after.exceptions).toMatchObject([
      { case: "conflict", slice: 1, state: "open", evidence: { files: ["bread.md"] } },
    ]);
  });

  it("unrecognised: Codex with no verdict after three waits", () => {
    let { w, f } = landing();
    w = apply(w, only(w, f), { job: "j-pr" });
    f = { ...f, jobs: { "j-pr": { state: "ended", exit: 0 } } };
    w = apply(w, only(w, f));
    for (const [i, exit] of [2, 75, 2].entries()) {
      const s = only(w, f);
      expect(s.kind).toBe("codex");
      w = apply(w, s, { job: `j-cx${i}` });
      f = { ...f, jobs: { ...f.jobs, [`j-cx${i}`]: ended("codex", exit) } };
    }
    expect(raised(nextSteps(w, f))).toEqual(["unrecognised"]);
  });

  it("unrecognised: a wave with nothing running and no step for two hours", () => {
    const quiet = (/** @type {number} */ now) => facts({ now, slices: { 1: rotatingNow(now) } });
    expect(raised(nextSteps(wave([1]), quiet(T0 + STUCK_MS)))).toEqual(["unrecognised"]);
    expect(nextSteps(wave([1]), quiet(T0 + STUCK_MS - MIN))).toEqual([]);
  });

  it("EXCEPTIONS holds every case of the PRD's table, each with a brief", () => {
    const cases = [
      "red-check",
      "stalled",
      "send-back",
      "conflict",
      "judgment-path",
      "review-finding",
      "land-refused",
      "unrecognised",
    ];
    expect(Object.keys(EXCEPTIONS).sort()).toEqual([...cases].sort());
    for (const c of cases) expect(exceptionBrief(c).length).toBeGreaterThan(20);
  });
});

describe("landRefusal", () => {
  it("stale-head once is again, twice wake; exit 75 again three times, then wake; codex and skeptic wake", () => {
    const state = (/** @type {number} */ exit) => landingOf([], "prd/crust", null, exit).state;
    expect(landRefusal({ cause: "stale-head", state: state(1), tries: 1 })).toBe("again");
    expect(landRefusal({ cause: "stale-head", state: state(1), tries: 2 })).toBe("wake");
    for (const tries of [1, 2, 3])
      expect(landRefusal({ cause: null, state: state(75), tries })).toBe("again");
    expect(landRefusal({ cause: null, state: state(75), tries: 4 })).toBe("wake");
    expect(landRefusal({ cause: "codex", state: state(1), tries: 1 })).toBe("wake");
    expect(landRefusal({ cause: "skeptic", state: state(1), tries: 1 })).toBe("wake");
  });

  it.each(["drift", "tip-moved", "gh"])("%s once is again, twice wake (RISA-5276)", (cause) => {
    const state = landingOf([], "prd/crust", null, 1).state;
    expect(landRefusal({ cause, state, tries: 1 })).toBe("again");
    expect(landRefusal({ cause, state, tries: 2 })).toBe("wake");
  });
});

describe("a slice stopped by a usage limit", () => {
  it("is noted limited, waits while the mark stands, is restarted once, and a second stop is stalled", () => {
    let w = wave([1]);
    const marked = facts({ slices: { 1: { limitMark: true, session: { live: false, started: at(0) } } } });
    const note = only(w, marked);
    expect(note).toMatchObject({ kind: "restart", record: true, limited: true });
    w = apply(w, note);
    expect(w.slices[0].limited).toBe(true);
    expect(nextSteps(w, marked)).toEqual([]);
    const cleared = facts({ slices: { 1: { session: { live: false, started: at(0) } } } });
    const restart = only(w, cleared);
    expect(restart).toMatchObject({ kind: "restart", slice: 1 });
    expect(restart.record).toBeUndefined();
    w = apply(w, restart, {}, 20);
    expect(nextSteps(w, facts({ slices: { 1: { session: { live: true, started: at(21) } } } }))).toEqual([]);
    expect(only(w, marked)).toMatchObject({ kind: "raise", case: "stalled" });
  });
});

describe("the row's flag", () => {
  it("a running wave whose row lost the flag asks for a hand-back; a row that couldn't be read gives nothing", () => {
    const f = facts({ slices: { 1: ready("a1") } });
    const s = only(wave([1]), { ...f, row: { lander: false } });
    expect(s).toMatchObject({ kind: "hand-back", record: true });
    expect(s.ask).toMatch(/flag/);
    expect(apply(wave([1]), s).backAsked.why).toBe(s.ask);
    expect(nextSteps(wave([1]), { ...f, row: null })).toEqual([]);
  });
});

describe("open exceptions and wakes", () => {
  /** Slice 1 with an open red-check, slice 2 working. */
  function oneOpen() {
    let w = wave([1, 2]);
    w = apply(w, { kind: "raise", case: "red-check", slice: 1, evidence: { exit: 1, head: "a1" } });
    return w;
  }
  const f2 = facts({ slices: { 1: ready("a1"), 2: ready("b2", { check: null }) } });

  it("an open exception on one slice leaves the others' steps, and gives one wake", () => {
    const w = oneOpen();
    const steps = nextSteps(w, f2);
    expect(steps.map((s) => [s.kind, s.slice])).toEqual([
      ["check", 2],
      ["wake", 1],
    ]);
    const woken = apply(w, steps[1], { agent: "w1" });
    expect(kinds(nextSteps(woken, f2))).toEqual(["check"]);
  });

  it("a stored open time-gate is passed by code with no wake, its check marked passed (RISA-2954)", () => {
    let w = wave([1, 2]);
    w = apply(w, { kind: "raise", case: "time-gate", slice: 1, evidence: { exit: 125, head: "a1" } });
    const steps = nextSteps(w, f2);
    expect(steps.map((s) => [s.kind, s.slice])).toEqual([
      ["check", 2],
      ["resolve", 1],
    ]);
    expect(steps[1]).toMatchObject({ record: true, exception: "e1", by: "pass" });
    w = apply(w, steps[1]);
    expect(w.exceptions[0]).toMatchObject({ case: "time-gate", state: "closed", by: "pass" });
    expect(w.slices[0].passed.check).toBe("a1");
    expect(w.wakes).toBe(0);
    expect(kinds(nextSteps(w, f2))).not.toContain("wake");
  });

  it("an exception waiting on an open ask gives none; answered, one wake with the answer", () => {
    let w = apply(oneOpen(), { kind: "wake", exception: "e1", slice: 1 }, { agent: "w1" });
    w = apply(w, { kind: "resolve", exception: "e1", by: "ask", ask: "a7" });
    const f = { ...f2, agents: { w1: { state: "ended" } } };
    expect(kinds(nextSteps(w, { ...f, asks: { a7: { open: true } } }))).toEqual(["check"]);
    const s = nextSteps(w, { ...f, asks: { a7: { open: false, answer: "keep the rye" } } })[1];
    expect(s).toMatchObject({ kind: "wake", answered: "a7", answer: "keep the rye" });
  });

  it("a third try, or a ninth wake, asks for a hand-back", () => {
    let w = oneOpen();
    for (const id of ["w1", "w2"]) w = apply(w, { kind: "wake", exception: "e1", slice: 1 }, { agent: id });
    const ended = { ...f2, agents: { w1: { state: "ended" }, w2: { state: "ended" } } };
    const third = nextSteps(w, ended);
    expect(third).toMatchObject([{ kind: "hand-back", record: true }]);
    let cap = oneOpen();
    cap.wakes = WAKE_CAP;
    expect(nextSteps(cap, f2)).toMatchObject([{ kind: "hand-back", record: true }]);
  });

  it("two slices ready and a wake live on a third: no merge; the wake ended, both merge in order", () => {
    let w = wave([1, 2, 3]);
    w = apply(w, { kind: "raise", case: "red-check", slice: 3, evidence: { exit: 1, head: "c3" } });
    w = apply(w, { kind: "wake", exception: "e1", slice: 3 }, { agent: "w1" });
    const f = facts({ slices: { 1: ready("a1"), 2: ready("b2"), 3: ready("c3") } });
    expect(nextSteps(w, f)).toEqual([]);
    const after = nextSteps(w, { ...f, agents: { w1: { state: "ended" } } });
    expect(after.filter((s) => s.kind === "merge").map((s) => s.slice)).toEqual([1, 2]);
  });
});

describe("a hand-back asked for", () => {
  /** A wave at its landing with a live wake, a live review agent and a live landing job; asked back. */
  function asked() {
    let { w, f } = landing();
    w = structuredClone(w);
    w.state = "landing";
    w.landing.pr = true;
    w.landing.codex = "clean";
    w.jobs.land = { id: "j-land" };
    w.exceptions.push({
      id: "e9",
      case: "unrecognised",
      slice: null,
      state: "open",
      wakes: ["w1"],
      tries: 1,
      ask: null,
    });
    w.slices[0].reviewAgent = { id: "r1", head: "a1" };
    w = apply(w, { kind: "hand-back", record: true, ask: "the user asked", by: "user" });
    return { w, f: { ...f, jobs: { "j-land": { state: "live" } } } };
  }
  const allowed = ["stop", "hand-back", "after-land", "force-back"];

  it("stops the wake and the review agent, not the landing, and waits for the landing", () => {
    let { w, f } = asked();
    const s = only(w, f);
    expect(s).toMatchObject({ kind: "stop", ids: ["w1", "r1"] });
    w = apply(w, s);
    expect(nextSteps(w, f)).toEqual([]);
    const refused = nextSteps(w, { ...f, jobs: { "j-land": { ...ended("land", 1), cause: "skeptic" } } });
    expect(kinds(refused)).toEqual(["hand-back"]);
    const landed = { ...f, jobs: { "j-land": ended("land", 0) } };
    const a = only(w, landed);
    expect(a).toMatchObject({ kind: "after-land", dropBack: true });
    w = apply(w, a, { job: "j-after" });
    const done = { ...landed, jobs: { ...landed.jobs, "j-after": { state: "ended", exit: 0 } } };
    for (const step of [...nextSteps(w, f), ...nextSteps(w, done)]) expect(allowed).toContain(step.kind);
    w = apply(w, only(w, done));
    expect(w.state).toBe("landed");
    expect(w.backAsked).toBeNull();
    expect(w.lines.at(-1).result).toMatch(/dropped/);
  });

  it("stops every live wake of an exception, not only its last (RISA-2201)", () => {
    let { w, f } = asked();
    w = structuredClone(w);
    w.exceptions.at(-1).wakes = ["w0", "w1"];
    w.slices[0].reviewAgent = null;
    const s = only(w, f);
    expect(s).toMatchObject({ kind: "stop", ids: ["w0", "w1"] });
  });

  it("refuses a resolve once asked", () => {
    const { w } = asked();
    expect(() => apply(w, { kind: "resolve", exception: "e9", by: "pass" })).toThrow();
  });
});

describe("stalled, once per watch action", () => {
  it("a stalled a wake resolved is not raised again for the same action and start, and is for a later one", () => {
    let w = wave([1]);
    const nudge = facts({
      slices: { 1: { session: { live: true, started: at(0) }, watch: { action: "nudge", since: at(4) } } },
    });
    w = apply(w, only(w, nudge));
    w = apply(w, { kind: "wake", exception: "e1", slice: 1 }, { agent: "w1" });
    w = apply(w, { kind: "resolve", exception: "e1", by: "pass" });
    expect(nextSteps(w, nudge)).toEqual([]);
    const restart = facts({
      slices: { 1: { session: { live: true, started: at(0) }, watch: { action: "restart", since: at(9) } } },
    });
    expect(only(w, restart)).toMatchObject({ kind: "raise", case: "stalled" });
  });

  it("an ended session marked rotating five minutes ago is left, twenty minutes ago is restarted", () => {
    const rotating = (/** @type {number} */ m) =>
      facts({
        now: T0 + 30 * MIN,
        slices: { 1: { session: { live: false, started: at(0), rotating: at(30 - m) } } },
      });
    expect(nextSteps(wave([1]), rotating(5))).toEqual([]);
    expect(only(wave([1]), rotating(20))).toMatchObject({ kind: "restart", slice: 1, dead: true });
  });
});

describe("the stuck rule", () => {
  it("raises only with no session live, no job live, no ask open and no slice limited", () => {
    const quiet = facts({ now: T0 + STUCK_MS, slices: { 1: rotatingNow(T0 + STUCK_MS) } });
    expect(only(wave([1]), quiet)).toMatchObject({ kind: "raise", case: "unrecognised" });
    expect(
      nextSteps(wave([1]), { ...quiet, slices: { 1: { session: { live: true, started: at(0) } } } }),
    ).toEqual([]);
    const withJob = wave([1]);
    withJob.jobs["check:1"] = { id: "j1" };
    expect(nextSteps(withJob, { ...quiet, jobs: { j1: { state: "live" } } })).toEqual([]);
    expect(nextSteps(wave([1]), { ...quiet, asks: { a1: { open: true } } })).toEqual([]);
    const limited = wave([1]);
    limited.slices[0].limited = true;
    expect(nextSteps(limited, { ...quiet, slices: { 1: { limitMark: true } } })).toEqual([]);
  });
});

describe("jobs given again", () => {
  it("a job step ended with exit 75 three times is given again each time, never unrecognised", () => {
    let w = wave([1]);
    let f = facts({ slices: { 1: ready("a1", { check: null }) } });
    w = apply(w, only(w, f), { job: "j0" });
    for (const i of [0, 1, 2]) {
      f = { ...f, jobs: { ...f.jobs, [`j${i}`]: { state: "ended", exit: 75 } } };
      const s = only(w, f);
      expect(s).toMatchObject({ kind: "check", again: true });
      w = apply(w, s, { job: `j${i + 1}` });
    }
    expect(w.jobs["check:1"].lost).toBe(0);
  });

  it("a lost after-land job is given once more, then unrecognised; a lost hand-back once more, then force-back", () => {
    let { w, f } = landing(true);
    w = structuredClone(w);
    w.landing.pr = true;
    w.landing.landed = true;
    w = apply(w, only(w, f), { job: "a1" });
    f = { ...f, jobs: { a1: { state: "lost" } } };
    const again = only(w, f);
    expect(again).toMatchObject({ kind: "after-land", lost: true });
    w = apply(w, again, { job: "a2" });
    expect(only(w, { ...f, jobs: { a2: { state: "lost" } } })).toMatchObject({
      kind: "raise",
      case: "unrecognised",
    });

    let b = apply(wave([1]), { kind: "hand-back", record: true, ask: "the user asked", by: "user" });
    const bf = facts();
    b = apply(b, only(b, bf), { job: "h1" });
    const h2 = only(b, { ...bf, jobs: { h1: { state: "lost" } } });
    expect(h2).toMatchObject({ kind: "hand-back", lost: true });
    b = apply(b, h2, { job: "h2" });
    const force = only(b, { ...bf, jobs: { h2: { state: "lost" } } });
    expect(force.kind).toBe("force-back");
    expect(apply(b, force).state).toBe("back");
  });
});

describe("hand-offs and restarts", () => {
  it("a slice sent back keeps nothing of its old hand-off; a newer one is taken from the check", () => {
    let w = apply(wave([1]), {
      kind: "raise",
      case: "red-check",
      slice: 1,
      evidence: { exit: 1, head: "a1" },
    });
    w = apply(w, { kind: "resolve", exception: "e1", by: "send-back", reason: "knead longer" }, {}, 12);
    expect(w.slices[0].reason).toBe("knead longer");
    const old = facts({ slices: { 1: ready("a1") } });
    expect(nextSteps(w, old)).toEqual([]);
    const fresh = facts({
      slices: { 1: ready("a2", { handoff: { final: true, head: "a2", at: at(15) }, check: null }) },
    });
    expect(only(w, fresh)).toMatchObject({ kind: "check", slice: 1, head: "a2" });
  });

  it("a final hand-off older than the slice's session start gives nothing", () => {
    const f = facts({ slices: { 1: ready("a1", { session: { live: true, started: at(8) } }) } });
    expect(nextSteps(wave([1]), f)).toEqual([]);
  });
});

describe("nextSteps after applyResult", () => {
  /** A result fit for STEP. */
  const resultOf = (/** @type {any} */ s, /** @type {number} */ i) =>
    s.record
      ? {}
      : JOB_KINDS.includes(s.kind)
        ? { job: `j${i}` }
        : s.kind === "merge"
          ? { id: `g${i}`, sha: `m${i}` }
          : s.kind === "wake" || s.kind === "review"
            ? { agent: `x${i}` }
            : {};
  it.each([
    ["two ready slices", wave([1, 2]), facts({ slices: { 1: ready("a1"), 2: ready("b2") } })],
    [
      "checks to run",
      wave([1, 2]),
      facts({ slices: { 1: ready("a1", { check: null }), 2: ready("b2", { check: null }) } }),
    ],
    ["reviews to run", wave([1]), facts({ codexOut: true, slices: { 1: ready("a1") } })],
    [
      "a stall and a judgment path",
      wave([1, 2]),
      facts({
        judgment: ["db"],
        slices: {
          1: { watch: { action: "skeptic", since: at(2) } },
          2: ready("b2", { files: ["db/x.sql"] }),
        },
      }),
    ],
    ["the landing", landing().w, landing().f],
  ])("%s: none of the steps is given again", (_name, w0, f) => {
    const steps = nextSteps(w0, f);
    expect(steps.length).toBeGreaterThan(0);
    let w = w0;
    steps.forEach((s, i) => (w = apply(w, s, resultOf(s, i))));
    const again = nextSteps(w, f);
    for (const s of steps) expect(again).not.toContainEqual(s);
  });
});

describe("judgmentHits and writeStatusRows", () => {
  it("a path equal to a prefix or below it hits; a sibling with the same start doesn't", () => {
    expect(judgmentHits(["db", "db/a.sql", "dbx/b.sql", "web/c.ts"], ["db/"])).toEqual(["db", "db/a.sql"]);
  });

  it("writes only the wave's rows", () => {
    const plan = [
      "# Plan: crust",
      "",
      "## Status",
      "",
      "**From the user:** keep the rye.",
      "",
      "| Slice | Wave | State   | Merge into `prd/crust` |",
      "| ----- | ---- | ------- | ---------------------- |",
      "| 1     | 1    | started | —                      |",
      "| 2     | 1    | started | —                      |",
      "| 3     | 2    | —       | —                      |",
      "",
      "## Slice 1: crisp edges",
      "",
      "| 1 | not | a | status |",
    ].join("\n");
    let w = wave([1, 2]);
    w = apply(w, { kind: "merge", slice: 1, head: "a1" }, { id: "g1", sha: "0123456789ab" });
    w = structuredClone(w);
    w.slices[1].state = "dropped";
    const out = writeStatusRows(plan, w).split("\n");
    const before = plan.split("\n");
    const changedRows = out.map((l, i) => (l === before[i] ? null : i)).filter((i) => i !== null);
    expect(changedRows).toEqual([8, 9]);
    expect(out[8]).toMatch(/^\| 1 +\| 1 +\| merged +\| `0123456` +\|$/);
    expect(out[9]).toMatch(/\| dropped \|/);
  });
});

describe("paths.judgment in the config", () => {
  const fixture = () => JSON.parse(readFileSync(join(HERE, "..", "fixture-project", CONFIG_NAME), "utf8"));
  it("a list passes, a string is refused", () => {
    const list = fixture();
    list.paths.judgment = ["db/migrations", "loops/land.sh"];
    expect(configProblems(list)).toEqual([]);
    const text = fixture();
    text.paths.judgment = "db/migrations";
    expect(configProblems(text).join("\n")).toContain("paths.judgment: must be a list");
  });
});

describe("the record on the hub", () => {
  it(
    "round-trips through a hub, a request is read under another machine's name, and a dead hub throws HubDown",
    async () => {
      const hub = await freshHub(join(testTempDir("lander-hub-"), "hub"));
      onTestFinished(() => hub.drop());
      const opts = (/** @type {string} */ machine, url = hub.url) => ({
        env: { ...process.env, RISA_HUB_URL: url, RISA_MACHINE_CONFIG: "", RISA_MACHINE_NAME: machine },
        dir: testTempDir("lander-cache-"),
        log: () => {},
      });
      const w = wave([1]);
      writeWave(w, opts("oven-a"));
      expect(readWave("bakery", "crust", opts("oven-a"))).toEqual(w);
      expect(readWave("bakery", "rye", opts("oven-a"))).toBeNull();
      askBack({
        project: "bakery",
        topic: "crust",
        wave: 1,
        startedAt: w.startedAt,
        why: "the user asked",
        by: "oven-b",
        ...opts("oven-b"),
      });
      expect(readBack("bakery", "crust", opts("oven-a"))).toMatchObject({
        wave: 1,
        startedAt: w.startedAt,
        why: "the user asked",
      });
      expect(listWaves("bakery", opts("oven-a"))).toEqual([w]);
      expect(() =>
        readWave("bakery", "crust", opts("oven-a", "postgres://fleet:secret@127.0.0.1:1/fleet")),
      ).toThrow(HubDown);
    },
    scaledWait(60_000),
  );

  it("ownWave throws for another machine's name", () => {
    expect(ownWave(wave([1]), "oven-a").topic).toBe("crust");
    expect(() => ownWave(wave([1]), "oven-b")).toThrow(OtherMachine);
  });
});

describe("the lock", () => {
  const STORE = join(HERE, "lander-store.ts");
  const lockFile = (/** @type {string} */ dir) => join(dir, "crust.lock");

  it("a second withLock from another process throws LockBusy while the first runs, however old the lock file", () => {
    const dir = testTempDir("lander-lock-");
    const env = { ...process.env, RISA_LANDER_DIR: dir };
    const code = `import { withLock } from ${JSON.stringify(STORE)};
try { withLock("crust", () => {}, { waitMs: 0 }); console.log("took"); } catch (e) { console.log(e.name, e.pid); }`;
    const out = withLock(
      "crust",
      () => {
        const dayBack = new Date(Date.now() - 24 * 60 * MIN);
        utimesSync(lockFile(dir), dayBack, dayBack);
        return runGroup(process.execPath, ["--input-type=module", "-e", code], {
          env,
          encoding: "utf8",
          limit: 30,
        });
      },
      { env },
    );
    expect(String(out.stdout).trim()).toBe(`${LockBusy.name} ${process.pid}`);
    expect(existsSync(lockFile(dir))).toBe(false);
  });

  it("takes a lock whose pid is dead, or whose live pid started after the lock; and is gone after fn throws", () => {
    const dir = testTempDir("lander-lock-");
    const env = { RISA_LANDER_DIR: dir };
    writeFileSync(lockFile(dir), JSON.stringify({ pid: 999999, startedAt: new Date().toISOString() }));
    expect(withLock("crust", () => "baked", { env })).toBe("baked");
    writeFileSync(
      lockFile(dir),
      JSON.stringify({ pid: process.ppid, startedAt: "2000-01-01T00:00:00.000Z" }),
    );
    expect(withLock("crust", () => "reused", { env })).toBe("reused");
    expect(() =>
      withLock(
        "crust",
        () => {
          throw new Error("burnt");
        },
        { env },
      ),
    ).toThrow("burnt");
    expect(existsSync(lockFile(dir))).toBe(false);
  });
});

describe("the markers", () => {
  it("are written, listed and cleared; a machine with no folder lists none and makes none", () => {
    const dir = join(testTempDir("lander-markers-"), "lander");
    const env = { RISA_LANDER_DIR: dir };
    expect(listMarkers({ env })).toEqual([]);
    expect(existsSync(dir)).toBe(false);
    writeMarker("crust", { wave: 2, startedAt: at(0) }, { env });
    writeMarker("rye", { wave: 1, startedAt: at(1) }, { env });
    expect(listMarkers({ env }).map((m) => [m.topic, m.wave])).toEqual([
      ["crust", 2],
      ["rye", 1],
    ]);
    clearMarker("crust", { env });
    expect(readMarker("crust", { env })).toBeNull();
    expect(listMarkers({ env })).toHaveLength(1);
  });

  it("written from a linked worktree, it is the main checkout's file, read back from there", () => {
    const main = realpathSync(testTempDir("lander-repo-"));
    const git = (/** @type {string} */ cwd, /** @type {string[]} */ args) => {
      const r = runGroup(
        "git",
        [
          "-c",
          "user.name=Pat Baker",
          "-c",
          "user.email=pat@bakery.test",
          "-c",
          "commit.gpgsign=false",
          ...args,
        ],
        { cwd, encoding: "utf8", limit: 30 },
      );
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    };
    git(main, ["init", "-q", "-b", "main"]);
    git(main, ["commit", "-q", "--allow-empty", "-m", "first loaf"]);
    const wt = join(main, "wt");
    git(main, ["worktree", "add", "-q", wt, "-b", "slice/crust/1"]);
    writeMarker("crust", { wave: 1, startedAt: at(0) }, { env: {}, cwd: wt });
    expect(existsSync(join(main, ".loops", ".lander", "crust.json"))).toBe(true);
    expect(readMarker("crust", { env: {}, cwd: main })).toMatchObject({ wave: 1, startedAt: at(0) });
  });
});

describe("the context map", () => {
  it("passes its check with the three modules in the tree", () => {
    const r = runGroup(process.execPath, [join(HERE, "..", "context-map.ts"), "--check"], {
      cwd: join(HERE, "..", ".."),
      encoding: "utf8",
      limit: 60,
    });
    expect(r.status, String(r.stdout) + String(r.stderr)).toBe(0);
  });
});

describe("Codex's fixes to wave 1", () => {
  it("a failed check raises with the head it ran on, not a newer hand-off's (RISA-2050)", () => {
    let w = wave([1]);
    const f = facts({ slices: { 1: ready("a1", { check: null }) } });
    w = apply(w, only(w, f), { job: "j1" });
    const newer = ready("a2", { handoff: { final: true, head: "a2", at: at(7) }, check: null });
    for (const exit of [1, 3]) {
      const s = only(w, { ...f, slices: { 1: newer }, jobs: { j1: { state: "ended", exit } } });
      expect(s).toMatchObject({ kind: "raise", evidence: { head: "a1" } });
      const passed = apply(apply(w, s), { kind: "resolve", exception: "e1", by: "pass" });
      expect(passed.slices[0].passed.check).toBe("a1");
    }
  });

  it("after-land failing during a hand-back raises once, drops the request, and isn't retried; asked again, the wave goes back (RISA-2051)", () => {
    let { w, f } = landing(true);
    w = structuredClone(w);
    w.landing.pr = true;
    w.landing.landed = true;
    w = apply(w, { kind: "hand-back", record: true, ask: "the user asked", by: "user" });
    w = apply(w, only(w, f), { job: "a1" });
    f = { ...f, jobs: { a1: { state: "lost" } } };
    w = apply(w, only(w, f), { job: "a2" });
    f = { ...f, jobs: { ...f.jobs, a2: { state: "lost" } } };
    const r = only(w, f);
    expect(r).toMatchObject({ kind: "raise", case: "unrecognised" });
    w = apply(w, r);
    expect(w.backAsked).toBeNull();
    expect(w.lines.at(-1).result).toMatch(/dropped/);
    expect(nextSteps(w, f)).toMatchObject([{ kind: "wake", exception: "e1" }]);
    expect(() => apply(w, { kind: "resolve", exception: "e1", by: "retry" })).not.toThrow();

    const again = apply(w, { kind: "hand-back", record: true, ask: "a ninth wake", by: "lander" });
    const back = only(again, f);
    expect(back).toMatchObject({ kind: "force-back" });
    expect(apply(again, back).state).toBe("back");
  });

  it("a fallback send-back on a merged slice reopens it, and its corrected hand-off is merged again (RISA-2052)", () => {
    let { w, f } = landing(true);
    w = structuredClone(w);
    w.landing.pr = true;
    w.landing.noReview = true;
    w.slices[0].head = "a1";
    const sent = {
      ...f,
      slices: { 1: ready("a1", { review: { head: "a1", verdict: "send-back", at: at(6) } }) },
    };
    w = apply(w, only(w, sent));
    w = apply(w, { kind: "resolve", exception: "e1", by: "send-back", reason: "knead longer" }, {}, 12);
    expect(w.slices[0].state).toBe("working");
    expect(nextSteps(w, sent)).toEqual([]);
    const fresh = { ...f, slices: { 1: ready("a2", { handoff: { final: true, head: "a2", at: at(15) } }) } };
    expect(only(w, fresh)).toMatchObject({ kind: "merge", slice: 1, head: "a2" });
  });

  it("dropping a slice already merged into the topic branch hands the wave back, never lands it (RISA-2070)", () => {
    let w = wave([1, 2]);
    const f = facts({ slices: { 1: ready("a1"), 2: { session: { live: true, started: at(0) } } } });
    w = apply(w, only(w, f), { sha: "m1" });
    expect(w.slices[0]).toMatchObject({ state: "merged", mergeSha: "m1" });
    w = structuredClone(w);
    w.exceptions.push({ id: "e1", case: "send-back", slice: 1, state: "open", wakes: [], tries: 0 });
    w = apply(w, { kind: "resolve", exception: "e1", by: "drop" }, {}, 12);
    expect(w.slices[0].state).toBe("dropped");
    expect(w.backAsked).toMatchObject({ by: "lander" });
    expect(w.backAsked.why).toMatch(/slice 1 was dropped after its merge m1/);
    const steps = nextSteps(w, f);
    expect(kinds(steps)).toEqual(["hand-back"]);
    expect(kinds(steps)).not.toContain("pr");
  });

  it("dropping a slice sent back after its merge hands the wave back too (RISA-2070)", () => {
    let { w, f } = landing(true);
    w = structuredClone(w);
    w.landing.pr = true;
    w.landing.noReview = true;
    w.slices[0].head = "a1";
    const sent = {
      ...f,
      slices: { 1: ready("a1", { review: { head: "a1", verdict: "send-back", at: at(6) } }) },
    };
    w = apply(w, only(w, sent));
    w = apply(w, { kind: "resolve", exception: "e1", by: "send-back", reason: "knead longer" }, {}, 12);
    expect(w.slices[0].state).toBe("working");
    w = structuredClone(w);
    w.exceptions.push({ id: "e2", case: "stalled", slice: 1, state: "open", wakes: [], tries: 0 });
    w = apply(w, { kind: "resolve", exception: "e2", by: "drop" }, {}, 14);
    expect(w.backAsked?.why).toMatch(/after its merge/);
    expect(kinds(nextSteps(w, sent))).toEqual(["hand-back"]);
  });

  it("dropping a slice never merged lets the wave go on without a hand-back", () => {
    let w = wave([1, 2]);
    const f = facts({ slices: { 1: ready("a1"), 2: { session: { live: true, started: at(0) } } } });
    w = structuredClone(apply(w, only(w, f), { sha: "m1" }));
    w.exceptions.push({ id: "e1", case: "stalled", slice: 2, state: "open", wakes: [], tries: 0 });
    w = apply(w, { kind: "resolve", exception: "e1", by: "drop" }, {}, 12);
    expect(w.slices[1].state).toBe("dropped");
    expect(w.backAsked).toBeNull();
  });

  it("a wave whose slices are all dropped asks for a hand-back, then goes back (RISA-2053)", () => {
    let w = structuredClone(wave([1, 2]));
    for (const s of w.slices) s.state = "dropped";
    const f = facts();
    const s = only(w, f);
    expect(s).toMatchObject({ kind: "hand-back", record: true, by: "lander" });
    expect(s.ask).toMatch(/dropped/);
    w = apply(w, s);
    w = apply(w, only(w, f), { job: "h1" });
    w = apply(w, only(w, { ...f, jobs: { h1: { state: "ended", exit: 0 } } }));
    expect(w.state).toBe("back");
  });
});
