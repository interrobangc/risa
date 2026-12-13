// The keep-alive's decision (keep-alive.mjs). Pure: facts in, one decision per kind out.
import { describe, expect, it } from "vitest";
import { ROTATING_GRACE_MS } from "./dispatch-pick.mjs";
import {
  KEEP_OPTIONS,
  KEPT_KINDS,
  MAX_QUICK_DEATHS,
  QUICK_DEATH_MS,
  START_GRACE_MS,
  clearKeepStops,
  hasRemoteControl,
  keepAliveDecision,
  keepAnswerAction,
  keepOpenStale,
  remoteNamesOf,
  workOffWhy,
} from "./keep-alive.mjs";
import { CAPTAINS } from "../sessions/captain.mjs";

const NOW = Date.parse("2026-11-22T12:00:00Z");
const decide = (facts = {}) => keepAliveDecision({ processes: [], now: NOW, ...facts });
const one = (facts) => decide(facts)[0];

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

  it("gives nothing for a captain-named backlog process, and opens for a dead record", () => {
    const processes = ["claude --model opus --remote-control Garrett You are the new backlog agent."];
    expect(one({ processes })).toMatchObject({ action: "none", why: "live, opened by hand" });
    expect(one({ sessions: [{ name: "backlog", live: false }] }).action).toBe("open");
    // A captain's name is only the main backlog session's: the inbox one isn't kept live by it.
    expect(decide({ processes, kinds: ["inbox"] })[0].action).toBe("open");
  });

  it("names each kind's Remote Control names: backlog's own and every captain's, the others only their own", () => {
    expect(remoteNamesOf("backlog")).toEqual(["backlog", ...CAPTAINS]);
    expect(remoteNamesOf("inbox")).toEqual(["inbox"]);
  });

  it("gives nothing for an unrecorded --remote-control backlog process", () => {
    const processes = ["claude --model opus --remote-control backlog You are the new backlog agent."];
    expect(one({ processes })).toMatchObject({ action: "none", why: "live, opened by hand" });
  });

  it("opens nothing when the process list can't be read", () => {
    expect(one({ processes: null }).action).toBe("none");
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
        processes: [],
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
    expect(inbox({ processes: ["claude --model opus --remote-control inbox You are"] })).toMatchObject({
      action: "none",
      why: "live, opened by hand",
    });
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

describe("hasRemoteControl", () => {
  it("matches a claude process under exactly that name", () => {
    expect(hasRemoteControl("claude --remote-control backlog hi", "backlog")).toBe(true);
    expect(hasRemoteControl("claude --remote-control NA-inbox hi", "inbox")).toBe(true);
    expect(hasRemoteControl("claude --remote-control NAinbox hi", "inbox")).toBe(false);
    expect(hasRemoteControl("claude --remote-control=backlog", "backlog")).toBe(true);
    expect(hasRemoteControl("/usr/local/bin/claude --model opus --remote-control backlog", "backlog")).toBe(
      true,
    );
  });

  it("doesn't match a named session, a wrapper or a prompt quoting the flag", () => {
    expect(hasRemoteControl("claude --remote-control backlog-notes hi", "backlog")).toBe(false);
    expect(hasRemoteControl("claude --remote-control backlog - notes hi", "backlog")).toBe(false);
    expect(hasRemoteControl("bash session.sh backlog -- --remote-control backlog", "backlog")).toBe(false);
    expect(hasRemoteControl("claude --remote-control prd-a see `--remote-control backlog`", "backlog")).toBe(
      false,
    );
  });

  it("counts a project-qualified name only for its own project (RISA-1230)", () => {
    const rc = (name) => `claude --remote-control ${name} --name x`;
    expect(hasRemoteControl(rc("Adm Morrow · backlog (risa)"), "backlog", "claude", "risa-console")).toBe(
      false,
    );
    expect(
      hasRemoteControl(rc("Adm Morrow · backlog (risa-console)"), "backlog", "claude", "risa-console"),
    ).toBe(true);
    expect(hasRemoteControl(rc("backlog"), "backlog", "claude", "risa-console")).toBe(true);
    expect(hasRemoteControl(rc("Adm Morrow · backlog (risa)"), "backlog", "claude", "risa")).toBe(true);
    // The old order, project before the persona.
    expect(hasRemoteControl(rc("backlog (risa) · Admiral Morrow"), "backlog", "claude", "risa-console")).toBe(
      false,
    );
    // No project asked: any suffix matches, as before.
    expect(hasRemoteControl(rc("backlog (risa)"), "backlog")).toBe(true);
    // Another project's and this one's both running: this one's counts.
    expect(
      hasRemoteControl(
        "claude --remote-control backlog (risa) x --remote-control backlog (risa-console)",
        "backlog",
        "claude",
        "risa-console",
      ),
    ).toBe(true);
  });

  it("keep-alive opens this project's session past another project's live one", () => {
    const processes = ["claude --remote-control Adm Morrow · backlog (risa) --name x"];
    const facts = { kinds: ["backlog"], processes, now: 1e12, claude: "claude" };
    expect(keepAliveDecision({ ...facts, project: "risa-console" })[0]).toMatchObject({ action: "open" });
    expect(keepAliveDecision({ ...facts, project: "risa" })[0]).toMatchObject({
      action: "none",
      why: "live, opened by hand",
    });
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
