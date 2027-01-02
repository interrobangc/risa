// The keep-alive's acts (step-keep-alive.ts, tender-wait-step.ts) on a fake
// door: no folder, no process. The decision is keep-alive.test.mjs's, whole ticks of it
// dispatch-keep-alive.test.mjs's.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { listAsks } from "../attention/door.ts";
import { recordsNow, sessionFacts } from "./facts-sessions.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { projectFolder } from "../test-support/transcripts.ts";
import { keptModel } from "../sessions/door.ts";
import { KEEP_SESSION } from "../shared/dispatch-names.ts";
import { fakeDoor } from "./step-door-fixture.ts";
import {
  actOnInbox,
  actOnKept,
  inboxProgram,
  inboxReport,
  keepAliveStep,
  toldNow,
} from "./step-keep-alive.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { thisMachine } from "../store/live-backend.ts";
import { leadAgainStep, leadStep } from "./step-lead.ts";
import { takeStep } from "./step.ts";
import { LIST } from "./tick-list.ts";
import { seatsBy } from "./step-seats-fixture.ts";
import { actOnWait, tenderWait } from "./tender-wait-step.ts";

const NOW = Date.parse("2027-01-15T12:00:00Z");
const tick = { accountAt: "t1" };
/** @param {any[]} decisions @param {{ answers?: Parameters<typeof fakeDoor>[0], keepAlive?: any, limit?: any, told?: any, seated?: boolean }} [more] */
const keep = (decisions, { answers = {}, keepAlive = {}, limit = null, told, seated = false } = {}) => {
  const fake = fakeDoor({ accountAt: "t1", ...answers }, { keepAlive, ...(told ? { modelTold: told } : {}) });
  /** @type {string[]} */ const lines = [];
  const facts = { now: NOW, tick, spent: () => limit, told, seated };
  const acted = actOnKept(decisions, facts, fake.door, (l) => lines.push(l));
  const { keepAlive: kept, modelTold } = /** @type {any} */ (fake.state);
  return { acted, lines, calls: fake.calls, keepAlive: kept, modelTold };
};
const names = (/** @type {unknown[][]} */ calls) => calls.map(([name]) => name);
const open = { kind: "backlog", action: "open", why: "dead", deaths: 1 };

describe("the keep-alive's act", () => {
  it("records and opens a dead session; a launch that failed keeps its entry, a death", () => {
    const opened = keep([open]);
    expect(names(opened.calls)).toEqual(["recordKept", "openKept"]);
    expect([opened.acted, opened.keepAlive.backlog]).toEqual([true, { deaths: 1, openedAt: NOW }]);
    const failed = keep([open], { answers: { outcome: { ok: false, said: "untrusted" } } });
    expect(failed.keepAlive.backlog.openedAt).toBe(NOW);
    expect(failed.lines.join()).toContain("its launch failed (untrusted), counted as a death");
  });

  it("takes its seat first, and opens under the launch that has it; one refused opens nothing and counts no death", () => {
    const { calls } = keep([open], { seated: true });
    expect(names(calls)).toEqual(["takeSeat", "recordKept", "openKept"]);
    expect(calls[2][2]).toBe(calls[0][2]);
    const not = keep([open], { seated: true, answers: { unseated: "it sits on galley" } });
    expect([not.acted, names(not.calls), not.keepAlive]).toEqual([false, ["takeSeat"], {}]);
    expect(not.lines.join()).toContain("it sits on galley");
  });

  it("opens nothing when the session came up or the account moved since the facts were read", () => {
    for (const answers of [{ up: ["backlog"] }, { accountAt: "t2" }]) {
      const { acted, calls, keepAlive } = keep([open], { answers });
      expect([acted, calls, keepAlive]).toEqual([false, [], {}]);
    }
  });

  it("asks about one that keeps dying, and notes the question", () => {
    const ask = { kind: "inbox", action: "ask", why: "dies", deaths: 3, text: "open it?", options: ["yes"] };
    const { calls, keepAlive } = keep([ask]);
    expect(calls).toEqual([
      ["ask", { topic: "inbox", text: "open it?", session: KEEP_SESSION, options: ["yes"], pinned: true }],
    ]);
    expect(keepAlive.inbox).toEqual({ deaths: 3, asked: { id: "a7" } });
    const unfiled = { failed: "down", exit: 1, said: "failed (exit 1): down" };
    const not = keep([ask], { answers: { asked: unfiled } });
    expect([not.acted, names(not.calls), not.keepAlive]).toEqual([true, ["ask"], {}]);
  });

  it("forgets the deaths of one that lived long enough", () => {
    const { acted, keepAlive } = keep([{ kind: "backlog", action: "none", why: "live", reset: true }], {
      keepAlive: { backlog: { deaths: 2 } },
    });
    expect([acted, keepAlive]).toEqual([false, {}]);
  });
});

