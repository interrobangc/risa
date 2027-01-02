// The last release's dispatch code beside this one's, ./index.ts's names first (RISA-5075): a dispatcher, a
// watchdog and a tender of two releases meet on every machine, and older releases import loops/dispatch.mjs.
// What each says is compared, never a stored copy (last-release.ts).
import { readFileSync, writeFileSync } from "node:fs";
import { lineWith } from "../test-support/line-with.ts";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { besideRelease } from "../test-support/last-release.ts";
import { tempDir } from "../test-support/test-temp.mjs";
import { readState } from "./state.ts";
import { leadStep } from "./step-lead.ts";
import { takeStep } from "./step.ts";

const OLD = "v0.45.0";
/** Ended: no release's code took one from there. */
const ENDED = [
  "HELPER_SESSION", // went with the dispatcher's own push (RISA-6311)
  "HOME_SESSION", // went with the home: no machine reports as one (RISA-1333)
  "branchMerged", // its one caller's own now (step-lanes.ts)
  "helperPrompt", // the same as HELPER_SESSION
  "laneAccountsTick", // a step, called another way (step-lanes.ts laneAccountsStep)
  "laneTick", // the same (laneClaimsStep)
  "optionalImport", // went with the offers behind scheduling's door (RISA-5063)
  "placeStep", // went with the placing: every machine claims for itself (step-place.ts claimStartStep, RISA-1333)
  "unblockStep", // a step, called another way (step-unblock.ts)
];

/** Its argv: the release's loops/sessions folder, a folder of files both write in, then what the test hands on. */
const HEAD = `
  const { join } = require("node:path");
  let [code, base, ...rest] = process.argv.slice(1);
  const from = (f) => import(join(code, "..", f));
  const fs = require("node:fs");
  /** The first of FILES (under loops/) this release has. */
  const first = (...files) => from(files.find((f) => fs.existsSync(join(code, "..", f))));
  const watchdog = () => first("dispatch/watchdog-facts.ts", "dispatch/watchdog.ts");
  const marks = () => first("dispatch/marks.ts", "dispatch/watchdog.ts");
  const mark = (f) => join(base, ".loops", f);
  const AT = 1767261600; // 2026-01-01T10:00:00Z, in seconds
  Object.assign(process.env, {
    RISA_CLOCK_FILE: join(base, "clock"),
    RISA_BOOT_TIME: String(AT - 300),
    RISA_FREE_GB: "50",
    RISA_HUB_URL: "",
    RISA_RECOVER_BIN: "/usr/bin/false",
    RISA_STATE_TENDER: "off",
    RISA_COURIER: "off",
    // No program there: never a preview unit on this machine's own launchd.
    RISA_TAILSCALE: join(base, "no-tailscale"),
  });
  const fresh = () => {
    fs.rmSync(base, { recursive: true, force: true });
    fs.mkdirSync(join(base, ".loops", ".sessions"), { recursive: true });
    fs.writeFileSync(join(base, "clock"), String(AT));
  };
`;

