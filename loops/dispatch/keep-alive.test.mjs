// The keep-alive's decision (keep-alive.ts). Pure: facts in, one decision per kind out.
import { describe, expect, it } from "vitest";
import { ROTATING_GRACE_MS } from "../sessions/door.ts";
import { KEPT_KINDS } from "../shared/dispatch-names.ts";
import {
  KEEP_OPTIONS,
  MAX_QUICK_DEATHS,
  QUICK_DEATH_MS,
  START_GRACE_MS,
  clearKeepStops,
  keepAliveDecision,
  keepAnswerAction,
  keepOpenStale,
  workOffWhy,
} from "./keep-alive.ts";
import { liveState } from "../sessions/liveness.ts";

const NOW = Date.parse("2026-11-22T12:00:00Z");
const decide = (facts = {}) => keepAliveDecision({ now: NOW, ...facts });
const one = (facts) => decide(facts)[0];

describe("how a kept session stands (RISA-5515)", () => {
  const CAUSES = {
    off: { off: true },
    usage: { held: "usage is limited: 97%" },
    login: { loginOut: { backlog: "the account work is logged out" } },
  };
  const live = { sessions: [{ name: "backlog", live: true }] };
  const session = (/** @type {object} */ more) => ({ sessions: [{ name: "backlog", live: false, ...more }] });

  it("is shut by its cause when down, and open under each when it is up", () => {
    for (const [cause, facts] of Object.entries(CAUSES)) {
      const down = one(facts);
      expect(down, cause).toMatchObject({ action: "none", stands: "shut", shut: { cause, why: down.why } });
      const up = one({ ...facts, ...live });
      expect([up.stands, up.shut], cause).toEqual(["open", undefined]);
    }
  });

  it("isn't said while it can't be told", () => {
    const untold = {
      starting: session({ live: true, starting: true }),
      "up while rotating": session({ live: true, rotating: true, rotatingAt: NOW - 1000 }),
      "down while rotating": session({ rotating: true, rotatingAt: NOW - 1000 }),
      "its liveness unread": session({ live: true, unknown: true }),
      "its record unread": { unread: ["backlog"] },
      stopped: { keep: { backlog: { stopped: true } } },
      asked: { keep: { backlog: { deaths: MAX_QUICK_DEATHS, asked: { id: "a1" } } } },
      "the lead unknown": { ...live, unready: { backlog: "bread's lead isn't known" } },
    };
    for (const [what, facts] of Object.entries(untold))
      for (const cause of [{}, ...Object.values(CAUSES)]) {
        const { stands, shut } = one({ ...facts, ...cause });
        expect([stands, shut], what).toEqual([undefined, undefined]);
      }
  });

  it("is elsewhere while another machine leads, whatever runs here; the inbox goes by a lease of its own", () => {
    const facts = {
      kinds: ["backlog", "inbox"],
      away: ["backlog"],
      unready: { backlog: "pantry leads bread" },
    };
    for (const more of [{}, live, CAUSES.usage]) expect(one({ ...facts, ...more }).stands).toBe("elsewhere");
    expect(decide({ ...facts, ...CAUSES.usage })[1].stands).toBe("shut");
  });

  it("is free with nothing in its way, or with the work switch off", () => {
    expect(one()).toMatchObject({ action: "open", stands: "free" });
    const work = { on: false, why: "no work here" };
    for (const cause of Object.values(CAUSES)) expect(one({ ...cause, work }).stands).toBe("free");
    expect(one({ ...live, work }).stands).toBe("open");
    // On a leased project work off leaves no lead: a session that is down is free all the same. Not so where the
    // lead can't be told.
    const unready = { backlog: "no machine leads bread yet" };
    expect(one({ ...CAUSES.usage, work, unready, vacant: ["backlog"] }).stands).toBe("free");
    expect(one({ ...CAUSES.usage, work, unready }).stands).toBeUndefined();
    expect(one({ ...live, work, unready, vacant: ["backlog"] }).stands).toBeUndefined();
  });

  it("names the usage before the login", () => {
    expect(one({ ...CAUSES.login, ...CAUSES.usage }).shut?.cause).toBe("usage");
    expect(one({ ...CAUSES.login, ...CAUSES.usage, ...CAUSES.off }).shut?.cause).toBe("off");
  });
});

