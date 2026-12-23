// check-hook-fixture.ts: check-hook.sh's tests' shared fixture (loops/check-hook*.test.mjs,
// RISA-3758): throwaway sample repos, the stub vitest, and the hook run in one, its output and
// state files read back.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { join, relative } from "node:path";
import { afterAll, afterEach, beforeEach } from "vitest";
import { makeRepo as makeSampleRepo } from "../sample-project/repo.mjs";
import { useCompileCache } from "./compile-cache.ts";
import { copyBacklog, underDir } from "./test-backlog-files.mjs";
import { testCores } from "./test-load.ts";
import { loopsFiles } from "./test-loops-files.mjs";
import { copyFixture, removeTemp, runGroup, runShort, spawnGroup, tempDir } from "./test-temp.mjs";

/**
 * The sample repo at DIR, with the backlog/ modules (and their loops/ ones) that
 * check-plan-format.ts, which the hook runs before any step, imports: found from
 * it, not listed (RISA-1557), committed with the rest.
 */
export const makeRepo = (dir: string, opts: { files?: Record<string, string> } = {}) => {
  copyBacklog(dir, { roots: ["loops/check-plan-format.ts"] });
  return makeSampleRepo(dir, opts);
};

/**
 * What check-hook.sh reaches in loops/: the script with all it runs or sources, and the modules
 * it or they start by a path the walk can't read (a subshell's `pwd`, a join). The role docs,
 * which the project-data check reads, stay too.
 */
const HOOK_FILES = {
  roots: [
    "loops/check-plan-format.ts",
    "loops/project-check.mjs",
    "loops/testing/test-table.ts",
    "loops/changed-list.ts",
  ],
  extra: ["check-hook.sh", "landing/unsynced.sh"],
};

/**
 * makeRepo for a template the cases copy (RISA-4604): its loops/ holds only what the hook
 * reaches and FILES. A copy of the whole of it took 2.5 s of a busy machine, synchronously, so
 * every concurrent case of the file stood still for each. packRepo it once its commits are made.
 */
export const makeTemplate = (dir: string, { files = {} }: { files?: Record<string, string> } = {}) => {
  const cfg = makeRepo(dir, { files });
  const loops = join(dir, "loops");
  const kept = new Set([...loopsFiles(HOOK_FILES), ...Object.keys(files).map((f) => relative("loops", f))]);
  const all = readdirSync(loops, { recursive: true, withFileTypes: true })
    .filter((e: { isFile(): boolean }) => e.isFile())
    .map((e: { parentPath: string; name: string }) => join(e.parentPath, e.name));
  for (const f of underDir(all, loops)) if (!kept.has(f) && !f.startsWith("docs/")) rmSync(join(loops, f));
  gitIn(dir, "add", "-A");
  gitIn(dir, "commit", "-q", "--amend", "--no-verify", "--no-edit");
  return cfg;
};

/** REPO's objects in one pack, with no reflog, unreachable object or sample hook: few files to copy. */
export const packRepo = (repo: string) => {
  gitIn(repo, "reflog", "expire", "--expire=now", "--all");
  gitIn(repo, "gc", "-q", "--prune=now");
  rmSync(join(repo, ".git/hooks"), { recursive: true, force: true });
};

