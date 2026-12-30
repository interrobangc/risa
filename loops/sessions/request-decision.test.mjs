// What a tick does with the oldest session request (request-decision.ts), from values alone: no records, no
// files, no dispatcher state. All fictional.
import { describe, expect, it } from "vitest";
import { ROTATING_GRACE_MS } from "./liveness.ts";
import { backlogRemoteOf, requestDecision } from "./request-decision.ts";

const NOW = Date.parse("2026-11-22T12:00:00Z");
/** How long an opened request holds its name, as the caller has it. */
const GRACE_MS = 90_000;

const req = (id, name, extra = {}) => ({
  id,
  kind: "backlog",
  name,
  session: `backlog-${name}`,
  remote: `backlog - ${name}`,
  model: "opus",
  brief: null,
  from: null,
  requestedAt: new Date(NOW - 60_000).toISOString(),
  state: "pending",
  ...extra,
});
const live = (name, extra = {}) => ({ name, kind: "backlog", interactive: false, live: true, ...extra });
const decide = (facts) => requestDecision({ processes: [], now: NOW, startGraceMs: GRACE_MS, ...facts });

describe("a process line", () => {
  it("reads a claude process's backlog Remote Control name", () => {
    expect(backlogRemoteOf("claude --remote-control backlog You are")).toBe("backlog");
    expect(backlogRemoteOf("claude --remote-control backlog - tasks You are")).toBe("backlog-tasks");
    expect(backlogRemoteOf("claude --remote-control NA-backlog - tasks You are")).toBe("backlog-tasks");
    expect(backlogRemoteOf("claude --remote-control NA-Garrett You are")).toBe("backlog");
    expect(backlogRemoteOf("claude --remote-control=backlog-tasks You are")).toBe("backlog-tasks");
    expect(backlogRemoteOf("claude --remote-control prd-a You are")).toBeNull();
    expect(backlogRemoteOf("vim --remote-control backlog")).toBeNull();
    expect(backlogRemoteOf("claude You could pass `--remote-control backlog`")).toBeNull();
  });

  it("reads a lead's", () => {
    expect(backlogRemoteOf("claude --remote-control lead - tides You are")).toBe("lead-tides");
  });

  it("reads a captain's Remote Control name as the main backlog session's", () => {
    expect(backlogRemoteOf("claude --model opus --remote-control Picard You are")).toBe("backlog");
    expect(backlogRemoteOf("claude --remote-control=Kirk")).toBe("backlog");
    expect(backlogRemoteOf("claude --remote-control Picardy You are")).toBeNull();
    expect(backlogRemoteOf("vim --remote-control Picard")).toBeNull();
  });
});

