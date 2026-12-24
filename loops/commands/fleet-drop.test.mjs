// The row delete (fleet-state-3-5): the hub's records.delete on PGlite, and `risa fleet
// machines drop <machine>` and `risa fleet digest drop <project>` run as the CLI against a
// store on a temp remote and a hub (freshHub: a test Postgres database, else a PGlite folder; a
// dead hub for the outage case).
import { copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scaledWait } from "../test-support/test-limits.mjs";
import { storeFor } from "../store/private-store-write.ts";
import { HubOld, MIGRATIONS_DIR, connect, migrate, migrationFiles } from "../store/hub-db.ts";
import { OPS, recordsSchema } from "../store/hub-ops.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const T0 = "2026-12-01T09:00:00.000Z";

const put = (db, kind, key, record, at = T0) => OPS["records.put"](db, { kind, key, record, at });
const list = (db, kind) => OPS["records.list"](db, { kind });
const del = (db, kind, key) => OPS["records.delete"](db, { kind, key });

describe("records.delete on PGlite", () => {
  /** @type {any} */
  let db;
  beforeAll(async () => {
    db = await connect("pglite:", { cache: true });
    await migrate(db);
  });
  afterAll(async () => db?.end());

  it("deletes exactly the row of that kind and key, returning its time; a missing key is null", async () => {
    await put(db, "digest", "galley", { project: "galley" });
    await put(db, "digest", "bakery", { project: "bakery" });
    await put(db, "machine", "galley", { machine: "galley" });
    expect(await del(db, "digest", "galley")).toEqual({ deleted: T0 });
    expect((await list(db, "digest")).map((r) => r.key)).toEqual(["bakery"]);
    expect((await list(db, "machine")).map((r) => r.key)).toEqual(["galley"]);
    expect(await del(db, "digest", "galley")).toEqual({ deleted: null });
    expect(await del(db, "machine", "galley")).toEqual({ deleted: T0 });
    expect(await list(db, "machine")).toEqual([]);
  });

  it("given notAfter, keeps a row rewritten since (saying when) and drops an unchanged one", async () => {
    const T1 = "2026-12-01T10:00:00.000Z";
    await put(db, "machine", "scullery", { machine: "scullery" });
    await put(db, "machine", "scullery", { machine: "scullery" }, T1);
    await put(db, "digest", "cellar", { project: "cellar" });
    const delAt = (kind, key) => OPS["records.delete"](db, { kind, key, notAfter: T0 });
    expect(await delAt("machine", "scullery")).toEqual({ deleted: null, newer: T1 });
    expect((await list(db, "machine")).map((r) => r.key)).toEqual(["scullery"]);
    expect(await delAt("digest", "cellar")).toEqual({ deleted: T0 });
    expect((await list(db, "digest")).map((r) => r.key)).not.toContain("cellar");
    await OPS["records.delete"](db, { kind: "machine", key: "scullery" });
  });

  it("refuses a kind whose rows aren't deleted by name, deleting nothing", async () => {
    await put(db, "releases", "fleet", { v: 1 });
    await put(db, "tender", "galley", { v: 1 });
    await expect(del(db, "releases", "fleet")).rejects.toThrow(/records\.delete/);
    await expect(del(db, "tender", "galley")).rejects.toThrow(/records\.delete/);
    await expect(del(db, "answer", "galley")).rejects.toThrow(/no record kind/);
    await expect(del(db, "digest", "")).rejects.toThrow(/key/);
    expect((await list(db, "releases")).map((r) => r.key)).toEqual(["fleet"]);
    expect((await list(db, "tender")).map((r) => r.key)).toEqual(["galley"]);
  });

  it("answers HubOld on a hub below the records migration", async () => {
    const dir = testTempDir("fleet-drop-old-");
    for (const f of migrationFiles())
      if (f.n < recordsSchema()) copyFileSync(join(MIGRATIONS_DIR, f.file), join(dir, f.file));
    const old = await connect("pglite:");
    try {
      await migrate(old, { dir });
      await expect(del(old, "digest", "bakery")).rejects.toThrow(HubOld);
    } finally {
      await old.end();
    }
  });
});

// ---- the commands ------------------------------------------------------------------

const FLEET = fileURLToPath(new URL("./fleet-front.ts", import.meta.url));
const root = realpathSync(tempDir("fleet-drop-"));
afterAll(() => removeTemp(root));
const IDENTITY = {
  GIT_AUTHOR_NAME: "Fleet Test",
  GIT_AUTHOR_EMAIL: "fleet@example.invalid",
  GIT_COMMITTER_NAME: "Fleet Test",
  GIT_COMMITTER_EMAIL: "fleet@example.invalid",
};
const ago = (/** @type {number} */ min) => new Date(Date.now() - min * 60_000).toISOString();

