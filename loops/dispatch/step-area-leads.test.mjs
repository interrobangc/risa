// The open leads of areas as the tick reads them (step-area-leads.ts): which of them the keep-alive minds, on an
// in-memory hub and a real state file, and the record one is opened with. Fictional areas.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { leadsProject, readRecord } from "../sessions/door.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { recordsHub } from "../test-support/test-hub.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { leadFields } from "./lead-door.ts";
import { readState } from "./state.ts";
import { areaLeadsStep, forgetClosed, leadsKept } from "./step-area-leads.ts";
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
 * @param {{ leads?: any[], records?: any[], live?: Set<string> | null, down?: boolean, state?: object, dryRun?: boolean }} given
 */
const take = ({ leads = [], records = [], live = new Set(), down = false, state = {}, dryRun = false }) => {
  const dir = testTempDir("area-leads-");
  const p = {
    main: dir,
    state: join(dir, "state.json"),
    requests: join(dir, "requests"),
    asks: join(dir, "asks"),
  };
  mkdirSync(p.asks);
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
    env: { ...env, HOME: dir },
    mode: { dryRun, hubDown: false },
    handed: { sessionsLiveOnHub },
  });
  const { result, lines } = takeStep(areaLeadsStep, facts, { hub });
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
    const kept = (/** @type {number} */ minutes, /** @type {boolean} */ confirmed) =>
      leadsKept([lead("tides", minutes)], /** @type {any} */ ({ ...at, confirmed: () => confirmed })).length;
    expect([kept(5, false), kept(5, true), kept(16, false)]).toEqual([0, 1, 1]);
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

it("a closed lead's open question is settled with it", () => {
  const { door, calls, state } = fakeDoor({}, /** @type {any} */ ({ keepAlive: { "lead-old": {} } }));
  forgetClosed({ "lead-old": { asked: { id: "a1" } } }, new Set(), NOW, door);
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
    expect(leadFields(lead("tides"), { model: "fable" }).model).toBe("fable");
    door.recordKept("tender");
    expect(readRecord(sessions, "tender")).toMatchObject({ kind: "tender" });
  });
});
