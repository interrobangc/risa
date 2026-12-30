// The lander's wake (fix-lander slice 4): the wake step, resolve's five endings, the hand-back
// job and `back`, on a throwaway repo with a topic worktree and slice branches, an in-memory
// hub, fake `risa` commands, fake jobs and a fake agent runner. All fictional: a bakery
// project, topic `crust`, machines oven-a and oven-b.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { sideRuns } from "../sessions/side-session.ts";
import { realAgentJobs } from "../test-support/real-agent-jobs.ts";
import { exceptionBrief } from "./lander-exceptions.ts";
import { applyResult, newWave } from "./lander-plan.ts";
import { readBack, readWave, writeWave } from "./lander-store.ts";
import { doJob, FRONT, gatherFacts, stepWave } from "./lander.ts";
import * as wakeSeam from "./lander-wake.ts";
import { facts as landFacts } from "./lander-land.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { copyFixture, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { GIT_ENV, hubAt, shortGit as git } from "./lander-hub-fixture.ts";

const gitOut = (/** @type {string} */ cwd, /** @type {string[]} */ args) => git(cwd, args).stdout.trim();
const HERE = dirname(fileURLToPath(import.meta.url));
const T0 = Date.parse("2026-12-04T09:00:00.000Z");
const iso = (/** @type {number} */ t) => new Date(t).toISOString();
const { resolve, back } = wakeSeam.commands;

const PLAN = `# crust plan

## Status

| Slice | State   | Merge |
| ----- | ------- | ----- |
| 1     | working | —     |
| 2     | working | —     |
`;

const sliceIn = (/** @type {string} */ main, /** @type {number} */ n) => join(main, ".loops", `crust-${n}`);
/** Slice N's loaf in MAIN's worktree for it, committed as TEXT. */
const bake = (/** @type {string} */ main, /** @type {number} */ n, /** @type {string} */ text) => {
  const dir = sliceIn(main, n);
  writeFileSync(join(dir, `loaf-${n}.txt`), text);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", text.trim()]);
};
/** The folder of a bakery repo with a commit on each of slices NS: made once for each NS, then copied. */
const repos = new Map();
function bakery(/** @type {number[]} */ ns) {
  const key = ns.join();
  if (!repos.has(key)) {
    // Resolved, as git writes its paths: copyFixture finds them by this name.
    const at = realpathSync(tempDir("lander-wake-repo-"));
    const main = join(at, "bakery");
    mkdirSync(join(main, "docs", "plans"), { recursive: true });
    git(main, ["init", "-q", "-b", "main"]);
    writeFileSync(join(main, ".gitignore"), ".loops/\n");
    writeFileSync(join(main, "docs", "plans", "crust-plan.md"), PLAN);
    git(main, ["add", "-A"]);
    git(main, ["commit", "-q", "-m", "init"]);
    git(main, ["branch", "prd/crust"]);
    git(main, ["worktree", "add", "-q", join(main, ".loops", "crust"), "prd/crust"]);
    for (const n of ns) {
      git(main, ["worktree", "add", "-q", "-b", `slice/crust/${n}`, sliceIn(main, n), "prd/crust"]);
      bake(main, n, `loaf ${n}\n`);
    }
    repos.set(key, at);
  }
  return copyFixture(repos.get(key), "lander-wake-", ["bakery"]);
}

/**
 * A bakery repo: prd/crust in .loops/crust with its plan, slices in .loops/crust-<n> each
 * with a commit and a final hand-off (no check record: CHECKED adds one). A wave on the hub
 * (machine oven-a), two accounts on the machine (the current one `work`), fake effects.
 * @param {{ slices?: number[], checked?: boolean }} [o]
 */
