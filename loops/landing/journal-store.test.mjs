// The landing journal's store (loops/landing/journal-store.ts): the hub backend through the real
// hub call (a child process) on a migrated hub (freshHub), and the folder backend on a temp
// folder. Projects, branches and machines are fictional.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { loadConfig, storeNameOf } from "../config/config.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { journalSchema } from "./hub-journal.ts";
import { JournalDown, journalOf, landingPids } from "./journal-store.ts";

const onHub = { read: (f) => (f === MARKER_FILE ? markerText(["claims"]) : null) };
const CONFIG = {
  ...loadConfig({ path: FIXTURE_CONFIG, env: {} }).config,
  inbox: { repo: "/nowhere/store.git" },
};
const PROJECT = storeNameOf(CONFIG);
const NO_RETRY = { delays: [], log: () => {} };

/** RUN on the hub at URL, the connection closed after (a PGlite folder takes one opener). */
const onDb = async (url, run) => {
  const db = await connect(url);
  try {
    return await run(db);
  } finally {
    await db.end();
  }
};

describe("a journal an older release wrote", () => {
  // v0.43.1's own writer, on fictional values.
  const OLD = `{
  "started": "2026-03-01T10:00:00.000Z",
  "branch": "prd/garden",
  "path": "pr",
  "tip": "0a1b2c3",
  "msg": "feat(garden): beds",
  "pid": "4242",
  "pr": "7",
  "step": "merge",
  "at": "2026-03-01T10:05:00.000Z",
  "report": "to-test.md"
}
`;

  it("is read, stepped on and listed, its other fields kept", () => {
    const dir = testTempDir("journal-old-");
    const file = join(dir, "prd-garden.json");
    writeFileSync(file, OLD);
    const j = journalOf({ env: { RISA_LANDING_DIR: dir }, hub: false });
    expect(j.get("prd/garden")).toEqual(JSON.parse(OLD));
    expect(Array.from(landingPids(j.list()))).toEqual([4242]);
    j.step("prd/garden", "mark");
    const now = JSON.parse(readFileSync(file, "utf8"));
    expect(now).toEqual({ ...JSON.parse(OLD), step: "mark", at: now.at });
    expect(Object.keys(now)).toEqual(Object.keys(JSON.parse(OLD)));
    expect(now.at).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
  });
});

