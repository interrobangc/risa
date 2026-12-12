// `risa db migrate` and `risa db status` (loops/store/db-cli.ts) as child processes on a
// PGlite hub, and the machine config's `hub` key (loops/config/machine.mjs).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { PGLITE_MISSING, dbMain, maskUrl, pinsOf, storePins } from "./db-cli.ts";
import { URL_FILE } from "./db-setup.ts";
import { HubDown, LOWEST_SCHEMA, migrationFiles } from "./hub-db.mjs";
import { hubUrlOf, loadMachineConfig, machineProblems } from "../config/machine.mjs";
import { hermeticEnv } from "../test-support/test-env.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const DB_CLI = fileURLToPath(new URL("./db-cli.ts", import.meta.url));
const RISA = fileURLToPath(new URL("../../bin/risa", import.meta.url));
// Nothing listens on port 1.
const DEAD = "postgres://fleet:hunter2-secret@127.0.0.1:1/fleet";
const FILES = migrationFiles().map((f) => `${String(f.n).padStart(3, "0")}-${f.name}`);
const TOP = migrationFiles().at(-1)?.n ?? 0;

/**
 * The env a child runs with: the tests' own (hermeticEnv), a temp HOME, so no status
 * line reads the machine's ~/.risa (RISA-1511), no machine config, an empty store root,
 * and OVER.
 */
function envWith(/** @type {Record<string, string | undefined>} */ over) {
  /** @type {Record<string, string | undefined>} */
  const env = {
    ...hermeticEnv(process.env),
    HOME: testTempDir("db-cli-home-"),
    RISA_MACHINE_NAME: "galley",
    RISA_INBOX_STORE: testTempDir("db-cli-store-"),
  };
  delete env.RISA_HUB_URL;
  return { ...env, ...over };
}

/** `db-cli.ts ARGS` in a child; its status, stdout and stderr. */
function db(/** @type {string[]} */ args, /** @type {Record<string, string | undefined>} */ env) {
  const r = runGroup(process.execPath, [DB_CLI, ...args], { encoding: "utf8", env, limit: 60 });
  return { status: r.status, out: String(r.stdout), err: String(r.stderr) };
}

const pglite = () => `pglite:${join(testTempDir("db-cli-hub-"), "hub")}`;

describe("risa db migrate", () => {
  it("applies the repo's migrations, each on a line, and a second run says nothing is pending", () => {
    const env = envWith({ RISA_HUB_URL: pglite() });
    const first = db(["migrate"], env);
    expect(first.err).toBe("");
    expect(first.status).toBe(0);
    expect(first.out.trim().split("\n")).toEqual(FILES.map((f) => `applied ${f}`));
    const again = db(["migrate"], env);
    expect(again.status).toBe(0);
    expect(again.out.trim()).toBe(`nothing pending: schema ${TOP}`);
  });

  it("--dry-run lists the pending files and applies none", () => {
    const env = envWith({ RISA_HUB_URL: pglite() });
    const dry = db(["migrate", "--dry-run"], env);
    expect(dry.status).toBe(0);
    expect(dry.out.trim().split("\n")).toEqual(FILES.map((f) => `would apply ${f}`));
    const status = db(["status"], env);
    expect(status.out).toContain("schema: 0\n");
    expect(status.out).toContain(`pending: ${FILES.length} (${FILES.join(", ")})`);
    // Still pending: a real run applies them all.
    expect(db(["migrate"], env).out.trim().split("\n")).toEqual(FILES.map((f) => `applied ${f}`));
  });
});