describe("the decision", () => {
  it("counts no lead toward the limit, and holds none by it (RISA-1427)", () => {
    const names = ["backlog", "backlog-a", "researcher-b", "lead-tides", "lead-piers"];
    const sessions = names.map((n) => live(n));
    const max = 4;
    expect(decide({ requests: [req("r1", "c")], sessions, max })).toMatchObject({ action: "open" });
    const full = [...sessions, live("task-d")];
    expect(decide({ requests: [req("r1", "c")], sessions: full, max }).action).toBe("refuse");
    const lead = req("r1", "locks", { role: "lead", session: "lead-locks", remote: "lead - locks" });
    expect(decide({ requests: [lead], sessions: full, max }).action).toBe("open");
  });

  it("a lead's process may be another project's of the same area: only a record here serves its request", () => {
    const lead = req("r1", "tides", { role: "lead", session: "lead-tides", remote: "lead - tides" });
    const processes = ["claude --remote-control lead - tides You are"];
    expect(decide({ requests: [lead], processes }).action).toBe("open");
    const sessions = [live("lead-tides", { role: "lead" })];
    expect(decide({ requests: [lead], processes, sessions }).action).toBe("serve");
  });

  it("takes the oldest pending request", () => {
    const d = decide({ requests: [req("r1", "old"), req("r2", "new")] });
    expect(d).toMatchObject({ action: "open", request: { id: "r1" } });
  });

  it("skips settled requests: an opened or refused one is never taken again", () => {
    const requests = [
      req("r1", "a", { state: "opened", doneAt: new Date(NOW - 3_600_000).toISOString() }),
      req("r2", "b", { state: "refused", doneAt: new Date(NOW).toISOString() }),
    ];
    expect(decide({ requests }).action).toBe("none");
    expect(decide({ requests: [...requests, req("r3", "c")] })).toMatchObject({ request: { id: "r3" } });
  });

  // RISA-2547: a pause held every request, though a request is a session asked for by name.
  it("opens the oldest pending request with no pause input; an unreadable process list takes nothing", () => {
    const requests = [req("r1", "a")];
    expect(decide({ requests })).toMatchObject({ action: "open", request: { id: "r1" } });
    expect(decide({ requests, processes: null }).action).toBe("none");
  });

  it("refuses a pending request with the repo's work switch off, saying why, and opens it with it on", () => {
    const requests = [req("r1", "a")];
    const workOff = "the work switch is off";
    expect(decide({ requests, workOff })).toEqual({ action: "refuse", request: requests[0], why: workOff });
    expect(decide({ requests: [], workOff }).action).toBe("none");
    expect(decide({ requests, workOff: null })).toMatchObject({ action: "open", request: { id: "r1" } });
  });

  // RISA-4453: a request for the very session already running was refused, and its wait exited 1.
  it("serves a name already up, recorded or by hand; refuses one rotating or just opened", () => {
    const requests = [req("r2", "a")];
    const refused = { action: "refuse" };
    const served = { action: "serve", request: { id: "r2" } };
    expect(decide({ requests, sessions: [live("backlog-a")] })).toMatchObject(served);
    expect(decide({ requests, processes: ["claude --remote-control backlog - a Hi"] })).toMatchObject(served);
    // A researcher's process is found by its own title, and is no backlog session of that name.
    const processes = ["claude --remote-control researcher - a Hi"];
    const researcher = req("r3", "a", {
      role: "researcher",
      session: "researcher-a",
      remote: "researcher - a",
    });
    expect(decide({ requests: [researcher], processes })).toMatchObject({ action: "serve" });
    expect(decide({ requests, processes })).toMatchObject({ action: "open" });
    expect(
      decide({
        requests,
        sessions: [live("backlog-a", { live: false, rotating: true, rotatingAt: NOW - 1000 })],
      }),
    ).toMatchObject(refused);
    const opened = req("r1", "a", { state: "opened", doneAt: new Date(NOW - 1000).toISOString() });
    expect(decide({ requests: [opened, ...requests] })).toMatchObject(refused);
  });

  it("refuses a name whose live session has another mark or role, saying what it is, and serves a match (RISA-5728)", () => {
    const ask = (/** @type {object} */ asked, /** @type {object} */ is) =>
      decide({ requests: [req("r2", "a", asked)], sessions: [live("backlog-a", is)] });
    const [marked, unmarked] = [{ interactive: true }, { interactive: false }];
    const researcher = { role: "researcher" };
    expect(ask(marked, { ...unmarked, ...researcher })).toMatchObject({ action: "refuse" });
    for (const [asked, is, says] of /** @type {[object, object, RegExp][]} */ ([
      [{ ...researcher, ...marked }, { ...researcher, ...unmarked }, /live as an unmarked researcher/],
      [researcher, { ...researcher, ...marked }, /live as an interactive researcher/],
      [{}, researcher, /live as an unmarked researcher/],
      // From before the marks: it still talks to the user.
      [{}, { interactive: undefined }, /live as an interactive backlog session/],
    ])) {
      const d = ask(asked, is);
      expect(d.action).toBe("refuse");
      expect(d.why).toMatch(says);
    }
    expect(ask({ ...researcher, ...marked }, { ...researcher, ...marked }).action).toBe("serve");
    expect(ask(researcher, researcher).action).toBe("serve");
  });

  it("leaves one asked of the coordinator alone", () => {
    expect(decide({ requests: [req("r1", "a", { state: "asked" })] }).action).toBe("none");
  });

  it("a name is free again once its session ended, its rotation expired or its start grace passed", () => {
    const requests = [req("r2", "a")];
    expect(decide({ requests, sessions: [live("backlog-a", { live: false })] }).action).toBe("open");
    expect(
      decide({
        requests,
        sessions: [
          live("backlog-a", { live: false, rotating: true, rotatingAt: NOW - ROTATING_GRACE_MS - 1 }),
        ],
      }).action,
    ).toBe("open");
    const opened = req("r1", "a", {
      state: "opened",
      doneAt: new Date(NOW - GRACE_MS - 1).toISOString(),
    });
    expect(decide({ requests: [opened, ...requests] }).action).toBe("open");
  });

  it("the limit counts every live backlog-kind session, default and by hand included", () => {
    const requests = [req("r1", "new")];
    const facts = {
      requests,
      max: 3,
      sessions: [live("backlog"), live("backlog-x"), { name: "prd-a", kind: "prd", live: true }],
    };
    expect(decide(facts).action).toBe("open");
    const full = decide({ ...facts, processes: ["claude --remote-control backlog - byhand Hi"] });
    expect(full).toMatchObject({ action: "refuse", why: "3 backlog sessions are live, the limit is 3" });
  });

  it("counts a record and its own process once, and a second process under one name twice", () => {
    const requests = [req("r1", "new")];
    const sessions = [live("backlog")];
    const one = ["claude --remote-control backlog Hi"];
    expect(decide({ requests, sessions, processes: one, max: 2 }).action).toBe("open");
    expect(decide({ requests, sessions, processes: [...one, ...one], max: 2 }).action).toBe("refuse");
  });

  it("tells a captain-named main session from backlog-<name> ones: its record and process count once", () => {
    const requests = [req("r1", "new")];
    const captain = ["claude --remote-control Riker Hi"];
    // Its process alone holds backlog, so it counts toward the limit, not as a request's name.
    expect(decide({ requests, processes: captain, max: 1 })).toMatchObject({
      action: "refuse",
      why: "1 backlog sessions are live, the limit is 1",
    });
    expect(decide({ requests, sessions: [live("backlog")], processes: captain, max: 2 }).action).toBe("open");
    // It never holds a backlog-<name>: a request beside it opens.
    expect(decide({ requests: [req("r2", "riker")], processes: captain, max: 3 }).action).toBe("open");
  });

  it("the limit counts researcher and task sessions as backlog ones", () => {
    const requests = [req("r1", "new", { role: "task" })];
    const sessions = [live("backlog-tides", { role: "researcher" })];
    const processes = ["claude --remote-control backlog - ship-v1 Hi"];
    expect(decide({ requests, sessions, processes, max: 2 })).toMatchObject({
      action: "refuse",
      why: "2 backlog sessions are live, the limit is 2",
    });
    expect(decide({ requests, sessions, processes, max: 3 }).action).toBe("open");
  });

  it("a session still starting counts toward the limit", () => {
    const d = decide({ requests: [req("r1", "new")], starting: ["backlog"], max: 1 });
    expect(d).toMatchObject({ action: "refuse", why: "1 backlog sessions are live, the limit is 1" });
  });
});
