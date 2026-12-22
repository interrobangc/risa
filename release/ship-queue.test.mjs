// The ship's merge-back through the landing queue (release/ship.ts, landing-queue slice 6):
// ship() in this process against a throwaway repo with a bare origin, fake CI as
// release/ship.test.mjs fakes it, the queue on a file (RISA_LAND_QUEUE_FILE) or, for the
// migrate, on a hub of its own (freshHub: the test Postgres, else a PGlite folder). Nothing here pushes to the real origin or reaches the real hub.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { HubDown, MIGRATIONS_DIR, connect, migrate, migrationFiles } from "../loops/store/hub-db.ts";
import { runOp } from "../loops/store/hub-ops.ts";
import { lineInFile } from "../loops/landing/land-line.ts";
import { childEnv } from "../loops/test-support/test-env.mjs";
import { freshHub } from "../loops/test-support/test-hub.ts";
import { scaledWait } from "../loops/test-support/test-limits.mjs";
import { testTempDir } from "../loops/test-support/test-temp.mjs";
import { readHubSchema, ship } from "./ship.ts";

const PKG = (/** @type {string} */ v) =>
  `{\n  "name": "sample-tool",\n  "version": "${v}",\n  "private": true\n}\n`;
const CHANGELOG = "# Changelog\n\n## Unreleased\n\n- A sample change.\n\n## v0.2.0\n\n- An older one.\n";
const PROJECT = "galley";
const VERSION = "0.2.1";
const QUEUE_MIGRATION = migrationFiles().find((f) => f.name === "landing-queue")?.n ?? 0;
// Nothing listens on port 1.
const DEAD = "postgres://fleet:hunter2-secret@127.0.0.1:1/fleet";
const NO_HUB = /^migrate: no hub URL on this machine .*skipped/m;

let root = "",
  repo = "",
  origin = "",
  file = "";
/** @type {Record<string, object[]>} */
let runs = {};
/** @type {string[]} */
let out = [];
/** @type {any} */
let write;
const git = (/** @type {string[]} */ ...a) =>
  execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
