// arms-record.ts: the harness of the records of serve, dev-sync (commands/arms-checkout.test.mjs) and
// check (commands/arms-check.test.mjs), ddd-command-router-1-3-2 slice 1. A case runs through both doors,
// bin/risa and the front door (`node loops/commands/cli.ts`), or, when it says so (frontOnly), through
// the front door alone, each in a fresh temp project of its own, a copy of one built once per config
// (dev-sync moves the trunk, check writes its record): a git repo with the sample config (with a
// serve and a migrationsBehind hook), a copy of loops/ and bin/risa, a topic's worktree .loops/t on its
// branch with a commit of its own, and a slice's worktree .loops/t-1 on its branch with one more.
// Every program the commands start or read is a stub: the serve and migrationsBehind hooks
// (tools/serve.sh, tools/migrations.sh), the plan checker (check-plan.mjs), the check hook script
// (check-hook.sh), the budget (check-budget.ts), the lease (lease.sh) and the times summary
// (check-times.ts). A stub prints its path, its arguments, its folder, each RISA_* variable and
// TRUNK, whether CDPATH is set and the folder put first on PATH; one whose output the command
// reads keeps that output in the shape the command parses and writes those lines (and its stdin)
// to a log the block holds. The two doors must print the same. Temp paths read <root>; a commit
// is named by what held it when the set-up ended: <trunk> (the main checkout's trunk), <origin>
// (origin's trunk), <topic> (topic/t's tip), <slice> (part/t/1's tip), any other c1, c2, … by
// first appearance in the block, its short form <name:short>; epoch seconds read <epoch>,
// mktemp's suffix <rand>, the running Node's version <node>, and each of a case's marks its
// marker. A case with a terminal runs under script(1).
// runs() gives the runs as data (Seen: the stubs' starts parsed by startsIn(), the session starts
// by launches()), which the tests check; a block's text serves only to compare the two doors.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { poolCores, scaledWait } from "./test-limits.mjs";
import { useCompileCache } from "./compile-cache.ts";
import { copyLoops } from "./test-loops-files.mjs";
import { runGroup, runShort, spawnGroup, tempDir, testTempDir } from "./test-temp.mjs";

const BIN_RISA = fileURLToPath(new URL("../../bin/risa", import.meta.url));
export const SAMPLE = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const POOL = Math.max(2, Math.min(poolCores(), 12));
const NODE = process.execPath;
export const TRUNK: string = SAMPLE.branches.trunk;
export const PRD: string = SAMPLE.branches.prefixes.prd;
const SLICE: string = SAMPLE.branches.prefixes.slice;
export const BACKLOG: string = SAMPLE.paths.backlog;

/** The lines every stub prints, in bash: its file, arguments, folder, variables, CDPATH, PATH. */
const SHELL_LINES = `stub_lines() {
  printf 'file %s\\n' "$0"
  for a in "$@"; do printf 'arg %s\\n' "$a"; done
  printf 'pwd %s\\n' "$(pwd -P)"
  env | grep -E '^(RISA_[A-Za-z0-9_]*|TRUNK)=' | LC_ALL=C sort | sed 's/^/env /'
  if [[ -n \${CDPATH+x} ]]; then echo 'cdpath set'; else echo 'cdpath unset'; fi
  if [[ $PATH == "$STUB_PATH" ]]; then echo 'path same'
  elif [[ $PATH == *":$STUB_PATH" ]]; then echo "path first \${PATH%":$STUB_PATH"}"
  else echo 'path other'; fi
}`;

/** The serve hook's script: what it was given, on stdout; exit STUB_SERVE_EXIT. */
const SERVE_HOOK = `#!/usr/bin/env bash
${SHELL_LINES}
stub_lines "$@"
exit "\${STUB_SERVE_EXIT:-0}"
`;

/** The migrationsBehind hook's script: what it was given, to the log; STUB_MIGRATIONS=behind fails. */
const MIGRATIONS_HOOK = `#!/usr/bin/env bash
${SHELL_LINES}
stub_lines "$@" >> "$STUB_LOG"
if [[ \${STUB_MIGRATIONS:-} == behind ]]; then echo "2 migrations behind"; exit 1; fi
`;

/**
 * The check hook script: --budget passes, and --steps and --files answer (all logged); anything
 * else, which the lease stub never reaches, prints what it was given.
 */
