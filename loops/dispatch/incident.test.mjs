// incident (RISA-4351): the pure step that opens and closes a machine's incident and rings its
// alarms, its quiet rule, the tick on this machine's files and a stand-in for the hub, and the watchdog's recover run while a record is open (a stub recover, a temp HOME and
// machine config: nothing reads this machine's ~/.risa).
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HERE as TOOL, plist } from "../fleet/autostart.ts";
import { quietFor, readRecord, step, tick } from "./incident.ts";
import { DEAD_PID, MIN, NOW, iso } from "./watchdog-fixture.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { HubDown } from "../store/hub-db.ts";
import { childEnv, toolChildEnv } from "../test-support/test-env.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const at = (/** @type {number} */ t) => iso(t).replace(".000Z", "Z");
const HERE = new URL(".", import.meta.url).pathname;
const last = { lastTick: iso(NOW - 5 * MIN) };
/** The record of a backlog session that runs: this process. */
const LIVE = {
  kind: "backlog",
  pid: process.pid,
  started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
};
const base = { now: NOW, bootAt: NOW - 600 * MIN, watched: /** @type {any[]} */ ([]) };
const down = (/** @type {string} */ name, /** @type {string} */ tag, more = {}) => ({
  name,
  tag,
  state: "down",
  ...more,
});
const hub = (more = {}) => down("the hub", "hub", more);
const dispatcher = (more = {}) => down("alpha's dispatcher", "dispatcher:alpha:galley", more);
const chat = (more = {}) => down("alpha's backlog session", "backlog:alpha", { lasting: true, ...more });
const pantry = (more = {}) => down("the machine pantry", "machine:pantry", { lasting: true, ...more });

/**
 * Ticks five minutes apart from NOW, each with what is down then. RINGS: whether an alarm due is taken, as the tick
 * notes it. Gives, by tick: the alarm's things (null: none due), the overs told of so far, and the report.
 */
function ticks(
  /** @type {any[][]} */ seen,
  { rings = () => true, record = /** @type {any} */ (last), more = /** @type {any[]} */ ([]) } = {},
) {
  let id = 0;
  const steps = seen.map((watched, i) => {
    const s = step({ ...base, now: NOW + i * 5 * MIN, watched, record, ...more[i] });
    record = s.record;
    if (s.alarm && rings(i)) {
      const { names, tag, title } = s.alarm;
      record.incident.alarms = [
        ...(record.incident.alarms ?? []),
        { id: `n${++id}`, tag, title, waits: names },
      ];
      record.incident.rang = true;
    }
    if (s.closed) record = { lastTick: record.lastTick, overs: record.overs };
    return {
      rang: s.alarm?.names ?? null,
      tag: s.alarm?.tag,
      overs: (record.overs ?? []).map((o) => o.id),
      s,
    };
  });
  return { steps, rang: steps.map((x) => x.rang), overs: steps.map((x) => x.overs), record };
}

describe("step: what opens an incident", () => {
  it("a boot after the last tick, a gap over three intervals, or a thing that is down", () => {
    const cases = [
      { bootAt: NOW - 2 * MIN },
      { record: { lastTick: iso(NOW - 16 * MIN) } },
      ...[hub(), dispatcher(), chat(), pantry()].map((w) => ({ watched: [w] })),
    ];
    for (const c of cases) {
      const s = step({ ...base, record: last, ...c });
      // The reboot and the gap are over by this tick: opened and closed at once, with a report.
      expect(s.record.incident ?? s.report).toBeTruthy();
    }
    const reboot = step({ ...base, record: last, bootAt: NOW - 2 * MIN });
    expect(reboot.closed).toBe(true);
    expect(reboot.record.incident?.things["this machine"]).toEqual({
      down: at(NOW - 5 * MIN),
      back: at(NOW - 2 * MIN),
    });
  });

  it("nothing down, a thing that can't be read, or a short gap opens none", () => {
    const watched = [
      { ...hub(), state: "unknown" },
      { ...dispatcher(), state: "up" },
    ];
    const s = step({ ...base, record: last, watched });
    expect(s).toMatchObject({ report: null, alarm: null, closed: false });
    expect(s.record.incident).toBeUndefined();
    expect(step({ ...base, record: { lastTick: iso(NOW - 14 * MIN) } }).record.incident).toBeUndefined();
  });
});

