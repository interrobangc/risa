// The set-up the lander-review test files share: a bakery repo with one slice of topic `crust`
// handed off and checked, an in-memory hub, fake `risa` commands, jobs and agents. All fictional.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { newWave } from "./lander-plan.ts";
import { facts as landFacts } from "./lander-land.ts";
import * as reviewSeam from "./lander-review.ts";
import { commands } from "./lander-review.ts";
import { readWave, writeWave } from "./lander-store.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { GIT_ENV, git, gitOut, hubAt } from "./lander-hub-fixture.ts";

export { git, gitOut };

export const T0 = Date.parse("2026-12-04T09:00:00.000Z");
export const iso = (t: number) => new Date(t).toISOString();
export const PLAN = `# crust plan

## Slice 1: A crisper crust

Stack: no · Reads: none · Tests: unit

**Acceptance criteria:**

- The crust browns at 220 degrees.

**Blocks:** none.
`;
export const PRD_LINE = "Every loaf in the bakery rises twice before the crust is baked.";

/** A bakery repo with slice 1 handed off and checked, its wave on the hub, fake effects. */
export function fixture(o: { codexOut?: boolean; machine?: string } = {}) {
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
  const commit = (text: string) => {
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
  const hub = hubAt(env, root);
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
  const agents: { label: string; model: string; prompt: string; cwd: string; env: any }[] = [];
  const jobs: Record<string, any> = {};
  const lines: string[] = [];
  const stops: string[] = [];
  const started: { label: string; cmd: string[] }[] = [];
  const deps: any = {
    env,
    now: () => (t += 1000),
    log: (l: string) => lines.push(l),
    mainDir: main,
    project,
    machine: o.machine ?? "oven-a",
    topicDir: () => topicDir,
    sliceDir: () => sliceDir,
    run: (args: string[]) => {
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
    git: (args: string[], cwd: string) => git(cwd, args),
    job: {
      start: (j: any) => {
        started.push(j);
        return `j${started.length}`;
      },
      list: () => Object.values(jobs),
      stop: (id: string) => stops.push(id),
    },
    orders: () => "ORDERS-HANDED-IN",
    agent: (a: any) => {
      agents.push(a);
      return `a${agents.length}`;
    },
    hub,
    seams: [reviewSeam, { facts: landFacts }],
    judgment: [],
    watch: () => ({}),
    session: () => ({ live: true, started: iso(T0 - 3_600_000) }),
    limitMark: () => false,
    asks: () => ({}),
  };
  const read = () => readWave(project, "crust", hub);
  const end = (id: string) => (jobs[id] = { id, state: "done", exit: 0 });
  const merged = () => gitOut(topicDir, ["log", "--format=%s", "prd/crust"]).includes("(slice 1, BAKE-1)");
  /** A verdict as the agent gives it, for HEAD (default the first commit's). */
  const review = (more: string[], at = head) => commands.review(["crust", "1", "--head", at, ...more], deps);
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
