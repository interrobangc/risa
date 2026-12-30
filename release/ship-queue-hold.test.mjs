// The ship's merge-back keeps its place in the landing queue (release/ship.ts, landing-queue-2
// slice 2): ship() in this process against a throwaway repo with a bare origin and fake CI, as
// release/ship-queue.test.mjs runs it, the queue on a file (RISA_LAND_QUEUE_FILE). A lease
// passes in about two seconds: every queue call runs on a clock SPEED times fast (this
// process's through the call's `now`, each child's through a preloaded Date.now), and a git
// stub on PATH logs the merge-back's fetch, merge and push and, where a case is about the lease,
// makes them slow, so they outlast one together. Each case starts from a copy of one repo with
// the version tagged and not merged back. Projects, branches and machines are fictional.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LINE_LEASE_MS as LEASE_MS } from "../loops/queueing/door.ts";
import { lineInFile } from "../loops/landing/land-line.ts";
import { childEnv } from "../loops/test-support/test-env.mjs";
import { scaledWait } from "../loops/test-support/test-limits.mjs";
import { copyFixture, removeTemp, runGroup, spawnGroup, tempDir } from "../loops/test-support/test-temp.mjs";
import { bumpChangelog, ship } from "./ship.ts";

const CLI = fileURLToPath(new URL("../loops/landing/land-queue-cli.ts", import.meta.url));
const PKG = (/** @type {string} */ v) =>
  `{\n  "name": "sample-tool",\n  "version": "${v}",\n  "private": true\n}\n`;
const CHANGELOG = "# Changelog\n\n## Unreleased\n\n- A sample change.\n\n## v0.2.0\n\n- An older one.\n";
const PROJECT = "galley";
const VERSION = "0.2.1";
const BRANCH = `release/v${VERSION}`;
/**
 * A lease in real time: 2 s, longer on a busy machine (scaledWait). A hold child (a node
 * process) takes about 0.5 s to start alone and past 1 s under load; a lease shorter than
 * that drops the ship's entry before its hold's first renew (RISA-3326, RISA-2978: 0.6 s at
 * a fixed 200 times fast).
 */