/** The kept intent, and the watchdog's own state after a real run whose recover failed; both files' bytes. */
const LEAVE = `
  fresh();
  const { keepIntent, signalIntent } = await marks();
  keepIntent(base, signalIntent("SIGTERM", "", AT * 1000));
  const run = [join(code, "..", "dispatch", "watchdog.ts"), "--main", base];
  const r = require("node:child_process").spawnSync(process.execPath, run, { encoding: "utf8", env: process.env });
  if (r.status !== 0) throw new Error(r.stderr);
  return [".dispatch-intent.json", ".watchdog.json"].map((f) => fs.readFileSync(mark(f), "utf8"));
`;
/** What the watchdog reads in the folder as it is, the fields of the whole decision. */
const READ = `
  const { collect } = await watchdog();
  const { decide } = await first("dispatch/watchdog-rules.ts", "dispatch/watchdog.ts");
  const facts = await collect(base, process.env);
  return { facts, keys: Object.keys(facts), decision: decide(facts) };
`;
/** The machine's incident record, opened by a dead dispatcher, and the bytes it leaves. */
const INCIDENT = `
  fresh();
  process.env.HOME = join(base, "home");
  const machine = join(base, "machine.json");
  fs.writeFileSync(mark(".dispatch.lock"), "99999999\\n");
  fs.writeFileSync(machine, JSON.stringify({ repos: [{ path: base, work: true }] }));
  fs.copyFileSync(process.env.RISA_CONFIG, join(base, "risa.json"));
  const env = { ...process.env, RISA_MACHINE_CONFIG: machine };
  const { tick, incidentFile } = await from("dispatch/incident.ts");
  await tick({ main: base, env, run: () => ({ status: 0, out: "a1" }), now: AT * 1000, bootAt: null });
  return fs.readFileSync(incidentFile(env), "utf8");
`;
const INCIDENT_READ = `
  process.env.HOME = join(base, "home");
  const { quietFor, readRecord } = await from("dispatch/incident.ts");
  const record = readRecord(process.env);
  return { record, quiet: quietFor(record, { now: AT * 1000, bootAt: null }) };
`;
/** The dispatcher's and the watchdog's units, for both hosts, on fictional folders. */
const UNITS = `
  const service = await from("dispatch/dispatcher-service.ts"), job = await from("fleet/autostart.ts");
  const o = { main: "/srv/my bakery", path: "/n/bin:/usr/bin", tool: "/opt/risa/loops" };
  return ["launchd", "systemd"].flatMap((kind) => [
    service.render(kind, { ...o, every: 45 }, "bakery.dispatch"),
    ...job.render(kind, { ...o, label: "bakery.watchdog" }),
  ]);
`;
/** The state file before a finish, with fields of other steps'; what is added to its reported keys; its bytes after. */
const FINISH = `
  fresh();
  const { addReported } = await first("dispatch/finish-act.ts", "landing/finish.ts");
  const state = mark(".dispatch.json");
  const left = [];
  addReported(base, "bread\\tcode\\tabc");
  left.push(fs.readFileSync(state, "utf8"));
  fs.writeFileSync(state, rest[0]);
  for (const key of ["cake\\tdirty\\tdef", "cake\\tdirty\\tdef"]) addReported(base, key);
  left.push(fs.readFileSync(state, "utf8"));
  return left;
`;
const FINISH_READ = `
  const { readReported } = await first("dispatch/finish-act.ts", "landing/finish.ts");
  return readReported(base);
`;
/**
 * The allowance as `dispatch --allow` writes it, and the state after a drain on it that also notes a swap:
 * both files' bytes. No session is live, so nothing is ended.
 */
