// `risa db drill` (loops/store/db-drill.ts) and its run inside the nightly one (loops/store/db-dump.ts
// nightly). The live hub and the scratch database are PGlite, one each for the file (the
// scratch one emptied and migrated again by each drill's database maker); no real command
// runs but in the last test, which needs RISA_TEST_PG_URL and the Postgres tools.
import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { KINDS } from "./db-cutover.ts";
import { DRILL_PREFIX, STEPS, drill, guardScratch, markerKinds, socketServer } from "./db-drill.ts";
import { dump, dumpsDir, nightly, readState, realRun, stampOf, statusLines } from "./db-dump.ts";
import { connect, migrate } from "./hub-db.ts";
import { OPS } from "./hub-ops.ts";
import { markerText } from "./live-backend.ts";
import { outboxDir, put } from "../messaging/outbox.ts";
import { findPgTools, pgEnv, urlParts } from "./pg-tools.ts";
import { tenderFacts } from "../fleet/door.ts";
import { stubScanners } from "../test-support/stub-scanners.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

const SECRET = "sea-salt-secret";
const HUB_HOST = "100.101.102.103";
const HUB = `postgres://fleet:${SECRET}@${HUB_HOST}:5432/fleet`;
const MACHINE = "galley";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A local time on 2026-12-01. */
const at = (/** @type {number} */ h, m = 0) => new Date(2026, 11, 1, h, m).getTime();

/** @type {any} */
let live;
/** @type {any} */
let scratch;

// Two PGlite boots and the whole migrate: the hook limit, scaled for the load as each file starts
// (test-load.ts fileLimits), not a fixed 30 s under it (RISA-4362: 31 s at a load of ~20).
beforeAll(async () => {
  live = await connect("pglite:");
  await migrate(live);
  scratch = await connect("pglite:");
});

afterAll(async () => {
  await live?.end();
  await scratch?.end();
});

beforeEach(async () => {
  await live.query("delete from claims");
  await live.query("delete from records");
  await live.query("delete from answers");
  await live.query("delete from answer_seq");
});

/** A handle whose end() leaves the shared database open. */
const kept = (/** @type {any} */ db) => ({ ...db, end: async () => {} });

/** Empties the scratch database and its schema, as a new one would be. */
async function emptyScratch() {
  await scratch.exec("drop schema public cascade; create schema public;");
}

/** A temp HOME with no machine config, and the env for it. */
function home(/** @type {Record<string, string | undefined>} */ over = {}) {
  const dir = testTempDir("db-drill-home-");
  return {
    dir,
    env: childEnv({
      HOME: dir,
      PATH: process.env.PATH,
      RISA_MACHINE_CONFIG: "",
      RISA_MACHINE_NAME: MACHINE,
      RISA_HUB_URL: HUB,
      ...over,
    }),
  };
}

/** A fictional checkout of project bakery whose store's marker lists KINDS. */
const bakery = (/** @type {string[]} */ kinds = ["claims", "messages"]) => ({
  main: "/fictional/bakery",
  project: "bakery",
  store: { read: () => markerText(kinds) },
});

/** A running claim of TOPIC by MACHINE on the live hub. */
const liveClaim = (/** @type {string} */ topic, machine = MACHINE) =>
  OPS["claims.edit"](live, {
    project: "bakery",
    edit: "claim",
    args: { topic, machine, account: null, at: new Date(at(2)).toISOString() },
  });

/**
 * One drill with the PGlite databases: OVER's options over the defaults (a pastry lane
 * running here on prd/pastry). Its code, lines and the names made and dropped.
 * @param {Record<string, any>} [over]
 */
async function go(over = {}) {
  const { env } = over.env ? { env: over.env } : home();
  /** @type {string[]} */
  const lines = [];
  /** @type {string[]} */
  const made = [];
  /** @type {string[]} */
  const dropped = [];
  const code = await drill({
    url: HUB,
    env,
    out: (l) => lines.push(l),
    hubHost: async () => true,
    now: at(3, 30),
    pid: 4101,
    makeDb: async (name) => {
      made.push(name);
      await emptyScratch();
      return name.includes("restore") ? "pglite:restored" : "pglite:scratch";
    },
    dropDb: async (name) => void dropped.push(name),
    restoreDb: async () => ({ ok: true, line: "" }),
    connect: async (/** @type {string} */ u) =>
      kept(u === "pglite:scratch" ? scratch : u === "pglite:restored" || u === HUB ? live : null),
    checkouts: [bakery()],
    worktrees: () => [{ name: "pastry", branch: "prd/pastry", dir: "/fictional/bakery/.loops/pastry" }],
    rows: () => [{ topic: "pastry", state: "running" }],
    facts: () => tenderFacts(stubScanners(), { env, machine: null, accounts: () => [] }),
    ...over,
  });
  return { code, lines, text: lines.join("\n"), made, dropped, env };
}

