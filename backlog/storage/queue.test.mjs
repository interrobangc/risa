// The filing queue (fleet-backlog slice 4), with the hub up or down: a fictional moved
// project on a PGlite hub (test-backlog-queue-fixture.mjs). The hub's faults (slow, lossy,
// stale, old) are queue-faults.test.mjs's. A command runs in this process
// (test-backlog-inproc.mjs), as a child only where two run at once or the command must
// be gone.
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scaledWait } from "../../loops/test-support/test-limits.mjs";
import { runGroup, spawnGroup } from "../../loops/test-support/test-temp.mjs";
import { markRefused, put, putResult, refused, refusedText } from "./queue.ts";
import {
  BACKLOG,
  DAY,
  QUEUE_MODULE,
  T0,
  backlog as backlogChild,
  backlogSync,
  down,
  entry,
  entryFiles,
  envOf,
  git,
  hubItems,
  notesOf,
  setClock,
  side,
  toldOnHub,
  together,
  useQueueFixture,
} from "../test-backlog-queue-fixture.mjs";

useQueueFixture("backlog-queue-");

// Node's own require: the runner must load the CLI outside Vitest's module runner.
/** @type {typeof import("../test-backlog-inproc.mjs")} */
const { runInProc } = createRequire(import.meta.url)("../test-backlog-inproc.mjs");
/** `backlog …` run in this process, as the fixture's child would. */
const backlog = (/** @type {string[]} */ args, { env = {}, cwd = side.dir } = {}) =>
  runInProc(BACKLOG, args, { cwd, env: envOf(env) });

describe("the six on a moved project", () => {
  it(
    "with the hub up print what they print and leave no entry",
    async () => {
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
        const r = await backlog(/** @type {string[]} */ (args));
        expect({ status: r.status, out: r.out }, String(args)).toEqual({ status: 0, out });
      }
      expect(entryFiles()).toEqual([]);
      expect(hubItems().map((/** @type {any} */ x) => x.id)).toContain("B-4");
    },
    scaledWait(180_000),
  );

  it(
    "with the hub down queue (reads and other writes exit 69), and the next command files them in order",
    async () => {
      const head = git(side.dir, "rev-parse", "HEAD");
      const queued = [
        ["add", "feature", "Trellis for the beans", "--prd", "garden"],
        ["note", "B-2", "the cedar boards are in"],
        ["set", "B-3", "status=dropped"],
        ["claim", "B-2", "--as", "prd/garden"],
        ["release", "B-2"],
        ["done", "B-1"],
      ];
      for (const [i, args] of queued.entries()) {
        const r = await backlog(args, { env: down });
        expect(r, args.join(" ")).toMatchObject({
          status: 0,
          out: `queued f${i + 1}: ${args.join(" ")} (filed when the hub is back)`,
        });
      }
      expect((await backlog(["list"], { env: down })).status).toBe(69);
      for (const args of [["prd", "set", "garden", "flags+=hold"], ["archive"]])
        expect((await backlog(args, { env: down })).status, args.join(" ")).toBe(69);
      expect(entryFiles()).toHaveLength(6);
      // The session moves on: a later HEAD is not the queued done's commit.
      git(side.dir, "commit", "-q", "--allow-empty", "-m", "later");
      setClock(T0 + 13 * DAY);
      const r = await backlog(["list"]);
      expect(r.status, r.err).toBe(0);
      expect(r.err).toBe("backlog: filed 6 queued (f1 as B-4, f2, f3, f4, f5, f6)");
      expect(r.out).toMatch(/B-4 +feature .*Trellis for the beans/);
      expect(entryFiles()).toEqual([]);
      expect(notesOf("B-2")).toContain("- 2026-11-20 (keeper): the cedar boards are in");
      // The queued done's commit is the HEAD it was queued at, not the one it was filed at.
      expect(hubItems().find((/** @type {any} */ x) => x.id === "B-1").commit).toBe(
        git(side.dir, "rev-parse", "--short", head),
      );
    },
    scaledWait(180_000),
  );

  it(
    "a queued done --commit <branch> stores the sha the branch had when queued, replayed from another worktree",
    async () => {
      git(side.dir, "branch", "feat");
      const then = git(side.dir, "rev-parse", "--short", "feat");
      expect((await backlog(["done", "B-3", "--commit", "feat"], { env: down })).out).toMatch(/^queued f1: /);
      git(side.dir, "checkout", "-q", "feat");
      git(side.dir, "commit", "-q", "--allow-empty", "-m", "feat moves on");
      git(side.dir, "checkout", "-q", "dev");
      const wt = join(side.dir, "..", "wt");
      git(side.dir, "worktree", "add", "-q", wt, "feat");
      setClock(T0 + 60);
      const r = await backlog(["list"], { cwd: wt });
      expect(r.status, r.err).toBe(0);
      expect(hubItems().find((/** @type {any} */ x) => x.id === "B-3").commit).toBe(then);
    },
    scaledWait(120_000),
  );

  it(
    "a queued done keeps a landed item's commit, and a queued done --commit replaces it (RISA-3701)",
    async () => {
      const landed = git(side.dir, "rev-parse", "--short", "HEAD");
      expect((await backlog(["done", "B-1", "B-2", "--commit", "HEAD"])).status).toBe(0);
      const wt = join(side.dir, "..", "wt");
      git(side.dir, "worktree", "add", "-q", "-b", "hotfix/gate", wt);
      git(wt, "commit", "-q", "--allow-empty", "-m", "on the branch only");
      const head = git(wt, "rev-parse", "--short", "HEAD");
      for (const args of [
        ["done", "B-1", "B-3"],
        ["done", "B-2", "--commit", "HEAD"],
      ])
        expect((await backlog(args, { env: down, cwd: wt })).out).toMatch(/^queued f\d+: /);
      setClock(T0 + 60);
      const r = await backlog(["list"]);
      expect(r.status, r.err).toBe(0);
      expect(entryFiles()).toEqual([]);
      const commits = Object.fromEntries(hubItems().map((/** @type {any} */ x) => [x.id, x.commit]));
      expect(commits).toEqual({ "B-1": landed, "B-2": head, "B-3": head });
    },
    scaledWait(120_000),
  );

  it(
    "numbers only rise; a queue folder made again starts at f1 under a new id, stored, not answered already",
    async () => {
      for (const word of ["one", "two", "three"])
        expect((await backlog(["note", "B-1", word])).out).toBe("noted B-1");
      expect((await backlog(["note", "B-1", "four"], { env: down })).out).toMatch(/^queued f4: /);
      setClock(T0 + 60);
      expect((await backlog(["list"])).err).toBe("backlog: filed 1 queued (f4)");
      rmSync(side.queue, { recursive: true });
      expect((await backlog(["note", "B-1", "five"], { env: down })).out).toMatch(/^queued f1: /);
      setClock(T0 + 120);
      expect((await backlog(["list"])).err).toBe("backlog: filed 1 queued (f1)");
      expect(notesOf("B-1")).toMatch(/one[\s\S]*two[\s\S]*three[\s\S]*four[\s\S]*five/);
    },
    scaledWait(180_000),
  );

  it(
    "a backlog lock held elsewhere doesn't stop a filing",
    async () => {
      const lock = join(side.dir, ".git", "sample-backlog.lock");
      mkdirSync(lock);
      expect(await backlog(["note", "B-1", "through the lock"])).toMatchObject({
        status: 0,
        out: "noted B-1",
      });
      expect(existsSync(lock)).toBe(true);
    },
    scaledWait(60_000),
  );
});

