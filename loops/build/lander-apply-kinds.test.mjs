// applyResult by step kind (rewrite-lander-19, RISA-5139): what each kind of step does to the wave's
// record, and what a kind no branch names does. Written on the one function before it was cut into
// one per kind, and unedited by the cut. All fictional: a bakery project, topic `crust`.
import { describe, expect, it } from "vitest";
import { KINDS, applyResult, newWave } from "./lander-plan.ts";

const T0 = Date.parse("2026-12-04T09:00:00.000Z");
const NOW = T0 + 600_000;
const AT = new Date(NOW).toISOString();

/** A wave of slices 1 and 2, with MORE laid over it. */
const wave = (more = {}) => ({
  ...newWave({
    project: "bakery",
    topic: "crust",
    wave: 1,
    slices: [
      { n: 1, id: "BAKE-1", title: "loaf 1" },
      { n: 2, id: "BAKE-2", title: "loaf 2" },
    ],
    machine: "oven-a",
    now: T0,
  }),
  ...more,
});

/** The wave after STEP ended with RESULT, and its last line. */
const after = (/** @type {any} */ w, /** @type {any} */ step, /** @type {any} */ result = {}) => {
  const before = structuredClone(w);
  const next = applyResult(w, step, result, NOW);
  // The wave handed in is never changed.
  expect(w).toEqual(before);
  return { w: next, line: next.lines.at(-1), slice: (/** @type {number} */ n) => next.slices[n - 1] };
};

/** An open exception as the record holds one. */
const exception = (more = {}) => ({
  id: "e1",
  case: "red-check",
  slice: 1,
  evidence: null,
  key: null,
  head: "aaa111",
  at: AT,
  state: "open",
  wakes: [],
  tries: 0,
  ask: null,
  by: null,
  ...more,
});

describe("every step", () => {
  it("adds one line with its kind, slice and job, and stamps the wave's last step", () => {
    const { w, line } = after(
      wave(),
      { kind: "check", slice: 1, key: "check:1", head: "aaa111" },
      { job: "j1" },
    );
    expect(w.lines).toHaveLength(1);
    expect(line).toMatchObject({ at: AT, slice: 1, step: "check", job: "j1" });
    expect(w.lastStepAt).toBe(AT);
    expect(after(wave(), { kind: "stop", ids: [] }).line).toMatchObject({ slice: null, job: null });
  });

  it("keeps the newest 200 lines", () => {
    const full = wave({ lines: Array.from({ length: 200 }, (_, i) => ({ step: "old", n: i })) });
    const { w } = after(full, { kind: "stop", ids: ["j9"] });
    expect(w.lines).toHaveLength(200);
    expect([w.lines[0].n, w.lines.at(-1).step]).toEqual([1, "stop"]);
  });

  it("of a kind no branch names throws, naming it, and leaves the wave as it was", () => {
    const w = wave();
    const before = structuredClone(w);
    for (const kind of ["bake", undefined, "tell"])
      expect(() => applyResult(w, { kind: /** @type {any} */ (kind) }, {}, NOW)).toThrow(/no step kind/);
    expect(w).toEqual(before);
  });

  it("has a branch for every kind KINDS names", () => {
    const steps = {
      check: { slice: 1, key: "check:1" },
      restart: { slice: 1 },
      review: { slice: 1 },
      merge: { slice: 1 },
      done: { slice: 1 },
      raise: { case: "stalled" },
      wake: { exception: "e1" },
      pr: { key: "pr" },
      codex: { key: "codex" },
      recheck: { tip: "abc" },
      land: { key: "land" },
      "after-land": { key: "after-land" },
      stop: {},
      "hand-back": { key: "hand-back" },
      "force-back": {},
      resolve: { exception: "e1", by: "pass" },
    };
    const applied = KINDS.filter((k) => {
      try {
        applyResult(
          wave({ exceptions: [exception()] }),
          { kind: k, .../** @type {any} */ (steps)[k] },
          {},
          NOW,
        );
        return true;
      } catch (e) {
        if (/no step kind/.test(String(e))) return false;
        throw e;
      }
    });
    expect(KINDS.filter((k) => !applied.includes(k))).toEqual(KINDS.filter((k) => !(k in steps)));
  });
});

