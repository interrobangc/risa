// wait-stop.ts (RISA-2745; RISA-2838, RISA-3318): which processes are waits (by their own
// command line, never a substring), which waits a stop takes (the caller session's, or the
// orphans), and the runner over stub ps and kill.
import { describe, expect, it } from "vitest";
import { isAsksWatch, projectOf, runStop, toStop, waitProcesses } from "./wait-stop.ts";

const row = (pid, ppid, command, env) => ({ pid, ppid, command, env });

describe("waitProcesses", () => {
  it("keeps the waits, old release or checkout, and drops a prompt, a shell and another messages call", () => {
    const keep = [
      "node /h/.risa/releases/v0.17.1/loops/message.mjs messages --wait --main /m",
      "node /h/loops/asks/message.mjs messages --wait --main /m",
    ];
    keep.push("node /h/loops/sessions/wait-any.ts --main /m");
    const drop = [
      'claude --model opus "…keep one risa messages --wait running…"',
      "/bin/bash -c risa messages --wait",
      "node /h/loops/asks/message.mjs messages --done m1",
    ];
    const rows = [...keep, ...drop].map((c, i) => row(100 + i, 1, c));
    expect(waitProcesses(rows).map((r) => r.command)).toEqual(keep);
  });

  it("keeps a wait on this release's front and on an older one's message.ts", () => {
    const waits = ["commands/message-front.ts", "asks/message.ts"].map(
      (file) => `node /h/loops/${file} messages --wait --main /m`,
    );
    expect(waitProcesses(waits.map((c) => row(100, 1, c))).map((r) => r.command)).toEqual(waits);
  });
});

describe("toStop", () => {
  const WAIT = "node /h/loops/asks/message.mjs messages --wait --main /m";
  const live = new Set([500, 600]);
  // 700 is a shell whose parent is pid 1; 800 a shell under a live session
  const parents = new Map([
    [700, 1],
    [800, 600],
  ]);
  const facts = {
    self: [999],
    session: "slice-sample-1",
    sessionPid: 500,
    project: "/p/sample/.loops/.sessions",
    alive: (pid) => live.has(pid),
    parentOf: (pid) => parents.get(pid) ?? null,
  };
  const mine = { RISA_SESSIONS_DIR: "/p/sample/.loops/.sessions" };
  const waits = [
    row(10, 800, WAIT, { ...mine, RISA_SESSION_NAME: "slice-sample-1", RISA_SESSION_PID: "500" }),
    row(11, 800, WAIT, { ...mine, RISA_SESSION_NAME: "slice-sample-1" }),
    row(12, 800, WAIT, { ...mine, RISA_SESSION_NAME: "slice-sample-1", RISA_SESSION_PID: "600" }),
    row(999, 800, WAIT, { ...mine, RISA_SESSION_NAME: "slice-sample-1", RISA_SESSION_PID: "500" }),
    row(20, 1, WAIT, {}),
    row(21, 700, WAIT, { RISA_SESSION_NAME: "orchestrator-sample" }),
    row(22, 800, WAIT, { RISA_SESSION_NAME: "gone", RISA_SESSION_PID: "4242" }),
    row(23, 800, WAIT, { RISA_SESSION_NAME: "backlog", RISA_SESSION_PID: "600" }),
  ];

  it("takes only the caller session's own waits, never another live session's or the caller's pid", () => {
    expect(toStop(waits, facts).map((w) => w.pid)).toEqual([10, 11]);
  });

  it("takes a same-named headless wait only from the caller's project, never one with no project", () => {
    const headless = [
      row(30, 800, WAIT, { RISA_SESSION_NAME: "prd-fixes", RISA_SESSION_PID: "", ...mine }),
      row(31, 800, WAIT, {
        RISA_SESSION_NAME: "prd-fixes",
        RISA_SESSION_PID: "",
        RISA_SESSIONS_DIR: "/p/other/.loops/.sessions",
      }),
      row(32, 800, WAIT, { RISA_SESSION_NAME: "prd-fixes", RISA_SESSION_PID: "" }),
      row(33, 800, WAIT, { RISA_SESSION_NAME: "prd-fixes", RISA_MAIN: "/p/sample/" }),
      row(34, 800, WAIT, { RISA_SESSION_NAME: "prd-fixes", RISA_MAIN: "/p/other" }),
    ];
    const pick = toStop(headless, { ...facts, session: "prd-fixes", sessionPid: null });
    expect(pick.map((w) => w.pid)).toEqual([30, 33]);
    expect(toStop(headless, { ...facts, session: "prd-fixes", sessionPid: null, project: null })).toEqual([]);
  });

  it("reads a project from RISA_SESSIONS_DIR, else RISA_MAIN's records folder, else none", () => {
    expect(projectOf({ RISA_SESSIONS_DIR: "/p/a/.sessions/", RISA_MAIN: "/p/b" })).toBe("/p/a/.sessions");
    expect(projectOf({ RISA_MAIN: "/p/b" })).toBe("/p/b/.loops/.sessions");
    expect(projectOf({ RISA_SESSIONS_DIR: "", RISA_MAIN: "" })).toBeNull();
  });

  it("with orphans takes a wait under pid 1 or of a dead session, never one whose session is live or unknown", () => {
    expect(toStop(waits, { ...facts, orphans: true }).map((w) => w.pid)).toEqual([20, 22]);
    // A headless session's claude right under pid 1 (RISA-4069): its live CLAUDE_PID keeps its wait.
    const headless = row(24, 700, WAIT, { RISA_SESSION_NAME: "plan-sample", CLAUDE_PID: "600" });
    expect(toStop([headless], { ...facts, orphans: true })).toEqual([]);
  });

  it("never takes a wait of another Claude process as the caller's own, even under its session name", () => {
    const named = { ...mine, RISA_SESSION_NAME: "slice-sample-1" };
    const own = [
      row(40, 800, WAIT, { ...named, CLAUDE_PID: "500" }),
      row(41, 800, WAIT, { ...named, CLAUDE_PID: "600" }),
    ];
    expect(toStop(own, { ...facts, claudePid: 500 }).map((w) => w.pid)).toEqual([40]);
  });
});

