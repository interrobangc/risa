// A wave that ends closes its open exceptions, and resolve closes an entry on a final wave
// (RISA-2373, RISA-2563): applyResult's three endings, closeEntry, and `risa lander resolve`
// on an in-memory hub. All fictional: a bakery project, topic `crust`, machine oven-a.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyResult, closeEntry, newWave } from "./lander-plan.ts";
import { readWave, writeWave } from "./lander-store.ts";
import * as wakeSeam from "./lander-wake.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const T0 = Date.parse("2026-12-04T09:00:00.000Z");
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
const endings = (/** @type {any} */ w) => ({
  landed: applyResult(w, { kind: "after-land", key: "after-land", ended: true }, {}, T0 + 5000),
  "hand-back": applyResult(w, { kind: "hand-back", key: "hand-back", ended: true }, {}, T0 + 5000),
  "force-back": applyResult(w, { kind: "force-back", why: "lost twice" }, {}, T0 + 5000),
});

describe("a wave that ends", () => {
  it("closes its open exceptions as wave-ended, evidence kept, slices as stored", () => {
    const w = refused();
    for (const [how, end] of Object.entries(endings(w))) {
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

/** A hub in memory (records.put and records.list), and resolve's deps on it. */
function fixture(/** @type {any} */ wave) {
  /** @type {Map<string, any>} */
  const rows = new Map();
  const memory = (/** @type {string} */ op, /** @type {any} */ a) => {
    if (op === "records.put") {
      rows.set(`${a.kind}\0${a.key}`, { kind: a.kind, key: a.key, record: JSON.stringify(a.record) });
      return { written: true };
    }
    if (op === "records.list")
      return [...rows.values()]
        .filter((r) => r.kind === a.kind)
        .map((r) => ({ key: r.key, record: JSON.parse(r.record) }));
    throw new Error(`no hub op ${op}`);
  };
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
      const f = fixture(w);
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
    const f = fixture(w);
    const before = f.record();
    expect(await resolve(["crust", "e1", "--by", "pass"], f.deps)).toBe(1);
    expect(f.record()).toBe(before);
  });
});