describe("the open leads of areas (RISA-1427)", () => {
  const lead = (/** @type {string} */ area, elsewhere = null) => ({
    lead: /** @type {any} */ ({ area, session: `lead-${area}`, model: "opus", request: "r1" }),
    elsewhere,
  });
  /** A dry run's decisions, by session. @param {{ leads?: any[], state?: any, notLead?: string, sessions?: any[] }} given */
  const decided = ({ leads, state = {}, notLead, sessions = [] }) => {
    const dir = testTempDir("kept-leads-");
    writeFileSync(join(dir, "state"), JSON.stringify(state));
    const facts = /** @type {any} */ ({
      p: { state: join(dir, "state"), sessions: dir },
      g: { records: [], facts: { now: NOW, sessions, work: { on: true } } },
      env: { RISA_MACHINE_CONFIG: "", RISA_HUB_URL: "" },
      mode: { dryRun: true, notLead: notLead ?? null },
    });
    const drain = { state: "normal", why: "" };
    const none = { logins: null, inboxHeld: null, away: false, seats: seatsBy(), shared: false };
    const { decisions } = keepAliveStep.step(
      facts,
      /** @type {any} */ ({ drain, tick, ...none, leads }),
      () => {},
    );
    return Object.fromEntries(decisions.map((d) => [d.kind, d]));
  };

  it("are opened when down, each with its own row, and counted apart", () => {
    const keepAlive = { "lead-tides": { deaths: 2, openedAt: NOW - 5 * 60_000 } };
    const d = decided({ leads: [lead("tides"), lead("piers")], state: { keepAlive } });
    expect([d["lead-tides"].action, d["lead-piers"].action]).toEqual(["ask", "open"]);
    const fake = fakeDoor({ accountAt: "t1" });
    const leads = [lead("tides"), lead("piers")];
    const facts = { now: NOW, tick, spent: () => null, leads, seated: false };
    actOnKept([{ ...open, kind: "lead-piers" }], /** @type {any} */ (facts), fake.door, () => {});
    expect(fake.calls[0]).toEqual(["recordKept", "lead-piers", lead("piers").lead]);
    expect(fake.state.keepAlive?.["lead-piers"]?.request).toBe(lead("piers").lead.request);
    const gone = fakeDoor({ accountAt: "t1", leadGone: "it was closed meanwhile" });
    actOnKept([{ ...open, kind: "lead-piers" }], /** @type {any} */ (facts), gone.door, () => {});
    expect(gone.calls).toEqual([]);
  });

  it("aren't while live elsewhere, nor where another machine leads; one that is up is left", () => {
    const away = decided({ leads: [lead("tides", /** @type {any} */ ("live on another machine"))] });
    expect(away["lead-tides"]).toMatchObject({ action: "none", why: "live on another machine" });
    const others = decided({ leads: [lead("tides")], notLead: "Galileo leads" });
    expect(others["lead-tides"]).toMatchObject({ action: "none", why: "Galileo leads" });
    const up = decided({ leads: [lead("tides")], sessions: [{ name: "lead-tides", live: true }] });
    expect(up["lead-tides"].action).toBe("none");
  });

  it("kept on one machine are opened there though another leads, and nowhere else (RISA-6379)", () => {
    const pinned = (/** @type {string} */ here) => {
      const l = lead("tides");
      return { ...l, lead: { ...l.lead, here } };
    };
    const notLead = "Galileo leads";
    const here = decided({ leads: [pinned(thisMachine())], notLead });
    expect(here["lead-tides"].action).toBe("open");
    const other = decided({ leads: [pinned("skiff")] });
    expect(other["lead-tides"]).toMatchObject({
      ...{ action: "none", stands: "elsewhere" },
      why: expect.stringContaining("skiff"),
    });
  });

  it("aren't held by what is remembered of an earlier lead of the area (RISA-5971)", () => {
    const keepOf = (/** @type {string} */ request) => ({ "lead-tides": { stopped: true, request } });
    const action = (/** @type {string} */ request) =>
      decided({ leads: [lead("tides")], state: { keepAlive: keepOf(request) } })["lead-tides"].action;
    expect([action("r-old"), action(lead("tides").lead.request)]).toEqual(["open", "none"]);
  });

  it("with none, the keep-alive decides as before", () => {
    expect(decided({ leads: [] })).toEqual(decided({}));
  });
});

