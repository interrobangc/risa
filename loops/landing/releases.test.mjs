// The release records (loops/landing/releases.ts): the ids between two tags on a throwaway repo,
// the pure lookups, and the hub-only record helper (loops/store/hub-kinds.ts) with the hub call
// injected, plus the hub's records.put taking the new kinds on PGlite.
import { describe, expect, it } from "vitest";
import { backlogIds } from "../config/config.ts";
import { HubDown, connect, migrate } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { itemsBetween, listReleases, notices, putRelease, releaseCarrying } from "./releases.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const T0 = "2026-12-01T09:00:00.000Z";
const IDS = backlogIds({ backlog: { idPrefix: "BAKE", formerIdPrefix: "OVEN" } });

/** A throwaway repo: three commits, each tagged; returns its git. */
function repoWithTags() {
  const dir = testTempDir("releases-repo-");
  const git = (/** @type {string[]} */ args) => {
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
      { cwd: dir, encoding: "utf8", limit: 30 },
    );
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return String(r.stdout);
  };
  git(["init", "-q", "-b", "main"]);
  const commit = (/** @type {string} */ subject, /** @type {string} */ tag) => {
    git(["commit", "-q", "--allow-empty", "-m", subject]);
    git(["tag", tag]);
  };
  commit("feat(oven): a first loaf (BAKE-1)", "v0.1.0");
  commit("fix(oven): crust and rise (BAKE-2, OVEN-3)", "v0.2.0");
  commit("feat(shop): opening hours (BAKE-4, BAKE-2)", "v0.3.0");
  return git;
}

describe("itemsBetween", () => {
  it("gives the ids between two tags, former ids too, and from the start with no previous tag", () => {
    const git = repoWithTags();
    expect(itemsBetween("v0.1.0", "v0.3.0", { git, ids: IDS })).toEqual(["BAKE-2", "BAKE-3", "BAKE-4"]);
    expect(itemsBetween("v0.2.0", "v0.3.0", { git, ids: IDS })).toEqual(["BAKE-4", "BAKE-2"]);
    expect(itemsBetween(null, "v0.2.0", { git, ids: IDS })).toEqual(["BAKE-1", "BAKE-2", "BAKE-3"]);
  });
});

describe("itemsBetween past a revert (RISA-5673)", () => {
  const between = (/** @type {string[]} */ ...subjects) =>
    itemsBetween("v0.1.0", "v0.2.0", { git: () => subjects.join("\n"), ids: IDS });

  it("leaves out an id a later revert names, in either form, and keeps one named again after it", () => {
    const fix = "fix(oven): crust (BAKE-2)";
    const other = "fix(oven): rise (BAKE-3)";
    expect(between(fix, other, "revert(oven): the crust waits (BAKE-2)")).toEqual(["BAKE-3"]);
    expect(between(fix, other, `Revert "${fix}"`)).toEqual(["BAKE-3"]);
    expect(between(fix, `Revert "${fix}"`, `Revert "Revert "${fix}""`)).toEqual(["BAKE-2"]);
    expect(between(fix, "revert(oven): the crust waits (OVEN-2)", fix)).toEqual(["BAKE-2"]);
    expect(between("fix(oven): a revert keeps its crumbs (BAKE-2)")).toEqual(["BAKE-2"]);
  });
});

const rel = (
  /** @type {string} */ project,
  /** @type {string} */ version,
  /** @type {string[]} */ items,
) => ({
  project,
  version,
  commit: "a1b2c3d",
  items,
});

describe("the pure lookups", () => {
  const releases = [
    rel("bakery", "0.10.0", ["BAKE-7", "BAKE-9"]),
    rel("bakery", "0.9.1", ["BAKE-7"]),
    rel("bakery", "0.9.0", ["BAKE-5"]),
    rel("pantry", "1.0.0", ["BAKE-8"]),
  ];

  it("releaseCarrying gives the lowest carrying version, and null for an id in none", () => {
    expect(releaseCarrying("BAKE-7", releases)?.version).toBe("0.9.1");
    expect(releaseCarrying("BAKE-9", releases)?.version).toBe("0.10.0");
    expect(releaseCarrying("BAKE-6", releases)).toBeNull();
  });

  it("notices names each project once with its ids and skips items without notify", () => {
    const release = rel("bakery", "0.10.0", ["BAKE-7", "BAKE-8", "BAKE-9"]);
    const items = [
      { id: "BAKE-7", notify: "pantry, cellar" },
      { id: "BAKE-8" },
      { id: "BAKE-9", notify: "pantry" },
      { id: "BAKE-10", notify: "larder" },
    ];
    expect(notices(release, items)).toEqual([
      { project: "pantry", ids: ["BAKE-7", "BAKE-9"] },
      { project: "cellar", ids: ["BAKE-7"] },
    ]);
    expect(notices(release, [{ id: "BAKE-8" }])).toEqual([]);
  });
});

describe("the release records on the hub", () => {
  const optsFor = (/** @type {any} */ hub) => {
    const lines = [];
    return {
      lines,
      opts: { hub, dir: testTempDir("releases-cache-"), log: (l) => lines.push(l), now: Date.parse(T0) },
    };
  };

  it("putRelease then listReleases round-trips a record of kind releases", () => {
    const rows = new Map();
    const calls = [];
    const hub = (/** @type {string} */ op, /** @type {any} */ a) => {
      calls.push({ op, kind: a.kind });
      if (op === "records.put") rows.set(`${a.kind}\0${a.key}`, { key: a.key, record: a.record });
      return op === "records.list"
        ? [...rows].filter(([k]) => k.startsWith(`${a.kind}\0`)).map(([, r]) => r)
        : { written: true };
    };
    const { opts } = optsFor(hub);
    const release = { ...rel("bakery", "0.4.0", ["BAKE-2", "BAKE-4"]), at: T0 };
    expect(putRelease({ ...release, ...opts })).toEqual({ written: true });
    expect([...rows.keys()]).toEqual(["releases\0bakery@0.4.0"]);
    expect(listReleases(opts)).toEqual([release]);
    expect(calls).toEqual([
      { op: "records.list", kind: "releases" },
      { op: "records.put", kind: "releases" },
      { op: "records.list", kind: "releases" },
    ]);
  });

  it("a down hub throws HubDown", () => {
    const hub = () => {
      throw new HubDown("no answer from the fictional hub");
    };
    const { lines, opts } = optsFor(hub);
    expect(() => putRelease({ ...rel("bakery", "0.4.0", []), ...opts })).toThrow(HubDown);
    expect(() => listReleases(opts)).toThrow(HubDown);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/releases/);
  });

  it("the hub's records.put takes the new kinds", async () => {
    const db = await connect("pglite:", { cache: true });
    try {
      await migrate(db);
      for (const kind of ["releases", "pin-bump", "usage-notice"]) {
        await OPS["records.put"](db, { kind, key: "bakery@0.4.0", record: { kind }, at: T0 });
        expect(await OPS["records.list"](db, { kind })).toEqual([{ key: "bakery@0.4.0", record: { kind } }]);
      }
    } finally {
      await db.end();
    }
  });
});
