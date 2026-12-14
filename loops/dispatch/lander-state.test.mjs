// The lander's state (fix-lander slice 3): `digest` and `digestJson` of a wave record, and
// `risa lander state` (commands.state) on an in-memory hub with fake git, jobs and `risa`
// commands. All fictional: a bakery project, topic `crust`.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { EXCEPTIONS } from "./lander-exceptions.ts";
import { applyResult, closeEntry, newWave } from "./lander-plan.ts";
import { commands, digest, digestJson, endings, fromUserLines } from "./lander-state.ts";
import { readWave, writeWave } from "./lander-store.ts";
import * as wakeSeam from "./lander-wake.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const T0 = Date.parse("2026-12-04T09:00:00.000Z");
const iso = (/** @type {number} */ t) => new Date(t).toISOString();

const PLAN = [
  "# Plan: crust",
  "",
  "## Status",
  "",
  '**From the user:** 2026-12-01: "Keep the rye crust; no seeds."',
  '- 2026-12-02: "Bake slice 2 before slice 3."',
  "",
  "**Landing mode:** run everything through.",
  "",
  "| Slice | Wave | State | Merge into `prd/crust` |",
  "| ----- | ---- | ----- | ---------------------- |",
  "",
  "## Slice 1: crisp edges",
].join("\n");
const FROM_USER = [
  '**From the user:** 2026-12-01: "Keep the rye crust; no seeds."',
  '- 2026-12-02: "Bake slice 2 before slice 3."',
];

/** One exception record of CASE on SLICE, open unless CLOSED. */
function ex(
  /** @type {number} */ i,
  /** @type {string} */ name,
  /** @type {number | null} */ slice,
  /** @type {any} */ evidence,
  /** @type {Record<string, any>} */ more = {},
) {
  return {
    id: `e${i}`,
    case: name,
    slice,
    evidence,
    key: null,
    head: null,
    at: iso(T0 + i * 1000),
    state: "open",
    wakes: [],
    tries: 0,
    ask: null,
    by: null,
    ...more,
  };
}

/** A wave with one slice in each state and one open exception of each kind. */
function fullWave(machine = "oven-a") {
  const w = newWave({
    project: "bakery",
    topic: "crust",
    wave: 3,
    slices: [1, 2, 3, 4, 5].map((n) => ({ n, id: `BAKE-${n}`, title: `loaf ${n}` })),
    machine,
    now: T0,
  });
  w.slices[1].state = "merged";
  w.slices[1].head = "b2b2b2b2b2";
  w.slices[1].mergeSha = "m2m2m2m2m2";
  w.slices[2].state = "done";
  w.slices[2].head = "c3c3c3c3c3";
  w.slices[2].mergeSha = "m3m3m3m3m3";
  w.slices[3].state = "dropped";
  w.lines.push({
    at: iso(T0),
    step: "verdict",
    slice: 3,
    head: "c3c3c3c3c3",
    verdict: "pass",
    why: "does what BAKE-3 asks",
  });
  w.slices[4].limited = true;
  w.exceptions = [
    ex(1, "red-check", 1, { exit: 1, head: "a1a1a1a1a1" }),
    ex(2, "red-check", 5, { exit: 2, head: "e5e5e5e5e5" }),
    ex(3, "stalled", 1, "the watch: restart"),
    ex(4, "send-back", 1, { head: "a1a1a1a1a1", findings: "the crumb test is missing" }),
    ex(5, "conflict", 1, { files: ["oven/temp.mjs", "oven/timer.mjs"] }),
    ex(6, "judgment-path", 1, { paths: ["db/flour.sql"], head: "a1a1a1a1a1" }),
    ex(7, "review-finding", null, { why: "the timer never stops" }),
    ex(8, "land-refused", null, { cause: "red-ci", exit: 1, why: "land: CI failed on the proof step" }),
    ex(9, "unrecognised", null, "risa pr ended with exit 9", { ask: "a41" }),
  ];
  w.nextException = 10;
  return w;
}

const FACTS = {
  digests: {
    1: [
      "unit failed (exit 1)",
      "loops/oven.test.mjs: the crust browns",
      "  expected 'brown' to be 'golden'",
      "full log: /tmp/x/.loops/.check-last.log",
    ],
  },
  asks: { a41: { open: false, answer: "Proof it once more" } },
};