describe("a kept session opened on a model whose own limit is spent (RISA-5613)", () => {
  const until = NOW + 3_600_000;
  const limit = { model: "fable", until, resetsAt: until, account: "/acct/harbor" };

  it("opens, and is reported once until the limit's reset, naming /model", () => {
    const first = keep([open], { limit });
    expect(names(first.calls)).toEqual(["recordKept", "openKept", "report"]);
    expect(first.calls[2][1]).toMatchObject({ text: expect.stringContaining("/model") });
    expect(first.modelTold).toEqual([{ kind: "backlog", account: "/acct/harbor", model: "fable", until }]);
    const again = (/** @type {any[]} */ told) =>
      names(keep([open], { limit, told }).calls).includes("report");
    expect(again(first.modelTold)).toBe(false);
    expect(again([{ ...first.modelTold[0], until: NOW }])).toBe(true);
  });

  it("stays told of one limit while another model's or account's is", () => {
    let told = /** @type {any[]} */ ([]);
    const reports = [{}, { model: "opus" }, { account: "/acct/lantern" }, {}].map((over) => {
      const { calls, modelTold } = keep([open], { limit: { ...limit, ...over }, told });
      told = modelTold;
      return names(calls).includes("report");
    });
    expect(reports).toEqual([true, true, true, false]);
  });

  it("covers a reset learned after the report, and forgets a limit that ended", () => {
    const told = { kind: "backlog", account: null, model: "fable", until: NOW + 1000 };
    const learned = { model: "fable", until, resetsAt: until, at: NOW + 999 };
    expect(toldNow([told], NOW, () => learned)).toEqual([{ ...told, until }]);
    expect(toldNow([told], NOW, () => null)).toEqual([told]);
    expect(toldNow([told], NOW + 1000, () => null)).toEqual([]);
    // Learned just before the report's end, read after it: the same limit. One met after that end is new.
    expect(toldNow([told], NOW + 2000, () => learned)).toEqual([{ ...told, until }]);
    expect(toldNow([told], NOW + 2000, () => ({ ...learned, at: NOW + 1500 }))).toEqual([]);
  });

  it("says a reset only where one is known", () => {
    const said = (/** @type {number | null} */ resetsAt) =>
      /** @type {any} */ (keep([open], { limit: { ...limit, resetsAt } }).calls[2][1]).text;
    expect(said(null)).toContain("isn't known");
    expect(said(until)).not.toContain("isn't known");
  });

  it("isn't told of when it didn't open, and is told again when the report wasn't filed", () => {
    const failed = keep([open], { limit, answers: { outcome: { ok: false, said: "untrusted" } } });
    expect(names(failed.calls)).not.toContain("report");
    const unfiled = keep([open], { limit, answers: { report: "the hub is down" } });
    expect([unfiled.acted, unfiled.modelTold]).toEqual([true, undefined]);
  });

  it("is judged on the model its opener takes", () => {
    const machine = /** @type {any} */ ({ repos: [], sessions: { inboxModel: "fable" } });
    const opts = { env: { ...process.env, RISA_TENDER_MODEL: "haiku" }, machine };
    expect(keptModel("backlog", { model: "claude-fable-5-2" }, opts)).toBe("claude-fable-5-2");
    expect(keptModel("backlog", { model: "gpt-test", cli: "codex" }, opts)).toBe("gpt-test");
    expect(keptModel("inbox", { model: "opus" }, opts)).toBe("fable");
    expect(keptModel("tender", { model: "opus" }, opts)).toBe("haiku");
  });
});