describe("risa db migrate --db <url> (RISA-1912)", () => {
  // HOME empty (no machine config, no staged URL) and RISA_HUB_URL at a dead server: only
  // the given URL may be used.
  const bare = () => envWith({ RISA_HUB_URL: DEAD });

  it("applies every migration to the given database, and a second run says nothing is pending", () => {
    const env = bare();
    const url = pglite();
    const first = db(["migrate", "--db", url], env);
    expect(first.err).toBe("");
    expect(first.status).toBe(0);
    expect(first.out.trim().split("\n")).toEqual(FILES.map((f) => `applied ${f}`));
    const again = db(["migrate", "--db", url], env);
    expect(again.status).toBe(0);
    expect(again.out.trim()).toBe(`nothing pending: schema ${TOP}`);
  });

  it("--dry-run lists the pending files and applies none", () => {
    const env = bare();
    const url = pglite();
    const dry = db(["migrate", "--dry-run", "--db", url], env);
    expect(dry.status).toBe(0);
    expect(dry.out.trim().split("\n")).toEqual(FILES.map((f) => `would apply ${f}`));
    expect(db(["migrate", "--db", url], env).out.trim().split("\n")).toEqual(
      FILES.map((f) => `applied ${f}`),
    );
  });

  /** dbMain(ARGV) with CONNECT; its code, stderr lines and the opts connect saw. */
  async function run(/** @type {string[]} */ argv, /** @type {any} */ connect) {
    /** @type {string[]} */
    const errs = [];
    /** @type {unknown[]} */
    const seen = [];
    const code = await dbMain(argv, {
      env: { ...bare(), RISA_HUB_URL: DEAD },
      out: () => {},
      err: (l) => errs.push(l),
      connect: /** @type {any} */ (
        async (/** @type {string} */ url, /** @type {unknown} */ opts) => (seen.push(opts), connect(url))
      ),
    });
    return { code, errs, seen };
  }

  it("a pglite: URL without the PGlite package is one line, exit 1, and connect never tries the staged URL", async () => {
    const r = await run(["migrate", "--db", "pglite:/nowhere"], () => {
      throw new HubDown("the @electric-sql/pglite package isn't installed: run risa install 0.0.0");
    });
    expect(r).toEqual({ code: 1, errs: [PGLITE_MISSING], seen: [{ staged: false }] });
  });

  it("a postgres: URL that doesn't answer prints as the plain command does, its password masked", async () => {
    const r = await run(["migrate", "--db", DEAD], () => {
      throw new HubDown("the hub at postgres://fleet:***@127.0.0.1:1/fleet doesn't answer: refused");
    });
    expect(r.code).toBe(1);
    expect(r.errs).toEqual([
      "db migrate: the hub at postgres://fleet:***@127.0.0.1:1/fleet doesn't answer: refused",
    ]);
  });

  it("runs through bin/risa in a project with no machine config", () => {
    const project = testTempDir("db-cli-project-");
    runGroup("git", ["init", "-q"], { cwd: project, limit: 30 });
    const r = runGroup(RISA, ["db", "migrate", "--db", pglite()], {
      cwd: project,
      encoding: "utf8",
      env: bare(),
      limit: 60,
    });
    expect(String(r.stderr)).toBe("");
    expect(r.status).toBe(0);
    expect(String(r.stdout).trim().split("\n")).toEqual(FILES.map((f) => `applied ${f}`));
  });
});

describe("risa db status", () => {
  it("prints the URL, reachable, the schema, the lowest needed and the pending count", () => {
    const url = pglite();
    const env = envWith({ RISA_HUB_URL: url });
    db(["migrate"], env);
    const r = db(["status"], env);
    expect(r.status).toBe(0);
    expect(r.out.trim().split("\n")).toEqual([
      `hub: ${url}`,
      "reachable: yes",
      `schema: ${TOP}`,
      `lowest needed: ${LOWEST_SCHEMA}`,
      "pending: 0",
    ]);
  });

  it("never prints the password of a URL that has one, reachable or not", () => {
    const r = db(["status"], envWith({ RISA_HUB_URL: DEAD }));
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/^hub: postgres:\/\/fleet:\*\*\*@127\.0\.0\.1:1\/fleet\nreachable: no \(/);
    expect(r.out + r.err).not.toContain("hunter2");
    const m = db(["migrate"], envWith({ RISA_HUB_URL: DEAD }));
    expect(m.status).toBe(1);
    expect(m.out + m.err).not.toContain("hunter2");
    // The temp HOME holds no hub-url and no dumps: never the machine's.
    expect(r.out).toContain("last dump: none\n");
    expect(r.out).not.toContain("delete ");
    expect(maskUrl("postgres://h:5432/fleet?user=a&password=hunter2&ssl=1")).toBe(
      "postgres://h:5432/fleet?user=a&password=***&ssl=1",
    );
  });

  it("reads the hub-url file from the HOME it is given, never the machine's", () => {
    const env = envWith({ RISA_HUB_URL: DEAD });
    const file = join(String(env.HOME), URL_FILE);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "postgres://galley:pantry-secret@127.0.0.1:1/fleet\n");
    const r = db(["status"], env);
    expect(r.status).toBe(1);
    expect(r.out).toContain(`delete ${file} once every machine's config has the hub URL`);
    expect(r.out.match(/^delete /gm)).toHaveLength(1);
  });
});