const CHECK_HOOK = `#!/usr/bin/env bash
${SHELL_LINES}
case \${1:-} in
  --budget) stub_lines "$@" >> "$STUB_LOG" ;;
  --steps) stub_lines "$@" >> "$STUB_LOG"; echo "typecheck lint unit" ;;
  --files) stub_lines "$@" >> "$STUB_LOG"; echo "3" ;;
  *) stub_lines "$@" ;;
esac
`;

/**
 * The lease: what it was given, on stdout; STUB_LEASE a code to exit with, or capped (exit 0);
 * edit-CODE writes an untracked file in the worktree first, commit-CODE commits one there
 * (shared/check-quick.test.mjs: the tree moving while the check runs, RISA-4452).
 */
const LEASE = `#!/usr/bin/env bash
${SHELL_LINES}
stub_lines "$@"
case \${STUB_LEASE:-0} in
  capped) touch "$RISA_CHECK_CAPPED"; exit 0 ;;
  edit-*) echo x > during-check.txt; exit "\${STUB_LEASE#edit-}" ;;
  commit-*) echo x > during-check.txt; git add during-check.txt; git commit -qm "feat: during the check"; exit "\${STUB_LEASE#commit-}" ;;
  *) exit "\${STUB_LEASE:-0}" ;;
esac
`;

/** A Node helper: what it was given (and its stdin with STDIN) goes to STUB_LOG; BODY answers. */
const NODE_STUB = (body: string, stdin = false) => `import { appendFileSync, readFileSync } from "node:fs";
const env = process.env;
const lines = [\`file \${process.argv[1]}\`, ...process.argv.slice(2).map((a) => \`arg \${a}\`), \`pwd \${process.cwd()}\`];
for (const k of Object.keys(env).filter((k) => /^RISA_/.test(k) || k === "TRUNK").sort()) lines.push(\`env \${k}=\${env[k]}\`);
lines.push(env.CDPATH === undefined ? "cdpath unset" : "cdpath set");
const p = env.PATH ?? "";
const base = env.STUB_PATH ?? "";
lines.push(p === base ? "path same" : p.endsWith(\`:\${base}\`) ? \`path first \${p.slice(0, -base.length - 1)}\` : "path other");
${stdin ? 'for (const l of readFileSync(0, "utf8").split("\\n").filter(Boolean)) lines.push(`stdin ${l}`);\n' : ""}if (env.STUB_LOG) appendFileSync(env.STUB_LOG, \`\${lines.join("\\n")}\\n\`);
${body}
`;

/**
 * The plan checker: three lines, the mode it was asked for, no tooling, no own tests; STUB_PLAN
 * tooling (tooling 1, two own tests), empty (no output), fail (a line on stderr, exit 1).
 */
const PLAN_STUB = NODE_STUB(
  `const mode = process.argv[process.argv.indexOf("--mode") + 1];
const how = env.STUB_PLAN ?? "plain";
if (how === "fail") {
  console.error("check-plan stub: can't read the diff");
  process.exit(1);
}
if (how === "tooling") process.stdout.write(\`\${mode}\\n1\\nloops/a.test.mjs loops/b.test.mjs\\n\`);
else if (how !== "empty") process.stdout.write(\`\${mode}\\n0\\n\\n\`);
`,
  true,
);

/** The budget: --expect answers 42. */
const BUDGET_STUB = NODE_STUB(`process.stdout.write("42\\n");`);

/** The times summary: what it was given, on stdout. */
const TIMES_STUB = NODE_STUB(
  `process.stdout.write(readFileSync(env.STUB_LOG, "utf8"));
appendFileSync(env.STUB_LOG, "");
`,
);

/** A Node in nvm's layout saying it is VERSION. */
const nvmNode = (version: string) => `#!/bin/bash
case \${1:-} in -v | --version) echo v${version}; exit 0 ;; esac
exec ${JSON.stringify(NODE)} "$@"
`;

