// The state tender's front (commands/state-tender.ts) as its process: `run` publishes a fictional
// machine's facts to a test hub with the real scanners until it is stopped, `facts` prints the same kinds
// once, and any other word is refused.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { lockHolder } from "../shared/pid-lock.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { dispatcherLaunch, seatScan } from "./seat-scan.ts";
import { tellStuck } from "./stuck-turns.ts";

const FRONT = join(import.meta.dirname, "state-tender.ts");

/** A home, a repo with a live session, its transcript and a job, and the machine config naming the repo. */
function world() {
  const home = testTempDir("tender-front-");
  const repo = join(home, "bakery");
  const put = (/** @type {string} */ file, /** @type {unknown} */ v) => {
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, JSON.stringify(v));
  };
  const loops = join(repo, ".loops");
  put(join(loops, ".sessions", "oven.json"), {
    pid: process.pid,
    kind: "loop",
    started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
    command: "a whole prompt",
  });
  put(join(loops, ".jobs", "j1.json"), { id: "j1", state: "done", started: "2026-12-01T08:00:00.000Z" });
  const config = join(home, "machine.json");
  put(config, {
    repos: [{ path: repo }],
    accounts: [
      { name: "pastry", dir: "~/.claude" },
      { name: "larder", dir: "~/.claude-larder" },
    ],
  });
  // Tried just now: the test hub is on this machine, whose tender would start the real nightly dump.
  put(join(home, ".risa", "hub-dumps", "state.json"), { try: { at: new Date().toISOString(), pid: 0 } });
  const env = childEnv({
    HOME: home,
    RISA_MACHINE_CONFIG: config,
    RISA_MACHINE_NAME: "galley",
    RISA_CLAUDE_BIN: "no-such-claude-for-the-test",
  });
  return { home, env };
}

const KINDS = ["account", "activity", "dispatcher", "job", "presence", "session-record", "tender"];
const kindsOf = (/** @type {{ kind: string }[]} */ facts) => [...new Set(facts.map((f) => f.kind))].sort();

it("`facts` prints this machine's facts once, as JSON, and needs no hub", () => {
  const { env } = world();
  const r = runGroup(process.execPath, [FRONT, "facts"], { env, encoding: "utf8", limit: 60 });
  expect(r.stderr).toBe("");
  const facts = JSON.parse(String(r.stdout));
  expect(kindsOf(facts)).toEqual(KINDS);
  const record = facts.find((/** @type {any} */ f) => f.kind === "session-record");
  expect(record.key).toBe("bakery/oven");
  expect(record.fact).not.toHaveProperty("command");
});

it("`facts` says a machine config that doesn't load, and gives the tender's fact without it", () => {
  const { home, env } = world();
  writeFileSync(join(home, "machine.json"), "{ torn");
  const r = runGroup(process.execPath, [FRONT, "facts"], { env, encoding: "utf8", limit: 60 });
  expect(String(r.stderr)).toContain("machine config not read");
  expect(kindsOf(JSON.parse(String(r.stdout)))).toContain("tender");
});

it("`facts` that can't scan says why on its last line, exit 1, and prints none", () => {
  const { env } = world();
  // No `ps` on the PATH: the process table can't be read.
  const r = runGroup("/usr/bin/env", ["PATH=/nowhere", process.execPath, FRONT, "facts"], {
    env,
    encoding: "utf8",
    limit: 60,
  });
  expect([r.status, String(r.stdout)]).toEqual([1, ""]);
  expect(String(r.stderr).trim().split("\n").at(-1)).toMatch(/^state-tender: .*ENOENT/);
});

it(
  "`run` publishes the same kinds to the hub, and leaves no lock when stopped",
  async () => {
    const { home, env } = world();
    const { url, drop } = await freshHub(testTempDir("tender-front-hub-"));
    const db = await connect(url);
    onTestFinished(async () => {
      await db.end();
      await drop();
    });
    const child = spawnGroup(process.execPath, [FRONT, "run"], {
      env: { ...env, RISA_HUB_URL: url },
      stdio: ["ignore", "ignore", "inherit"],
    });
    let ended = false;
    const gone = new Promise((r) => child.on("exit", (code) => ((ended = true), r(code))));
    /** @type {any[]} */
    let rows = [];
    const until = Date.now() + scaledWait(20_000);
    while (!rows.length && !ended && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 100));
      ({ rows } = await OPS["facts.list"](db, { machine: "galley" }));
    }
    expect(kindsOf(rows)).toEqual(KINDS);
    const lock = join(home, ".risa", "state-tender.lock");
    process.kill(/** @type {{ pid: number }} */ (lockHolder(lock)).pid, "SIGTERM");
    expect(await gone).toBe(0);
    expect(existsSync(lock)).toBe(false);
  },
  scaledWait(40_000),
);