const gitIn = (repo: string, ...args: string[]) => {
  const r = runShort("git", ["-C", repo, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed (${r.status}): ${r.stderr}`);
  return (r.stdout ?? "").trim();
};

// The stub vitest: log the arguments (but the reporters); a run reads
// $STUB_TESTS, "<file>:<times it fails>" pairs: a listed file still failing goes
// in the JSON report and fails the run. A first run reports $STUB_TIMES,
// "<file>:<seconds>" pairs, as passing files with their times. A `list` (the
// tooling step's own list, unlogged) holds the files of $STUB_LIST it is given,
// and fails with $STUB_LIST empty, so the tooling step runs its files as before
// the list (a list that answers runs none after the unit step, RISA-1369). A
// `list --changed` (check-hook.sh --files) prints $STUB_LIST's files, one a line.
const STUB = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "list" && args.includes("--project") && !args.some((a) => a.startsWith("--json="))) {
  if (!process.env.STUB_LIST) process.exit(1);
  for (const f of process.env.STUB_LIST.split(",")) console.log("[tools:unit] " + f);
  process.exit(0);
}
if (args[0] === "list" && args.includes("--changed")) {
  for (const f of (process.env.STUB_LIST || "").split(",").filter(Boolean)) console.log("[tools:unit] " + f);
  process.exit(0);
}
if (args[0] === "list") {
  if (!process.env.STUB_LIST) process.exit(1);
  const held = (process.env.STUB_LIST || "").split(",").filter((f) => f && args.includes(f));
  const json = args.find((a) => a.startsWith("--json=")).split("=")[1];
  fs.writeFileSync(json, JSON.stringify(held.map((f) => ({ file: process.cwd() + "/" + f, projectName: "tools:unit" }))));
  process.exit(0);
}
fs.appendFileSync(process.env.STUB_CALLS, args.filter((a) => !a.startsWith("--reporter=") && !a.startsWith("--outputFile.json=")).join(" ") + "\\n");
const out = args.find((a) => a.startsWith("--outputFile.json=")).split("=")[1];
if (process.env.STUB_UNHANDLED) console.log("Vitest caught 1 unhandled error during the test run");
if (process.env.STUB_TITLE) console.log(" \u2713 scripts/x.test.mjs > the check > " + process.env.STUB_TITLE + " 12ms");
const seen = process.env.STUB_CALLS + ".seen";
const counts = fs.existsSync(seen) ? JSON.parse(fs.readFileSync(seen, "utf8")) : {};
const rerun = args.includes("--no-file-parallelism");
const failed = [];
for (const pair of (process.env.STUB_TESTS || "").split(",").filter(Boolean)) {
  const [file, times] = pair.split(":");
  if (rerun && !args.includes(file)) continue;
  counts[file] = (counts[file] || 0) + 1;
  if (counts[file] <= Number(times)) failed.push(file);
}
fs.writeFileSync(seen, JSON.stringify(counts));
const results = failed.map((name) => ({ name: process.cwd() + "/" + name, status: "failed" }));
for (const pair of rerun ? [] : (process.env.STUB_TIMES || "").split(",").filter(Boolean)) {
  const [file, secs] = pair.split(":");
  results.push({ name: process.cwd() + "/" + file, status: "passed", startTime: 5000, endTime: 5000 + Number(secs) * 1000 });
}
fs.writeFileSync(out, JSON.stringify({ testResults: results }));
process.exit(failed.length || process.env.STUB_UNHANDLED ? 1 : 0);
`;

/** The stub vitest as REPO's own, in its node_modules/.bin. */
export const stubVitest = (repo: string) => {
  mkdirSync(join(repo, "node_modules/.bin"), { recursive: true });
  writeFileSync(join(repo, "node_modules/.bin/vitest"), STUB);
  chmodSync(join(repo, "node_modules/.bin/vitest"), 0o755);
};

/** The words after TAG on each line of TEXT that starts with it, a list a line. */
export const words = (text: string, tag: string): string[][] =>
  text
    .split("\n")
    .filter((l) => l.startsWith(`${tag} `) || l === tag)
    .map((l) => l.slice(tag.length).trim().split(/\s+/).filter(Boolean));

/**
 * The files a text names (a path with an extension), in order: what the hook's
 * lines name, read without their wording.
 */
export const named = (text: string): string[] =>
  text.match(/(?:[\w.-]+\/)*[\w-]+(?:\.[\w-]+)*\.(?:mjs|ts|tsx|json|md|sh)\b/g) ?? [];

/** The stub vitest's arguments for a run of the sample config's whole tooling tests. */
export const TOOLS = "run --project tools:unit";

/**
 * One test file's folder, removed when the file ends, for its repos (`root`), the stubs' log
 * (`calls`) and the check's state (`state`), and `hook`, which runs SCRIPT in one of them: a file
 * of loops/, check-hook.sh, named by each test file as the one it tests.
 */
export function hookBox(script: string) {
  const root = realpathSync(tempDir("check-hook-"));
  afterAll(() => removeTemp(root));
  return { root, ...hookAt(script, root) };
}

type Finished = { onTestFinished: (fn: () => void) => void };

/**
 * How many of a file's cases run at once: half the cores (the physical ones where known), at
 * least 2 and at most 5 (Vitest's maxConcurrency). Two such files in a check then fill them;
 * more cases only slow each other past their limits.
 */
const caseSlots = () => {
  let free = Math.max(2, Math.min(5, Math.floor((testCores() ?? availableParallelism()) / 2)));
  const waiting: (() => void)[] = [];
  return {
    take: () => (free > 0 ? void free-- : new Promise<void>((r) => void waiting.push(r))),
    give: () => {
      const next = waiting.shift();
      if (next) next();
      else free++;
    },
  };
};

/**
 * Call once at the top of a test file whose concurrent cases each run SCRIPT in their own copy of
 * a template (a folder under `root` holding one repo). A run is 2 to 11 node starts, most of
 * their CPU spent compiling, and Node's cache keys a module by its path, so a copy's own path
 * missed every time: the file's cases share one (compile-cache.ts), which `warm` fills in
 * beforeAll. A case's slot is taken in beforeEach: its wait counts against the hook's limit, not
 * the case's (RISA-4604).
 */
export function useHookCases(script: string) {
  const root = realpathSync(tempDir("check-hook-"));
  afterAll(() => removeTemp(root));
  const cache = useCompileCache();
  const slots = caseSlots();
  beforeEach(() => slots.take());
  afterEach(() => slots.give());
  const copy = (template: string, name: string) => {
    const dir = copyFixture(template, "check-hook-", [name]);
    return { dir, repo: join(dir, name), ...hookAt(script, dir, cache(dir)) };
  };
  return {
    root,
    /**
     * A case's own copy of TEMPLATE, whose repo is the folder NAME, removed when the case ends.
     * `git` runs in it, throwing on a failure, and `on` runs the hook in it on BRANCH.
     */
    lane: ({ onTestFinished }: Finished, template: string, name = "repo") => {
      const box = copy(template, name);
      onTestFinished(() => removeTemp(box.dir));
      const git = (...args: string[]) => gitIn(box.repo, ...args);
      const on = (branch: string, args: string[], extra: Record<string, string> = {}) => {
        git("checkout", "-q", branch);
        return box.hookAsync(args, extra, box.repo, box.repo, onTestFinished);
      };
      return { ...box, git, on };
    },
    /** One run of ARGS in a copy of TEMPLATE (on BRANCH), filling the shared cache for the cases. */
    warm: (
      template: string,
      args: string[],
      {
        name = "repo",
        branch = "",
        env = {},
      }: { name?: string; branch?: string; env?: Record<string, string> } = {},
    ) => {
      const { dir, repo, hook } = copy(template, name);
      if (branch) gitIn(repo, "checkout", "-q", branch);
      const r = hook(args, env, repo, repo);
      removeTemp(dir);
      if (r.status !== 0) throw new Error(`the warming run failed (${r.status}): ${r.err}${r.out}`);
    },
  };
}

/**
 * hookBox's stubs' log, state and `hook` in ROOT, a folder the caller owns, with `hookAsync`
 * too: the same run in a spawned process group, which the case's ON_FINISHED kills, so
 * concurrent cases each on their own copy of a fixture run side by side (RISA-3954). NODE_ENV:
 * more environment for every run.
 */
export function hookAt(script: string, root: string, nodeEnv: Record<string, string> = {}) {
  const calls = join(root, "calls");
  const state = join(root, "state");
  const { RISA_CONFIG: _, ...env } = process.env;
  /** SCRIPT's command and options for ARGS of the repo at AT, from CWD; the calls and state emptied. */
  const start = (args: string[], extra: Record<string, string>, cwd: string, at: string) => {
    writeFileSync(calls, "");
    rmSync(`${calls}.seen`, { force: true });
    rmSync(state, { recursive: true, force: true });
    mkdirSync(state);
    const argv = [join(at, "loops", script), ...args];
    return {
      argv,
      cwd,
      env: {
        ...env,
        ...nodeEnv,
        STUB_CALLS: calls,
        STUB_TESTS: "",
        STUB_TIMES: "",
        STUB_UNHANDLED: "",
        STUB_TITLE: "",
        STUB_LIST: "",
        SAMPLE_CHECK_EXIT: "",
        RISA_CHECK_STATE: state,
        RISA_CHECK_RERUN_MAX: "",
        ...extra,
      },
    };
  };
  /** SCRIPT ARGS of the repo at AT, from CWD, with EXTRA in its env; the calls and state emptied first. */
  const hook = (
    args: string[],
    extra: Record<string, string> = {},
    cwd: string = join(root, "repo"),
    at: string = join(root, "repo"),
  ) => {
    const { argv, ...opts } = start(args, extra, cwd, at);
    const r = runGroup("bash", argv, { ...opts, encoding: "utf8" });
    return result(r.status, r.stdout ?? "", r.stderr ?? "");
  };
  /**
   * hook's run, spawned: ON_FINISHED (the case's onTestFinished) ends its group. A run that ends
   * after its case (a timeout, its folder removed) settles with what is left, the stubs' log read
   * as empty, never an uncaught ENOENT (RISA-4241); a read failing while the case runs rejects.
   */
  const hookAsync = (
    args: string[],
    extra: Record<string, string>,
    cwd: string,
    at: string,
    onFinished: (fn: () => void) => void,
  ): Promise<ReturnType<typeof result>> =>
    new Promise((resolve, reject) => {
      const { argv, ...opts } = start(args, extra, cwd, at);
      let ended = false;
      onFinished(() => {
        ended = true;
      });
      const child = spawnGroup("bash", argv, { ...opts, stdio: ["ignore", "pipe", "pipe"], onFinished });
      let out = "";
      let err = "";
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (d: string) => (out += d));
      child.stderr?.on("data", (d: string) => (err += d));
      child.on("error", reject);
      child.on("close", (status: number | null) => {
        try {
          resolve(result(status, out, err, ended));
        } catch (e) {
          reject(e);
        }
      });
    });
  /**
   * A run's exit STATUS, its OUT and ERR, read with the stubs' log and the state files; ENDED, a
   * run outliving its case, reads a missing log as empty.
   */
  const result = (status: number | null, out: string, err: string, ended = false) => {
    const read = (name: string) =>
      existsSync(join(state, name))
        ? readFileSync(join(state, name), "utf8").trim().split("\n").filter(Boolean)
        : [];
    return {
      status,
      out,
      err,
      // The stubs' lists: the sample check's arguments, testFile's and affectedTests'
      // files, the stub pnpm's folder and arguments, the quarantine stub's run and
      // skipped tests; null for a stub that never ran.
      sample: words(out, "sample check:")[0] ?? null,
      testFile: words(out, "test file:")[0] ?? null,
      affected: words(out, "affected:")[0] ?? null,
      pnpm: words(out, "pnpm ran:")[0] ?? null,
      tested: words(out, "ran:").flat(),
      skipped: words(out, "skipped:").flat(),
      // --steps' steps and --files' count
      steps: out.trim().split(","),
      count: /^\d+\n$/.test(out) ? Number(out) : null,
      ran: (ended && !existsSync(calls) ? "" : readFileSync(calls, "utf8"))
        .trimEnd()
        .split("\n")
        .filter(Boolean),
      step: read("step")[0],
      failed: read("failed"),
      flaky: read("flaky"),
      times: read("times"),
      slowest: read("slowest"),
    };
  };
  return { calls, state, hook, hookAsync };
}