const DRAIN = `
  fresh();
  process.env.RISA_MAIN = base;
  const { pathsOf } = await from("dispatch.mjs");
  const allow = [join(code, "..", "dispatch.mjs"), "--allow", "bread"];
  const r = require("node:child_process").spawnSync(process.execPath, allow, { encoding: "utf8", cwd: base, env: process.env });
  if (r.status !== 0) throw new Error(r.stderr);
  const p = pathsOf(base, process.env);
  fs.writeFileSync(p.state, rest[0]);
  const drain = { state: "draining", why: "5h 98.5%", resetsAt: null, unknown: false, allow: "bread" };
  const swap = { step: { old: {}, kept: [], held: [], holding: false, why: "", actions: [] },
    swap: { account: "lantern", from: "harbor", at: "2026-01-01T09:00:00.000Z" }, reported: ["inbox"], table: true, stored: false };
  const g = { facts: { now: AT * 1000 }, records: [], state: {}, processes: () => new Map() };
  const lines = [], out = (l) => lines.push(l), env = process.env, acct = { account: null };
  const old = join(code, "..", "dispatch/drain.ts");
  if (fs.existsSync(old)) (await import(old)).drainStep(p, g, drain, { dryRun: false, env, out, account: null, swap });
  else {
    const { drainStep } = await from("dispatch/step-drain.ts"), { takeStep } = await from("dispatch/step.ts");
    const facts = { p, g, env, mode: { dryRun: false } };
    takeStep(drainStep, facts, { drain, acct, auto: null, swap }).lines.forEach(out);
  }
  return { allow: fs.readFileSync(p.allow, "utf8"), state: fs.readFileSync(p.state, "utf8"), lines };
`;
const DRAIN_READ = `
  const { readAllowance } = await first("scheduling/drain-facts.ts", "dispatch/drain-core.ts");
  const { pathsOf, readState } = await from("dispatch.mjs");
  const p = pathsOf(base, process.env), { drain, swap } = readState(p.state);
  return { allow: readAllowance(p.allow), drain, swap };
`;
/** The pause's functions on a made-up hub kept in a file, so that two releases meet on its rows. */
const PAUSE_HEAD = `
  const rows = join(base, "hub.json"), state = mark(".dispatch.json");
  const hub = (op, a) => {
    const all = fs.existsSync(rows) ? JSON.parse(fs.readFileSync(rows, "utf8")) : {}, id = a.kind + " " + a.key;
    const keep = () => fs.writeFileSync(rows, JSON.stringify(all));
    if (op === "records.list")
      return Object.keys(all).filter((k) => k.startsWith(a.kind + " ")).map((k) => ({ key: k.slice(a.kind.length + 1), record: all[k].record }));
    if (op === "records.put") { all[id] = { record: a.record, at: a.at }; keep(); return { written: true }; }
    const was = all[id]; delete all[id]; keep();
    return { deleted: was ? was.at : null };
  };
  process.env.RISA_CONFIG = join(code, "..", "fixture-project", "risa.json");
  process.env.RISA_MACHINE_NAME = "galley";
  const env = process.env, now = AT * 1000;
  const { pauseCommand } = await first("dispatch/pause-here.ts", "dispatch/pause-command.ts");
  const { syncPause } = await first("dispatch/pause-here.ts", "dispatch/dispatch-pause.ts");
  const command = (o) => pauseCommand({ main: base, caller: null, env, now, hub, ...o });
  const sync = () => syncPause({ state, project: "fixture", machine: "galley", env, follower: true, opts: { hub, now } });
  const left = () => [state, rows].map((f) => fs.readFileSync(f, "utf8"));
`;
/** A pause by hand, kept in the state and sent to the hub by the next tick; the bytes of both. */
const PAUSE = `
  fresh();
  ${PAUSE_HEAD}
  fs.writeFileSync(state, rest[0]);
  const said = command({ pause: "the oven is out" });
  return { said, lines: sync(), left: left() };
`;
/** What a dispatcher with no pause of its own takes from the hub's rows as they are, which stay so. */
const PAUSE_READ = `
  ${PAUSE_HEAD}
  const kept = left();
  fs.writeFileSync(state, "{}");
  const lines = sync(), { paused } = JSON.parse(fs.readFileSync(state, "utf8"));
  [state, rows].forEach((f, i) => fs.writeFileSync(f, kept[i]));
  return { lines, paused };
`;
/** The other release lifts it, in the folder its writer (its argument) left it in. */
const RESUME = `
  base = join(base, "writer-" + rest[0], "pause");
  ${PAUSE_HEAD}
  const said = command({ resume: true });
  return { said, lines: sync(), left: left() };
`;
/** The state a pause is kept in. */
const PAUSED_FROM = { lastTickAt: 1767261600000, landIdle: {} };
const NAMES = `return Object.keys(await from("dispatch.mjs"));`;
/** What the watchdog reads by a stay-down mark: recover.sh and down.sh are its writers, in shell, and the bytes here are down.sh's shape. */
const DOWN = `
  fresh();
  fs.writeFileSync(mark(".stay-down.json"), JSON.stringify({ at: "2026-01-01T09:00:00.000Z", why: "profiling" }, null, 2) + "\\n");
  ${READ}
`;
/** The dispatchers a release leaves: each one's name, the lock the watchdog reads, and whether it is held. */
const WORLDS = /** @type {const} */ ([
  ["running", "live", true],
  ["stale", "stale", false],
  ["stuck", "live", true],
  ["stuck, as an older release says it", "live", true],
  ["paused", "live", true],
  ["stopped", "none", false],
]);
/** BODY once in each world, in a folder of the world's own, all in one process: a start of a release is most of its time. */
const inWorlds = (/** @type {string} */ body) => `
  const top = base, pid = rest[0], left = {};
  for (const world of ${JSON.stringify(WORLDS.map(([name]) => name))}) {
    base = join(top, world);
    process.env.RISA_CLOCK_FILE = join(base, "clock");
    rest = [world, pid];
    left[world] = await (async () => { ${body} })();
  }
  return left;
`;
/** What a release's dispatcher leaves for WORLD, with PID for a live one: its state, lock, cap and marks. */
const WORLD = `
  fresh();
  const [world, pid] = [rest[0], Number(rest[1])];
  const { pathsOf, takeLock, updateState } = await from("dispatch.mjs");
  const { signalIntent, keepIntent } = await marks();
  const p = pathsOf(base, process.env), now = AT * 1000;
  const ago = (s) => now - s * 1000;
  const state = {
    running: { lastTickAt: ago(20) },
    stale: { lastTickAt: ago(20) },
    stuck: { lastTickAt: ago(7200) },
    "stuck, as an older release says it": { stuck: { lastTickAt: ago(7200) } },
    paused: { lastTickAt: ago(20), paused: { at: new Date(ago(60)).toISOString(), why: "the oven is out" } },
    stopped: { lastTickAt: ago(20), stopped: { pid: 99999999, stoppedAt: new Date(ago(9)).toISOString(), why: "SIGTERM" } },
  }[world];
  updateState(p.state, (s) => void Object.assign(s, state));
  if (world !== "stopped") takeLock(p.lock, { pid: world === "stale" ? 99999999 : pid });
  else keepIntent(base, signalIntent("SIGTERM", "", ago(9)));
  return Object.fromEntries([p.state, p.lock].map((f) => [f, fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null]));
`;
/** The dispatcher as the release's own readers give it, and whether it takes the lock: one it takes it frees. */
const TAKE = `
  const { lockHolder, pathsOf, readState, storedCap, takeLock } = await from("dispatch.mjs");
  const p = pathsOf(base, process.env);
  const holder = lockHolder(p.lock), took = takeLock(p.lock, { pid: process.pid });
  if (took.ok) fs.unlinkSync(p.lock);
  return { holder, took, cap: storedCap(p.cap), state: readState(p.state) };
`;
/** `dispatch --cap 3`, and the bytes it leaves. */
const CAP = `
  fresh();
  process.env.RISA_MAIN = base;
  require("node:child_process").execFileSync("git", ["init", "-q", base]); // it counts the worktrees
  const args = [join(code, "..", "dispatch.mjs"), "--cap", "3"];
  const r = require("node:child_process").spawnSync(process.execPath, args, { encoding: "utf8", cwd: base, env: process.env });
  if (r.status !== 0) throw new Error(r.stderr);
  return fs.readFileSync(mark(".prd-cap"), "utf8");
`;
/** The dispatcher at DISPATCH (another release's) started here, stopped by this one, its lock taken. */
const STOP = `
  fresh();
  const off = ["RISA_KEEP_SESSIONS", "RISA_MESSAGES_WATCH", "RISA_USAGE_WATCH", "RISA_PICKUP_EVERY"];
  const env = { ...process.env, RISA_MAIN: base, ...Object.fromEntries(off.map((k) => [k, "off"])) };
  delete env.RISA_CLOCK_FILE;
  const child = require("node:child_process").spawn(process.execPath, [rest[0], "--every", "1"], { cwd: base, env, stdio: ["ignore", "ignore", "pipe"] });
  let err = "", gone = null;
  child.stderr.on("data", (d) => (err += d));
  const exited = new Promise((r) => child.on("exit", (c, s) => r((gone = c ?? s))));
  const { lockHolder, pathsOf, readState, stopHolder, takeLock } = { ...(await from("dispatch.mjs")), ...(await first("dispatch/state.ts")) };
  const p = pathsOf(base, env);
  // Up once it holds its lock and has recorded its code.
  while (!(lockHolder(p.lock) === child.pid && readState(p.state).code?.pid === child.pid)) {
    if (gone !== null) throw new Error("the dispatcher ended (" + gone + "): " + err);
    await new Promise((r) => setTimeout(r, 50));
  }
  const freed = await stopHolder(p, child.pid, "--stop");
  const code = await exited;
  const { pid, why, by } = readState(p.state).stopped;
  return { freed, code, its: pid === child.pid, why, by, took: takeLock(p.lock, { pid: process.pid }) };
`;