describe("the inbox that can't open", () => {
  it("is judged on the program its setting's model runs on, the default one's when none can be told (RISA-5427)", () => {
    const file = join(testTempDir("inbox-program-"), "machine.json");
    const on = (/** @type {string} */ text) => {
      writeFileSync(file, text);
      /** @type {string[]} */ const lines = [];
      const cli = inboxProgram({ ...process.env, RISA_MACHINE_CONFIG: file }, (l) => lines.push(l));
      return [cli, lines.length];
    };
    const set = (/** @type {string} */ inboxModel) => JSON.stringify({ repos: [], sessions: { inboxModel } });
    expect(on(set("gpt-test"))).toEqual(["codex", 0]);
    expect(on(set("sonnet"))).toEqual(["claude", 0]);
    expect(on(set("warble-3"))).toEqual([undefined, 1]);
    expect(on("not json")).toEqual([undefined, 1]);
  });

  it("is reported once, and again after a trusted spell", () => {
    expect(inboxReport("untrusted", false)).toBe("report");
    expect(inboxReport("untrusted", true)).toBe("none");
    expect(inboxReport(null, true)).toBe("forget");
    expect(inboxReport(null, false)).toBe("none");
  });

  it("is marked reported only once the report is filed", () => {
    const filed = fakeDoor();
    expect(actOnInbox("untrusted", false, filed.door, () => {})).toBe(true);
    expect(filed.state.inboxReported).toBe(true);
    const failed = fakeDoor({ report: "the hub is down" });
    expect(actOnInbox("untrusted", false, failed.door, () => {})).toBe(false);
    expect(failed.state.inboxReported).toBeUndefined();
  });
});

describe("the tender's own wait", () => {
  const since = new Date(NOW - 6 * 60_000).toISOString();
  const at = { now: NOW, waitMs: 5 * 60_000 };

  it("is reported once past the wait, again for a new one, and forgotten when it ends", () => {
    expect(tenderWait(since, undefined, at)).toEqual({ report: since });
    expect(tenderWait(since, since, at)).toBe("none");
    expect(tenderWait(since, "earlier", at)).toEqual({ report: since });
    expect(tenderWait(since, since, { ...at, waitMs: 7 * 60_000 })).toBe("forget");
    expect(tenderWait(undefined, undefined, at)).toBe("none");
  });

  it("is marked reported only once the report is filed", () => {
    const failed = fakeDoor({ report: "the hub is down" });
    expect(actOnWait({ report: since }, failed.door, () => {})).toBe(false);
    expect(failed.state.tenderWaitReported).toBeUndefined();
  });
});

