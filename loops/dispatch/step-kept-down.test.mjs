// The report on a standing session that is down and can't open (step-kept-down.ts, RISA-5515), over ticks of a set
// clock on a real asks folder, state file and session records. How a session stands is keep-alive.test.mjs's; here
// the keep-alive's own decision is what each tick is handed. (c1) to (c5) are the plan's five conditions.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { storeHooks } from "../attention/asks-store.ts";
import { ARCHIVE_DAYS, KEPT_TOPIC, REPORT_DAYS, dismissAsk, listAsks, tidyAsks } from "../attention/door.ts";
import { dropRecord, readRecord, readRecords, writeRecord } from "../sessions/door.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { keepAliveDecision } from "./keep-alive.ts";
import { keptDownStep } from "./step-kept-down.ts";

const NOW = Date.parse("2027-01-15T12:00:00Z");
const MIN = 60_000;
const DAY = 24 * 60;
const iso = (/** @type {number} */ minutes) => new Date(NOW + minutes * MIN).toISOString();

const USAGE = { held: "usage is limited: 97%" };
const LOGIN = { loginOut: { backlog: "the account work is logged out (log in here)" } };
const OFF = { off: true };
/** This machine holds the project's lease. */
const LEADS = { leads: true };

afterEach(() => void Object.assign(storeHooks, { beforeLink: undefined, changeChecked: undefined }));

/** A project on galley: its ticks, and what the user, the tidy, a crash or another machine does between them. */
function project() {
  const dir = testTempDir("kept-down-");
  const [state, asks, sessions] = ["state.json", "asks", "sessions"].map((f) => join(dir, f));
  writeFileSync(state, "{}");
  mkdirSync(asks);
  mkdirSync(sessions);
  /** @type {string[]} */ const lines = [];
  const up = new Set();
  let pid = 100;
  const all = () => listAsks(asks, { all: true });
  const open = () => all().filter((a) => !a.doneAt);

  /** One tick at MINUTES: HOW is what the decision is made of, MORE what the step is handed. The open reports. */
  const tick = (/** @type {number} */ minutes, /** @type {any} */ how = {}, /** @type {any} */ more = {}) => {
    const { facts: told = {}, dryRun = false, kinds = ["backlog"], ...earlier } = more;
    const now = NOW + minutes * MIN;
    const records = readRecords(sessions);
    const known = new Set([...records.map((r) => r.name), ...up]);
    const rows = [...known].map((name) => ({ name, live: up.has(name), ...told }));
    const facts = /** @type {any} */ ({
      p: { main: dir, state, asks, sessions },
      g: { records, facts: { now, asks: open() } },
      env: { RISA_CONFIG: FIXTURE_CONFIG, RISA_MACHINE_CONFIG: "" },
      mode: { dryRun, hubDown: false },
    });
    const decisions = keepAliveDecision({ kinds, sessions: rows, now, ...how });
    const drain = { state: "limited", why: "97%", resetsAt: null };
    const given = {
      decisions,
      drain,
      fleet: null,
      target: null,
      machine: "galley",
      leads: false,
      ...earlier,
    };
    keptDownStep.step(facts, /** @type {any} */ (given), (l) => lines.push(l));
    return open();
  };
  const readClock = () => JSON.parse(readFileSync(state, "utf8")).keptDown;
  return {
    tick,
    lines,
    asks,
    all,
    open,
    readClock,
    setClock: (/** @type {any} */ keptDown) => writeFileSync(state, JSON.stringify({ keptDown })),
    /** KIND's session comes up at MINUTES. */
    start(/** @type {number} */ minutes, kind = "backlog") {
      writeRecord(sessions, kind, { pid: ++pid, started: iso(minutes) });
      up.add(kind);
    },
    /** It dies, its record written no `ended`. */
    die: (kind = "backlog") => void up.delete(kind),
    /** An open tried that came to nothing: the keep-alive clears `started` before it. */
    tried: () => void writeRecord(sessions, "backlog", { pid: undefined, started: undefined }),
    record: () => readRecord(sessions, "backlog"),
    dismiss: (/** @type {string} */ id, /** @type {number} */ minutes) =>
      dismissAsk(asks, id, { now: NOW + minutes * MIN }),
    tidy: (/** @type {number} */ minutes) =>
      tidyAsks(asks, { owed: () => false, fromOrchestrator: () => false, now: NOW + minutes * MIN }),
    /** Report ID as another machine's. */
    byPantry(/** @type {string} */ id) {
      const file = join(asks, `${id}.json`);
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), machine: "pantry" }));
    },
    /** Report ID moved to the archive, whatever this release's tidy says of it. */
    archive(/** @type {string} */ id) {
      mkdirSync(join(asks, "archive"));
      renameSync(join(asks, `${id}.json`), join(asks, "archive", `${id}.json`));
    },
    dropped: () => dropRecord(sessions, "backlog"),
    /** ACT once, as the step goes to change a report it read; whether it did. */
    whenRead(/** @type {() => void} */ act) {
      let did = false;
      storeHooks.changeChecked = () => {
        storeHooks.changeChecked = undefined;
        did = true;
        act();
      };
      return { change: () => did };
    },
    /** What another dispatcher does as the next report is filed, before it has its id. */
    asItFiles(/** @type {() => void} */ act) {
      storeHooks.beforeLink = () => {
        storeHooks.beforeLink = undefined;
        act();
      };
    },
  };
}
/** The backlog session shut out by HOW since minute 0, and its report of minute 10. */
function reported(how = USAGE, more = {}) {
  const at = project();
  at.tick(0, how, more);
  const [report] = at.tick(10, how, more);
  return { ...at, report };
}