/** git ARGS (with -C CWD when CWD is set): its stdout, trimmed; a failure throws with its stderr. */
function gitRun(cwd: string | null, args: string[]): string {
  const r = runShort("git", cwd ? ["-C", cwd, ...args] : args, { encoding: "utf8", limit: 30 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${String(r.stderr)}`);
  return String(r.stdout).trim();
}
export const git = (cwd: string, ...a: string[]): string => gitRun(cwd, a);

/** CMD ARGS in a process of its own, so the pool's other runs go on meanwhile: a failure throws with its stderr. */
async function runAsync(cmd: string, args: string[]): Promise<void> {
  const child = spawnGroup(cmd, args, { stdio: ["ignore", "ignore", "pipe"], limit: 60 });
  let err = "";
  child.stderr?.on("data", (d: Uint8Array) => {
    err += d;
  });
  const code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  child.stopGroup();
  if (code !== 0) throw new Error(`${cmd} ${args.join(" ")}: exit ${code}: ${err}`);
}

/** git ARGS (with -C CWD when CWD is set), in a process of its own. */
const gitAsync = (cwd: string | null, ...args: string[]): Promise<void> =>
  runAsync("git", cwd ? ["-C", cwd, ...args] : args);

/** git with no template: no sample hooks, so a project's copy has fewer files. */
const NO_TEMPLATE = "--template=";
export const gitDir = (dir: string): string => git(dir, "rev-parse", "--absolute-git-dir");

/** The tool in DIR: loops/ (the front door, lib.sh, unsynced.sh and what they run), bin/risa, the stubs. */
function installTool(dir: string): void {
  copyLoops(dir, {
    roots: [
      "loops/commands/cli.ts",
      "loops/commands/launch.ts",
      "loops/config/machine.ts",
      "loops/config/config.ts",
      "loops/config/host.ts",
    ],
    extra: ["shared/lib.sh", "landing/unsynced.sh", "backlog-config.sh"],
  });
  mkdirSync(join(dir, "bin"), { recursive: true });
  copyFileSync(BIN_RISA, join(dir, "bin/risa"));
  chmodSync(join(dir, "bin/risa"), 0o755);
  const stub = (rel: string, text: string) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text, { mode: 0o755 });
  };
  stub("loops/check-plan.mjs", PLAN_STUB);
  stub("loops/check-hook.sh", CHECK_HOOK);
  stub("loops/check-budget.ts", BUDGET_STUB);
  stub("loops/testing/check-times.ts", TIMES_STUB);
  stub("loops/lease.sh", LEASE);
  // The notice board runs in the front door: silenced, and no part of a block.
  stub(
    "loops/attention/notice-gate.ts",
    'export const gateText = () => "";\nexport const statusText = gateText;\n',
  );
}

/** A case's temp project. */
export interface Project {
  root: string;
  repo: string;
  home: string;
  tool: string;
  wt: string;
  slice: string;
  other: string;
}

/** One case of a record. */
export interface Case {
  /** what the block shows */
  name: string;
  /** the command line after `risa` */
  args: string[];
  /** where it runs: main (default), wt, slice, outside, or a path from the repo */
  at?: string;
  /** variables over the base */
  env?: (f: Project) => Record<string, string>;
  /** the project config's change */
  config?: (c: any) => void;
  /** the project has a bare origin (dev-sync) */
  origin?: boolean;
  /** more set-up, the same for every case naming this function: done once, in the project the cases copy */
  base?: (repo: string) => void;
  /** more set-up after the project is made */
  setup?: (f: Project) => void;
  /** the tool folder (default: the repo's own) */
  tool?: (f: Project) => string;
  /** lines the block adds after the run */
  after?: (f: Project) => string;
  /** run with a terminal on stdin and stdout (script(1)), stderr in the same stream */
  tty?: boolean;
  /** each [text, marker]: the number or word TEXT reads MARKER in the block (read at the run) */
  marks?: () => [string, string][];
  /** run through the front door alone, where another test proves the two doors alike (default: both) */
  frontOnly?: boolean;
}

const GIT_CONFIG = [
  ["user.email", "test@example.com"],
  ["user.name", "Test"],
  ["commit.gpgsign", "false"],
  ["core.hooksPath", "/dev/null"],
  // A copied checkout's files keep their times, not their inodes: without these two it reads as changed.
  ["core.checkStat", "minimal"],
  ["core.trustctime", "false"],
];

/**
 * The project a case copies: ROOT/repo (main on the trunk with the tool, the config, the hooks'
 * scripts), .loops/t on topic/t (one commit, t.txt), .loops/t-1 on part/t/1 (one more, s.txt),
 * ROOT/home (nvm with a v23.1.0), ROOT/outside (no repo), ROOT/tmp; with ORIGIN, ROOT/origin.git
 * (bare, the repo's origin, holding the trunk) and ROOT/other (a clone of it). BASE (the case's
 * more set-up) runs in the repo last. Its git runs in processes of their own, so the pool's other
 * runs go on meanwhile (RISA-3277); its objects end packed and no git folder has sample hooks:
 * each run copies the project, and its time goes by the number of files.
 */
async function buildProject(config: any, origin: boolean, base: Case["base"]): Promise<string> {
  const root = realpathSync(tempDir("arms-record-base-"));
  const repo = join(root, "repo");
  const home = join(root, "home");
  for (const d of [repo, home, join(root, "outside"), join(root, "tmp")]) mkdirSync(d);
  await gitAsync(null, "init", "-q", NO_TEMPLATE, "-b", TRUNK, repo);
  for (const [k, v] of GIT_CONFIG) await gitAsync(repo, "config", k, v);
  installTool(repo);
  writeFileSync(join(repo, "risa.json"), `${JSON.stringify(config, null, 2)}\n`);
  mkdirSync(join(repo, "tools"));
  writeFileSync(join(repo, "tools/serve.sh"), SERVE_HOOK, { mode: 0o755 });
  writeFileSync(join(repo, "tools/migrations.sh"), MIGRATIONS_HOOK, { mode: 0o755 });
  mkdirSync(join(repo, dirname(BACKLOG)), { recursive: true });
  writeFileSync(join(repo, BACKLOG), "# Backlog\n");
  writeFileSync(join(repo, ".gitignore"), ".loops/\n.nvmrc\n");
  await gitAsync(repo, "add", "-A");
  await gitAsync(repo, "commit", "-qm", "init");
  const wt = join(repo, ".loops/t");
  const slice = join(repo, ".loops/t-1");
  await gitAsync(repo, "worktree", "add", "-q", "-b", `${PRD}t`, wt);
  writeFileSync(join(wt, "t.txt"), "t\n");
  await gitAsync(wt, "add", "-A");
  await gitAsync(wt, "commit", "-qm", "feat: the topic's own");
  await gitAsync(repo, "worktree", "add", "-q", "-b", `${SLICE}t/1`, slice, `${PRD}t`);
  writeFileSync(join(slice, "s.txt"), "s\n");
  await gitAsync(slice, "add", "-A");
  await gitAsync(slice, "commit", "-qm", "feat: the slice's own");
  const bin = join(home, "nvm/versions/node/v23.1.0/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "node"), nvmNode("23.1.0"), { mode: 0o755 });
  const repos = [repo];
  if (origin) {
    const other = join(root, "other");
    const bare = join(root, "origin.git");
    await gitAsync(null, "init", "-q", NO_TEMPLATE, "--bare", "-b", TRUNK, bare);
    await gitAsync(repo, "remote", "add", "origin", bare);
    await gitAsync(repo, "push", "-q", "origin", TRUNK);
    await gitAsync(null, "clone", "-q", NO_TEMPLATE, "-b", TRUNK, bare, other);
    for (const [k, v] of GIT_CONFIG) await gitAsync(other, "config", k, v);
    repos.push(bare, other);
  }
  base?.(repo);
  for (const r of repos) await gitAsync(r, "repack", "-adq");
  return root;
}

/** The files of a project naming its own folder: the worktrees' links, the remotes' URLs. */
const PATH_FILES = [
  "repo/.loops/t/.git",
  "repo/.loops/t-1/.git",
  "repo/.git/worktrees/t/gitdir",
  "repo/.git/worktrees/t-1/gitdir",
  "repo/.git/config",
  "other/.git/config",
];

/** The projects built so far, by base, then config and origin: their git commands run once a file, not once a run. */
const built = new Map<Case["base"], Map<string, Promise<string>>>();

/** The project C copies, built on first use; runs wanting it meanwhile wait on the one build. */
function baseFor(c: Case): Promise<string> {
  const config = structuredClone(SAMPLE);
  config.hooks.serve = "bash tools/serve.sh";
  config.hooks.migrationsBehind = "bash tools/migrations.sh";
  c.config?.(config);
  const key = JSON.stringify([config, !!c.origin]);
  const same = built.get(c.base) ?? new Map<string, Promise<string>>();
  built.set(c.base, same);
  const there = same.get(key);
  if (there) return there;
  const root = buildProject(config, !!c.origin, c.base);
  same.set(key, root);
  return root;
}

/**
 * cp's flags for a copy whose files share their blocks with the base's until written: a clone on
 * APFS (darwin), a reflink where the file system has them (else a plain copy, GNU cp).
 */
const CLONE = process.platform === "darwin" ? ["-c"] : ["--reflink=auto"];

/** C's own temp project: a copy of the one built for its config, origin and base. */
async function project(c: Case): Promise<Project> {
  const from = await baseFor(c);
  const root = realpathSync(testTempDir("arms-record-"));
  try {
    await runAsync("cp", [...CLONE, "-Rp", `${from}/.`, root]);
  } catch {
    // No clones on this file system (darwin's cp -c fails there): a plain copy.
    await rm(root, { recursive: true, force: true });
    mkdirSync(root);
    await runAsync("cp", ["-Rp", `${from}/.`, root]);
  }
  for (const rel of PATH_FILES) {
    const file = join(root, rel);
    if (existsSync(file)) writeFileSync(file, readFileSync(file, "utf8").replaceAll(from, root));
  }
  const repo = join(root, "repo");
  return {
    root,
    repo,
    home: join(root, "home"),
    tool: repo,
    wt: join(repo, ".loops/t"),
    slice: join(repo, ".loops/t-1"),
    other: join(root, "other"),
  };
}

/** A setup writing an .nvmrc naming V in the main checkout. */
export const nvmrc = (v: string) => (f: Project) => writeFileSync(join(f.repo, ".nvmrc"), `${v}\n`);
const release = (f: Project) => join(f.home, ".risa/releases/v9.9.9");
const listed = (f: Project) => {
  const file = join(f.root, "machine.json");
  writeFileSync(file, `${JSON.stringify({ repos: [{ path: f.repo }] }, null, 2)}\n`);
  return { RISA_MACHINE_CONFIG: file };
};
/** A case's fields for an installed copy: the tool in a release folder, the project listed. */
export const installed = {
  env: listed,
  tool: release,
  setup: (f: Project) => installTool(release(f)),
};

/** A commit on the main checkout's trunk. */
export function local(f: Project, file: string, text: string, msg = "feat: local"): void {
  writeFileSync(join(f.repo, file), text);
  git(f.repo, "add", "-A");
  git(f.repo, "commit", "-qm", msg);
}

const compileCache = useCompileCache();

/** The same environment everywhere: no inherited RISA_*, a temp HOME and TMPDIR, no machine config. */
function baseEnv(f: Project): Record<string, string> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) =>
        !k.startsWith("RISA_") &&
        !k.startsWith("STUB_") &&
        !k.startsWith("GIT_") &&
        !["TRUNK", "CDPATH"].includes(k),
    ),
  );
  const path = `${dirname(NODE)}:${process.env.PATH}`;
  return {
    ...env,
    HOME: f.home,
    TMPDIR: join(f.root, "tmp"),
    PATH: path,
    STUB_PATH: path,
    CDPATH: f.root,
    ...compileCache(f.root),
    NVM_DIR: join(f.home, "nvm"),
    RISA_MACHINE_CONFIG: "",
    RISA_NO_PIN: "1",
  };
}

/** Where a case runs, from its `at`. */
function cwdOf(f: Project, at: string | undefined): string {
  if (!at || at === "main") return f.repo;
  if (at === "wt") return f.wt;
  if (at === "slice") return f.slice;
  if (at === "outside") return join(f.root, "outside");
  return join(f.repo, at);
}

interface Run {
  code: number | string;
  out: string;
  err: string;
  log: string;
}

/** script(1)'s stream as plain lines: no carriage returns, no echo of stdin's end (^D, backspaces) first. */
function untty(s: string): string {
  let t = s.replaceAll("\r\n", "\n").replaceAll("\r", "");
  for (;;) {
    const next = t.startsWith("^D") ? t.slice(2) : t.startsWith("\b") ? t.slice(1) : t;
    if (next === t) return t;
    t = next;
  }
}

/**
 * A run's limit in seconds, scaled for the load and a throttled CPU (on a slowed one a check
 * outran a fixed 60 s, RISA-3882). Read once, as the tests' own limits are; at most 140, under the 150 s fixed limit
 * of commands/arms-plan.test.mjs.
 */
const RUN_LIMIT = Math.min(140, Math.ceil(scaledWait(60_000) / 1000));

/** Runs C through one door (risa: TOOL/bin/risa; cli.ts: NODE TOOL/loops/commands/cli.ts): code, stdout, stderr, the log. */
function runDoor(f: Project, c: Case, door: string): Promise<Run> {
  const log = join(f.root, "stub.log");
  writeFileSync(log, "");
  const tool = c.tool ? c.tool(f) : f.tool;
  const env = { ...baseEnv(f), ...(c.env ? c.env(f) : {}), STUB_LOG: log };
  let start = door === "risa" ? [join(tool, "bin/risa")] : [NODE, join(tool, "loops/commands/cli.ts")];
  if (c.tty) {
    const line = [...start, ...c.args].map((a) => `'${a.replaceAll("'", "'\\''")}'`).join(" ");
    start =
      process.platform === "darwin"
        ? ["script", "-q", "/dev/null", ...start]
        : // util-linux's script(1) waits out every child it has, and the limit's watchdog, forked
          // before spawnGroup's exec, would be one: a bash between them keeps it the bash's.
          ["bash", "-c", 'script -qec "$1" /dev/null; exit $?', "bash", line];
  }
  const cwd = cwdOf(f, c.at);
  mkdirSync(cwd, { recursive: true });
  return new Promise((resolve, reject) => {
    const args = c.tty && process.platform !== "darwin" ? [] : c.args;
    const child = spawnGroup(start[0], [...start.slice(1), ...args], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      limit: RUN_LIMIT,
    });
    let out = "";
    let err = "";
    child.stdout?.on("data", (d: Uint8Array) => {
      out += d;
    });
    child.stderr?.on("data", (d: Uint8Array) => {
      err += d;
    });
    child.on("error", reject);
    child.on("close", (code: number | null, signal: NodeJS.Signals | null) =>
      resolve({
        code: code ?? `signal ${signal}`,
        out: c.tty ? untty(out) : out,
        err,
        log: readFileSync(log, "utf8"),
      }),
    );
  });
}

/** The branches of the checkout or bare repo DIR and their commits; none when it isn't there. */
function branchesOf(dir: string): Map<string, string> {
  if (!existsSync(dir)) return new Map();
  const lines = git(dir, "for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads").split("\n");
  return new Map(lines.filter(Boolean).map((l) => l.split(" ") as [string, string]));
}

/** The commits the set-up left at the four places a block names, in that order (a commit two hold: the first). */
function shaNames(f: Project): Map<string, string> {
  const repo = branchesOf(f.repo);
  const origin = branchesOf(join(f.root, "origin.git"));
  const names = new Map<string, string>();
  for (const [sha, name] of [
    [repo.get(TRUNK), "trunk"],
    [origin.get(TRUNK), "origin"],
    [repo.get(`${PRD}t`), "topic"],
    [repo.get(`${SLICE}t/1`), "slice"],
  ] as const) {
    if (sha && !names.has(sha)) names.set(sha, name);
  }
  return names;
}

/** Every commit in F's repo and its origin. */
function shasOf(f: Project): string[] {
  const all = new Set(git(f.repo, "log", "--all", "--format=%H").split("\n").filter(Boolean));
  const origin = join(f.root, "origin.git");
  if (existsSync(origin))
    for (const s of git(origin, "log", "--all", "--format=%H").split("\n")) if (s) all.add(s);
  return [...all];
}

/** A run's commits: the set-up's names, and every commit there once the run ended. */
interface Shas {
  names: Map<string, string>;
  all: string[];
}

/**
 * TEXT with temp paths, commits (NAMES', else c1, c2, … by first appearance), epoch seconds,
 * mktemp's suffix and the running Node's version as markers.
 */
function normal(f: Project, { names, all: shas }: Shas, text: string): string {
  let t = text.replaceAll(f.root, "<root>").replaceAll(process.version, "<node>");
  const seen = (s: string) => {
    const at = [t.indexOf(s), t.indexOf(s.slice(0, 7))].filter((i) => i >= 0);
    return at.length ? Math.min(...at) : -1;
  };
  const others = shas
    .filter((s) => !names.has(s))
    .map((s) => [s, seen(s)] as const)
    .filter(([, i]) => i >= 0)
    .sort((a, b) => a[1] - b[1]);
  const all = [...names, ...others.map(([s], i) => [s, `c${i + 1}`] as const)];
  for (const [s, n] of all) t = t.replaceAll(s, `<${n}>`);
  for (const [s, n] of all) t = t.replaceAll(s.slice(0, 7), `<${n}:short>`);
  return t
    .replace(/\b\d{10}\b/g, "<epoch>")
    .replace(/(risa-check-capped|risa-check-files)\.\w+/g, "$1.<rand>");
}

const quote = (a: string) => (/^[\w./=@:-]+$/.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`);

/** One start a stub printed or logged: its file, arguments, folder, RISA_* and TRUNK, CDPATH, PATH. */
export interface Start {
  file: string;
  args: string[];
  pwd: string;
  env: Record<string, string>;
  /** CDPATH was set in the start's environment */
  cdpath: boolean;
  /** the folder put first on PATH, or "" (PATH as given) or "other" */
  first: string;
}

/** TEXT's stub starts in order, and its other lines (an argument holding a newline kept whole). */
export function startsIn(text: string): { starts: Start[]; lines: string[] } {
  const starts: Start[] = [];
  const lines: string[] = [];
  let cur: Start | null = null;
  let inArgs = false;
  for (const l of text.split("\n")) {
    const m = /^(file|arg|pwd|env|cdpath|path) (.*)$/.exec(l);
    if (m?.[1] === "file") {
      cur = { file: m[2], args: [], pwd: "", env: {}, cdpath: false, first: "" };
      starts.push(cur);
      inArgs = true;
    } else if (cur && m?.[1] === "arg" && inArgs) cur.args.push(m[2]);
    else if (cur && !m && inArgs && cur.args.length) cur.args[cur.args.length - 1] += `\n${l}`;
    else if (cur && m?.[1] === "pwd") {
      cur.pwd = m[2];
      inArgs = false;
    } else if (cur && m?.[1] === "env") {
      const at = m[2].indexOf("=");
      cur.env[m[2].slice(0, at)] = m[2].slice(at + 1);
    } else if (cur && m?.[1] === "cdpath") cur.cdpath = m[2] === "set";
    else if (cur && m?.[1] === "path") {
      cur.first = m[2] === "same" ? "" : m[2].startsWith("first ") ? m[2].slice(6) : "other";
      cur = null;
    } else {
      cur = null;
      if (l) lines.push(l);
    }
  }
  return { starts, lines };
}

/** A door's run as data, its paths and commits as markers: the starts, printed and logged, apart. */
export interface Seen {
  code: number | string;
  out: string;
  err: string;
  log: string;
  after: string;
  /** the starts stdout printed (a stub started in the foreground) */
  started: Start[];
  /** the starts the log holds (helpers started in the background or read) */
  logged: Start[];
  /** stdout's lines that are no start's */
  lines: string[];
}

/** R's parts in F as SEEN, each through normal() and the case's marks. */
function seenOf(f: Project, shas: Shas, c: Case, r: Run, after: string): Seen {
  const mark = (s: string) => {
    let t = normal(f, shas, s);
    for (const [from, to] of c.marks?.() ?? [])
      t = t.replace(new RegExp(`\\b${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g"), to);
    return t;
  };
  const [out, err, log] = [r.out, r.err, r.log].map(mark);
  const printed = startsIn(out);
  return {
    code: r.code,
    out,
    err,
    log,
    after: mark(after),
    started: printed.starts,
    logged: startsIn(log).starts,
    lines: printed.lines,
  };
}

/** C's block from one door's run R in F: its header, stdout, stderr, the log, then C's after. */
function blockOf(f: Project, shas: Shas, group: string, c: Case, r: Run, after: string): string {
  const parts = [
    `===== ${group}: ${c.name}\nrisa ${c.args.map(quote).join(" ")}  ·  in ${c.at ?? "main"}  ·  exit ${r.code}\n`,
  ];
  if (r.out) parts.push(`--- stdout\n${r.out}`);
  if (r.err) parts.push(`--- stderr\n${r.err}`);
  if (r.log) parts.push(`--- log\n${r.log}`);
  if (c.after) parts.push(`--- after\n${after}`);
  // The case's marks after the harness's, so a pid never meets a number normal() reads (RISA-2849).
  let text = normal(
    f,
    shas,
    parts.map((p) => (p.endsWith("\n") ? p : `${p}\n(no newline at end)\n`)).join(""),
  );
  for (const [from, to] of c.marks?.() ?? [])
    text = text.replace(new RegExp(`\\b${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g"), to);
  return text;
}

/** C through DOOR in a fresh project of its own: the block, and the run as data. */
async function caseRun(group: string, c: Case, door: string): Promise<{ block: string; seen: Seen }> {
  const f = await project(c);
  try {
    c.setup?.(f);
    const names = shaNames(f);
    const r = await runDoor(f, c, door);
    const after = c.after ? c.after(f) : "";
    const shas = { names, all: shasOf(f) };
    return { block: blockOf(f, shas, group, c, r, after), seen: seenOf(f, shas, c, r, after) };
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
}

/**
 * Runs each [group, case] through its doors (both, or the front door alone: frontOnly), POOL at
 * once: bin/risa's runs (a frontOnly case's one run), in order, and what differed.
 */
async function both(
  cases: [string, Case][],
): Promise<{ runs: { block: string; seen: Seen }[]; differ: string[] }> {
  const jobs = cases.flatMap(([g, c], i) =>
    (c.frontOnly ? ["cli.ts"] : ["risa", "cli.ts"]).map((door) => ({ i, g, c, door })),
  );
  const got: Record<string, { block: string; seen: Seen }>[] = cases.map(() => ({}));
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const j = jobs[next++];
      got[j.i][j.door] = await caseRun(j.g, j.c, j.door);
    }
  };
  await Promise.all(Array.from({ length: POOL }, worker));
  const differ = got
    .filter((b) => b.risa && b.risa.block !== b["cli.ts"].block)
    .map((b) => `bin/risa:\n${b.risa.block}\ncli.ts:\n${b["cli.ts"].block}`);
  return { runs: got.map((b) => b.risa ?? b["cli.ts"]), differ };
}

/** Runs each [group, case] through its doors, POOL at once: bin/risa's runs (a frontOnly case's one run) as data, in order, and what differed. */
export async function runs(cases: [string, Case][]): Promise<{ seen: Seen[]; differ: string[] }> {
  const got = await both(cases);
  return { seen: got.runs.map((r) => r.seen), differ: got.differ };
}

/**
 * A session start as data: how (session: session.sh started; open: open-session.sh given its
 * command; hint: the command line printed for the user), the folder it runs in, session.sh's path,
 * the session's name, its flags before `--`, the model and permission mode Claude is given, and
 * the prompt's arguments (from the command, or the prompt.sh start the log holds).
 */
export interface Launch {
  how: "session" | "open" | "hint";
  dir: string;
  script: string;
  name: string;
  flags: string[];
  model: string;
  perm: string;
  prompt: string[];
}

/** The value after FLAG in ARGS, or "". */
const valueAfter = (args: string[], flag: string) =>
  args.includes(flag) ? args[args.indexOf(flag) + 1] : "";

/** A launch from session.sh's arguments. */
function launchArgs(
  how: Launch["how"],
  dir: string,
  script: string,
  args: string[],
  prompt: string[],
): Launch {
  const cut = args.indexOf("--");
  const claude = args.slice(cut + 1);
  return {
    how,
    dir,
    script,
    name: args[0],
    flags: args.slice(1, cut),
    model: valueAfter(claude, "--model"),
    perm: valueAfter(claude, "--permission-mode"),
    prompt,
  };
}

/** The words of a shell line, as bash reads them (the line is a test's own, fictional). */
function words(line: string): string[] {
  const r = runGroup("bash", ["-c", `printf '%s\\0' ${line}`], { encoding: "utf8", limit: 30 });
  return String(r.stdout).split("\0").slice(0, -1);
}

/** A printed or given command line `cd DIR && SESSION.SH NAME … -- … "$(PROMPT.SH …)"` as a launch. */
export function launchLine(how: Launch["how"], line: string): Launch | null {
  const m = /^\s*cd (\S+) && (\S+session\.sh) (.*) "\$\(\S+prompt\.sh ?(.*)\)"$/s.exec(line);
  return m ? launchArgs(how, m[1], m[2], words(m[3]), words(m[4])) : null;
}

/** SEEN's session starts, in order: session.sh's (printed, then logged), open-session.sh's, the printed hints. */
export function launches(seen: Seen): Launch[] {
  const all = [...seen.started, ...seen.logged];
  const prompts = seen.logged.filter((s) => s.file.endsWith("/prompt.sh"));
  const prompt = prompts.length ? prompts[prompts.length - 1].args : [];
  const got: Launch[] = [];
  for (const s of all) {
    if (s.file.endsWith("/loops/sessions/session.sh"))
      got.push(launchArgs("session", s.pwd, s.file, s.args, prompt));
    if (s.file.endsWith("/loops/sessions/open-session.sh")) {
      const l = launchLine("open", valueAfter(s.args, "--command"));
      if (l) got.push(l);
    }
  }
  for (const line of seen.lines) {
    const l = launchLine("hint", line);
    if (l) got.push(l);
  }
  return got;
}