const scratchClaims = async () => (await OPS["claims.list"](scratch, { project: "bakery" })).claims;

describe("the host", () => {
  it("off the hub's machine: exit 1 naming the host, nothing made", async () => {
    const r = await go({ hubHost: async () => false });
    expect(r.code).toBe(1);
    expect(r.text).toContain(HUB_HOST);
    expect(r.text).toContain("hub's machine only");
    expect(r.made).toEqual([]);
    expect(r.text).not.toContain(SECRET);
  });
});

describe("claims", () => {
  it("a live running claim with its prd/ worktree and running row here: passes, the scratch database holds it", async () => {
    await liveClaim("pastry");
    const r = await go();
    expect(r.text).toContain("claims: ok (1 of this machine's running claims rebuilt)");
    expect(r.code).toBe(0);
    const got = await scratchClaims();
    expect(got.map((c) => [c.topic, c.machine, c.state])).toEqual([["pastry", MACHINE, "running"]]);
  });

  it("a held row passes the same way", async () => {
    await liveClaim("pastry");
    const r = await go({ rows: () => [{ topic: "pastry", state: "held" }] });
    expect(r.code).toBe(0);
    expect(r.text).toContain("claims: ok (1 of");
    expect((await scratchClaims()).map((c) => c.topic)).toEqual(["pastry"]);
  });

  it("with the scratch claim refused, the step fails naming the topic", async () => {
    await liveClaim("pastry");
    const r = await go({
      ops: {
        ...OPS,
        "claims.edit": async () => {
          throw new Error("refused by the fixture");
        },
      },
    });
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/claims: failed: not rebuilt: bakery\/pastry/);
    expect(r.text).toContain("refused by the fixture");
  });

  it("a live claim with no prd/ worktree here (its folder gone, or a slice worktree of the name) is not asked for", async () => {
    await liveClaim("pastry");
    const gone = await go({ worktrees: () => [] });
    expect(gone.code).toBe(0);
    expect(gone.text).toContain("claims: ok (0 of");
    const slice = await go({
      worktrees: () => [{ name: "pastry", branch: "slice/crumb/1", dir: "/fictional/bakery/.loops/pastry" }],
    });
    expect(slice.code).toBe(0);
    expect(slice.text).toContain("claims: ok (0 of");
    expect(await scratchClaims()).toEqual([]);
  });
});

describe("messages and facts", () => {
  it("two outbox entries are in the scratch database after the step, both files still in the outbox", async () => {
    const { env } = home();
    const dir = outboxDir(/** @type {any} */ (env));
    for (const id of ["m-galley-1", "m-galley-2"])
      put(
        { id, from: "bakery", to: "chandlery", text: "fictional", sentAt: new Date(at(2)).toISOString() },
        { dir },
      );
    const r = await go({ env });
    expect(r.code).toBe(0);
    expect(r.text).toContain("messages: ok (2 outbox entries synced)");
    const ids = (await scratch.query("select id from messages order by id")).map(
      (/** @type {any} */ x) => x.id,
    );
    expect(ids).toEqual(["m-galley-1", "m-galley-2"]);
    expect(
      readdirSync(dir)
        .filter((n) => n.endsWith(".json"))
        .sort(),
    ).toEqual(["m-galley-1.json", "m-galley-2.json"]);
  });

  it("takes this machine's facts from the state tender's front, run as a command", async () => {
    const r = await go({ facts: undefined });
    expect(r.text).toContain(`facts: ok (${MACHINE}'s tender fact listed)`);
    const failing = await go({
      facts: undefined,
      run: () => ({ status: 1, out: "", err: "config of bakery failed to load\nno front here\n" }),
    });
    expect(failing.text).toContain("facts: failed: this machine's facts: no front here");
  });

  it("this machine's tender fact is in the scratch database", async () => {
    const r = await go();
    expect(r.text).toContain(`facts: ok (${MACHINE}'s tender fact listed)`);
    const rows = await scratch.query("select machine, kind from machine_facts where kind = 'tender'");
    expect(rows).toEqual([{ machine: MACHINE, kind: "tender" }]);
  });
});