describe("a standing session that is down and can't open", () => {
  it("is reported once it was so for ten minutes, and not again, nor after a restart", () => {
    const { tick, all } = project();
    expect(tick(0, USAGE)).toEqual([]);
    expect(tick(9, USAGE)).toEqual([]);
    const [report, ...more] = tick(10, USAGE);
    expect(more).toEqual([]);
    expect(report).toMatchObject({ kind: "report", topic: KEPT_TOPIC });
    for (const m of [11, 30, 600]) tick(m, { held: `usage is limited: ${m}` });
    expect(all()).toEqual([report]);
  });

  it("starts its clock again after an outage that cleared before ten minutes", () => {
    const { tick } = project();
    tick(0, USAGE);
    tick(5);
    tick(8, USAGE);
    expect(tick(17, USAGE)).toEqual([]);
    expect(tick(18, USAGE)).toHaveLength(1);
  });

  it("names the session, the machine, the cause and what opens it again", () => {
    const resetsAt = NOW + 3 * DAY * MIN;
    const drain = { state: "limited", why: "97%", resetsAt };
    const usage = reported(USAGE, { drain }).report.text;
    for (const part of ["backlog", "galley", "97%", "resets"]) expect(usage).toContain(part);
    expect(reported(USAGE).report.text).not.toContain("resets");
    expect(reported(LOGIN).report.text).toContain("log in here");
    expect(reported(OFF).report.text).toContain("RISA_KEEP_SESSIONS");
  });

  it("names `lead take` only on the lead, with another machine ready on the project", () => {
    const machine = (/** @type {string} */ name, ready = true) => ({
      machine: name,
      tags: [],
      projects: [{ project: "bread", ready }],
    });
    const fleet = (/** @type {any[]} */ ...records) => ({
      machinesNow: () => Object.fromEntries(records.map((r) => [r.machine, r])),
    });
    const target = { project: "bread", store: {} };
    const both = { leads: true, target, fleet: fleet(machine("galley"), machine("pantry")) };
    const { text } = reported(USAGE, both).report;
    for (const part of ["lead take bread", "pantry", "still running on galley"]) expect(text).toContain(part);
    const without = [
      { ...both, leads: false },
      { ...both, fleet: fleet(machine("galley")) },
      { ...both, fleet: fleet(machine("pantry", false)) },
    ];
    for (const more of without) expect(reported(USAGE, more).report.text).not.toContain("lead take");
    // Records that can't be read leave the report without the offer, never unfiled.
    const machinesNow = () => {
      throw new Error("the hub is slow");
    };
    const blind = reported(USAGE, { ...both, fleet: { machinesNow } });
    expect(blind.report.text).not.toContain("lead take");
    expect(blind.lines.join()).toContain("the hub is slow");
  });

  it("isn't the inbox session, nor one of a project with work off; a dry run writes nothing", () => {
    const { tick, all, lines, readClock } = project();
    const work = { on: false, why: "no work here" };
    for (const m of [0, 20]) {
      tick(m, USAGE, { kinds: ["inbox"] });
      tick(m, { ...USAGE, work });
      tick(m, USAGE, { dryRun: true });
    }
    expect([all(), readClock()]).toEqual([[], undefined]);
    expect(lines.join()).toContain("backlog is down and can't open");
  });
});