const bare = (/** @type {string[]} */ ...a) =>
  execFileSync("git", ["-C", origin, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
const put = (/** @type {string} */ dir, /** @type {Record<string, string>} */ files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
};
const commit = (/** @type {Record<string, string>} */ files, /** @type {string} */ msg) => {
  put(repo, files);
  git("add", "-A");
  git("commit", "-qm", msg);
  return git("rev-parse", "HEAD");
};
/** A commit pushed to origin's main from another clone. */
const elsewhere = (/** @type {Record<string, string>} */ files, /** @type {string} */ msg) => {
  const other = join(root, `other-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  execFileSync("git", ["clone", "-q", origin, other]);
  put(other, files);
  const o = (/** @type {string[]} */ ...a) =>
    execFileSync("git", ["-C", other, "-c", "user.name=o", "-c", "user.email=o@example.com", ...a], {
      stdio: "pipe",
    });
  o("add", "-A");
  o("commit", "-qm", msg);
  o("push", "-q", "origin", "main");
  return bare("rev-parse", "main");
};
const tagOn = () => bare("for-each-ref", "--format=%(*objectname)", `refs/tags/v${VERSION}`);
const releaseOn = () => bare("for-each-ref", "--format=%(objectname)", `refs/heads/release/v${VERSION}`);
const entries = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).entries : []);

/** The queue's env: no hub unless HUB, the queue on FILE unless NOFILE. */
const envOf = (/** @type {{ hub?: string, nofile?: boolean }} */ o = {}) => {
  const env = childEnv({
    PATH: process.env.PATH,
    HOME: join(root, "home"),
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
    RISA_MACHINE_NAME: "galley-mac",
    RISA_HUB_URL: o.hub ?? "",
    RISA_INBOX_STORE: join(root, "store"),
    RISA_LAND_QUEUE_POLL: "0.02",
  });
  if (!o.nofile) env.RISA_LAND_QUEUE_FILE = file;
  return env;
};

/** A queue call recording each call (op, the edit, its args) before CALL answers it. */
const recorder = (/** @type {(op: string, args: any) => any} */ call) => {
  /** @type {any[]} */
  const calls = [];
  return {
    calls,
    call: async (/** @type {string} */ op, /** @type {any} */ args) => {
      calls.push({ op, edit: args?.edit, args: args?.args, project: args?.project });
      return call(op, args);
    },
  };
};

/** Fake CI (as release/ship.test.mjs's) and the queue's fields over shipQueue's. */
const depsOf = (/** @type {Record<string, any>} */ queue, /** @type {{ during?: () => void }} */ o = {}) =>
  /** @type {any} */ ({
    cwd: () => repo,
    io: () => ({ log: () => {} }),
    tiers: () => ["unit", "full"],
    listRuns: (/** @type {any} */ _io, /** @type {string[]} */ args) => {
      const sha = args[args.indexOf("--commit") + 1];
      return (runs[sha] ?? []).map(() => ({
        databaseId: 1,
        headSha: sha,
        status: "completed",
        conclusion: "success",
        createdAt: "1",
      }));
    },
    requestRun: async (/** @type {any} */ request, /** @type {any} */ io) => {
      o.during?.();
      io.log("https://example.test/run/7");
      runs[request.sha] = [{}];
      return 0;
    },
    queue: { project: PROJECT, log: () => {}, ...queue },
  });

/** The migrations up to and including N, copied to a folder of their own. */
const migrationsTo = (/** @type {number} */ n) => {
  const dir = testTempDir("ship-queue-migrations-");
  for (const f of migrationFiles())
    if (f.n <= n) copyFileSync(join(MIGRATIONS_DIR, f.file), join(dir, f.file));
  return dir;
};

beforeEach(() => {
  root = testTempDir("ship-queue-");
  repo = join(root, "repo");
  origin = join(root, "origin.git");
  file = join(root, "queue.json");
  runs = {};
  mkdirSync(join(root, "home"));
  mkdirSync(join(root, "store"));
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  git("config", "core.hooksPath", "/dev/null");
  git("remote", "add", "origin", origin);
  /** @type {Record<string, string>} */
  const migrations = {};
  for (const name of readdirSync(MIGRATIONS_DIR))
    migrations[`db/migrations/${name}`] = readFileSync(join(MIGRATIONS_DIR, name), "utf8");
  commit(
    { "package.json": PKG("0.1.0"), "CHANGELOG.md": "# Changelog\n\n## Unreleased\n", "src/a.mjs": "1\n" },
    "a",
  );
  git("tag", "-a", "v0.1.0", "-m", "v0.1.0");
  commit({ "package.json": PKG("0.2.0"), "CHANGELOG.md": CHANGELOG }, "chore(release): v0.2.0");
  git("tag", "-a", "v0.2.0", "-m", "v0.2.0");
  commit({ "src/a.mjs": "2\n", ...migrations }, "feat: a change");
  git("push", "-q", "origin", "main", "--tags");
  runs[git("rev-parse", "HEAD")] = [{}];
  out = [];
  write = process.stdout.write;
  process.stdout.write = /** @type {any} */ ((/** @type {string} */ s) => out.push(s));
});
afterEach(() => {
  process.stdout.write = write;
});

describe("the ship's merge-back with the queue live", () => {
  it("joins as kind ship, waits behind the head, pushes main after it leaves, and leaves the queue empty", async () => {
    const before = bare("rev-parse", "main");
    const queue = lineInFile(file);
    const other = queue("landing.edit", {
      project: PROJECT,
      edit: "join",
      args: { branch: "prd/sample", kind: "land", machine: "other-mac" },
    });
    /** @type {string[]} */
    const mainWhileWaiting = [];
    let renews = 0;
    const rec = recorder((op, args) => {
      if (args?.edit === "renew" && ++renews === 2) {
        mainWhileWaiting.push(bare("rev-parse", "main"));
        queue("landing.edit", { project: PROJECT, edit: "leave", args: { id: other.id } });
      }
      return queue(op, args);
    });
    await ship(VERSION, depsOf({ env: envOf(), call: rec.call }));
    const release = releaseOn();
    const joined = rec.calls.find((c) => c.edit === "join");
    expect(joined).toMatchObject({
      project: PROJECT,
      args: { branch: `release/v${VERSION}`, kind: "ship", machine: "galley-mac" },
    });
    expect(mainWhileWaiting).toEqual([before]);
    expect(rec.calls.map((c) => c.edit).filter((e) => e !== "renew" && e)).toEqual([
      "join",
      "commit",
      "leave",
    ]);
    expect(bare("log", "-1", "--format=%P", "main")).toBe(`${before} ${release}`);
    expect(out.join("")).toMatch(NO_HUB);
    expect(out.join("")).toContain(`merge=${bare("rev-parse", "main")}\n`);
    expect(entries()).toEqual([]);
    expect(git("rev-parse", "main")).toBe(before);
  });

  it("merges back in the place the ship's runner holds, and leaves that entry to it (RISA-4851)", async () => {
    const before = bare("rev-parse", "main");
    const branch = `release/v${VERSION}`;
    const held = lineInFile(file)("landing.edit", {
      project: PROJECT,
      edit: "join",
      args: { branch, kind: "ship", machine: "galley-mac" },
    });
    await ship(VERSION, depsOf({ env: { ...envOf(), RISA_SHIP_LINE_ID: String(held.id) } }));
    expect(bare("log", "-1", "--format=%P", "main")).toBe(`${before} ${releaseOn()}`);
    expect(entries()).toMatchObject([{ id: held.id, branch }]);
  });

  it("stops with the tag kept when the queue can't be entered, then merges back once it answers", async () => {
    const before = bare("rev-parse", "main");
    const down = recorder(() => {
      throw new HubDown("the hub at pglite:/tmp/galley doesn't answer");
    });
    const err = await ship(VERSION, depsOf({ env: envOf(), call: down.call })).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain("the landing queue could not be taken");
    expect(err.message).toContain(`run risa ship ${VERSION} again once the hub answers`);
    expect(err.message).not.toContain("git push");
    expect(tagOn()).toBe(releaseOn());
    expect(bare("rev-parse", "main")).toBe(before);
    out = [];
    await ship(VERSION, depsOf({ env: envOf() }));
    expect(out.join("")).toMatch(new RegExp(`v${VERSION} is already on origin\\n[^]*merge=`));
    expect(bare("log", "-1", "--format=%P", "main")).toBe(`${before} ${releaseOn()}`);
    expect(entries()).toEqual([]);
  });

  it("leaves the queue on a conflict, pushing nothing; the hand merge on merge-back/v<version> then lands", async () => {
    const local = git("rev-parse", "main");
    let moved = "";
    const err = await ship(
      VERSION,
      depsOf(
        { env: envOf() },
        { during: () => (moved = elsewhere({ "package.json": PKG("0.2.0-next") }, "chore: a pin")) },
      ),
    ).catch((e) => e);
    expect(err.message).toContain(`didn't merge back into main (a conflict in package.json)`);
    expect(err.message).toContain(`git switch -c merge-back/v${VERSION} origin/main`);
    expect(err.message).toContain(`run risa ship ${VERSION} again`);
    expect(err.message).not.toContain("git push");
    expect(entries()).toEqual([]);
    expect(bare("rev-parse", "main")).toBe(moved);
    expect(git("rev-parse", "main")).toBe(local);
    expect(git("symbolic-ref", "--short", "HEAD")).toBe("main");

    // The merge by hand, on its own branch cut from origin's main.
    git("fetch", "-q", "origin");
    git("switch", "-q", "-c", `merge-back/v${VERSION}`, "origin/main");
    expect(() => git("merge", "-q", "--no-ff", `v${VERSION}`)).toThrow();
    writeFileSync(join(repo, "package.json"), PKG(VERSION));
    git("add", "package.json");
    git("commit", "-q", "--no-edit");
    const hand = git("rev-parse", "HEAD");
    git("switch", "-q", "main");

    out = [];
    await ship(VERSION, depsOf({ env: envOf() }));
    expect(bare("rev-parse", "main")).toBe(hand);
    expect(out.join("")).toContain(`merge=${hand}\n`);
    expect(entries()).toEqual([]);
    expect(git("branch", "--list", `merge-back/v${VERSION}`)).toBe("");
    expect(git("rev-parse", "main")).toBe(local);
  });

  it("rebuilds a CHANGELOG-only clash and pushes the merge under its hold, leaving the queue (RISA-2182)", async () => {
    let moved = "";
    const rec = recorder(lineInFile(file));
    await ship(
      VERSION,
      depsOf(
        { env: envOf(), call: rec.call },
        {
          during: () =>
            (moved = elsewhere(
              {
                "CHANGELOG.md": CHANGELOG.replace(
                  "- A sample change.",
                  "- A newer change.\n- A sample change.",
                ),
              },
              "docs: a note",
            )),
        },
      ),
    );
    expect(bare("log", "-1", "--format=%P", "main")).toBe(`${moved} ${releaseOn()}`);
    expect(bare("show", "main:CHANGELOG.md")).toBe(
      `# Changelog\n\n## Unreleased\n\n- A newer change.\n\n## v${VERSION}\n\n- A sample change.\n\n## v0.2.0\n\n- An older one.`,
    );
    expect(rec.calls.map((c) => c.edit).filter((e) => e !== "renew" && e)).toEqual([
      "join",
      "commit",
      "leave",
    ]);
    expect(entries()).toEqual([]);
  });

  it("merges origin's main into the hand merge when main moved since, and pushes it", async () => {
    await ship(
      VERSION,
      depsOf(
        { env: envOf() },
        { during: () => elsewhere({ "package.json": PKG("0.2.0-next") }, "chore: a pin") },
      ),
    ).catch(() => {});
    git("fetch", "-q", "origin");
    git("switch", "-q", "-c", `merge-back/v${VERSION}`, "origin/main");
    expect(() => git("merge", "-q", "--no-ff", `v${VERSION}`)).toThrow();
    writeFileSync(join(repo, "package.json"), PKG(VERSION));
    git("add", "package.json");
    git("commit", "-q", "--no-edit");
    const hand = git("rev-parse", "HEAD");
    git("switch", "-q", "main");
    const later = elsewhere({ "src/b.mjs": "b\n" }, "feat: a later change");

    out = [];
    await ship(VERSION, depsOf({ env: envOf() }));
    const main = bare("rev-parse", "main");
    expect(bare("log", "-1", "--format=%P", "main")).toBe(`${hand} ${later}`);
    expect(bare("show", "main:src/b.mjs")).toBe("b");
    expect(bare("show", "main:package.json")).toBe(PKG(VERSION).trim());
    expect(out.join("")).toContain(`merge=${main}\n`);
    expect(entries()).toEqual([]);
    expect(git("branch", "--list", `merge-back/v${VERSION}`)).toBe("");
  });
});

