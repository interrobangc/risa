// The lander tick's session mark, by marker (fix-lander slice 8, RISA-2064): ./lander.ts's
// tickAll on an in-memory hub with fake effects. All fictional: a bakery project, topic
// `crust`, machine oven-a.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { HubDown } from "../store/hub-db.ts";
import { newWave } from "./lander-plan.ts";
import { readMarker, readWave, writeMarker, writeWave } from "./lander-store.ts";
import { tickAll } from "./lander.ts";
import { readRecord, writeRecord } from "../sessions/sessions.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const NOW = Date.parse("2026-12-04T09:00:00.000Z");
const iso = (/** @type {number} */ ms) => new Date(ms).toISOString();

// ---- the lander tick's session mark --------------------------------------------------------

/** The hub's records.put and records.list in memory, each call counted. */
function memoryHub() {
  /** @type {Map<string, any>} */
  const rows = new Map();
  const fn = (/** @type {string} */ op, /** @type {any} */ a) => {
    fn.calls++;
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
  fn.calls = 0;
  return fn;
}

/**
 * A bakery main folder, prd-crust's record, wave 1 on an in-memory hub in STATE (none: no wave)
 * and a marker for wave MARKER, with fake effects.
 * @param {{ state?: string | null, marker?: number | null, record?: Record<string, unknown>,
 *   wave?: Record<string, any>, jobs?: any[] }} [o]
 */
function markFixture(o = {}) {
  const root = testTempDir("lander-mark-");
  const main = join(root, "bakery");
  mkdirSync(main);
  const sessionsDir = join(root, "sessions");
  const env = {
    ...process.env,
    RISA_CONFIG: FIXTURE_CONFIG,
    RISA_HUB_URL: "pglite:/nowhere",
    RISA_MACHINE_NAME: "oven-a",
    RISA_LANDER_DIR: join(root, "lander"),
    RISA_SESSIONS_DIR: sessionsDir,
    RISA_JOBS_DIR: join(root, "jobs"),
    RISA_WATCH_DIR: join(root, "watch"),
    RISA_RUN_LOG: join(root, "run-log.jsonl"),
  };
  const call = memoryHub();
  const hub = { env, dir: join(root, "hub-cache"), log: () => {}, hub: call };
  if (o.state !== null) {
    const w = newWave({
      project: "bakery",
      topic: "crust",
      wave: 1,
      slices: [{ n: 1, id: "BAKE-1", title: "the crust browns" }],
      machine: "oven-a",
      now: NOW,
    });
    writeWave({ ...w, state: o.state ?? "running", ...o.wave }, hub);
  }
  if (o.marker !== null)
    writeMarker("crust", { wave: o.marker ?? 1, startedAt: iso(NOW) }, { env, cwd: main });
  if (o.record !== undefined)
    writeRecord(sessionsDir, "prd-crust", { kind: "prd", topic: "crust", ...o.record });
  /** @type {string[]} */
  const lines = [];
  const none = join(root, "none");
  const deps = /** @type {any} */ ({
    env,
    now: () => NOW + 60_000,
    log: (/** @type {string} */ l) => lines.push(l),
    mainDir: main,
    project: "bakery",
    machine: "oven-a",
    topicDir: () => none,
    sliceDir: () => none,
    run: (/** @type {string[]} */ args) =>
      args[0] === "backlog"
        ? { status: 0, stdout: JSON.stringify({ topic: "crust", flags: ["standing", "lander"] }), stderr: "" }
        : { status: 0, stdout: "", stderr: "" },
    git: () => ({ status: 1, stdout: "", stderr: "" }),
    job: { start: () => "j1", list: () => o.jobs ?? [], stop: () => {} },
    hub,
    seams: [],
    watch: () => ({}),
    session: () => ({ live: true, started: iso(NOW) }),
    limitMark: () => false,
    asks: () => ({}),
  });
  const rec = () => readRecord(sessionsDir, "prd-crust");
  const marker = () => readMarker("crust", { env, cwd: main });
  return { root, env, hub, call, deps, lines, rec, marker, sessionsDir };
}

describe("the lander tick's session mark, by marker", () => {
  it("a landed wave and a back wave each set open and clear the marker once; only the back one leaves landerBack", async () => {
    for (const state of ["landed", "back"]) {
      const f = markFixture({ state, record: { lander: "running" } });
      await tickAll(f.deps);
      expect(f.rec()?.lander).toBe("open");
      expect(f.marker()).toBeNull();
      if (state === "back") expect(f.rec()?.landerBack).toBe(1);
      else expect(f.rec()).not.toHaveProperty("landerBack");
      expect(f.lines).toHaveLength(1);
      // The second tick: nothing, and no hub call.
      const called = f.call.calls;
      await tickAll(f.deps);
      expect(f.call.calls).toBe(called);
      expect(f.lines).toHaveLength(1);
    }
  });

  it("a marker with no wave of its number (a crashed start): open, the marker cleared", async () => {
    for (const o of [{ state: null }, { marker: 2 }]) {
      const f = markFixture({ ...o, record: { lander: "running" } });
      await tickAll(f.deps);
      expect(f.rec()?.lander).toBe("open");
      expect(f.marker()).toBeNull();
    }
  });

  it("a running wave whose mark a session start cleared gets running back; one asked back with its landing job live stays running", async () => {
    const f = markFixture({ record: { managed: true } });
    await tickAll(f.deps);
    expect(f.rec()?.lander).toBe("running");
    expect(f.marker()).not.toBeNull();

    const g = markFixture({
      record: { lander: "running" },
      wave: {
        backAsked: { why: "the user asked", by: "oven-a", at: iso(NOW) },
        jobs: { land: { id: "j9", lost: 0 } },
      },
      jobs: [{ id: "j9", state: "running" }],
    });
    await tickAll(g.deps);
    expect(g.rec()?.lander).toBe("running");
    expect(g.marker()).not.toBeNull();
    expect(readWave("bakery", "crust", g.hub).state).toBe("running");
  });

  it("a dead hub leaves marker and mark as they were", async () => {
    const f = markFixture({ record: { lander: "running" } });
    f.hub.hub = /** @type {any} */ (
      () => {
        throw new HubDown("connect ECONNREFUSED 127.0.0.1:1");
      }
    );
    await tickAll(f.deps);
    expect(f.lines).toEqual([expect.stringMatching(/hub is down/)]);
    expect(f.rec()?.lander).toBe("running");
    expect(f.marker()).not.toBeNull();
  });

  it("a record marked running with no marker is set open with one line, and no hub is called", async () => {
    const f = markFixture({ marker: null, record: { lander: "running" } });
    f.hub.hub = /** @type {any} */ (
      () => {
        throw new Error("the hub was called");
      }
    );
    await tickAll(f.deps);
    expect(f.rec()?.lander).toBe("open");
    expect(f.lines).toEqual([expect.stringContaining("prd-crust")]);
    await tickAll(f.deps);
    expect(f.lines).toHaveLength(1);
  });
});
