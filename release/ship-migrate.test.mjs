// The ship's migrate step (release/ship.ts migrateHub, fleet-state-2): called directly,
// its command runner and schema reader injected, and once on an empty hub (freshHub: a test
// Postgres database, else a PGlite folder) with this
// checkout standing in for the install. No machine config is read: each case passes one.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { HubDown, LOWEST_SCHEMA, MIGRATE_SECONDS, migrationFiles } from "../loops/store/hub-db.ts";
import { contractRefusal, maskUrl } from "../loops/store/db-cli.ts";
import { freshHub } from "../loops/test-support/test-hub.ts";
import { runGroup, testTempDir } from "../loops/test-support/test-temp.mjs";
import { Refusal, installFloor, migrateHub, migrateMs, readHubSchema } from "./ship.ts";

const HERE = fileURLToPath(new URL("..", import.meta.url));
const DB_CLI = join(HERE, "loops", "store", "db-cli.ts");
const VERSION = "9.9.9";
const TOP = migrationFiles().at(-1)?.n ?? 0;
// Nothing listens on port 1.
const DEAD = "postgres://fleet:hunter2-secret@127.0.0.1:1/fleet";
const INSTALL = "/tmp/galley-install";

/** An env with no hub variable but HUB (none: unset). */
const envOf = (/** @type {string | undefined} */ hub) => {
  /** @type {Record<string, string | undefined>} */
  const env = { RISA_MACHINE_CONFIG: "", RISA_MACHINE_NAME: "galley" };
  if (hub !== undefined) env.RISA_HUB_URL = hub;
  return env;
};

/** The step with its lines collected; RUN and READ stand in for the command and the hub. */
async function step(
  /** @type {{ hub?: string, machine?: any, run?: any, readSchema?: any, lowest?: number, dir?: string }} */ o,
) {
  /** @type {string[]} */
  const lines = [];
  /** @type {unknown} */
  let error = null;
  try {
    await migrateHub(o.dir ?? INSTALL, VERSION, {
      env: o.hub === undefined ? envOf(undefined) : envOf(o.hub),
      machine: o.machine ?? null,
      run: o.run,
      readSchema: o.readSchema,
      lowest: o.lowest,
      out: (l) => lines.push(l),
    });
  } catch (e) {
    error = e;
  }
  return { lines, error: /** @type {Error | null} */ (error) };
}

/** A runner that records its calls and answers with STATUS and OUTPUT. */
const fakeRun = (/** @type {number} */ status, /** @type {string} */ stdout = "", stderr = "") => {
  /** @type {[string, string[]][]} */
  const calls = [];
  /** @type {number[]} */
  const timeouts = [];
  const run = (
    /** @type {string} */ cmd,
    /** @type {string[]} */ args,
    /** @type {{ timeout: number }} */ { timeout },
  ) => {
    calls.push([cmd, args]);
    timeouts.push(timeout);
    return { status, stdout, stderr };
  };
  return { run, calls, timeouts };
};