describe("digests, machines and answers", () => {
  const T0 = new Date(at(2)).toISOString();
  const ALL = ["claims", "digests", "machines", "answers"];
  const answer = (/** @type {number} */ n, /** @type {string} */ id) => ({
    n,
    id,
    kind: "answer",
    reply: "yes",
    by: { machine: "scullery", project: "cellar", session: null },
    at: T0,
    applied: n === 1 ? { at: T0, ok: true, line: "answered" } : null,
  });
  /** A digest, a machine record and two answers on the live hub. */
  async function seed() {
    await OPS["records.put"](live, {
      kind: "digest",
      key: "bakery",
      record: { v: 1, release: "0.9.0", at: T0, rows: [] },
      at: T0,
    });
    await OPS["records.put"](live, {
      kind: "machine",
      key: "scullery",
      record: { v: 1, machine: "scullery", at: T0, lanes: 2 },
      at: T0,
    });
    await OPS["answers.import"](live, {
      files: [{ project: "bakery", seq: 2, answers: [answer(1, "a7"), answer(2, "a9")] }],
    });
  }
  /** The live hub's rows of the three kinds. */
  const liveRows = async () => ({
    digests: await OPS["records.list"](live, { kind: "digest" }),
    machines: await OPS["records.list"](live, { kind: "machine" }),
    answers: await OPS["answers.list"](live, {}),
  });

  it("each copied into the scratch database and read back; the live hub unchanged", async () => {
    await seed();
    const before = await liveRows();
    const r = await go({ checkouts: [bakery(ALL)] });
    expect(r.lines).toContain("digests: ok (1 records)");
    expect(r.lines).toContain("machines: ok (1 records)");
    expect(r.lines).toContain("answers: ok (2 answers)");
    expect(r.code, r.text).toBe(0);
    expect(await OPS["records.list"](scratch, { kind: "digest" })).toEqual(before.digests);
    expect(await OPS["records.list"](scratch, { kind: "machine" })).toEqual(before.machines);
    expect(await OPS["answers.list"](scratch, { project: "bakery" })).toEqual({
      bakery: before.answers.bakery,
    });
    expect(await liveRows()).toEqual(before);
  });

  it("none on the live hub: each passes with a count of 0", async () => {
    const r = await go({ checkouts: [bakery(ALL)] });
    expect(r.lines).toContain("digests: ok (0 records)");
    expect(r.lines).toContain("machines: ok (0 records)");
    expect(r.lines).toContain("answers: ok (0 answers)");
    expect(r.code, r.text).toBe(0);
  });

  it("a scratch records.list that drops a row: digests fails naming its key", async () => {
    await seed();
    const r = await go({
      checkouts: [bakery(ALL)],
      ops: {
        ...OPS,
        "records.list": async (/** @type {any} */ db, /** @type {any} */ a) => {
          const rows = await OPS["records.list"](db, a);
          return db.query === scratch.query && a.kind === "digest" ? rows.slice(1) : rows;
        },
      },
    });
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/digests: failed: bakery /);
    expect(r.lines).toContain("machines: ok (1 records)");
  });
});