function fixture(o = {}) {
  const ns = o.slices ?? [1];
  const root = bakery(ns);
  const main = join(root, "bakery");
  // The project config (a copy of this repo's) puts the plans in docs/plans.
  const config = JSON.parse(readFileSync(join(HERE, "..", "..", "risa.json"), "utf8"));
  config.paths.plans = "docs/plans";
  writeFileSync(join(root, "risa.json"), JSON.stringify(config));
  const topicDir = join(main, ".loops", "crust");
  const sliceDir = (/** @type {number} */ n) => sliceIn(main, n);
  /** @type {Record<number, string>} */
  const heads = {};
  const commit = (/** @type {number} */ n, /** @type {string} */ text) => {
    bake(main, n, text);
    heads[n] = gitOut(sliceDir(n), ["rev-parse", "HEAD"]);
    return heads[n];
  };
  const handoff = (/** @type {number} */ n, /** @type {string} */ head, at = T0) => {
    const dir = join(main, ".loops", ".handoffs", "crust");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${n}.json`), JSON.stringify({ at: iso(at), head, final: true }));
  };
  const check = (/** @type {number} */ n, /** @type {string} */ head) => {
    writeFileSync(join(main, ".git", "worktrees", `crust-${n}`, "bakery-checked"), `${head} quick\n`);
  };
  for (const n of ns) {
    heads[n] = gitOut(sliceDir(n), ["rev-parse", "HEAD"]);
    handoff(n, heads[n]);
    if (o.checked) check(n, heads[n]);
  }
  // The machine's accounts: `work` is current; the caller runs under another folder.
  const home = join(root, "home");
  mkdirSync(join(home, ".risa"), { recursive: true });
  writeFileSync(join(home, ".risa", "account.json"), JSON.stringify({ account: "work" }));
  const machineFile = join(root, "machine.json");
  writeFileSync(
    machineFile,
    JSON.stringify({
      repos: [],
      accounts: [
        { name: "home", dir: join(root, "claude-home") },
        { name: "work", dir: join(root, "claude-work") },
      ],
    }),
  );
  const env = {
    ...process.env,
    ...GIT_ENV,
    HOME: home,
    CLAUDE_CONFIG_DIR: join(root, "caller-claude"),
    RISA_HUB_URL: "",
    RISA_MACHINE_CONFIG: machineFile,
    RISA_MACHINE_NAME: "oven-a",
    RISA_LANDER_DIR: join(root, "lander"),
    RISA_SESSIONS_DIR: join(root, "sessions"),
    RISA_JOBS_DIR: join(root, "jobs"),
    RISA_ASKS_DIR: join(root, "asks"),
    RISA_RUN_LOG: join(root, "run-log.jsonl"),
    RISA_CONFIG: join(root, "risa.json"),
    RISA_CONFIG_FOUND: "",
  };
  const hub = hubAt(env, root);
  const wave = newWave({
    project: "bakery",
    topic: "crust",
    wave: 1,
    slices: ns.map((n) => ({ n, id: `BAKE-${n}`, title: `loaf ${n}` })),
    machine: "oven-a",
    now: T0,
  });
  writeWave(wave, hub);
  /** @type {{ args: string[], cwd?: string }[]} */
  const runs = [];
  /** @type {{ id: string, label: string, cmd: string[], cwd: string }[]} */
  const started = [];
  /** @type {any[]} */
  const agents = [];
  /** @type {string[]} */
  const stopped = [];
  /** @type {Record<string, { id: string, state: string, exit?: number }>} */
  const jobs = {};
  /** @type {string[]} */
  const lines = [];
  /** @type {Record<string, any>} */
  const asks = {};
  /** @type {Record<string, number>} */
  const fail = {};
  let t = T0 + 60_000;
  const deps = /** @type {any} */ ({
    env,
    now: () => (t += 1000),
    log: (/** @type {string} */ l) => lines.push(l),
    mainDir: main,
    project: "bakery",
    machine: "oven-a",
    topicDir: () => topicDir,
    sliceDir: (/** @type {string} */ _t, /** @type {number} */ n) => sliceDir(n),
    run: (/** @type {string[]} */ args, /** @type {any} */ opts = {}) => {
      runs.push({ args, cwd: opts.cwd });
      const key = args.slice(0, 2).join(" ");
      if (fail[key]) {
        fail[key] -= 1;
        return { status: 1, stdout: "", stderr: "failed" };
      }
      if (key === "backlog prd")
        return { status: 0, stdout: JSON.stringify({ flags: ["standing", "lander"] }), stderr: "" };
      if (key === "backlog plans" && args[2] === "status")
        return { status: 0, stdout: "in the repo\n", stderr: "" };
      return { status: 0, stdout: "", stderr: "" };
    },
    git: (/** @type {string[]} */ args, /** @type {string} */ cwd) => git(cwd, args),
    job: {
      start: (/** @type {any} */ a) => {
        const id = `j${started.length + 1}`;
        started.push({ id, ...a });
        return id;
      },
      list: () => Object.values(jobs),
      stop: (/** @type {string} */ id) => void stopped.push(id),
    },
    agent: (/** @type {any} */ a) => {
      const id = `w${agents.length + 1}`;
      agents.push({ id, ...a });
      return id;
    },
    hub,
    // The landing seam is slice 6's: its job kinds stand in, so they start as jobs.
    seams: [wakeSeam, { jobSteps: { pr: [], land: [], "after-land": [] }, facts: landFacts }],
    judgment: [],
    watch: () => ({}),
    session: () => ({ live: true, started: iso(T0 - 3_600_000) }),
    limitMark: () => false,
    asks: () => asks,
    lockMs: 0,
    partLockMs: 0,
  });
  const read = () => readWave("bakery", "crust", hub);
  /** Put an open exception of CASE on SLICE into the record. */
  const raise = (/** @type {string} */ name, /** @type {number | null} */ slice, evidence = {}) => {
    const w = applyResult(
      read(),
      { kind: "raise", case: name, slice, evidence: { head: slice ? heads[slice] : null, ...evidence } },
      {},
      (t += 1000),
    );
    writeWave(w, hub);
    return w.exceptions[w.exceptions.length - 1].id;
  };
  const end = (/** @type {string} */ id, exit = 0) => {
    jobs[id] = { id, state: exit === 0 ? "done" : "failed", exit };
  };
  const reports = () => runs.filter((r) => r.args[0] === "ask" && r.args.includes("--report"));
  const commits = (ref = "prd/crust") =>
    gitOut(topicDir, ["log", "--first-parent", "--format=%s", ref]).split("\n");
  return {
    root,
    main,
    topicDir,
    sliceDir,
    heads,
    env,
    hub,
    deps,
    wave,
    read,
    raise,
    end,
    runs,
    started,
    agents,
    stopped,
    jobs,
    lines,
    asks,
    fail,
    commit,
    handoff,
    check,
    reports,
    commits,
  };
}

const openCases = (/** @type {any} */ w) =>
  w.exceptions.filter((/** @type {any} */ e) => e.state === "open").map((/** @type {any} */ e) => e.case);

describe("the wake", () => {
  it(
    "through real jobs: a wake starts, reads live by its job and its session, and its end is collected (RISA-4773)",
    async () => {
      const f = fixture();
      f.raise("red-check", 1, { exit: 1 });
      const real = realAgentJobs(f.deps, f.root);
      await stepWave("crust", real.deps);
      const [id] = f.read().exceptions[0].wakes;
      expect(real.record(id)).toMatchObject({ state: "running", cwd: f.topicDir });
      const live = async () => (await gatherFacts(f.read(), real.deps)).agents[id]?.state;
      expect(await live()).toBe("live");
      await vi.waitFor(() => expect(sideRuns(id, real.deps.env, f.main)).toBe(true), {
        timeout: scaledWait(30_000),
        interval: 50,
      });
      await stepWave("crust", real.deps);
      expect(f.read().exceptions[0].wakes).toEqual([id]);
      real.answer(id, "looked");
      const ended = real.wait(id);
      expect(ended.status, ended.stderr).toBe(0);
      expect(sideRuns(id, real.deps.env, f.main)).toBe(false);
      expect(await live()).toBe("ended");
    },
    scaledWait(90_000),
  );

  it(
    "an open exception starts one wake: its brief, the state read, the current account's folder, this release's bin first; none more while it runs",
    async () => {
      const f = fixture();
      const id = f.raise("red-check", 1, { exit: 1 });
      await stepWave("crust", f.deps);
      await stepWave("crust", f.deps);
      expect(f.agents).toHaveLength(1);
      const a = f.agents[0];
      expect(a).toMatchObject({ label: `wake-crust-${id}`, model: "opus", cwd: f.topicDir });
      expect(a.prompt).toContain(exceptionBrief("red-check"));
      expect(a.prompt).toContain("risa lander state crust");
      for (const way of ["pass", "retry", "send-back", "drop", "ask"])
        expect(a.prompt).toContain(`risa lander resolve crust ${id} --by ${way}`);
      expect(a.env.CLAUDE_CONFIG_DIR).toBe(join(f.root, "claude-work"));
      expect(a.env.PATH.split(delimiter)[0]).toBe(join(HERE, "..", "..", "bin"));
      expect(f.read().exceptions[0].wakes).toEqual(["w1"]);
    },
    scaledWait(60_000),
  );

  describe("a wake started by a tick killed before its save (RISA-3876)", () => {
    /** F's deps with `risa job list --json` listing RECORDS (STATUS its exit). */
    const listing = (/** @type {any} */ f, /** @type {any[]} */ records, status = 0) => ({
      ...f.deps,
      run: (/** @type {string[]} */ args, /** @type {any} */ opts) =>
        args[0] === "job" && args[1] === "list"
          ? { status, stdout: status ? "" : JSON.stringify(records), stderr: status ? "hub down" : "" }
          : f.deps.run(args, opts),
    });

    it("a live record labelled for the exception and named by no exception is the wake; else one starts", () => {
      const f = fixture();
      const id = f.raise("red-check", 1, { exit: 1 });
      const step = { kind: "wake", exception: id, case: "red-check", slice: 1 };
      const label = `wake-crust-${id}`;
      const wake = (/** @type {any[]} */ records, wave = f.read()) =>
        wakeSeam.steps.wake(step, { topic: "crust", deps: listing(f, records), wave });
      expect(wake([{ id: "o1", label, state: "running" }])).toEqual({ agent: "o1" });
      expect(f.agents).toEqual([]);
      const named = f.read();
      named.exceptions[0].wakes = ["o1"];
      expect(wake([{ id: "o1", label, state: "running" }], named)).toEqual({ agent: "w1" });
      expect(wake([{ id: "o1", label, state: "done", exit: 0 }])).toEqual({ agent: "w2" });
      expect(wake([{ id: "o1", label: "wake-crust-e9", state: "running" }])).toEqual({ agent: "w3" });
      expect(f.agents).toHaveLength(3);
      expect(() =>
        wakeSeam.steps.wake(step, { topic: "crust", deps: listing(f, [], 1), wave: f.read() }),
      ).toThrow(/job list/);
      expect(f.agents).toHaveLength(3);
    });

    it(
      "a tick that started the wake but never saved: the next tick holds one wake, not two",
      async () => {
        const f = fixture();
        const id = f.raise("red-check", 1, { exit: 1 });
        /** @type {any[]} */
        const records = [];
        let calls = 0;
        const deps = listing(f, records);
        deps.agent = (/** @type {any} */ a) => {
          const agent = f.deps.agent(a);
          records.push({ id: agent, label: a.label, state: "running" });
          return agent;
        };
        deps.handlers = {
          wake: (/** @type {any} */ step, /** @type {any} */ ctx) => {
            const r = wakeSeam.steps.wake(step, ctx);
            // The first tick is killed between the start and its save.
            if (calls++ === 0) throw new Error("killed");
            return r;
          },
        };
        await stepWave("crust", deps).catch(() => {});
        expect(f.read().exceptions[0].wakes ?? []).toEqual([]);
        await stepWave("crust", deps);
        expect(f.agents).toHaveLength(1);
        expect(f.read().exceptions.find((/** @type {any} */ e) => e.id === id).wakes).toEqual(["w1"]);
      },
      scaledWait(60_000),
    );
  });

  it("tells the wake to end with its job result line after its resolve, and after a refused one (RISA-2201)", () => {
    const p = wakeSeam.wakePrompt("crust", { id: "e1", case: "red-check", slice: 1 });
    const end = p.slice(p.lastIndexOf("--by ask"));
    expect(end).toMatch(/refused/);
    expect(end).toContain("Job result: <id>");
  });

  it(
    "draining or limited: no wake starts and the exception stays open",
    async () => {
      for (const drain of ["draining", "limited"]) {
        const f = fixture();
        f.raise("red-check", 1, { exit: 1 });
        // Hours on, with nothing live: waiting through a drain is not stuck.
        const later = { ...f.deps, drain, now: () => T0 + 5 * 3_600_000, session: () => ({ live: false }) };
        await stepWave("crust", later);
        expect(f.agents).toEqual([]);
        expect(openCases(f.read())).toEqual(["red-check"]);
      }
    },
    scaledWait(60_000),
  );

  it(
    "a wake ended with no resolve starts once more; the second such end hands back: Status written and saved, back, one report",
    async () => {
      const f = fixture();
      f.raise("red-check", 1, { exit: 1 });
      await stepWave("crust", f.deps);
      f.end("w1");
      await stepWave("crust", f.deps);
      expect(f.agents.map((a) => a.id)).toEqual(["w1", "w2"]);
      f.end("w2");
      await stepWave("crust", f.deps);
      expect(f.agents).toHaveLength(2);
      expect(f.read().backAsked).toMatchObject({ why: expect.stringContaining("twice") });
      const job = f.started.find((s) => s.cmd.includes("hand-back"));
      expect(job).toBeTruthy();
      expect(await doJob("crust", "hand-back", f.deps)).toBe(0);
      f.end(/** @type {any} */ (job).id);
      await stepWave("crust", f.deps);
      expect(f.read().state).toBe("back");
      expect(readFileSync(join(f.topicDir, "docs", "plans", "crust-plan.md"), "utf8")).toMatch(
        /\| 1 +\| handed back/,
      );
      expect(f.commits()[0]).toBe("docs(crust): wave 1 handed back (BAKE-1)");
      expect(f.reports()).toHaveLength(1);
    },
    scaledWait(60_000),
  );
});

describe("resolve", () => {
  it(
    "pass: the step after is next (the merge)",
    async () => {
      const f = fixture();
      const id = f.raise("red-check", 1, { exit: 1 });
      expect(await resolve(["crust", id, "--by", "pass"], f.deps)).toBe(0);
      await stepWave("crust", f.deps);
      expect(f.commits()[0]).toBe("fix(crust): loaf 1 (slice 1, BAKE-1)");
      expect(f.started.filter((s) => s.cmd.includes("check"))).toEqual([]);
    },
    scaledWait(60_000),
  );

  it(
    "pass on a review-finding stands only on the head Codex reviewed; retry is taken either way",
    async () => {
      const f = fixture();
      const reviewFinding = (/** @type {string | null} */ head) => {
        const w = applyResult(
          f.read(),
          { kind: "raise", case: "review-finding", slice: null, evidence: { why: "2 findings" }, head },
          {},
          T0 + 1000,
        );
        writeWave(w, f.hub);
        return w.exceptions[w.exceptions.length - 1].id;
      };
      const reviewed = gitOut(f.topicDir, ["rev-parse", "HEAD"]);
      // A fix committed after Codex's review: pass is refused, nothing changed.
      const moved = reviewFinding(reviewed);
      writeFileSync(join(f.topicDir, "fix.txt"), "fixed\n");
      git(f.topicDir, ["add", "-A"]);
      git(f.topicDir, ["commit", "-q", "-m", "fix the finding"]);
      expect(await resolve(["crust", moved, "--by", "pass"], f.deps)).toBe(1);
      expect(f.read().landing.codex).toBeNull();
      expect(f.read().exceptions.find((/** @type {any} */ e) => e.id === moved).state).toBe("open");
      // No head recorded: refused the same way.
      expect(await resolve(["crust", reviewFinding(null), "--by", "pass"], f.deps)).toBe(1);
      expect(await resolve(["crust", moved, "--by", "retry"], f.deps)).toBe(0);
      // The head Codex reviewed is the worktree's: pass stands; retry is taken too.
      const now = gitOut(f.topicDir, ["rev-parse", "HEAD"]);
      expect(await resolve(["crust", reviewFinding(now), "--by", "pass"], f.deps)).toBe(0);
      expect(f.read().landing.codex).toBe("pass");
      expect(await resolve(["crust", reviewFinding(now), "--by", "retry"], f.deps)).toBe(0);
    },
    scaledWait(60_000),
  );

  it(
    "retry: the same step runs again (a check job)",
    async () => {
      const f = fixture();
      const id = f.raise("red-check", 1, { exit: 1 });
      expect(await resolve(["crust", id, "--by", "retry"], f.deps)).toBe(0);
      await stepWave("crust", f.deps);
      expect(f.started.map((s) => s.cmd.slice(FRONT.length, FRONT.length + 2))).toEqual([
        ["check", "--quick"],
      ]);
      expect(f.agents).toEqual([]);
    },
    scaledWait(60_000),
  );

  it(
    "send-back: the reason is kept and written as the brief, the slice restarts, and its next hand-off goes through from step 1",
    async () => {
      const f = fixture({ checked: true });
      const id = f.raise("judgment-path", 1, { paths: ["loaf-1.txt"] });
      expect(await resolve(["crust", id, "--by", "send-back", "--reason", "bake it longer"], f.deps)).toBe(0);
      expect(f.read().slices[0].reason).toBe("bake it longer");
      expect(readFileSync(join(f.main, ".loops", ".briefs", "slice-crust-1.md"), "utf8")).toContain(
        "bake it longer",
      );
      expect(f.runs.map((r) => r.args.join(" "))).toContain("slice crust 1 --restart");
      // The old hand-off is older than the restart: nothing merges on it.
      await stepWave("crust", f.deps);
      expect(f.commits()).toEqual(["init"]);
      const head = f.commit(1, "loaf 1, longer\n");
      f.handoff(1, head, T0 + 3_600_000);
      await stepWave("crust", f.deps);
      expect(f.started.map((s) => [s.cmd[FRONT.length], s.cwd])).toEqual([["check", f.sliceDir(1)]]);
      f.end("j1");
      await stepWave("crust", f.deps);
      expect(f.commits()[0]).toBe("fix(crust): loaf 1 (slice 1, BAKE-1)");
      expect(gitOut(f.topicDir, ["rev-parse", "HEAD^2"])).toBe(head);
    },
    scaledWait(60_000),
  );

  it(
    "drop: the item is released and the wave lands without it",
    async () => {
      const f = fixture({ slices: [1, 2], checked: true });
      const id = f.raise("red-check", 1, { exit: 1 });
      expect(await resolve(["crust", id, "--by", "drop"], f.deps)).toBe(0);
      expect(f.runs.map((r) => r.args.join(" "))).toContain("backlog release BAKE-1");
      await stepWave("crust", f.deps);
      const w = f.read();
      expect(w.slices.map((/** @type {any} */ s) => s.state)).toEqual(["dropped", "done"]);
      expect(f.commits().slice(0, 2)).toEqual(["fix(crust): loaf 2 (slice 2, BAKE-2)", "init"]);
      expect(f.started.map((s) => s.cmd.slice(FRONT.length))).toEqual([["lander", "do", "crust", "pr"]]);
    },
    scaledWait(60_000),
  );

  it(
    "ask: no wake while the ask is open, then one with the answer",
    async () => {
      const f = fixture();
      const id = f.raise("red-check", 1, { exit: 1 });
      await stepWave("crust", f.deps);
      expect(await resolve(["crust", id, "--by", "ask", "--ask", "a7"], f.deps)).toBe(0);
      f.end("w1");
      f.asks.a7 = { open: true };
      await stepWave("crust", f.deps);
      expect(f.agents).toHaveLength(1);
      f.asks.a7 = { open: false, answer: "rye" };
      await stepWave("crust", f.deps);
      await stepWave("crust", f.deps);
      expect(f.agents).toHaveLength(2);
      expect(f.agents[1].prompt).toContain("rye");
    },
    scaledWait(60_000),
  );

  it(
    "while another live process holds the lock past the wait: exit 75, nothing changed",
    async () => {
      const f = fixture();
      const id = f.raise("red-check", 1, { exit: 1 });
      const before = JSON.stringify(f.read());
      const holder = spawnGroup("sleep", ["30"]);
      mkdirSync(f.env.RISA_LANDER_DIR, { recursive: true });
      writeFileSync(
        join(f.env.RISA_LANDER_DIR, "crust.lock"),
        JSON.stringify({ pid: holder.pid, startedAt: iso(Date.now() + 5000) }),
      );
      try {
        expect(await resolve(["crust", id, "--by", "pass"], { ...f.deps, lockMs: 300 })).toBe(75);
        expect(JSON.stringify(f.read())).toBe(before);
      } finally {
        holder.kill("SIGKILL");
      }
    },
    scaledWait(60_000),
  );
});

describe("back", () => {
  it(
    "on the wave's machine with a live wake and review agent: both stopped on the next step, back on the one after; resolve in between is refused",
    async () => {
      const f = fixture();
      const id = f.raise("red-check", 1, { exit: 1 });
      await stepWave("crust", f.deps);
      const w = f.read();
      w.slices[0].reviewAgent = { id: "r1", head: f.heads[1] };
      writeWave(w, f.hub);
      expect(await back(["crust", "--why", "the user wants it"], f.deps)).toBe(0);
      const asked = JSON.stringify(f.read());
      expect(await resolve(["crust", id, "--by", "pass"], f.deps)).toBe(1);
      expect(JSON.stringify(f.read())).toBe(asked);
      await stepWave("crust", f.deps);
      expect(f.stopped.sort()).toEqual(["r1", "w1"]);
      const job = f.started.find((s) => s.cmd.includes("hand-back"));
      expect(f.read().state).not.toBe("back");
      expect(await doJob("crust", "hand-back", f.deps)).toBe(0);
      f.end(/** @type {any} */ (job).id);
      await stepWave("crust", f.deps);
      expect(f.read().state).toBe("back");
      expect(f.reports()).toHaveLength(1);
    },
    scaledWait(60_000),
  );

  it(
    "a hand-back job killed after the save saves nothing twice and files one report",
    async () => {
      const f = fixture();
      expect(await back(["crust", "--why", "test"], f.deps)).toBe(0);
      await stepWave("crust", f.deps);
      f.fail["ask --topic"] = 1;
      expect(await doJob("crust", "hand-back", f.deps)).toBe(1);
      // A kill writes no end line: take the failed run's away.
      const w = f.read();
      w.lines = w.lines.filter((/** @type {any} */ l) => l.ended == null);
      writeWave(w, f.hub);
      const saves = f.commits().filter((c) => /handed back/.test(c)).length;
      expect(await doJob("crust", "hand-back", f.deps)).toBe(0);
      expect(f.commits().filter((c) => /handed back/.test(c)).length).toBe(saves);
      expect(saves).toBe(1);
      // The killed run's report never went out; the rerun files the one.
      expect(f.reports()).toHaveLength(2);
      expect(f.runs.filter((r) => r.args[1] === "plans" && r.args[2] === "status")).toHaveLength(1);
    },
    scaledWait(60_000),
  );

  it(
    "a hand-back job lost twice: back, with a line saying Status was not written",
    async () => {
      const f = fixture();
      expect(await back(["crust", "--why", "test"], f.deps)).toBe(0);
      await stepWave("crust", f.deps);
      f.jobs.j1 = { id: "j1", state: "lost" };
      await stepWave("crust", f.deps);
      expect(f.started.map((s) => s.id)).toEqual(["j1", "j2"]);
      f.jobs.j2 = { id: "j2", state: "lost" };
      await stepWave("crust", f.deps);
      const w = f.read();
      expect(w.state).toBe("back");
      expect(w.lines.at(-1).result).toMatch(/Status not written/);
    },
    scaledWait(60_000),
  );

  it(
    "with a landing job live the wave stays asked back; the job landing gives landed and one line dropping the request",
    async () => {
      const f = fixture();
      const w = f.read();
      w.slices[0].state = "done";
      w.slices[0].mergeSha = f.heads[1];
      w.state = "landing";
      w.landing.pr = true;
      w.landing.codex = "clean";
      w.jobs.land = { id: "jL", lost: 0 };
      writeWave(w, f.hub);
      expect(await back(["crust", "--why", "test"], f.deps)).toBe(0);
      await stepWave("crust", f.deps);
      expect(f.read()).toMatchObject({ state: "landing", backAsked: { why: "test" } });
      expect(f.started).toEqual([]);
      f.end("jL");
      await stepWave("crust", f.deps);
      expect(f.started.map((s) => s.cmd.slice(FRONT.length))).toEqual([
        ["lander", "do", "crust", "after-land"],
      ]);
      f.end("j1");
      await stepWave("crust", f.deps);
      const done = f.read();
      expect(done.state).toBe("landed");
      expect(
        done.lines.filter((/** @type {any} */ l) => /hand-back asked for is dropped/.test(l.result)),
      ).toHaveLength(1);
    },
    scaledWait(60_000),
  );

  it(
    "under another machine's name back writes only the request, and resolve is refused naming the wave's machine",
    async () => {
      const f = fixture();
      const id = f.raise("red-check", 1, { exit: 1 });
      const before = JSON.stringify(f.read());
      const b = { ...f.deps, machine: "oven-b" };
      expect(await back(["crust", "--why", "from the other oven"], b)).toBe(0);
      expect(JSON.stringify(f.read())).toBe(before);
      expect(readBack("bakery", "crust", f.hub)).toMatchObject({ wave: 1, why: "from the other oven" });
      expect(await resolve(["crust", id, "--by", "pass"], b)).toBe(1);
      expect(f.lines.at(-1)).toContain("oven-a");
      expect(JSON.stringify(f.read())).toBe(before);
    },
    scaledWait(60_000),
  );
});

describe("the wake's agent command", () => {
  it("starts this release's bin/risa job agent, never prd.sh, which refuses front commands (RISA-1984)", () => {
    const [cmd, args] = wakeSeam.agentCommand({ label: "wake-crust-e1", model: "opus", prompt: "look" });
    expect(cmd).toBe(join(HERE, "..", "..", "bin", "risa"));
    expect(cmd).toBe(join(wakeSeam.BIN, "risa"));
    expect(args).toEqual(["job", "agent", "--label", "wake-crust-e1", "--model", "opus", "--", "look"]);
  });
});