/**
 * BODIES (a name each), run in one process, each in a folder of its own name among WRITER's and with the environment as it was
 * before the last: a start of a release is most of a short script's time. By name, what each said, or its error.
 */
const each = (/** @type {number} */ writer, /** @type {Record<string, string>} */ bodies) => `
  const top = join(base, "writer-${writer}"), given = { ...process.env }, all = JSON.parse(rest[0]), left = {};
  const inEach = async (name, body) => {
    base = join(top, name);
    for (const k of Object.keys(process.env)) if (!(k in given)) delete process.env[k];
    Object.assign(process.env, given, { RISA_CLOCK_FILE: join(base, "clock") });
    rest = all[name] ?? [];
    try {
      left[name] = { said: await body() };
    } catch (e) {
      left[name] = { error: String(e?.stack ?? e) };
    }
  };
  ${Object.entries(bodies)
    .map(([name, body]) => `await inEach(${JSON.stringify(name)}, async () => { ${body} });`)
    .join("\n")}
  return left;
`;

describe(`beside ${OLD}`, () => {
  const { both, run } = besideRelease(OLD, HEAD);

  /** What each release writes and the two then read of it, by subject: all of it once, for the cases below. */
  const subjects = (() => {
    const lastTickAt = 1767261600000;
    const finish = { lastTickAt, finish: { reported: ["pie\tcode\t1"] }, landIdle: {} };
    const drain = {
      lastTickAt,
      drain: { state: "limited", unknownReported: true, reported: ["deep"] },
    };
    const given = JSON.stringify({
      finish: [JSON.stringify(finish)],
      drain: [JSON.stringify(drain)],
      pause: [JSON.stringify(PAUSED_FROM)],
    });
    const write = (/** @type {number} */ writer) =>
      each(writer, {
        marks: LEAVE,
        incident: INCIDENT,
        finish: FINISH,
        drain: DRAIN,
        cap: CAP,
        pause: PAUSE,
        names: NAMES,
        units: UNITS,
      });
    const read = (/** @type {number} */ writer) =>
      each(writer, {
        marks: READ,
        incident: INCIDENT_READ,
        finish: FINISH_READ,
        drain: DRAIN_READ,
        cap: TAKE,
        pause: PAUSE_READ,
        down: DOWN,
      });
    /** @type {{ wrote: any, reads: any[] }[] | undefined} */
    let made;
    const said = (/** @type {{ said?: any, error?: string }} */ one) => {
      expect(one.error).toBeUndefined();
      return one.said;
    };
    /** For each writer: what it left of SUBJECT, and what the old release and this one read there. */
    return (/** @type {string} */ subject) => {
      made ??= /** @type {const} */ ([0, 1]).map((writer) => ({
        wrote: run(writer, write(writer), given),
        reads: both(read(writer), "{}"),
      }));
      return made.map(({ wrote, reads }) => ({
        // One only written or only read is said once.
        left: subject in wrote && said(wrote[subject]),
        reads: reads.flatMap((r) => (subject in r ? [said(r[subject])] : [])),
      }));
    };
  })();

  it("exports from loops/dispatch.mjs every name that release's does, but those ended", () => {
    const [before, now] = subjects("names").map(({ left }) => left);
    expect(before).toContain("tick");
    expect(before.filter((/** @type {string} */ name) => !now.includes(name))).toEqual(ENDED);
  });

  it("leaves the same intent and watchdog state, and reads what the other left as its own", () => {
    const wrote = subjects("marks").map(({ left, reads: [before, now] }) => {
      expect(now).toEqual(before);
      expect(now.keys).toEqual(before.keys);
      expect(now.facts).toMatchObject({ intent: true, state: { failures: 1 } });
      expect(now.decision.reason).toEqual(lineWith(/^backing off\b.*\b1\b/));
      return left;
    });
    expect(wrote[1]).toEqual(wrote[0]);
  });

  it("reads a stay-down mark, as down.sh writes it, the same", () => {
    const [before, now] = subjects("down")[0].reads;
    expect(now).toEqual(before);
    expect(now.decision.reason).toMatch(/^stay-down: .*\(profiling\)/);
  });

  it("reads the incident record the other left open, and stays quiet for it", () => {
    for (const { reads } of subjects("incident")) {
      const [before, now] = reads;
      expect(now).toEqual(before);
      expect(now).toMatchObject({ quiet: true, record: { incident: { start: "2026-01-01T10:00:00Z" } } });
    }
  });

  it("writes the same state after a finish, and reads the keys the other reported", () => {
    const wrote = subjects("finish").map(({ left, reads: [before, now] }) => {
      expect(now).toEqual(["pie\tcode\t1", "cake\tdirty\tdef"]);
      expect(now).toEqual(before);
      return left;
    });
    expect(wrote[1]).toEqual(wrote[0]);
  });

  it("writes the same allowance, drain and swap, and reads the other's", () => {
    const wrote = subjects("drain").map(({ left, reads: [before, now] }) => {
      expect(now).toEqual(before);
      expect(now).toEqual({
        allow: "bread",
        drain: { state: "draining", unknownReported: false, reported: [], allow: "bread" },
        swap: { at: "2026-01-01T09:00:00.000Z", reported: ["inbox"] },
      });
      return left;
    });
    expect(wrote[1]).toEqual(wrote[0]);
  });

  it("pauses the same in the state and on the hub, takes the other's pause, and lifts it", () => {
    const left = [];
    for (const [writer, { left: set, reads }] of subjects("pause").entries()) {
      expect(JSON.parse(set.left[1])).toMatchObject({
        "dispatch-pause fixture": { record: { project: "fixture", why: "the oven is out" } },
      });
      const [before, now] = reads;
      expect(now).toEqual(before);
      expect(now.paused).toMatchObject({ why: "the oven is out", hub: true });
      const lifted = run(writer === 0 ? 1 : 0, RESUME, String(writer));
      expect(JSON.parse(lifted.left[0])).toMatchObject({ ...PAUSED_FROM, paused: null });
      expect(JSON.parse(lifted.left[1])).not.toHaveProperty(["dispatch-pause fixture"]);
      left.push([set, lifted]);
    }
    expect(left[1]).toEqual(left[0]);
  });

  /** Each writer's worlds, then what each release's watchdog reads there and its dispatcher takes: once for the cases below. */
  const worlds = (() => {
    /** @type {{ wrote: any, reads: any[], takes: any[] }[] | undefined} */
    let made;
    const pid = String(process.pid);
    const all = (/** @type {0 | 1} */ writer) => ({
      wrote: run(writer, inWorlds(WORLD), pid),
      reads: both(inWorlds(READ)),
      takes: both(inWorlds(TAKE)),
    });
    return () => (made ??= [all(0), all(1)]);
  })();

  it.each(WORLDS)(
    "leaves a dispatcher %s that each release's watchdog and dispatcher take as its own",
    (world, lock, held) => {
      const left = worlds().map(({ wrote, reads, takes }) => {
        const [before, now] = reads.map((r) => r[world]);
        expect(now).toEqual(before);
        expect(now.facts.dispatcher.lock).toBe(lock);
        const [old, own] = takes.map((r) => {
          const t = r[world];
          return { ...t, took: { ok: t.took.ok, by: t.took.pid ?? null } };
        });
        expect(own).toEqual(old);
        expect(own.took).toEqual({ ok: !held, by: held ? process.pid : null });
        return [wrote[world], before, old];
      });
      expect(left[1]).toEqual(left[0]);
    },
  );

  it("stores the same lane cap, and reads the other's", () => {
    for (const { left, reads } of subjects("cap")) {
      expect(left).toBe("3\n");
      expect(reads.map((t) => t.cap)).toEqual([3, 3]);
    }
  });

  it("stops a dispatcher of that release and takes its lock, as that release does this one's", () => {
    const dispatchers = both(`return join(code, "..", "dispatch.mjs");`);
    for (const stopper of /** @type {const} */ ([1, 0]))
      expect(run(stopper, STOP, dispatchers[1 - stopper])).toEqual({
        ...{ freed: true, code: 0, its: true, why: "SIGTERM", by: "--stop", took: { ok: true } },
      });
  });

  it("writes the dispatcher's and the watchdog's units, the same bytes on launchd and systemd", () => {
    const [before, now] = subjects("units").map(({ left }) => left);
    expect(before).toHaveLength(5);
    expect(now).toEqual(before);
  });
});

