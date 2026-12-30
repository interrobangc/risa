import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { machineName } from "../config/machine-name.ts";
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
import { zombie } from "../test-support/zombie.ts";
import { pidAlive, startOf, stopPid } from "./dispatch-tick.ts";
import { digestBuilds, digestOf, digestStep } from "../fleet/fleet-digest.ts";
import { applyRanks } from "../scheduling/rank-overlay.ts";
import {
  CLAUDE,
  T0,
  HERE,
  calls,
  dstate,
  env as fixtureEnv,
  loops,
  main,
  ok,
  root,
  scripts,
  sessions,
  setClock,
  setRows,
  useDispatchRepo,
} from "./dispatch-fixture.mjs";

useDispatchRepo();

/** Node's own loader, as the fixture's ok(): Vitest's would transform the copy's six hundred modules first. */
const load = createRequire(import.meta.url);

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

describe("pidAlive", () => {
  it("reads a live pid alive and a zombie gone", async () => {
    const live = await pidFrom('echo $$ > "$1"; exec sleep 60');
    expect(pidAlive(live)).toBe(true);
    const ended = await zombie();
    expect(() => process.kill(ended, 0)).not.toThrow(); // kill(pid, 0) still finds it
    expect(pidAlive(ended)).toBe(false);
  });

  it("reads a pid reaped between kill 0 and ps as gone (RISA-3715)", () => {
    // A stand-in ps and kill: a real reap could outlast pidAlive's own 2 s for ps on a loaded machine (RISA-6016).
    const cp = createRequire(import.meta.url)("node:child_process");
    const real = cp.spawnSync;
    onTestFinished(() => {
      cp.spawnSync = real;
      syncBuiltinESMExports();
      vi.restoreAllMocks();
    });
    const pid = 900000001; // past every system's highest
    let reaped = false;
    /** @type {string[]} */ const asked = [];
    vi.spyOn(process, "kill").mockImplementation((to, signal) => {
      asked.push(`kill ${signal} ${to}`);
      if (reaped) throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
      return true;
    });
    // The zombie goes as ps looks, which finds no process: exit 1, nothing printed.
    cp.spawnSync = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
      asked.push(`${cmd} ${args.find((a) => a === String(pid))}`);
      reaped = true;
      return { status: 1, stdout: "", stderr: "" };
    };
    syncBuiltinESMExports();
    expect(pidAlive(pid)).toBe(false);
    expect(asked).toEqual([`kill 0 ${pid}`, `ps ${pid}`, `kill 0 ${pid}`]);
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

describe("stopPid", () => {
  it("never kills one that started again under its pid as it was told to stop (RISA-5585)", async () => {
    const state = join(testTempDir("stop-pid"), "state.json");
    const code = `const { renameSync, writeFileSync } = require("node:fs");
const start = (at) => {
  writeFileSync(process.argv[1] + ".new", JSON.stringify({ started: { pid: process.pid, at } }));
  renameSync(process.argv[1] + ".new", process.argv[1]);
};
start("2026-01-05T08:00:00Z");
let told = 0;
process.on("SIGTERM", () => {
  writeFileSync(process.argv[1] + ".told", String(++told));
  if (told === 1) start("2026-01-05T09:00:00Z");
});
setInterval(() => {}, 1000);
console.log("up");`;
    const child = spawnGroup("node", ["-e", code, state], { stdio: ["ignore", "pipe", "ignore"] });
    await new Promise((up) => child.stdout.once("data", up));
    const pid = Number(child.pid);
    const seen = startOf(JSON.parse(readFileSync(state, "utf8")));
    const grace = { state, seen, graceMs: scaledWait(5000) };
    expect(await stopPid(pid, grace)).toBe(true);
    expect(pidAlive(pid)).toBe(true);
    // One that did so between the look that found it stuck and the stop is sent nothing.
    const again = readFileSync(state, "utf8");
    writeFileSync(state, again.replace("09:00:00", "09:00:01"));
    expect(await stopPid(pid, { ...grace, seen: startOf(JSON.parse(again)) })).toBe(true);
    expect(JSON.parse(readFileSync(state, "utf8")).started.at).toContain("09:00:01");
    // Nor where the state can't be read now: whose start stands can't be told.
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    writeFileSync(state, "{");
    expect(await stopPid(pid, { ...grace, graceMs: 200 })).toBe(false);
    said.mockRestore();
    expect(pidAlive(pid)).toBe(true);
    expect(readFileSync(`${state}.told`, "utf8")).toBe("1");
    // One that stays as it was is killed after the grace.
    expect(await stopPid(pid, { graceMs: 200 })).toBe(true);
    expect(pidAlive(pid)).toBe(false);
  });
});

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
    // The urgent item in progress, its claiming hotfix gone: a stranded claim the tick starts the topic for,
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
          notes: `- Hotfix hotfix-urgent-5 opened by the coordinator on ${machineName()}`,
        },
      ]),
    );
    setRows([{ topic: "fixes-urgent", state: "idle", flags: ["standing"] }]);
    const out = ok(["--once"], { STUB_ITEMS: items });
    expect(out).toContain("start fixes-urgent");
    expect(calls("new")).toEqual(["prd fixes-urgent"]);
    const children = calls("node").filter((f) => !f.endsWith("/dispatch.mjs"));
    // Before: prd list, the urgent list, a show for the claim's notes, unblock, the job tick
    // and the hotfix's open (6); now the open, the backlog read in the tick's process (RISA-4473).
    expect(children.length).toBeLessThanOrEqual(2);
    expect(children.filter((f) => f.endsWith("/backlog-front.ts"))).toEqual([]);
    expect(calls("backlog-reads")).toEqual(["fetch"]);
  });
});