describe("the ship's migrate before the queue", () => {
  it("migrates a hub one short of the queue's migration from the release worktree, then merges back", async () => {
    // On the test Postgres: the hold child's hub calls (a process each) run beside this
    // process's, and two PGlite instances on one folder lose each other's transaction ids,
    // so the leave could miss the entry the commit wrote (RISA-3647).
    const { url, drop } = await freshHub(join(root, "hub"), undefined, { migrate: false });
    onTestFinished(drop);
    const db = await connect(url);
    await migrate(db, { dir: migrationsTo(QUEUE_MIGRATION - 1) });
    await db.end();
    expect(await readHubSchema(url)).toBe(QUEUE_MIGRATION - 1);
    // A migration only the release's worktree holds: the migrate read its folder.
    const extra = QUEUE_MIGRATION + 50;
    commit(
      { [`db/migrations/${extra}-galley-sample.sql`]: "create table galley_sample (n int);\n" },
      "feat: a sample migration",
    );
    git("push", "-q", "origin", "main");
    runs[git("rev-parse", "HEAD")] = [{}];
    /** @type {number[]} */
    const schemaAtJoin = [];
    const hub = recorder(async (op, args) => {
      if (args?.edit === "join") schemaAtJoin.push(await readHubSchema(url));
      const r = await runOp(url, { op, args });
      if (!r.ok) throw Object.assign(new Error(r.error.message), { name: r.error.name });
      return r.result;
    });
    const before = bare("rev-parse", "main");
    await ship(VERSION, depsOf({ env: envOf({ hub: url, nofile: true }), live: true, call: hub.call }));
    expect(schemaAtJoin).toEqual([extra]);
    expect(out.join("")).toContain(
      `migrate: applied ${String(QUEUE_MIGRATION).padStart(3, "0")}-landing-queue\n`,
    );
    expect(bare("log", "-1", "--format=%P", "main")).toBe(`${before} ${releaseOn()}`);
    const after = await connect(url);
    try {
      expect(await after.query("select count(*)::int as n from landing_queue")).toEqual([{ n: 0 }]);
      expect(await after.query("select to_regclass('galley_sample') is not null as t")).toEqual([
        { t: true },
      ]);
    } finally {
      await after.end();
    }
  });

  it("stops before the merge-back when the hub can't be migrated, pushing nothing", async () => {
    const before = bare("rev-parse", "main");
    const rec = recorder(lineInFile(file));
    const err = await ship(VERSION, depsOf({ env: envOf({ hub: DEAD }), call: rec.call })).catch((e) => e);
    expect(err.message).toContain(`could not be migrated to the landing queue's schema ${QUEUE_MIGRATION}`);
    expect(err.message).toContain(`run risa ship ${VERSION} again`);
    expect(err.message).not.toContain("git push");
    expect(err.message).not.toContain("hunter2");
    expect(rec.calls).toEqual([]);
    expect(tagOn()).toBe(releaseOn());
    expect(bare("rev-parse", "main")).toBe(before);
  });
});

