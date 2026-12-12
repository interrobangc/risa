// Tests only: the filing queue's fixture (backlog-queue.test.mjs and
// backlog-queue-faults.test.mjs). A fictional moved project (its store holds the switch file)
// on a PGlite hub, whose six queueing commands go through `<main>/.loops/.backlog-queue`. The
// hub is taken down by pointing RISA_HUB_URL nowhere and brought back by pointing it at the
// folder; a slow, lossy, stale or old hub is injected into the command's process
// (test-hub-hook.mjs); without such an order the hub calls run in that process, not a child
// per call (test-hub-inproc.mjs), as this process's own do; the clock is RISA_CLOCK_FILE.
//
// useQueueFixture() registers the file's hooks: once per file, a hub folder migrated and
// seeded and a project made (its store, its checkout, the checkout's clone of the store);
// before each test both are copied afresh to the same paths, so the absolute paths inside the
// project (the store's URL, the machine config) hold, and no hub is open while a child runs.
//
// A backlog child is awaited to its own exit (RISA-2038): its group is killed when the test
// ends, its watchdog only when this process dies first, never at a fixed time while the test
// still waits on it.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import { FIXTURE_CONFIG } from "../loops/test-support/config-fixture.mjs";
import { connect, migrate } from "../loops/store/hub-db.mjs";
import { OPS } from "../loops/store/hub-ops.mjs";
import { hubCall } from "../loops/store/hub.mjs";
import { scaledWait } from "../loops/test-support/test-limits.mjs";
import { hubDbName } from "../loops/test-support/test-db.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../loops/test-support/test-temp.mjs";
import { ON_HUB } from "./backlog-home.mjs";
import { queueDir } from "./backlog-queue.mjs";
import { toRows } from "./backlog-rows.mjs";
import * as fmt from "./format.mjs";
import { storeFor } from "./inbox-store.mjs";
import { hubInProcEnv } from "./test-hub-hook.mjs";
import { inProcHub } from "./test-hub-inproc.mjs";

export const BACKLOG = new URL("./backlog.mjs", import.meta.url).pathname;
export const QUEUE_MODULE = new URL("./backlog-queue.mjs", import.meta.url).href;
export const DEAD_HUB = "postgres://fleet:none@127.0.0.1:9/fleet";
export const DAY = 86_400;
export const T0 = Date.parse("2026-11-20T10:00:00Z") / 1000;
export const down = { RISA_HUB_URL: DEAD_HUB };
// A backlog child's watchdog, for when this process is killed first: far past any test's limit.
const CHILD_LIMIT = 3600;
/** A drain's budget and a six command's lock wait in the tests: past any test's limit. */
export const LOADED_WAIT_MS = 600_000;

const SEED = `# Backlog

## PRDs

Which PRDs exist.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`fixes-x\` | standing | — | — | standing fixes |
| \`garden\` | — | — | \`beds/\` | the garden beds |

## Items

### B-1 · bug · Gate creaks in the wind

- status: triaged
- prd: fixes-x
- owner:
- commit:

### B-2 · feature · Raised beds for the herbs

- status: triaged
- prd: garden
- owner:
- commit:

### B-3 · chore · Rake the gravel path

- status: triaged
- prd: garden
- owner:
- commit:
`;

