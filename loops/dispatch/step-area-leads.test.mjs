// The open leads of areas as the tick reads them (step-area-leads.ts): which of them the keep-alive minds, on an
// in-memory hub and a real state file, and the record one is opened with. Fictional areas.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { leadsProject, openLeads, putLead, readRecord } from "../sessions/door.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { freshHub, recordsHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { leadFields } from "./lead-door.ts";
import { readState } from "./state.ts";
import { areaLeadsStep, forgetClosed, leadsKept, standingOf } from "./step-area-leads.ts";
import { fakeDoor } from "./step-door-fixture.ts";
import { stepDoor } from "./step-door.ts";
import { takeStep } from "./step.ts";

const NOW = Date.parse("2027-01-15T12:00:00Z");
const MIN = 60_000;
const env = { RISA_CONFIG: FIXTURE_CONFIG, RISA_MACHINE_CONFIG: "", RISA_MACHINE_NAME: "galley" };
const PROJECT = leadsProject(env);
/** @returns {any} */
const lead = (/** @type {string} */ area, minutes = 60) => ({
  ...{ project: PROJECT, area, session: `lead-${area}`, model: "opus", request: `r-${area}` },
  openedAt: new Date(NOW - minutes * MIN).toISOString(),
  at: new Date(NOW - minutes * MIN).toISOString(),
});

/**
 * One take of the step.
 * @param {{ leads?: any[], records?: any[], live?: Set<string> | null, down?: boolean, state?: object, dryRun?: boolean, requests?: any[], url?: string }} given
 * URL: a real hub's, which the step then reads and writes, LEADS being the rows put there before.
 */
const take = ({
  leads = [],
  records = [],
  live = new Set(),
  down = false,
  state = {},
  dryRun = false,
  requests = [],
  url = "",
}) => {
  const dir = testTempDir("area-leads-");
  const p = {
    main: dir,
    state: join(dir, "state.json"),
    requests: join(dir, "requests"),
    asks: join(dir, "asks"),
  };
  mkdirSync(p.asks);
  mkdirSync(p.requests);
  for (const r of requests)
    writeFileSync(join(p.requests, `${r.id}.json`), JSON.stringify({ requestedAt: "2027-01-15", ...r }));
  writeFileSync(p.state, JSON.stringify(state));
  const store = recordsHub();
  for (const l of leads) store.set("area-lead", `${PROJECT}/${l.area}`, l);
  const hub = (/** @type {string} */ op, /** @type {any} */ args) => {
    if (down) throw new Error("the hub's answer is odd");
    return store.hub(op, args);
  };
  const sessionsLiveOnHub = vi.fn(() => live);
  const facts = /** @type {any} */ ({
    p,
    g: { records, facts: { now: NOW, sessions: records.map((r) => ({ name: r.name, live: r.live })) } },
    env: { ...env, HOME: dir, ...(url ? { RISA_HUB_URL: url } : {}) },
    mode: { dryRun, hubDown: false },
    handed: { sessionsLiveOnHub },
  });
  const { result, lines } = takeStep(areaLeadsStep, facts, { hub: url ? null : hub });
  const why = Object.fromEntries((result?.kept ?? []).map((k) => [k.lead.area, k.elsewhere]));
  return {
    result,
    lines,
    why,
    asked: sessionsLiveOnHub.mock.calls.length,
    keep: readState(p.state).keepAlive,
  };
};