describe("the queue's entries", () => {
  it(
    "twenty puts from parallel processes take twenty numbers",
    async () => {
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
    },
    scaledWait(60_000),
  );

  it(
    "a put killed before its link leaves no entry; an unreadable entry stops the drain there",
    async () => {
      const script = `import { put } from ${JSON.stringify(QUEUE_MODULE)}; put(process.argv[1], { argv: ["note", "B-1", "x"] }, { beforeLink: () => process.kill(process.pid, "SIGKILL") });`;
      const k = runGroup("node", ["--input-type=module", "-e", script, side.queue], { encoding: "utf8" });
      expect(k.signal ?? k.status).not.toBe(0);
      expect(entryFiles()).toEqual([]);
      writeFileSync(join(side.queue, "f1.json"), "{ half an entr");
      expect(put(side.queue, entry(["note", "B-1", "after the bad one"]))).toBe(2);
      const r = await backlog(["list"]);
      expect(r.err).toMatch(/f1\.json can't be read/);
      expect(notesOf("B-1")).not.toContain("after the bad one");
      expect(entryFiles()).toEqual(["f1.json", "f2.json"]);
    },
    scaledWait(60_000),
  );

  it(
    "a put paused before its link holds its number: another put and a drain wait, then both are stored",
    async () => {
      const script = `import { writeFileSync } from "node:fs"; import { put } from ${JSON.stringify(QUEUE_MODULE)}; writeFileSync(process.argv[2], ""); console.log(put(process.argv[1], { argv: ["note", "B-1", "the quick one"], by: "keeper", date: "2026-11-20", branch: "dev", head: "", commit: null, at: new Date().toISOString() }));`;
      const asking = join(side.dir, "..", "asking");
      const pause = (/** @type {number} */ ms) =>
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
      /** @type {any} */
      let other;
      const n = put(side.queue, entry(["note", "B-1", "the paused one"]), {
        beforeLink: () => {
          if (other) return;
          other = spawnGroup("node", ["--input-type=module", "-e", script, side.queue, asking]);
          let out = "";
          other.stdout.on("data", (/** @type {any} */ d) => (out += d));
          other.done = new Promise((done) => other.on("close", () => done(out.trim())));
          // Held until the other is about to ask for a number, and a moment on.
          const until = Date.now() + scaledWait(20_000);
          while (!existsSync(asking) && Date.now() < until) pause(20);
          pause(200);
        },
      });
      expect(n).toBe(1);
      return other.done.then(async (/** @type {string} */ quick) => {
        expect(quick).toBe("2");
        expect(entryFiles()).toEqual(["f1.json", "f2.json"]);
        expect((await backlog(["list"])).err).toBe("backlog: filed 2 queued (f1, f2)");
        expect(notesOf("B-1")).toMatch(/the paused one[\s\S]*the quick one/);
      });
    },
    scaledWait(60_000),
  );

  it(
    "a drain that files an entry right after its link leaves it filed once, under the number put returns",
    async () => {
      const n = put(side.queue, entry(["note", "B-1", "filed at once"]), {
        afterLink: (linked) => {
          expect(linked).toBe(1);
          expect(backlogSync(["list"]).err).toBe("backlog: filed 1 queued (f1)");
        },
      });
      expect(n).toBe(1);
      expect(entryFiles()).toEqual([]);
      expect((await backlog(["list"])).err).toBe("");
      expect(notesOf("B-1").match(/filed at once/g)).toHaveLength(1);
    },
    scaledWait(60_000),
  );

  it(
    "the 201st unfiled entry is refused in one line, exit 1",
    async () => {
      for (let i = 0; i < 200; i++) put(side.queue, entry(["note", "B-1", `n${i}`]));
      const r = await backlog(["note", "B-1", "one too many"], { env: down });
      expect(r.status).toBe(1);
      expect(r.err.split("\n")).toHaveLength(1);
      expect(entryFiles()).toHaveLength(200);
    },
    scaledWait(60_000),
  );
});

describe("draining", () => {
  it(
    "two started together with the hub up are both stored once; a dead holder's lock is taken over",
    async () => {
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
    },
    scaledWait(120_000),
  );

  it(
    "a live drain holder is never taken over, however old its lock: a filing queues behind it and is filed once it ends",
    async () => {
      mkdirSync(side.queue, { recursive: true });
      const holder = spawnGroup("sleep", ["300"]);
      const lock = join(side.queue, ".draining");
      writeFileSync(lock, `${holder.pid}\n`);
      const old = new Date(Date.now() - 120_000);
      utimesSync(lock, old, old);
      // One command waits its full lock wait (a short one here): the order of filing is the
      // hub-down case's.
      expect(
        (await backlog(["note", "B-1", "first"], { env: { RISA_BACKLOG_QUEUE_WAIT_MS: "300" } })).out,
      ).toBe("queued f1: note B-1 first (another filing is running; filed with the next)");
      expect(readFileSync(lock, "utf8").trim()).toBe(String(holder.pid));
      const ended = new Promise((done) => holder.on("exit", done));
      holder.stopGroup();
      await ended;
      expect((await backlog(["list"])).err).toBe("backlog: filed 1 queued (f1)");
      expect(notesOf("B-1").match(/first/g)).toHaveLength(1);
    },
    scaledWait(120_000),
  );

  it(
    "a refused entry is marked, told once, listed by doctor, the rest filed, and gone after seven days",
    async () => {
      // A child: a refused entry is told of only once the command that queued it is gone.
      expect((await backlogChild(["set", "B-2", "prd=gone"], { env: down })).out).toMatch(/^queued f1: /);
      for (const args of [
        ["add", "bug", "Gate creaks in the wind at night"],
        ["note", "B-1", "after the refused one"],
      ])
        expect((await backlog(args, { env: down })).out).toMatch(/^queued f[23]: /);
      setClock(T0 + 60);
      const r = await backlog(["list"]);
      expect(r.status, r.err).toBe(0);
      expect(r.err).toMatch(/^backlog: filed 2 queued \(f2 as B-4, f3\)$/m);
      expect(refused(side.queue).map((e) => e.n)).toEqual([1]);
      const told = toldOnHub();
      expect(told).toHaveLength(1);
      expect(told[0].text).toMatch(
        /^backlog: queued while the hub was down, then refused: f1 set B-2 prd=gone \(.+\)$/,
      );
      expect(notesOf("B-4")).toMatch(/Looks like: B-1 /);
      expect(notesOf("B-1")).toContain("after the refused one");
      const doc = await backlog(["doctor"]);
      expect(doc.out).toMatch(/^f1 .*set B-2 prd=gone/m);
      expect(toldOnHub()).toHaveLength(1);
      setClock(T0 + 8 * DAY);
      expect((await backlog(["doctor"])).out).not.toMatch(/^f1 /m);
      expect(entryFiles()).toEqual([]);
      // With the hub up the same set fails as today and tells nobody.
      const now = await backlog(["set", "B-2", "prd=gone"]);
      expect(now.status).toBe(1);
      expect(toldOnHub()).toHaveLength(1);
      expect(entryFiles()).toEqual([]);
    },
    scaledWait(180_000),
  );
});

describe("a refused entry whose command ran it elsewhere", () => {
  it(
    "a command that stopped waiting leaves it refused, told once it's gone and listed by doctor",
    async () => {
      const owner = spawnGroup("sleep", ["300"]);
      put(side.queue, { ...entry(["set", "B-2", "prd=gone"]), pid: owner.pid });
      const r = await backlog(["list"]);
      expect(r.status, r.err).toBe(0);
      expect(refused(side.queue).map((e) => [e.n, e.told])).toEqual([[1, false]]);
      // Its command still runs: the outcome is its to report, nobody told yet.
      expect(toldOnHub()).toEqual([]);
      const ended = new Promise((done) => owner.on("exit", done));
      owner.stopGroup();
      await ended;
      expect((await backlog(["list"])).status).toBe(0);
      const told = toldOnHub();
      expect(told).toHaveLength(1);
      expect(told[0].text).toMatch(/refused: f1 set B-2 prd=gone \(/);
      expect((await backlog(["doctor"])).out).toMatch(/^f1 .*set B-2 prd=gone/m);
      expect(toldOnHub()).toHaveLength(1);
    },
    scaledWait(120_000),
  );

  it(
    "a command still waiting while another drains gets its own error and nobody is told",
    async () => {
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
      for (const r of notes)
        expect({ status: r.status, out: r.out }).toEqual({ status: 0, out: "noted B-1" });
      expect(entryFiles()).toEqual([]);
      expect(toldOnHub()).toEqual([]);
    },
    scaledWait(120_000),
  );

  it(
    "a command whose entry another drain refused tells nobody from its own drain, before it takes the outcome",
    async () => {
      mkdirSync(side.queue, { recursive: true });
      const holder = spawnGroup("sleep", ["300"]);
      writeFileSync(join(side.queue, ".draining"), `${holder.pid}\n`);
      // An entry already waits: the command loads its sender, as one started second does.
      put(side.queue, entry(["note", "B-1", "queued before"]));
      const run = backlogChild(["set", "B-2", "prd=gone"]);
      for (let i = 0; i < 600 && entryFiles().length < 2; i++) await new Promise((r) => setTimeout(r, 50));
      expect(entryFiles()).toEqual(["f1.json", "f2.json"]);
      // Another command's drain ran it while this one waited: refused, the outcome left for it.
      markRefused(side.queue, 2, "no PRD gone", T0 * 1000);
      putResult(side.queue, 2, { error: "no PRD gone" });
      const ended = new Promise((done) => holder.on("exit", done));
      holder.stopGroup();
      await ended;
      const r = await run;
      expect({ status: r.status, err: r.err }).toMatchObject({
        status: 1,
        err: expect.stringMatching(/gone/),
      });
      expect(toldOnHub()).toEqual([]);
      expect(entryFiles()).toEqual([]);
      expect(notesOf("B-1")).toContain("queued before");
    },
    scaledWait(120_000),
  );
});

describe("the message of refused entries", () => {
  it("fits a message however long the entries are, naming the first and counting the rest", () => {
    const long = (/** @type {number} */ n) => ({
      ...entry(["note", `B-${n}`, "mud ".repeat(900)]),
      n,
      refused: `no item B-${n}`,
    });
    const one = refusedText([long(1)]);
    expect(one.length).toBeLessThan(2_000);
    expect(one).toMatch(/f1 note B-1 mud .*\(no item B-1\)/);
    const many = refusedText(Array.from({ length: 40 }, (_, i) => long(i + 1)));
    expect(many.length).toBeLessThan(2_000);
    expect(many).toContain("and 35 more");
  });
});
