// The session record on disk (record.ts, RISA-5020): older releases, running sessions and risa-console
// read it, so its fields and its form stay as they are, the dispatcher's own fields among them.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { keptFolder } from "../shared/kept-files.ts";
import { endRound, startRound } from "../shared/tick-memo.ts";
import { runShort, testTempDir } from "../test-support/test-temp.mjs";
import {
  dropRecord,
  dropRecordIf,
  liveDirRefusal,
  parseFields,
  readRecord,
  readRecords,
  recordChangedAt,
  recordNames,
  writeRecord,
} from "./door.ts";
import { markEnd, readUnended, startedSince, takeBackEnd } from "./record.ts";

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

  it("drops a record only as it is under its lock, which a write of the last run waits for", () => {
    const dir = testTempDir("record-");
    writeRecord(dir, "backlog", { pid: 1 });
    const unused = (/** @type {{ lastUp?: string }} */ r) => !r.lastUp;
    writeRecord(dir, "backlog", { lastUp: "2026-01-01T00:00:00Z" }, { ifPid: 1 });
    expect(dropRecordIf(dir, "backlog", unused)).toBe(false);
    expect(readRecord(dir, "backlog")).toMatchObject({ pid: 1, lastUp: "2026-01-01T00:00:00Z" });
    writeRecord(dir, "backlog", { lastUp: undefined });
    // While the drop is being judged the lock is held, so the run can't be noted in a record about to go.
    const locked = dropRecordIf(dir, "backlog", () => existsSync(join(dir, "backlog.json.lock")));
    expect([locked, readRecord(dir, "backlog")]).toEqual([true, null]);
    expect(dropRecordIf(dir, "backlog", unused)).toBe(true);
  });
});

