import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { toRows } from "../test-support/backlog-text.ts";
import { storeFor } from "../store/private-store-write.ts";
import { readBacklogOf } from "../test-support/dispatch-calls.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { hubCall } from "../store/hub.ts";
import { stubBacklogRead } from "../test-support/backlog-read-stub.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { leadDoor, leadsHere, ledBy } from "../test-support/test-lead.ts";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { pidAlive } from "./dispatch-tick.ts";
import { digestBuilds, digestOf, digestStep } from "../fleet/fleet-digest.ts";
import { applyRanks } from "../scheduling/rank-overlay.ts";
import {
  T0,
  calls,
  dstate,
  env as fixtureEnv,
  loops,
  main,
  ok,
  root,
  scripts,
  setClock,
  setRows,
  useDispatchRepo,
} from "./dispatch-fixture.mjs";

useDispatchRepo();

/** Run SCRIPT under sh in a group of its own, its "$1" a file; resolves to the pid it writes there. */
async function pidFrom(script) {
  const file = join(testTempDir("dispatch-tick-"), "pid");
  spawnGroup("sh", ["-c", script, "sh", file], { stdio: "ignore", limit: 60 });
  for (const end = Date.now() + 10_000; Date.now() < end;) {
    const pid = existsSync(file) ? Number(readFileSync(file, "utf8").trim()) : 0;
    if (pid) return pid;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("no pid");
}

const stat = (pid) =>
  runGroup("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8", limit: 10 }).stdout.trim();