describe("a slice's steps", () => {
  it("check: a start records its job, with its head, slice and lost count; an end records the pass", () => {
    const step = { kind: "check", slice: 1, key: "check:1", head: "aaa111" };
    const started = after(wave(), step, { job: "j1" });
    expect(started.w.jobs["check:1"]).toEqual({ id: "j1", lost: 0, head: "aaa111", slice: 1 });
    const again = after(started.w, { ...step, lost: true }, { job: "j2" });
    expect(again.w.jobs["check:1"]).toEqual({ id: "j2", lost: 1, head: "aaa111", slice: 1 });
    const ended = after(again.w, { ...step, ended: { exit: 0 } });
    expect(ended.w.jobs).toEqual({});
    expect(ended.slice(1).passed).toEqual({ check: "aaa111" });
  });

  it("restart: limited waits, a drain's end isn't counted dead, else its passes go and the time is kept", () => {
    const limited = after(wave(), { kind: "restart", slice: 1, limited: true });
    expect(limited.slice(1)).toMatchObject({ limited: true, restartAt: null });
    const w = wave();
    w.slices[0] = { ...w.slices[0], deadRestartAt: "x", passed: { check: "aaa111" }, limited: true };
    expect(after(w, { kind: "restart", slice: 1, drained: true }).slice(1)).toMatchObject({
      deadRestartAt: null,
      passed: { check: "aaa111" },
      limited: true,
    });
    expect(after(w, { kind: "restart", slice: 1 }).slice(1)).toMatchObject({
      limited: false,
      limitedRestarted: true,
      restartAt: AT,
      deadRestartAt: "x",
      passed: {},
    });
    expect(after(w, { kind: "restart", slice: 1, dead: true }).slice(1).deadRestartAt).toBe(AT);
    expect(after(wave(), { kind: "restart", slice: 2 }).slice(2).limitedRestarted).toBe(false);
  });

  it("review: the agent and its head are kept; an ended one counts, a new head starts the count again", () => {
    const first = after(wave(), { kind: "review", slice: 1, head: "aaa111" }, { agent: "r1" });
    expect(first.slice(1)).toMatchObject({ reviewAgent: { id: "r1", head: "aaa111" }, reviewEnds: 0 });
    const ended = after(first.w, { kind: "review", slice: 1, head: "aaa111", ended: true }, { agent: "r2" });
    expect(ended.slice(1)).toMatchObject({ reviewAgent: { id: "r2", head: "aaa111" }, reviewEnds: 1 });
    const moved = after(ended.w, { kind: "review", slice: 1, head: "bbb222" }, { agent: "r3" });
    expect(moved.slice(1)).toMatchObject({ reviewAgent: { id: "r3", head: "bbb222" }, reviewEnds: 0 });
    expect(
      after(ended.w, { kind: "review", slice: 1, head: "aaa111" }, { agent: "r4" }).slice(1).reviewEnds,
    ).toBe(1);
  });

  it("merge: begun and aborted change no slice; a conflict opens an exception; else the slice is merged", () => {
    const step = { kind: "merge", slice: 1, head: "aaa111" };
    const begun = after(wave(), step, { begun: "m1" });
    expect([begun.line.merge, begun.slice(1).state, begun.w.exceptions]).toEqual(["m1", "working", []]);
    const aborted = after(wave(), { ...step, id: "m1", abort: true });
    expect([aborted.line.merge, aborted.slice(1).state]).toEqual(["m1", "working"]);
    expect(after(wave(), step, { id: "m1", aborted: true }).slice(1).state).toBe("working");
    const conflict = after(wave(), step, { id: "m1", conflict: ["oven.ts"] });
    expect(conflict.slice(1).state).toBe("working");
    expect(conflict.w.exceptions).toEqual([
      exception({ case: "conflict", evidence: { files: ["oven.ts"] } }),
    ]);
    expect(conflict.w.nextException).toBe(2);
    const merged = after(wave(), step, { id: "m1", sha: "fff999" });
    expect(merged.slice(1)).toMatchObject({ state: "merged", head: "aaa111", mergeSha: "fff999" });
    expect(merged.line.merge).toBe("m1");
  });

  it("done: the slice is done", () => {
    const done = after(wave(), { kind: "done", slice: 2 });
    expect([done.slice(1).state, done.slice(2).state]).toEqual(["working", "done"]);
  });
});