describe("the marker, the dump and a throw", () => {
  it("a marker listing a kind with no step: `not drilled: <kind>` and exit 1", async () => {
    const r = await go({ checkouts: [bakery(["claims", "pantries"])] });
    expect(r.code).toBe(1);
    expect(r.lines).toContain("not drilled: pantries");
  });

  it("STEPS has a key for every kind the cutover knows", () => {
    for (const kind of Object.keys(KINDS)) expect(Object.hasOwn(STEPS, kind), kind).toBe(true);
  });

  it("no dump yet: a line saying so, not a failure", async () => {
    const r = await go();
    expect(r.text).toMatch(/\ndump: none yet in .*hub-dumps: nothing to restore\n/);
    expect(r.code).toBe(0);
    expect(r.lines.at(-1)).toBe("drill passed");
  });

  it("the newest dump restored: its schema read", async () => {
    const { env } = home();
    const dir = dumpsDir(env);
    mkdirSync(dir, { recursive: true });
    for (const h of [1, 2]) writeFileSync(join(dir, `fleet-${stampOf(at(h))}.dump`), "PGDMP fictional");
    /** @type {string[]} */
    const restored = [];
    const r = await go({
      env,
      restoreDb: async (/** @type {string} */ name, /** @type {string} */ file) => {
        restored.push(`${name} ${file}`);
        return { ok: true, line: "" };
      },
    });
    expect(r.code).toBe(0);
    expect(restored).toEqual([
      `${DRILL_PREFIX}restore_20261201_033000_4101 ${join(dir, `fleet-${stampOf(at(2))}.dump`)}`,
    ]);
    expect(r.text).toMatch(/dump: ok \(fleet-20261201-020000\.dump restored, schema \d+\)/);
  });

  it("a step that throws: exit 1, and dropDb called for each database made", async () => {
    const { env } = home();
    const dir = dumpsDir(env);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `fleet-${stampOf(at(2))}.dump`), "PGDMP fictional");
    const r = await go({
      env,
      restoreDb: async () => {
        throw new Error("pg_restore: fictional crash");
      },
    });
    expect(r.code).toBe(1);
    expect(r.text).toContain("dump: failed: pg_restore: fictional crash");
    expect(r.made).toHaveLength(2);
    expect(r.dropped.sort()).toEqual([...r.made].sort());
    const facts = await go({
      steps: {
        ...STEPS,
        facts: async () => {
          throw new Error("facts went missing");
        },
      },
    });
    expect(facts.code).toBe(1);
    expect(facts.text).toContain("facts: failed: facts went missing");
    expect(facts.dropped).toEqual(facts.made);
  });

  it("dropDb refuses a name not beginning fleet_drill_, running nothing", async () => {
    /** @type {string[]} */
    const ran = [];
    const server = socketServer({
      run: (cmd) => (ran.push(cmd), { status: 0, out: "", err: "" }),
      tools: "/opt/fictional-pg/bin",
      env: {},
    });
    for (const name of ["fleet", "postgres", "fleet_drillx", "fleet_drill_x; drop database fleet"]) {
      await expect(server.drop(name)).rejects.toThrow(/drops only fleet_drill_/);
      expect(() => guardScratch(name)).toThrow();
    }
    expect(ran).toEqual([]);
    await server.drop(`${DRILL_PREFIX}20261201_033000_4101`);
    expect(ran).toEqual(["/opt/fictional-pg/bin/dropdb"]);
  });
});

describe("the scratch databases' commands", () => {
  it("make, restore into and drop over the socket: no PGPASSWORD, no -U/-h of the hub URL; the scratch URL has no password", async () => {
    const TOOLS = "/opt/fictional-pg/bin";
    const { env } = home({ PGPASSWORD: SECRET, PGHOST: HUB_HOST, PGUSER: "fleet" });
    const dir = dumpsDir(env);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `fleet-${stampOf(at(2))}.dump`), "PGDMP fictional");
    /** @type {{ cmd: string, args: string[], env?: Record<string, string | undefined> }[]} */
    const calls = [];
    /** @type {import("./db-dump.ts").Run} */
    const run = (cmd, args, opts = {}) => {
      calls.push({ cmd, args, env: opts.env });
      if (cmd === join(TOOLS, "psql")) return { status: 0, out: "cook|/tmp|5432\n", err: "" };
      return { status: 0, out: "", err: "" };
    };
    /** @type {string[]} */
    const urls = [];
    const r = await go({
      env,
      run,
      tools: TOOLS,
      makeDb: undefined,
      dropDb: undefined,
      restoreDb: undefined,
      connect: async (/** @type {string} */ u) => {
        urls.push(u);
        if (u === HUB) return kept(live);
        if (u.includes(`${DRILL_PREFIX}restore_`)) return kept(live);
        await emptyScratch();
        return kept(scratch);
      },
    });
    expect(r.text).toContain("dump: ok");
    expect(r.code).toBe(0);
    const tools = calls.filter((c) => c.cmd.startsWith(TOOLS));
    expect(tools.map((c) => c.cmd.slice(TOOLS.length + 1)).sort()).toEqual([
      "createdb",
      "createdb",
      "dropdb",
      "dropdb",
      "pg_restore",
      "psql",
    ]);
    for (const c of tools) {
      expect(Object.keys(c.env ?? {}).filter((k) => k.startsWith("PG"))).toEqual([]);
      expect(c.args).not.toContain("-U");
      expect(c.args).not.toContain("-h");
      expect(c.args.join(" ")).not.toContain(HUB_HOST);
      expect(c.args.join(" ")).not.toContain(SECRET);
    }
    expect(tools.find((c) => c.cmd.endsWith("pg_restore"))?.args).toContain("--no-owner");
    const scratchUrls = urls.filter((u) => u !== HUB);
    expect(scratchUrls).toHaveLength(2);
    for (const u of scratchUrls) {
      expect(u).toMatch(/^postgres:\/\/cook@\/fleet_drill_/);
      expect(u).toContain("host=%2Ftmp");
      expect(urlParts(u.replace("@/", "@x/")).password).toBe("");
      expect(u).not.toContain(SECRET);
    }
  });
});