describe("the open leads a tick reads", () => {
  it("are this project's, with the hub's sessions asked for once and only when one is down here", () => {
    const up = [{ name: "lead-tides", live: true, record: { role: "lead" } }];
    const here = take({ leads: [lead("tides")], records: up });
    expect([here.why, here.asked]).toEqual([{ tides: null }, 0]);
    const down = take({ leads: [lead("tides"), lead("piers"), lead("locks")], records: up });
    expect([down.why, down.asked]).toEqual([{ tides: null, piers: null, locks: null }, 1]);
  });

  it("aren't opened while live on another machine, or while that can't be read", () => {
    const leads = [lead("tides"), lead("piers")];
    const away = take({ leads, live: new Set(["lead-tides"]) });
    expect([away.why.tides, away.why.piers]).toEqual([expect.stringContaining("another machine"), null]);
    const unread = take({ leads, live: null });
    expect(Object.values(unread.why)).toEqual([expect.any(String), expect.any(String)]);
  });

  it("can't be read: none is opened, and it is said", () => {
    const { result, lines } = take({ leads: [lead("tides")], down: true });
    expect([result, lines.length]).toEqual([null, 1]);
  });

  it("leaves one just asked for to the start watch, until it is confirmed or late", () => {
    const at = { up: new Set(), liveOnHub: () => new Set(), now: NOW };
    const kept = (/** @type {number} */ minutes, /** @type {object} */ request) => {
      const standing = (/** @type {any} */ _l, /** @type {boolean} */ late) =>
        standingOf(/** @type {any} */ (request), { here: "galley", late });
      return leadsKept([lead("tides", minutes)], { ...at, standing }).length;
    };
    const confirmedAt = new Date(NOW).toISOString();
    const [here, away] = ["galley", "skiff"].map((machine) => ({ state: "opened", machine }));
    expect([kept(5, { ...here, confirmedAt }), kept(5, away), kept(16, away)]).toEqual([1, 0, 1]);
    // This machine's own is its watch's however late: after a long outage the watch settles it, not the keep-alive.
    expect([kept(16, here), kept(600, { ...here, state: "pending" })]).toEqual([0, 0]);
    expect(kept(600, { ...here, state: "failed" })).toBe(0);
    // Refused but up after all: until that is said, only the machine that asked may take the row for one left behind.
    const refused = (/** @type {object} */ r) =>
      standingOf(/** @type {any} */ ({ ...r, state: "refused" }), { here: "galley", late: true });
    expect([refused(here), refused(away)]).toEqual(["none", "starting"]);
    expect(refused({ ...away, liveToldAt: confirmedAt })).toBe("kept");
    expect([kept(5, undefined), kept(600, undefined)]).toEqual([0, 1]);
  });

  describe("on a migrated hub", () => {
    const root = tempDir("area-leads-hub-");
    /** @type {Awaited<ReturnType<typeof freshHub>>} */ let real;
    beforeAll(async () => {
      real = await freshHub(join(root, "hub"));
    });
    afterAll(async () => {
      await real?.drop();
      removeTemp(root);
    });

    it("takes back the row of one whose request was given up or withdrawn, on a real run alone", () => {
      const { url } = real;
      const at = { env: { ...env, HOME: root, RISA_HUB_URL: url } };
      const requests = [
        ["r1", "tides", { state: "failed" }],
        ["r2", "piers", { state: "opened", confirmedAt: "x" }],
        ["r3", "locks", { state: "cancelled" }],
      ].map(([id, name, how]) => {
        const { at: _at, ...row } = lead(String(name));
        expect(putLead({ ...row, request: String(id) }, at)).toBe(true);
        return { id, name, session: `lead-${name}`, role: "lead", .../** @type {object} */ (how) };
      });
      const rows = () => openLeads(PROJECT, at).map((l) => l.area);

      expect(take({ requests, url, dryRun: true }).lines).toEqual([]);
      expect(rows()).toEqual(["locks", "piers", "tides"]);
      const { why } = take({ requests, url });
      expect(why).toEqual({ piers: null });
      expect(rows()).toEqual(["piers"]);
    });
  });

  it("says another kind's live session of a lead's name", () => {
    const records = [{ name: "lead-tides", live: true, record: { kind: "backlog" } }];
    expect(take({ leads: [lead("tides")], records }).lines.join()).toContain("lead-tides");
  });

  it("forgets the deaths of one that was closed, and no other session's", () => {
    const keepAlive = { "lead-old": { deaths: 2 }, "lead-tides": { deaths: 1 }, backlog: { deaths: 1 } };
    const leads = [lead("tides")];
    expect(Object.keys(take({ leads, state: { keepAlive } }).keep ?? {})).toEqual(["lead-tides", "backlog"]);
    expect(Object.keys(take({ leads, state: { keepAlive }, dryRun: true }).keep ?? {})).toHaveLength(3);
    expect(Object.keys(take({ leads, state: { keepAlive }, down: true }).keep ?? {})).toHaveLength(3);
  });
});

it("a lead's stop, deaths and question don't pass to the one that replaced it, and stay its own till then (RISA-5971)", () => {
  const keepAlive = {
    "lead-tides": { stopped: true, request: "r-old" },
    "lead-piers": { stopped: true, request: "r-piers" },
    // An older release's entry, taken for the open lead's.
    "lead-locks": { deaths: 2 },
  };
  const { keep } = take({ leads: ["tides", "piers", "locks"].map((a) => lead(a)), state: { keepAlive } });
  expect(keep).toEqual({
    "lead-piers": { stopped: true, request: "r-piers" },
    "lead-locks": { deaths: 2, request: "r-locks" },
  });
  const { door, calls, state } = fakeDoor({}, /** @type {any} */ ({ keepAlive: { "lead-old": {} } }));
  forgetClosed(
    { "lead-old": { asked: { id: "a1" }, request: "r1" } },
    new Map([["lead-old", "r2"]]),
    NOW,
    door,
  );
  expect([calls, state.keepAlive]).toEqual([[["settle", "a1"]], {}]);
});

it("a closed lead's open question is settled with it", () => {
  const { door, calls, state } = fakeDoor({}, /** @type {any} */ ({ keepAlive: { "lead-old": {} } }));
  forgetClosed({ "lead-old": { asked: { id: "a1" } } }, new Map(), NOW, door);
  expect([calls, state.keepAlive]).toEqual([[["settle", "a1"]], {}]);
});

describe("the record a lead is opened with", () => {
  it("is its row's on a machine that never ran it, and keeps the model it last ran on", () => {
    const sessions = testTempDir("lead-record-");
    const door = stepDoor(/** @type {any} */ ({ p: { sessions }, g: {}, env, handed: {} }));
    door.recordKept("lead-tides", lead("tides"));
    expect(readRecord(sessions, "lead-tides")).toMatchObject({
      ...{ kind: "backlog", role: "lead", remote: "lead - tides", model: "opus", managed: true },
    });
    const last = { model: "fable", leadRequest: "r-tides" };
    expect(leadFields(lead("tides"), last).model).toBe("fable");
    // An earlier lead's of the area lends it nothing.
    expect(leadFields(lead("tides"), { ...last, leadRequest: "r-old", cli: "codex" })).toMatchObject({
      model: "opus",
      cli: undefined,
      leadRequest: "r-tides",
    });
    // What it was asked for with comes back with it (RISA-6379).
    const asked = { ...lead("tides"), effort: "high", here: "galley" };
    expect(leadFields(asked, last)).toMatchObject({ effort: "high", leadHere: "galley" });
    door.recordKept("tender");
    expect(readRecord(sessions, "tender")).toMatchObject({ kind: "tender" });
  });
});
