// The session record on disk (record.ts, RISA-5020): older releases, running sessions and risa-console
// read it, so its fields and its form stay as they are, the dispatcher's own fields among them.
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runShort, testTempDir } from "../test-support/test-temp.mjs";
import {
  dropRecord,
  liveDirRefusal,
  parseFields,
  readRecord,
  readRecords,
  recordChangedAt,
  writeRecord,
} from "./door.ts";
import { readUnended } from "./record.ts";

/** Every field of SessionRecord, and the dispatcher's own, as a release writes them. */
const FIELDS = {
  pid: 4242,
  kind: "prd",
  topic: "acme",
  started: "2026-12-23T10:00:00.123Z",
  command: "claude --model x",
  model: "x",
  remote: "prd-acme",
  dir: "/work/acme",
  auto: true,
  managed: true,
  builder: true,
  rotating: true,
  rotatingAt: "2026-12-23T11:00:00.000Z",
  ended: "2026-12-23T12:00:00Z",
  exit: 0,
  bye: "2026-12-23T11:59:00Z",
  removing: "2026-12-23T12:01:00Z",
  persona: "Adm Vega",
  role: "task",
  session: "c0de",
  sessionId: "c0de",
  release: "v0.42.0",
  by: "agent",
  bgId: "b1",
  cli: "codex",
  plain: true,
  headless: "true",
  lander: "running",
  landerBack: 3,
  account: "work",
  accountAt: "2026-12-23T09:00:00Z",
};

describe("a session's record on disk", () => {
  it("keeps every field, the dispatcher's own too, as two-space JSON with a last newline", () => {
    const dir = testTempDir("record-");
    writeRecord(dir, "prd-acme", FIELDS);
    expect(readFileSync(join(dir, "prd-acme.json"), "utf8")).toBe(`${JSON.stringify(FIELDS, null, 2)}\n`);
    expect(readdirSync(dir)).toEqual(["prd-acme.json"]);
    expect(readRecord(dir, "prd-acme")).toEqual(FIELDS);
  });

  it("sets another area's field by name and leaves the rest, a field this release doesn't know too", () => {
    const dir = testTempDir("record-");
    const newer = { ...FIELDS, someday: { deep: [1, 2] } };
    writeFileSync(join(dir, "prd-acme.json"), JSON.stringify(newer));
    writeRecord(dir, "prd-acme", { lander: "open", landerBack: undefined }, { ifPid: 4242 });
    const { landerBack: _gone, ...rest } = newer;
    expect(readRecord(dir, "prd-acme")).toEqual({ ...rest, lander: "open" });
    expect(writeRecord(dir, "prd-acme", { lander: "running" }, { ifPid: 1 })).toBeNull();
    expect(readRecord(dir, "prd-acme")?.lander).toBe("open");
  });

  it("says when a record last changed, and drops it once or twice alike", () => {
    const dir = testTempDir("record-");
    writeRecord(dir, "prd-acme", { pid: 1 });
    expect(recordChangedAt(dir, "prd-acme")).toBe(statSync(join(dir, "prd-acme.json")).mtimeMs);
    dropRecord(dir, "prd-acme");
    dropRecord(dir, "prd-acme");
    expect(readRecord(dir, "prd-acme")).toBeNull();
    expect(() => recordChangedAt(dir, "prd-acme")).toThrow(/ENOENT/);
  });
});

