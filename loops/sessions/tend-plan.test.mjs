// sessions/tend.ts: tendPlan's steps over stub facts. `tend` through the front door is tend.test.mjs.
import { describe, expect, it } from "vitest";
import { STUCK_SESSION } from "../dispatch/names.ts";
import { HubDown } from "../store/hub-db.ts";
import { mailTeller } from "./tend-facts.ts";
import { formatPlan, markState, NUDGE_MIN, tendPlan } from "./tend-plan.ts";

const NOW = Date.parse("2026-11-29T03:00:00Z");
const MIN = 60_000;
const SINCE = NOW - 40 * MIN;
const KEY = `stall:prd-demo:${SINCE}`;
const ask = (id, more = {}) => ({
  id,
  kind: "question",
  topic: "demo",
  session: STUCK_SESSION,
  askedAt: new Date(SINCE).toISOString(),
  ...more,
});
const stall = (more = {}) => ({
  stuck: { "prd-demo": { pid: 4242, since: SINCE, askId: "a3", ...more } },
  asks: [ask("a3")],
});
const marked = (key, mark, minsAgo) => markState({}, key, mark, NOW - minsAgo * MIN);

describe("tendPlan", () => {
  it("a stall with an open question and no nudge gives nudge naming the session", () => {
    const items = tendPlan(stall(), {}, NOW);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ key: KEY, step: "nudge", session: "prd-demo", askId: "a3" });
    expect(items[0].line).toMatch(/stalled since/);
  });

  it("nudged 5 minutes ago gives nothing; 11 minutes ago gives to-user with asks --to-user and the id", () => {
    expect(tendPlan(stall(), marked(KEY, "nudged", 5), NOW)).toEqual([]);
    const items = tendPlan(stall(), marked(KEY, "nudged", 11), NOW);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ step: "to-user", askId: "a3" });
    expect(items[0].line).toMatch(/asks --to-user a3$/);
  });

  it("an idle standing stall gives answer with close it out at once", () => {
    const items = tendPlan(stall({ idle: true }), {}, NOW);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ step: "answer", askId: "a3" });
    expect(items[0].line).toContain('answer a3 "close it out"');
    expect(items[0].line).toContain("--report");
  });

  it("a stall whose ask is answered, gone, or marked handed gives nothing", () => {
    const f = stall();
    expect(
      tendPlan({ ...f, asks: [ask("a3", { answeredAt: new Date(NOW).toISOString() })] }, {}, NOW),
    ).toEqual([]);
    expect(tendPlan({ ...f, asks: [] }, {}, NOW)).toEqual([]);
    expect(tendPlan(f, marked(KEY, "handed", 1), NOW)).toEqual([]);
    expect(tendPlan(stall({ idle: true }), marked(KEY, "answered", 1), NOW)).toEqual([]);
    expect(tendPlan({ stuck: { "prd-demo": { pid: 1, since: SINCE } }, asks: [] }, {}, NOW)).toEqual([]);
  });

  it("a new stall of the same session (another since) is a new key", () => {
    const f = stall({ since: SINCE + MIN });
    const items = tendPlan(f, marked(KEY, "handed", 1), NOW);
    expect(items.map((i) => i.step)).toEqual(["nudge"]);
  });

  it("a lock naming a gone pid: restart with no stop mark, nothing with one, to-user after two restarts in a day", () => {
    const dead = { lock: { pid: 777, alive: false } };
    const items = tendPlan(dead, {}, NOW);
    expect(items).toEqual([expect.objectContaining({ key: "dispatch:777", step: "restart" })]);
    expect(items[0].line).toMatch(/dispatch --restart$/);
    const stopped = {
      ...dead,
      stopped: { pid: 777, why: "SIGTERM", stoppedAt: new Date(NOW).toISOString() },
    };
    expect(tendPlan(stopped, {}, NOW)).toEqual([]);
    expect(tendPlan({ lock: { pid: 777, alive: true } }, {}, NOW)).toEqual([]);
    expect(tendPlan({ lock: { pid: null, alive: false } }, {}, NOW)).toEqual([]);
    const twice = markState(
      marked("dispatch:500", "restarted", 600),
      "dispatch:600",
      "restarted",
      NOW - 60 * MIN,
    );
    const second = tendPlan(dead, twice, NOW);
    expect(second).toHaveLength(1);
    expect(second[0]).toMatchObject({ key: "dispatch:777", step: "to-user" });
    // One of the two over a day ago: a restart again.
    const old = markState(
      marked("dispatch:500", "restarted", 25 * 60),
      "dispatch:600",
      "restarted",
      NOW - MIN,
    );
    expect(tendPlan(dead, old, NOW).map((i) => i.step)).toEqual(["restart"]);
    // The restart of this pid marked, or the death handed: nothing.
    expect(tendPlan(dead, marked("dispatch:777", "restarted", 1), NOW)).toEqual([]);
    expect(tendPlan(dead, markState(twice, "dispatch:777", "handed", NOW), NOW)).toEqual([]);
  });

  it("a live lock pid whose tick is past the stale limit: stop and restart; a repeat says stuck again (RISA-1461)", () => {
    const stuck = { lock: { pid: 888, alive: true }, tickAge: 20 * 60 };
    const items = tendPlan(stuck, {}, NOW);
    expect(items).toEqual([expect.objectContaining({ key: "dispatch-stuck:888", step: "restart" })]);
    expect(items[0].line).toBe("risa tend --stop-stuck 888 && risa dispatch --restart");
    expect(items[0].why).toBe("the dispatcher's pid 888 is alive but last ticked 20 min ago: stuck");
    // Ticking, unknown, or under its own limit: nothing.
    expect(tendPlan({ ...stuck, tickAge: 2 * 60 }, {}, NOW)).toEqual([]);
    expect(tendPlan({ ...stuck, tickAge: null }, {}, NOW)).toEqual([]);
    expect(tendPlan({ lock: stuck.lock }, {}, NOW)).toEqual([]);
    expect(tendPlan({ ...stuck, staleS: 30 * 60 }, {}, NOW)).toEqual([]);
    // Restarted once already today (another pid): a second time says stuck again.
    const once = marked("dispatch-stuck:700", "restarted", 60);
    const again = tendPlan(stuck, once, NOW);
    expect(again).toEqual([expect.objectContaining({ key: "dispatch-stuck:888", step: "restart" })]);
    expect(again[0].why).toMatch(/stuck again, after 1 restart by the tender within a day$/);
    // Twice: to the user, stuck again.
    const twice = markState(once, "dispatch:600", "restarted", NOW - 30 * MIN);
    const third = tendPlan(stuck, twice, NOW);
    expect(third).toEqual([expect.objectContaining({ key: "dispatch-stuck:888", step: "to-user" })]);
    expect(third[0].line).toMatch(/^The dispatcher is stuck again \(pid 888 alive, last ticked 20 min ago\)/);
    // This one's restart marked: nothing.
    expect(tendPlan(stuck, marked("dispatch-stuck:888", "restarted", 1), NOW)).toEqual([]);
  });

  it("with a coordinator live a nudged stall past its wait goes to it: asks --to-coordinator", () => {
    const f = { ...stall(), coordinator: true, project: "demo-app" };
    const items = tendPlan(f, marked(KEY, "nudged", NUDGE_MIN), NOW);
    expect(items).toEqual([expect.objectContaining({ key: KEY, step: "to-coordinator", askId: "a3" })]);
    expect(items[0].line).toBe("risa asks --to-coordinator a3");
    expect(tendPlan(f, marked(KEY, "nudged", NUDGE_MIN - 1), NOW)).toEqual([]);
    expect(tendPlan(f, markState(marked(KEY, "nudged", 30), KEY, "handed", NOW), NOW)).toEqual([]);
    // Filed for it, it has it already (RISA-5231): still nudged, never handed on.
    const filed = { ...f, asks: f.asks.map((a) => ({ ...a, for: "coordinator" })) };
    expect(tendPlan(filed, {}, NOW)).toEqual([expect.objectContaining({ step: "nudge" })]);
    expect(tendPlan(filed, marked(KEY, "nudged", NUDGE_MIN), NOW)).toEqual([]);
    expect(tendPlan({ ...filed, coordinator: false }, marked(KEY, "nudged", NUDGE_MIN), NOW)).toEqual([
      expect.objectContaining({ step: "to-user" }),
    ]);
    // None live: today's to-user item.
    const none = tendPlan({ ...f, coordinator: false }, marked(KEY, "nudged", NUDGE_MIN), NOW);
    expect(none).toEqual([expect.objectContaining({ step: "to-user", line: "risa asks --to-user a3" })]);
  });

  it("with a coordinator live a dead dispatcher after two restarts is a message to it opening The tender:", () => {
    const dead = { lock: { pid: 777, alive: false }, coordinator: true, project: "demo-app" };
    const twice = markState(
      marked("dispatch:500", "restarted", 600),
      "dispatch:600",
      "restarted",
      NOW - 60 * MIN,
    );
    const items = tendPlan(dead, twice, NOW);
    expect(items).toEqual([expect.objectContaining({ key: "dispatch:777", step: "to-coordinator" })]);
    expect(items[0].line.startsWith('risa message demo-app "The tender: ')).toBe(true);
    expect(items[0].line).toMatch(/died again .* after 2 restarts .*haven't restarted it/);
    expect(items[0].line.endsWith('"')).toBe(true);
    expect(tendPlan(dead, markState(twice, "dispatch:777", "handed", NOW), NOW)).toEqual([]);
    // None live: today's to-user question.
    const none = tendPlan({ ...dead, coordinator: false }, twice, NOW);
    expect(none).toEqual([expect.objectContaining({ key: "dispatch:777", step: "to-user" })]);
    expect(none[0].line).toMatch(
      /^The dispatcher died again \(pid 777 gone, no clean stop\) after 2 restarts/,
    );
  });

  it("formatPlan: the tender line, then coordinator live or none", () => {
    expect(formatPlan(true, true, [])).toBe("tender: live\ncoordinator: live\nnothing to do");
    const items = tendPlan({ ...stall(), coordinator: true }, marked(KEY, "nudged", 30), NOW);
    expect(formatPlan(false, false, items).split("\n").slice(0, 4)).toEqual([
      "tender: none",
      "coordinator: none",
      `to-coordinator  ${KEY}  prd-demo  a3`,
      "    risa asks --to-coordinator a3",
    ]);
  });

  it("reports give one file item each, keyed report:<id>, with the done line and the text, after the lane items", () => {
    const reports = [
      { id: "m4", text: "Report (fault) from demo-app: the export hangs" },
      { id: "m7", text: "Report (inefficiency) from demo-app: a slow check" },
    ];
    const items = tendPlan({ ...stall(), coordinator: true, reports }, {}, NOW);
    expect(items.map((i) => i.step)).toEqual(["nudge", "file", "file"]);
    expect(items.slice(1)).toEqual([
      expect.objectContaining({ key: "report:m4", line: "risa report file m4", text: reports[0].text }),
      expect.objectContaining({ key: "report:m7", line: "risa report file m7", text: reports[1].text }),
    ]);
    expect(items[1].why).toMatch(/30 minutes/);
    // The state's marks don't touch them.
    expect(tendPlan({ reports }, marked("report:m4", "handed", 1), NOW)).toHaveLength(2);
  });

  it("inboxNew 3 gives one ingest item with the backlog ingest line; 0 gives none", () => {
    const items = tendPlan({ ...stall(), inboxNew: 3 }, {}, NOW);
    expect(items.map((i) => i.step)).toEqual(["nudge", "ingest"]);
    expect(items[1]).toMatchObject({ key: "ingest:3", line: "risa backlog ingest" });
    expect(tendPlan({ inboxNew: 1 }, {}, NOW, { backlogCmd: "pnpm backlog" })[0].line).toBe(
      "pnpm backlog ingest",
    );
    expect(tendPlan({ inboxNew: 0 }, {}, NOW)).toEqual([]);
    expect(tendPlan({ reports: [{ id: "m1", text: "x" }], inboxNew: 2 }, {}, NOW).map((i) => i.step)).toEqual(
      ["file", "ingest"],
    );
  });

  it("formatPlan prints a file item's text under its line, indented", () => {
    const items = tendPlan(
      { reports: [{ id: "m4", text: "Report (fault) from demo-app:\nit hangs" }] },
      {},
      NOW,
    );
    expect(formatPlan(true, true, items).split("\n").slice(2, 6)).toEqual([
      "file  report:m4",
      "    risa report file m4",
      "      Report (fault) from demo-app:",
      "      it hangs",
    ]);
  });

  it("a live coordinator with a message undone past the limit gets one nudge naming it; none after the mark, none with no coordinator", () => {
    const undone = [
      { id: "m3", sentAt: new Date(NOW - 50 * MIN).toISOString() },
      { id: "m5", sentAt: new Date(NOW - 35 * MIN).toISOString() },
    ];
    const f = { coordinator: true, undone };
    const items = tendPlan(f, {}, NOW);
    expect(items).toEqual([
      expect.objectContaining({ key: "undone:m3", step: "nudge", session: "coordinator" }),
    ]);
    expect(items[0].line).toMatch(/Message m3 has waited undone/);
    expect(items[0].line).toContain("risa messages --done m3");
    // The tender marks it nudged: the next pass sends none.
    expect(tendPlan(f, markState({}, "undone:m3", "nudged", NOW), NOW + 5 * MIN)).toEqual([]);
    expect(tendPlan({ ...f, coordinator: false }, {}, NOW)).toEqual([]);
  });

  it("no input ever gives rotate it now", () => {
    const states = [{}, marked(KEY, "nudged", 1), marked(KEY, "nudged", 30), marked(KEY, "restarted", 1)];
    const factsList = [
      stall(),
      stall({ idle: true }),
      stall({ answer: "rotate" }),
      { ...stall(), lock: { pid: 9, alive: false } },
    ];
    for (const f of factsList)
      for (const s of states)
        for (const at of [NOW, NOW + 120 * MIN])
          for (const i of tendPlan(f, s, at)) expect(`${i.line} ${i.why}`).not.toMatch(/rotate/);
  });

  it("markState refuses an unknown mark", () => {
    expect(() => markState({}, KEY, "rotated", NOW)).toThrow(/a mark is one of/);
  });
});

describe("mailTeller", () => {
  it("says an outage once though its text alternates, another kind, and the next outage (RISA-3515)", () => {
    /** @type {string[]} */
    const said = [];
    const mail = mailTeller((line) => said.push(line));
    mail.failed(new HubDown("connection refused"));
    mail.failed(new HubDown("the hub didn't answer a moment ago"));
    mail.failed(new HubDown("connection refused"));
    expect(said).toHaveLength(1);
    mail.failed(Object.assign(new Error("no permission"), { code: "EACCES" }));
    expect(said).toHaveLength(2);
    mail.read();
    mail.failed(Object.assign(new Error("no permission"), { code: "EACCES" }));
    expect(said).toHaveLength(3);
  });
});