/** A checkout whose store (a fresh remote) has a marker listing KINDS; its fleet CLI. */
function checkout(/** @type {string} */ name, /** @type {string[]} */ kinds, /** @type {string} */ hubUrl) {
  const base = join(root, name);
  const remote = join(base, "store.git");
  mkdirSync(base, { recursive: true });
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  storeFor(remote, { env: { ...process.env, ...IDENTITY, RISA_INBOX_STORE: join(base, "writer") } }).write(
    MARKER_FILE,
    () => markerText(kinds),
    "fixture marker",
    { log: () => {} },
  );
  const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  const dir = join(base, "bakery");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "risa.json"),
    JSON.stringify({ ...sample, name: "bakery", inbox: { repo: remote } }),
  );
  const config = join(base, "machine.json");
  writeFileSync(config, JSON.stringify({ repos: [{ path: dir }] }));
  const env = toolChildEnv({
    PATH: process.env.PATH ?? "",
    HOME: join(base, "home"),
    ...IDENTITY,
    RISA_MACHINE_CONFIG: config,
    RISA_MACHINE_NAME: "galley",
    RISA_INBOX_STORE: join(base, "clones"),
    RISA_ASKS_DIR: join(base, "asks"),
    RISA_HUB_URL: hubUrl,
  });
  return (/** @type {string[]} */ args, extra = {}) =>
    runGroup("node", [FLEET, "--main", dir, ...args], { encoding: "utf8", env: { ...env, ...extra } });
}

describe("fleet machines drop and fleet digest drop", () => {
  let url = "";
  let dropHub = async () => {};
  afterAll(() => dropHub());
  /** Runs FN on the hub, closed after (one process opens a PGlite folder at a time). */
  const onHub = async (/** @type {(db: any) => Promise<any>} */ fn) => {
    const db = await connect(url);
    try {
      return await fn(db);
    } finally {
      await db.end();
    }
  };
  const keys = (/** @type {string} */ kind) => onHub(async (db) => (await list(db, kind)).map((r) => r.key));

  beforeAll(async () => {
    ({ url, drop: dropHub } = await freshHub(join(root, "hub")));
    await onHub(async (db) => {
      const old = ago(120);
      const fresh = ago(5);
      await put(db, "machine", "scullery", { v: 1, machine: "scullery", at: old }, old);
      await put(db, "machine", "galley", { v: 1, machine: "galley", at: fresh }, fresh);
      await put(db, "digest", "scullery", { v: 1, project: "scullery", machine: "scullery", at: old }, old);
      await put(db, "digest", "cellar", { v: 1, project: "cellar", machine: "galley", at: old }, old);
      await put(db, "digest", "bakery", { v: 1, project: "bakery", machine: "galley", at: fresh }, fresh);
      await OPS["claims.import"](db, {
        v: 1,
        claims: [
          {
            project: "cellar",
            topic: "cask-log",
            machine: "scullery",
            account: null,
            at: old,
            renewedAt: old,
            state: "running",
          },
        ],
      });
    });
  }, 60_000);

  it(
    "refuses a kind not on the hub as a store file, calling no hub",
    () => {
      const fleet = checkout("git-only", ["claims"], DEAD);
      for (const args of [
        ["machines", "drop", "scullery"],
        ["digest", "drop", "scullery"],
      ]) {
        const r = fleet(args);
        expect(r.status).toBe(1);
        expect(r.stderr).toMatch(/store file/);
        expect(r.stderr).not.toMatch(/hub can't serve/);
      }
    },
    scaledWait(60_000),
  );

  it(
    "drops a stale row and keeps a fresh one, leaving claims and the other kind alone",
    async () => {
      const fleet = checkout("on-hub", ["claims", "digests", "machines"], url);

      let r = fleet(["machines", "drop", "galley"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/stale limit/);
      expect(await keys("machine")).toEqual(["galley", "scullery"]);

      r = fleet(["machines", "drop", "scullery"]);
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/^dropped scullery's machine record; its claims and other rows are left/);
      expect(await keys("machine")).toEqual(["galley"]);
      expect(await keys("digest")).toEqual(["bakery", "cellar", "scullery"]);
      r = fleet(["machines", "--json"]);
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout).map((/** @type {any} */ m) => m.machine)).toEqual(["galley"]);

      r = fleet(["digest", "drop", "bakery"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/stale limit/);

      r = fleet(["digest", "drop", "cellar"]);
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/^dropped cellar's digest/);
      expect(await keys("digest")).toEqual(["bakery", "scullery"]);
      r = fleet(["--json"]);
      expect(r.status).toBe(0);
      expect(r.stdout).not.toMatch(/"cellar"/);
      const claims = await onHub((db) => OPS["claims.list"](db, {}));
      expect(claims.claims.map((/** @type {any} */ c) => `${c.project}/${c.topic}`)).toEqual([
        "cellar/cask-log",
      ]);

      r = fleet(["digest", "drop", "cellar"]);
      expect(r.status).toBe(1);
      expect(r.stderr.trim().split("\n")).toHaveLength(1);
      expect(r.stderr).toMatch(/the hub holds no digest for cellar/);

      r = fleet(["machines", "drop", "scullery"], { RISA_HUB_URL: DEAD });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/hub can't serve the machines/);
    },
    scaledWait(120_000),
  );

  it(
    "is a usage error with no name or two, and for digest without drop",
    () => {
      const fleet = checkout("usage", ["claims", "digests", "machines"], DEAD);
      for (const args of [
        ["machines", "drop"],
        ["machines", "drop", "a", "b"],
        ["digest", "drop"],
        ["digest", "drop", "a", "b"],
        ["digest"],
        ["digest", "list"],
      ])
        expect(fleet(args).status).toBe(2);
    },
    scaledWait(60_000),
  );
});