describe("the journal on the hub", () => {
  let root = "";
  let url = "";
  let drop = async () => {};
  const envFor = (hubUrl, dir) => ({
    ...process.env,
    RISA_HUB_URL: hubUrl,
    RISA_MACHINE_NAME: "galley",
    RISA_LANDING_DIR: dir,
  });

  beforeAll(async () => {
    root = tempDir("journal-hub-");
    ({ url, drop } = await freshHub(join(root, "hub")));
  });
  afterAll(async () => {
    await drop();
    removeTemp(root);
  });

  it("steps, notes, gets, lists only this machine's records and drops them", async () => {
    const dir = testTempDir("journal-hub-dir-");
    const j = journalOf({ config: CONFIG, store: onHub, env: envFor(url, dir), hub: true, retry: NO_RETRY });
    expect(j.hub).toBe(true);
    j.step("slice/harbour/1", "merge", { path: "local", tip: "abc1234", pid: "4242" });
    j.note("slice/harbour/1", { report: "to-test.md" });
    await onDb(url, (db) =>
      OPS["journal.step"](db, { project: PROJECT, machine: "brig", branch: "slice/other/1", step: "push" }),
    );

    const got = j.get("slice/harbour/1");
    expect(got).toMatchObject({
      path: "local",
      tip: "abc1234",
      pid: "4242",
      step: "merge",
      report: "to-test.md",
    });
    expect(typeof got.started).toBe("string");
    expect(j.list().map((r) => r.branch)).toEqual(["slice/harbour/1"]);

    j.step("slice/harbour/1", "mark");
    expect(j.get("slice/harbour/1")).toMatchObject({ step: "mark", started: got.started, tip: "abc1234" });

    j.drop("slice/harbour/1");
    expect(j.get("slice/harbour/1")).toBeNull();
    expect(j.list()).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("an unreachable hub throws JournalDown and writes no file", () => {
    const dir = testTempDir("journal-down-");
    const j = journalOf({
      config: CONFIG,
      store: onHub,
      env: envFor("postgres://fleet:secret@127.0.0.1:1/fleet", dir),
      hub: true,
      retry: NO_RETRY,
    });
    expect(() => j.step("slice/harbour/2", "merge", { tip: "def5678" })).toThrow(JournalDown);
    expect(() => j.list()).toThrow(JournalDown);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("a marker that can't be read or parsed throws JournalDown and writes no file", () => {
    const dir = testTempDir("journal-marker-");
    const env = envFor(url, dir);
    const throws = {
      read: () => {
        throw new Error("store fetch failed");
      },
    };
    const garbled = { read: (f) => (f === MARKER_FILE ? "{ not json" : null) };
    for (const store of [throws, garbled]) {
      expect(() => journalOf({ config: CONFIG, store, env, hub: true, retry: NO_RETRY })).toThrow(
        JournalDown,
      );
    }
    expect(readdirSync(dir)).toEqual([]);
  });

  it("a store with no marker gives the folder journal", () => {
    const dir = testTempDir("journal-no-marker-");
    const j = journalOf({ config: CONFIG, store: { read: () => null }, env: envFor(url, dir), hub: true });
    expect(j.hub).toBe(false);
    j.step("slice/harbour/4", "merge");
    expect(existsSync(join(dir, "slice-harbour-4.json"))).toBe(true);
  });

  // Last: it takes the journal's migration off this file's hub.
  it("a hub below the journal's migration throws JournalDown", async () => {
    await onDb(url, async (db) => {
      await db.query("drop table landing_journal");
      await db.query("delete from schema_migrations where n >= $1", [journalSchema()]);
    });
    const dir = testTempDir("journal-old-");
    const j = journalOf({ config: CONFIG, store: onHub, env: envFor(url, dir), hub: true, retry: NO_RETRY });
    expect(() => j.step("slice/harbour/3", "merge")).toThrow(JournalDown);
    expect(() => j.get("slice/harbour/3")).toThrow(JournalDown);
    expect(existsSync(join(dir, "slice-harbour-3.json"))).toBe(false);
  });
});

describe("the journal in the folder", () => {
  it("is the hub's by default for a hub-backed store; with hub false, the folder's", () => {
    const loops = testTempDir("journal-folder-");
    const env = { RISA_MACHINE_NAME: "galley", RISA_HUB_URL: "postgres://fleet:secret@127.0.0.1:1/fleet" };
    expect(journalOf({ config: CONFIG, store: onHub, env, root: loops }).hub).toBe(true);
    const j = journalOf({ config: CONFIG, store: onHub, env, root: loops, hub: false });
    expect(j.hub).toBe(false);
    j.step("slice/harbour/1", "push", { path: "pr", tip: "abc1234" });
    j.note("slice/harbour/1", { pid: "77" });
    const file = join(loops, ".landing", "slice-harbour-1.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ step: "push", tip: "abc1234", pid: "77" });
    expect(j.get("slice/harbour/1")).toMatchObject({ step: "push", path: "pr" });
    expect(j.list().map((r) => r.file)).toEqual([file]);
    j.drop("slice/harbour/1");
    expect(existsSync(file)).toBe(false);
    expect(j.list()).toEqual([]);
  });
});

describe("landingPids", () => {
  it("keeps only positive integer pids", () => {
    const pids = landingPids([
      { pid: "4242" },
      { pid: 7 },
      { pid: 0 },
      { pid: -3 },
      { pid: "1.5" },
      { pid: "x" },
      {},
    ]);
    expect([...pids].sort()).toEqual([4242, 7]);
  });
});