describe("the ship's hold on a hub", () => {
  it("kills the hub call its hold is making when the hold outlasts its stop, the queue left empty (RISA-1745)", async () => {
    const url = `pglite:${join(root, "hub")}`;
    const db = await connect(url);
    await migrate(db);
    await db.end();
    // Every hub call the hold child makes (loops/store/hub-ops.ts, a child of its own) hangs,
    // so the hold is still renewing when the merge-back stops it.
    const pids = join(root, "hub-pids");
    put(root, {
      "slow-hub.mjs":
        'import { appendFileSync } from "node:fs";\n' +
        'if (process.argv[1]?.endsWith("hub-ops.ts")) {\n' +
        "  appendFileSync(process.env.SHIP_SLOW_HUB_PIDS, `${process.pid}\\n`);\n" +
        "  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);\n" +
        "}\n",
    });
    const env = {
      ...envOf({ hub: url, nofile: true }),
      NODE_OPTIONS: `--import=${pathToFileURL(join(root, "slow-hub.mjs")).href}`,
      SHIP_SLOW_HUB_PIDS: pids,
    };
    const started = () => (existsSync(pids) ? readFileSync(pids, "utf8").trim().split("\n").map(Number) : []);
    const alive = (/** @type {number} */ pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    /** Poll until DONE, at most a load-scaled MS. */
    const until = async (/** @type {() => boolean} */ done, /** @type {number} */ ms) => {
      const end = Date.now() + scaledWait(ms);
      while (!done() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    };
    const call = async (/** @type {string} */ op, /** @type {any} */ args) => {
      // The push waits for the hold's first hub call: the stop finds it inside one.
      if (args?.edit === "commit") await until(() => started().length > 0, 15_000);
      const r = await runOp(url, { op, args });
      if (!r.ok) throw Object.assign(new Error(r.error.message), { name: r.error.name });
      return r.result;
    };
    const before = bare("rev-parse", "main");
    try {
      await ship(VERSION, depsOf({ env, live: true, call }));
      expect(started().length).toBeGreaterThan(0);
      await until(() => !started().some(alive), 5_000);
      expect(started().filter(alive)).toEqual([]);
      expect(bare("log", "-1", "--format=%P", "main")).toBe(`${before} ${releaseOn()}`);
      const after = await connect(url);
      try {
        expect(await after.query("select count(*)::int as n from landing_queue")).toEqual([{ n: 0 }]);
      } finally {
        await after.end();
      }
    } finally {
      for (const pid of started()) if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  });
});

describe("the ship's merge-back with the queue not live", () => {
  it("makes no queue call and merges back as ever", async () => {
    const before = bare("rev-parse", "main");
    const rec = recorder(() => {
      throw new Error("no queue call");
    });
    await ship(VERSION, depsOf({ env: envOf({ nofile: true }), call: rec.call }));
    expect(rec.calls).toEqual([]);
    expect(out.join("")).not.toMatch(NO_HUB);
    expect(bare("log", "-1", "--format=%P", "main")).toBe(`${before} ${releaseOn()}`);
    expect(existsSync(file)).toBe(false);
  });
});
