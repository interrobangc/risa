// The diff review record (fix-lander slice 5): the review agent, `risa lander review` and the
// verdict's facts, on a throwaway repo with a topic worktree and one slice, an in-memory hub,
// fake `risa` commands, jobs and agents. All fictional: a bakery project, topic `crust`.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { recordVerdict } from "../asks/skeptics.ts";
import { applyResult, newWave } from "./lander-plan.ts";
import * as reviewSeam from "./lander-review.ts";
import { BIN, commands, sliceCriteria } from "./lander-review.ts";
import { askBack, readWave, writeWave } from "./lander-store.ts";
import { stepWave } from "./lander.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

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
const git = (/** @type {string} */ cwd, /** @type {string[]} */ args) => {
  const r = runGroup("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
  return { status: r.status, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
};
const gitOut = (/** @type {string} */ cwd, /** @type {string[]} */ args) => git(cwd, args).stdout.trim();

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

const PLAN = `# crust plan

## Slice 1: A crisper crust

Stack: no · Reads: none · Tests: unit

**Acceptance criteria:**

- The crust browns at 220 degrees.

**Blocks:** none.
`;
const PRD_LINE = "Every loaf in the bakery rises twice before the crust is baked.";

/** A bakery repo with slice 1 handed off and checked, its wave on the hub, fake effects. */
function fixture(/** @type {{ codexOut?: boolean, machine?: string }} */ o = {}) {
  const root = testTempDir("lander-review-");
  const main = join(root, "bakery");
  mkdirSync(main);
  git(main, ["init", "-q", "-b", "main"]);
  writeFileSync(join(main, "README.md"), "bakery\n");
  writeFileSync(join(main, ".gitignore"), ".loops/\n");
  mkdirSync(join(main, "plans"));
  writeFileSync(join(main, "plans", "crust-plan.md"), PLAN);
  writeFileSync(join(main, "plans", "crust-prd.md"), `# crust\n\n${PRD_LINE}\n`);
  git(main, ["add", "-A"]);
  git(main, ["commit", "-q", "-m", "init"]);
  git(main, ["branch", "prd/crust"]);
  const topicDir = join(main, ".loops", "crust");
  git(main, ["worktree", "add", "-q", topicDir, "prd/crust"]);
  const sliceDir = join(main, ".loops", "crust-1");
  git(main, ["worktree", "add", "-q", "-b", "slice/crust/1", sliceDir, "prd/crust"]);
  const project = `bakery-${Math.random().toString(36).slice(2, 8)}`;
  let t = T0 + 60_000;
  const commit = (/** @type {string} */ text) => {
    writeFileSync(join(sliceDir, "crust.txt"), text);
    git(sliceDir, ["add", "-A"]);
    git(sliceDir, ["commit", "-q", "-m", text]);
    const head = gitOut(sliceDir, ["rev-parse", "HEAD"]);
    const dir = join(main, ".loops", ".handoffs", "crust");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "1.json"), JSON.stringify({ at: iso((t += 1000)), head, final: true }));
    const gitDir = gitOut(sliceDir, ["rev-parse", "--absolute-git-dir"]);
    writeFileSync(join(gitDir, `${project}-checked`), `${head} quick\n`);
    return head;
  };
  const head = commit("crisp\n");
  if (o.codexOut !== false) {
    mkdirSync(join(main, ".loops"), { recursive: true });
    writeFileSync(join(main, ".loops", ".codex-credits.json"), "{}\n");
  }
  const env = {
    ...process.env,
    ...GIT_ENV,
    PATH: "/usr/bin:/bin",
    RISA_HUB_URL: "",
    RISA_MACHINE_CONFIG: "",
    RISA_ACCOUNT_STATE: "",
    RISA_LANDER_DIR: join(root, "lander"),
    RISA_SESSIONS_DIR: join(root, "sessions"),
    RISA_JOBS_DIR: join(root, "jobs"),
    RISA_SKEPTIC_DIR: join(root, "skeptic"),
  };
  const hub = { env, dir: join(root, "hub-cache"), log: () => {}, hub: memoryHub() };
  writeWave(
    newWave({
      project,
      topic: "crust",
      wave: 1,
      slices: [{ n: 1, id: "BAKE-1", title: "A crisper crust" }],
      machine: "oven-a",
      now: T0,
    }),
    hub,
  );
  /** @type {{ label: string, model: string, prompt: string, cwd: string, env: any }[]} */
  const agents = [];
  /** @type {Record<string, any>} */
  const jobs = {};
  /** @type {string[]} */
  const lines = [];
  /** @type {string[]} */
  const stops = [];
  /** @type {{ label: string, cmd: string[] }[]} */
  const started = [];
  const deps = /** @type {any} */ ({
    env,
    now: () => (t += 1000),
    log: (/** @type {string} */ l) => lines.push(l),
    mainDir: main,
    project,
    machine: o.machine ?? "oven-a",
    topicDir: () => topicDir,
    sliceDir: () => sliceDir,
    run: (/** @type {string[]} */ args) => {
      if (args[0] === "backlog" && args[1] === "prd")
        return { status: 0, stdout: JSON.stringify({ flags: ["standing", "lander"] }), stderr: "" };
      if (args[0] === "backlog" && args[1] === "show")
        return {
          status: 0,
          stdout: `${args[2]} · bug · A crisper crust\n  status: in-progress\n\n- 2026-12-01 (Baker): the crust comes out pale\n`,
          stderr: "",
        };
      return { status: 0, stdout: "", stderr: "" };
    },
    git: (/** @type {string[]} */ args, /** @type {string} */ cwd) => git(cwd, args),
    job: {
      start: (/** @type {any} */ j) => {
        started.push(j);
        return `j${started.length}`;
      },
      list: () => Object.values(jobs),
      stop: (/** @type {string} */ id) => stops.push(id),
    },
    agent: (/** @type {any} */ a) => {
      agents.push(a);
      return `a${agents.length}`;
    },
    hub,
    seams: [reviewSeam],
    judgment: [],
    watch: () => ({}),
    session: () => ({ live: true, started: iso(T0 - 3_600_000) }),
    limitMark: () => false,
    asks: () => ({}),
  });
  const read = () => readWave(project, "crust", hub);
  const end = (/** @type {string} */ id) => (jobs[id] = { id, state: "done", exit: 0 });
  const merged = () => gitOut(topicDir, ["log", "--format=%s", "prd/crust"]).includes("(slice 1, BAKE-1)");
  /** A verdict as the agent gives it, for HEAD (default the first commit's). */
  const review = (/** @type {string[]} */ more, at = head) =>
    commands.review(["crust", "1", "--head", at, ...more], deps);
  return {
    main,
    topicDir,
    skeptic: env.RISA_SKEPTIC_DIR,
    started,
    sliceDir,
    project,
    head,
    hub,
    deps,
    read,
    agents,
    jobs,
    lines,
    stops,
    end,
    merged,
    review,
    commit,
  };
}