const LEASE_REAL_MS = scaledWait(2_000);
const SPEED = LEASE_MS / LEASE_REAL_MS;
/** Each slow git call: three of them outlast a lease. */
const SLOW_S = (LEASE_REAL_MS / 1000) * 0.4;
const START = Date.now();
const clock = () => new Date(START + (Date.now() - START) * SPEED).toISOString();
/** CMD ARGS through runGroup (a time limit, its process group killed): its stdout, trimmed; a failure throws. */
const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
  const r = runGroup(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], limit: 60 });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: exit ${r.status}: ${r.stderr}`);
  return String(r.stdout).trim();
};
const REAL_GIT = run("sh", ["-c", "command -v git"]);

let root = "",
  repo = "",
  origin = "",
  file = "",
  mark = "",
  slow = "",
  gitLog = "",
  template = "";
/** @type {string[]} */
let out = [];
/** @type {any} */
let write;
const savedPath = process.env.PATH;
const savedCap = process.env.RISA_LAND_QUEUE_CAP;

const git = (/** @type {string[]} */ ...a) => run(REAL_GIT, ["-C", repo, ...a]);
const bare = (/** @type {string[]} */ ...a) => run(REAL_GIT, ["-C", origin, ...a]);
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
/** A commit pushed to origin's main from another clone (a landing's). */
const elsewhere = (/** @type {Record<string, string>} */ files, /** @type {string} */ msg) => {
  const other = join(root, `other-${Math.random().toString(36).slice(2)}`);
  run(REAL_GIT, ["clone", "-q", origin, other]);
  put(other, files);
  const o = (/** @type {string[]} */ ...a) =>
    run(REAL_GIT, ["-C", other, "-c", "user.name=o", "-c", "user.email=o@example.com", ...a]);
  o("add", "-A");
  o("commit", "-qm", msg);
  o("push", "-q", "origin", "main");
  return bare("rev-parse", "main");
};
const entries = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).entries : []);
/** The git calls the merge-back made, in order. */
const gitCalls = () => (existsSync(gitLog) ? readFileSync(gitLog, "utf8").trim().split("\n") : []);
/** The hold children of this process still running. */
const holds = () =>
  run("ps", ["-A", "-o", "args="])
    .split("\n")
    .filter((l) => l.includes("land-queue-cli.ts hold") && l.includes(`--pid ${process.pid} `));

/** The env of the ship's queue and of each child: the fast clock preloaded. */
const envOf = () =>
  childEnv({
    PATH: savedPath,
    HOME: join(root, "home"),
    RISA_MACHINE_CONFIG: join(root, "machine.json"),
    RISA_MACHINE_NAME: "galley-mac",
    RISA_INBOX_STORE: join(root, "store"),
    RISA_LAND_QUEUE_FILE: file,
    RISA_LAND_QUEUE_POLL: "0.02",
    RISA_LAND_QUEUE_CAP: "600",
    NODE_OPTIONS: `--import=${pathToFileURL(join(root, "clock.mjs")).href}`,
    SHIP_HOLD_CLOCK: `${START},${SPEED}`,
  });

/**
 * The queue on FILE on the fast clock, each call recorded (op, edit, args, result) after
 * BEFORE (given the call and the queue) has run. The git log starts at the ship's join; the
 * slow git at its join SLOWFROM, never without one.
 * @param {(c: { edit?: string, args?: any }, queue: (edit: string, args: any) => any) => void} [before]
 */
const recorder = (before = () => {}, slowFrom = 0) => {
  let joins = 0;
  const raw = lineInFile(file);
  const queue = (/** @type {string} */ edit, /** @type {any} */ args) =>
    raw("landing.edit", { project: PROJECT, edit, args, now: clock() });
  /** @type {any[]} */
  const calls = [];
  const call = (/** @type {string} */ op, /** @type {any} */ args) => {
    const c = { op, edit: args?.edit, args: args?.args, at: clock(), result: undefined };
    before(c, queue);
    if (c.edit === "join") writeFileSync(mark, "");
    if (c.edit === "join" && ++joins === slowFrom) writeFileSync(slow, "");
    c.result = raw(op, op.startsWith("landing.") ? { ...args, now: clock() } : args);
    calls.push(c);
    return c.result;
  };
  return { calls, call, queue };
};

/** The queue's fields over shipQueue's; a tagged version asks nothing of CI. */
const depsOf = (/** @type {Function} */ call) =>
  /** @type {any} */ ({
    cwd: () => repo,
    queue: { project: PROJECT, log: () => {}, env: envOf(), call },
  });

/** ship() with the git stub on PATH. */
const shipping = async (/** @type {Function} */ call) => {
  process.env.PATH = `${join(root, "bin")}:${savedPath}`;
  try {
    return await ship(VERSION, depsOf(call));
  } finally {
    process.env.PATH = savedPath;
  }
};

beforeAll(() => {
  template = realpathSync(tempDir("ship-hold-tagged-"));
  repo = join(template, "repo");
  origin = join(template, "origin.git");
  put(template, {
    "home/.keep": "",
    "store/.keep": "",
    "clock.mjs":
      "const real = Date.now.bind(Date);\n" +
      'const [start, speed] = (process.env.SHIP_HOLD_CLOCK ?? "").split(",").map(Number);\n' +
      "if (speed > 0) Date.now = () => start + (real() - start) * speed;\n",
  });
  run(REAL_GIT, ["init", "-q", "--bare", "-b", "main", origin]);
  run(REAL_GIT, ["init", "-q", "-b", "main", repo]);
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  git("config", "core.hooksPath", "/dev/null");
  git("remote", "add", "origin", origin);
  commit(
    { "package.json": PKG("0.2.0"), "CHANGELOG.md": CHANGELOG, "src/a.mjs": "2\n" },
    "chore(release): v0.2.0",
  );
  git("push", "-q", "origin", "main");
  git("switch", "-q", "--detach");
  commit(
    { "package.json": PKG(VERSION), "CHANGELOG.md": bumpChangelog(CHANGELOG, VERSION) },
    `chore(release): v${VERSION}`,
  );
  git("tag", "-a", `v${VERSION}`, "-m", `v${VERSION}`);
  git("push", "-q", "origin", `HEAD:refs/heads/${BRANCH}`, `v${VERSION}`);
  git("switch", "-q", "main");
});
afterAll(() => {
  if (template) removeTemp(template);
});
beforeEach(() => {
  root = copyFixture(template, "ship-hold-", ["repo"]);
  repo = join(root, "repo");
  origin = join(root, "origin.git");
  file = join(root, "queue.json");
  mark = join(root, "joined");
  slow = join(root, "slow");
  gitLog = join(root, "git.log");
  process.env.RISA_LAND_QUEUE_CAP = "600";
  put(root, {
    "bin/git":
      "#!/bin/bash\n" +
      `if [ -e '${mark}' ]; then case "$1" in fetch|merge|push) echo "$1" >> '${gitLog}'; [ -e '${slow}' ] && sleep ${SLOW_S};; esac; fi\n` +
      `exec '${REAL_GIT}' "$@"\n`,
  });
  chmodSync(join(root, "bin", "git"), 0o755);
  out = [];
  write = process.stdout.write;
  process.stdout.write = /** @type {any} */ ((/** @type {string} */ s) => out.push(s));
});
afterEach(() => {
  process.stdout.write = write;
  process.env.PATH = savedPath;
  if (savedCap === undefined) delete process.env.RISA_LAND_QUEUE_CAP;
  else process.env.RISA_LAND_QUEUE_CAP = savedCap;
  removeTemp(root);
});

const shipJoins = (/** @type {any[]} */ calls) => calls.filter((c) => c.edit === "join");
const noShipEntry = () => entries().filter((/** @type {any} */ e) => e.kind === "ship");

describe("the ship's merge-back holds its place", () => {
  it("keeps its entry through git calls longer than a lease: a landing joining meanwhile is the head only after its leave", async () => {
    const before = bare("rev-parse", "main");
    /** @type {any} */
    let other = null;
    const rec = recorder((c) => {
      if (c.edit === "join" && !other)
        other = spawnGroup(process.execPath, [CLI, "enter", "--branch", "prd/sample", "--project", PROJECT], {
          env: { ...envOf(), RISA_MACHINE_NAME: "other-mac" },
          stdio: ["ignore", "pipe", "pipe"],
          limit: 60,
        });
    }, 1);
    await shipping(rec.call);
    const left = rec.calls.find((c) => c.edit === "leave");
    expect(left.result).toEqual({ left: true });
    expect(holds()).toEqual([]);

    // The other landing is the head once the merge-back left, never before.
    const code = await new Promise((r) => other.once("exit", r));
    expect(code).toBe(0);
    const sample = entries().find((/** @type {any} */ e) => e.branch === "prd/sample");
    expect(sample.enqueuedAt < left.at).toBe(true);
    expect(sample.headAt >= left.at).toBe(true);

    expect(gitCalls()).toEqual(["fetch", "merge", "push"]);
    expect(bare("log", "-1", "--format=%P", "main")).toBe(`${before} ${bare("rev-parse", BRANCH)}`);
    expect(noShipEntry()).toEqual([]);
  });

  it("joins again with a new hold when its entry is deleted before the push, merges again and pushes once as the head", async () => {
    const before = bare("rev-parse", "main");
    let renews = 0;
    const rec = recorder((c, queue) => {
      // The first renew from this process is the place check before the push.
      if (c.edit === "renew" && ++renews === 1) queue("leave", { id: c.args.id });
    }, 2);
    await shipping(rec.call);
    const [first, second] = shipJoins(rec.calls).map((c) => c.result.id);
    expect(shipJoins(rec.calls)).toHaveLength(2);
    expect(second).not.toBe(first);
    expect(out.join("")).toContain(`${BRANCH}'s entry left the landing queue before its push: joining again`);
    expect(gitCalls()).toEqual(["fetch", "merge", "fetch", "merge", "push"]);
    const committed = rec.calls.filter((c) => c.edit === "commit");
    expect(committed.map((c) => [c.args.id, c.result.place])).toEqual([[second, 0]]);
    // The new entry outlived its push (longer than a lease): its hold kept it.
    expect(rec.calls.filter((c) => c.edit === "leave").map((c) => [c.args.id, c.result])).toEqual([
      [second, { left: true }],
    ]);
    expect(bare("log", "-1", "--format=%P", "main")).toBe(`${before} ${bare("rev-parse", BRANCH)}`);
    expect(holds()).toEqual([]);
    expect(noShipEntry()).toEqual([]);
  });

  it("waits when a hot entry passes it before the push, then merges again and pushes once", async () => {
    let hot = 0;
    let landed = "";
    const rec = recorder((c, queue) => {
      if (c.edit !== "renew") return;
      if (hot) {
        // A later renew (the ship waiting for the head again): the hot entry has landed.
        queue("leave", { id: hot });
        return;
      }
      // The ship's first renew after its merge is its place check before the push. The hot
      // commit reaches origin first, then the hot entry joins just before the call: it is
      // never left unrenewed for a lease (about two seconds on the fast clock) while the
      // other clone pushes, so the place check always sees it (RISA-2202).
      if (!gitCalls().includes("merge")) return;
      landed = elsewhere({ "src/oven.mjs": "hot\n" }, "fix: a hot fix");
      hot = queue("join", {
        branch: "hotfix/oven",
        kind: "land",
        machine: "other-mac",
        hot: true,
        hotBy: "user",
      }).id;
    });
    await shipping(rec.call);
    expect(out.join("")).toContain(
      `${BRANCH} is no longer the head of the landing queue: waiting for the head again`,
    );
    expect(gitCalls()).toEqual(["fetch", "merge", "fetch", "merge", "push"]);
    const ids = shipJoins(rec.calls).map((c) => c.result.id);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
    expect(rec.calls.filter((c) => c.edit === "commit").map((c) => c.result.place)).toEqual([0]);
    expect(bare("log", "-1", "--format=%P", "main")).toBe(`${landed} ${bare("rev-parse", BRANCH)}`);
    expect(bare("show", "main:src/oven.mjs")).toBe("hot");
    expect(holds()).toEqual([]);
    expect(noShipEntry()).toEqual([]);
  });

  it("stops its hold and leaves the queue when the merge-back fails", async () => {
    let moved = "";
    const rec = recorder((c) => {
      if (c.edit === "join") moved = elsewhere({ "package.json": PKG("0.2.0-next") }, "chore: a pin");
    });
    const err = await shipping(rec.call).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain(`didn't merge back into main (a conflict in package.json)`);
    expect(gitCalls().slice(0, 2)).toEqual(["fetch", "merge"]);
    expect(gitCalls()).not.toContain("push");
    expect(rec.calls.filter((c) => c.edit === "leave").map((c) => c.result)).toEqual([{ left: true }]);
    expect(holds()).toEqual([]);
    expect(entries()).toEqual([]);
    expect(bare("rev-parse", "main")).toBe(moved);
  });
});