describe("keepAliveDecision", () => {
  it("opens when nothing is live and it isn't paused", () => {
    expect(one()).toMatchObject({ kind: "backlog", action: "open", deaths: 0 });
  });

  it("gives nothing for a live recorded session", () => {
    expect(one({ sessions: [{ name: "backlog", live: true }] })).toMatchObject({
      action: "none",
      why: "live",
    });
  });

  it("gives nothing for a rotating record inside the grace, and opens once it has passed", () => {
    const rotating = (ago) => ({
      sessions: [{ name: "backlog", live: false, rotating: true, rotatingAt: NOW - ago }],
    });
    expect(one(rotating(ROTATING_GRACE_MS - 1)).action).toBe("none");
    expect(one(rotating(ROTATING_GRACE_MS)).action).toBe("open");
  });

  it("reads a background coordinator by its record and the daemon's row, never a process's args", () => {
    // A `claude --bg` session: its record's pid is the opener's, long gone; the daemon's row
    // names the supervised process, whose args carry no --remote-control.
    const record = {
      pid: 1000,
      started: new Date(NOW - 3_600_000).toISOString(),
      headless: "true",
      bgId: "b1",
    };
    const probe = (pid) =>
      pid === 2000 ? { state: "running", proc: { startedMs: NOW - 60_000 } } : { state: "gone" };
    const coordinator = (row) => {
      const live = liveState(record, { now: NOW, probe, daemon: () => row }).state === "live";
      return decide({ kinds: ["coordinator"], sessions: [{ name: "coordinator", live }] })[0];
    };
    expect(coordinator({ state: "live", pid: 2000 })).toMatchObject({ action: "none", why: "live" });
    expect(coordinator({ state: "gone" })).toMatchObject({ action: "open" });
  });

  it("opens nothing while a record's liveness can't be read", () => {
    expect(one({ sessions: [{ name: "backlog", live: false, unknown: true }] }).action).toBe("none");
  });

  it("gives nothing while the usage drain holds it or switched off, with the drain's why", () => {
    expect(one({ held: "usage is limited: over the cap" })).toMatchObject({
      action: "none",
      why: "usage is limited: over the cap",
    });
    expect(one({ off: true }).action).toBe("none");
  });

  it("opens a tender that signed off with risa bye while nothing holds it (a pause doesn't, RISA-2867)", () => {
    const opened = NOW - 60 * 60_000;
    const [d] = decide({
      kinds: ["tender"],
      keep: { tender: { openedAt: opened } },
      sessions: [{ name: "tender", live: false, bye: new Date(opened + 60_000).toISOString() }],
    });
    expect(d).toMatchObject({ kind: "tender", action: "open", deaths: 0 });
  });

  it("opens no kind with the repo's work switch off, saying why, and acts as now with it on", () => {
    const off = { on: false, why: `"work": false for /tmp/sample in /tmp/machine.json` };
    const ds = decide({ work: off });
    expect(ds.map((d) => [d.kind, d.action])).toEqual([
      ["backlog", "none"],
      ["inbox", "none"],
      ["tender", "none"],
    ]);
    for (const d of ds) {
      expect(d.why).toBe(workOffWhy(off));
      expect(d.why).toContain("the work switch is off");
      expect(d.why).toContain(off.why);
      expect(d.why).toContain("RISA_WORK_SELF=1");
    }
    const on = decide({ work: { on: true, why: "on by default" } });
    expect(on.map((d) => [d.kind, d.action])).toEqual([
      ["backlog", "open"],
      ["inbox", "open"],
      ["tender", "open"],
    ]);
    expect(workOffWhy({ on: true, why: "x" })).toBeNull();
    expect(workOffWhy(undefined)).toBeNull();
  });

  it("waits out the start grace after an open", () => {
    const keep = (ago) => ({ backlog: { deaths: 0, openedAt: NOW - ago } });
    expect(one({ keep: keep(START_GRACE_MS - 1) })).toMatchObject({ action: "none", why: "just opened" });
    expect(one({ keep: keep(START_GRACE_MS) })).toMatchObject({ action: "open", deaths: 1 });
  });

  it("gives the question at the third quick death, not a fourth open", () => {
    const d = one({ keep: { backlog: { deaths: MAX_QUICK_DEATHS - 1, openedAt: NOW - START_GRACE_MS } } });
    expect(d).toMatchObject({ action: "ask", deaths: MAX_QUICK_DEATHS, options: KEEP_OPTIONS });
  });

  it("reads an end after risa bye as clean: no death, and the run starts over (RISA-1494)", () => {
    const openedAt = NOW - START_GRACE_MS * 3;
    const keep = { coordinator: { deaths: MAX_QUICK_DEATHS - 1, openedAt } };
    const signed = (bye) =>
      keepAliveDecision({
        kinds: ["coordinator"],
        now: NOW,
        keep,
        sessions: [{ name: "coordinator", live: false, bye }],
      })[0];
    for (const bye of [NOW - START_GRACE_MS, new Date(NOW - START_GRACE_MS).toISOString(), openedAt])
      expect(signed(bye)).toMatchObject({
        action: "open",
        deaths: 0,
        why: "coordinator signed off (risa bye)",
      });
    // A bye from before the last open is an older session's: this end still counts.
    expect(signed(openedAt - 1)).toMatchObject({ action: "ask", deaths: MAX_QUICK_DEATHS });
    expect(signed(null)).toMatchObject({ action: "ask", deaths: MAX_QUICK_DEATHS });
  });

  it("a death after the quick window starts the count again", () => {
    const d = one({ keep: { backlog: { deaths: 2, openedAt: NOW - QUICK_DEATH_MS } } });
    expect(d).toMatchObject({ action: "open", deaths: 0 });
  });

  it("a session that outlives the quick window clears the count", () => {
    const keep = { backlog: { deaths: 2, openedAt: NOW - QUICK_DEATH_MS } };
    expect(one({ keep, sessions: [{ name: "backlog", live: true }] }).reset).toBe(true);
    const young = { backlog: { deaths: 2, openedAt: NOW - 60_000 } };
    expect(one({ keep: young, sessions: [{ name: "backlog", live: true }] }).reset).toBeUndefined();
  });

  it("gives nothing while its question is open", () => {
    const keep = { backlog: { deaths: 3, openedAt: NOW - QUICK_DEATH_MS * 2, asked: { id: "a7" } } };
    expect(one({ keep })).toMatchObject({ action: "none", why: "waits on ask a7" });
  });

  it("asks again after a dismissed question, however long ago the last open was", () => {
    const keep = { backlog: { deaths: 3, openedAt: NOW - QUICK_DEATH_MS * 2 } };
    expect(one({ keep }).action).toBe("ask");
  });

  it('"stop keeping it alive" gives nothing until the next dispatcher start', () => {
    const keep = { backlog: { stopped: true } };
    expect(one({ keep }).action).toBe("none");
    expect(one({ keep: clearKeepStops(keep) }).action).toBe("open");
  });

  it("the kinds list drives it, the inbox session among them", () => {
    expect(KEPT_KINDS).toEqual(["backlog", "inbox"]);
    const ds = decide({
      kinds: ["backlog", "inbox"],
      sessions: [{ name: "backlog", live: true }],
    });
    expect(ds.map((d) => [d.kind, d.action])).toEqual([
      ["backlog", "none"],
      ["inbox", "open"],
    ]);
  });
});