describe("an exception's steps", () => {
  it("raise: opens the exception, drops the job it names, and a held one is marked", () => {
    const w = wave({ jobs: { "check:1": { id: "j1", lost: 0 }, pr: { id: "j2", lost: 0 } } });
    const step = {
      kind: "raise",
      case: "red-check",
      slice: 1,
      evidence: { digest: "burnt" },
      key: "check@aaa111",
      head: "aaa111",
      jobKey: "check:1",
    };
    const raised = after(w, step);
    expect(raised.w.jobs).toEqual({ pr: { id: "j2", lost: 0 } });
    expect(raised.w.exceptions).toEqual([exception({ evidence: { digest: "burnt" }, key: "check@aaa111" })]);
    const held = after(wave(), { kind: "raise", case: "stalled", slice: null, held: true });
    expect(held.w.exceptions[0]).toMatchObject({
      case: "stalled",
      slice: null,
      key: null,
      head: null,
      held: true,
    });
    expect("held" in raised.w.exceptions[0]).toBe(false);
  });

  it("raise: one after a landing drops a hand-back that was asked for; any other keeps it", () => {
    const asked = wave({ backAsked: { why: "stale", by: "user", at: AT } });
    expect(
      after(asked, { kind: "raise", case: "unrecognised", key: "after-land@back" }).w.backAsked,
    ).toBeNull();
    expect(after(asked, { kind: "raise", case: "unrecognised", key: "pr" }).w.backAsked).toEqual(
      asked.backAsked,
    );
  });

  it("wake: the agent joins the exception's wakes and both counts rise; an answered ask starts its tries again", () => {
    const w = wave({ exceptions: [exception({ wakes: ["w1"], tries: 2, ask: "a7" })], wakes: 4 });
    const woken = after(w, { kind: "wake", exception: "e1" }, { agent: "w2" });
    expect(woken.w.exceptions[0]).toMatchObject({ wakes: ["w1", "w2"], tries: 3, ask: "a7" });
    expect(woken.w.wakes).toBe(5);
    const answered = after(w, { kind: "wake", exception: "e1", answered: true }, { agent: "w2" });
    expect(answered.w.exceptions[0]).toMatchObject({ wakes: ["w1", "w2"], tries: 1, ask: null });
  });

  it("resolve: closes the exception by the wake's way", () => {
    const w = wave({ exceptions: [exception()] });
    const passed = after(w, { kind: "resolve", exception: "e1", by: "pass" });
    expect(passed.w.exceptions[0]).toMatchObject({ state: "closed", by: "pass", closedAt: AT });
    expect(passed.slice(1).passed).toEqual({ check: "aaa111" });
    const asked = after(w, { kind: "resolve", exception: "e1", by: "ask", ask: "a9" });
    expect(asked.w.exceptions[0]).toMatchObject({ state: "open", ask: "a9" });
    expect(() => applyResult(w, { kind: "resolve", exception: "e1", by: "knead" }, {}, NOW)).toThrow();
    expect(() => applyResult(w, { kind: "resolve", exception: "e2", by: "pass" }, {}, NOW)).toThrow();
  });
});