it("refuses any other word with the usage, exit 2", () => {
  const { env } = world();
  const r = runGroup(process.execPath, [FRONT, "tend"], { env, encoding: "utf8", limit: 60 });
  expect(r.status).toBe(2);
  expect(String(r.stderr)).toMatch(/^usage: .*state-tender\.ts run\|facts/);
});

it("turns that stay off the hub are one report a day from each machine in their project", async () => {
  const { home, env } = world();
  const repo = join(home, "bakery");
  const { inbox: _, ...config } = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(repo, "risa.json"), JSON.stringify({ ...config, name: "bakery" }));
  const what = {
    project: "bakery",
    session: "oven",
    file: join(home, "oven.jsonl"),
    why: "refused",
    since: 0,
  };
  const repos = new Map([["bakery", repo]]);
  const day = 24 * 60 * 60_000;
  const other = { ...env, RISA_MACHINE_NAME: "scullery" };
  for (const by of [{ now: day }, { now: day + 1 }, { now: 2 * day }, { now: day, env: other }])
    expect(await tellStuck(what, { repos, env, ...by })).toBe(true);
  const asks = readdirSync(join(repo, ".loops", ".asks")).filter((f) => /^a\d+\.json$/.test(f));
  expect(asks).toHaveLength(3);
  expect(await tellStuck({ ...what, project: "gone" }, { repos, env, now: day })).toBe(false);
});

/** A bakery with an inbox store, its sessions' RECORDS and its dispatcher's STATE, run by this very process. */
function seated(/** @type {any[]} */ records, /** @type {object} */ state) {
  const { home, env } = world();
  const repo = join(home, "bakery");
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(repo, "risa.json"),
    JSON.stringify({ ...config, name: "bakery", inbox: { repo: "git@example.test:bakery/plans.git" } }),
  );
  writeFileSync(join(repo, ".loops", ".dispatch.lock"), String(process.pid));
  writeFileSync(join(repo, ".loops", ".dispatch.json"), JSON.stringify(state));
  /** @type {string[]} */
  const lines = [];
  const now = Date.now();
  const given = {
    checkouts: /** @type {[string, string][]} */ ([["bakery", repo]]),
    ...{ now, env, log: (/** @type {string} */ l) => lines.push(l) },
  };
  return { repo, env, now, lines, scan: () => seatScan(given, () => records) };
}
const startedAt = () => new Date(Date.now() - process.uptime() * 1000).toISOString();
const sitting = (/** @type {string} */ name, over = {}) => ({
  name,
  record: { pid: process.pid, kind: name, started: startedAt(), launchId: `${name}-1`, ...over },
});

it("lists the standing sessions whose launch is live: none that ended, started elsewhere or has no launch", () => {
  const { scan, lines } = seated(
    [
      sitting("coordinator"),
      sitting("tender", { ended: startedAt() }),
      sitting("backlog", { launchId: undefined }),
      sitting("oven"),
    ],
    {},
  );
  expect(scan()).toEqual([{ project: "bakery", role: "coordinator", launch: "coordinator-1" }]);
  expect(lines).toEqual([]);
  expect(seated([sitting("tender", { started: "2026-12-01T08:00:00.000Z" })], {}).scan()).toEqual([]);
});

it("counts a dispatcher inside a long bounded start as working, and no stuck one or another's launch", () => {
  const now = Date.now();
  const launch = { pid: process.pid, id: "d1" };
  const long = { lastTickAt: now - 60 * 60_000, launch };
  const busy = seated([], { ...long, busy: { until: now + 60_000 } });
  expect(busy.scan()).toEqual([{ project: "bakery", role: "dispatcher", launch: "d1" }]);
  expect(seated([], long).scan()).toEqual([]);
  const other = seated([], { lastTickAt: now, launch: { pid: process.pid + 1, id: "d0" } });
  expect(dispatcherLaunch(other.repo, other)).toBeNull();
});

it("tells of a checkout it can't read, and leaves it out", () => {
  const { repo, scan, lines } = seated([sitting("coordinator")], {});
  writeFileSync(join(repo, "risa.json"), "{ torn");
  expect(scan()).toEqual([]);
  expect(lines[0]).toMatch(/^who works in the seats of bakery/);
});