describe("step: the report", () => {
  it("names each thing with its times once all are back, and is filed once", () => {
    const { steps, record } = ticks(
      [
        [hub({ since: NOW - 6 * MIN }), dispatcher({ since: NOW - 4 * MIN })],
        [dispatcher({ since: null })],
        [],
        [],
      ],
      { rings: () => false },
    );
    expect(steps.map((x) => Boolean(x.s.report))).toEqual([false, false, true, false]);
    // Both sources clear their since once back: the incident kept the first sighting's.
    expect(steps[2].s.record.incident.things).toMatchObject({
      "the hub": { down: at(NOW - 6 * MIN), back: at(NOW + 5 * MIN) },
      "alpha's dispatcher": { down: at(NOW - 4 * MIN), back: at(NOW + 10 * MIN) },
    });
    expect(steps[2].s.report).toContain("alpha's dispatcher");
    expect(record.incident).toBeUndefined();
  });

  it("leaves out an incident of lasting things alone that never rang", () => {
    const { steps, record } = ticks([[chat()], []]);
    expect(steps[1].s).toMatchObject({ closed: true, report: null });
    expect(record.incident).toBeUndefined();
    expect(ticks([[chat()], [chat()], [chat()], []]).steps[3].s.report).toContain("backlog session");
  });
});