const open = (/** @type {any} */ w) => w.exceptions.filter((/** @type {any} */ e) => e.state === "open");

describe("the diff review record", () => {
  it(
    "with the Codex mark, a checked slice gets one Sonnet review agent, this release's bin first, no merge; a pass merges it",
    async () => {
      const f = fixture();
      await stepWave("crust", f.deps);
      await stepWave("crust", f.deps);
      expect(f.agents).toHaveLength(1);
      expect(f.agents[0]).toMatchObject({ model: "sonnet", label: "review-crust-1", cwd: f.sliceDir });
      expect(f.agents[0].env.PATH.split(":")[0]).toBe(BIN);
      expect(f.merged()).toBe(false);
      expect(f.review(["--verdict", "pass", "--why", "does what the item asks"])).toBe(0);
      await stepWave("crust", f.deps);
      expect(f.merged()).toBe(true);
      expect(f.agents).toHaveLength(1);
    },
    scaledWait(60_000),
  );

  it(
    "a send-back raises send-back with the why as evidence; a wake's pass then merges it",
    async () => {
      const f = fixture();
      await stepWave("crust", f.deps);
      expect(f.review(["--verdict", "send-back", "--why", "no regression test"])).toBe(0);
      await stepWave("crust", f.deps);
      const [ex] = open(f.read());
      expect(ex).toMatchObject({
        case: "send-back",
        slice: 1,
        evidence: { head: f.head, findings: "no regression test" },
      });
      expect(f.merged()).toBe(false);
      f.end("a1");
      writeWave(
        applyResult(f.read(), { kind: "resolve", exception: ex.id, by: "pass" }, {}, f.deps.now()),
        f.hub,
      );
      await stepWave("crust", f.deps);
      expect(f.merged()).toBe(true);
    },
    scaledWait(60_000),
  );

  it(
    "a new commit on the slice after a pass gives review again",
    async () => {
      const f = fixture();
      await stepWave("crust", f.deps);
      expect(f.review(["--verdict", "pass", "--why", "fine"])).toBe(0);
      const head2 = f.commit("crisper\n");
      await stepWave("crust", f.deps);
      expect(f.agents).toHaveLength(2);
      expect(f.agents[1].prompt).toContain(`git diff prd/crust...${head2}`);
      expect(f.merged()).toBe(false);
    },
    scaledWait(60_000),
  );

  it(
    "a stale agent's verdict for an older head is refused and doesn't count for the new head; the old agent is stopped (RISA-2069)",
    async () => {
      const f = fixture();
      await stepWave("crust", f.deps);
      const head2 = f.commit("crisper\n");
      await stepWave("crust", f.deps);
      expect(f.agents).toHaveLength(2);
      expect(f.stops).toEqual(["a1"]);
      expect(f.agents[1].prompt).toContain(`--head ${head2}`);
      const before = JSON.stringify(f.read());
      expect(f.review(["--verdict", "pass", "--why", "fine"], f.head)).toBe(1);
      expect(f.lines.at(-1)).toMatch(/stale review/);
      expect(JSON.stringify(f.read())).toBe(before);
      await stepWave("crust", f.deps);
      expect(f.merged()).toBe(false);
      expect(f.review(["--verdict", "pass", "--why", "fine"], head2.slice(0, 10))).toBe(0);
      await stepWave("crust", f.deps);
      expect(f.merged()).toBe(true);
    },
    scaledWait(60_000),
  );

  it(
    "a verdict with no --head is a usage error",
    () => {
      const f = fixture();
      expect(commands.review(["crust", "1", "--verdict", "pass", "--why", "fine"], f.deps)).toBe(2);
    },
    scaledWait(60_000),
  );

  it(
    "with no mark, no agent starts and the slice merges",
    async () => {
      const f = fixture({ codexOut: false });
      await stepWave("crust", f.deps);
      expect(f.agents).toHaveLength(0);
      expect(f.merged()).toBe(true);
    },
    scaledWait(60_000),
  );

  it(
    "while the drain says draining, no review agent starts",
    async () => {
      const f = fixture();
      f.deps.drain = "draining";
      await stepWave("crust", f.deps);
      expect(f.agents).toHaveLength(0);
      expect(f.merged()).toBe(false);
    },
    scaledWait(60_000),
  );

  it(
    "two agents ending with no verdict raise unrecognised",
    async () => {
      const f = fixture();
      await stepWave("crust", f.deps);
      f.end("a1");
      await stepWave("crust", f.deps);
      expect(f.agents).toHaveLength(2);
      expect(open(f.read())).toHaveLength(0);
      f.end("a2");
      await stepWave("crust", f.deps);
      expect(f.agents).toHaveLength(2);
      expect(open(f.read()).map((/** @type {any} */ e) => e.case)).toEqual(["unrecognised"]);
    },
    scaledWait(60_000),
  );

  it(
    "refuses a verdict for a back wave, a wave asked back, another machine, a slice not in the wave and a long why, each in one line, the record unchanged",
    async () => {
      const cases = [
        { set: (/** @type {any} */ f) => writeWave({ ...f.read(), state: "back" }, f.hub) },
        {
          set: (/** @type {any} */ f) => {
            const w = f.read();
            askBack({
              project: f.project,
              topic: "crust",
              wave: 1,
              startedAt: w.startedAt,
              why: "by hand",
              by: "user",
              ...f.hub,
            });
          },
        },
        { machine: "oven-b" },
        {
          args: (/** @type {any} */ f) => [
            "crust",
            "2",
            "--head",
            f.head,
            "--verdict",
            "pass",
            "--why",
            "fine",
          ],
        },
        {
          args: (/** @type {any} */ f) => [
            "crust",
            "1",
            "--head",
            f.head,
            "--verdict",
            "pass",
            "--why",
            "x".repeat(601),
          ],
        },
      ];
      for (const c of cases) {
        const f = fixture({ machine: c.machine });
        c.set?.(f);
        const before = JSON.stringify(f.read());
        const args = c.args?.(f) ?? ["crust", "1", "--head", f.head, "--verdict", "pass", "--why", "fine"];
        const code = commands.review(args, f.deps);
        expect(code).not.toBe(0);
        expect(f.lines).toHaveLength(1);
        expect(JSON.stringify(f.read())).toBe(before);
      }
    },
    scaledWait(60_000),
  );

  it(
    "the prompt holds the item's title, the criteria and the diff command, and nothing of the PRD",
    async () => {
      const f = fixture();
      await stepWave("crust", f.deps);
      const p = f.agents[0].prompt;
      expect(p).toContain("A crisper crust");
      expect(p).toContain("the crust comes out pale");
      expect(p).toContain("The crust browns at 220 degrees.");
      expect(p).toContain(`git diff prd/crust...${f.head}`);
      expect(p).toContain(`risa lander review crust 1 --head ${f.head} --verdict pass|send-back`);
      expect(p).not.toContain(PRD_LINE);
    },
    scaledWait(60_000),
  );
});