/** @param {string} cwd @param {string[]} args */
export function git(cwd, ...args) {
  const r = runGroup("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return String(r.stdout).trim();
}

/**
 * The fixture's paths, set by useQueueFixture's hooks.
 * @type {{ root: string, dir: string, remote: string, config: string, clones: string, box: string, clock: string, queue: string, log: string }}
 */
export const side = /** @type {any} */ ({});

export const setClock = (/** @type {number} */ s) => writeFileSync(side.clock, String(s));
export const clockNow = () => Number(readFileSync(side.clock, "utf8"));
// The test Postgres when there is one (a database copied from a seeded template before each
// test: a hub call there is a child costing a tenth of opening a PGlite folder), else a
// PGlite folder copied from a seeded one.
const PG = process.env.RISA_TEST_PG_URL ?? "";
/** The test's hub URL, set before each test. */
let hub = "";
const hubUrl = () => hub;
const pgUrl = (/** @type {string} */ name) => {
  const u = new URL(PG);
  u.pathname = `/${name}`;
  return u.toString();
};
async function admin(/** @type {string} */ sql) {
  const db = await connect(PG);
  try {
    await db.query(sql);
  } finally {
    await db.end();
  }
}

/** The side's environment, OVER on top (an empty value removes a hook's order). */
export function envOf(/** @type {Record<string, string>} */ over = {}) {
  return {
    ...process.env,
    GIT_AUTHOR_NAME: "T",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "T",
    GIT_COMMITTER_EMAIL: "t@example.com",
    BACKLOG_BY: "keeper",
    BACKLOG_PICKUP: "off",
    RISA_INBOX_STORE_BACKOFF_MS: "0",
    RISA_MACHINE_CONFIG: join(side.root, "machine.json"),
    RISA_MACHINE_NAME: "shed-mac",
    RISA_CONFIG: side.config,
    RISA_INBOX_STORE: side.clones,
    RISA_MESSAGES_DIR: side.box,
    RISA_CLOCK_FILE: side.clock,
    RISA_HUB_URL: hubUrl(),
    // A send's outbox and machine key are the test's, never ~/.risa.
    HOME: join(side.root, "home"),
    RISA_MACHINE_KEY: join(side.root, "shed-mac.key"),
    T_HUB_LOG: side.log,
    // A drain's budget and a command's wait for another's drain, past any test's limit: a
    // loaded runner stops neither midway (RISA-2028). A test of either sets its own.
    RISA_BACKLOG_DRAIN_BUDGET_MS: String(LOADED_WAIT_MS),
    RISA_BACKLOG_QUEUE_WAIT_MS: String(LOADED_WAIT_MS),
    ...hubInProcEnv(),
    ...over,
  };
}

/**
 * Several backlog commands started together (each its own child in DIR), their results in
 * order, each when its child exits.
 * @param {{ args: string[], env?: Record<string, string>, cwd?: string }[]} runs
 * @returns {Promise<{ status: number | null, signal: string | null, out: string, err: string }[]>}
 */
export function together(runs) {
  return Promise.all(
    runs.map(({ args, env = {}, cwd = side.dir }) => {
      const child = spawnGroup("node", [BACKLOG, ...args], { cwd, env: envOf(env), limit: CHILD_LIMIT });
      let out = "";
      let err = "";
      child.stdout?.on("data", (d) => (out += d));
      child.stderr?.on("data", (d) => (err += d));
      return new Promise((done) =>
        child.on("close", (status, signal) => done({ status, signal, out: out.trim(), err: err.trim() })),
      );
    }),
  );
}

/** `backlog …` as a child in DIR (the project's checkout), awaited to its own exit. */
export async function backlog(/** @type {string[]} */ args, { env = {}, cwd = side.dir } = {}) {
  const [r] = await together([{ args, env, cwd }]);
  return r;
}

/**
 * `backlog …` run synchronously, for a callback that can't await (put's afterLink): it too
 * ends only with the child's own exit, the watchdog far past any test's limit.
 */
export function backlogSync(/** @type {string[]} */ args, { env = {}, cwd = side.dir } = {}) {
  const r = runGroup("node", [BACKLOG, ...args], {
    cwd,
    encoding: "utf8",
    env: envOf(env),
    limit: CHILD_LIMIT,
  });
  return { status: r.status, signal: r.signal, out: String(r.stdout).trim(), err: String(r.stderr).trim() };
}

export const call = (/** @type {string} */ op, /** @type {any} */ args) =>
  hubCall(op, args, { env: { ...process.env, RISA_HUB_URL: hubUrl() } });
export const hubItems = () => call("backlog.read", { project: "sample", archived: true }).items;
export const notesOf = (/** @type {string} */ id) =>
  hubItems().find((/** @type {any} */ x) => x.id === id)?.notes ?? "";
/** The messages to sample on the hub its pickup hasn't taken: every send goes through the hub. */
export const toldOnHub = () => call("messages.untaken", { project: "sample" }).records;
export const entryFiles = () =>
  existsSync(side.queue)
    ? readdirSync(side.queue)
        .filter((f) => /^f\d+\.json$/.test(f))
        .sort()
    : [];
export const hubCalls = () =>
  existsSync(side.log) ? readFileSync(side.log, "utf8").split("\n").filter(Boolean) : [];
/** An entry as the six put one, queued in this process. */
export const entry = (/** @type {string[]} */ argv) => ({
  argv,
  by: "keeper",
  date: "2026-11-20",
  branch: "dev",
  head: "",
  commit: null,
  at: new Date().toISOString(),
});

/** The migrated, seeded hub at URL. @param {string} url @param {string} texts */
async function makeHub(url, texts) {
  const db = await connect(url);
  try {
    await migrate(db);
    await OPS["backlog.import"](db, { project: "sample", ...toRows({ backlog: texts, archive: null }) });
    await OPS["backlog.confirm"](db, { project: "sample" });
  } finally {
    await db.end();
  }
}

/** The project at BASE: its store (seeded, the switch in it), its checkout and the checkout's clone. */
function makeProject(/** @type {string} */ base, /** @type {string} */ texts) {
  mkdirSync(base);
  const remote = join(base, "store.git");
  git(base, "init", "-q", "--bare", remote);
  const dir = join(base, "sample");
  git(base, "init", "-q", "-b", "dev", dir);
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["core.hooksPath", "/dev/null"],
    ["commit.gpgsign", "false"],
  ])
    git(dir, "config", k, v);
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(
    join(dir, "risa.json"),
    JSON.stringify({ ...fixture, name: "sample", inbox: { repo: remote, planning: true } }, null, 2),
  );
  writeFileSync(join(dir, ".gitignore"), ".loops/\n");
  // A backlog session record: the project's own messages go to its own mailbox.
  mkdirSync(join(dir, ".loops", ".sessions"), { recursive: true });
  writeFileSync(
    join(dir, ".loops", ".sessions", "backlog.json"),
    JSON.stringify({ pid: 1, kind: "backlog", ended: "2026-11-28T09:00:00Z", exit: 0 }),
  );
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  storeFor(remote, { env: { RISA_INBOX_STORE: join(base, "seed-clones") } }).writeFiles(
    ["sample/backlog.md", `sample/${ON_HUB}`],
    () => ({ "sample/backlog.md": texts, [`sample/${ON_HUB}`]: '{ "v": 1 }\n' }),
    "seed",
    { log: () => {} },
  );
  // This checkout's clone of the store holds the switch (a moved project's clone has seen it).
  expect(
    storeFor(remote, { env: { RISA_INBOX_STORE: join(base, "clones") } }).read(`sample/${ON_HUB}`),
  ).not.toBeNull();
}