describe("which outage a report belongs to (c1)", () => {
  it("is told by the last run seen open, not by the clock: one lost or brought back tells nothing twice", () => {
    const { tick, setClock, readClock, start, die, all, open, report } = reported();
    const old = readClock();
    setClock(undefined);
    for (const m of [11, 21, 40]) expect(tick(m, USAGE)).toEqual([report]);
    start(50);
    expect(tick(50)).toEqual([]);
    // Brought back while it is open: dropped. Brought back after it died: older than that run.
    setClock(old);
    tick(51);
    expect(readClock()).toEqual({});
    die();
    setClock(old);
    expect(tick(60, USAGE)).toEqual([]);
    expect(tick(69, USAGE)).toEqual([]);
    expect(tick(70, USAGE)).toHaveLength(1);
    expect([all().length, open().length]).toEqual([2, 1]);
  });

  it("ends its own report alone when it opens, and two that open in one tick each end theirs (RISA-5667)", () => {
    const at = project();
    const kinds = ["backlog", "coordinator", "tender"];
    const tick = (/** @type {number} */ minutes) =>
      at
        .tick(minutes, USAGE, { kinds })
        .map((a) => a.session.split(":")[1])
        .sort();
    tick(0);
    expect(tick(10)).toEqual(kinds);
    at.start(11, "backlog");
    expect(tick(12)).toEqual(["coordinator", "tender"]);
    at.start(13, "coordinator");
    at.start(13, "tender");
    expect(tick(14)).toEqual([]);
  });

  it("isn't changed by an open that was tried and failed", () => {
    const at = project();
    at.start(-60);
    at.tick(-60);
    at.die();
    at.tick(0, USAGE);
    const [report] = at.tick(10, USAGE);
    at.dismiss(report.id, 11);
    at.tried();
    expect(at.record()).toMatchObject({ lastUp: iso(-60) });
    at.tick(12);
    at.tick(13, USAGE);
    expect(at.tick(30, USAGE)).toEqual([]);
    expect(at.all()).toHaveLength(1);
  });

  it("begins again though the tick that saw it open crashed before it noted the run", () => {
    const at = reported();
    at.start(20);
    at.tick(20);
    // As the crash leaves it: the reports ended, the run not noted.
    writeFileSync(
      join(at.asks, "..", "sessions", "backlog.json"),
      JSON.stringify({ ...at.record(), lastUp: undefined }),
    );
    at.tick(21);
    expect(at.record()).toMatchObject({ lastUp: iso(20) });
    at.die();
    at.tick(30, USAGE);
    expect(at.tick(40, USAGE)).toHaveLength(1);
  });
});

describe("a report the user dismissed (c2)", () => {
  it("stays quiet for the rest of the outage, days later too, and through a tick with the usage free", () => {
    const at = reported();
    at.dismiss(at.report.id, 11);
    for (const m of [12, 30]) expect(at.tick(m, USAGE)).toEqual([]);
    at.tick(31);
    at.tick(32, USAGE);
    expect(at.tick(50, USAGE)).toEqual([]);
    const late = 11 + (ARCHIVE_DAYS + 1) * DAY;
    at.tidy(late);
    at.setClock(undefined);
    at.tick(late, USAGE);
    expect(at.tick(late + 20, USAGE)).toEqual([]);
    expect(at.all()).toHaveLength(1);
  });

  it("is told again in the next outage though the session's record was dropped between", () => {
    const at = reported();
    at.dismiss(at.report.id, 11);
    at.tidy(5 * DAY);
    at.start(5 * DAY);
    at.tick(5 * DAY);
    at.die();
    at.dropped();
    at.tick(6 * DAY, USAGE);
    expect(at.tick(6 * DAY + 10, USAGE)).toHaveLength(1);
  });

  it("counts in the archive too, where an older release's tidy put it, until the next outage", () => {
    const at = project();
    at.start(-60);
    at.tick(-60);
    at.die();
    at.tick(0, USAGE);
    const [report] = at.tick(10, USAGE);
    at.dismiss(report.id, 11);
    at.archive(report.id);
    expect(at.tick(30, USAGE)).toEqual([]);
    at.start(40);
    at.tick(40);
    at.die();
    at.tick(50, USAGE);
    expect(at.tick(60, USAGE)).toHaveLength(1);
  });

  it("counts in the archive where the session never ran yet", () => {
    const at = reported();
    at.dismiss(at.report.id, 11);
    at.archive(at.report.id);
    expect(at.tick(DAY, USAGE)).toEqual([]);
    expect(at.tick(3 * DAY, USAGE)).toEqual([]);
  });

  it("while its cause changes stays the user's: that cause is quiet when it returns", () => {
    const at = reported();
    at.tick(20, LOGIN);
    // Dismissed as the new report is filed, after the step read the old one as open.
    const { change } = at.whenRead(() => at.dismiss(at.report.id, 30));
    at.tick(30, LOGIN);
    expect(change()).toBe(true);
    at.tick(40, USAGE);
    expect(at.tick(50, USAGE)).toEqual([]);
  });

  it("is told again in the next outage, after a real run", () => {
    const at = reported();
    at.dismiss(at.report.id, 11);
    at.start(20);
    at.tick(20);
    at.die();
    at.tick(21, USAGE);
    expect(at.tick(30, USAGE)).toEqual([]);
    expect(at.tick(31, USAGE)).toHaveLength(1);
  });
});

