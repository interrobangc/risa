// tend.mjs: tendPlan's steps over stub facts, and `tend` through prd.sh on a temp .loops
// (its own asks, sessions and dispatcher state; never the real .loops).
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { storeFor } from "../backlog/inbox-store.mjs";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { STUCK_SESSION } from "./dispatch/dispatch-stuck.ts";
import { createMessage } from "./messages.mjs";
import { NUDGE_MIN, formatPlan, markState, tendPlan, tenderLive } from "./tend.mjs";
import { BASE, scaledWait } from "./test-limits.mjs";
import { alive, runGroup, tempDir } from "./test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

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
      expect.objectContaining({ key: "report:m4", line: "risa messages --done m4", text: reports[0].text }),
      expect.objectContaining({ key: "report:m7", line: "risa messages --done m7", text: reports[1].text }),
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
      "    risa messages --done m4",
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

  it("tenderLive: a live record named tender, kind tender", () => {
    expect(tenderLive({ sessions: [{ name: "tender", kind: "tender", live: true }] })).toBe(true);
    expect(tenderLive({ sessions: [{ name: "tender", kind: "tender", live: false }] })).toBe(false);
    expect(tenderLive({ sessions: [{ name: "tender", kind: "backlog", live: true }] })).toBe(false);
    expect(tenderLive({})).toBe(false);
  });
});

