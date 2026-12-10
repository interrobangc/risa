// The release safe mark (risa-upgrade, RISA-1671): markSafe, putRelease keeping the mark,
// safeReleases (loops/landing/releases.ts) and `risa release safe|list` (loops/landing/release-cmd.ts),
// with the hub's records.put and records.list stubbed in memory.
import { describe, expect, it } from "vitest";
import { HubDown } from "../store/hub-db.mjs";
import { releaseMain } from "./release-cmd.ts";
import { listReleases, markSafe, putRelease, safeReleases } from "./releases.ts";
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

describe("the safe mark", () => {
  it("markSafe re-puts the whole record with safe, and refuses an unknown version", () => {
    const { opts } = stubHub();
    putRelease({ ...shipped("0.4.0"), ...opts });
    markSafe({ project: "bakery", version: "0.4.0", by: "backlog", ...opts });
    expect(listReleases(opts)).toEqual([{ ...shipped("0.4.0"), safe: { at: T1, by: "backlog" } }]);
    expect(() => markSafe({ project: "bakery", version: "0.5.0", by: "backlog", ...opts })).toThrow(
      /0\.5\.0/,
    );
  });

  it("putRelease of a marked release keeps its safe", () => {
    const { opts } = stubHub();
    putRelease({ ...shipped("0.4.0"), ...opts });
    markSafe({ project: "bakery", version: "0.4.0", by: "backlog", at: T1, ...opts });
    putRelease({ ...shipped("0.4.0"), items: ["BAKE-3"], ...opts });
    expect(listReleases(opts)).toEqual([
      { ...shipped("0.4.0"), items: ["BAKE-3"], safe: { at: T1, by: "backlog" } },
    ]);
  });

  it("safeReleases skips an unmarked record and another project's", () => {
    const safe = { at: T1, by: "backlog" };
    const releases = [
      { ...shipped("0.4.0"), safe },
      shipped("0.5.0"),
      { ...shipped("0.4.0"), project: "pantry", safe },
    ];
    expect(safeReleases("bakery", releases).map((r) => r.version)).toEqual(["0.4.0"]);
  });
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

  it("list prints not safe, then safe … by backlog after safe", () => {
    const { opts } = stubHub();
    putRelease({ ...shipped("0.10.0"), ...opts });
    putRelease({ ...shipped("0.9.0"), ...opts });
    expect(run(["list", "--project", "bakery"], opts).out).toEqual([
      `v0.9.0  shipped ${T0}  not safe`,
      `v0.10.0  shipped ${T0}  not safe`,
    ]);
    expect(run(["safe", "v0.10.0", "--project", "bakery"], opts).code).toBe(0);
    expect(run(["list", "--project", "bakery"], opts).out).toEqual([
      `v0.9.0  shipped ${T0}  not safe`,
      `v0.10.0  shipped ${T0}  safe ${T1} by backlog`,
    ]);
    expect(run(["safe", "0.11.0", "--project", "bakery"], opts).code).toBe(1);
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
    expect(run(["safe", "0.4.0"], down).code).toBe(2);
  });
});