describe("the ship's migrate step", () => {
  let dropHub = async () => {};
  afterAll(() => dropHub());

  it("with no hub URL runs nothing, passes and says it skipped", async () => {
    const { run, calls } = fakeRun(0);
    const readSchema = async () => {
      throw new Error("not read");
    };
    const { lines, error } = await step({ run, readSchema, lowest: 2, machine: { repos: [], path: "" } });
    expect(error).toBeNull();
    expect(calls).toEqual([]);
    expect(lines.join("\n")).toMatch(/no hub URL.*skipped/);
    // RISA_HUB_URL set empty is no hub too, whatever the machine config says.
    const empty = await step({
      hub: "",
      run,
      readSchema,
      machine: { repos: [], path: "", hub: { url: DEAD } },
    });
    expect(empty.error).toBeNull();
    expect(calls).toEqual([]);
  });

  it("on a hub at schema 0 leaves the newest migration's schema", async () => {
    const fresh = await freshHub(join(testTempDir("ship-migrate-hub-"), "hub"), undefined, {
      migrate: false,
    });
    dropHub = fresh.drop;
    const { url } = fresh;
    expect(await readHubSchema(url)).toBe(0);
    /** @type {string[]} */
    const ran = [];
    const run = (
      /** @type {string} */ cmd,
      /** @type {string[]} */ args,
      /** @type {{ env: Record<string, string | undefined> }} */ opts,
    ) => {
      ran.push(`${cmd} ${args.join(" ")}`);
      // The install's bin/risa db migrate is loops/store/db-cli.ts migrate, its store an empty folder.
      const env = { ...process.env, ...opts.env, RISA_INBOX_STORE: testTempDir("ship-migrate-store-") };
      return runGroup(process.execPath, [DB_CLI, ...args.slice(1)], { encoding: "utf8", env, limit: 60 });
    };
    const { lines, error } = await step({ hub: url, run, dir: HERE });
    expect(error).toBeNull();
    expect(ran).toEqual([`${join(HERE, "bin", "risa")} db migrate`]);
    expect(lines).toContain(
      `migrate: applied ${String(TOP).padStart(3, "0")}-${migrationFiles().at(-1)?.name}`,
    );
    expect(lines.at(-1)).toBe(
      `migrate: the hub at ${maskUrl(url)} is at schema ${TOP} (v${VERSION} needs ${LOWEST_SCHEMA})`,
    );
    expect(await readHubSchema(url)).toBe(TOP);
  });

  it("lets the migrate run past its own deadline, never cut at a step's (RISA-5383)", async () => {
    const { run, timeouts } = fakeRun(0);
    await step({ hub: DEAD, run, readSchema: async () => 2, lowest: 2 });
    expect(timeouts).toHaveLength(1);
    expect(timeouts[0]).toBeGreaterThan(MIGRATE_SECONDS * 1000);
  });

  it("gives each pending migration the deadline the env sets, so the child's own line comes first (RISA-5404)", async () => {
    const { run, timeouts } = fakeRun(0);
    await step({ hub: DEAD, run, readSchema: async () => TOP - 3, lowest: 0 });
    expect(timeouts[0]).toBeGreaterThan(3 * MIGRATE_SECONDS * 1000);
    expect(migrateMs({ RISA_HUB_QUERY_SECS: "7200" }, 1)).toBeGreaterThan(7_200_000);
    // A hub that can't be read first may still answer the migrate, with all of them pending.
    const unread = fakeRun(0);
    const readSchema = async () => {
      throw new HubDown("no answer");
    };
    const { lines } = await step({ hub: DEAD, run: unread.run, readSchema, lowest: 0 });
    expect(unread.timeouts[0]).toBeGreaterThan(migrationFiles().length * MIGRATE_SECONDS * 1000);
    expect(lines[0]).toContain("no answer");
    // A timer holds no more than this.
    expect(migrateMs({ RISA_HUB_QUERY_SECS: "9999999" }, 9)).toBe(2 ** 31 - 1);
  });

  it("refuses an unreachable hub, naming it and risa db migrate", async () => {
    const { run } = fakeRun(
      1,
      "",
      `db migrate: the hub at postgres://fleet:***@127.0.0.1:1/fleet doesn't answer`,
    );
    const { error } = await step({ hub: DEAD, run, lowest: 2 });
    expect(error).toBeInstanceOf(Refusal);
    expect(error?.message).toContain("postgres://fleet:***@127.0.0.1:1/fleet");
    expect(error?.message).toContain("risa db migrate");
    expect(error?.message).not.toContain("hunter2");
  });

  it("refuses when the schema reader says the hub is down", async () => {
    const { run } = fakeRun(0, "nothing pending: schema 2");
    const readSchema = async () => {
      throw new HubDown("no answer");
    };
    const { error } = await step({ hub: "pglite:/tmp/galley-hub", run, readSchema, lowest: 2 });
    expect(error).toBeInstanceOf(Refusal);
    expect(error?.message).toMatch(/pglite:\/tmp\/galley-hub can't be reached.*risa db migrate/);
  });

  it("passes when migrate exits 1 with the schema at the floor, printing its output", async () => {
    const out = contractRefusal("004-drop-claims", "0.9.0", ["0.8.0"]);
    const { run, calls } = fakeRun(1, "applied 003-messages", out);
    const { lines, error } = await step({
      hub: "pglite:/tmp/galley-hub",
      run,
      readSchema: async () => 3,
      lowest: 3,
    });
    expect(error).toBeNull();
    expect(calls).toEqual([[join(INSTALL, "bin", "risa"), ["db", "migrate"]]]);
    expect(lines).toContain("migrate: applied 003-messages");
    expect(lines).toContain(`migrate: ${out}`);
    expect(lines.at(-1)).toMatch(/failed \(exit 1\), but the hub's schema 3 meets its 3: passing/);
  });

  it("refuses a migrate cut at a time limit or failed on a file, the schema at the floor (RISA-5410)", async () => {
    const readSchema = async () => 3;
    const cut = () => ({ status: null, signal: "SIGTERM", error: new Error("spawnSync risa ETIMEDOUT") });
    const failed = fakeRun(1, "", "db migrate: migration 004-berths.sql failed: statement timeout").run;
    for (const run of [cut, failed]) {
      const { lines, error } = await step({ hub: "pglite:/tmp/galley-hub", run, readSchema, lowest: 3 });
      expect(error).toBeInstanceOf(Refusal);
      expect(error?.message).toContain("a later migration may be unapplied");
      expect(lines[0]).toMatch(/^migrate: \d+ pending; .* min at most/);
    }
  });

  it("says a later migration may be unapplied below the floor and with the hub gone too (RISA-5410)", async () => {
    const run = () => ({ status: null, signal: "SIGTERM", error: new Error("spawnSync risa ETIMEDOUT") });
    const gone = async () => {
      throw new HubDown("no answer");
    };
    for (const readSchema of [async () => 2, gone]) {
      const { error } = await step({ hub: "pglite:/tmp/galley-hub", run, readSchema, lowest: 3 });
      expect(error).toBeInstanceOf(Refusal);
      expect(error?.message).toContain("a later migration may be unapplied");
    }
  });

  it("names no count of pending migrations when the schema couldn't be read first (RISA-5410)", async () => {
    let reads = 0;
    const readSchema = async () => {
      if (!reads++) throw new HubDown("no answer");
      return TOP;
    };
    const { run } = fakeRun(0);
    const { lines, error } = await step({ hub: "pglite:/tmp/galley-hub", run, readSchema, lowest: 3 });
    expect(error).toBeNull();
    expect(lines.join("\n")).toMatch(/min at most/);
    expect(lines.join("\n")).not.toContain("pending");
  });

  it("refuses when migrate exits 1 with the schema below the floor", async () => {
    const { run } = fakeRun(1, "", "db migrate: migration 003-messages.sql failed: boom");
    const { lines, error } = await step({
      hub: "pglite:/tmp/galley-hub",
      run,
      readSchema: async () => 2,
      lowest: 3,
    });
    expect(error).toBeInstanceOf(Refusal);
    expect(error?.message).toMatch(
      /schema 2, below the 3 v9\.9\.9 needs, and v9\.9\.9's risa db migrate failed \(exit 1\)/,
    );
    expect(lines).toContain("migrate: db migrate: migration 003-messages.sql failed: boom");
  });
});

describe("the ship's schema floor", () => {
  /** An install dir holding hub-db files at the given `loops/`-relative paths, each exporting its floor. */
  const install = (/** @type {Record<string, number>} */ floors) => {
    const dir = testTempDir("ship-floor-");
    for (const [path, n] of Object.entries(floors)) {
      mkdirSync(dirname(join(dir, "loops", path)), { recursive: true });
      writeFileSync(join(dir, "loops", path), `export const LOWEST_SCHEMA = ${n};\n`);
    }
    return dir;
  };

  it("reads loops/store/hub-db.ts", async () => {
    expect(await installFloor(install({ "store/hub-db.ts": 7 }))).toBe(7);
  });

  it("reads loops/store/hub-db.mjs from an older release", async () => {
    expect(await installFloor(install({ "store/hub-db.mjs": 6 }))).toBe(6);
  });

  it("reads a flat loops/hub-db.mjs from an older release", async () => {
    expect(await installFloor(install({ "hub-db.mjs": 5 }))).toBe(5);
  });

  it("prefers the store's file when both exist", async () => {
    expect(await installFloor(install({ "store/hub-db.ts": 7, "hub-db.mjs": 5 }))).toBe(7);
  });
});