describe("a change of cause (c3)", () => {
  it("is told after its own ten minutes, the old report open until then; one the step ended is told again", () => {
    const { tick, report, all } = reported();
    expect(tick(20, LOGIN)).toEqual([report]);
    expect(tick(29, LOGIN)).toEqual([report]);
    const login = tick(30, LOGIN);
    expect(login).toEqual([expect.objectContaining({ text: expect.stringContaining("logged out") })]);
    expect(tick(40, USAGE)).toEqual(login);
    const [again, ...more] = tick(50, USAGE);
    expect(more).toEqual([]);
    expect([again.session, again.id === report.id]).toEqual([report.session, false]);
    expect(all().map((a) => Boolean(a.ended))).toEqual([true, true, false]);
  });

  it("back to one the user dismissed is quiet, and the report between still ends", () => {
    const at = reported();
    at.dismiss(at.report.id, 11);
    at.tick(20, LOGIN);
    expect(at.tick(30, LOGIN)).toHaveLength(1);
    at.tick(40, USAGE);
    expect(at.tick(50, USAGE)).toEqual([]);
    expect(at.all()).toHaveLength(2);
  });

  it("leaves the old report open while the new one can't be filed", () => {
    const at = reported();
    at.tick(20, LOGIN);
    at.asItFiles(() => {
      throw new Error("the disk is full");
    });
    expect(at.tick(30, LOGIN)).toEqual([at.report]);
    expect(at.lines.join()).toContain("the disk is full");
    const now = at.tick(31, LOGIN);
    expect(now.map((a) => a.session === at.report.session)).toEqual([false]);
  });
});

describe("two that file at once (c4)", () => {
  const twice = () => {
    const at = project();
    at.tick(0, USAGE);
    at.asItFiles(() => at.tick(10, USAGE));
    const left = at.tick(10, USAGE);
    expect(at.all()).toHaveLength(2);
    expect(left.map((a) => a.id)).toEqual([at.all()[0].id]);
    return at;
  };

  it("leave the oldest open, and it is quiet once dismissed, the other beside it", () => {
    const at = twice();
    at.dismiss(at.all()[0].id, 11);
    expect(at.tick(12, USAGE)).toEqual([]);
    expect(at.tick(40, USAGE)).toEqual([]);
    expect(at.all()).toHaveLength(2);
  });

  it("are all ended once the session is open, another machine's too, whenever it was filed", () => {
    const at = reported();
    at.byPantry(at.report.id);
    at.start(20);
    expect(at.tick(20, {}, LEADS)).toEqual([]);
    // Filed by another machine since: the same run ends it as well.
    const later = reported(LOGIN).report;
    writeFileSync(join(at.asks, "a9.json"), JSON.stringify({ ...later, id: "a9", machine: "pantry" }));
    expect(at.open()).toHaveLength(1);
    expect(at.tick(21, {}, LEADS)).toEqual([]);
  });

  it("with no lease in use, leave each other's reports alone: each machine keeps sessions of its own", () => {
    const at = reported();
    at.byPantry(at.report.id);
    at.tick(11, USAGE);
    expect(at.tick(21, USAGE)).toHaveLength(2);
    expect(at.tick(30, USAGE)).toHaveLength(2);
    at.start(31);
    expect(at.tick(31).map((a) => a.id)).toEqual([at.report.id]);
    expect(at.tick(32).map((a) => a.id)).toEqual([at.report.id]);
  });
});

