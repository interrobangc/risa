// Who is there, as one value (session-facts.ts): each fact the readers outside once gathered for
// themselves, from records and heartbeats on disk, and what each asks of the process table.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { coordinatorLiveIn, tenderLiveIn, whoIsLive } from "./coordinator-live.ts";
import { sessionFacts } from "./session-facts.ts";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const STARTED = "2026-12-23T11:00:00.000Z";
const PROMPT = "2026-12-23T11:50:00.000Z";
/** The pids that run, each since STARTED. */
const RUNNING = [100, 200, 300];

/** @type {string} */ let dir;
/** @type {ReturnType<typeof vi.fn>} */ let probe;
/** @type {ReturnType<typeof vi.fn>} */ let table;

const record = (/** @type {string} */ name, /** @type {object} */ fields) =>
  writeFileSync(join(dir, `${name}.json`), JSON.stringify({ started: STARTED, ...fields }));
const heartbeat = (/** @type {string} */ name, /** @type {object} */ fields, file = "session") => {
  const folder = join(dir, "..", ".heartbeat", name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${file}.json`), JSON.stringify(fields));
};
const facts = (/** @type {object} */ opts = {}) =>
  sessionFacts(dir, {
    now: NOW,
    probe: /** @type {any} */ (probe),
    table: /** @type {any} */ (table),
    ...opts,
  });

beforeEach(() => {
  dir = join(realpathSync(testTempDir("session-facts-")), ".loops", ".sessions");
  mkdirSync(dir, { recursive: true });
  probe = vi.fn((/** @type {number} */ pid) =>
    RUNNING.includes(pid)
      ? { state: "running", proc: { startedMs: Date.parse(STARTED) } }
      : { state: "gone" },
  );
  table = vi.fn(
    () =>
      new Map([
        [100, { ppid: 1, args: "claude" }],
        [101, { ppid: 100, args: "node ask-front.ts ask --wait a1" }],
      ]),
  );
});

describe("the sessions of a checkout", () => {
  it("are each record's name, kind, topic, pid, and whether it is headless and live", () => {
    record("prd-oven", { kind: "prd", topic: "oven", pid: 100 });
    record("plan-gone", { kind: "plan", topic: "gone", pid: 999 });
    record("slice-oven-1", { kind: "slice", topic: "oven", pid: 200, headless: "true", cli: "codex" });
    expect(facts().seats).toEqual([
      {
        name: "plan-gone",
        kind: "plan",
        topic: "gone",
        live: false,
        headless: false,
        pid: 999,
        started: STARTED,
      },
      {
        name: "prd-oven",
        kind: "prd",
        topic: "oven",
        live: true,
        headless: false,
        pid: 100,
        started: STARTED,
      },
      {
        name: "slice-oven-1",
        kind: "slice",
        topic: "oven",
        live: true,
        headless: true,
        pid: 200,
        started: STARTED,
      },
    ]);
  });

  it("are only the named ones when some are named, no other record read", () => {
    record("prd-oven", { kind: "prd", pid: 100 });
    writeFileSync(join(dir, "torn.json"), "{");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(facts({ names: ["prd-oven", "plan-none"] }).seats.map((s) => s.name)).toEqual(["prd-oven"]);
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  it("are none with no folder; one that can't be read throws, or is none for a reader that says so", () => {
    expect(sessionFacts(join(dir, "none")).seats).toEqual([]);
    const file = join(dir, "a-file");
    writeFileSync(file, "");
    expect(() => sessionFacts(file)).toThrow(/ENOTDIR/);
    expect(sessionFacts(file, { orNone: true }).seats).toEqual([]);
    expect(sessionFacts(file, { names: ["prd-oven"] }).seats).toEqual([]);
  });

  it("with a torn record throw for a strict reader, and leave it out for any other; a missing one is none for both", () => {
    record("prd-oven", { kind: "prd", pid: 100 });
    writeFileSync(join(dir, "plan-torn.json"), "{ torn");
    const names = ["plan-none", "plan-torn", "prd-oven"];
    expect(() => facts({ names, strict: true })).toThrow(/JSON/);
    expect(facts({ names: ["plan-none", "prd-oven"], strict: true }).seats.map((s) => s.name)).toEqual([
      "prd-oven",
    ]);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(facts({ names }).seats.map((s) => s.name)).toEqual(["prd-oven"]);
    } finally {
      error.mockRestore();
    }
  });

  it("come in their files' order, a topic's second one before its first", () => {
    for (const name of ["prd-oven", "prd-flour", "prd-oven-2"]) record(name, { kind: "prd", pid: 100 });
    const order = ["prd-flour", "prd-oven-2", "prd-oven"];
    expect(facts().seats.map((s) => s.name)).toEqual(order);
    expect(facts({ names: order.toReversed() }).seats.map((s) => s.name)).toEqual(order);
  });

  it("count as live when the read fails, and say it is unknown", () => {
    record("prd-oven", { kind: "prd", pid: 100 });
    probe.mockReturnValue({ state: "unknown", cause: "ps timed out" });
    const f = facts();
    expect(f.seats[0].live).toBe(true);
    expect(f.liveOf("prd-oven").state).toBe("unknown");
  });
});

describe("who takes what before the user", () => {
  it("is the go-between, the tender and the coordinator, each by its own name, kind and process", () => {
    record("backlog", { kind: "backlog", pid: 100 });
    record("tender", { kind: "tender", pid: 999 });
    record("coordinator", { kind: "backlog", pid: 200 });
    expect(whoIsLive(facts().seats)).toEqual({ goBetween: true, tender: false, coordinator: false });
  });

  it("is asked of one record alone, and nobody's in a folder that can't be read", () => {
    const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
    record("coordinator", { kind: "coordinator", pid: process.pid, started });
    expect(coordinatorLiveIn(dir)).toBe(true);
    expect(tenderLiveIn(dir)).toBe(false);
    const file = join(dir, "a-file");
    writeFileSync(file, "");
    expect([coordinatorLiveIn(file), tenderLiveIn(file)]).toEqual([false, false]);
  });
});

describe("what a session's heartbeat says", () => {
  beforeEach(() => record("backlog", { kind: "backlog", pid: 100 }));

  it("is when the user last typed, by its own record of its own pid", () => {
    expect(facts().promptOf("backlog")).toBeNull();
    heartbeat("backlog", { pid: 100, agent: "sub", promptAt: "2026-12-23T11:59:00.000Z" }, "sub");
    heartbeat("backlog", { pid: 100, promptAt: PROMPT });
    expect(facts().promptOf("backlog")).toBe(PROMPT);
    heartbeat("backlog", { pid: 7, promptAt: PROMPT });
    expect(facts().promptOf("backlog")).toBeNull();
    expect(facts().promptOf("plan-none")).toBeNull();
  });

  it("is what it keeps in the background, and null when it has none of its pid", () => {
    expect(facts().backgroundOf("backlog")).toBeNull();
    heartbeat("backlog", { pid: 100 });
    expect(facts().backgroundOf("backlog")).toEqual([]);
    heartbeat("backlog", { pid: 100, background: { b1: { command: "risa wait any" }, b2: {} } });
    expect(facts().backgroundOf("backlog")).toEqual(["risa wait any"]);
  });
});

describe("a wait under a session", () => {
  it("is found by the process table, read once", () => {
    record("prd-oven", { pid: 100 });
    record("plan-gone", { pid: 999 });
    const f = facts();
    expect(f.waitsOn("prd-oven", "a1")).toBe(true);
    expect(f.waitsOn("prd-oven", "a2")).toBe(false);
    expect(f.waitsOn("plan-gone", "a1")).toBe(false);
    expect(f.waitsOn("plan-none", "a1")).toBe(false);
    expect(table).toHaveBeenCalledTimes(1);
  });

  it("is none with no session live, the table unread, or with no table to read", () => {
    record("plan-gone", { pid: 999 });
    expect(facts().waitsOn("plan-gone", "a1")).toBe(false);
    expect(table).not.toHaveBeenCalled();
    record("prd-oven", { pid: 100 });
    table.mockImplementation(() => {
      throw new Error("no ps");
    });
    expect(facts().waitsOn("prd-oven", "a1")).toBe(false);
  });
});

describe("what a reader pays", () => {
  it("is no ended session's heartbeat opened to read one session's (RISA-5559)", () => {
    record("backlog", { kind: "backlog", pid: 100 });
    heartbeat("backlog", { pid: 100, promptAt: PROMPT });
    heartbeat("prd-old", { pid: 100, note: "an ended one's" });
    const f = facts();
    const parse = vi.spyOn(JSON, "parse");
    try {
      expect([f.promptOf("backlog"), f.backgroundOf("backlog")]).toEqual([PROMPT, []]);
      expect(parse.mock.calls.filter(([text]) => text.includes("an ended one's"))).toEqual([]);
    } finally {
      parse.mockRestore();
    }
  });

  it("is no process read until one asks who is live, and none for an ended record", () => {
    record("prd-oven", { kind: "prd", pid: 100, headless: "true", cli: "codex" });
    record("prd-old", { kind: "prd", pid: 200, ended: STARTED });
    const f = facts();
    expect(f.seats.map((s) => [s.name, s.headless])).toEqual([
      ["prd-old", false],
      ["prd-oven", true],
    ]);
    expect(f.recordOf("prd-oven")?.pid).toBe(100);
    expect(f.seats[0].live).toBe(false);
    expect(probe).not.toHaveBeenCalled();
    expect([f.seats[1].live, f.seats[1].live, f.liveOf("prd-oven").state]).toEqual([true, true, "live"]);
    expect(probe).toHaveBeenCalledTimes(1);
  });
});