describe("the project's branches", () => {
  it(
    "diffs against the topic's PRD branch by the config's prefix and reads its plans folder (RISA-2067)",
    async () => {
      const f = fixture();
      const base = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
      f.deps.config = {
        ...base,
        paths: { ...base.paths, plans: "notes" },
        branches: { ...base.branches, prefixes: { ...base.branches.prefixes, prd: "topic/" } },
      };
      mkdirSync(join(f.main, ".loops", "crust", "notes"));
      writeFileSync(join(f.main, ".loops", "crust", "notes", "crust-plan.md"), PLAN.replace("220", "230"));
      const wave = f.read();
      const r = await reviewSeam.steps.review(
        { kind: "review", slice: 1, head: f.head },
        { wave, topic: "crust", deps: f.deps },
      );
      expect(r).toEqual({ agent: "a1" });
      expect(f.agents[0].prompt).toContain(`git diff topic/crust...${f.head}`);
      expect(f.agents[0].prompt).not.toContain("prd/crust");
      expect(f.agents[0].prompt).toContain("The crust browns at 230 degrees.");
    },
    scaledWait(60_000),
  );
});

describe("a plan that can't be read (RISA-3441)", () => {
  it(
    "an unreadable plan logs and the prompt has no criteria; a missing one logs nothing",
    async () => {
      const f = fixture();
      const plan = join(f.main, ".loops", "crust", "plans", "crust-plan.md");
      const step = async () =>
        reviewSeam.steps.review(
          { kind: "review", slice: 1, head: f.head },
          { wave: f.read(), topic: "crust", deps: f.deps },
        );
      rmSync(plan);
      await step();
      expect(f.agents[0].prompt).not.toContain("The crust browns at 220 degrees.");
      expect(f.lines.filter((l) => l.includes(plan))).toEqual([]);
      mkdirSync(plan);
      await step();
      expect(f.agents.at(-1)?.prompt).toContain(`git diff prd/crust...${f.head}`);
      expect(f.agents.at(-1)?.prompt).not.toContain("The crust browns at 220 degrees.");
      expect(f.lines.filter((l) => l.includes(plan))).toHaveLength(1);
    },
    scaledWait(60_000),
  );
});