describe("a report ends only once the session is really open (c5)", () => {
  it("not while it is starting, unread, rotating, given up or free to open", () => {
    const { tick, start, report } = reported();
    const rotating = { live: true, rotating: true, rotatingAt: NOW + 19 * MIN };
    for (const facts of [{ live: true, starting: true }, { live: true, unknown: true }, rotating])
      expect(tick(20, {}, { facts })).toEqual([report]);
    expect(tick(20, { unread: ["backlog"] })).toEqual([report]);
    expect(tick(20, { keep: { backlog: { deaths: 3, asked: { id: "a5" } } } })).toEqual([report]);
    expect(tick(20, { unready: { backlog: "bread's lead isn't known" } })).toEqual([report]);
    expect(tick(20)).toEqual([report]);
    start(21);
    expect(tick(21, { unready: { backlog: "bread's lead isn't known" } })).toEqual([report]);
    expect(tick(22, USAGE)).toEqual([]);
  });
});

describe("the lead moves", () => {
  const away = { away: true, unready: { backlog: "pantry leads bread" } };

  it("a former lead ends nothing, its session still running", () => {
    const at = reported();
    at.start(20);
    expect(at.tick(20, away)).toEqual([at.report]);
    expect(at.readClock()).toEqual({});
  });

  it("a new lead shut out too files its own, then ends the old one", () => {
    const at = project();
    at.tick(0, USAGE);
    const [old] = at.tick(10, USAGE);
    at.byPantry(old.id);
    at.setClock(undefined);
    expect(at.tick(20, USAGE, LEADS).map((a) => a.id)).toEqual([old.id]);
    const now = at.tick(30, USAGE, LEADS);
    expect(now.map((a) => a.id === old.id)).toEqual([false]);
  });

  it("a lead that comes back to its session, running all the while, tells its next outage", () => {
    const at = project();
    at.start(-60);
    at.tick(-60, {}, LEADS);
    at.tick(0, away);
    // Meanwhile pantry filed the report, and the user dismissed it.
    const theirs = reported().report;
    writeFileSync(join(at.asks, "a5.json"), JSON.stringify({ ...theirs, id: "a5", machine: "pantry" }));
    at.dismiss("a5", 11);
    at.tick(20, {}, LEADS);
    at.die();
    at.tick(30, USAGE, LEADS);
    expect(at.tick(40, USAGE, LEADS)).toHaveLength(1);
  });

  it("a new lead stays quiet when the user dismissed the old one's", () => {
    const at = reported();
    at.byPantry(at.report.id);
    at.dismiss(at.report.id, 11);
    for (const m of [12, 40, 5 * DAY]) {
      at.tidy(m);
      expect(at.tick(m, USAGE, LEADS)).toEqual([]);
    }
  });
});

describe("a report the tidy expired", () => {
  const LATE = 10 + REPORT_DAYS * DAY + 1;

  it("is filed again once, the session still down", () => {
    const at = reported();
    at.tidy(LATE);
    expect(at.open()).toEqual([]);
    const again = at.tick(LATE, USAGE);
    expect(again).toHaveLength(1);
    expect(at.tick(LATE + 30, USAGE)).toEqual(again);
    expect(at.all()).toHaveLength(2);
  });

  it("isn't once the session is open", () => {
    const at = reported();
    at.tidy(LATE);
    at.start(LATE);
    expect(at.tick(LATE + 20, USAGE)).toEqual([]);
    expect(at.all()).toHaveLength(1);
  });
});

describe("a filing that fails", () => {
  it("is said and tried again at the next tick, and the other sessions are still told", () => {
    const at = project();
    const kinds = ["backlog", "tender"];
    at.tick(0, USAGE, { kinds });
    at.asItFiles(() => {
      throw new Error("the disk is full");
    });
    expect(at.tick(10, USAGE, { kinds }).map((a) => a.session.includes("tender"))).toEqual([true]);
    expect(at.lines.join()).toContain("backlog's report wasn't brought up to date");
    expect(at.tick(11, USAGE, { kinds })).toHaveLength(2);
  });
});