describe("runStop", () => {
  const ps = [
    "  1     0 /sbin/launchd",
    " 40     1 node /h/.risa/releases/v0.17.1/loops/message.mjs messages --wait --main /m",
    " 41     1 node /h/.risa/releases/v0.16.0/loops/message.mjs messages --wait --main /m",
    " 42   300 node /h/loops/asks/message.mjs messages --wait --main /m",
    "300   200 claude --model opus keep one risa messages --wait running",
  ].join("\n");
  const run = (opts, envs) => {
    const killed = [];
    const out = [];
    const err = [];
    const code = runStop(
      { session: null, sessionPid: null, project: null, self: [], ...opts },
      {
        ps: () => ps,
        env: (pid) => envs[pid] ?? null,
        kill: (pid, signal) => killed.push([pid, signal]),
        alive: (pid) => pid === 300,
        out: (l) => out.push(l),
        err: (l) => err.push(l),
      },
    );
    return { code, killed, out, err };
  };

  it("signals exactly the chosen pids with SIGTERM and skips, naming it, one whose env can't be read", () => {
    const r = run({ orphans: true }, { 40: { HOME: "/h" }, 42: { RISA_SESSION_PID: "300" } });
    expect(r.code).toBe(0);
    expect(r.killed).toEqual([[40, "SIGTERM"]]);
    expect(r.err.join("\n")).toContain("41");
    expect(r.out[0]).toContain("v0.17.1");
  });

  it("exits 0 with nothing to stop", () => {
    const r = run(
      { session: "slice-sample-1", sessionPid: 300, project: "/p/sample/.loops/.sessions" },
      { 40: {}, 41: {}, 42: { RISA_SESSION_PID: "300" } },
    );
    expect(r.code).toBe(0);
    expect(r.killed).toEqual([]);
  });

  it("refuses the own-waits stop from a shell with neither a session name nor a Claude pid", () => {
    const r = run({}, {});
    expect(r.code).toBe(1);
    expect(r.killed).toEqual([]);
  });

  it("refuses the own-waits stop from a shell that names no project", () => {
    const r = run({ session: "slice-sample-1" }, {});
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain("no project");
    expect(r.killed).toEqual([]);
  });
});