describe("digest", () => {
  it("names every slice, every open exception's evidence and the five endings, under 61 lines", () => {
    const wave = fullWave();
    expect(new Set(wave.exceptions.map((e) => e.case))).toEqual(new Set(Object.keys(EXCEPTIONS)));
    const lines = digest(wave, FACTS, { fromUser: FROM_USER });
    expect(lines.length).toBeLessThan(61);
    const out = lines.join("\n");
    for (const n of [1, 2, 3, 4, 5]) expect(out).toMatch(new RegExp(`^slice ${n} BAKE-${n}`, "m"));
    for (const bit of [
      "expected 'brown' to be 'golden'",
      "oven/temp.mjs",
      "the crumb test is missing",
      "db/flour.sql",
      "the timer never stops",
      "red-ci",
      "land: CI failed on the proof step",
      "Proof it once more",
      "the watch: restart",
      "risa pr ended with exit 9",
    ])
      expect(out).toContain(bit);
    for (const e of endings("crust")) expect(out).toContain(e);
    expect(out).toContain("m3m3m3m");
    expect(out).toMatch(/^slice 3 .*review pass at c3c3c3c \(does what BAKE-3 asks\)/m);
  });

  it("keeps every open exception and stays under 61 lines with 30 closed ones", () => {
    const wave = fullWave();
    for (let i = 0; i < 30; i++)
      wave.exceptions.push(
        ex(100 + i, "stalled", 2, `old stall ${i}`, { state: "closed", by: "retry", closedAt: iso(T0) }),
      );
    const lines = digest(wave, FACTS, { fromUser: FROM_USER });
    expect(lines.length).toBeLessThan(61);
    const out = lines.join("\n");
    for (let i = 1; i <= 9; i++) expect(out).toMatch(new RegExp(`^ {2}e${i} `, "m"));
    // Over the budget the oldest closed ones go first: the newest is kept.
    expect(out).toContain("e129 ");
    expect(out).not.toContain("e100 ");
  });
});

describe("a back wave's digest", () => {
  it("shows a slice stored working as handed back with nothing open; a live wave's as working (RISA-2373)", () => {
    const live = newWave({
      project: "bakery",
      topic: "crust",
      wave: 1,
      slices: [{ n: 1, id: "BAKE-1", title: "loaf 1" }],
      machine: "oven-a",
      now: T0,
    });
    const back = { ...live, state: "back" };
    expect(digestJson(back).slices[0].state).toBe("handed back");
    expect(digestJson(back).open).toEqual([]);
    expect(digest(back).join("\n")).toMatch(/^slice 1 BAKE-1 "loaf 1": handed back,/m);
    expect(back.slices[0].state).toBe("working");
    expect(digestJson(live).slices[0].state).toBe("working");
  });
});

describe("fromUserLines", () => {
  it("gives the plan's _From the user_ lines word for word, and none with no _Status_", () => {
    expect(fromUserLines(PLAN)).toEqual(FROM_USER);
    expect(fromUserLines("# Plan\n\n## Slice 1\n")).toEqual([]);
  });
});

// ---- the command ---------------------------------------------------------------------

/** The hub's records.put and records.list, in memory. */
function memoryHub() {
  const rows = new Map();
  return (/** @type {string} */ op, /** @type {any} */ a) => {
    if (op === "records.put") {
      rows.set(`${a.kind}\0${a.key}`, { key: a.key, kind: a.kind, record: JSON.stringify(a.record) });
      return { written: true };
    }
    if (op === "records.list")
      return [...rows.values()]
        .filter((r) => r.kind === a.kind)
        .map((r) => ({ key: r.key, record: JSON.parse(r.record) }));
    throw new Error(`no hub op ${op}`);
  };
}

/**
 * A bakery main checkout with the topic's plan, a loops folder holding the dispatcher's lock
 * and state (DISPATCH: its .dispatch.json; LOCKPID: the lock's pid), and fake effects that
 * record every git and job call. MACHINE: this machine's name.
 */