/** Register the file's hooks: the hub and project made once, copied afresh before each test. */
export function useQueueFixture(/** @type {string} */ prefix) {
  /** @type {() => void} */ let ownHub;
  const template = PG ? hubDbName(process.pid) : "";
  /** @type {string[]} */
  const dbs = [];
  beforeAll(async () => {
    ownHub = inProcHub();
    const root = realpathSync(tempDir(prefix));
    side.root = root;
    const base = join(root, "t");
    const texts = fmt.render(fmt.parse(SEED));
    if (PG) await admin(`create database ${template}`);
    await makeHub(PG ? pgUrl(template) : `pglite:${join(root, "template-hub")}`, texts);
    makeProject(base, texts);
    cpSync(base, join(root, "template-project"), { recursive: true });
    const dir = join(base, "sample");
    Object.assign(side, {
      dir,
      remote: join(base, "store.git"),
      config: join(dir, "risa.json"),
      clones: join(base, "clones"),
      box: join(base, "box"),
      clock: join(base, "clock"),
      queue: queueDir(dir),
      log: join(base, "hub-calls.log"),
    });
    writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: dir, work: true }] }));
  }, scaledWait(180_000));
  afterAll(async () => {
    ownHub?.();
    if (side.root) removeTemp(side.root);
    if (PG)
      for (const name of [...dbs, template]) await admin(`drop database if exists ${name} with (force)`);
  });
  beforeEach(async () => {
    const copies = [["template-project", "t"]];
    if (PG) {
      for (const name of dbs.splice(0)) await admin(`drop database if exists ${name} with (force)`);
      const name = hubDbName(process.pid);
      await admin(`create database ${name} template ${template}`);
      dbs.push(name);
      hub = pgUrl(name);
    } else {
      copies.push(["template-hub", "hub"]);
      hub = `pglite:${join(side.root, "hub")}`;
    }
    for (const [from, to] of copies) {
      rmSync(join(side.root, to), { recursive: true, force: true });
      cpSync(join(side.root, from), join(side.root, to), { recursive: true });
    }
    // A fresh outbox: it keeps a synced entry until taken, and would sync it to the fresh hub.
    rmSync(join(side.root, "home"), { recursive: true, force: true });
    setClock(T0);
  });
}