describe("a lead that stays unknown (RISA-5512)", () => {
  /** Ticks of galley's lead step, each `at(minutes, answer)`; the reports filed so far. */
  const ticks = () => {
    const dir = testTempDir("lead-unknown-");
    const [state, asks] = [join(dir, "state.json"), join(dir, "asks")];
    writeFileSync(state, "{}");
    mkdirSync(asks);
    const env = { RISA_MACHINE_NAME: "galley", RISA_CONFIG: FIXTURE_CONFIG, RISA_MACHINE_CONFIG: "" };
    return (/** @type {number} */ minutes, /** @type {any} */ answer, more = {}) => {
      const facts = /** @type {any} */ ({
        p: { main: dir, state, asks },
        g: { state: {}, facts: { now: NOW + minutes * 60_000, sessions: [], work: { on: true } } },
        env,
        mode: { dryRun: false, hubDown: false, ...more },
      });
      const home = {
        INBOX_LEAD: "inbox",
        targetOf: () => ({ project: "bakery", store: {} }),
        inboxKeeper: () => null,
        seatTick: () => answer,
        leadsNow: () => {
          throw new Error(answer.unknown);
        },
      };
      const earlier = /** @type {any} */ ({ home, hub: null });
      takeStep(leadStep, facts, earlier);
      return listAsks(asks, { all: true }).map((a) => a.text);
    };
  };
  const UNREAD = { unknown: "the marker can't be read", mend: "correct it" };

  it("is reported once when the store's marker is why", () => {
    const at = ticks();
    expect(at(0, UNREAD)).toEqual([]);
    at(10, UNREAD);
    const filed = at(30, UNREAD);
    expect(filed).toHaveLength(1);
    expect(filed[0]).toContain(UNREAD.unknown);
  });

  it("is not when the hub can't say, nor on a dry run or while the hub is out", () => {
    const at = ticks();
    at(0, { unknown: "the hub can't be reached" });
    expect(at(30, { unknown: "the hub can't be reached" })).toEqual([]);
    at(31, UNREAD);
    at(60, UNREAD, { hubDown: true });
    expect(at(61, UNREAD, { dryRun: true })).toEqual([]);
  });

  it("counts from the last tick that knew the lead", () => {
    const at = ticks();
    at(0, UNREAD);
    at(5, { holds: false, machine: "pantry" });
    at(6, UNREAD);
    expect(at(12, UNREAD)).toEqual([]);
  });
});

describe("who leads, for the steps after it (RISA-5515)", () => {
  const led = (/** @type {any} */ answer) => {
    const dir = testTempDir("lead-away-");
    const facts = /** @type {any} */ ({
      p: { main: dir, state: join(dir, "state.json"), asks: join(dir, "asks") },
      g: { state: {}, facts: { now: NOW, sessions: [], work: { on: true } } },
      env: { RISA_MACHINE_NAME: "galley", RISA_CONFIG: FIXTURE_CONFIG, RISA_MACHINE_CONFIG: "" },
      mode: { dryRun: false, hubDown: false },
    });
    const seatTick = () => {
      if (answer instanceof Error) throw answer;
      return answer;
    };
    const target = { project: "bakery", store: {} };
    const home = { INBOX_LEAD: "inbox", targetOf: () => target, inboxKeeper: () => null, seatTick };
    const now = leadStep.step(facts, /** @type {any} */ ({ home, hub: null }), () => {});
    expect(now.target).toEqual(target);
    return now.away ? "away" : now.vacant ? "vacant" : null;
  };

  it("is away only when another machine was read as the lead, vacant only when nobody was", () => {
    expect(led({ holds: false, machine: "pantry" })).toBe("away");
    expect(led({ holds: false, machine: null })).toBe("vacant");
    const others = [null, { holds: true, since: "", took: false }];
    for (const answer of [...others, { unknown: "the hub is slow" }, new Error("the row is odd")])
      expect(led(answer), JSON.stringify(answer)).toBeNull();
  });
});