describe("tend through prd.sh", () => {
  const PRD_SH = new URL("./prd.sh", import.meta.url).pathname;
  const root = tempDir("tend-test-");
  /** @type {import("node:child_process").ChildProcess[]} */
  const children = [];
  let loops, asks, sessions, env;
  beforeEach(() => {
    loops = join(mkdtempSync(join(root, "main-")), ".loops");
    asks = join(loops, ".asks");
    sessions = join(loops, ".sessions");
    mkdirSync(asks, { recursive: true });
    mkdirSync(sessions, { recursive: true });
    env = {
      ...process.env,
      RISA_ASKS_DIR: asks,
      RISA_SESSIONS_DIR: sessions,
      RISA_MESSAGES_DIR: join(loops, ".messages"),
      RISA_TEND_POLL: "1",
    };
    delete env.RISA_TENDER_NUDGE_MIN;
    delete env.RISA_REPORT_MIN;
    delete env.RISA_UNDONE_MIN;
  });
  afterEach(() => {
    for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const run = (args) => spawnSync("bash", [PRD_SH, "tend", ...args], { cwd: root, encoding: "utf8", env });
  const json = (args = []) => {
    const r = run(["--json", ...args]);
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout);
  };
  const since = Date.now() - 40 * MIN;
  const fileStall = () => {
    writeFileSync(
      join(asks, "a1.json"),
      JSON.stringify({
        id: "a1",
        kind: "question",
        topic: "demo",
        session: STUCK_SESSION,
        text: "prd-demo looks stuck",
        options: ["rotate it now", "leave it"],
        askedAt: new Date(since).toISOString(),
      }),
    );
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({ stuck: { sessions: { "prd-demo": { pid: 4242, since, askId: "a1" } } } }),
    );
  };
  const liveTender = () =>
    writeFileSync(
      join(sessions, "tender.json"),
      JSON.stringify({
        kind: "tender",
        pid: process.pid,
        started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      }),
    );

  const liveCoordinator = () =>
    writeFileSync(
      join(sessions, "coordinator.json"),
      JSON.stringify({
        kind: "coordinator",
        pid: process.pid,
        started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      }),
    );
  const send = (text) =>
    createMessage(join(loops, ".messages"), {
      from: { project: "demo-app", machine: "studio" },
      to: "demo-app",
      text,
    });
  const REPORT = "Report (fault) from demo-app: the export hangs";

  it("tend --json lists a fresh report as a file item only with a coordinator live, under its window, undone", () => {
    liveTender();
    const report = send(REPORT);
    send("A plain note for the backlog session");
    expect(json().items).toEqual([]);
    liveCoordinator();
    const out = json();
    expect(out.items).toEqual([
      {
        key: `report:${report.id}`,
        step: "file",
        line: expect.stringMatching(new RegExp(` messages --done ${report.id}$`)),
        text: REPORT,
        why: expect.any(String),
      },
    ]);
    env.RISA_REPORT_MIN = "0";
    expect(json().items).toEqual([]);
    delete env.RISA_REPORT_MIN;
    const done = spawnSync("bash", [PRD_SH, "messages", "--done", report.id], {
      cwd: root,
      encoding: "utf8",
      env,
    });
    expect(done.status, done.stderr).toBe(0);
    expect(json().items).toEqual([]);
  });

  it("tend --json nudges a live coordinator once for a message left undone past RISA_UNDONE_MIN", () => {
    const old = createMessage(join(loops, ".messages"), {
      from: { project: "demo-app", machine: "studio" },
      to: "demo-app",
      text: "A plain note for the backlog session",
      sentAt: new Date(Date.now() - 40 * MIN).toISOString(),
    });
    send("A fresh note");
    expect(json().items).toEqual([]);
    liveCoordinator();
    const items = json().items;
    expect(items).toEqual([
      expect.objectContaining({ key: `undone:${old.id}`, step: "nudge", session: "coordinator" }),
    ]);
    const mark = run(["--mark", `undone:${old.id}`, "nudged"]);
    expect(mark.status, mark.stderr).toBe(0);
    expect(json().items).toEqual([]);
    env.RISA_UNDONE_MIN = "60";
    expect(json().items).toEqual([]);
  });

  it("with no inbox store configured tend prints no ingest item and exits 0", () => {
    const r = run([]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).not.toMatch(/ingest/);
    expect(json().items).toEqual([]);
  });

  it("tend --json prints the items and tender none, then live with a live tender record", () => {
    fileStall();
    const out = json();
    expect(out.tender).toBe("none");
    expect(out.items).toEqual([
      expect.objectContaining({ key: `stall:prd-demo:${since}`, step: "nudge", askId: "a1" }),
    ]);
    liveTender();
    expect(json().tender).toBe("live");
    const text = run([]);
    expect(text.stdout.split("\n").slice(0, 2)).toEqual(["tender: live", "coordinator: none"]);
  });

  it("tend --json says coordinator live with a live coordinator record and lists to-coordinator", () => {
    fileStall();
    const key = `stall:prd-demo:${since}`;
    expect(run(["--mark", key, "nudged"]).status).toBe(0);
    env.RISA_TENDER_NUDGE_MIN = "0.0001";
    const none = json();
    expect(none.coordinator).toBe("none");
    expect(none.items).toEqual([expect.objectContaining({ key, step: "to-user" })]);
    liveCoordinator();
    const out = json();
    expect(out.coordinator).toBe("live");
    expect(out.items).toEqual([
      expect.objectContaining({
        key,
        step: "to-coordinator",
        line: expect.stringMatching(/asks --to-coordinator a1$/),
      }),
    ]);
  });

  it("--mark writes the state and a second tend reflects it", () => {
    fileStall();
    const key = `stall:prd-demo:${since}`;
    const r = run(["--mark", key, "nudged"]);
    expect(r.status, r.stderr).toBe(0);
    const state = JSON.parse(readFileSync(join(loops, ".tender.json"), "utf8"));
    expect(state.marks[key].mark).toBe("nudged");
    expect(json().items).toEqual([]);
    expect(run(["--mark", key, "nudged", "extra"]).status).toBe(2);
    expect(run(["--mark", key, "bogus"]).status).toBe(2);
  });

  it("--stop-stuck stops a stuck dispatcher (TERM, then KILL) and leaves a ticking one alone (RISA-1461)", () => {
    // A stand-in that ignores TERM, as a dispatcher whose event loop is stuck would.
    const g = runGroup(
      "bash",
      ["-c", "trap '' TERM; (while :; do sleep 0.2; done) </dev/null >/dev/null 2>&1 & echo $!"],
      { encoding: "utf8", hold: true, limit: 60 },
    );
    onTestFinished(() => g.stopGroup());
    const pid = Number(String(g.stdout).trim());
    expect(alive(pid)).toBe(true);
    writeFileSync(join(loops, ".dispatch.lock"), `${pid}\n`);
    writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ lastTickAt: Date.now() - 2 * MIN }));
    env.RISA_DISPATCH_STOP_SECS = "0.3";
    expect(json().items).toEqual([]);
    const left = run(["--stop-stuck", String(pid)]);
    expect(left.status).toBe(1);
    expect(left.stderr).toMatch(/isn't a stuck dispatcher now/);
    expect(alive(pid)).toBe(true);

    writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ lastTickAt: Date.now() - 20 * MIN }));
    expect(json().items).toEqual([
      expect.objectContaining({ key: `dispatch-stuck:${pid}`, step: "restart" }),
    ]);
    const r = run(["--stop-stuck", String(pid)]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe(`stopped the stuck dispatcher (pid ${pid})\n`);
    expect(alive(pid)).toBe(false);
  });

  it("--stop-stuck takes a stuck dispatcher that is already a zombie for stopped (RISA-2295)", () => {
    // kill(pid, 0) still succeeds for a zombie: its parent (the exec'd sleep 60) never reaps it.
    const marker = join(loops, "zombie.pid");
    const g = runGroup(
      "bash",
      [
        "-c",
        `bash -c 'sleep 0 & echo $! > "$1"; exec sleep 60' zombie "$1" </dev/null >/dev/null 2>&1 &
         until [ -s "$1" ]; do :; done`,
        "outer",
        marker,
      ],
      { encoding: "utf8", hold: true, limit: 60 },
    );
    onTestFinished(() => g.stopGroup());
    const pid = Number(readFileSync(marker, "utf8").trim());
    expect(alive(pid)).toBe(true);
    writeFileSync(join(loops, ".dispatch.lock"), `${pid}\n`);
    writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ lastTickAt: Date.now() - 20 * MIN }));
    env.RISA_DISPATCH_STOP_SECS = "0.3";
    const r = run(["--stop-stuck", String(pid)]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe(`stopped the stuck dispatcher (pid ${pid})\n`);
  });

  it("--watch exits 0 printing a key once a stall appears in the dispatcher's state", async () => {
    const child = spawn("bash", [PRD_SH, "tend", "--watch"], {
      cwd: root,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    const exit = new Promise((r) => child.once("exit", (code) => r(code)));
    await new Promise((r) => setTimeout(r, 1500));
    expect(child.exitCode).toBe(null);
    fileStall();
    expect(await exit).toBe(0);
    expect(out).toBe(`stall:prd-demo:${since}\n`);
  });

  it("--watch exits 0 naming the key once a report arrives", async () => {
    liveTender();
    liveCoordinator();
    const child = spawn("bash", [PRD_SH, "tend", "--watch"], {
      cwd: root,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    const exit = new Promise((r) => child.once("exit", (code) => r(code)));
    await new Promise((r) => setTimeout(r, 1500));
    expect(child.exitCode).toBe(null);
    const report = send(REPORT);
    expect(await exit).toBe(0);
    expect(out).toBe(`report:${report.id}\n`);
  });

  it("--watch fetches the inbox store on its first read and not on a poll that isn't a fetch poll", async () => {
    // A project with an inbox store (a temp bare repo, as tend-inbox.test.mjs makes it) and
    // a git on PATH that logs its arguments.
    const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" });
    const base = mkdtempSync(join(root, "store-"));
    const storeRemote = join(base, "store.git");
    execFileSync("git", ["init", "-q", "--bare", storeRemote]);
    const dir = join(base, "sample");
    execFileSync("git", ["init", "-q", "-b", "dev", dir]);
    for (const [k, v] of [
      ["user.email", "t@example.com"],
      ["user.name", "T"],
      ["core.hooksPath", "/dev/null"],
      ["commit.gpgsign", "false"],
    ])
      git(dir, "config", k, v);
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(
      join(dir, "risa.json"),
      JSON.stringify({ ...fixture, name: "sample", inbox: { repo: storeRemote } }),
    );
    mkdirSync(join(dir, "plans"));
    writeFileSync(join(dir, "plans/backlog.md"), "# Backlog\n\n## Items\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "init");
    const identity = {
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
    };
    storeFor(storeRemote, {
      env: { ...process.env, ...identity, RISA_INBOX_STORE: join(base, "clones-other") },
    }).write("sample.md", () => "# Inbox\n\n## Features\n\n- Dark mode for the dashboard\n", "seed", {
      log: () => {},
    });
    const bin = join(base, "bin");
    const log = join(base, "git.log");
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${real}' "$@"\n`);
    chmodSync(join(bin, "git"), 0o755);
    writeFileSync(log, "");
    const calls = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
    const fetches = () => calls().filter((c) => / fetch /.test(` ${c} `)).length;
    const pasks = join(dir, ".loops", ".asks");
    mkdirSync(pasks, { recursive: true });
    const wenv = {
      ...env,
      ...identity,
      RISA_ASKS_DIR: pasks,
      RISA_SESSIONS_DIR: join(dir, ".loops", ".sessions"),
      RISA_MESSAGES_DIR: join(dir, ".loops", ".messages"),
      RISA_INBOX_STORE: join(base, "clones"),
      RISA_INBOX_STORE_BACKOFF_MS: "0",
      RISA_MACHINE_CONFIG: join(base, "machine.json"),
      RISA_TEND_POLL: "0.2",
      PATH: `${bin}:${process.env.PATH}`,
    };
    // Plain tend fetches and counts the line.
    const once = spawnSync("bash", [PRD_SH, "tend", "--json"], { cwd: root, encoding: "utf8", env: wenv });
    expect(once.status, once.stderr).toBe(0);
    expect(JSON.parse(once.stdout).items).toEqual([
      expect.objectContaining({ key: "ingest:1", step: "ingest", line: expect.stringMatching(/ ingest$/) }),
    ]);
    expect(fetches()).toBeGreaterThan(0);
    writeFileSync(log, "");
    const child = spawn("bash", [PRD_SH, "tend", "--watch"], {
      cwd: root,
      env: wenv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    await vi.waitFor(() => expect(fetches()).toBeGreaterThan(0), {
      timeout: scaledWait(10_000),
      interval: 50,
    });
    await new Promise((r) => setTimeout(r, 500)); // the first read's fetches all done
    const first = fetches();
    const before = calls().length;
    await new Promise((r) => setTimeout(r, 1500));
    expect(child.exitCode).toBe(null);
    expect(calls().length).toBeGreaterThan(before); // the polls ran and read the store
    expect(fetches()).toBe(first);
  });
});
