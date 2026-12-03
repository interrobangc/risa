// The filing queue (fleet-backlog slice 4): a fictional moved project (its store holds the
// switch file) on a PGlite hub, whose six queueing commands go through
// `<main>/.loops/.backlog-queue`. The hub is taken down by pointing RISA_HUB_URL nowhere
// and brought back by pointing it at the folder; a slow, lossy, stale or old hub is
// injected into the command's process (test-hub-hook.mjs); the clock is RISA_CLOCK_FILE.
// A hub folder is migrated once for the file and copied for each test, never open while a
// child runs.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../loops/config-fixture.mjs";
import { connect, migrate } from "../loops/hub-db.mjs";
import { OPS } from "../loops/hub-ops.mjs";
import { hubCall } from "../loops/hub.mjs";
import { listMessages } from "../loops/messages.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../loops/test-temp.mjs";
import { ON_HUB } from "./backlog-home.mjs";
import { put, queueDir, unfiled, refused } from "./backlog-queue.mjs";
import { toRows } from "./backlog-rows.mjs";
import * as fmt from "./format.mjs";
import { storeFor } from "./inbox-store.mjs";
import { hubHookEnv } from "./test-hub-hook.mjs";

const BACKLOG = new URL("./backlog.mjs", import.meta.url).pathname;
const QUEUE_MODULE = new URL("./backlog-queue.mjs", import.meta.url).href;
const DEAD_HUB = "postgres://fleet:none@127.0.0.1:9/fleet";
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
const DAY = 86_400;
const T0 = Date.parse("2026-11-20T10:00:00Z") / 1000;