function fixture(/** @type {{ machine?: string, dispatch?: any, lockPid?: number | null }} */ o = {}) {
  const root = testTempDir("lander-state-");
  const main = join(root, "bakery");
  const topicDir = join(main, ".loops", "crust");
  mkdirSync(join(topicDir, "plans"), { recursive: true });
  writeFileSync(join(topicDir, "plans", "crust-plan.md"), PLAN);
  const loops = join(root, "loops");
  mkdirSync(loops);
  const now = T0 + 60_000;
  if (o.lockPid !== null) writeFileSync(join(loops, ".dispatch.lock"), `${o.lockPid ?? process.pid}\n`);
  writeFileSync(join(loops, ".dispatch.json"), JSON.stringify(o.dispatch ?? { lastTickAt: now }));
  const env = {
    ...process.env,
    RISA_HUB_URL: "",
    RISA_MACHINE_CONFIG: "",
    RISA_MACHINE_NAME: o.machine ?? "oven-a",
    RISA_SESSIONS_DIR: join(loops, ".sessions"),
    RISA_LANDER_DIR: join(root, "lander"),
    RISA_ASKS_DIR: join(root, "asks"),
    RISA_DISPATCH_STALE: "300",
    RISA_CONFIG: "",
    RISA_CONFIG_FOUND: "",
  };
  const hub = { env, dir: join(root, "hub-cache"), log: () => {}, hub: memoryHub() };
  /** @type {string[]} */
  const calls = [];
  /** @type {string[]} */
  const lines = [];
  /** @type {any[]} */
  const jobs = [];
  const deps = /** @type {any} */ ({
    env,
    now: () => now,
    log: (/** @type {string} */ l) => lines.push(l),
    mainDir: main,
    project: "bakery",
    machine: o.machine ?? "oven-a",
    topicDir: () => topicDir,
    sliceDir: (/** @type {string} */ _t, /** @type {number} */ n) => join(main, ".loops", `crust-${n}`),
    run: (/** @type {string[]} */ args) => {
      calls.push(`run ${args.join(" ")}`);
      return {
        status: 0,
        stdout: JSON.stringify({ topic: "crust", flags: ["standing", "lander"] }),
        stderr: "",
      };
    },
    git: (/** @type {string[]} */ args) => {
      calls.push(`git ${args.join(" ")}`);
      return { status: 1, stdout: "", stderr: "" };
    },
    job: {
      start: () => {
        throw new Error("no job starts in state");
      },
      list: () => {
        calls.push("job list");
        return jobs;
      },
      stop: () => {
        throw new Error("no job stops in state");
      },
    },
    hub,
    seams: [],
    judgment: [],
    watch: () => ({}),
    session: () => ({ live: true, started: iso(T0) }),
    limitMark: () => false,
    asks: () => ({}),
  });
  const state = async (/** @type {string[]} */ argv) => {
    lines.length = 0;
    const code = await commands.state(argv, deps);
    return { code, lines: [...lines] };
  };
  return { root, deps, hub, calls, jobs, state, now };
}