describe("nightly with the drill", () => {
  const TOOLS = "/opt/fictional-pg/bin";
  /** A pg_dump that writes its file, or fails while FAIL.line is set. */
  function fakeDump() {
    const fail = { line: /** @type {string | null} */ (null) };
    let dumps = 0;
    /** @type {import("./db-dump.ts").Run} */
    const run = (cmd, args) => {
      if (cmd !== join(TOOLS, "pg_dump")) return { status: 127, out: "", err: `${cmd}: not found` };
      dumps++;
      if (fail.line) return { status: 1, out: "", err: fail.line };
      writeFileSync(args[args.indexOf("--file") + 1], "PGDMP fictional");
      return { status: 0, out: "", err: "" };
    };
    return { fail, run, dumps: () => dumps };
  }

  it("reports a failed drill apart from the dump, once per run and again on a new line; a pass is recorded", () => {
    const f = fakeDump();
    const { env } = home();
    /** @type {string[]} */
    const reports = [];
    const drilled = { line: /** @type {string | null} */ ("drill failed: not drilled: digests"), n: 0 };
    const go = (/** @type {number} */ now) =>
      nightly({
        env,
        run: f.run,
        report: (line) => (reports.push(line), 0),
        now,
        pid: 4101,
        tools: TOOLS,
        drill: () => (
          drilled.n++,
          drilled.line ? { ok: false, line: drilled.line, output: "" } : { ok: true, line: "", output: "" }
        ),
      });
    expect(go(at(3))).toBe(1);
    expect(reports).toEqual([
      `the hub's nightly drill failed on ${MACHINE}: drill failed: not drilled: digests`,
    ]);
    // The next day: the dump fails, the drill fails the same way: the dump's report alone.
    f.fail.line = "pg_dump: error: connection refused";
    expect(go(at(3) + DAY)).toBe(1);
    expect(reports).toHaveLength(2);
    expect(reports[1]).toContain("nightly dump failed");
    expect(drilled.n).toBe(2);
    // A new drill line reports again.
    f.fail.line = null;
    drilled.line = "drill failed: claims: failed: not rebuilt: bakery/pastry";
    go(at(3) + 2 * DAY);
    expect(reports).toHaveLength(3);
    expect(reports[2]).toContain("not rebuilt: bakery/pastry");
    // A pass: recorded as the last drill, the run cleared.
    drilled.line = null;
    expect(go(at(3) + 3 * DAY)).toBe(0);
    const state = readState(dumpsDir(env));
    expect(state.drill).toMatchObject({
      failures: 0,
      toReport: null,
      lastOk: new Date(at(3) + 3 * DAY).toISOString(),
    });
    expect(reports).toHaveLength(3);
    const lines = statusLines({
      dir: dumpsDir(env),
      urlFile: join(testTempDir("db-drill-none-"), "hub-url"),
    });
    expect(lines).toContain(`last drill: ${new Date(at(3) + 3 * DAY).toISOString()}`);
  });

  it("a second nightly the same day after a failed dump calls the dump and not the drill", () => {
    const f = fakeDump();
    const { env } = home();
    let drills = 0;
    const go = (/** @type {number} */ now) =>
      nightly({
        env,
        run: f.run,
        report: () => 0,
        now,
        pid: 4101,
        tools: TOOLS,
        drill: () => (drills++, { ok: true, line: "", output: "" }),
      });
    f.fail.line = "pg_dump: error: timeout";
    go(at(3));
    expect([f.dumps(), drills]).toEqual([1, 1]);
    go(at(4, 1));
    expect([f.dumps(), drills]).toEqual([2, 1]);
    expect(existsSync(join(dumpsDir(env), "state.json"))).toBe(true);
  });
});