describe("reads and writes", () => {
  it("writes under the record's lock, and only while WHEN says so of it as it is", () => {
    const dir = testTempDir("record-");
    writeRecord(dir, "backlog-tides", { kind: "backlog", interactive: false });
    let locked = false;
    const when = (/** @type {any} */ now) => {
      locked = existsSync(join(dir, "backlog-tides.json.lock"));
      return !now.rotating;
    };
    expect(writeRecord(dir, "backlog-tides", { interactive: true }, { when })).toMatchObject({
      interactive: true,
    });
    expect(locked).toBe(true);
    writeRecord(dir, "backlog-tides", { rotating: true });
    expect(writeRecord(dir, "backlog-tides", { interactive: false }, { when })).toBeNull();
    expect(readRecord(dir, "backlog-tides")?.interactive).toBe(true);
  });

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

  it("reads no folder as no records, but never one that can't be looked at (RISA-6189)", () => {
    const root = testTempDir("records-shut-");
    expect(recordNames(join(root, "none"))).toEqual([]);
    expect(readRecords(join(root, "none"))).toEqual([]);
    // Under a link to itself: no user can look past it, root neither.
    symlinkSync(join(root, "loop"), join(root, "loop"));
    const shut = join(root, "loop", ".sessions");
    expect(() => recordNames(shut)).toThrow(/ELOOP/);
    expect(() => readRecords(shut)).toThrow(/ELOOP/);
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
  const INDEX = ".ended-index";
  const LONG_AGO = 1_700_000_000;
  /** @type {string} */ let dir;
  beforeEach(() => {
    dir = testTempDir("unended-");
  });
  const names = () => readUnended(dir).map((r) => r.name);
  const file = (/** @type {string} */ name) => join(dir, `${name}.json`);
  /** NAME's record, written AT (s). */
  const put = (/** @type {string} */ name, /** @type {object} */ record, at = LONG_AGO) => {
    writeFileSync(file(name), JSON.stringify(record));
    utimesSync(file(name), at, at);
  };
  /** A folder whose index calls prd-old ended, beside an un-ended one. */
  const indexed = () => {
    put("prd-oven", { pid: 1 });
    put("prd-old", { pid: 2, ended: ENDED });
    expect(names()).toEqual(["prd-oven"]);
    expect(readFileSync(join(dir, INDEX), "utf8")).toContain("prd-old");
  };

  it("are readRecords less the ended, in its order, as sessions end, start and go", () => {
    expect(readUnended(join(dir, "none"))).toEqual([]);
    const open = () => readRecords(dir).filter((r) => !r.record.ended);
    indexed();
    for (const n of ["prd-oven-2", "plan-jam"]) writeRecord(dir, n, { pid: 1 });
    expect(names()).toEqual(["plan-jam", "prd-oven-2", "prd-oven"]);
    expect(readUnended(dir)).toEqual(open());
    writeRecord(dir, "prd-oven", { ended: ENDED });
    dropRecord(dir, "plan-jam");
    expect(names()).toEqual(["prd-oven-2"]);
    expect(readUnended(dir)).toEqual(open());
  });

  it("hold a session reopened under a record the index calls ended, at once", () => {
    indexed();
    writeRecord(dir, "prd-old", { pid: 3, ended: undefined });
    expect(names()).toEqual(["prd-old", "prd-oven"]);
  });

  // v0.34.0, v0.36.5 and v0.50.0 know no index: they rename a new file in. An edit in place is seen too.
  it("hold one that a release with no index wrote, by a rename or in place", () => {
    indexed();
    writeFileSync(join(dir, "new.tmp"), JSON.stringify({ pid: 3 }));
    renameSync(join(dir, "new.tmp"), file("prd-old"));
    expect(names()).toEqual(["prd-old", "prd-oven"]);
    writeRecord(dir, "prd-old", { ended: ENDED });
    utimesSync(file("prd-old"), LONG_AGO, LONG_AGO);
    expect(names()).toEqual(["prd-oven"]);
    writeFileSync(file("prd-old"), JSON.stringify({ pid: 4 }));
    expect(names()).toEqual(["prd-old", "prd-oven"]);
  });

  it("keep no stamp of a record just written, which a write in the same tick would share", () => {
    put("prd-new", { pid: 2, ended: ENDED }, Date.now() / 1000);
    expect(names()).toEqual([]);
    expect(existsSync(join(dir, INDEX))).toBe(false);
  });

  it("don't open an indexed record's file again while it is unchanged", () => {
    indexed();
    // The same file, length and time: only a read of it could tell.
    put("prd-old", { pid: 2, start: ENDED });
    expect(names()).toEqual(["prd-oven"]);
  });

  it("are read once a folder in a round of the state tender, and afresh in the next (RISA-6106)", () => {
    put("prd-oven", { pid: 1 });
    try {
      startRound();
      expect(names()).toEqual(["prd-oven"]);
      put("prd-jam", { pid: 2 });
      expect(names()).toEqual(["prd-oven"]);
      expect(readUnended(testTempDir("unended-other-"))).toEqual([]);
      startRound();
      expect(names()).toEqual(["prd-jam", "prd-oven"]);
      // The same file, length and time: only a read of it could tell, and none is made while it is unchanged.
      put("prd-jam", { pid: 9 });
      startRound();
      expect(readUnended(dir).map((r) => r.record.pid)).toEqual([2, 1]);
      put("prd-jam", { pid: 9 }, LONG_AGO + 1);
      startRound();
      expect(readUnended(dir).map((r) => r.record.pid)).toEqual([9, 1]);
    } finally {
      endRound();
    }
    dropRecord(dir, "prd-jam");
    expect(names()).toEqual(["prd-oven"]);
  });

  it("and every other, by a reader of the caller's own, are opened again only once changed (RISA-6106)", () => {
    const kept = /** @type {import("../shared/kept-files.ts").KeptFolder<any>} */ (keptFolder());
    const all = () => readRecords(dir, undefined, { kept }).map(({ name, record }) => [name, record.pid]);
    put("prd-oven", { pid: 1 });
    put("prd-old", { pid: 2, ended: ENDED });
    expect(all()).toEqual([
      ["prd-old", 2],
      ["prd-oven", 1],
    ]);
    // The same file, length and time: only a read of it could tell.
    put("prd-old", { pid: 9, ended: ENDED });
    writeRecord(dir, "prd-oven", { pid: 3 });
    expect(all()).toEqual([
      ["prd-old", 2],
      ["prd-oven", 3],
    ]);
  });

  it("read every record where the index is missing, cut short, no index or can't be read", () => {
    indexed();
    const whole = readFileSync(join(dir, INDEX), "utf8");
    put("prd-old", { pid: 2, start: ENDED });
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const text of [
      null,
      "",
      whole.slice(0, -4),
      "null",
      "[]",
      whole.slice(whole.indexOf("\n") + 1),
      whole.replace("{", '{"prd-oven":true,'),
      whole.replace("{", '{"prd-oven":"",'),
    ]) {
      rmSync(join(dir, INDEX), { force: true });
      if (text !== null) writeFileSync(join(dir, INDEX), text);
      said.mockClear();
      expect(names(), String(text)).toEqual(["prd-old", "prd-oven"]);
      // Said, but for no index yet.
      expect(said.mock.calls.length > 0, String(text)).toBe(text !== null);
    }
    // A folder there: no user can read it as a file, root neither.
    rmSync(join(dir, INDEX), { force: true });
    mkdirSync(join(dir, INDEX));
    put("prd-gone", { pid: 5, ended: ENDED });
    expect(names()).toEqual(["prd-old", "prd-oven"]);
    said.mockRestore();
  });

  it("name a record that can't be looked at, and still leave the others", () => {
    indexed();
    // A link to itself: no user can stat it, root neither.
    symlinkSync(file("prd-loop"), file("prd-loop"));
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(names()).toEqual(["prd-oven"]);
    expect(said.mock.calls.flat().join()).toContain("prd-loop");
    said.mockRestore();
  });

  it("outlive two writers: an older index put back over a newer one hides no one", () => {
    indexed();
    const older = readFileSync(join(dir, INDEX), "utf8");
    writeRecord(dir, "prd-old", { pid: 3, ended: undefined });
    put("prd-oven", { pid: 1, ended: ENDED });
    expect(names()).toEqual(["prd-old"]);
    writeFileSync(join(dir, INDEX), older);
    expect(names()).toEqual(["prd-old"]);
  });

  it("keep the index out of what every release reads as a record", () => {
    indexed();
    expect(readdirSync(dir).filter((f) => f.endsWith(".json"))).toEqual(["prd-old.json", "prd-oven.json"]);
    expect(readRecords(dir)).toHaveLength(2);
  });
});

describe("an end's marks (RISA-5629)", () => {
  const at = "2026-12-28T05:00:00Z";
  const bye = "2026-12-28T04:59:59.500Z";
  const idle = { at, items: ["RISA-1"], self: true };
  const marked = { pid: 7, selfEnded: at, selfEndItems: "[]", idleEnd: idle, bye, endMark: { id: "a", bye } };
  let dir;
  beforeEach(() => {
    dir = realpathSync(testTempDir("end-mark-"));
  });
  const after = (/** @type {Record<string, unknown>} */ now) => {
    writeRecord(dir, "prd-x", now);
    takeBackEnd(dir, "prd-x", "a");
    return readRecord(dir, "prd-x");
  };

  it("marks an end with its rest, and takes all of it back", () => {
    writeRecord(dir, "prd-x", { pid: 7, bye });
    const end = { id: "a", at, pid: 7, ids: ["RISA-1"], rest: idle };
    expect(markEnd(dir, "prd-x", end)).toEqual({ rests: true });
    expect(readRecord(dir, "prd-x")).toEqual({
      pid: 7,
      bye,
      selfEnded: at,
      idleEnd: idle,
      endMark: marked.endMark,
    });
    takeBackEnd(dir, "prd-x", "a");
    expect(readRecord(dir, "prd-x")).toEqual({ pid: 7 });
  });

  it("marks no other process's record, and leaves the dispatcher's idle end in place of its rest", () => {
    const theirs = { at, items: [], question: "a1" };
    const was = { pid: 7, idleEnd: theirs };
    writeRecord(dir, "prd-x", was);
    const end = { id: "a", at, pid: 7, ids: ["RISA-1"], rest: idle };
    expect(markEnd(dir, "prd-x", { ...end, pid: 8 })).toBeNull();
    expect(readRecord(dir, "prd-x")).toEqual(was);
    expect(markEnd(dir, "prd-x", end)).toEqual({ rests: false });
    expect(readRecord(dir, "prd-x")).toMatchObject({ idleEnd: theirs, selfEndItems: '["RISA-1"]' });
  });

  it("takes its own marks, its rest and the sign-off it found", () => {
    expect(after(marked)).toEqual({ pid: 7 });
  });

  it("leaves the marks of another end in the same second", () => {
    const other = { ...marked, endMark: { id: "b", bye } };
    expect(after(other)).toEqual(other);
  });

  it("leaves the dispatcher's own idle end, and a later sign-off", () => {
    const theirs = { at, items: [], question: "a1" };
    expect(after({ ...marked, idleEnd: theirs })).toEqual({ pid: 7, idleEnd: theirs });
    const later = "2026-12-28T05:00:01.000Z";
    expect(after({ ...marked, bye: later })).toMatchObject({ bye: later });
  });
});

describe("startedSince", () => {
  it("tells a session that came up since a time from one that ran then, by whole seconds, and never an ended one", () => {
    const began = Date.parse("2026-12-01T09:00:10.500Z");
    const at = (/** @type {string} */ started, more = {}) =>
      startedSince({ pid: 1, started, ...more }, began);
    // One begun at 09:00:10.800, as a program's record keeps ps's start.
    expect(at("2026-12-01T09:00:10.000Z")).toBe(true);
    expect(at("2026-12-01T09:00:10Z")).toBe(true);
    expect(at("2026-12-01T09:00:10.800Z")).toBe(true);
    expect(at("2026-12-01T09:00:09.999Z")).toBe(false);
    expect(at("2026-12-01T09:00:11Z", { ended: "2026-12-01T09:00:12Z" })).toBe(false);
    expect(startedSince({ bgId: "0ld", started: ["2020-01-01T00:00:00Z"] }, began)).toBe(true);
    // One whose start isn't known may have; a record that names no session has none.
    for (const started of ["a while ago", "0", "2026", "2026-12-01", "2026-02-30T09:00:00Z"])
      expect(at(started), started).toBe(true);
    expect(startedSince({ bgId: "0ld" }, began)).toBe(true);
    expect(startedSince({ kind: "slice" }, began)).toBe(false);
    // An older start, but another session than the one found first.
    const old = { bgId: "0ld", started: "2020-01-01T00:00:00Z" };
    expect(startedSince(old, began, "0ld")).toBe(false);
    expect(startedSince(old, began, "an0ther")).toBe(true);
    expect(startedSince(null, began)).toBe(false);
  });
});