/** @param {string} cwd @param {string[]} args */
function git(cwd, ...args) {
  const r = runGroup("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return String(r.stdout).trim();
}

/** @type {string} */ let root;
/** @type {string} */ let template;
/** @type {string} */ let texts;

/** @type {{ dir: string, remote: string, config: string, clones: string, box: string, clock: string, queue: string, log: string }} */
let side;

const setClock = (/** @type {number} */ s) => writeFileSync(side.clock, String(s));
const clockNow = () => Number(readFileSync(side.clock, "utf8"));

/** The side's environment, OVER on top (an empty value removes a hook's order). */
function envOf(/** @type {Record<string, string>} */ over = {}) {
  return {
    ...process.env,
    GIT_AUTHOR_NAME: "T",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "T",
    GIT_COMMITTER_EMAIL: "t@example.com",
    BACKLOG_BY: "keeper",
    BACKLOG_PICKUP: "off",
    RISA_INBOX_STORE_BACKOFF_MS: "0",
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
    RISA_MACHINE_NAME: "shed-mac",
    RISA_CONFIG: side.config,
    RISA_INBOX_STORE: side.clones,
    RISA_MESSAGES_DIR: side.box,
    RISA_CLOCK_FILE: side.clock,
    RISA_HUB_URL: `pglite:${join(root, "hub")}`,
    T_HUB_LOG: side.log,
    ...hubHookEnv(),
    ...over,
  };
}

/** `backlog …` as a child in DIR (the project's checkout). */
function backlog(/** @type {string[]} */ args, { env = {}, cwd = side.dir } = {}) {
  const r = runGroup("node", [BACKLOG, ...args], { cwd, encoding: "utf8", env: envOf(env) });
  return { status: r.status, out: String(r.stdout).trim(), err: String(r.stderr).trim() };
}
const down = { RISA_HUB_URL: DEAD_HUB };

/**
 * Several backlog commands started together (each its own child), their results in order.
 * @param {{ args: string[], env?: Record<string, string> }[]} runs
 */
async function together(runs) {
  const results = runs.map(({ args, env = {} }) => {
    const child = spawnGroup("node", [BACKLOG, ...args], { cwd: side.dir, env: envOf(env) });
    let out = "";
    let err = "";
    child.stdout?.on("data", (d) => (out += d));
    child.stderr?.on("data", (d) => (err += d));
    return new Promise((done) =>
      child.on("close", (status) => done({ status, out: out.trim(), err: err.trim() })),
    );
  });
  return /** @type {Promise<{ status: number, out: string, err: string }[]>} */ (Promise.all(results));
}

const call = (/** @type {string} */ op, /** @type {any} */ args) =>
  hubCall(op, args, { env: { ...process.env, RISA_HUB_URL: `pglite:${join(root, "hub")}` } });
const hubItems = () => call("backlog.read", { project: "sample", archived: true }).items;
const notesOf = (/** @type {string} */ id) =>
  hubItems().find((/** @type {any} */ x) => x.id === id)?.notes ?? "";
const entryFiles = () =>
  existsSync(side.queue)
    ? readdirSync(side.queue)
        .filter((f) => /^f\d+\.json$/.test(f))
        .sort()
    : [];
const hubCalls = () =>
  existsSync(side.log) ? readFileSync(side.log, "utf8").split("\n").filter(Boolean) : [];
/** An entry as the six put one, queued in this process. */
const entry = (/** @type {string[]} */ argv) => ({
  argv,
  by: "keeper",
  date: "2026-11-20",
  branch: "dev",
  head: "",
  commit: null,
  at: new Date().toISOString(),
});

beforeAll(async () => {
  root = realpathSync(tempDir("backlog-queue-"));
  texts = fmt.render(fmt.parse(SEED));
  template = join(root, "template-hub");
  const db = await connect(`pglite:${template}`);
  try {
    await migrate(db);
    await OPS["backlog.import"](db, { project: "sample", ...toRows({ backlog: texts, archive: null }) });
    await OPS["backlog.confirm"](db, { project: "sample" });
  } finally {
    await db.end();
  }
}, 180_000);
afterAll(() => removeTemp(root));

beforeEach(() => {
  const base = join(root, `t-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(base);
  rmSync(join(root, "hub"), { recursive: true, force: true });
  cpSync(template, join(root, "hub"), { recursive: true });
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
  const config = join(dir, "risa.json");
  writeFileSync(
    config,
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
  side = {
    dir,
    remote,
    config,
    clones: join(base, "clones"),
    box: join(base, "box"),
    clock: join(base, "clock"),
    queue: queueDir(dir),
    log: join(base, "hub-calls.log"),
  };
  writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: dir, work: true }] }));
  storeFor(remote, { env: { RISA_INBOX_STORE: join(base, "seed-clones") } }).writeFiles(
    ["sample/backlog.md", `sample/${ON_HUB}`],
    () => ({ "sample/backlog.md": texts, [`sample/${ON_HUB}`]: '{ "v": 1 }\n' }),
    "seed",
    { log: () => {} },
  );
  // This checkout's clone of the store holds the switch (a moved project's clone has seen it).
  expect(
    storeFor(remote, { env: { RISA_INBOX_STORE: side.clones } }).read(`sample/${ON_HUB}`),
  ).not.toBeNull();
  setClock(T0);
});

describe("the six on a moved project", () => {
  it("with the hub up print what they print and leave no entry", () => {
    const head = git(side.dir, "rev-parse", "--short", "HEAD");
    const runs = [
      [["add", "feature", "Trellis for the beans", "--prd", "garden"], "added B-4"],
      [["set", "B-1", "prd=garden"], "updated B-1"],
      [["note", "B-2", "the cedar boards are in"], "noted B-2"],
      [["claim", "B-2", "--as", "prd/garden"], "B-2 claimed by prd/garden"],
      [["release", "B-2"], ""],
      [["done", "B-1"], `B-1 ready at ${head}`],
    ];
    for (const [args, out] of runs) {
      const r = backlog(/** @type {string[]} */ (args));
      expect({ status: r.status, out: r.out }, String(args)).toEqual({ status: 0, out });
    }
    expect(entryFiles()).toEqual([]);
    expect(hubItems().map((/** @type {any} */ x) => x.id)).toContain("B-4");
  }, 180_000);

  it("with the hub down queue (reads and other writes exit 69), and the next command files them in order", () => {
    const head = git(side.dir, "rev-parse", "HEAD");
    const queued = [
      ["add", "feature", "Trellis for the beans", "--prd", "garden"],
      ["note", "B-2", "the cedar boards are in"],
      ["set", "B-3", "status=dropped"],
      ["claim", "B-2", "--as", "prd/garden"],
      ["release", "B-2"],
      ["done", "B-1"],
    ];
    queued.forEach((args, i) => {
      const r = backlog(args, { env: down });
      expect(r, args.join(" ")).toMatchObject({
        status: 0,
        out: `queued f${i + 1}: ${args.join(" ")} (filed when the hub is back)`,
      });
    });
    expect(backlog(["list"], { env: down }).status).toBe(69);
    for (const args of [["prd", "set", "garden", "flags+=hold"], ["archive"]])
      expect(backlog(args, { env: down }).status, args.join(" ")).toBe(69);
    expect(entryFiles()).toHaveLength(6);
    // The session moves on: a later HEAD is not the queued done's commit.
    git(side.dir, "commit", "-q", "--allow-empty", "-m", "later");
    setClock(T0 + 13 * DAY);
    const r = backlog(["list"]);
    expect(r.status, r.err).toBe(0);
    expect(r.err).toBe("backlog: filed 6 queued (f1 as B-4, f2, f3, f4, f5, f6)");
    expect(r.out).toMatch(/B-4 +feature .*Trellis for the beans/);
    expect(entryFiles()).toEqual([]);
    expect(notesOf("B-2")).toContain("- 2026-11-20 (keeper): the cedar boards are in");
    // The queued done's commit is the HEAD it was queued at, not the one it was filed at.
    expect(hubItems().find((/** @type {any} */ x) => x.id === "B-1").commit).toBe(
      git(side.dir, "rev-parse", "--short", head),
    );
  }, 180_000);

  it("a queued done --commit <branch> stores the sha the branch had when queued, replayed from another worktree", () => {
    git(side.dir, "branch", "feat");
    const then = git(side.dir, "rev-parse", "--short", "feat");
    expect(backlog(["done", "B-3", "--commit", "feat"], { env: down }).out).toMatch(/^queued f1: /);
    git(side.dir, "checkout", "-q", "feat");
    git(side.dir, "commit", "-q", "--allow-empty", "-m", "feat moves on");
    git(side.dir, "checkout", "-q", "dev");
    const wt = join(side.dir, "..", "wt");
    git(side.dir, "worktree", "add", "-q", wt, "feat");
    setClock(T0 + 60);
    const r = backlog(["list"], { cwd: wt });
    expect(r.status, r.err).toBe(0);
    expect(hubItems().find((/** @type {any} */ x) => x.id === "B-3").commit).toBe(then);
  }, 120_000);

  it("a write the hub stored but never answered is filed once, the next drain saying it was filed earlier", () => {
    const lose = join(side.dir, "..", "lost");
    const r = backlog(["add", "bug", "Moles under the lawn", "--prd", "garden"], {
      env: { T_HUB_LOSE: lose },
    });
    expect(r).toMatchObject({
      status: 0,
      out: expect.stringMatching(/^queued f1: .*\(filed when the hub is back\)$/),
    });
    expect(existsSync(lose)).toBe(true);
    setClock(T0 + 60);
    const next = backlog(["list"]);
    expect(next.err).toBe("backlog: filed 1 queued (f1 earlier)");
    expect(hubItems().filter((/** @type {any} */ x) => x.title === "Moles under the lawn")).toHaveLength(1);
    expect(entryFiles()).toEqual([]);
  }, 120_000);

  it("a write that finds the switch mid-write goes through the queue: stored, unanswered, filed once (RISA-1918)", () => {
    // A clone that has never fetched: the switch is first seen on the tip, inside the write.
    const fresh = { RISA_INBOX_STORE: join(side.dir, "..", "fresh-clones") };
    const lose = join(side.dir, "..", "lost");
    const r = backlog(["add", "bug", "Moles under the lawn", "--prd", "garden", "--anyway"], {
      env: { ...fresh, T_HUB_LOSE: lose },
    });
    expect(r, r.err).toMatchObject({
      status: 0,
      out: expect.stringMatching(/^queued f1: .*\(filed when the hub is back\)$/),
    });
    expect(existsSync(lose)).toBe(true);
    setClock(T0 + 60);
    expect(backlog(["list"], { env: fresh }).err).toBe("backlog: filed 1 queued (f1 earlier)");
    expect(hubItems().filter((/** @type {any} */ x) => x.title === "Moles under the lawn")).toHaveLength(1);
  }, 120_000);

  it("a stored, unanswered claim whose item was claimed by another since is filed earlier, not refused", () => {
    const lose = join(side.dir, "..", "lost");
    const r = backlog(["claim", "B-2", "--as", "prd/garden"], { env: { T_HUB_LOSE: lose } });
    expect(r.out).toMatch(/^queued f1: /);
    // Released and claimed by another meanwhile: the claim's own edit would now refuse.
    const read = call("backlog.read", { project: "sample", archived: true });
    const b2 = read.items.find((/** @type {any} */ x) => x.id === "B-2");
    expect(b2.owner).toBe("prd/garden");
    expect(
      call("backlog.write", { project: "sample", rev: read.rev, put: [{ ...b2, owner: "prd/orchard" }] }),
    ).toMatchObject({ ok: true });
    setClock(T0 + 60);
    const next = backlog(["list"]);
    expect(next.err).toBe("backlog: filed 1 queued (f1 earlier)");
    expect(refused(side.queue)).toEqual([]);
    expect(entryFiles()).toEqual([]);
    expect(listMessages(side.box)).toEqual([]);
    expect(hubItems().find((/** @type {any} */ x) => x.id === "B-2").owner).toBe("prd/orchard");
  }, 120_000);

  it("numbers only rise; a queue folder made again starts at f1 under a new id, stored, not answered already", () => {
    for (const word of ["one", "two", "three"]) expect(backlog(["note", "B-1", word]).out).toBe("noted B-1");
    expect(backlog(["note", "B-1", "four"], { env: down }).out).toMatch(/^queued f4: /);
    setClock(T0 + 60);
    expect(backlog(["list"]).err).toBe("backlog: filed 1 queued (f4)");
    rmSync(side.queue, { recursive: true });
    expect(backlog(["note", "B-1", "five"], { env: down }).out).toMatch(/^queued f1: /);
    setClock(T0 + 120);
    expect(backlog(["list"]).err).toBe("backlog: filed 1 queued (f1)");
    expect(notesOf("B-1")).toMatch(/one[\s\S]*two[\s\S]*three[\s\S]*four[\s\S]*five/);
  }, 180_000);

  it("a backlog lock held elsewhere doesn't stop a filing", () => {
    const lock = join(side.dir, ".git", "sample-backlog.lock");
    mkdirSync(lock);
    expect(backlog(["note", "B-1", "through the lock"])).toMatchObject({ status: 0, out: "noted B-1" });
    expect(existsSync(lock)).toBe(true);
  }, 60_000);
});

describe("the queue's entries", () => {
  it("twenty puts from parallel processes take twenty numbers", () => {
    mkdirSync(side.queue, { recursive: true });
    const script = `import { put } from ${JSON.stringify(QUEUE_MODULE)}; console.log(put(process.argv[1], { argv: ["note", "B-1", "x"] }));`;
    const r = runGroup(
      "bash",
      [
        "-c",
        `for i in $(seq 20); do node --input-type=module -e "$1" "$2" & done; wait`,
        "puts",
        script,
        side.queue,
      ],
      { encoding: "utf8" },
    );
    expect(r.status).toBe(0);
    const ns = String(r.stdout).trim().split("\n").map(Number);
    expect(new Set(ns).size).toBe(20);
    expect(entryFiles()).toHaveLength(20);
  }, 60_000);

  it("a put killed before its link leaves no entry; an unreadable entry stops the drain there", () => {
    const script = `import { put } from ${JSON.stringify(QUEUE_MODULE)}; put(process.argv[1], { argv: ["note", "B-1", "x"] }, { beforeLink: () => process.kill(process.pid, "SIGKILL") });`;
    const k = runGroup("node", ["--input-type=module", "-e", script, side.queue], { encoding: "utf8" });
    expect(k.signal ?? k.status).not.toBe(0);
    expect(entryFiles()).toEqual([]);
    writeFileSync(join(side.queue, "f1.json"), "{ half an entr");
    expect(put(side.queue, entry(["note", "B-1", "after the bad one"]))).toBe(2);
    const r = backlog(["list"]);
    expect(r.err).toMatch(/f1\.json can't be read/);
    expect(notesOf("B-1")).not.toContain("after the bad one");
    expect(entryFiles()).toEqual(["f1.json", "f2.json"]);
  }, 60_000);

  it("a put paused before its link holds its number: another put and a drain wait, then both are stored", () => {
    const script = `import { put } from ${JSON.stringify(QUEUE_MODULE)}; console.log(put(process.argv[1], { argv: ["note", "B-1", "the quick one"], by: "keeper", date: "2026-11-20", branch: "dev", head: "", commit: null, at: new Date().toISOString() }));`;
    /** @type {any} */
    let other;
    const n = put(side.queue, entry(["note", "B-1", "the paused one"]), {
      beforeLink: () => {
        if (other) return;
        other = spawnGroup("node", ["--input-type=module", "-e", script, side.queue]);
        let out = "";
        other.stdout.on("data", (/** @type {any} */ d) => (out += d));
        other.done = new Promise((done) => other.on("close", () => done(out.trim())));
        const until = Date.now() + 1500;
        while (Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      },
    });
    expect(n).toBe(1);
    return other.done.then((/** @type {string} */ quick) => {
      expect(quick).toBe("2");
      expect(entryFiles()).toEqual(["f1.json", "f2.json"]);
      expect(backlog(["list"]).err).toBe("backlog: filed 2 queued (f1, f2)");
      expect(notesOf("B-1")).toMatch(/the paused one[\s\S]*the quick one/);
    });
  }, 60_000);

  it("a drain that files an entry right after its link leaves it filed once, under the number put returns", () => {
    const n = put(side.queue, entry(["note", "B-1", "filed at once"]), {
      afterLink: (linked) => {
        expect(linked).toBe(1);
        expect(backlog(["list"]).err).toBe("backlog: filed 1 queued (f1)");
      },
    });
    expect(n).toBe(1);
    expect(entryFiles()).toEqual([]);
    expect(backlog(["list"]).err).toBe("");
    expect(notesOf("B-1").match(/filed at once/g)).toHaveLength(1);
  }, 60_000);

  it("the 201st unfiled entry is refused in one line, exit 1", () => {
    for (let i = 0; i < 200; i++) put(side.queue, entry(["note", "B-1", `n${i}`]));
    const r = backlog(["note", "B-1", "one too many"], { env: down });
    expect(r.status).toBe(1);
    expect(r.err.split("\n")).toHaveLength(1);
    expect(entryFiles()).toHaveLength(200);
  }, 60_000);
});

describe("draining", () => {
  it("three started against a hub slow to refuse all queue, one hub call in all; a fourth makes none", async () => {
    const env = { RISA_HUB_URL: DEAD_HUB, T_HUB_DELAY_MS: "3000", T_HUB_DOWN: "1" };
    const rs = await together(["one", "two", "three"].map((w) => ({ args: ["note", "B-1", w], env })));
    for (const r of rs) {
      expect(r.status, r.err).toBe(0);
      expect(r.out).toMatch(/^queued f\d: note B-1 \w+ \(filed when the hub is back\)$/);
      expect(r.err).not.toMatch(/locked/);
    }
    expect(hubCalls()).toHaveLength(1);
    const fourth = backlog(["note", "B-1", "four"], { env });
    expect(fourth.out).toMatch(/^queued f4: .*\(filed when the hub is back\)$/);
    expect(hubCalls()).toHaveLength(1);
  }, 120_000);

  it("two started together with the hub up are both stored once; a dead holder's lock is taken over", async () => {
    mkdirSync(side.queue, { recursive: true });
    const gone = runGroup("true", []);
    writeFileSync(join(side.queue, ".draining"), `${gone.pid}\n`);
    const rs = await together([
      { args: ["add", "bug", "Slugs on the lettuce", "--prd", "garden"] },
      { args: ["add", "bug", "Moss on the steps", "--prd", "garden"] },
    ]);
    expect(rs.map((r) => r.status)).toEqual([0, 0]);
    expect(rs.map((r) => r.out).sort()).toEqual(["added B-4", "added B-5"]);
    const titles = hubItems().map((/** @type {any} */ x) => x.title);
    for (const t of ["Slugs on the lettuce", "Moss on the steps"])
      expect(titles.filter((/** @type {string} */ x) => x === t)).toHaveLength(1);
    expect(entryFiles()).toEqual([]);
  }, 120_000);

  it("forty entries and a slow hub: a drain stops within its budget, later ones file the rest in order, each once", () => {
    for (let i = 1; i <= 40; i++) put(side.queue, entry(["note", "B-1", `step-${i}-done`]));
    const t = Date.now();
    const first = backlog(["list"], { env: { T_HUB_DELAY_MS: "1000" } });
    expect(first.status, first.err).toBe(0);
    expect(Date.now() - t).toBeLessThan(40_000);
    const left = unfiled(side.queue).length;
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(40);
    for (let i = 0; i < 10 && unfiled(side.queue).length; i++) expect(backlog(["list"]).status).toBe(0);
    expect(entryFiles()).toEqual([]);
    const steps = [...notesOf("B-1").matchAll(/step-(\d+)-done/g)].map((m) => Number(m[1]));
    expect(steps).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
  }, 300_000);

  it("a live drain holder is never taken over, however old its lock: the six queue behind it, filed later in order", async () => {
    mkdirSync(side.queue, { recursive: true });
    const holder = spawnGroup("sleep", ["300"]);
    const lock = join(side.queue, ".draining");
    writeFileSync(lock, `${holder.pid}\n`);
    const old = new Date(Date.now() - 120_000);
    utimesSync(lock, old, old);
    for (const [i, w] of ["first", "second"].entries())
      expect(backlog(["note", "B-1", w]).out).toBe(
        `queued f${i + 1}: note B-1 ${w} (another filing is running; filed with the next)`,
      );
    expect(readFileSync(lock, "utf8").trim()).toBe(String(holder.pid));
    const ended = new Promise((done) => holder.on("exit", done));
    holder.stopGroup();
    await ended;
    expect(backlog(["list"]).err).toBe("backlog: filed 2 queued (f1, f2)");
    expect(notesOf("B-1")).toMatch(/first[\s\S]*second/);
    expect(notesOf("B-1").match(/first/g)).toHaveLength(1);
  }, 120_000);

  it("a stale revision on every try or an old hub stops the drain, the entry kept unrefused, and a later drain files it", () => {
    expect(backlog(["note", "B-1", "kept"], { env: down }).out).toMatch(/^queued f1: /);
    setClock(T0 + 60);
    const stale = backlog(["list"], { env: { T_HUB_STALE: "1" } });
    expect(stale.err).toMatch(/filing the queue stopped at f1/);
    const old = backlog(["list"], { env: { T_HUB_OLD: "1" } });
    expect(old.status).toBe(69);
    expect(unfiled(side.queue).map((e) => e.n)).toEqual([1]);
    expect(refused(side.queue)).toEqual([]);
    expect(backlog(["list"]).err).toBe("backlog: filed 1 queued (f1)");
    expect(notesOf("B-1")).toContain("kept");
  }, 120_000);

  it("a refused entry is marked, told once, listed by doctor, the rest filed, and gone after seven days", () => {
    for (const args of [
      ["set", "B-2", "prd=gone"],
      ["add", "bug", "Gate creaks in the wind at night"],
      ["note", "B-1", "after the refused one"],
    ])
      expect(backlog(args, { env: down }).out).toMatch(/^queued f\d: /);
    setClock(T0 + 60);
    const r = backlog(["list"]);
    expect(r.status, r.err).toBe(0);
    expect(r.err).toMatch(/^backlog: filed 2 queued \(f2 as B-4, f3\)$/m);
    expect(refused(side.queue).map((e) => e.n)).toEqual([1]);
    const told = listMessages(side.box);
    expect(told).toHaveLength(1);
    expect(told[0].text).toMatch(
      /^backlog: queued while the hub was down, then refused: f1 set B-2 prd=gone \(.+\)$/,
    );
    expect(notesOf("B-4")).toMatch(/Looks like: B-1 /);
    expect(notesOf("B-1")).toContain("after the refused one");
    const doc = backlog(["doctor"]);
    expect(doc.out).toMatch(/^f1 .*set B-2 prd=gone/m);
    expect(listMessages(side.box)).toHaveLength(1);
    setClock(T0 + 8 * DAY);
    expect(backlog(["doctor"]).out).not.toMatch(/^f1 /m);
    expect(entryFiles()).toEqual([]);
    // With the hub up the same set fails as today and tells nobody.
    const now = backlog(["set", "B-2", "prd=gone"]);
    expect(now.status).toBe(1);
    expect(listMessages(side.box)).toHaveLength(1);
    expect(entryFiles()).toEqual([]);
  }, 180_000);
});

describe("a refused entry whose command ran it elsewhere", () => {
  it("a command that stopped waiting leaves it refused, told once it's gone and listed by doctor", async () => {
    const owner = spawnGroup("sleep", ["300"]);
    put(side.queue, { ...entry(["set", "B-2", "prd=gone"]), pid: owner.pid });
    const r = backlog(["list"]);
    expect(r.status, r.err).toBe(0);
    expect(refused(side.queue).map((e) => [e.n, e.told])).toEqual([[1, false]]);
    // Its command still runs: the outcome is its to report, nobody told yet.
    expect(listMessages(side.box)).toEqual([]);
    const ended = new Promise((done) => owner.on("exit", done));
    owner.stopGroup();
    await ended;
    expect(backlog(["list"]).status).toBe(0);
    const told = listMessages(side.box);
    expect(told).toHaveLength(1);
    expect(told[0].text).toMatch(/refused: f1 set B-2 prd=gone \(/);
    expect(backlog(["doctor"]).out).toMatch(/^f1 .*set B-2 prd=gone/m);
    expect(listMessages(side.box)).toHaveLength(1);
  }, 120_000);

  it("a command still waiting while another drains gets its own error and nobody is told", async () => {
    mkdirSync(side.queue, { recursive: true });
    const holder = spawnGroup("sleep", ["300"]);
    const lock = join(side.queue, ".draining");
    writeFileSync(lock, `${holder.pid}\n`);
    // Each puts its entry and waits for the lock; whichever takes it runs the others' as theirs.
    const runs = together([
      { args: ["set", "B-2", "prd=gone"] },
      { args: ["note", "B-1", "from the second"] },
      { args: ["note", "B-1", "from the third"] },
    ]);
    for (let i = 0; i < 300 && entryFiles().length < 3; i++) await new Promise((r) => setTimeout(r, 50));
    expect(entryFiles()).toHaveLength(3);
    const ended = new Promise((done) => holder.on("exit", done));
    holder.stopGroup();
    await ended;
    const [set, ...notes] = await runs;
    expect(set.status).toBe(1);
    expect(set.err).toMatch(/gone/);
    for (const r of notes) expect({ status: r.status, out: r.out }).toEqual({ status: 0, out: "noted B-1" });
    expect(entryFiles()).toEqual([]);
    expect(listMessages(side.box)).toEqual([]);
  }, 120_000);
});

describe("never queued", () => {
  it("a hub on an older schema and a machine with no hub URL: the six exit 69 and queue nothing", () => {
    const six = [
      ["add", "bug", "Fence post leans"],
      ["note", "B-1", "x"],
      ["set", "B-1", "status=dropped"],
      ["done", "B-1"],
      ["claim", "B-1", "--as", "prd/garden"],
      ["release", "B-1"],
    ];
    for (const env of [{ T_HUB_OLD: "1" }, { RISA_HUB_URL: "" }])
      for (const args of six) {
        const r = backlog(args, { env });
        expect(r.status, `${JSON.stringify(env)} ${args.join(" ")}: ${r.err}`).toBe(69);
        expect(entryFiles()).toEqual([]);
      }
    expect(clockNow()).toBe(T0);
  }, 180_000);
});
