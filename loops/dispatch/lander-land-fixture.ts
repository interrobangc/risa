// What the wave-landing test files share (lander-land*.test.mjs): a bakery repo whose two slices
// are merged into prd/crust, an in-memory hub, fake `risa` commands, fake jobs and a temp run log.
// All fictional: a bakery project, topic `crust`.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { frontDoor } from "../commands/launch.ts";
import { appendEvent } from "../landing/run-log.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import * as landSeam from "./lander-land.ts";
import { newWave } from "./lander-plan.ts";
import { readWave, writeWave } from "./lander-store.ts";
import { doJob, stepWave } from "./lander.ts";

type FixtureOptions = { ext?: string; trunk?: string; plans?: string; store?: boolean | "none" | "fail" };
type StartedJob = { id: string; label: string; cmd: string[]; cwd: string };
export type Fixture = ReturnType<typeof fixture>;

const FRONT = frontDoor(join(dirname(fileURLToPath(import.meta.url)), "..", "..")).join(" ");
export const T0 = Date.parse("2026-12-04T09:00:00.000Z");
export const iso = (t: number) => new Date(t).toISOString();
const GIT_ENV = {
  GIT_AUTHOR_NAME: "Baker",
  GIT_AUTHOR_EMAIL: "baker@example.test",
  GIT_COMMITTER_NAME: "Baker",
  GIT_COMMITTER_EMAIL: "baker@example.test",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
export const PR_URL = "https://git.example.test/bakery/pull/7";

export const git = (cwd: string, args: string[]) => {
  const r = runGroup("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
  return { status: r.status, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
};
export const gitOut = (cwd: string, args: string[]) => git(cwd, args).stdout.trim();

/** The hub's records.put and records.list, in memory. */
function memoryHub() {
  const rows = new Map<string, { kind: string; key: string; record: string }>();
  return (op: string, a: any) => {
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
const STATUS: Record<string, readonly [number, string?]> = {
  false: [0, "in the repo\n"],
  true: [1, "unsaved: status\n"],
  none: [1, NO_PLAN],
  fail: [2],
};

/**
 * A bakery repo whose two slices are merged into prd/crust (in .loops/crust), their worktrees
 * still there, and a wave record with both slices done. EXT: the slices' file extension
 * (".md" makes the wave Markdown only). The project's config is a file RISA_CONFIG names (not
 * a risa.json), with TRUNK (default main) and PLANS (the plans folder, default plans). STORE:
 * the topic's plan is store-backed (`plans status` answers `unsaved: status`; STATUS's [exit, stdout]: "none" no plan, "fail" stderr only, RISA-3911).
 */
export function fixture(o: FixtureOptions = {}) {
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
  const sliceDir = (n: number) => join(main, ".loops", `crust-${n}`);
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
  const runs: string[][] = [];
  const started: StartedJob[] = [];
  const jobs: Record<string, { id: string; state: string; exit?: number }> = {};
  const asks: { id: string; kind: string; topic: string; text: string }[] = [];
  const reviews: Record<number, any> = {};
  const inject: { crash?: string } = {};
  let t = T0 + 60_000;
  const deps: any = {
    env,
    now: () => (t += 1000),
    log: () => {},
    mainDir: main,
    project,
    machine: "oven-a",
    topicDir: () => topicDir,
    sliceDir: (_t: string, n: number) => sliceDir(n),
    run: (args: string[]) => {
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
    git: (args: string[], cwd: string) => git(cwd, args),
    job: {
      start: (a: Omit<StartedJob, "id">) => {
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
    handlers: { review: (s: any) => ({ agent: `rv${s.slice}` }) },
    judgment: [],
    watch: () => ({}),
    session: () => null,
    limitMark: () => false,
    asks: () => ({}),
    partLockMs: 5_000,
    appendEvent: (...a: Parameters<typeof appendEvent>) => {
      const wrote = appendEvent(...a);
      if (inject.crash === "event") {
        delete inject.crash;
        throw new Error("killed after the event's append");
      }
      return wrote;
    },
  };
  const read = () => readWave(project, "crust", hub);
  /** End job ID with EXIT. */
  const end = (id: string, exit: number) => {
    jobs[id] = { id, state: "done", exit };
  };
  /** The newest started job's command, joined, with the release's front door as `risa`. */
  const last = () => started[started.length - 1];
  const cmdOf = (j: StartedJob) => j.cmd.join(" ").replace(FRONT, "risa");
  /** Append a land-end event of prd/crust, timed by the fixture's clock. */
  const landEnd = (fields: Record<string, unknown>) =>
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
          .map((l: string): any => JSON.parse(l))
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

export const openCases = (w: any) =>
  w.exceptions.filter((e: any) => e.state === "open").map((e: any) => e.case);
export const landJobs = (f: Fixture) => f.started.filter((j) => f.cmdOf(j).startsWith("risa land "));
