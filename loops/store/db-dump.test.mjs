// `risa db dump` and the nightly run (loops/store/db-dump.ts), its start from the state tender
// (loops/fleet/state-tender.ts) and its lines in `risa db status` (loops/store/db-cli.ts). No real
// command runs: RUN plays a fictional pg_dump and report script and records each call.
// With RISA_TEST_PG_URL set and the Postgres tools found, one test dumps and restores a
// scratch database for real.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { dbMain } from "./db-cli.ts";
import {
  DUMPS_DIR,
  KEEP,
  REPORT_SCRIPT,
  STATE_FILE,
  dump,
  dumpsDir,
  isHubHost,
  nightly,
  nightlyDue,
  nightlyIfDue,
  nightlyState,
  readState,
  realRun,
  reportMain,
  stampOf,
} from "./db-dump.ts";
import { URL_FILE } from "./db-setup.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { HubDown, connect } from "./hub-db.ts";
import { findPgTools, pgEnv, socketEnv, urlParts } from "./pg-tools.ts";
import { runTender as tenderRun } from "../fleet/door.ts";
import { stubScanners } from "../test-support/stub-scanners.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { childEnv } from "../test-support/test-env.mjs";

const TOOLS = "/opt/fictional-pg/bin";
const SECRET = "sea-salt-secret";
const HUB = `postgres://fleet:${SECRET}@100.101.102.103:5432/fleet`;
const HOUR = 3_600_000;
/** No pid here is a real process: the machine is never asked whether one lives (RISA-5545). */
const gone = () => false;
/** A local time on 2026-12-01. */
const at = (/** @type {number} */ h, m = 0) => new Date(2026, 11, 1, h, m).getTime();

/**
 * A fictional machine: RUN plays pg_dump (writing its --file, or failing with STATE.fail's
 * line) and the report script (exit STATE.report); CALLS records each.
 */
function fake() {
  const state = { fail: /** @type {string | null} */ (null), report: 0 };
  /** @type {{ cmd: string, args: string[], env?: Record<string, string | undefined>, cwd?: string, seen?: string[] }[]} */
  const calls = [];
  /** @type {import("./db-dump.ts").Run} */
  const run = (cmd, args, { env, cwd } = {}) => {
    const file = args[args.indexOf("--file") + 1];
    const call = { cmd, args, env, cwd, seen: file ? readdirSync(join(file, "..")) : undefined };
    calls.push(call);
    if (cmd === join(TOOLS, "pg_dump")) {
      if (state.fail) return { status: 1, out: "", err: `${state.fail}\nsecond line\n` };
      writeFileSync(file, "PGDMP fictional");
      return { status: 0, out: "", err: "" };
    }
    if (cmd === process.execPath) return { status: state.report, out: "", err: "" };
    return { status: 127, out: "", err: `${cmd}: not found` };
  };
  const dumps = () => calls.filter((c) => c.cmd === join(TOOLS, "pg_dump")).length;
  return { state, calls, run, dumps };
}

/** A temp HOME with no machine config, and the env for it. */
function home(/** @type {Record<string, string | undefined>} */ over = {}) {
  const dir = testTempDir("db-dump-home-");
  return {
    dir,
    env: childEnv({
      HOME: dir,
      PATH: process.env.PATH,
      RISA_MACHINE_CONFIG: "",
      RISA_MACHINE_NAME: "galley",
      RISA_HUB_URL: HUB,
      ...over,
    }),
  };
}