describe("risa lander state", () => {
  it("prints the plan's _From the user_ lines and no first line with a running dispatcher", async () => {
    const f = fixture();
    writeWave(fullWave(), f.hub);
    const r = await f.state(["crust"]);
    expect(r.code).toBe(0);
    expect(r.lines.length).toBeLessThan(61);
    expect(r.lines[0]).toMatch(/^crust wave 3: running/);
    const at = r.lines.indexOf(FROM_USER[0]);
    expect(at).toBeGreaterThan(0);
    expect(r.lines[at + 1]).toBe(FROM_USER[1]);
  });

  it("an unreadable asks read: the ask shows open and one line on stderr says why (RISA-2817)", async () => {
    const f = fixture();
    mkdirSync(f.deps.env.RISA_ASKS_DIR);
    writeFileSync(join(f.deps.env.RISA_ASKS_DIR, "a41.json"), "{ not json");
    writeWave(fullWave(), f.hub);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const r = await f.state(["crust"]);
      expect(r.code).toBe(0);
      expect(r.lines.join("\n")).toContain("ask a41: open, no answer yet");
      expect(
        err.mock.calls.map(String).filter((l) => l.startsWith("lander-state: the asks read failed: ")),
      ).toHaveLength(1);
    } finally {
      err.mockRestore();
    }
  });

  it("finds the plan under the project config's paths.plans, from .risa/config.json", async () => {
    const f = fixture();
    const dir = join(f.deps.mainDir, ".risa");
    mkdirSync(dir, { recursive: true });
    copyFileSync(SAMPLE_CONFIG, join(dir, "config.json"));
    const plans = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")).paths.plans;
    expect(plans).not.toBe("plans");
    const planDir = join(f.deps.topicDir("crust"), plans);
    mkdirSync(planDir, { recursive: true });
    writeFileSync(join(planDir, "crust-plan.md"), PLAN.replace("Keep the rye", "Keep the spelt"));
    f.deps.env.RISA_CONFIG = dir;
    writeWave(fullWave(), f.hub);
    const r = await f.state(["crust"]);
    expect(r.lines).toContain(FROM_USER[0].replace("Keep the rye", "Keep the spelt"));
  });

  it("says the wave is not being stepped with the dispatcher stopped, dead or stuck; not paused", async () => {
    const dead = /** @type {number} */ (runGroup("true", []).pid);
    const now = T0 + 60_000;
    const cases = [
      { o: { dispatch: { lastTickAt: now, stopped: { pid: process.pid, why: "by hand" } } }, why: /stopped/ },
      { o: { lockPid: dead }, why: /dead pid/ },
      { o: { lockPid: null }, why: /no dispatcher/ },
      { o: { dispatch: { lastTickAt: now - 3_600_000 } }, why: /not ticking/ },
    ];
    for (const c of cases) {
      const f = fixture(c.o);
      writeWave(fullWave(), f.hub);
      const r = await f.state(["crust"]);
      expect(r.code).toBe(0);
      expect(r.lines[0]).toMatch(/not being stepped/);
      expect(r.lines[0]).toMatch(c.why);
    }
    // A paused dispatcher still steps the wave (RISA-2305).
    const f = fixture({ dispatch: { lastTickAt: now, paused: { why: "the baker's break" } } });
    writeWave(fullWave(), f.hub);
    const r = await f.state(["crust"]);
    expect(r.code).toBe(0);
    expect(r.lines.some((/** @type {string} */ l) => /not being stepped/.test(l))).toBe(false);
  });

  it("under another machine's name: names it first, prints the record's slices, runs no git or job", async () => {
    const f = fixture({ machine: "oven-b" });
    writeWave(fullWave("oven-a"), f.hub);
    const r = await f.state(["crust"]);
    expect(r.code).toBe(0);
    expect(r.lines[0]).toMatch(/oven-a/);
    for (const n of [1, 2, 3, 4, 5])
      expect(r.lines.some((l) => l.startsWith(`slice ${n} BAKE-${n}`))).toBe(true);
    expect(f.calls.filter((c) => c.startsWith("git ") || c.startsWith("job "))).toEqual([]);
  });

  it("asked back with a landing job live: the first line says it waits for that job", async () => {
    const f = fixture();
    const w = newWave({
      project: "bakery",
      topic: "crust",
      wave: 3,
      slices: [{ n: 1, id: "BAKE-1", title: "loaf 1" }],
      machine: "oven-a",
      now: T0,
    });
    w.slices[0].state = "done";
    w.slices[0].mergeSha = "m1m1m1m1";
    w.state = "landing";
    w.landing.pr = "https://example.test/bakery/pull/7";
    w.landing.codex = "clean";
    w.jobs.land = { id: "j9", lost: 0 };
    w.backAsked = { why: "the baker wants it", by: "baker", at: iso(T0) };
    writeWave(w, f.hub);
    f.jobs.push({ id: "j9", state: "running" });
    const r = await f.state(["crust"]);
    expect(r.lines[0]).toMatch(/hand-back is asked for/);
    expect(r.lines[0]).toMatch(/landing job j9/);
  });

  it("with no wave prints one line and exits 1; --json carries the same slices and exceptions", async () => {
    const f = fixture();
    const none = await f.state(["crust"]);
    expect(none).toEqual({ code: 1, lines: [expect.stringContaining("no wave")] });
    const wave = fullWave();
    writeWave(wave, f.hub);
    const r = await f.state(["crust", "--json"]);
    expect(r.code).toBe(0);
    const j = JSON.parse(r.lines.join("\n"));
    expect(j.slices.map((/** @type {any} */ s) => [s.n, s.state])).toEqual(
      wave.slices.map((s) => [s.n, s.state]),
    );
    expect(j.exceptions.map((/** @type {any} */ e) => [e.id, e.case, e.state])).toEqual(
      wave.exceptions.map((e) => [e.id, e.case, e.state]),
    );
    expect(j.fromUser).toEqual(FROM_USER);
    expect(digestJson(wave, {}).endings).toEqual(endings("crust"));
  });
});

// A wave that ends closes its open exceptions, and resolve closes an entry on a final wave
// (RISA-2373, RISA-2563): applyResult's three endings, closeEntry, and `risa lander resolve`.
const EVIDENCE = { exit: 1, cause: "the trunk moved" };
const { resolve } = wakeSeam.commands;

/** A crust wave with slices 1 and 2, slice 1 merged, and an open land-refused exception e1. */
function refused() {
  let w = newWave({
    project: "bakery",
    topic: "crust",
    wave: 1,
    slices: [1, 2].map((n) => ({ n, id: `BAKE-${n}`, title: `loaf ${n}` })),
    machine: "oven-a",
    now: T0,
  });
  w.slices[0].state = "merged";
  w = applyResult(w, { kind: "raise", case: "land-refused", slice: null, evidence: EVIDENCE }, {}, T0 + 1000);
  return w;
}

