// ./recover-lib.ts and its rules: the down record and the --at clock, as pure functions; and the
// test Postgres step its record drives (build/inventory.ts), with recover on the fixture.
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { inventory } from "../build/inventory.ts";
import {
  calls,
  DEAD_PID,
  drop,
  env,
  loops,
  put,
  recover,
  state,
  useRecoverRepo,
} from "../test-support/recover-fixture.mjs";
import { mergeRecord, nextTime, upNow } from "../build/recover-rules.ts";

describe("upNow", () => {
  it("lists stacks with a running container, servers that answer, the test Postgres and the dispatcher", () => {
    const inv = {
      worktrees: [
        { name: "a", stack: "sample-loop1", containersUp: 2, webPort: 6173, serverRunning: true },
        { name: "b", stack: "sample-loop2", containersUp: 0, webPort: 6273, serverRunning: false },
        { name: "c", stack: null, containersUp: 0, webPort: null, serverRunning: false },
      ],
      testDb: { running: true },
    };
    expect(upNow(inv)).toEqual({ stacks: ["a"], servers: ["a"], testDb: true, dispatcher: false });
    expect(upNow({ ...inv, dispatcher: { running: true, pid: 4 } }).dispatcher).toBe(true);
  });
});

describe("mergeRecord", () => {
  const now = { stacks: ["a"], servers: [], testDb: false };
  it("is what's up now when there's no record", () => {
    expect(mergeRecord(now, null, "T")).toEqual({
      at: "T",
      stacks: ["a"],
      servers: [],
      testDb: false,
      dispatcher: false,
    });
  });
  it("keeps what an earlier down recorded", () => {
    expect(mergeRecord(now, { stacks: ["b", "a"], servers: ["b"], testDb: true }, "T")).toEqual({
      at: "T",
      stacks: ["b", "a"],
      servers: ["b"],
      testDb: true,
      dispatcher: false,
    });
  });
  it("remembers a dispatcher an earlier down stopped", () => {
    expect(mergeRecord(now, { dispatcher: true }, "T").dispatcher).toBe(true);
    expect(mergeRecord({ ...now, dispatcher: true }, null, "T").dispatcher).toBe(true);
  });
});

describe("nextTime", () => {
  // Local time: the test runs under whatever TZ the machine has, so build the times locally.
  const at = (/** @type {number} */ d, /** @type {number} */ h, /** @type {number} */ m) =>
    new Date(2026, 10, d, h, m, 0, 0).getTime() / 1000;
  it("is today's time when it's still ahead", () => {
    expect(nextTime("15:00", at(19, 12, 0))).toBe(at(19, 15, 0));
  });
  it("is tomorrow's when it has passed, or is now", () => {
    expect(nextTime("9:30", at(19, 12, 0))).toBe(at(20, 9, 30));
    expect(nextTime("12:00", at(19, 12, 0))).toBe(at(20, 12, 0));
  });
  it("refuses anything but HH:MM", () => {
    for (const t of ["24:00", "12:60", "noon", "12"]) expect(() => nextTime(t, 0)).toThrow(/not a time/);
  });
});

describe("the test Postgres step (RISA-1353)", () => {
  const facts = (/** @type {any} */ testDb, /** @type {any} */ downRecord = null) => ({
    worktrees: [],
    docker: { running: true },
    testDb,
    downRecord,
  });
  const hasStep = (/** @type {any} */ f) => inventory(f).actions.some((a) => a.step === "test-db up");

  it("isn't planned when it wasn't running before, or the machine never had one", () => {
    // The previous inventory (the down record) had it stopped.
    expect(hasStep(facts({ running: false }, { stacks: [], servers: [], testDb: false }))).toBe(false);
    expect(hasStep(facts({ running: false }, { stacks: [], servers: [] }))).toBe(false);
    // No Postgres, or no cluster ever set up: the hook's installed=no.
    expect(hasStep(facts({ running: false, installed: false }))).toBe(false);
    expect(hasStep(facts({ running: false, installed: false }, { testDb: true }))).toBe(false);
  });

  it("is planned when it was running before and is down now", () => {
    expect(
      hasStep(facts({ running: false, installed: true }, { stacks: [], servers: [], testDb: true })),
    ).toBe(true);
    expect(hasStep(facts({ running: false }))).toBe(true); // no record: a hook that doesn't say is one there
    expect(hasStep(facts({ running: true }, { testDb: true }))).toBe(false); // already up
  });

  describe("recover on a fixture with no Postgres", () => {
    useRecoverRepo();
    it("exits clean, never trying to start it", () => {
      put("testdb-none", "");
      try {
        for (const record of [null, { stacks: [], servers: [], testDb: true }]) {
          if (record) writeFileSync(join(loops, ".down.json"), JSON.stringify(record));
          const r = recover(["--no-agent"]);
          expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
          expect(`${r.stdout}${r.stderr}`).not.toMatch(/test Postgres|didn't start/);
          expect(calls()).not.toMatch(/^test-db up/m);
        }
      } finally {
        drop("testdb-none");
      }
    });
  });
});

// A rule's crash is no answer: read as one, a stale lock would go, a cut-off migrate's marker be dropped, or a
// dispatcher reopen over a lock that never cleared.
describe("a recover whose rule fails", () => {
  useRecoverRepo();
  it.each(["live", "clear", "marker", "holds", "after"])("ends there, naming it: %s", (word) => {
    const bin = join(state, `no-${word}`);
    mkdirSync(bin);
    writeFileSync(
      join(bin, "node"),
      `#!/usr/bin/env bash\n[[ "$*" != *"recover-lib.ts ${word}"* ]] || exit 1\nexec "${process.execPath}" "$@"\n`,
    );
    chmodSync(join(bin, "node"), 0o755);
    const lock = join(loops, ".dispatch.lock");
    const marker = join(loops, ".migrate/t-2");
    writeFileSync(lock, DEAD_PID);
    mkdirSync(join(loops, ".migrate"), { recursive: true });
    writeFileSync(marker, "2026-12-24T08:00:00Z\n");
    const r = recover(["--no-agent"], { PATH: `${bin}:${env.PATH}` });
    expect(r.status, r.stdout).toBe(1);
    expect(r.stderr).toContain(`recover-lib.ts ${word} failed`);
    // The machine is back before `after` is asked: it only says which sessions follow.
    if (word !== "after") expect(r.stdout).not.toContain("Recovered.");
    expect(r.stdout).not.toContain("Sessions to carry on");
    if (word === "live" || word === "clear") expect(existsSync(lock)).toBe(true);
    if (word !== "holds" && word !== "after") expect(existsSync(marker)).toBe(true);
    if (word !== "after") expect(calls()).not.toMatch(/^risa .*dispatch/m);
    for (const f of [lock, marker, join(loops, ".dispatch-intent.json")]) rmSync(f, { force: true });
  });
});