describe("the inbox session", () => {
  const inbox = (facts) => decide(facts).find((d) => d.kind === "inbox");
  it("is opened like the backlog session, beside it", () => {
    const ds = decide({ sessions: [{ name: "backlog", live: true }] });
    expect(ds.map((d) => [d.kind, d.action])).toEqual([
      ["backlog", "none"],
      ["inbox", "open"],
      ["tender", "open"],
    ]);
  });

  it("isn't opened while its directory isn't trusted, and is once it is", () => {
    const why = "its directory isn't trusted yet: run pnpm prd inbox once and accept the folder";
    expect(inbox({ unready: { inbox: why } })).toMatchObject({ action: "none", why });
    expect(decide({ unready: { inbox: why } })[0]).toMatchObject({ kind: "backlog", action: "open" });
    expect(inbox({ unready: {} }).action).toBe("open");
  });

  it("dies quickly three times, then asks, as the backlog session does", () => {
    const keep = { inbox: { deaths: MAX_QUICK_DEATHS - 1, openedAt: NOW - START_GRACE_MS } };
    expect(inbox({ keep })).toMatchObject({ action: "ask", deaths: MAX_QUICK_DEATHS });
    expect(inbox({ keep }).text).toContain("The inbox session died 3 times");
  });
});

describe("keepOpenStale", () => {
  it("lets an open through when only the pause changed, and still names an account change", () => {
    // The dispatcher state as read before and after: a pause set mid-tick (RISA-2867).
    const tick = /** @type {any} */ ({ paused: false, accountAt: "2026-01-01T00:00:00Z" });
    const paused = /** @type {any} */ ({ ...tick, paused: { why: "a break" } });
    expect(keepOpenStale(tick, paused)).toBeNull();
    expect(keepOpenStale(tick, { accountAt: "2026-01-01T01:00:00Z" })).toMatch(/account/);
  });
});

describe("keepAnswerAction", () => {
  it("reads the answers", () => {
    expect(keepAnswerAction("open again")).toBe("open");
    expect(keepAnswerAction("1")).toBe("open");
    expect(keepAnswerAction("stop keeping it alive")).toBe("stop");
    expect(keepAnswerAction("2")).toBe("stop");
    expect(keepAnswerAction("hold the topic")).toBeNull();
    expect(keepAnswerAction(null)).toBeNull();
  });
});