/** WAVE ended through each of the three final steps. */
const endedWays = (/** @type {any} */ w) => ({
  landed: applyResult(w, { kind: "after-land", key: "after-land", ended: true }, {}, T0 + 5000),
  "hand-back": applyResult(w, { kind: "hand-back", key: "hand-back", ended: true }, {}, T0 + 5000),
  "force-back": applyResult(w, { kind: "force-back", why: "lost twice" }, {}, T0 + 5000),
});

describe("a wave that ends", () => {
  it("closes its open exceptions as wave-ended, evidence kept, slices as stored", () => {
    const w = refused();
    for (const [how, end] of Object.entries(endedWays(w))) {
      expect(end.state, how).toBe(how === "landed" ? "landed" : "back");
      expect(
        end.exceptions.filter((/** @type {any} */ e) => e.state === "open"),
        how,
      ).toEqual([]);
      expect(end.exceptions[0], how).toMatchObject({ state: "closed", by: "wave-ended", evidence: EVIDENCE });
      expect(
        end.slices.map((/** @type {any} */ s) => s.state),
        how,
      ).toEqual(w.slices.map((/** @type {any} */ s) => s.state));
    }
  });
});

describe("closeEntry", () => {
  it("closes an open exception of a back wave as pass and changes nothing else; a closed or unknown id throws", () => {
    const w = refused();
    w.state = "back";
    const at = new Date(T0 + 9000).toISOString();
    const out = closeEntry(w, "e1", at);
    const want = structuredClone(w);
    Object.assign(want.exceptions[0], { state: "closed", by: "pass", closedAt: at });
    expect(out).toEqual(want);
    expect(w.exceptions[0].state).toBe("open");
    expect(() => closeEntry(out, "e1", at)).toThrow();
    expect(() => closeEntry(w, "e9", at)).toThrow();
  });
});

/** An in-memory hub holding WAVE, and resolve's deps on it. */
function resolveFixture(/** @type {any} */ wave) {
  const memory = memoryHub();
  const root = testTempDir("lander-close-");
  const env = { ...process.env, RISA_HUB_URL: "", RISA_LANDER_DIR: join(root, "lander") };
  const hub = { env, dir: join(root, "hub-cache"), log: () => {}, hub: memory };
  writeWave(wave, hub);
  /** @type {string[][]} */
  const runs = [];
  /** @type {string[]} */
  const lines = [];
  let t = T0 + 60_000;
  const deps = {
    env,
    hub,
    now: () => (t += 1000),
    log: (/** @type {string} */ l) => lines.push(l),
    mainDir: root,
    project: "bakery",
    machine: "oven-a",
    topicDir: () => root,
    run: (/** @type {string[]} */ args) => (runs.push(args), { status: 0, stdout: "", stderr: "" }),
    git: () => ({ status: 1, stdout: "", stderr: "" }),
  };
  const record = () => JSON.stringify(readWave("bakery", "crust", hub));
  return { deps, runs, lines, record, read: () => readWave("bakery", "crust", hub) };
}

describe("resolve on a final wave", () => {
  for (const state of ["back", "landed"])
    it(`a ${state} wave: pass closes the entry and runs nothing; other ways refuse naming pass`, async () => {
      const w = refused();
      w.state = state;
      const f = resolveFixture(w);
      const before = f.record();
      for (const by of ["retry", "drop", "send-back"]) {
        const args = ["crust", "e1", "--by", by, ...(by === "send-back" ? ["--reason", "again"] : [])];
        expect(await resolve(args, f.deps), by).toBe(1);
        expect(f.lines.join("\n"), by).toContain("--by pass");
        expect(f.record(), by).toBe(before);
      }
      expect(await resolve(["crust", "e1", "--by", "pass"], f.deps)).toBe(0);
      expect(f.read().exceptions[0]).toMatchObject({ state: "closed", by: "pass" });
      expect(f.read().state).toBe(state);
      expect(f.runs).toEqual([]);
    });

  it("an asked-back wave still refuses pass", async () => {
    const w = refused();
    w.backAsked = { why: "the oven is cold", by: "user", at: new Date(T0).toISOString() };
    const f = resolveFixture(w);
    const before = f.record();
    expect(await resolve(["crust", "e1", "--by", "pass"], f.deps)).toBe(1);
    expect(f.record()).toBe(before);
  });
});