describe("what the keep-alive hands on of each session (RISA-5515)", () => {
  /** Its decision on the backlog session, on a dry run at the usage limit, with RECORD as its file's text. */
  const stands = (/** @type {string | null} */ record, /** @type {any[]} */ sessions = []) => {
    const dir = testTempDir("kept-unread-");
    if (record !== null) writeFileSync(join(dir, "backlog.json"), record);
    const facts = /** @type {any} */ ({
      p: { state: join(dir, "state"), sessions: dir },
      g: { records: [], facts: { now: NOW, sessions, work: { on: true } } },
      env: { RISA_MACHINE_CONFIG: "", RISA_HUB_URL: "" },
      mode: { dryRun: true, notLead: null },
    });
    const drain = { state: "limited", why: "usage at 97%" };
    const earlier = /** @type {any} */ ({
      drain,
      logins: null,
      inboxHeld: null,
      tick,
      away: false,
      seats: seatsBy(),
    });
    const { decisions } = keepAliveStep.step(facts, earlier, () => {});
    return decisions.find((d) => d.kind === "backlog")?.stands;
  };

  it("doesn't call one down whose record is there and can't be read", () => {
    expect(stands(null)).toBe("shut");
    expect(stands("{ torn")).toBeUndefined();
    expect(stands("{}", [{ name: "backlog", live: true }])).toBe("open");
  });

  it("tells a start claim from a session that is up", () => {
    const row = {
      name: "backlog",
      record: {},
      live: false,
      unknown: false,
      starting: true,
      rotatingAt: null,
    };
    const dir = testTempDir("kept-starting-");
    const facts = (/** @type {object} */ more) =>
      sessionFacts(dir, /** @type {any} */ ([{ ...row, ...more }]), false, dir)[0];
    expect(facts({})).toMatchObject({ live: true, starting: true });
    expect(facts({ live: true, starting: false }).starting).toBeUndefined();
  });

  it("carries an orchestrator's record that can't be read as unknown, and no other file (RISA-6161)", () => {
    const dir = testTempDir("unread-records-");
    writeFileSync(join(dir, "prd-dawn.json"), "{ cut");
    writeFileSync(join(dir, "backlog.json"), "{ cut");
    writeFileSync(join(dir, "prd-dusk.json"), JSON.stringify({ kind: "prd", topic: "dusk" }));
    writeFileSync(join(dir, "prd-noon.pending"), "");
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => said.mockRestore());
    const facts = sessionFacts(dir, recordsNow(dir), false, dir);
    expect(facts.find((s) => s.name === "prd-dawn")).toMatchObject({
      live: false,
      unknown: true,
      unread: true,
    });
    expect(facts.map((s) => s.name).toSorted()).toEqual(["prd-dawn", "prd-dusk"]);
    expect(sessionFacts(join(dir, "none"), [], false, dir)).toEqual([]);
  });

  it("names a session's recorded program only where it resumes there, not where it starts afresh", () => {
    const main = testTempDir("own-program-");
    const home = join(main, "account");
    vi.stubEnv("RISA_CLAUDE_CONFIG_DIR", home);
    onTestFinished(() => void vi.unstubAllEnvs());
    const own = (/** @type {object} */ more, live = false) => {
      const record = { kind: "prd", topic: "dawn", cli: "codex", sessionId: "s-1", ...more };
      return sessionFacts(main, /** @type {any} */ ([{ name: "prd-dawn", record, live }]), false, main)[0]
        .own;
    };
    expect(own({})).toBe("codex");
    expect(own({ sessionId: undefined })).toBeUndefined();
    // On the machine's accounts it resumes only with its conversation, in the folder it opens on now.
    const claude = { cli: undefined, configDir: home };
    expect(own(claude)).toBeUndefined();
    const logs = join(home, "projects", projectFolder(join(main, ".loops", "dawn")));
    mkdirSync(logs, { recursive: true });
    writeFileSync(join(logs, "s-1.jsonl"), "{}\n");
    expect(own(claude)).toBeNull();
    expect(own({ ...claude, configDir: join(main, "other") })).toBeUndefined();
    for (const mark of [{ rotating: true }, { lander: "open" }, { idleEnd: { at: 1, why: "at rest" } }])
      expect(own(mark), JSON.stringify(mark)).toBeUndefined();
    expect(own({ rotating: true }, true)).toBe("codex");
  });

  it("names no program for a dead session whose role the machine's setting moved, and says a live one's moved (RISA-4383)", () => {
    const main = testTempDir("moved-program-");
    const of = (/** @type {any} */ agents, /** @type {object} */ more = {}, live = false) => {
      const record = { kind: "prd", topic: "dawn", cli: "codex", sessionId: "s-1", ...more };
      const rows = /** @type {any} */ ([{ name: "prd-dawn", record, live }]);
      const machine = () => /** @type {any} */ (agents && { repos: [], path: "", agents });
      const { own, moved } = sessionFacts(main, rows, false, main, {}, machine)[0];
      return { own, moved };
    };
    const stays = { own: "codex", moved: undefined };
    expect(of({})).toEqual({ own: undefined, moved: true });
    expect(of({}, {}, true)).toEqual({ own: "codex", moved: true });
    expect(of({ orchestrator: { cli: "codex", model: "gpt-role" } })).toEqual(stays);
    expect(of({}, { modelBy: "asked" })).toEqual(stays);
    expect(of(null)).toEqual(stays);
  });
});