describe("pidAlive", () => {
  it("reads a live pid alive and a zombie gone", async () => {
    const live = await pidFrom('echo $$ > "$1"; exec sleep 60');
    expect(pidAlive(live)).toBe(true);
    // The exec'd sleep never reaps its finished child: a zombie kill(pid, 0) still finds.
    const zombie = await pidFrom('sleep 0 & echo $! > "$1"; exec sleep 60');
    for (const end = Date.now() + 10_000; !stat(zombie).startsWith("Z") && Date.now() < end;)
      await new Promise((r) => setTimeout(r, 20));
    expect(pidAlive(zombie)).toBe(false);
  });

  it("reads a pid reaped between kill 0 and ps as gone (RISA-3715)", async () => {
    // sh waits on the sleep, so it reaps it once killed; the fake ps kills it, waits
    // for the reap, then finds no process (exit 1, empty), as a real ps racing a reap.
    const pid = await pidFrom('sleep 60 & echo $! > "$1"; wait');
    const bin = testTempDir("dispatch-tick-ps-");
    writeFileSync(
      join(bin, "ps"),
      '#!/bin/sh\nfor a; do p=$a; done\nkill -9 "$p"\nn=0\nwhile kill -0 "$p" 2>/dev/null && [ $n -lt 200 ]; do sleep 0.05; n=$((n+1)); done\nexit 1\n',
    );
    chmodSync(join(bin, "ps"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    onTestFinished(() => {
      process.env.PATH = path;
    });
    expect(pidAlive(pid)).toBe(false);
  });
});

/** A `node` first on the tick's PATH until the test ends: each child it starts as `node <file>` is a line. */
function logNodeChildren() {
  const node = join(root, "bin", "node");
  writeFileSync(
    node,
    `#!/bin/sh\nprintf '%s\\n' "$1" >> "$STUB_STATE/node.calls"\nexec "${process.execPath}" "$@"\n`,
  );
  chmodSync(node, 0o755);
  onTestFinished(() => rmSync(node, { force: true }));
}

describe("a tick's node children (RISA-3725)", () => {
  it("reads the real PRD list in its own process, with no backlog.mjs child (RISA-4473)", () => {
    logNodeChildren();
    // The real read over its stand-in, on a registry of its own.
    onTestFinished(() => {
      stubBacklogRead(main);
      rmSync(join(main, "plans"), { recursive: true, force: true });
    });
    copyBacklog(main, { cli: false });
    mkdirSync(join(main, "plans"));
    writeFileSync(
      join(main, "plans/backlog.md"),
      "# Backlog\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n" +
        "| `jam` | — | — | — | to write |\n\n## Items\n\n### B-1 · feature · Plum jam\n\n- status: triaged\n- prd: jam\n",
    );
    const out = ok(["--once"]);
    expect(out).not.toContain("couldn't gather");
    expect(calls("new")).toEqual(["plan jam"]);
    expect(calls("node").filter((f) => f.endsWith("/backlog-front.ts"))).toEqual([]);
  });

  it("with a hotfix's claim pending, reads the backlog once in its own process and starts at most two", () => {
    logNodeChildren();
    // The urgent item in progress, its claiming hotfix gone: a stranded claim the tick reopens,
    // which it knows only from the item's notes.
    const items = join(root, "items-claim.json");
    writeFileSync(
      items,
      JSON.stringify([
        {
          id: "RISA-5",
          type: "bug",
          status: "in-progress",
          prd: "fixes-urgent",
          notes: "- Hotfix hotfix-urgent-5 opened by the coordinator",
        },
      ]),
    );
    setRows([{ topic: "fixes-urgent", state: "idle", flags: ["standing"] }]);
    const out = ok(["--once"], { STUB_ITEMS: items });
    expect(out).toContain("hotfix-urgent-5 for RISA-5");
    const children = calls("node").filter((f) => !f.endsWith("/dispatch.mjs"));
    // Before: prd list, the urgent list, a show for the claim's notes, unblock, the job tick
    // and the hotfix's open (6); now the open, the backlog read in the tick's process (RISA-4473).
    expect(children.length).toBeLessThanOrEqual(2);
    expect(children.filter((f) => f.endsWith("/backlog-front.ts"))).toEqual([]);
    expect(calls("backlog-reads")).toEqual(["fetch"]);
  });
});

describe("a config change between two ticks (RISA-4578)", () => {
  it("each read in one process takes its own config's id prefix and PRDs heading", () => {
    const repo = testTempDir("dispatch-tick-config-");
    runGroup("git", ["init", "-q", repo], { limit: 10 });
    mkdirSync(join(repo, "plans"));
    const own = JSON.parse(readFileSync(new URL("../fixture-project/risa.json", import.meta.url), "utf8"));
    const { RISA_CONFIG } = process.env;
    process.env.RISA_CONFIG = join(repo, "risa.json");
    onTestFinished(() => {
      if (RISA_CONFIG === undefined) delete process.env.RISA_CONFIG;
      else process.env.RISA_CONFIG = RISA_CONFIG;
    });
    /** The read with the config's prefix and heading set, the backlog written in their form. */
    const read = (idPrefix, prdsHeading, topic) => {
      const backlog = { ...own.backlog, idPrefix, prdsHeading };
      const paths = { ...own.paths, backlog: "plans/backlog.md" };
      writeFileSync(join(repo, "risa.json"), JSON.stringify({ ...own, backlog, paths }));
      writeFileSync(
        join(repo, "plans/backlog.md"),
        `# Backlog\n\n${prdsHeading}\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n` +
          `| \`${topic}\` | — | — | — | to write |\n\n## Items\n\n### ${idPrefix}-7 · bug · Plum jam\n\n- status: triaged\n- prd: ${topic}\n`,
      );
      const { rows, items } = readBacklogOf(repo);
      return { rows: rows.map((r) => [r.topic, r.waitingIds]), items: items.map((i) => i.id) };
    };
    expect(read("PLUM", "## PRDs", "jam")).toEqual({ rows: [["jam", ["PLUM-7"]]], items: ["PLUM-7"] });
    expect(read("PEAR", "## Topics", "tart")).toEqual({ rows: [["tart", ["PEAR-7"]]], items: ["PEAR-7"] });
  });
});

describe("the read of a backlog on the hub (RISA-4562)", () => {
  /** The repo: its trunk pushed, its backlog moved to the hub, the environment naming both. */
  let repo;
  /** Each child the read starts, as its arguments in one line. */
  let children;

  beforeEach(() => {
    const base = testTempDir("dispatch-tick-hub-");
    repo = join(base, "repo");
    const store = join(base, "store.git");
    const git = (...args) => {
      const r = runGroup("git", args, { encoding: "utf8", limit: 30 });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout.trim();
    };
    git("init", "-q", "--bare", store);
    git("init", "-q", "--bare", join(base, "origin.git"));
    git("init", "-q", "-b", "main", repo);
    const own = JSON.parse(readFileSync(new URL("../fixture-project/risa.json", import.meta.url), "utf8"));
    const branches = { ...own.branches, trunk: "main", protected: ["staging"] };
    const inbox = { repo: store, planning: true };
    writeFileSync(join(repo, "risa.json"), JSON.stringify({ ...own, name: "sample", branches, inbox }));
    const who = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
    git("-C", repo, ...who, "commit", "-q", "--allow-empty", "-m", "init");
    git("-C", repo, "remote", "add", "origin", join(base, "origin.git"));
    git("-C", repo, "push", "-q", "origin", "main");

    const saved = { ...process.env };
    const cp = createRequire(import.meta.url)("node:child_process");
    const real = cp.execFileSync;
    onTestFinished(() => {
      cp.execFileSync = real;
      syncBuiltinESMExports();
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    });
    Object.assign(process.env, {
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.com",
      RISA_CONFIG: join(repo, "risa.json"),
      RISA_INBOX_STORE: join(base, "clones"),
      RISA_MACHINE_CONFIG: join(base, "machine.json"),
    });
    const files = { "sample/backlog-on-hub.json": '{ "v": 1 }\n' };
    storeFor(store).writeFiles(Object.keys(files), () => files, "seed", { log: () => {} });
    children = [];
    cp.execFileSync = (file, args, opts) => {
      children.push([file, ...(args ?? [])].join(" "));
      return real(file, args, opts);
    };
    syncBuiltinESMExports();
  });

  it(
    "starts no hub-ops child, fetches the store once and lists a pushed trunk's commits once",
    async () => {
      const { url, drop } = await freshHub(testTempDir("dispatch-tick-hub-db-"));
      onTestFinished(drop);
      const sha = runGroup("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8", limit: 10 });
      const backlog =
        "# Backlog\n\n## PRDs\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n" +
        "| `jam` | — | — | — | to write |\n\n## Items\n\n### B-1 · feature · Plum jam\n\n- status: triaged\n- prd: jam\n- owner:\n- commit:\n\n" +
        `### B-2 · bug · Lid sticks\n\n- status: landed\n- prd: jam\n- owner:\n- commit: ${sha.stdout.trim().slice(0, 12)}\n`;
      const db = await connect(url);
      try {
        await OPS["backlog.import"](db, { project: "sample", ...toRows({ backlog, archive: null }) });
        await OPS["backlog.confirm"](db, { project: "sample" });
      } finally {
        await db.end();
      }
      process.env.RISA_HUB_URL = url;
      children.length = 0;
      const { rows, items } = readBacklogOf(repo, { fetch: true });
      expect(rows.map((r) => [r.topic, r.waitingIds])).toEqual([["jam", ["B-1"]]]);
      // B-2 is live: its commit is on origin's main, read from the trunk's own list.
      expect(items.map((i) => i.id)).toEqual(["B-1"]);
      const count = (what) => children.filter((c) => c.includes(what)).length;
      expect({ hub: count("hub-ops.ts"), fetch: count(" fetch "), main: count("main --") }).toEqual({
        hub: 0,
        fetch: 1,
        main: 1,
      });
    },
    scaledWait(60_000),
  );

  it(
    "a down hub throws HubDown with the line a hub-ops child's failure gives",
    () => {
      process.env.RISA_HUB_URL = "postgres://fleet:none@127.0.0.1:9/fleet";
      let child;
      try {
        hubCall("backlog.read", { project: "sample", archived: true });
      } catch (e) {
        child = e;
      }
      expect(child?.name).toBe("HubDown");
      expect(() => readBacklogOf(repo, { fetch: true })).toThrow(
        expect.objectContaining({
          name: "HubDown",
          backlog: true,
          message: `backlog: the hub is down (${child.message}); nothing was read or written`,
        }),
      );
    },
    scaledWait(60_000),
  );
});

describe("the digest's backlog read (RISA-3734)", () => {
  /** @type {any[]} */ let digests;
  /** The project's ranks the tick's overlay reads (null: none). */
  /** @type {any} */ let ranks;
  /** This machine leads, or with AWAY another does; the fleet's digest step the real one, its store a recorder. */
  const homeOf = (away = false) =>
    leadDoor(
      {
        INBOX_LEAD: "inbox",
        targetOf: () => ({ project: "fictional", store: {} }),
        inboxKeeper: () => null,
      },
      { fictional: away ? ledBy("mac-b") : leadsHere },
      "mac-a",
    );
  const fleet = {
    targetOf: () => ({
      project: "fictional",
      store: { write: (_file, edit) => (digests.push(JSON.parse(edit(null))), "c0ffee") },
    }),
    charterOf: () => null,
    ranksNow: () => ranks,
    applyRanks,
    digestOf,
    digestStep,
    digestBuilds,
  };
  /** One in-process tick at SECS past T0; the backlog reads it made, as their options. */
  const reads = async (secs, { away = false } = {}) => {
    const log = join(root, "state", "backlog-reads.calls");
    rmSync(log, { force: true });
    setClock(T0 + secs);
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    tick(pathsOf(main, process.env), { env: process.env, say: () => {}, home: homeOf(away), fleet });
    return calls("backlog-reads");
  };

  beforeEach(() => {
    digests = [];
    ranks = null;
    const saved = { ...process.env };
    const cwd = process.cwd();
    const bin = testTempDir("dispatch-tick-items-");
    const items = join(bin, "items.json");
    writeFileSync(
      items,
      JSON.stringify([
        { id: "B-5", type: "task", status: "triaged", prd: "a", title: "Open" },
        { id: "B-6", type: "task", status: "live", prd: "a", title: "Live" },
        { id: "B-9", type: "task", status: "landed", prd: "a", title: "Gone", archived: true },
      ]),
    );
    Object.assign(process.env, fixtureEnv, { STUB_ITEMS: items });
    process.chdir(main);
    setRows([{ topic: "a", state: "hold", flags: ["hold"] }]);
    onTestFinished(() => {
      process.chdir(cwd);
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    });
  });

  it("a tick that builds the digest reads the backlog once, its items and archived highest id in it", async () => {
    expect(await reads(0)).toEqual(["fetch digest"]);
    expect(digests).toHaveLength(1);
    expect(digests[0].items).toMatchObject({ max: 9, counts: { triaged: 1 } });
    expect(digests[0].items.list).toEqual([
      { id: "B-5", type: "task", status: "triaged", topic: "a", title: "Open" },
    ]);
  });

  it("a tick that builds none, inside the minute or not on the lead, reads no archived item", async () => {
    await reads(0);
    expect(await reads(30)).toEqual(["fetch"]);
    await reads(60, { away: true });
    expect(dstate().lead).toMatchObject({ holds: false });
    expect(await reads(240, { away: true })).toEqual(["fetch"]);
    // The lead again: this tick's read was the plain one, and the digest still has its items.
    expect(await reads(600)).toEqual(["fetch", "digest"]);
    expect(digests.at(-1).items.max).toBe(9);
  });

  // RISA-2040: the digest's cap is the one the pick used, a rank's lanes lowering the stored one.
  it.each([
    [null, 4],
    [5, 4],
    [3, 3],
  ])("a project rank of %s lanes over a stored cap of 4 writes a digest capped at %s", async (lanes, cap) => {
    writeFileSync(join(loops, ".prd-cap"), "4\n");
    if (lanes !== null)
      ranks = {
        v: 1,
        seq: 1,
        ranks: [{ id: "r1", project: "fictional", topic: null, lanes, source: "user", why: "fewer lanes" }],
      };
    await reads(0);
    expect(digests).toHaveLength(1);
    expect(digests[0].dispatcher.cap).toBe(cap);
    expect(digests[0].lanes.cap).toBe(cap);
  });
});

describe("a tick's shared git reads (RISA-4427)", () => {
  it("each tick lists the branches and reads the common dir once, and the next tick reads them again", async () => {
    const saved = { ...process.env };
    const cwd = process.cwd();
    onTestFinished(() => {
      process.chdir(cwd);
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    });
    // A `git` first on PATH that logs each call's arguments, then runs the real one.
    const bin = testTempDir("dispatch-tick-git-");
    const real = runGroup("sh", ["-c", "command -v git"], { encoding: "utf8", limit: 10 }).stdout.trim();
    writeFileSync(join(bin, "git"), `#!/bin/sh\necho "$*" >> "$STUB_STATE/git.calls"\nexec "${real}" "$@"\n`);
    chmodSync(join(bin, "git"), 0o755);
    Object.assign(process.env, fixtureEnv, { PATH: `${bin}:${fixtureEnv.PATH}` });
    process.chdir(main);
    // An idle planned row: the finish reads its landing (landedTopics, then landedWithCode).
    setRows([{ topic: "a", state: "idle", flags: [] }]);
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    const reads = (secs) => {
      rmSync(join(root, "state", "git.calls"), { force: true });
      setClock(T0 + secs);
      tick(pathsOf(main, process.env), { env: process.env, say: () => {} });
      const lines = calls("git");
      return {
        branches: lines.filter((l) => l.includes("for-each-ref") && l.includes("refs/heads")).length,
        common: lines.filter((l) => l.includes("--git-common-dir")).length,
      };
    };
    expect(reads(0)).toEqual({ branches: 1, common: 1 });
    expect(reads(60)).toEqual({ branches: 1, common: 1 });
  });
});
