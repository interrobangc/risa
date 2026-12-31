// `risa release list`, and the retired `safe` (loops/landing/release-cmd.ts), with the hub's records.put and
// records.list stubbed in memory.
import { describe, expect, it } from "vitest";
import { HubDown } from "../store/hub-db.ts";
import { releaseMain } from "./release-cmd.ts";
import { listReleases, putRelease } from "./releases.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const T0 = "2026-12-01T09:00:00.000Z";
const T1 = "2026-12-02T15:30:00.000Z";

/** An in-memory hub and the options that reach it. */
function stubHub() {
  const rows = new Map();
  const hub = (/** @type {string} */ op, /** @type {any} */ a) => {
    if (op === "records.put") rows.set(`${a.kind}\0${a.key}`, { key: a.key, record: a.record });
    return op === "records.list"
      ? [...rows].filter(([k]) => k.startsWith(`${a.kind}\0`)).map(([, r]) => r)
      : { written: true };
  };
  /** @type {string[]} */
  const lines = [];
  const opts = {
    hub,
    dir: testTempDir("release-cmd-cache-"),
    log: (/** @type {string} */ l) => lines.push(l),
    now: Date.parse(T1),
  };
  return { opts, lines };
}

const shipped = (/** @type {string} */ version) => ({
  project: "bakery",
  version,
  commit: "c0ffee1",
  items: ["BAKE-3", "BAKE-5"],
  at: T0,
});

describe("risa release", () => {
  const run = (/** @type {string[]} */ argv, /** @type {any} */ opts) => {
    /** @type {string[]} */
    const out = [];
    /** @type {string[]} */
    const err = [];
    const code = releaseMain(argv, { ...opts, out: (l) => out.push(l), err: (l) => err.push(l) });
    return { code, out, err };
  };

  it("list prints each release's ship time, oldest version first", () => {
    const { opts } = stubHub();
    putRelease({ ...shipped("0.10.0"), ...opts });
    putRelease({ ...shipped("0.9.0"), ...opts });
    expect(run(["list", "--project", "bakery"], opts).out).toEqual([
      `v0.9.0  shipped ${T0}`,
      `v0.10.0  shipped ${T0}`,
    ]);
    expect(run(["list", "--project"], opts).code).toBe(2);
  });

  it("the retired safe passes and changes no record (RISA-5650)", () => {
    const { opts } = stubHub();
    putRelease({ ...shipped("0.4.0"), ...opts });
    const r = run(["safe", "0.4.0", "--project", "bakery", "--by", "backlog"], opts);
    expect([r.code, r.err]).toEqual([0, []]);
    expect(r.out.join()).toContain("retired");
    expect(listReleases(opts)).toEqual([shipped("0.4.0")]);
  });

  it("a down hub exits 2", () => {
    const { opts } = stubHub();
    const down = {
      ...opts,
      hub: () => {
        throw new HubDown("no answer from the fictional hub");
      },
    };
    const listed = run(["list"], down);
    expect(listed.code).toBe(2);
    expect(listed.err.join("\n")).toMatch(/hub/);
  });
});