describe("dump", () => {
  it("runs pg_dump by path in custom format, the password only in its env; the file appears renamed, 0600 in a 0700 folder", () => {
    const f = fake();
    const dir = join(testTempDir("db-dump-"), "hub-dumps");
    const got = dump({
      url: HUB,
      dir,
      run: f.run,
      now: at(3, 5),
      tools: TOOLS,
      env: childEnv({ PATH: "/usr/bin" }),
    });
    expect(got.ok).toBe(true);
    const [c] = f.calls;
    expect(c.cmd).toBe(join(TOOLS, "pg_dump"));
    expect(c.args).toContain("--format=custom");
    // Pictures that wait on the hub are in an unlogged table.
    expect(c.args).toContain("--no-unlogged-table-data");
    expect(c.args.join(" ")).not.toContain(SECRET);
    expect(c.env?.PGPASSWORD).toBe(SECRET);
    expect(c.env?.PGHOST).toBe("100.101.102.103");
    expect(c.env?.PGDATABASE).toBe("fleet");
    // While the tool ran, only the temporary name was there.
    expect(c.seen?.filter((n) => n.endsWith(".dump"))).toEqual([]);
    const name = `fleet-${stampOf(at(3, 5))}.dump`;
    expect(readdirSync(dir)).toEqual([name]);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600);
    expect(got.line).not.toContain(SECRET);
  });

  it(`with nine dumps the two oldest go (KEEP ${KEEP}); a file of another name stays`, () => {
    const f = fake();
    const dir = testTempDir("db-dump-");
    const old = Array.from({ length: 8 }, (_, i) => `fleet-${stampOf(at(3) - (i + 1) * 24 * HOUR)}.dump`);
    for (const n of [...old, "notes.txt", "fleet-latest.dump"]) writeFileSync(join(dir, n), "x");
    expect(dump({ url: HUB, dir, run: f.run, now: at(3), tools: TOOLS }).ok).toBe(true);
    const left = readdirSync(dir).sort();
    expect(left).toContain("notes.txt");
    expect(left).toContain("fleet-latest.dump");
    expect(left).not.toContain(old[7]);
    expect(left).not.toContain(old[6]);
    expect(left.filter((n) => /-\d{8}-\d{6}\.dump$/.test(n))).toHaveLength(KEEP);
  });

  it("a failing tool: no final file, the temporary one removed, the tool's line returned", () => {
    const f = fake();
    f.state.fail = "pg_dump: error: connection to server failed";
    const dir = testTempDir("db-dump-");
    const got = dump({ url: HUB, dir, run: f.run, now: at(3), tools: TOOLS });
    expect(got).toMatchObject({ ok: false, line: "pg_dump: error: connection to server failed" });
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("isHubHost", () => {
  const interfaces = /** @type {any} */ ({
    utun4: [{ address: "100.101.102.103" }],
    lo0: [{ address: "127.0.0.1" }],
  });
  const lookup = async (/** @type {string} */ h) =>
    h === "harbour.tail" ? ["100.101.102.103"] : ["100.64.9.9"];
  it("a local address, a name resolving to one and localhost: yes; another machine and pglite: no", async () => {
    const yes = (/** @type {string} */ u) => isHubHost(u, { interfaces, lookup });
    expect(await yes(HUB)).toBe(true);
    expect(await yes("postgres://fleet:x@harbour.tail:5432/fleet")).toBe(true);
    expect(await yes("postgres://fleet:x@localhost/fleet")).toBe(true);
    expect(await yes("postgres://fleet:x@100.64.9.9:5432/fleet")).toBe(false);
    expect(await yes("postgres://fleet:x@quay.tail:5432/fleet")).toBe(false);
    expect(await yes(`pglite:${testTempDir("db-dump-pg-")}`)).toBe(false);
  });
});

describe("nightlyDue", () => {
  const today = [`fleet-${stampOf(at(3, 1))}.dump`];
  const yesterday = [`fleet-${stampOf(at(3, 1) - 24 * HOUR)}.dump`];
  it("follows the host, today's dump, the report to go, the hour and the last try", () => {
    expect(nightlyDue({ now: at(4), host: false, files: [] })).toBe(false);
    expect(nightlyDue({ now: at(4), host: true, files: today })).toBe(false);
    expect(nightlyDue({ now: at(4), host: true, files: today, toReport: true })).toBe(true);
    expect(nightlyDue({ now: at(2, 59), host: true, files: yesterday })).toBe(false);
    expect(nightlyDue({ now: at(4), host: true, files: yesterday, lastTry: at(3, 30) })).toBe(false);
    expect(nightlyDue({ now: at(4), host: true, files: yesterday, lastTry: at(2, 59) })).toBe(true);
    expect(nightlyDue({ now: at(4), host: true, files: yesterday })).toBe(true);
  });
});

describe("nightly", () => {
  it("reports a failure once per run and again on a new line; a success clears the run", () => {
    const f = fake();
    const { env } = home();
    /** @type {string[]} */
    const reports = [];
    const report = (/** @type {string} */ line) => (reports.push(line), 0);
    const go = (/** @type {number} */ now) =>
      nightly({ env, run: f.run, report, now, pid: 4101, alive: gone, tools: TOOLS });
    f.state.fail = "pg_dump: error: connection refused";
    expect(go(at(3))).toBe(1);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toContain("connection refused");
    expect(go(at(4))).toBe(1);
    expect(reports).toHaveLength(1);
    f.state.fail = "pg_dump: error: password authentication failed";
    go(at(5));
    expect(reports).toHaveLength(2);
    expect(reports[1]).toContain("password authentication failed");
    f.state.fail = null;
    expect(go(at(6))).toBe(0);
    const ok = readState(dumpsDir(env)).dump;
    expect(ok).toMatchObject({ failures: 0, toReport: null, line: null });
    expect(ok?.lastOk).toBe(new Date(at(6)).toISOString());
    // The next day's failure starts a new run: reported again, the same line as before.
    f.state.fail = "pg_dump: error: password authentication failed";
    go(at(3) + 24 * HOUR);
    expect(reports).toHaveLength(3);
  });

  it("a report exiting 1 stays to go; the next run with today's dump reports only, and once it goes, nothing more", () => {
    const f = fake();
    const { env } = home();
    const dir = dumpsDir(env);
    let code = 1;
    let reports = 0;
    const report = () => (reports++, code);
    const go = (/** @type {number} */ now) =>
      nightly({ env, run: f.run, report, now, pid: 4101, alive: gone, tools: TOOLS });
    f.state.fail = "pg_dump: error: disk full";
    go(at(3));
    expect(readState(dir).dump).toMatchObject({ reported: null });
    expect(readState(dir).dump?.toReport).toContain("disk full");
    expect(nightlyState(dir).toReport).toBe(true);
    // A dump of today taken by hand: the run is due for the report alone.
    writeFileSync(join(dir, `fleet-${stampOf(at(3, 30))}.dump`), "x");
    expect(nightlyDue({ now: at(4, 1), host: true, ...nightlyState(dir) })).toBe(true);
    const before = f.dumps();
    code = 0;
    go(at(4, 1));
    expect(f.dumps()).toBe(before);
    expect(reports).toBe(2);
    expect(readState(dir).dump).toMatchObject({ toReport: null });
    expect(readState(dir).dump?.reported).toContain("disk full");
    expect(nightlyDue({ now: at(5, 2), host: true, ...nightlyState(dir) })).toBe(false);
    go(at(5, 2));
    expect(reports).toBe(2);
    expect(f.dumps()).toBe(before);
  });

  it("a failed dump with none from today is due again past the hour, and that run dumps again", () => {
    const f = fake();
    const { env } = home();
    const dir = dumpsDir(env);
    f.state.fail = "pg_dump: error: timeout";
    nightly({ env, run: f.run, report: () => 0, now: at(3), pid: 4101, alive: gone, tools: TOOLS });
    expect(nightlyDue({ now: at(3, 30), host: true, ...nightlyState(dir) })).toBe(false);
    expect(nightlyDue({ now: at(4, 1), host: true, ...nightlyState(dir) })).toBe(true);
    f.state.fail = null;
    expect(
      nightly({ env, run: f.run, report: () => 0, now: at(4, 1), pid: 4102, alive: gone, tools: TOOLS }),
    ).toBe(0);
    expect(f.dumps()).toBe(2);
    expect(nightlyDue({ now: at(5, 2), host: true, ...nightlyState(dir) })).toBe(false);
  });

  it("finding a live try of another pid: no pg_dump, the state file unchanged; a dead one: it runs and writes its own", () => {
    const f = fake();
    const { env } = home();
    const dir = dumpsDir(env);
    mkdirSync(dir, { recursive: true });
    const text = `${JSON.stringify({ v: 1, try: { at: new Date(at(3)).toISOString(), pid: 7777 } })}\n`;
    writeFileSync(join(dir, STATE_FILE), text);
    const go = (/** @type {boolean} */ live) =>
      nightly({
        env,
        run: f.run,
        report: () => 0,
        now: at(3, 1),
        pid: 4101,
        alive: () => live,
        tools: TOOLS,
      });
    expect(go(true)).toBe(0);
    expect(f.dumps()).toBe(0);
    expect(readFileSync(join(dir, STATE_FILE), "utf8")).toBe(text);
    expect(go(false)).toBe(0);
    expect(f.dumps()).toBe(1);
    expect(readState(dir).try).toEqual({ at: new Date(at(3, 1)).toISOString(), pid: 4101 });
  });
});

describe("the report", () => {
  /** A project's main checkout at ROOT/NAME with the fixture's config, renamed. */
  const project = (/** @type {string} */ root, /** @type {string} */ name, self = false) => {
    const dir = join(root, name);
    mkdirSync(join(dir, ".git"), { recursive: true });
    const base = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(
      join(dir, "risa.json"),
      JSON.stringify({ ...base, name, tool: { ...base.tool, ...(self ? { self: true } : {}) } }),
    );
    return dir;
  };

  it("reportMain: Risa's own checkout whatever the order, else the first, else null", () => {
    const root = testTempDir("db-dump-repos-");
    const bakery = project(root, "bakery");
    const toolsmith = project(root, "toolsmith", true);
    const machine = (/** @type {string[]} */ paths) =>
      /** @type {any} */ ({ repos: paths.map((path) => ({ path })) });
    expect(reportMain({ machine: machine([bakery, toolsmith]) })).toBe(toolsmith);
    expect(reportMain({ machine: machine([toolsmith, bakery]) })).toBe(toolsmith);
    const chandlery = project(root, "chandlery");
    expect(reportMain({ machine: machine([chandlery, bakery]) })).toBe(chandlery);
    expect(reportMain({ machine: machine([]) })).toBeNull();
    expect(reportMain({ machine: null })).toBeNull();
  });

  it("reportMain: a repo whose risa.json isn't JSON is named on stderr, Risa's own is still returned", () => {
    const root = testTempDir("db-dump-repos-");
    const broken = project(root, "bakery");
    writeFileSync(join(broken, "risa.json"), "not json");
    const toolsmith = project(root, "toolsmith", true);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const machine = /** @type {any} */ ({ repos: [broken, toolsmith].map((path) => ({ path })) });
      expect(reportMain({ machine })).toBe(toolsmith);
      const lines = spy.mock.calls.map((c) => String(c[0]));
      expect(lines.some((l) => l.startsWith("db-dump:") && l.includes(broken))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it("the default report runs this release's report script under node with --main, never --risa", () => {
    const root = testTempDir("db-dump-repos-");
    const bakery = project(root, "bakery");
    const toolsmith = project(root, "toolsmith", true);
    const machineFile = join(root, "machine.json");
    writeFileSync(machineFile, JSON.stringify({ repos: [{ path: bakery }, { path: toolsmith }] }));
    const f = fake();
    const { env } = home({ RISA_MACHINE_CONFIG: machineFile });
    f.state.fail = "pg_dump: error: no space left";
    nightly({ env, run: f.run, now: at(3), pid: 4101, alive: gone, tools: TOOLS });
    const reported = f.calls.filter((c) => c.cmd === process.execPath);
    expect(reported).toHaveLength(1);
    const [r] = reported;
    expect(r.args[0]).toBe(REPORT_SCRIPT);
    expect(REPORT_SCRIPT.startsWith("/")).toBe(true);
    expect(REPORT_SCRIPT.endsWith(join("loops", "commands", "report.ts"))).toBe(true);
    expect(r.args[1]).toContain("no space left");
    expect(r.args).toContain("--evidence");
    expect(r.args.slice(r.args.indexOf("--main"), r.args.indexOf("--main") + 2)).toEqual([
      "--main",
      toolsmith,
    ]);
    expect(r.args).not.toContain("--risa");
    expect(r.args.some((a) => a === "risa")).toBe(false);
    expect(readState(dumpsDir(env)).dump?.toReport).toBeNull();
  });

  it("with no repos named: no report command, the line kept to report", () => {
    const root = testTempDir("db-dump-repos-");
    const machineFile = join(root, "machine.json");
    writeFileSync(machineFile, JSON.stringify({ repos: [] }));
    const f = fake();
    const { env } = home({ RISA_MACHINE_CONFIG: machineFile });
    f.state.fail = "pg_dump: error: no space left";
    nightly({ env, run: f.run, now: at(3), pid: 4101, alive: gone, tools: TOOLS });
    expect(f.calls.filter((c) => c.cmd === process.execPath)).toHaveLength(0);
    expect(readState(dumpsDir(env)).dump?.toReport).toContain("no space left");
  });
});

describe("realRun", () => {
  it("gives a command's whole output past 1 MB, as a busy machine's facts are", () => {
    const r = realRun(process.execPath, ["-e", "process.stdout.write('x'.repeat(3_000_000))"]);
    expect([r.status, r.out.length, r.err]).toEqual([0, 3_000_000, ""]);
  });
});

describe("the tender's start", () => {
  /** One or more tender rounds at NOW on HOME's env, with the starter counted. */
  async function tender(/** @type {Record<string, string | undefined>} */ env, now = at(4), rounds = 1) {
    let started = 0;
    const start = () => (started++, 4242);
    const nightly = (/** @type {any} */ o) => nightlyIfDue({ ...o, start, hubHost: async () => true });
    await tenderRun(stubScanners({ nightly }), {
      env: { ...env, RISA_HUB_URL: "postgres://fleet:x@127.0.0.1:1/fleet" },
      connect: async () => {
        throw new HubDown("down");
      },
      collect: () => [],
      now: () => now,
      sleep: async () => {},
      rounds,
    });
    return started;
  }

  it("starts the nightly run once when due, its try in the state file, and not when it isn't", async () => {
    const { env } = home();
    expect(await tender(env, at(4), 2)).toBe(1);
    expect(readState(dumpsDir(env)).try?.at).toBe(new Date(at(4)).toISOString());
    const done = home();
    mkdirSync(join(done.dir, DUMPS_DIR), { recursive: true });
    writeFileSync(join(done.dir, DUMPS_DIR, `fleet-${stampOf(at(3))}.dump`), "x");
    expect(await tender(done.env)).toBe(0);
    expect(await tender(home().env, at(2))).toBe(0);
  });

  it("a tender restarted during a run (the try a minute old) starts none", async () => {
    const { env } = home();
    const dir = dumpsDir(env);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, STATE_FILE),
      JSON.stringify({ v: 1, try: { at: new Date(at(4) - 60_000).toISOString(), pid: 4242 } }),
    );
    expect(await tender(env)).toBe(0);
  });

  it("off the hub's host (a pglite: URL), the real check answers no: none started", async () => {
    const { env } = home();
    let started = 0;
    const start = () => (started++, 4242);
    await tenderRun(stubScanners({ nightly: (o) => nightlyIfDue({ ...o, start }) }), {
      env: { ...env, RISA_HUB_URL: `pglite:${join(testTempDir("db-dump-pg-"), "hub")}` },
      connect: async () => {
        throw new HubDown("down");
      },
      collect: () => [],
      now: () => at(4),
      sleep: async () => {},
      rounds: 1,
    });
    expect(started).toBe(0);
    expect(existsSync(dumpsDir(env))).toBe(false);
  });
});

describe("risa db status on the hub's machine", () => {
  /** A HOME with a state file (dump and drill) and the URL file. */
  function hubHome() {
    const h = home({
      RISA_HUB_URL: "postgres://fleet:hunter2@127.0.0.1:1/fleet",
      RISA_INBOX_STORE: testTempDir("db-dump-store-"),
    });
    const dir = dumpsDir(h.env);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, STATE_FILE),
      JSON.stringify({
        v: 1,
        dump: { lastOk: "2026-12-01T03:00:05.000Z", failures: 0 },
        drill: {
          lastOk: null,
          failures: 2,
          failedSince: "2026-11-30T03:01:00.000Z",
          line: "not drilled: answers",
        },
      }),
    );
    writeFileSync(join(h.dir, URL_FILE), "postgres://fleet:hunter2@100.101.102.103:5432/fleet\n");
    return h;
  }
  const down = async () => {
    throw new HubDown("connect ECONNREFUSED 127.0.0.1:1");
  };

  it("prints the last dump, the last drill and the delete line with the hub down too", async () => {
    const { env } = hubHome();
    /** @type {string[]} */
    const out = [];
    const code = await dbMain(["status"], {
      env,
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      connect: down,
      hubHost: async () => true,
    });
    expect(code).toBe(1);
    const text = out.join("\n");
    expect(text).toMatch(/\nlast dump: 2026-12-01T03:00:05.000Z\n/);
    expect(text).toMatch(/\nlast drill: none; failing since .*not drilled: answers\n/);
    expect(text).toMatch(/\ndelete .*hub-url once every machine's config has the hub URL/);
    // After the reachable line, which the existing db-cli test keeps second.
    expect(text).toMatch(/^hub: .*\nreachable: no \(/);
    expect(text.indexOf("reachable: no")).toBeLessThan(text.indexOf("last dump:"));
    expect(text).not.toContain("hunter2");
  });

  it("off the hub's machine, none of them", async () => {
    const { env } = hubHome();
    /** @type {string[]} */
    const out = [];
    const code = await dbMain(["status"], {
      env,
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      connect: down,
      hubHost: async () => false,
    });
    expect(code).toBe(1);
    const text = out.join("\n");
    expect(text).not.toMatch(/last dump:|last drill:|delete /);
    expect(text).toContain("reachable: no");
  });
});

const SERVER = process.env.RISA_TEST_PG_URL ?? "";
const PG = SERVER ? findPgTools() : null;

describe.skipIf(!SERVER || !PG)("dump and restore on a real Postgres", () => {
  it("a migrated scratch database is dumped and pg_restore loads it into a second; both dropped", async () => {
    const hub = await freshHub(testTempDir("db-dump-pg-hub-"), SERVER);
    onTestFinished(hub.drop);
    const second = await freshHub(testTempDir("db-dump-pg-back-"), SERVER, { migrate: false });
    onTestFinished(second.drop);
    const dir = testTempDir("db-dump-pg-");
    const got = dump({ url: hub.url, dir, tools: PG });
    expect(got.line).toMatch(/^dumped/);
    const r = realRun(
      join(/** @type {string} */ (PG), "pg_restore"),
      [
        "--no-owner",
        "--no-password",
        "-d",
        new URL(second.url).pathname.slice(1),
        /** @type {string} */ (got.file),
      ],
      { env: { ...socketEnv(process.env), ...pgEnv({ ...urlParts(second.url) }) } },
    );
    expect(r.status, r.err).toBe(0);
    const back = await connect(second.url);
    try {
      const rows = await back.query("select count(*)::int as n from schema_migrations");
      expect(Number(rows[0].n)).toBeGreaterThan(0);
    } finally {
      await back.end();
    }
  });
});
