// Risa's testDb hook (test-db.mjs) on a stubbed Postgres: a fake server and fake
// initdb and pg_ctl, in a temp data folder. Never this checkout's config, never a real
// database.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { dbName, hubDbName, hubDbPid, localTestPgUrl, main, pgClient, worktreeName } from "./test-db.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";
import { childEnv } from "./test-env.mjs";

/** A fake server and machine: { deps, server, calls, out, err }. */
function rig({
  installed = true,
  up = false,
  dbs = /** @type {string[]} */ ([]),
  alivePids = /** @type {number[]} */ ([]),
  slow = 0,
  priorities = /** @type {Record<number, number>} */ ({}),
  locales = ["C", "POSIX", "en_US.UTF-8"],
  env = /** @type {Record<string, string>} */ ({}),
} = {}) {
  const dir = testTempDir("test-db-");
  /** SLOW: how many of the next queries the server, though up, doesn't answer in time. */
  const server = { slow, up, dbs: new Set(dbs), urls: /** @type {string[]} */ ([]) };
  const calls = /** @type {string[]} */ ([]);
  /** The locale env each initdb and pg_ctl ran with, by tool. */
  const envs = /** @type {Record<string, Record<string, string> | undefined>} */ ({});
  const out = /** @type {string[]} */ ([]);
  const err = /** @type {string[]} */ ([]);
  const client = async (/** @type {string} */ url) => {
    server.urls.push(url);
    return {
      query: async (/** @type {string} */ text, /** @type {any[]} */ params = []) => {
        if (!server.up)
          throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5999"), { code: "ECONNREFUSED" });
        if (server.slow > 0) {
          server.slow--;
          throw Object.assign(new Error("write CONNECT_TIMEOUT 127.0.0.1:5999"), { code: "CONNECT_TIMEOUT" });
        }
        if (text === "select 1") return [{}];
        if (text.includes("datname like"))
          return [...server.dbs]
            .filter((d) => d.startsWith(String(params[0]).replace("%", "")))
            .sort()
            .map((datname) => ({ datname }));
        if (text.includes("datname = $1")) return server.dbs.has(params[0]) ? [{}] : [];
        const m = /^(create|drop) database (?:if exists )?"([^"]+)"/.exec(text);
        if (m?.[1] === "create") server.dbs.add(m[2]);
        else if (m?.[1] === "drop") server.dbs.delete(m[2]);
        else throw new Error(`unexpected query ${text}`);
        return [];
      },
      end: async () => {},
    };
  };
  const run = (
    /** @type {string} */ cmd,
    /** @type {string[]} */ args,
    /** @type {Record<string, string> | undefined} */ childVars,
  ) => {
    if (cmd === "locale") return { status: 0, out: `${locales.join("\n")}\n` };
    const tool = String(cmd.split("/").pop());
    envs[tool] = childVars;
    const verb = tool === "pg_ctl" ? args[args.length - 1] : "init";
    calls.push(`${tool} ${verb}`);
    if (tool === "initdb") {
      const data = args[args.indexOf("-D") + 1];
      mkdirSync(data, { recursive: true });
      writeFileSync(join(data, "PG_VERSION"), "17\n");
      writeFileSync(join(data, "postgresql.conf"), "");
      return { status: 0, out: "" };
    }
    if (verb === "start") server.up = true;
    if (verb === "stop") server.up = false;
    if (verb === "status") return { status: server.up ? 0 : 3, out: "" };
    return { status: 0, out: "" };
  };
  const deps = {
    env: {
      ...childEnv({ RISA_TEST_DB_PORT: "5999", RISA_TEST_DB_DIR: dir, PATH: "" }),
      LC_ALL: "",
      LANG: "",
      ...env,
    },
    client,
    bin: () => (installed ? "/fake/pg/bin" : null),
    run,
    alive: (/** @type {number} */ pid) => alivePids.includes(pid),
    priority: (/** @type {number} */ pid) => priorities[pid] ?? null,
    root: join(dir, "checkout"),
    print: (/** @type {string} */ l) => out.push(l),
    warn: (/** @type {string} */ l) => err.push(l),
  };
  return { deps, server, calls, envs, out, err, dir };
}