describe("reads and writes", () => {
  it("says a record that won't parse on stderr and still lists the others", () => {
    const dir = testTempDir("sessions-unparsed-");
    writeFileSync(join(dir, "good.json"), JSON.stringify({ pid: 42 }));
    writeFileSync(join(dir, "torn.json"), "{");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(readRecords(dir).map((r) => r.name)).toEqual(["good"]);
      expect(error).toHaveBeenCalledWith(expect.stringMatching(/^sessions: reading torn's record failed: /));
    } finally {
      error.mockRestore();
    }
  });

  it("merges fields into a record and removes empty ones", () => {
    const dir = testTempDir("sessions-unit-");
    expect(
      parseFields(["pid=12", "auto=true", "managed=true", "rotating=", "topic=t", "command=a=b c"]),
    ).toEqual({
      pid: 12,
      auto: true,
      managed: true,
      rotating: undefined,
      topic: "t",
      command: "a=b c",
    });
    writeRecord(dir, "prd-t", { pid: 1, rotating: true, auto: false });
    writeRecord(dir, "prd-t", { pid: 2, rotating: undefined });
    expect(readRecord(dir, "prd-t")).toEqual({ pid: 2, auto: false });
    expect(readRecords(dir).map((r) => r.name)).toEqual(["prd-t"]);
    expect(readRecord(dir, "plan-none")).toBeNull();
    expect(() => readRecord(dir, "../x")).toThrow(/not a session name/);
  });

  it("ends a record only while its pid is the ender's (--if-pid)", () => {
    const dir = testTempDir("sessions-unit-");
    writeRecord(dir, "prd-t", { pid: 20, started: "2026-11-21T12:00:00Z" });
    // A stale pid (the first session's wrapper, after a second took the name) leaves it live.
    expect(writeRecord(dir, "prd-t", { ended: "2026-11-21T12:05:00Z", exit: 0 }, { ifPid: 10 })).toBeNull();
    expect(readRecord(dir, "prd-t")).toEqual({ pid: 20, started: "2026-11-21T12:00:00Z" });
    // No record at all: nothing to end.
    expect(writeRecord(dir, "prd-none", { ended: "x" }, { ifPid: 10 })).toBeNull();
    expect(readRecord(dir, "prd-none")).toBeNull();
    // The matching pid ends it.
    expect(writeRecord(dir, "prd-t", { ended: "2026-11-21T12:05:00Z", exit: 0 }, { ifPid: 20 })).toEqual({
      pid: 20,
      started: "2026-11-21T12:00:00Z",
      ended: "2026-11-21T12:05:00Z",
      exit: 0,
    });
  });

  // B-871: a test that inherits the session's records' folder (the real one)
  // fails instead of writing into it.
  it("refuses a write to the real checkout's .loops/.sessions under Vitest, and allows a temp one", () => {
    const main = runShort("git", ["-C", import.meta.dirname, "worktree", "list", "--porcelain"], {
      encoding: "utf8",
    })
      .stdout.toString()
      .split("\n")[0]
      .replace(/^worktree /, "");
    // A checkout that is itself in the temp dir (the standalone run's copy) stands
    // in for one outside it: the guard goes by the path, and refuses before writing.
    const inTmp = main.startsWith(realpathSync(tmpdir()));
    const real = join(inTmp ? "/risa-not-tmp/checkout" : main, ".loops", ".sessions");
    const probe = "b871-guard-probe";
    expect(liveDirRefusal(real)).toMatch(
      /refusing to write session records into .*\.loops\/\.sessions under Vitest/,
    );
    expect(() => writeRecord(real, probe, { pid: 1 })).toThrow(/a records' folder in a temp dir/);
    expect(existsSync(join(real, `${probe}.json`))).toBe(false);
    // Outside Vitest, any folder; under it, a temp dir's .loops/.sessions, or one not named so.
    expect(liveDirRefusal(real, {})).toBeNull();
    const tmp = testTempDir("sessions-guard-");
    const temp = join(tmp, "repo", ".loops", ".sessions");
    expect(liveDirRefusal(temp)).toBeNull();
    expect(writeRecord(temp, probe, { pid: 1 })).toEqual({ pid: 1 });
    expect(liveDirRefusal("/nowhere/repo/.loops/.sessions", { VITEST: "true" }, tmp)).toMatch(/refusing/);
    expect(liveDirRefusal("/nowhere/repo/records", { VITEST: "true" }, tmp)).toBeNull();
  });
});

describe("the un-ended records (RISA-5323)", () => {
  const ENDED = "2026-12-23T12:00:00Z";
  const names = (/** @type {string} */ dir) => readUnended(dir).map((r) => r.name);

  it("are every record but the ended, each time, as sessions end, come back, start and go", () => {
    const dir = testTempDir("unended-");
    expect(readUnended(join(dir, "none"))).toEqual([]);
    for (const n of ["prd-oven-2", "prd-oven", "plan-jam"]) writeRecord(dir, n, { pid: 1 });
    writeRecord(dir, "prd-old", { pid: 2, ended: ENDED });
    const open = () => readRecords(dir).filter((r) => !r.record.ended);
    for (let i = 0; i < 2; i++) expect(readUnended(dir)).toEqual(open());
    writeRecord(dir, "prd-oven", { ended: ENDED });
    expect(names(dir)).toEqual(["plan-jam", "prd-oven-2"]);
    writeRecord(dir, "prd-old", { ended: undefined });
    dropRecord(dir, "plan-jam");
    writeRecord(dir, "plan-new", { pid: 3 });
    expect(names(dir)).toEqual(["plan-new", "prd-old", "prd-oven-2"]);
    expect(readUnended(dir)).toEqual(open());
  });

  it("don't open an ended one's file again while it is unchanged, and read it all where the index is broken", () => {
    const dir = testTempDir("unended-");
    const file = join(dir, "prd-old.json");
    // The same file, length and times: only a read of it could tell.
    const put = (/** @type {object} */ record) => {
      writeFileSync(file, JSON.stringify(record));
      utimesSync(file, 1_700_000_000, 1_700_000_000);
    };
    put({ pid: 2, ended: ENDED });
    expect(names(dir)).toEqual([]);
    put({ pid: 2, start: ENDED });
    expect(names(dir)).toEqual([]);
    const index = readdirSync(dir).filter((f) => f !== "prd-old.json");
    // No record's file name: every release's readRecords takes a .json for a session's.
    expect(index.filter((f) => f.endsWith(".json"))).toEqual([]);
    expect(index).toHaveLength(1);
    writeFileSync(join(dir, String(index[0])), "{");
    expect(names(dir)).toEqual(["prd-old"]);
  });
});