describe("the landing's steps", () => {
  it("pr: a start makes the wave landing; an end keeps the PR; a push's end asks Codex again", () => {
    const started = after(wave(), { kind: "pr", key: "pr" }, { job: "j1" });
    expect([started.w.state, started.w.jobs.pr]).toEqual(["landing", { id: "j1", lost: 0 }]);
    const ended = after(started.w, { kind: "pr", key: "pr", ended: { exit: 0 } }, { pr: 41 });
    expect([ended.w.jobs, ended.w.landing.pr]).toEqual([{}, 41]);
    expect(after(started.w, { kind: "pr", key: "pr", ended: { exit: 0 } }).w.landing.pr).toBe(true);

    const w = wave({ jobs: { pr: { id: "j1", lost: 0 } } });
    w.landing = { ...w.landing, pr: 41, codex: "clean", codexRuns: 2, pushCheck: true };
    const pushed = after(w, { kind: "pr", key: "pr", push: true, ended: { exit: 0 } });
    expect(pushed.w.jobs).toEqual({});
    expect(pushed.w.landing).toMatchObject({ pr: 41, codex: null, codexRuns: 0, pushCheck: false });
    w.landing.codex = "pass";
    expect(after(w, { kind: "pr", key: "pr", push: true, ended: { exit: 0 } }).w.landing.codex).toBe("pass");
    w.landing.codex = "clean";
    const level = after(w, { kind: "pr", key: "pr", push: true, level: true });
    expect(level.w.landing).toMatchObject({ codex: "clean", codexRuns: 2, pushCheck: false });
    const pushing = after(wave(), { kind: "pr", key: "pr", push: true }, { job: "j3" });
    expect([pushing.w.state, pushing.w.jobs.pr.id]).toEqual(["landing", "j3"]);
  });

  it("codex: a start counts a run; an end is clean, or no review when it is off", () => {
    const started = after(wave(), { kind: "codex", key: "codex", head: "aaa111" }, { job: "j1" });
    expect(started.w.jobs.codex).toEqual({ id: "j1", lost: 0, head: "aaa111" });
    expect(started.w.landing.codexRuns).toBe(1);
    const clean = after(started.w, { kind: "codex", key: "codex", ended: { exit: 0 } });
    expect(clean.w.jobs).toEqual({});
    expect(clean.w.landing).toMatchObject({ codex: "clean", noReview: false });
    const off = after(started.w, { kind: "codex", key: "codex", ended: { exit: 4, off: true } });
    expect(off.w.landing).toMatchObject({ codex: null, noReview: true });
  });

  it("recheck: Codex is asked again for the tip, its job and counts gone", () => {
    const w = wave({ jobs: { codex: { id: "j1", lost: 0 } } });
    w.landing = { ...w.landing, codex: "clean", codexRuns: 3, noReview: true };
    const again = after(w, { kind: "recheck", tip: "ccc333" });
    expect(again.w.jobs).toEqual({});
    expect(again.w.landing).toMatchObject({
      codexRecheck: "ccc333",
      noReview: false,
      codex: null,
      codexRuns: 0,
    });
  });

  it("land: a start records its job; one after a refusal counts it, a busy one apart; an end is landed", () => {
    const started = after(wave(), { kind: "land", key: "land" }, { job: "j1" });
    expect(started.w.jobs.land).toEqual({ id: "j1", lost: 0 });
    expect(started.w.landing).toMatchObject({ refusals: 0, busyRuns: 0 });
    const refusal = { cause: "drift", exit: 1, why: "the trunk moved" };
    const again = after(started.w, { kind: "land", key: "land", refusal }, { job: "j2" });
    expect([again.w.jobs.land.id, again.w.landing.refusals, again.w.landing.busyRuns]).toEqual(["j2", 1, 0]);
    const busy = after(
      started.w,
      { kind: "land", key: "land", refusal: { ...refusal, exit: 75 }, busy: true },
      { job: "j3" },
    );
    expect([busy.w.jobs.land.id, busy.w.landing.refusals, busy.w.landing.busyRuns]).toEqual(["j3", 0, 1]);
    const landed = after(started.w, { kind: "land", key: "land", ended: { exit: 0 } }, { sha: "fff999" });
    expect([landed.w.jobs, landed.w.landing.landed, landed.w.state]).toEqual([{}, "fff999", "running"]);
    expect(after(started.w, { kind: "land", key: "land", ended: { exit: 0 } }).w.landing.landed).toBe(true);
  });

  it("after-land: its end makes the wave landed, closes what is open and drops a hand-back asked for", () => {
    const started = after(wave(), { kind: "after-land", key: "after-land" }, { job: "j1" });
    expect([started.w.state, started.w.jobs["after-land"].id]).toEqual(["running", "j1"]);
    const w = wave({
      jobs: { "after-land": { id: "j1", lost: 0 } },
      exceptions: [exception(), exception({ id: "e2", state: "closed", by: "pass", closedAt: "then" })],
      backAsked: { why: "stale", by: "user", at: AT },
    });
    const ended = after(w, { kind: "after-land", key: "after-land", ended: { exit: 0 } });
    expect([ended.w.state, ended.w.jobs, ended.w.backAsked]).toEqual(["landed", {}, null]);
    expect(ended.w.exceptions.map((/** @type {any} */ e) => [e.state, e.by, e.closedAt])).toEqual([
      ["closed", "wave-ended", AT],
      ["closed", "pass", "then"],
    ]);
  });

  it("stop: the ids join the stopped", () => {
    const stopped = after(wave({ stopped: ["j1"] }), { kind: "stop", ids: ["j2", "j3"] });
    expect(stopped.w.stopped).toEqual(["j1", "j2", "j3"]);
    expect(after(wave({ stopped: ["j1"] }), { kind: "stop" }).w.stopped).toEqual(["j1"]);
  });
});