// A machine that upgrades keeps its dispatcher's state file: the home model's keys in it (RISA-1333).
describe("a state file an older release's home gate wrote", () => {
  it("loads, and the lead step drops the home's keys and keeps the rest", () => {
    const dir = tempDir("dispatch-old-state-");
    const state = join(dir, ".dispatch.json");
    const old = {
      lastTickAt: 1767261600000,
      home: { pid: 4242, holds: true, machine: "galley", at: 1767261600000 },
      homeHeld: { since: 1767261000000, reported: true },
      offer: { topic: "oven-timer", at: "2026-01-01T09:00:00.000Z", needs: [] },
      finish: { reported: ["pie\tcode\t1"] },
    };
    writeFileSync(state, JSON.stringify(old));
    expect(readState(state)).toMatchObject({ lastTickAt: old.lastTickAt, finish: old.finish });

    const env = { RISA_CONFIG: FIXTURE_CONFIG, RISA_MACHINE_CONFIG: join(dir, "machine.json"), HOME: dir };
    const home = {
      INBOX_LEAD: "inbox",
      targetOf: () => ({ store: {}, project: "bakery" }),
      inboxKeeper: () => null,
      leadTick: () => ({ holds: true, since: "2026-01-01T09:00:00.000Z", took: true }),
      seatTick: () => ({ holds: true, since: "2026-01-01T09:00:00.000Z", took: true }),
      seatsNow: () => ({ seats: [] }),
    };
    const facts = {
      p: { main: dir, state },
      g: { state: readState(state), facts: {} },
      env,
      mode: { dryRun: false },
      handed: {},
    };
    const took = takeStep(leadStep, /** @type {any} */ (facts), /** @type {any} */ ({ home, hub: null }));
    expect(took.result).toMatchObject({ holds: true });
    const now = JSON.parse(readFileSync(state, "utf8"));
    expect(Object.keys(now).filter((k) => ["home", "homeHeld", "offer"].includes(k))).toEqual([]);
    expect(now).toMatchObject({ lastTickAt: old.lastTickAt, finish: old.finish, lead: { holds: true } });
  });
});