describe("step: the alarm", () => {
  it("rings once for each thing down for 10 minutes, and says it is over only then", () => {
    for (const thing of [hub, dispatcher, chat, pantry]) {
      const name = thing().name;
      const { rang, overs } = ticks([[thing()], [thing()], [thing()], [thing()], [thing()], []]);
      expect(rang).toEqual([null, null, [name], null, null, null]);
      expect(overs).toEqual([[], [], [], [], [], ["n1"]]);
      const short = ticks([[thing()], [thing()], []]);
      expect([short.rang, short.overs.at(-1)]).toEqual([[null, null, null], []]);
    }
  });

  it("still rings at the third tick when the first came late, after a recover", () => {
    const { rang } = ticks([[hub()], [hub()], [hub()]], { more: [{ now: NOW + MIN }] });
    expect(rang).toEqual([null, null, ["the hub"]]);
    // One whose start is known has no such slack.
    const known = ticks(
      [[hub({ since: NOW - 4 * MIN })], [hub()]].map(([w]) => [{ ...w, since: NOW - 4 * MIN }]),
    );
    expect(known.rang).toEqual([null, null]);
  });

  it("counts from when the thing went down, and names all that are down as it rings", () => {
    const { steps } = ticks([
      [dispatcher({ since: NOW - 6 * MIN, detail: "test Postgres: no answer" })],
      [dispatcher(), hub()],
    ]);
    expect(steps.map((x) => x.rang)).toEqual([null, ["the hub", "alpha's dispatcher"]]);
    expect(steps[1].tag).toBe("hub");
    expect(
      ticks([[dispatcher({ since: NOW - 11 * MIN, detail: "no answer" })]]).steps[0].s.alarm?.text,
    ).toContain("no answer");
  });

  it("is over once every thing it named is back, whether or not the incident closes", () => {
    const both = [dispatcher(), chat()];
    const { overs, rang } = ticks([both, both, both, [chat()], [chat()], [pantry()]]);
    expect(rang.slice(3)).toEqual([null, null, null]);
    expect(overs.slice(3)).toEqual([[], [], ["n1"]]);
  });

  it("tries again at each tick while nothing rang", () => {
    const three = [[hub()], [hub()], [hub()], [hub()], [hub()], []];
    const { rang, overs } = ticks(three, { rings: (i) => i > 3 });
    expect(rang.map(Boolean)).toEqual([false, false, true, true, true, false]);
    expect(overs.at(-1)).toEqual(["n1"]);
    expect(ticks(three, { rings: () => false }).overs.at(-1)).toEqual([]);
  });

  it("rings for the hub beside a dispatcher's open alarm, and for nothing beside the hub's", () => {
    const d = dispatcher();
    const later = ticks([[d], [d], [d], [d, hub()], [d, hub()], [d, hub()]]);
    expect(later.rang).toEqual([null, null, [d.name], null, null, ["the hub"]]);
    const under = ticks([[hub()], [hub()], [hub()], [hub(), d], [hub(), d], [hub(), d], [d], [d], [d]]);
    expect(under.rang.slice(3, 7)).toEqual([null, null, null, null]);
    // Still down 10 minutes after the hub is back: an outage of its own.
    expect(under.rang[8] ?? under.rang[7]).toEqual([d.name]);
    expect(under.overs[6]).toEqual(["n1"]);
  });

  it("gives a second outage of a thing a tag of its own while the first alarm waits for another", () => {
    const both = [dispatcher(), chat()];
    const left = { ...dispatcher(), name: "beta's dispatcher", tag: "backlog:alpha" };
    const { steps } = ticks([
      both,
      both,
      both,
      [dispatcher()],
      [dispatcher(), left],
      [dispatcher(), left],
      [dispatcher(), left],
    ]);
    expect(steps[2].tag).toBe("backlog:alpha");
    expect(steps[6].rang).toEqual(["beta's dispatcher"]);
    expect(steps[6].tag).not.toBe("backlog:alpha");
    expect(steps[6].tag).toContain("backlog:alpha:");
  });

  it("neither counts nor ends while a thing can't be read", () => {
    const unread = (/** @type {any} */ w) => ({ ...w, state: "unknown" });
    const { rang, overs } = ticks([
      [pantry()],
      [unread(pantry())],
      [unread(pantry())],
      [pantry()],
      [pantry()],
      [unread(pantry())],
    ]);
    // One tick apart of the first and the second reading of it down: the time between isn't known.
    expect(rang.map(Boolean)).toEqual([false, false, false, false, true, false]);
    expect(overs.at(-1)).toEqual([]);
    // A project left out as unread has what was down still down.
    const left = ticks([[chat()], [chat()], [chat()], []], { more: [{}, {}, {}, { whole: false }] });
    expect(left.overs.at(-1)).toEqual([]);
    expect(left.steps[3].s.closed).toBe(false);
  });

  it("starts the time anew after a reboot or a gap, which what heals by itself outlives", () => {
    const since = NOW - 300 * MIN;
    const more = [{ bootAt: NOW - MIN }];
    expect(ticks([[dispatcher({ since })], []], { more }).rang).toEqual([null, null]);
    expect(
      ticks([[dispatcher({ since })], [dispatcher()], [dispatcher()]], { more }).rang.map(Boolean),
    ).toEqual([false, false, true]);
    const gap = { lastTick: iso(NOW - 120 * MIN) };
    expect(ticks([[hub({ since })], []], { record: gap }).rang).toEqual([null, null]);
  });

  it("reads an older release's open incident as one that hasn't rung", () => {
    const old = {
      ...last,
      incident: {
        start: at(NOW - 40 * MIN),
        cause: "the hub is down",
        things: { "the hub": { down: at(NOW - 40 * MIN), back: null } },
        asked: true,
      },
    };
    expect(ticks([[hub()], [hub()]], { record: old }).rang).toEqual([["the hub"], null]);
  });
});