describe("a project that shares the main backlog chat (RISA-1426)", () => {
  /** What a dry tick decides of the backlog session, SHARED or not, with SESSIONS up. */
  const decided = (/** @type {boolean} */ shared, /** @type {any[]} */ sessions = []) => {
    const dir = testTempDir("kept-shared-");
    const facts = /** @type {any} */ ({
      p: { state: join(dir, "state"), sessions: dir },
      g: { records: [], facts: { now: NOW, sessions, work: { on: true } } },
      env: { RISA_MACHINE_CONFIG: "", RISA_HUB_URL: "", RISA_KEEP_SESSIONS: "on" },
      mode: { dryRun: true, notLead: null },
    });
    const drain = { state: "normal", why: "" };
    const more = { logins: null, inboxHeld: null, tick, away: false, seats: seatsBy() };
    const { opening, decisions } = keepAliveStep.step(
      facts,
      /** @type {any} */ ({ drain, ...more, shared }),
      () => {},
    );
    return { opening, kinds: decisions.map((d) => d.kind) };
  };

  it("has no backlog session opened or minded, live or not, and its other ones kept", () => {
    for (const sessions of [[], [{ name: "backlog", kind: "backlog", live: true }]]) {
      const { opening, kinds } = decided(true, sessions);
      expect(kinds).not.toContain("backlog");
      expect(opening).toContain("tender");
    }
  });

  it("has one opened on the first tick it no longer shares it", () => {
    expect(decided(false).opening).toContain("backlog");
  });
});