describe("a tick's read of Claude's sessions (RISA-5272)", () => {
  /** A process that reads as the fixture's claude, for the supersession to end; its pid. */
  const earlier = async () => {
    const file = join(testTempDir("dispatch-tick-claude-"), CLAUDE);
    writeFileSync(file, "setInterval(() => {}, 1000);\n");
    return pidFrom(`echo $$ > "$1"; exec "${process.execPath}" "${file}"`);
  };

  it("one read serves until an act that may start or end a session, each through its real door", async () => {
    const pid = await earlier();
    mkdirSync(sessions, { recursive: true });
    // Run in a node of its own: the adapter is loaded by require(), whose modules the test runner keeps apart.
    const script = join(testTempDir("dispatch-tick-acts-"), "acts.mjs");
    const at = (f) => JSON.stringify(scripts(f));
    writeFileSync(
      script,
      `import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const { bgCalls } = await import(${JSON.stringify(join(HERE, "../test-support/bg-claude-stub.ts"))});
const { withTickMemo } = await import(${at("shared/tick-memo.ts")});
const { processTable } = await import(${at("shared/processes.ts")});
const { liveState } = await import(${at("sessions/liveness.ts")});
const { pathsOf } = await import(${at("dispatch/state.ts")});
const { run } = await import(${at("dispatch/run.ts")});
const { startDoor } = await import(${at("dispatch/start-door.ts")});
const main = ${JSON.stringify(main)}, bin = ${JSON.stringify(join(root, "bin"))};
const p = pathsOf(main, process.env), started = new Date().toISOString();
const processes = Object.assign(() => processTable(), { stale() {} });
const facts = { p, env: process.env, g: { processes, facts: { now: Date.now() } }, tell: {}, handed: {} };
const door = startDoor(facts, null);
writeFileSync(join(bin, "claude-bg.row.json"),
  JSON.stringify({ pid: process.pid, id: "d4c3b2a1", kind: "background", sessionId: "d4c3b2a1-0000", name: "prd-a" }));
writeFileSync(join(p.sessions, "prd-b.json"),
  JSON.stringify({ pid: ${pid}, started, kind: "prd", topic: "b", managed: true, dir: join(p.loops, "b") }));
const record = { name: "prd-a", pid: process.pid, started, headless: "true", bgId: "d4c3b2a1", sessionId: "d4c3b2a1-0000" };
const asked = () => bgCalls(bin).filter((c) => c.args[0] === "agents").length;
/** How many reads of the sessions the next record's state makes, after ACT. */
const after = (act) => {
  const did = act();
  const before = asked();
  if (liveState(record).state !== "live") throw new Error("the stand-in reads as gone");
  return { reads: asked() - before, did };
};
mkdirSync(join(p.loops, "plan-c"), { recursive: true });
const plan = { kind: "plan", topic: "c", dir: join(p.loops, "plan-c") };
const said = [];
const got = withTickMemo(() => {
  liveState(record);
  return {
    nothing: after(() => {}),
    git: after(() => run("git", ["--version"]).ok),
    dryRun: after(() => run("node", ["-e", "", "--", "--dry-run"]).ok),
    start: after(() => door.launch(plan, undefined, null).ok),
    reopen: after(() => door.reopen("prd-a").ok),
    rotation: after(() => door.rotate({ topic: "a", reason: "r" })),
    detached: after(() => door.rotateInto({ session: "prd-a", pid: process.pid, reason: "r", brief: "" })),
    supersession: after(() => (door.supersede("prd-b", (l) => said.push(l)), said.join())),
  };
});
console.log(JSON.stringify(got));
`,
    );
    onTestFinished(() => rmSync(join(loops, "plan-c"), { recursive: true, force: true }));
    for (const f of ["rotate.sh", "rotate-into.sh"]) {
      const file = scripts(`sessions/${f}`);
      const real = existsSync(file) ? readFileSync(file) : null;
      writeFileSync(file, "exit 0\n");
      onTestFinished(() => (real ? writeFileSync(file, real) : rmSync(file)));
    }
    const r = runGroup(process.execPath, [script], {
      cwd: main,
      env: fixtureEnv,
      encoding: "utf8",
      limit: 60,
    });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim().split("\n").pop())).toEqual({
      nothing: { reads: 0 },
      git: { reads: 0, did: true },
      dryRun: { reads: 0, did: true },
      start: { reads: 1, did: true },
      reopen: { reads: 1, did: true },
      rotation: { reads: 1, did: null },
      detached: { reads: 1, did: null },
      supersession: { reads: 1, did: expect.stringContaining(`pid ${pid}, TERM`) },
    });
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
  /** This machine leads, or with AWAY another does; the fleet's digest step the real one, its hub a recorder. */
  const leadIs = (away = false) =>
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
      store: {},
    }),
    charterOf: () => null,
    ranksNow: () => ranks,
    applyRanks,
    digestOf,
    digestStep: (o) => digestStep({ ...o, hub: (_op, { record }) => void digests.push(record) }),
    digestBuilds,
  };
  /** One in-process tick at SECS past T0; the backlog reads it made, as their options. */
  const reads = async (secs, { away = false } = {}) => {
    const log = join(root, "state", "backlog-reads.calls");
    rmSync(log, { force: true });
    setClock(T0 + secs);
    const { pathsOf, tick } = load(scripts("dispatch.mjs"));
    tick(pathsOf(main, process.env), { env: process.env, say: () => {}, home: leadIs(away), fleet });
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
    const { pathsOf, tick } = load(scripts("dispatch.mjs"));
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