describe("no hub configured", () => {
  it("both exit 1 naming the machine config's hub key and RISA_HUB_URL", () => {
    for (const env of [envWith({}), envWith({ RISA_HUB_URL: "" })])
      for (const verb of ["migrate", "status"]) {
        const r = db([verb], env);
        expect(r.status).toBe(1);
        expect(r.err).toMatch(/no hub configured: set "hub": \{ "url": .* or RISA_HUB_URL/);
      }
  });

  it("reads hub.url from the machine config when RISA_HUB_URL isn't set", () => {
    const url = pglite();
    const file = join(testTempDir("db-cli-machine-"), "machine.json");
    writeFileSync(file, JSON.stringify({ repos: [], hub: { url } }));
    const r = db(["status"], envWith({ RISA_MACHINE_CONFIG: file }));
    expect(r.status).toBe(0);
    expect(r.out).toContain(`hub: ${url}\nreachable: yes\n`);
  });

  it("refuses an unknown argument with the usage, exit 2", () => {
    const r = db(["status", "--dry-run"], envWith({ RISA_HUB_URL: pglite() }));
    expect(r.status).toBe(2);
    expect(r.err).toContain("usage: risa db migrate [--dry-run] [--db <url>] | risa db status");
  });
});

describe("the machine config's hub key", () => {
  it("machineProblems accepts hub: { url } and rejects another field or a non-string url", () => {
    expect(machineProblems({ repos: [], hub: { url: "postgres://fleet@hub.example/fleet" } })).toEqual([]);
    expect(machineProblems({ repos: [], hub: { url: "postgres://x/y", port: 5432 } })).toEqual([
      "hub.port: unknown key",
    ]);
    expect(machineProblems({ repos: [], hub: { url: 5432 } })).toEqual([
      "hub.url: must be a string (the hub's database URL, postgres://…)",
    ]);
    expect(machineProblems({ repos: [], hub: {} })).toEqual([
      "hub.url: must be a string (the hub's database URL, postgres://…)",
    ]);
    expect(machineProblems({ repos: [], hub: "postgres://x/y" })).toEqual([
      'hub: must be an object ({ "url": "postgres://…" })',
    ]);
  });

  it("loadMachineConfig returns hub, and hubUrlOf takes RISA_HUB_URL, then hub.url, then none", () => {
    const file = join(testTempDir("db-cli-machine-"), "machine.json");
    writeFileSync(file, JSON.stringify({ repos: [], hub: { url: "postgres://fleet@hub.example/fleet" } }));
    const m = loadMachineConfig({ path: file });
    expect(m?.hub).toEqual({ url: "postgres://fleet@hub.example/fleet" });
    expect(hubUrlOf(m, {})).toBe("postgres://fleet@hub.example/fleet");
    expect(hubUrlOf(m, { RISA_HUB_URL: "pglite:/tmp/galley" })).toBe("pglite:/tmp/galley");
    expect(hubUrlOf(m, { RISA_HUB_URL: "" })).toBeNull();
    expect(hubUrlOf(null, {})).toBeNull();
    expect(hubUrlOf({ repos: [], path: file }, {})).toBeNull();
  });

  it("pinsOf takes each digest's release once and skips one with none", () => {
    expect(
      pinsOf({ pantry: { release: "0.6.0" }, larder: { release: null }, cellar: { release: "0.6.0" } }),
    ).toEqual(["0.6.0"]);
    expect(pinsOf({})).toEqual([]);
  });
});

describe("risa db setup's arguments", () => {
  /** dbMain(ARGV) with a fake setup; its code, stderr lines and the dryRun setup saw. */
  async function run(/** @type {string[]} */ argv) {
    /** @type {string[]} */
    const errs = [];
    /** @type {boolean[]} */
    const seen = [];
    const code = await dbMain(argv, {
      env: envWith({}),
      out: () => {},
      err: (l) => errs.push(l),
      setup: async ({ dryRun }) => (seen.push(dryRun), 0),
    });
    return { code, errs, seen };
  }

  it("takes the --main prd.sh appends and reaches setup with the right dryRun (RISA-1539)", async () => {
    expect(await run(["setup", "--dry-run", "--main", "/x"])).toEqual({ code: 0, errs: [], seen: [true] });
    expect(await run(["setup", "--main", "/x"])).toEqual({ code: 0, errs: [], seen: [false] });
  });

  it("still refuses an unknown argument, naming it, exit 2", async () => {
    const r = await run(["setup", "--bogus"]);
    expect(r.code).toBe(2);
    expect(r.seen).toEqual([]);
    expect(r.errs.join("\n")).toContain("db setup: unknown argument --bogus");
  });
});

describe("storePins on a broken config", () => {
  it("returns no pins and leaves a db-cli: line on stderr", () => {
    const main = testTempDir("db-cli-main-");
    writeFileSync(join(main, "risa.json"), "not json {");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(storePins(main, envWith({}))).toEqual([]);
      expect(spy.mock.calls.map((c) => String(c[0])).join("\n")).toContain(
        "db-cli: the inbox store could not be found",
      );
    } finally {
      spy.mockRestore();
    }
  });
});