describe("a throw once the lease has its answer (RISA-5483)", () => {
  it("leaves this machine the lead it is: the notice, the inbox's lease and the state each fail alone", () => {
    const dir = testTempDir("lead-throw-");
    // A folder where the state file belongs: every read and write of it fails.
    const state = join(dir, "state.json");
    mkdirSync(state);
    const env = { RISA_MACHINE_NAME: "galley", RISA_CONFIG: FIXTURE_CONFIG, RISA_MACHINE_CONFIG: "" };
    const facts = /** @type {any} */ ({
      p: { main: dir, state, asks: join(dir, "asks") },
      g: { state: {}, facts: { now: NOW, sessions: [], work: { on: true } } },
      env,
      mode: { dryRun: false, hubDown: false },
    });
    /** @type {string[]} */ const lines = [];
    const led = (/** @type {any} */ answer) => {
      const home = {
        INBOX_LEAD: "inbox",
        targetOf: () => ({ project: "bakery", store: {} }),
        inboxKeeper: () => ({ main: dir }),
        leadTick: () => {
          throw new Error("the inbox's row is odd");
        },
        seatTick: () => answer,
      };
      return leadStep.step(facts, /** @type {any} */ ({ home, hub: null }), (l) => lines.push(l));
    };
    // The notice of an unread marker is the one that writes: its throw leaves the answer's own words.
    expect(led({ unknown: "the marker is odd", mend: "correct it" }).notLead).toContain("the marker is odd");
    expect(lines.join("\n")).toContain("notice wasn't kept");
    const now = led({ holds: true, since: "", took: true });
    expect(now).toMatchObject({ holds: true, notLead: null });
    expect(now.inboxWhy).toContain("the inbox's row is odd");
    expect(lines.join("\n")).toMatch(/wasn't kept in the state/);
  });
});

describe("the lease asked for again in a long tick (RISA-5482)", () => {
  /** What the step makes of a lead read AGO ms back, the hub now giving ANSWER; `asked`: the leases it asked for. */
  const again = (/** @type {number} */ ago, /** @type {any} */ answer, /** @type {any} */ was = {}) => {
    /** @type {string[]} */ const asked = [];
    const tick = (/** @type {{ project: string }} */ { project }) => {
      asked.push(project);
      if (answer instanceof Error) throw answer;
      return answer;
    };
    const home = { INBOX_LEAD: "inbox", leadTick: tick, seatTick: tick };
    const lead = {
      ...{ notLead: null, workOff: null, inboxWhy: "kept elsewhere", holds: true, since: "s1" },
      ...{
        away: false,
        vacant: false,
        target: { project: "bakery", store: {} },
        me: "galley",
        keepsInbox: false,
      },
      askedAt: Date.now() - ago,
      ...was,
    };
    const p = { state: join(testTempDir("lead-again-"), "state.json") };
    const facts = /** @type {any} */ ({ p, env: {}, mode: { dryRun: false } });
    const now = leadAgainStep.step(facts, /** @type {any} */ ({ home, hub: null, lead }), () => {});
    return { asked, now };
  };
  const LONG = 11 * 60_000;
  const HELD = { holds: true, since: "s1", took: false };

  it("isn't, while its answer is fresh, nor by a machine that didn't lead", () => {
    expect(again(1000, HELD)).toEqual({ asked: [], now: null });
    expect(again(LONG, HELD, { holds: false, notLead: "pantry leads" })).toEqual({ asked: [], now: null });
  });

  it("goes on as the lead when it still holds, the answer fresh again", () => {
    const { asked, now } = again(LONG, HELD);
    expect(asked).toEqual(["bakery"]);
    expect(now).toMatchObject({ holds: true, notLead: null, since: "s1", inboxWhy: "kept elsewhere" });
    expect(Date.now() - (now?.askedAt ?? 0)).toBeLessThan(LONG);
  });

  it("does the lead's work no more once another machine has it, or nobody can say", () => {
    expect(again(LONG, { holds: false, machine: "pantry" }).now).toMatchObject({
      ...{ holds: false, since: null, away: true, notLead: expect.stringContaining("pantry") },
    });
    for (const answer of [{ unknown: "the hub is slow" }, new Error("the hub is slow")])
      expect(again(LONG, answer).now).toMatchObject({
        ...{ holds: false, away: false, vacant: false, notLead: expect.stringContaining("the hub is slow") },
      });
  });

  it("asks for the inbox's lease too where that session is kept", () => {
    const { asked, now } = again(LONG, { holds: false, machine: "pantry" }, { inboxWhy: null });
    expect(asked).toEqual(["bakery", "inbox"]);
    expect(now?.inboxWhy).toContain("pantry");
  });

  it("comes before each act of the lead's, and what it finds is what that act's mode says", () => {
    const names = LIST.map((l) => l.name);
    const acts = [
      "idle queue",
      "keep-alive",
      "kept down",
      "release cycle",
      "session watch",
      "session requests",
      "new release",
    ];
    for (const act of acts) expect(LIST[names.indexOf(act) - 1].step, act).toBe(leadAgainStep);
    const again = names.findIndex((n) => n.startsWith("lead before"));
    expect(again).toBeLessThan(names.indexOf("digest"));
    expect(LIST.filter((l) => l.step === leadAgainStep).every((l) => l.as === "lead")).toBe(true);
    expect(new Set(names).size).toBe(names.length);
  });
});