describe("quiet", () => {
  it("is on while an incident is open, or a reboot or gap is about to open one", () => {
    const opts = { now: NOW, bootAt: NOW - 600 * MIN };
    expect(quietFor(last, opts)).toBe(false);
    expect(quietFor({}, opts)).toBe(false);
    expect(
      quietFor({ ...last, incident: { start: iso(NOW), cause: "x", things: {}, asked: false } }, opts),
    ).toBe(true);
    const lasting = { down: iso(NOW), back: null, lasting: true };
    const open = (/** @type {any} */ things) => ({
      ...last,
      incident: { start: iso(NOW), cause: "x", things },
    });
    // Gone for days, maybe: no recover's report is hushed for it, but beside the hub's outage it is.
    expect(quietFor(open({ "alpha's backlog session": lasting }), opts)).toBe(false);
    expect(quietFor(open({ x: lasting, "the hub": { down: iso(NOW), back: null } }), opts)).toBe(true);
    expect(quietFor(last, { ...opts, bootAt: NOW - MIN })).toBe(true);
    expect(quietFor({ lastTick: iso(NOW - 20 * MIN) }, opts)).toBe(true);
  });

  it("the watchdog's recover runs with RISA_RECOVER_REPORT=off while the record is open", () => {
    const root = testTempDir("incident-watchdog");
    const main = join(root, "main");
    const loops = join(main, ".loops");
    mkdirSync(join(loops, ".sessions"), { recursive: true });
    writeFileSync(join(loops, ".dispatch.lock"), `${DEAD_PID}\n`);
    const bin = join(root, "bin");
    mkdirSync(bin);
    const log = join(root, "recover.log");
    writeFileSync(join(bin, "recover"), `#!/bin/sh\necho "report=\${RISA_RECOVER_REPORT:-on}" >> "${log}"\n`);
    writeFileSync(join(bin, "docker"), "#!/bin/sh\nexit 1\n");
    for (const f of ["recover", "docker"]) chmodSync(join(bin, f), 0o755);
    writeFileSync(join(root, "clock"), String(NOW / 1000));
    const home = join(root, "home");
    mkdirSync(join(home, ".risa"), { recursive: true });
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: main, work: true }] }));
    const record = {
      lastTick: iso(NOW - 5 * MIN),
      incident: { start: iso(NOW - 5 * MIN), cause: "the hub is down", things: {}, asked: false },
    };
    writeFileSync(join(home, ".risa", "incident.json"), JSON.stringify(record));
    const env = toolChildEnv({
      PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      HOME: home,
      TMPDIR: process.env.TMPDIR ?? "",
      RISA_RECOVER_BIN: join(bin, "recover"),
      RISA_CLOCK_FILE: join(root, "clock"),
      RISA_BOOT_TIME: String(NOW / 1000 - 3600),
      RISA_FREE_GB: "50",
      RISA_SESSIONS_DIR: join(loops, ".sessions"),
      RISA_USAGE_DIR: join(loops, ".usage"),
      RISA_LEASE_ROOT: join(loops, ".lease"),
      RISA_LANDING_DIR: join(loops, ".landing"),
      RISA_HUB_URL: "",
      RISA_STATE_TENDER: "off",
      RISA_COURIER: "off",
      RISA_MACHINE_CONFIG: machine,
    });
    const run = () =>
      runGroup(process.execPath, [join(HERE, "watchdog.ts"), "--main", main], { encoding: "utf8", env });
    const again = (/** @type {boolean} */ work) => {
      writeFileSync(machine, JSON.stringify({ repos: [{ path: main, work }] }));
      writeFileSync(join(home, ".risa", "incident.json"), JSON.stringify({ lastTick: iso(NOW - 5 * MIN) }));
      writeFileSync(join(loops, ".dispatch.lock"), `${DEAD_PID}\n`);
      writeFileSync(join(loops, ".watchdog.json"), "{}");
      run();
    };
    run();
    // No record open yet, but a working repo's dispatcher down is an incident cause the leader's
    // tick opens after this recover: its recover leaves the dispatcher to the incident's report
    // and reports anything else (recover.sh's own test). A repo off on this machine opens no
    // incident, so its recover reports.
    again(true);
    again(false);
    expect(readFileSync(log, "utf8").split("\n").filter(Boolean)).toEqual([
      "report=off",
      "report=dispatcher",
      "report=on",
    ]);

    // The dispatcher-only path closes cleanly: recover brings it back (a live lock), so the
    // watchdog's own incident clears and the leader's tick (this repo leads: its job, in a temp
    // LaunchAgents folder, runs this release) finds nothing to open or report.
    const agents = join(root, "agents");
    mkdirSync(agents);
    writeFileSync(
      join(main, "risa.json"),
      JSON.stringify({ ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")), name: "alpha" }),
    );
    writeFileSync(
      join(agents, "com.alpha.prd-watchdog.plist"),
      plist({ main, path: "/usr/bin", tool: TOOL }),
    );
    Object.assign(env, {
      RISA_HOST_AUTOSTART: "launchd",
      RISA_LAUNCH_AGENTS_DIR: agents,
      RISA_LAUNCHCTL: "/bin/false",
    });
    writeFileSync(
      join(bin, "recover"),
      `#!/bin/sh\necho "report=\${RISA_RECOVER_REPORT:-on}" >> "${log}"\necho ${process.pid} > "${join(loops, ".dispatch.lock")}"\n`,
    );
    writeFileSync(join(loops, ".sessions", "backlog.json"), JSON.stringify(LIVE));
    writeFileSync(log, "");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: main, work: true }] }));
    writeFileSync(join(home, ".risa", "incident.json"), JSON.stringify({ lastTick: iso(NOW - 5 * MIN) }));
    writeFileSync(join(loops, ".dispatch.lock"), `${DEAD_PID}\n`);
    writeFileSync(join(loops, ".watchdog.json"), "{}");
    const out = run();
    expect(readFileSync(log, "utf8").split("\n").filter(Boolean)).toEqual(["report=dispatcher"]);
    expect(out.stdout).toMatch(/recover succeeded/);
    expect(out.stdout).not.toMatch(/incident: (opened|closed|alarm)/);
    expect(JSON.parse(readFileSync(join(loops, ".watchdog.json"), "utf8")).incident ?? null).toBeNull();
    // The leader ticked (its lastTick moved) and left no incident open.
    expect(readRecord({ HOME: home })).toEqual({ lastTick: at(NOW) });
  });
});

