// wait-stop.ts (RISA-2745; RISA-2838, RISA-3318): which processes are waits (by their own
// command line, never a substring), which waits a stop takes (the caller session's, or the
// orphans), and the runner over stub ps and kill.
import { describe, expect, it } from "vitest";
import { runStop, toStop, waitProcesses } from "./wait-stop.ts";

const row = (pid, ppid, command, env) => ({ pid, ppid, command, env });

describe("waitProcesses", () => {
  it("keeps the waits, old release or checkout, and drops a prompt, a shell and another messages call", () => {
    const keep = [
      "node /h/.risa/releases/v0.17.1/loops/message.mjs messages --wait --main /m",
      "node /h/loops/asks/message.mjs messages --wait --main /m",
    ];
    const drop = [
      'claude --model opus "…keep one risa messages --wait running…"',
      "/bin/bash -c risa messages --wait",
      "node /h/loops/asks/message.mjs messages --done m1",
    ];
    const rows = [...keep, ...drop].map((c, i) => row(100 + i, 1, c));
    expect(waitProcesses(rows).map((r) => r.command)).toEqual(keep);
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
    alive: (pid) => live.has(pid),
    parentOf: (pid) => parents.get(pid) ?? null,
  };
  const waits = [
    row(10, 800, WAIT, { RISA_SESSION_NAME: "slice-sample-1", RISA_SESSION_PID: "500" }),
    row(11, 800, WAIT, { RISA_SESSION_NAME: "slice-sample-1" }),
    row(12, 800, WAIT, { RISA_SESSION_NAME: "slice-sample-1", RISA_SESSION_PID: "600" }),
    row(999, 800, WAIT, { RISA_SESSION_NAME: "slice-sample-1", RISA_SESSION_PID: "500" }),
    row(20, 1, WAIT, {}),
    row(21, 700, WAIT, { RISA_SESSION_NAME: "orchestrator-sample" }),
    row(22, 800, WAIT, { RISA_SESSION_NAME: "gone", RISA_SESSION_PID: "4242" }),
    row(23, 800, WAIT, { RISA_SESSION_NAME: "backlog", RISA_SESSION_PID: "600" }),
  ];

  it("takes only the caller session's own waits, never another live session's or the caller's pid", () => {
    expect(toStop(waits, facts).map((w) => w.pid)).toEqual([10, 11]);
  });

  it("with orphans takes the waits under pid 1, under a shell under pid 1 or of a dead session", () => {
    expect(toStop(waits, { ...facts, orphans: true }).map((w) => w.pid)).toEqual([20, 21, 22]);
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
      { session: null, sessionPid: null, self: [], ...opts },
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
      { session: "slice-sample-1", sessionPid: 300 },
      { 40: {}, 41: {}, 42: { RISA_SESSION_PID: "300" } },
    );
    expect(r.code).toBe(0);
    expect(r.killed).toEqual([]);
  });
});