describe("a hand-back's steps", () => {
  it("hand-back: an ask is kept, the first one; a start records its job; its end makes the wave back", () => {
    const asked = after(wave(), { kind: "hand-back", ask: "stale", by: "user" });
    expect([asked.w.backAsked, asked.w.state]).toEqual([{ why: "stale", by: "user", at: AT }, "running"]);
    const second = after(asked.w, { kind: "hand-back", ask: "again" });
    expect(second.w.backAsked).toEqual(asked.w.backAsked);
    expect(after(wave(), { kind: "hand-back", ask: "stale" }).w.backAsked.by).toBeNull();
    const started = after(asked.w, { kind: "hand-back", key: "hand-back" }, { job: "j1" });
    expect([started.w.jobs["hand-back"].id, started.w.state]).toEqual(["j1", "running"]);
    const w = { ...started.w, exceptions: [exception()] };
    const ended = after(w, { kind: "hand-back", key: "hand-back", ended: { exit: 0 } });
    expect([ended.w.state, ended.w.jobs, ended.w.backAsked]).toEqual(["back", {}, null]);
    expect(ended.w.exceptions[0]).toMatchObject({ state: "closed", by: "wave-ended" });
  });

  it("force-back: the wave is back with no job's end, what is open closed", () => {
    const w = wave({
      jobs: { "hand-back": { id: "j1", lost: 2 }, pr: { id: "j2", lost: 0 } },
      exceptions: [exception()],
      backAsked: { why: "stale", by: "user", at: AT },
    });
    const forced = after(w, { kind: "force-back" });
    expect([forced.w.state, forced.w.jobs, forced.w.backAsked]).toEqual([
      "back",
      { pr: { id: "j2", lost: 0 } },
      null,
    ]);
    expect(forced.w.exceptions[0]).toMatchObject({ state: "closed", by: "wave-ended", closedAt: AT });
  });
});