describe("the prompt's parts", () => {
  it("reads only the named slice's criteria", () => {
    const plan = `${PLAN}\n## Slice 2: Softer\n\n**Acceptance criteria:**\n\n- Soft.\n`;
    expect(sliceCriteria(plan, 2)).toContain("- Soft.");
    expect(sliceCriteria(plan, 1)).not.toContain("Soft");
    expect(sliceCriteria(plan, 3)).toBeNull();
  });
});

describe("the review agent's command", () => {
  it("starts this release's bin/risa job agent, never prd.sh, which refuses front commands (RISA-1984)", () => {
    const [cmd, args] = reviewSeam.agentCommand({ label: "review-crust-1", model: "sonnet", prompt: "read" });
    expect(cmd).toBe(join(BIN, "risa"));
    expect(cmd.endsWith(join("bin", "risa"))).toBe(true);
    expect(args).toEqual([
      "job",
      "agent",
      "--role",
      "review",
      "--model",
      "sonnet",
      "--label",
      "review-crust-1",
      "--",
      "read",
    ]);
  });
});

describe("Codex out of credits: the code go before the landing (RISA-2525)", () => {
  /** F's wave with slice 1 passed and merged, the PR open and `--no-review` set (or not). */
  async function atLanding(/** @type {any} */ f, noReview = true) {
    f.deps.trunk = "main";
    f.deps.handlers = {
      wake: () => ({ agent: "w1" }),
      land: (/** @type {any} */ s) => ({
        job: f.deps.job.start({ label: "land", cmd: ["land", ...(s.noReview ? ["--no-review"] : [])] }),
      }),
      codex: () => ({ job: f.deps.job.start({ label: "codex", cmd: ["review"] }) }),
    };
    await stepWave("crust", f.deps);
    expect(f.review(["--verdict", "pass", "--why", "fine"])).toBe(0);
    await stepWave("crust", f.deps);
    expect(f.merged()).toBe(true);
    const w = f.read();
    writeWave(
      { ...w, landing: { ...w.landing, pr: true, codex: noReview ? null : "pass", noReview } },
      f.hub,
    );
    return gitOut(f.topicDir, ["rev-parse", "prd/crust"]);
  }
  const go = (/** @type {any} */ f, /** @type {string} */ tip) =>
    recordVerdict(f.skeptic, { kind: "code", verdict: "go", why: "holds up", topic: "crust", tip, round: 1 });
  const landJobs = (/** @type {any} */ f) =>
    f.started.filter((/** @type {any} */ j) => j.cmd.includes("land"));
  const refused = (/** @type {any} */ f) =>
    f.read().exceptions.filter((/** @type {any} */ e) => e.case === "land-refused");
  const codexJobs = (/** @type {any} */ f) => f.started.filter((/** @type {any} */ j) => j.label === "codex");
  /** Ends the last Codex job with EXIT (4: out of credits), as the job list reads it. */
  const codexEnds = (/** @type {any} */ f, /** @type {number} */ exit) => {
    const id = `j${f.started.lastIndexOf(codexJobs(f).at(-1)) + 1}`;
    f.jobs[id] = { id, state: "done", exit };
  };
  /** A wave out of credits whose re-asked Codex job, for its tip, ended exit 4 again. */
  async function outAgain(/** @type {any} */ f) {
    const tip = await atLanding(f);
    await stepWave("crust", f.deps);
    expect(codexJobs(f)).toHaveLength(1);
    codexEnds(f, 4);
    await stepWave("crust", f.deps);
    await stepWave("crust", f.deps);
    return tip;
  }

  it(
    "the fact: no record refuses naming the review, a go for the tip passes, a go carried past a docs commit passes",
    async () => {
      const f = fixture();
      const tip = await atLanding(f);
      const read = () => reviewSeam.facts(f.read(), {}, f.deps).codeGo;
      const none = read();
      expect(none.ok).toBe(false);
      expect(none.tip).toBe(tip);
      expect(none.line).toContain(`prompt skeptic code --topic crust --tip ${tip}`);
      go(f, tip);
      expect(read()).toMatchObject({ ok: true, tip });
      writeFileSync(join(f.topicDir, "NOTES.md"), "rises twice\n");
      git(f.topicDir, ["add", "-A"]);
      git(f.topicDir, ["commit", "-q", "-m", "docs"]);
      const carried = read();
      expect(carried.tip).not.toBe(tip);
      expect(carried.ok).toBe(true);
    },
    scaledWait(60_000),
  );

  it(
    "with no go no land job starts and land-refused is raised once; after the go one land job starts with --no-review",
    async () => {
      const f = fixture();
      const tip = await outAgain(f);
      expect(codexJobs(f)).toHaveLength(1);
      expect(landJobs(f)).toEqual([]);
      const [ex] = refused(f);
      expect(refused(f)).toHaveLength(1);
      expect(ex.evidence).toMatchObject({ cause: "code-review", exit: 1 });
      expect(ex.evidence.why).toContain("prompt skeptic code");
      writeWave(
        applyResult(f.read(), { kind: "resolve", exception: ex.id, by: "pass" }, {}, f.deps.now()),
        f.hub,
      );
      await stepWave("crust", f.deps);
      expect(landJobs(f)).toEqual([]);
      expect(refused(f)).toHaveLength(1);
      go(f, tip);
      await stepWave("crust", f.deps);
      await stepWave("crust", f.deps);
      expect(landJobs(f)).toHaveLength(1);
      expect(landJobs(f)[0].cmd).toContain("--no-review");
    },
    scaledWait(60_000),
  );

  it(
    "Codex is asked again for the tip before the refusal: a clean verdict lands with no --no-review (RISA-3943)",
    async () => {
      const f = fixture();
      await atLanding(f);
      await stepWave("crust", f.deps);
      expect(codexJobs(f)).toHaveLength(1);
      expect(landJobs(f)).toEqual([]);
      expect(refused(f)).toEqual([]);
      codexEnds(f, 0);
      await stepWave("crust", f.deps);
      expect(landJobs(f)).toHaveLength(1);
      expect(landJobs(f)[0].cmd).not.toContain("--no-review");
      expect(codexJobs(f)).toHaveLength(1);
    },
    scaledWait(60_000),
  );

  it(
    "a new tip is asked once more, not skipped by the old tip's recheck (RISA-3943)",
    async () => {
      const f = fixture();
      await outAgain(f);
      const [ex] = refused(f);
      writeWave(
        applyResult(f.read(), { kind: "resolve", exception: ex.id, by: "pass" }, {}, f.deps.now()),
        f.hub,
      );
      await stepWave("crust", f.deps);
      expect(codexJobs(f)).toHaveLength(1);
      writeFileSync(join(f.topicDir, "crust.txt"), "crisper\n");
      git(f.topicDir, ["add", "-A"]);
      git(f.topicDir, ["commit", "-q", "-m", "crisper"]);
      await stepWave("crust", f.deps);
      expect(codexJobs(f)).toHaveLength(2);
      expect(landJobs(f)).toEqual([]);
    },
    scaledWait(60_000),
  );

  it(
    "a wave whose code go is ok, or never out of credits, starts no extra Codex job (RISA-3943)",
    async () => {
      const ok = fixture();
      const tip = await atLanding(ok);
      go(ok, tip);
      await stepWave("crust", ok.deps);
      expect(codexJobs(ok)).toEqual([]);
      expect(landJobs(ok)).toHaveLength(1);
      expect(landJobs(ok)[0].cmd).toContain("--no-review");
      const plain = fixture();
      await atLanding(plain, false);
      await stepWave("crust", plain.deps);
      expect(codexJobs(plain)).toEqual([]);
      expect(landJobs(plain)).toHaveLength(1);
    },
    scaledWait(60_000),
  );

  it(
    "a wave without --no-review, or whose code go can't be read, starts its land job as before",
    async () => {
      const plain = fixture();
      await atLanding(plain, false);
      expect(reviewSeam.facts(plain.read(), {}, plain.deps).codeGo).toBeUndefined();
      await stepWave("crust", plain.deps);
      expect(landJobs(plain)).toHaveLength(1);
      expect(landJobs(plain)[0].cmd).not.toContain("--no-review");
      const unread = fixture();
      await atLanding(unread);
      unread.deps.topicDir = () => join(unread.main, "gone");
      expect(reviewSeam.facts(unread.read(), {}, unread.deps).codeGo).toBeUndefined();
      unread.deps.topicDir = () => unread.topicDir;
      unread.deps.seams = [
        { ...reviewSeam, facts: (/** @type {any} */ w, /** @type {any} */ x) => reviewSeam.facts(w, x) },
      ];
      await stepWave("crust", unread.deps);
      expect(landJobs(unread)).toHaveLength(1);
      expect(landJobs(unread)[0].cmd).toContain("--no-review");
    },
    scaledWait(60_000),
  );
});
