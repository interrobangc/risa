// The last release's dispatch code beside this one's, ./index.ts's names first (RISA-5075): a dispatcher, a
// watchdog and a tender of two releases meet on every machine, and older releases import loops/dispatch.mjs.
// What each says is compared, never a stored copy (last-release.ts).
import { describe, expect, it } from "vitest";
import { besideRelease } from "../test-support/last-release.ts";

const OLD = "v0.45.0";
/** Ended with the offers behind scheduling's door (RISA-5063): no release took it from there. */
const ENDED = ["optionalImport"];

/** Its argv: the release's loops/sessions folder, a folder of files both write in, then what the test hands on. */
const HEAD = `
  const { join } = require("node:path");
  const [code, base, ...rest] = process.argv.slice(1);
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
/** The machine's incident record, opened by a gap in the leader's ticks and the bytes it leaves. */
const INCIDENT = `
  fresh();
  process.env.HOME = join(base, "home");
  const machine = join(base, "machine.json");
  fs.writeFileSync(mark(".dispatch.lock"), "99999999\\n");
  fs.writeFileSync(machine, JSON.stringify({ repos: [{ path: base, work: true }] }));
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

describe(`beside ${OLD}`, () => {
  const { both, run } = besideRelease(OLD, HEAD);

  it("exports from loops/dispatch.mjs every name that release's does, but those ended", () => {
    const [before, now] = both(`return Object.keys(await from("dispatch.mjs"));`);
    expect(before).toContain("tick");
    expect(before.filter((/** @type {string} */ name) => !now.includes(name))).toEqual(ENDED);
  });

  it("leaves the same intent and watchdog state, and reads what the other left as its own", () => {
    const left = [];
    for (const writer of /** @type {const} */ ([0, 1])) {
      left.push(run(writer, LEAVE));
      const [before, now] = both(READ);
      expect(now).toEqual(before);
      expect(now.keys).toEqual(before.keys);
      expect(now.facts).toMatchObject({ intent: true, state: { failures: 1 } });
      expect(now.decision.reason).toMatch(/^backing off after 1 failed recover/);
    }
    expect(left[1]).toEqual(left[0]);
  });

  it("reads a stay-down mark, as down.sh writes it, the same", () => {
    // recover.sh and down.sh are the writers, in shell: the bytes here are down.sh's shape.
    const mark = `${JSON.stringify({ at: "2026-01-01T09:00:00.000Z", why: "profiling" }, null, 2)}\n`;
    run(1, `fresh(); fs.writeFileSync(mark(".stay-down.json"), rest[0]); return 1;`, mark);
    const [before, now] = both(READ);
    expect(now).toEqual(before);
    expect(now.decision.reason).toMatch(/^stay-down: .*\(profiling\)/);
  });

  it("writes the same incident record, and reads the other's", () => {
    const left = [];
    for (const writer of /** @type {const} */ ([0, 1])) {
      left.push(run(writer, INCIDENT));
      const [before, now] = both(INCIDENT_READ);
      expect(now).toEqual(before);
      expect(now).toMatchObject({ quiet: true, record: { incident: { asked: false } } });
    }
    expect(left[1]).toEqual(left[0]);
  });

  it("writes the same state after a finish, and reads the keys the other reported", () => {
    const state = { lastTickAt: 1767261600000, finish: { reported: ["pie\tcode\t1"] }, landIdle: {} };
    const left = [];
    for (const writer of /** @type {const} */ ([0, 1])) {
      left.push(run(writer, FINISH, JSON.stringify(state)));
      const [before, now] = both(FINISH_READ);
      expect(now).toEqual(["pie\tcode\t1", "cake\tdirty\tdef"]);
      expect(now).toEqual(before);
    }
    expect(left[1]).toEqual(left[0]);
  });

  it("writes the dispatcher's and the watchdog's units, the same bytes on launchd and systemd", () => {
    const [before, now] = both(UNITS);
    expect(before).toHaveLength(5);
    expect(now).toEqual(before);
  });
});