/** The data folder of rig R's server, its postmaster PID. */
const postmasterAt = (/** @type {{ dir: string }} */ r, pid = 4242) => {
  mkdirSync(join(r.dir, "data"), { recursive: true });
  writeFileSync(join(r.dir, "data", "PG_VERSION"), "17\n");
  writeFileSync(join(r.dir, "data", "postmaster.pid"), `${pid}\n${join(r.dir, "data")}\n`);
};

describe("test-db.mjs, the testDb hook", () => {
  it("names a worktree's database risa_test_<name>, and the main checkout's main", () => {
    expect(dbName("Fixes-Test-13")).toBe("risa_test_fixes_test_13");
    expect(dbName("x".repeat(80))).toHaveLength(63);
    expect(worktreeName("/r/.loops/fixes-test-13")).toBe("fixes-test-13");
    expect(worktreeName("/r/risa")).toBe("main");
  });

  it("facts: port, project, running and installed", async () => {
    const r = rig({ up: true });
    expect(await main(["facts"], r.deps)).toBe(0);
    expect(r.out).toEqual(["port=5999", "project=risa-test-pg", "running=yes", "installed=yes"]);
    const down = rig();
    await main(["facts"], down.deps);
    expect(down.out).toEqual(expect.arrayContaining(["running=no", "installed=no"])); // never set up
    mkdirSync(join(down.dir, "data"), { recursive: true });
    writeFileSync(join(down.dir, "data", "PG_VERSION"), "17\n");
    down.out.length = 0;
    await main(["facts"], down.deps);
    expect(down.out).toContain("installed=yes"); // set up, stopped
    const none = rig({ installed: false });
    await main(["facts"], none.deps);
    expect(none.out).toContain("installed=no");
  });

  it("status: running with its databases, or stopped", async () => {
    const r = rig({ up: true, dbs: ["risa_test_b", "risa_test_a"] });
    expect(await main(["status"], r.deps)).toBe(0);
    expect(r.out[0]).toMatch(/^risa test Postgres: running on 127\.0\.0\.1:5999 .*2 worktree database/);
    expect(r.out.slice(1)).toEqual(["  risa_test_a", "  risa_test_b"]);
    const stopped = rig();
    expect(await main(["status"], stopped.deps)).toBe(0);
    expect(stopped.out[0]).toMatch(/stopped .*risa test-db up starts it on :5999/);
  });

  it("a server too loaded to answer runs, while its postmaster lives (RISA-5853)", async () => {
    const said = async (/** @type {string} */ verb, /** @type {number[]} */ alivePids) => {
      const r = rig({ up: true, slow: 9, alivePids });
      postmasterAt(r);
      expect(await main([verb], r.deps), r.err.join()).toBe(0);
      return { out: r.out.join("\n"), calls: r.calls };
    };
    expect((await said("facts", [4242])).out).toContain("running=yes");
    expect((await said("status", [4242])).out).toMatch(/: running .*didn't answer in time/);
    expect((await said("up", [4242])).calls).toEqual([]);
    expect((await said("facts", [])).out).toContain("running=no");
  });

  it("is never started at macOS's background priority, and status says when it runs so (RISA-5864)", async () => {
    const from = rig({ priorities: { [process.pid]: 4 } });
    expect(await main(["up"], from.deps)).toBe(1);
    expect(from.calls).toEqual([]);
    expect(from.err[0]).toContain("background priority");
    const unread = rig({ priorities: { [process.pid]: NaN } });
    expect(await main(["up"], unread.deps)).toBe(1);
    expect([unread.calls, unread.err[0]]).toEqual([[], expect.stringContaining("couldn't read")]);
    for (const [priority, told] of /** @type {const} */ ([
      [4, "at macOS's background priority"],
      [NaN, "couldn't read"],
      [20, null],
    ])) {
      const r = rig({ up: true, priorities: { 4242: priority } });
      postmasterAt(r);
      expect(await main(["status"], r.deps)).toBe(0);
      const starved = r.out.filter((l) => l.includes("starved"));
      expect(starved).toEqual(told ? [expect.stringContaining(told)] : []);
    }
  });

  it("up: initdb the first time, then pg_ctl start, and port= and running=yes; a second up starts nothing", async () => {
    const r = rig();
    expect(await main(["up"], r.deps)).toBe(0);
    expect(r.calls).toEqual(["initdb init", "pg_ctl start"]);
    expect(r.out).toEqual([
      "port=5999",
      "running=yes",
      "summary=risa test Postgres started on 127.0.0.1:5999",
    ]);
    expect(readFileSync(join(r.dir, "data", "postgresql.conf"), "utf8")).toMatch(
      /listen_addresses = '127\.0\.0\.1'[\s\S]*unix_socket_directories = ''/,
    );
    r.out.length = 0;
    expect(await main(["up"], r.deps)).toBe(0);
    expect(r.calls).toEqual(["initdb init", "pg_ctl start"]);
    expect(r.out).toContain("summary=risa test Postgres already running on 127.0.0.1:5999");
  });

  it("use: starts it, makes the worktree's database once, and prints database=, port=, url= and summary=", async () => {
    const r = rig();
    expect(await main(["use", "fixes-test-13"], r.deps)).toBe(0);
    expect(r.out).toEqual([
      "database=risa_test_fixes_test_13",
      "port=5999",
      "url=postgres://risa_test@127.0.0.1:5999/risa_test_fixes_test_13",
      "summary=risa test Postgres risa_test_fixes_test_13 on 127.0.0.1:5999",
    ]);
    expect([...r.server.dbs]).toEqual(["risa_test_fixes_test_13"]);
    expect(await main(["use", "fixes-test-13"], r.deps)).toBe(0);
    expect([...r.server.dbs]).toEqual(["risa_test_fixes_test_13"]);
    expect(r.server.urls.every((u) => u === "postgres://risa_test@127.0.0.1:5999/postgres")).toBe(true);
  });

  it("with no Postgres: status and up fail plainly; use says so and exits 0 so risa new goes on", async () => {
    for (const verb of ["status", "up"]) {
      const r = rig({ installed: false });
      expect(await main([verb], r.deps)).toBe(1);
      expect(r.out).toEqual([]);
      expect(r.err).toEqual([
        expect.stringMatching(/^test-db: no Postgres on this machine .*the real-Postgres tests skip$/),
      ]);
    }
    const r = rig({ installed: false });
    expect(await main(["use", "w1"], r.deps)).toBe(0);
    expect(r.err).toEqual([expect.stringMatching(/no Postgres on this machine/)]);
    expect(r.out).toEqual(["summary=no test Postgres here: the real-Postgres tests skip"]);
    expect(r.calls).toEqual([]);
  });

  it("a pg_ctl start that fails is a plain failure", async () => {
    const r = rig();
    r.deps.run = (cmd, args) => {
      if (cmd.endsWith("initdb")) {
        const data = args[args.indexOf("-D") + 1];
        mkdirSync(data, { recursive: true });
        writeFileSync(join(data, "PG_VERSION"), "17\n");
        writeFileSync(join(data, "postgresql.conf"), "");
        return { status: 0, out: "" };
      }
      return { status: 1, out: "pg_ctl: could not start server\n" };
    };
    expect(await main(["up"], r.deps)).toBe(1);
    expect(r.err[0]).toMatch(/^test-db: the test Postgres didn't start on :5999 .*could not start server$/);
  });

  it("runs initdb and pg_ctl under an installed locale, keeping the caller's when it is one (RISA-4353)", async () => {
    const missing = rig({ env: { LC_ALL: "C.UTF-8" } }); // Codex's, absent on macOS
    expect(await main(["up"], missing.deps)).toBe(0);
    for (const tool of ["initdb", "pg_ctl"])
      expect(missing.envs[tool]).toEqual({ LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8" });
    const bare = rig({ locales: ["C", "POSIX"] });
    await main(["up"], bare.deps);
    expect(bare.envs.pg_ctl).toEqual({ LC_ALL: "C", LANG: "C" });
    const kept = rig({ env: { LANG: "de_DE.utf8" }, locales: ["C", "de_DE.utf8", "en_US.utf8"] });
    await main(["up"], kept.deps);
    for (const tool of ["initdb", "pg_ctl"])
      expect(kept.envs[tool]).toEqual({ LC_ALL: "de_DE.utf8", LANG: "de_DE.utf8" });
  });

  it("a failed start's Error carries the server log's last FATAL line", async () => {
    const r = rig();
    const fatal = "2026-12-18 09:00:01.000 CET [42] FATAL:  postmaster became multithreaded during startup";
    const run = r.deps.run;
    r.deps.run = (cmd, args, childVars) => {
      if (!cmd.endsWith("pg_ctl")) return run(cmd, args, childVars);
      const log = args[args.indexOf("-l") + 1];
      writeFileSync(
        log,
        `LOG:  starting\n2026-12-18 09:00:00.000 CET [41] FATAL:  an older one\n${fatal}\nLOG:  exit\n`,
      );
      return { status: 1, out: "pg_ctl: could not start server\n" };
    };
    expect(await main(["up"], r.deps)).toBe(1);
    expect(r.err[0]).toContain(fatal);
    expect(r.err[0]).not.toContain("an older one");
  });

  it("drop, drop-db, list and orphans; drop-db leaves a database that isn't a test one", async () => {
    const r = rig({ up: true, dbs: ["risa_test_a", "risa_test_b", "risa_test_main", "risa"] });
    await main(["orphans", "a"], r.deps);
    expect(r.out).toEqual(["orphan=risa_test_b"]);
    expect(await main(["drop", "a"], r.deps)).toBe(0);
    expect(await main(["drop-db", "risa"], r.deps)).toBe(1);
    expect(r.err[0]).toMatch(/risa isn't a test database/);
    expect(await main(["drop-db", "risa_test_b"], r.deps)).toBe(0);
    r.out.length = 0;
    await main(["list"], r.deps);
    expect(r.out).toEqual(["risa_test_main"]);
    expect(r.server.dbs.has("risa")).toBe(true);
  });

  it("hub test databases: a gone process's is an orphan and dropped; a live one's is neither; the old form is left", async () => {
    const gone = "risa_hub_test_p111_0123456789ab";
    const live = "risa_hub_test_p222_0123456789ab";
    const old = "risa_hub_test_0123456789ab";
    const r = rig({ up: true, dbs: [gone, live, old], alivePids: [222] });
    await main(["orphans"], r.deps);
    expect(r.out).toEqual([`orphan=${gone}`]);
    expect(await main(["drop-db", gone], r.deps)).toBe(0);
    expect(r.server.dbs.has(gone)).toBe(false);
    expect(await main(["drop-db", live], r.deps)).toBe(1);
    expect(r.err[0]).toMatch(new RegExp(`${live}.*222`));
    expect(r.server.dbs.has(live)).toBe(true);
    expect(await main(["drop-db", old], r.deps)).toBe(1);
    expect(r.server.dbs.has(old)).toBe(true);
    r.out.length = 0;
    await main(["list"], r.deps);
    expect(r.out).toEqual([]);
    expect(hubDbPid(hubDbName(4242))).toBe(4242);
    expect(hubDbPid(`${gone}x`)).toBeNull();
  });

  it("down stops a running server and does nothing to a stopped one", async () => {
    const r = rig();
    await main(["up"], r.deps);
    expect(await main(["down"], r.deps)).toBe(0);
    expect(r.server.up).toBe(false);
    expect(await main(["down"], r.deps)).toBe(0);
    expect(r.calls.filter((c) => c === "pg_ctl stop")).toHaveLength(1);
  });
});

describe("localTestPgUrl, for the Vitest global setup", () => {
  it("is this worktree's database, made on first use, when the server answers", async () => {
    const r = rig({ up: true });
    const url = await localTestPgUrl({ env: r.deps.env, root: "/r/.loops/slice-9", client: r.deps.client });
    expect(url).toBe("postgres://risa_test@127.0.0.1:5999/risa_test_slice_9");
    expect([...r.server.dbs]).toEqual(["risa_test_slice_9"]);
  });

  it("is null when the server doesn't answer or RISA_TEST_PG_URL is already set, even empty", async () => {
    const r = rig();
    expect(await localTestPgUrl({ env: r.deps.env, root: "/r", client: r.deps.client })).toBeNull();
    const up = rig({ up: true });
    const env = { ...up.deps.env, RISA_TEST_PG_URL: "" };
    expect(await localTestPgUrl({ env, root: "/r", client: up.deps.client })).toBeNull();
    expect(up.server.dbs.size).toBe(0);
  });
});

describe("localTestPgUrl on a server that runs and doesn't answer (RISA-5886)", () => {
  it("a query is given up when the server took the connection and then says nothing", async () => {
    // To the client's first words: signed in, and ready for a query. Then nothing.
    const ready = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0, 0x5a, 0, 0, 0, 5, 0x49]);
    // A session attribute asked for would have the client probe the server first.
    vi.stubEnv("PGTARGETSESSIONATTRS", "");
    onTestFinished(() => void vi.unstubAllEnvs());
    const QUERY = "select 'crumbs'";
    /** The client's one connection: ASKED settles once QUERY came in on it, CLOSED its errors once it is over. */
    const line = {
      asked: /** @type {PromiseWithResolvers<void>} */ (Promise.withResolvers()),
      closed: /** @type {PromiseWithResolvers<Error[]>} */ (Promise.withResolvers()),
    };
    const mute = createServer((socket) => {
      /** @type {Error[]} */
      const errors = [];
      let said = "";
      onTestFinished(() => void socket.destroy());
      socket.on("error", (e) => errors.push(e));
      socket.on("close", () => {
        line.asked.reject(new Error(`the connection ended unasked: ${errors.join() || "no error"}`));
        line.closed.resolve(errors);
      });
      socket.once("data", () => socket.write(ready));
      socket.on("data", (bytes) => {
        said += bytes;
        if (said.includes(QUERY)) line.asked.resolve();
      });
    });
    await new Promise((done) => mute.listen(0, "127.0.0.1", () => done(null)));
    onTestFinished(() => void mute.close());
    const { port } = /** @type {import("node:net").AddressInfo} */ (mute.address());
    // Without SSL whatever PGSSLMODE says: a client asking for it first would use up READY (RISA-5951).
    const c = await pgClient(`postgres://u@127.0.0.1:${port}/none?sslmode=disable`, 60, 0.3);
    onTestFinished(() => c.end().then(() => {}));
    const givenUp = () => expect(c.query(QUERY)).rejects.toMatchObject({ code: "QUERY_TIMEOUT" });
    // On a busy machine the first may be given up while still connecting; the second starts on a server that has been asked.
    await Promise.all([line.asked.promise, givenUp()]);
    await givenUp();
    await c.end();
    expect(await line.closed.promise).toEqual([]);
  });

  const urlOf = (/** @type {ReturnType<typeof rig>} */ r) =>
    localTestPgUrl({
      env: r.deps.env,
      root: "/r/.loops/slice-9",
      client: r.deps.client,
      alive: r.deps.alive,
    });

  it("asks again, and stops the run when it never answers", async () => {
    const late = rig({ up: true, slow: 2, alivePids: [4242] });
    postmasterAt(late);
    expect(await urlOf(late)).toContain("risa_test_slice_9");
    const never = rig({ up: true, slow: 99, alivePids: [4242] });
    postmasterAt(never);
    await expect(urlOf(never)).rejects.toThrow(/runs but didn't answer.*RISA_TEST_PG_URL=/);
  });

  it("is null when what answers late is no server of ours", async () => {
    expect(await urlOf(rig({ up: true, slow: 99 }))).toBeNull();
  });
});

describe("risa.json's testDb value", () => {
  const OLD = "loops/test-db.mjs";
  const NEW = "loops/test-support/test-db.mjs";
  const { hooks } = JSON.parse(readFileSync(new URL("../../risa.json", import.meta.url), "utf8"));

  /** Runs the value, as stackHook does, where only `path` holds a stub script. */
  const runWith = (/** @type {string} */ path) => {
    const dir = testTempDir("test-db-value-");
    mkdirSync(join(dir, "loops", "test-support"), { recursive: true });
    writeFileSync(join(dir, path), `console.log("${path}", process.argv.slice(2).join("|"));`);
    const script = `set -euo pipefail\n${hooks.testDb} "$@"`;
    return runGroup("bash", ["-c", script, "testDb", "use", "a b"], { cwd: dir, encoding: "utf8" });
  };

  it("runs the script in test-support with its arguments", () => {
    const r = runWith(NEW);
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe(`${NEW} use|a b\n`);
  });

  it("doesn't run a script left at the old path", () => {
    const r = runWith(OLD);
    expect(r.status).not.toBe(0);
    expect(r.stdout).toBe("");
  });
});