// RISA-4347: a rotated or ended session's `asks --watch` is reaped by the same owner test.
describe("asks --watch", () => {
  const WATCH = "node /h/.risa/releases/v0.27.1/loops/asks/ask.ts asks --watch";
  const WAIT = "node /h/loops/asks/message.ts messages --wait --main /m";

  it("is a watch by its own command line, never a shell or prompt naming it", () => {
    expect(isAsksWatch(WATCH)).toBe(true);
    expect(isAsksWatch("node /h/loops/ask.mjs asks --watch")).toBe(true);
    expect(isAsksWatch("node /h/loops/commands/ask-front.ts asks --watch")).toBe(true);
    expect(isAsksWatch("node /h/loops/commands/ask-front.ts asks --relay")).toBe(false);
    expect(isAsksWatch("/bin/bash -c eval 'risa asks --watch'")).toBe(false);
    expect(isAsksWatch('claude "keep risa asks --watch running"')).toBe(false);
    expect(isAsksWatch("node /h/loops/asks/ask.ts asks --list")).toBe(false);
    const rows = [row(1, 1, WATCH), row(2, 1, WAIT)];
    expect(waitProcesses(rows).map((r) => r.pid)).toEqual([2]);
    expect(waitProcesses(rows, { watches: true }).map((r) => r.pid)).toEqual([1, 2]);
  });

  // A fake process table: 300 is a live session's claude, 400 a gone one's.
  const ps = [
    "  1     0 /sbin/launchd",
    ` 50   300 ${WATCH}`,
    ` 51   900 ${WATCH}`,
    ` 52   300 ${WAIT}`,
    ` 53   900 ${WAIT}`,
    "300     1 claude --model opus",
  ].join("\n");
  const envs = {
    50: { RISA_SESSION_NAME: "backlog", CLAUDE_PID: "300" },
    51: { RISA_SESSION_NAME: "backlog", CLAUDE_PID: "400" },
    52: { RISA_SESSION_NAME: "backlog", CLAUDE_PID: "300" },
    53: { RISA_SESSION_NAME: "backlog", CLAUDE_PID: "400" },
  };
  const run = (opts) => {
    const killed = [];
    const code = runStop(
      { session: null, sessionPid: null, project: null, self: [], ...opts },
      {
        ps: () => ps,
        env: (pid) => envs[pid] ?? null,
        kill: (pid) => killed.push(pid),
        alive: (pid) => pid === 300,
        out: () => {},
        err: () => {},
      },
    );
    return { code, killed };
  };

  it("--orphans stops a watch whose session is gone and leaves one whose session is live", () => {
    expect(run({ orphans: true })).toEqual({ code: 0, killed: [51, 53] });
  });

  it("the own-waits stop leaves the session's watch, its listener", () => {
    expect(run({ claudePid: 300 })).toEqual({ code: 0, killed: [52] });
  });

  it("--owner (bye's close, rotate's end) stops exactly that session's waits and watch", () => {
    expect(run({ owner: 300 })).toEqual({ code: 0, killed: [50, 52] });
    expect(run({ owner: 400 })).toEqual({ code: 0, killed: [51, 53] });
    expect(run({ owner: 777 })).toEqual({ code: 0, killed: [] });
  });
});

describe("bye's close", () => {
  it("stops the caller's own waits and watch through wait-stop --owner with its session pid", async () => {
    const { stopOwnWaits } = await import("../sessions/bye.ts");
    const calls = [];
    stopOwnWaits(4242, (bin, args) => {
      calls.push(args);
      return { status: 0 };
    });
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toMatch(/\/commands\/message-wait-stop\.ts$/);
    expect(calls[0].slice(1)).toEqual(["--owner", "4242"]);
  });
});
