// The wave's landing by code (fix-lander slice 6): the PR, Codex's verdict, the landing and the
// work after it, through loops/dispatch/lander.ts stepWave and doJob with the land seam, on a throwaway
// repo whose slices are already merged into the topic branch, an in-memory hub, fake `risa`
// commands, fake jobs and a temp run log. All fictional: a bakery project, topic `crust`.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import * as landSeam from "./lander-land.ts";
import { applyResult, newWave } from "./lander-plan.ts";
import { readWave, writeWave } from "./lander-store.ts";
import { doJob, stepWave } from "./lander.ts";
import { frontDoor } from "../commands/launch.ts";
import { appendEvent } from "../landing/run-log.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

const FRONT = frontDoor(join(dirname(fileURLToPath(import.meta.url)), "..", "..")).join(" ");
const T0 = Date.parse("2026-12-04T09:00:00.000Z");
const iso = (/** @type {number} */ t) => new Date(t).toISOString();
const GIT_ENV = {
  GIT_AUTHOR_NAME: "Baker",
  GIT_AUTHOR_EMAIL: "baker@example.test",
  GIT_COMMITTER_NAME: "Baker",
  GIT_COMMITTER_EMAIL: "baker@example.test",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
const PR_URL = "https://git.example.test/bakery/pull/7";

const git = (/** @type {string} */ cwd, /** @type {string[]} */ args) => {
  const r = runGroup("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
  return { status: r.status, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
};
const gitOut = (/** @type {string} */ cwd, /** @type {string[]} */ args) => git(cwd, args).stdout.trim();

/** The hub's records.put and records.list, in memory. */
function memoryHub() {
  /** @type {Map<string, { kind: string, key: string, record: string }>} */
  const rows = new Map();
  return (/** @type {string} */ op, /** @type {any} */ a) => {
    if (op === "records.put") {
      rows.set(`${a.kind}\0${a.key}`, { kind: a.kind, key: a.key, record: JSON.stringify(a.record) });
      return { written: true };
    }
    if (op === "records.list")
      return [...rows.values()]
        .filter((r) => r.kind === a.kind)
        .sort((x, y) => (x.key < y.key ? -1 : 1))
        .map((r) => ({ key: r.key, record: JSON.parse(r.record) }));
    throw new Error(`no hub op ${op}`);
  };
}

const PLAN = `# Plan: crust

## Status

**Wave 0:** nothing.

| Slice | Wave | State  | Merge into \`prd/crust\` |
| ----- | ---- | ------ | ---------------------- |
| 1     | 1    | merged | —                      |
| 2     | 1    | merged | —                      |

## Slice 1: loaf 1
`;

let projects = 0;
const NO_PLAN = "no plan for crust in the store or the repo: plans pull crust --new\n";
const STATUS = { false: [0, "in the repo\n"], true: [1, "unsaved: status\n"], none: [1, NO_PLAN], fail: [2] };

/**
 * A bakery repo whose two slices are merged into prd/crust (in .loops/crust), their worktrees
 * still there, and a wave record with both slices done. EXT: the slices' file extension
 * (".md" makes the wave Markdown only). The project's config is a file RISA_CONFIG names (not
 * a risa.json), with TRUNK (default main) and PLANS (the plans folder, default plans). STORE:
 * the topic's plan is store-backed (`plans status` answers `unsaved: status`; STATUS's [exit, stdout]: "none" no plan, "fail" stderr only, RISA-3911).
 * @param {{ ext?: string, trunk?: string, plans?: string, store?: boolean | "none" | "fail" }} [o]
 */
function fixture(o = {}) {
  const root = testTempDir("lander-land-");
  const main = join(root, "bakery");
  const trunk = o.trunk ?? "main";
  const plans = o.plans ?? "plans";
  const base = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const configFile = join(root, "config", "bakery.json");
  mkdirSync(dirname(configFile));
  writeFileSync(
    configFile,
    JSON.stringify({
      ...base,
      paths: { ...base.paths, plans },
      branches: { ...base.branches, trunk, protected: ["release"] },
    }),
  );
  mkdirSync(join(main, plans), { recursive: true });
  git(main, ["init", "-q", "-b", trunk]);
  writeFileSync(join(main, "README.md"), "bakery\n");
  writeFileSync(join(main, ".gitignore"), ".loops/\n");
  writeFileSync(join(main, plans, "crust-plan.md"), PLAN);
  git(main, ["add", "-A"]);
  git(main, ["commit", "-q", "-m", "init"]);
  git(main, ["branch", "prd/crust"]);
  const topicDir = join(main, ".loops", "crust");
  git(main, ["worktree", "add", "-q", topicDir, "prd/crust"]);
  const sliceDir = (/** @type {number} */ n) => join(main, ".loops", `crust-${n}`);
  const project = `bakery${++projects}`;
  const wave = newWave({
    project,
    topic: "crust",
    wave: 1,
    slices: [1, 2].map((n) => ({ n, id: `BAKE-${n}`, title: `loaf ${n}` })),
    machine: "oven-a",
    now: T0,
  });
  for (const s of wave.slices) {
    const dir = sliceDir(s.n);
    git(main, ["worktree", "add", "-q", "-b", `slice/crust/${s.n}`, dir, "prd/crust"]);
    writeFileSync(join(dir, `loaf-${s.n}${o.ext ?? ".txt"}`), `loaf ${s.n}\n`);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", `loaf ${s.n}`]);
    s.head = gitOut(dir, ["rev-parse", "HEAD"]);
    git(topicDir, ["merge", "-q", "--no-ff", "-m", `fix(crust): loaf ${s.n}`, s.head]);
    s.mergeSha = gitOut(topicDir, ["rev-parse", "HEAD"]);
    s.state = "done";
  }
  const env = {
    ...process.env,
    ...GIT_ENV,
    RISA_HUB_URL: "",
    RISA_MACHINE_CONFIG: "",
    RISA_MACHINE_NAME: "oven-a",
    RISA_LANDER_DIR: join(root, "lander"),
    RISA_SESSIONS_DIR: join(root, "sessions"),
    RISA_JOBS_DIR: join(root, "jobs"),
    RISA_WATCH_DIR: join(root, "watch"),
    RISA_RUN_LOG: join(root, "run-log.jsonl"),
    RISA_CONFIG: configFile,
  };
  const hub = { env, dir: join(root, "hub-cache"), log: () => {}, hub: memoryHub() };
  writeWave(wave, hub);
  /** @type {string[][]} */
  const runs = [];
  /** @type {{ id: string, label: string, cmd: string[], cwd: string }[]} */
  const started = [];
  /** @type {Record<string, { id: string, state: string, exit?: number }>} */
  const jobs = {};
  /** @type {{ id: string, kind: string, topic: string, text: string }[]} */
  const asks = [];
  /** @type {Record<number, any>} */
  const reviews = {};
  /** @type {{ crash?: string }} */
  const inject = {};
  let t = T0 + 60_000;
  const deps = /** @type {any} */ ({
    env,
    now: () => (t += 1000),
    log: () => {},
    mainDir: main,
    project,
    machine: "oven-a",
    topicDir: () => topicDir,
    sliceDir: (/** @type {string} */ _t, /** @type {number} */ n) => sliceDir(n),
    run: (/** @type {string[]} */ args) => {
      runs.push(args);
      const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
      const [code, said = ""] = STATUS[`${o.store ?? false}`];
      if (args.slice(0, 3).join(" ") === "backlog plans status")
        return { status: code, stdout: said, stderr: code > 1 ? "base unreadable" : "" };
      if (args[0] === "backlog" && args[1] === "prd")
        return ok(JSON.stringify({ topic: "crust", flags: ["standing", "lander"] }));
      if (args[0] === "pr") return ok(`pushed prd/crust\nopened ${PR_URL}\n`);
      if (args[0] === "ask") {
        const id = `a${asks.length + 40}`;
        asks.push({ id, kind: "report", topic: args[2], text: args[4] });
        if (inject.crash === "report") {
          delete inject.crash;
          throw new Error("killed after the report was filed");
        }
        return ok(`${id}\nFiled. No PushNotification for a report: only questions are pushed.\n`);
      }
      if (args[0] === "asks") return ok(JSON.stringify(asks));
      if (args[0] === "rm") {
        const r = git(main, ["worktree", "remove", "--force", join(main, ".loops", args[1])]);
        return { status: r.status, stdout: "", stderr: r.stderr };
      }
      return ok();
    },
    git: (/** @type {string[]} */ args, /** @type {string} */ cwd) => git(cwd, args),
    job: {
      start: (/** @type {any} */ a) => {
        const id = `j${started.length + 1}`;
        started.push({ id, ...a });
        return id;
      },
      list: () => Object.values(jobs),
      stop: () => {},
    },
    hub,
    seams: [
      landSeam,
      {
        facts: () => ({
          slices: Object.fromEntries(Object.entries(reviews).map(([n, r]) => [n, { review: r }])),
        }),
      },
    ],
    handlers: { review: (/** @type {any} */ s) => ({ agent: `rv${s.slice}` }) },
    judgment: [],
    watch: () => ({}),
    session: () => null,
    limitMark: () => false,
    asks: () => ({}),
    partLockMs: 5_000,
    appendEvent: (/** @type {Parameters<typeof appendEvent>} */ ...a) => {
      const wrote = appendEvent(...a);
      if (inject.crash === "event") {
        delete inject.crash;
        throw new Error("killed after the event's append");
      }
      return wrote;
    },
  });
  const read = () => readWave(project, "crust", hub);
  /** End job ID with EXIT. */
  const end = (/** @type {string} */ id, /** @type {number} */ exit) => {
    jobs[id] = { id, state: "done", exit };
  };
  /** The newest started job's command, joined, with the release's front door as `risa`. */
  const last = () => started[started.length - 1];
  const cmdOf = (/** @type {any} */ j) => j.cmd.join(" ").replace(FRONT, "risa");
  /** Append a land-end event of prd/crust, timed by the fixture's clock. */
  const landEnd = (/** @type {Record<string, any>} */ fields) =>
    appendEvent(
      env.RISA_RUN_LOG,
      "land-end",
      { branch: "prd/crust", landed: false, ...fields },
      {
        now: new Date(deps.now()),
      },
    );
  /** Run the PR's job to its end: the tick starts it, its parts run, it ends 0. */
  const throughPr = async () => {
    await stepWave("crust", deps);
    expect(cmdOf(last())).toBe("risa lander do crust pr");
    expect(await doJob("crust", "pr", deps)).toBe(0);
    end(last().id, 0);
    await stepWave("crust", deps);
  };
  const events = () =>
    existsSync(env.RISA_RUN_LOG)
      ? readFileSync(env.RISA_RUN_LOG, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  return {
    trunk,
    plans,
    main,
    topicDir,
    sliceDir,
    deps,
    read,
    runs,
    started,
    asks,
    reviews,
    inject,
    end,
    last,
    cmdOf,
    landEnd,
    throughPr,
    events,
  };
}

const openCases = (/** @type {any} */ w) =>
  w.exceptions.filter((/** @type {any} */ e) => e.state === "open").map((/** @type {any} */ e) => e.case);
const landJobs = (/** @type {ReturnType<typeof fixture>} */ f) =>
  f.started.filter((j) => f.cmdOf(j).startsWith("risa land "));

describe("the PR and Codex's verdict", () => {
  it(
    "opens the PR, then the review job; 0 lands without --no-review, 1 raises review-finding and lands nothing",
    async () => {
      for (const [exit, want] of /** @type {const} */ ([
        [0, "land"],
        [1, "review-finding"],
      ])) {
        const f = fixture();
        await f.throughPr();
        expect(f.read().landing.pr).toBe(true);
        expect(f.runs.some((a) => a.join(" ") === "pr crust -m fix(crust): wave 1 (BAKE-1, BAKE-2)")).toBe(
          true,
        );
        expect(f.cmdOf(f.last())).toBe("risa review crust --wait");
        f.end(f.last().id, exit);
        await stepWave("crust", f.deps);
        if (want === "land") {
          expect(f.cmdOf(f.last())).toBe("risa land crust -m fix(crust): wave 1 (BAKE-1, BAKE-2)");
          expect(openCases(f.read())).toEqual([]);
        } else {
          expect(openCases(f.read())).toEqual(["review-finding"]);
          expect(landJobs(f)).toEqual([]);
        }
      }
    },
    scaledWait(60_000),
  );

  it(
    "a Markdown-only wave runs no review job and lands",
    async () => {
      const f = fixture({ ext: ".md" });
      await f.throughPr();
      expect(f.started.some((j) => f.cmdOf(j).startsWith("risa review"))).toBe(false);
      expect(landJobs(f)).toHaveLength(1);
    },
    scaledWait(60_000),
  );

  it(
    "out of credits (4): each merged slice with no pass is reviewed first, then it lands with --no-review",
    async () => {
      const f = fixture();
      const w = f.read();
      f.reviews[1] = { head: w.slices[0].head, verdict: "pass", at: iso(T0) };
      await f.throughPr();
      f.end(f.last().id, 4);
      await stepWave("crust", f.deps);
      expect(f.read().landing.noReview).toBe(true);
      expect(f.read().slices.map((/** @type {any} */ s) => s.reviewAgent?.id ?? null)).toEqual([null, "rv2"]);
      expect(landJobs(f)).toEqual([]);
      f.reviews[2] = { head: w.slices[1].head, verdict: "pass", at: iso(T0) };
      await stepWave("crust", f.deps);
      expect(landJobs(f).map((j) => f.cmdOf(j))).toEqual([
        "risa land crust -m fix(crust): wave 1 (BAKE-1, BAKE-2) --no-review",
      ]);
    },
    scaledWait(60_000),
  );

  it(
    "Codex with no verdict (75) three times raises unrecognised, with no fourth job",
    async () => {
      const f = fixture();
      await f.throughPr();
      for (let i = 0; i < 3; i++) {
        f.end(f.last().id, 75);
        await stepWave("crust", f.deps);
      }
      expect(f.started.filter((j) => f.cmdOf(j).startsWith("risa review"))).toHaveLength(3);
      expect(openCases(f.read())).toEqual(["unrecognised"]);
      expect(landJobs(f)).toEqual([]);
    },
    scaledWait(60_000),
  );
});

describe("a review-finding retry pushes the topic branch first (RISA-2233)", () => {
  /** A fixture whose prd/crust is on an origin, its `risa pr` pushing for real, at an open review-finding. */
  async function toFinding() {
    const f = fixture();
    const bare = join(testTempDir("lander-origin-"), "origin.git");
    git(f.main, ["init", "-q", "--bare", bare]);
    git(f.main, ["remote", "add", "origin", bare]);
    git(f.main, ["push", "-q", "origin", "prd/crust"]);
    const run = f.deps.run;
    f.deps.run = (/** @type {string[]} */ args, /** @type {any} */ o) => {
      if (args[0] === "pr") {
        const r = git(f.main, ["push", "-q", "origin", "refs/heads/prd/crust:refs/heads/prd/crust"]);
        if (r.status !== 0) return { status: 1, stdout: "", stderr: r.stderr };
      }
      return run(args, o);
    };
    await f.throughPr();
    f.end(f.last().id, 1);
    await stepWave("crust", f.deps);
    const ex = f.read().exceptions.find((/** @type {any} */ e) => e.state === "open");
    expect(ex.case).toBe("review-finding");
    const retry = () =>
      writeWave(
        applyResult(f.read(), { kind: "resolve", exception: ex.id, by: "retry" }, {}, T0 + 3_600_000),
        f.deps.hub,
      );
    const originHead = () => gitOut(bare, ["rev-parse", "prd/crust"]);
    const commit = (/** @type {string} */ dir, /** @type {string} */ name) => {
      writeFileSync(join(dir, name), `${name}\n`);
      git(dir, ["add", "-A"]);
      git(dir, ["commit", "-q", "-m", name]);
      return gitOut(dir, ["rev-parse", "HEAD"]);
    };
    const prJobs = () => f.started.filter((j) => f.cmdOf(j) === "risa lander do crust pr").length;
    return { f, bare, retry, originHead, commit, prJobs };
  }

  it(
    "a branch one commit ahead of origin is pushed before Codex's wait runs again, which sees the new head",
    async () => {
      const { f, retry, originHead, commit, prJobs } = await toFinding();
      const fix = commit(f.topicDir, "fix.txt");
      retry();
      await stepWave("crust", f.deps);
      expect(f.cmdOf(f.last())).toBe("risa lander do crust pr");
      expect(originHead()).not.toBe(fix);
      expect(await doJob("crust", "pr", f.deps)).toBe(0);
      f.end(f.last().id, 0);
      await stepWave("crust", f.deps);
      expect(f.cmdOf(f.last())).toBe("risa review crust --wait");
      expect(originHead()).toBe(fix);
      expect(prJobs()).toBe(2);
    },
    scaledWait(60_000),
  );

  it(
    "a branch level with origin pushes nothing; a diverged one raises naming both heads and pushes nothing",
    async () => {
      const level = await toFinding();
      level.retry();
      await stepWave("crust", level.f.deps);
      expect(level.f.cmdOf(level.f.last())).toBe("risa review crust --wait");
      expect(level.prJobs()).toBe(1);

      const { f, bare, retry, originHead, commit, prJobs } = await toFinding();
      const other = join(testTempDir("lander-clone-"), "clone");
      git(f.main, ["clone", "-q", "-b", "prd/crust", bare, other]);
      const theirs = commit(other, "theirs.txt");
      git(other, ["push", "-q", "origin", "prd/crust"]);
      const ours = commit(f.topicDir, "ours.txt");
      retry();
      await stepWave("crust", f.deps);
      const ex = f.read().exceptions.find((/** @type {any} */ e) => e.state === "open");
      expect(ex.case).toBe("unrecognised");
      expect(String(ex.evidence)).toContain(ours.slice(0, 7));
      expect(String(ex.evidence)).toContain(theirs.slice(0, 7));
      expect(originHead()).toBe(theirs);
      expect(prJobs()).toBe(1);
      expect(f.started.filter((j) => f.cmdOf(j).startsWith("risa review"))).toHaveLength(1);
    },
    scaledWait(60_000),
  );
});

describe("the landing's refusals", () => {
  /** A fixture through a clean Codex verdict to its first landing job. */
  async function toLanding() {
    const f = fixture();
    await f.throughPr();
    f.end(f.last().id, 0);
    await stepWave("crust", f.deps);
    expect(landJobs(f)).toHaveLength(1);
    return f;
  }

  it(
    "stale-head runs it once more with no exception; a second raises land-refused with the cause and line",
    async () => {
      const f = await toLanding();
      f.landEnd({ exit: 1, cause: "stale-head", why: "the head moved under the gate" });
      f.end(f.last().id, 1);
      await stepWave("crust", f.deps);
      expect(landJobs(f)).toHaveLength(2);
      expect(openCases(f.read())).toEqual([]);
      f.landEnd({ exit: 1, cause: "stale-head", why: "the head moved again" });
      f.end(f.last().id, 1);
      await stepWave("crust", f.deps);
      expect(landJobs(f)).toHaveLength(2);
      const ex = f.read().exceptions.find((/** @type {any} */ e) => e.state === "open");
      expect(ex.case).toBe("land-refused");
      expect(ex.evidence).toMatchObject({ cause: "stale-head", why: "the head moved again" });
    },
    scaledWait(60_000),
  );

  it(
    "skeptic raises at once",
    async () => {
      const f = await toLanding();
      f.landEnd({ exit: 1, cause: "skeptic", why: "the skeptic said no" });
      f.end(f.last().id, 1);
      await stepWave("crust", f.deps);
      expect(landJobs(f)).toHaveLength(1);
      expect(f.read().exceptions[0]).toMatchObject({ case: "land-refused", evidence: { cause: "skeptic" } });
    },
    scaledWait(60_000),
  );

  it(
    "exit 75 runs it again three times, then raises",
    async () => {
      const f = await toLanding();
      for (let i = 0; i < 4; i++) {
        f.landEnd({ exit: 75, cause: "queue", why: "the queue couldn't answer" });
        f.end(f.last().id, 75);
        await stepWave("crust", f.deps);
      }
      expect(landJobs(f)).toHaveLength(4);
      expect(openCases(f.read())).toEqual(["land-refused"]);
    },
    scaledWait(60_000),
  );
});

describe("after the landing", () => {
  /** A fixture landed: prd/crust merged into main, the land job ended 0, the after-land job started. */
  async function landed(/** @type {Parameters<typeof fixture>[0]} */ o = {}) {
    const f = fixture(o);
    await f.throughPr();
    f.end(f.last().id, 0);
    await stepWave("crust", f.deps);
    git(f.main, ["merge", "-q", "--no-ff", "-m", "Land prd/crust", "prd/crust"]);
    f.end(f.last().id, 0);
    await stepWave("crust", f.deps);
    expect(f.cmdOf(f.last())).toBe("risa lander do crust after-land");
    return { f, sha: gitOut(f.main, ["rev-parse", f.trunk]) };
  }

  /** Each part's effect, checked once the job ended 0 and the tick recorded it. */
  async function finished(/** @type {ReturnType<typeof fixture>} */ f, /** @type {string} */ sha) {
    f.end(f.last().id, 0);
    await stepWave("crust", f.deps);
    expect(f.read().state).toBe("landed");
    expect(f.asks).toHaveLength(1);
    const text = f.asks[0].text;
    for (const want of ["BAKE-1 loaf 1", "BAKE-2 loaf 2", "PR #7", sha]) expect(text).toContain(want);
    expect(existsSync(f.sliceDir(1)) || existsSync(f.sliceDir(2))).toBe(false);
    const plan = readFileSync(join(f.topicDir, f.plans, "crust-plan.md"), "utf8");
    expect(plan).toMatch(/\| 1 +\| 1 +\| landed +\| `[0-9a-f]{7}` +\|/);
    expect(plan).toContain(`**Wave 1:** landed in ${f.trunk} as \`${sha.slice(0, 7)}\``);
    expect(gitOut(f.topicDir, ["status", "--porcelain"])).toBe("");
    expect(gitOut(f.topicDir, ["log", "-1", "--format=%s"])).toBe(
      "docs(crust): wave 1 landed (BAKE-1, BAKE-2)",
    );
    const ev = f.events().filter((e) => e.kind === "lander");
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ topic: "crust", wave: 1, slices: 2, wakes: 0 });
    expect(typeof ev[0].seconds).toBe("number");
  }

  it(
    "files one report, removes the slice worktrees, saves Status, appends one event, and the record is landed",
    async () => {
      const { f, sha } = await landed();
      expect(await doJob("crust", "after-land", f.deps)).toBe(0);
      await finished(f, sha);
    },
    scaledWait(60_000),
  );

  it(
    "a crash after the report is filed, before its line: the rerun finds it among the asks and files no second",
    async () => {
      const { f, sha } = await landed();
      f.inject.crash = "report";
      expect(await doJob("crust", "after-land", f.deps)).toBe(1);
      expect(f.asks).toHaveLength(1);
      expect(await doJob("crust", "after-land", f.deps)).toBe(0);
      await finished(f, sha);
    },
    scaledWait(60_000),
  );

  it(
    "a crash after the event's append: the rerun adds no second lander event",
    async () => {
      const { f, sha } = await landed();
      f.inject.crash = "event";
      expect(await doJob("crust", "after-land", f.deps)).toBe(1);
      expect(await doJob("crust", "after-land", f.deps)).toBe(0);
      await finished(f, sha);
    },
    scaledWait(60_000),
  );

  it(
    "a store topic's plan is saved with risa backlog plans save, not committed (RISA-2066)",
    async () => {
      const { f } = await landed({ store: true });
      const before = gitOut(f.topicDir, ["rev-parse", "HEAD"]);
      expect(await doJob("crust", "after-land", f.deps)).toBe(0);
      const saves = f.runs
        .filter((a) => a.slice(0, 3).join(" ") === "backlog plans save")
        .map((a) => a.slice(3));
      expect(saves).toEqual([
        ["crust", "-m", "docs(crust): wave 1 landed (BAKE-1, BAKE-2)", "--dir", f.topicDir],
      ]);
      expect(gitOut(f.topicDir, ["rev-parse", "HEAD"])).toBe(before);
    },
    scaledWait(60_000),
  );

  it(
    "a status of no plan (a repo plan not yet committed) commits the plan; a failed status fails the part (RISA-3911)",
    async () => {
      const { f, sha } = await landed({ store: "none" });
      expect(await doJob("crust", "after-land", f.deps)).toBe(0);
      expect(f.runs.filter((a) => a.slice(0, 3).join(" ") === "backlog plans save")).toEqual([]);
      await finished(f, sha);
      const g = (await landed({ store: "fail" })).f;
      expect(await doJob("crust", "after-land", g.deps)).toBe(1);
      expect(g.runs.filter((a) => a.slice(0, 3).join(" ") === "backlog plans save")).toEqual([]);
    },
    scaledWait(60_000),
  );

  it(
    "reads the trunk and the plans folder from the config RISA_CONFIG names (RISA-2062)",
    async () => {
      const { f, sha } = await landed({ trunk: "bake", plans: "notes/plans" });
      expect(await doJob("crust", "after-land", f.deps)).toBe(0);
      await finished(f, sha);
    },
    scaledWait(60_000),
  );
});

describe("a Codex job's reviewed head (RISA-2264)", () => {
  /**
   * The codex job's reported head and the branch's: the job starts at T0 + 10 min; EVS, given the
   * topic branch's head, are the run log's codex events.
   * @param {(head: string) => { at: number, head: string, pr?: number }[]} evs
   */
  function codexHead(evs) {
    const f = fixture();
    const wave = f.read();
    const head = gitOut(f.topicDir, ["rev-parse", "prd/crust"]);
    wave.lines.push({ part: "pr", result: `opened PR #7 ${PR_URL}` }, { job: "jc", at: iso(T0 + 600_000) });
    wave.jobs = { codex: { id: "jc" } };
    for (const e of evs(head))
      appendEvent(
        f.deps.env.RISA_RUN_LOG,
        "codex",
        { topic: "crust", pr: e.pr ?? 7, head: e.head, findings: 1 },
        { now: new Date(e.at) },
      );
    const out = landSeam.facts(wave, { jobs: { jc: { id: "jc", state: "ended", exit: 1 } } }, f.deps);
    return { head, got: out.jobs.jc.head };
  }

  it(
    "with only an earlier event (deduplicated by landing/review.sh), takes its head when it is the branch's current head",
    () => {
      const r = codexHead((head) => [{ at: T0, head }]);
      expect(r.got).toBe(r.head);
    },
    scaledWait(60_000),
  );

  it(
    "an earlier event on another head or PR leaves no head; an event after the start is preferred",
    () => {
      expect(codexHead(() => [{ at: T0, head: "0".repeat(40) }]).got).toBe(null);
      expect(codexHead((head) => [{ at: T0, head, pr: 8 }]).got).toBe(null);
      const later = "1".repeat(40);
      expect(
        codexHead((head) => [
          { at: T0, head },
          { at: T0 + 700_000, head: later },
        ]).got,
      ).toBe(later);
    },
    scaledWait(60_000),
  );
});