describe("tick", () => {
  /**
   * A machine, galley, that works on two projects, alpha and beta, with a hub that answers by FACTS, and its phone.
   * ALPHA and BETA: how each one's dispatcher and backlog session stand.
   */
  function galley(
    /** @type {any} */ {
      alpha = {},
      beta = {},
      leads = {},
      seats = [],
      machines = ["galley", "pantry"],
    } = {},
  ) {
    const root = testTempDir("incident-tick");
    const home = join(root, "home");
    mkdirSync(join(home, ".risa"), { recursive: true });
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const w = {
      down: false,
      takes: true,
      leads: /** @type {Record<string, string>} */ ({ alpha: "galley", beta: "galley", ...leads }),
      seats,
      machines,
      alarms: /** @type {any[]} */ ([]),
      overs: /** @type {any[]} */ ([]),
      sent: /** @type {any[]} */ ([]),
      reports: /** @type {string[]} */ ([]),
      files: true,
      out: /** @type {string[]} */ ([]),
    };
    const set = (
      /** @type {string} */ name,
      { dispatch = "running", chat = true, capLeft = false, clean = false } = {},
    ) => {
      const loops = join(root, name, ".loops");
      mkdirSync(join(loops, ".sessions"), { recursive: true });
      writeFileSync(join(root, name, "risa.json"), JSON.stringify({ ...config, name }));
      rmSync(join(loops, ".dispatch.lock"), { force: true });
      if (dispatch !== "stopped" && !clean)
        writeFileSync(join(loops, ".dispatch.lock"), `${dispatch === "running" ? process.pid : DEAD_PID}\n`);
      const restarts = dispatch === "capped" ? [1, 2, 3].map((n) => iso(NOW - n * MIN)) : [];
      writeFileSync(join(loops, ".watchdog.json"), JSON.stringify({ restarts, capAsk: "a12", capLeft }));
      const record = chat ? LIVE : { ...LIVE, pid: DEAD_PID };
      writeFileSync(join(loops, ".sessions", "backlog.json"), JSON.stringify(record));
    };
    set("alpha", alpha);
    set("beta", beta);
    const machine = join(root, "machine.json");
    const repos = ["alpha", "beta"].map((n) => ({ path: join(root, n), work: true }));
    writeFileSync(machine, JSON.stringify({ repos, phone: { sender: ["ring"] } }));
    const env = childEnv({
      HOME: home,
      RISA_HUB_URL: "postgres://u:p@127.0.0.1:1/none",
      RISA_MACHINE_CONFIG: machine,
      RISA_MACHINE_NAME: "galley",
    });
    const hubCall = (/** @type {string} */ op, /** @type {any} */ a) => {
      if (w.down) throw new HubDown("no answer");
      if (op === "leads.list")
        return {
          ready: true,
          leads: Object.entries(w.leads).flatMap(([project, m]) => (m ? [{ project, machine: m }] : [])),
        };
      if (op === "seats.list") return { ready: true, seats: w.seats };
      if (op === "facts.list") return { ready: true, rows: w.machines.map((m) => ({ machine: m })) };
      if (op === "phone.file") {
        const open = w.alarms.find((x) => x.tag === a.tag && !x.over);
        if (open) return { id: open.id, filed: false, open };
        w.alarms.push(a);
        return { id: a.id, filed: true };
      }
      if (op === "phone.over") {
        const open = w.alarms.find((x) => x.id === a.id && !x.over);
        if (open) open.over = a.text;
        return { ended: open?.id ?? null, over: null };
      }
      throw new Error(`no ${op}`);
    };
    const go = (/** @type {number} */ minutes) => {
      const now = NOW + minutes * MIN;
      const failed = { failures: 3, since: iso(NOW), lastCheck: iso(now), raisedAt: iso(NOW) };
      const state = w.down ? failed : { failures: 0, since: null, lastCheck: iso(now), raisedAt: null };
      writeFileSync(join(home, ".risa", "hub-outage.json"), JSON.stringify(state));
      return tick({
        main: join(root, "alpha"),
        env,
        now,
        bootAt: null,
        hub: hubCall,
        out: (l) => void w.out.push(l),
        send: (n) => {
          w.sent.push(n);
          return w.takes ? { taken: true } : { taken: false, why: "no device" };
        },
        run: (_cmd, args) => {
          w.reports.push(args[args.indexOf("--report") + 1]);
          return w.files ? { status: 0, out: "a7\n" } : { status: 1, out: "no" };
        },
      });
    };
    const over15 = async (from = 0) => {
      for (const m of [0, 5, 10, 15]) await go(from + m);
      return w.alarms.map((a) => a.tag);
    };
    /** What NAME's dispatcher left in its state. */
    const mark = (/** @type {string} */ name, /** @type {object} */ state) =>
      writeFileSync(join(root, name, ".loops", ".dispatch.json"), JSON.stringify(state));
    /** NAME's dispatcher ended by an error of its own. */
    const crash = (/** @type {string} */ name) => {
      const stopped = {
        pid: DEAD_PID,
        stoppedAt: iso(NOW),
        why: "uncaught exception: the oven door",
        crashed: true,
      };
      mark(name, { stopped });
    };
    return { w, go, set, crash, mark, env, over15 };
  }

  it("files one alarm for a capped dispatcher, a backlog session that is gone or a silent machine", async () => {
    const capped = galley({ alpha: { dispatch: "capped" } });
    expect(await capped.over15()).toEqual(["dispatcher:alpha:galley"]);
    expect(capped.w.alarms[0].text).toContain("a12");
    expect(await galley({ beta: { chat: false } }).over15()).toEqual(["backlog:beta"]);
    // A project no machine leads, as with no store, is this one's.
    expect(await galley({ beta: { chat: false }, leads: { beta: "" } }).over15()).toEqual(["backlog:beta"]);
    const crashed = galley({ alpha: { dispatch: "stopped" } });
    crashed.crash("alpha");
    expect(await crashed.over15()).toEqual(["dispatcher:alpha:galley"]);
    const silent = galley({ leads: { beta: "pantry" }, machines: ["galley"], beta: { chat: false } });
    expect(await silent.over15()).toEqual(["machine:pantry"]);
  });

  it("rings nothing for what the user stopped or left down, nor for a backlog session another machine keeps", async () => {
    const stopped = { dispatch: "stopped", chat: false };
    const left = { dispatch: "capped", capLeft: true, chat: false };
    expect(await galley({ alpha: stopped, beta: left }).over15()).toEqual([]);
    // Stopped cleanly soon after it had kept failing.
    expect(await galley({ alpha: { dispatch: "capped", clean: true } }).over15()).toEqual([]);
    expect(await galley({ beta: { chat: false }, leads: { beta: "pantry" } }).over15()).toEqual([]);
  });

  it("watches a silent machine until it is heard from, though this one took over its project", async () => {
    const { w, go, over15 } = galley({ leads: { beta: "pantry" }, machines: ["galley"] });
    await go(-5);
    w.leads.beta = "galley";
    expect(await over15()).toEqual(["machine:pantry"]);
    expect(w.alarms[0].over).toBeUndefined();
    w.machines.push("pantry");
    await go(20);
    expect(w.alarms[0].over).toBeTruthy();
    expect(w.reports).toHaveLength(1);
  });

  it("sends it itself with the hub down, again until a phone took it, and files it once the hub is back", async () => {
    const { w, go } = galley();
    w.down = true;
    w.takes = false;
    for (const m of [0, 5, 10]) await go(m);
    expect(w.sent).toHaveLength(1);
    w.takes = true;
    for (const m of [15, 20]) await go(m);
    expect(w.sent.map((n) => [n.kind, n.tag])).toEqual([
      ["alarm", "hub"],
      ["alarm", "hub"],
    ]);
    w.down = false;
    await go(25);
    expect(w.alarms).toMatchObject([
      { id: w.sent[1].id, sentAt: expect.any(String), over: expect.any(String) },
    ]);
    expect(w.sent).toHaveLength(2);
  });

  it("keeps the backlog session's last known lead while the hub is down", async () => {
    const { w, go, env } = galley({ beta: { chat: false }, leads: { beta: "pantry" } });
    await go(-5);
    w.down = true;
    for (const m of [0, 5]) await go(m);
    expect(Object.keys(readRecord(env).incident?.things ?? {})).toEqual(["the hub"]);
  });

  it("joins another machine's open alarm, and still rings for what else is down here", async () => {
    const { w, over15 } = galley({ leads: { beta: "pantry" }, machines: ["galley"], alpha: { chat: false } });
    w.alarms.push({ id: "theirs", tag: "machine:pantry" });
    expect(await over15()).toEqual(["machine:pantry", "backlog:alpha"]);
  });

  it("leaves another machine's alarm to it, which may have named more, but for a silent one's", async () => {
    for (const [machines, isEnded] of /** @type {const} */ ([
      [["galley", "cellar"], false],
      [["galley"], true],
    ])) {
      const { w, go, over15 } = galley({
        leads: { beta: "pantry", gamma: "cellar" },
        machines: [...machines],
      });
      w.alarms.push({ id: "theirs", tag: "machine:pantry", machine: "cellar" });
      await over15();
      w.machines.push("pantry");
      await go(20);
      expect(Boolean(w.alarms[0].over)).toBe(isEnded);
    }
  });

  it("watches a backlog chat on its seat's machine, else where the chores are done (lead-handover)", async () => {
    const on = (/** @type {string} */ machine, lapsed = false) => ({
      seats: [{ project: "beta", role: "backlog", machine, lapsed }],
    });
    const beta = { chat: false };
    expect(await galley({ beta, ...on("pantry") }).over15()).toEqual([]);
    expect(await galley({ beta, ...on("pantry", true) }).over15()).toEqual(["backlog:beta"]);
    const led = { leads: { beta: "pantry" } };
    expect(await galley({ beta, ...led, ...on("galley") }).over15()).toEqual(["backlog:beta"]);
    // While the hub is away, as it last said.
    const { w, go } = galley({ beta, ...on("pantry") });
    await go(0);
    w.down = true;
    for (const m of [5, 10, 15, 20, 25]) await go(m);
    w.down = false;
    await go(30);
    expect(w.alarms.map((a) => a.tag)).not.toContain("backlog:beta");
  });

  it("ends a silent machine's alarm though it leads no project now, and leaves one heard from its own (RISA-6320)", async () => {
    for (const isEnded of [false, true]) {
      const machines = isEnded ? ["galley"] : ["galley", "cellar"];
      const { w, go, over15 } = galley({ leads: { beta: "pantry" }, machines });
      w.alarms.push({ id: "theirs", tag: "machine:pantry", machine: "cellar" });
      await over15();
      w.machines.push("pantry");
      await go(20);
      expect(Boolean(w.alarms[0].over)).toBe(isEnded);
    }
  });

  it("rings for no backlog session the user stopped keeping", async () => {
    const g = galley({ beta: { chat: false } });
    g.mark("beta", { keepAlive: { backlog: { stopped: true } } });
    expect(await g.over15()).toEqual([]);
  });

  it("drops the incident once its report is filed; a failed filing keeps it for the next tick", async () => {
    const { w, go, set, env } = galley({ alpha: { dispatch: "dead" } });
    await go(0);
    set("alpha");
    w.files = false;
    await go(5);
    expect(readRecord(env).incident).toBeTruthy();
    w.files = true;
    await go(10);
    expect(readRecord(env).incident).toBeUndefined();
    await go(15);
    expect(w.reports).toHaveLength(2);
  });
});