const SERVER = process.env.RISA_TEST_PG_URL ?? "";
const PG = SERVER ? findPgTools() : null;

describe.skipIf(!SERVER || !PG)("the drill on a real Postgres", () => {
  it(
    "passes against a migrated database standing for the hub, its dump restored, and leaves no fleet_drill_ database",
    async () => {
      const bin = /** @type {string} */ (PG);
      const pid = randomInt(100_000, 999_999);
      const urlOf = (/** @type {string} */ n) => {
        const u = new URL(SERVER);
        u.pathname = `/${n}`;
        return u.toString();
      };
      // The test server stands for the hub's own: its tools reach it by the test URL's parts.
      const { database: _, ...server } = urlParts(SERVER);
      const child = { env: childEnv({ PATH: process.env.PATH, ...pgEnv({ ...server, database: "" }) }) };
      const hubDb = await freshHub(testTempDir("db-drill-pg-hub-"), SERVER);
      onTestFinished(hubDb.drop);
      const hubUrl = hubDb.url;
      const admin = await connect(SERVER);
      try {
        const hub = await connect(hubUrl);
        try {
          await OPS["claims.edit"](hub, {
            project: "bakery",
            edit: "claim",
            args: { topic: "pastry", machine: MACHINE, account: null, at: new Date().toISOString() },
          });
        } finally {
          await hub.end();
        }
        const { env } = home({ RISA_HUB_URL: hubUrl });
        expect(dump({ url: hubUrl, dir: dumpsDir(env), tools: bin }).ok).toBe(true);
        /** @type {string[]} */
        const lines = [];
        const code = await drill({
          url: hubUrl,
          env,
          out: (l) => lines.push(l),
          hubHost: async () => true,
          pid,
          makeDb: async (name) => {
            const r = realRun(join(bin, "createdb"), ["--no-password", name], child);
            if (r.status !== 0) throw new Error(r.err);
            return urlOf(name);
          },
          dropDb: async (name) => {
            guardScratch(name);
            realRun(join(bin, "dropdb"), ["--no-password", "--if-exists", "--force", name], child);
          },
          restoreDb: async (name, file) => {
            const r = realRun(
              join(bin, "pg_restore"),
              ["--no-owner", "--no-password", "-d", name, file],
              child,
            );
            return { ok: r.status === 0, line: r.err };
          },
          checkouts: [bakery()],
          worktrees: () => [{ name: "pastry", branch: "prd/pastry", dir: "/fictional/bakery/.loops/pastry" }],
          rows: () => [{ topic: "pastry", state: "running" }],
          facts: () => tenderFacts(stubScanners(), { env, machine: null, accounts: () => [] }),
        });
        expect(lines.join("\n")).toMatch(
          /dump: ok \(risa_hub_test_\w+-\d{8}-\d{6}\.dump restored, schema \d+\)/,
        );
        expect(lines).toContain("claims: ok (1 of this machine's running claims rebuilt)");
        expect(code, lines.join("\n")).toBe(0);
        const left = await admin.query("select datname from pg_database where datname like $1", [
          `${DRILL_PREFIX}%_${pid}`,
        ]);
        expect(left).toEqual([]);
      } finally {
        await admin.end();
      }
    },
    scaledWait(60_000),
  );
});

describe("markerKinds", () => {
  it("a corrupt marker is left out with a db-drill: line, a good one's kinds are kept", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const mk = (/** @type {string} */ project, /** @type {string} */ text) => ({
        main: "/fictional",
        project,
        store: { read: () => text },
      });
      const kinds = markerKinds([mk("bad-project", "{not json"), mk("good-project", markerText(["claims"]))]);
      expect(kinds).toEqual(["claims"]);
      expect(err.mock.calls.map((c) => String(c[0])).join("\n")).toContain("db-drill: marker of bad-project");
    } finally {
      err.mockRestore();
    }
  });
});
