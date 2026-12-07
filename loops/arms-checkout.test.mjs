// The record of what serve, dev-sync and check start and print (ddd-command-router-1-3-2 slice
// 1, US 7): written from their prd.sh arms (and the bash library's serve_stack and dev_sync)
// before any of them moved to TypeScript, and compared byte for byte from then on
// (sample-project/arm-checkout-golden.txt). Each case runs through both doors, bin/risa and
// `bash loops/prd.sh`, each in a fresh temp project of its own (dev-sync moves the trunk, check
// writes its record): a git repo with the sample config, a copy of loops/ and bin/risa, a
// topic's worktree .loops/t on its branch with a commit of its own, and a slice's worktree
// .loops/t-1 on its branch with one more. Every program the commands start or read is a stub:
// the serve and migrationsBehind hooks (tools/serve.sh, tools/migrations.sh), the plan checker
// (check-plan.mjs), the check hook script (check-hook.sh), the budget (check-budget.mjs), the
// lease (lease.sh) and the times summary (check-times.mjs). A stub prints its path, its
// arguments, its folder, each RISA_* variable and TRUNK, whether CDPATH is set and the folder
// put first on PATH; one whose output the command reads keeps that output in the shape the
// command parses and writes those lines (and its stdin) to a log the block holds. dev-sync runs
// against a bare origin; its block says where the trunk went. serve's block adds the served
// file's last line, check's the record file. The two doors must print the same. Temp paths read
// <root>, a commit <sha> (its short form <short>), epoch seconds <epoch>, mktemp's suffix <rand>,
// the running Node's version <node>.
//
// A deliberate change to what one of these commands starts or prints updates this record in the
// same change (`pnpm exec vitest run loops/arms-checkout.test.mjs -u`).
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";
import { copyLoops } from "./test-loops-files.mjs";
import { runGroup, spawnGroup, testTempDir } from "./test-temp.mjs";

const GOLDEN = fileURLToPath(new URL("./sample-project/arm-checkout-golden.txt", import.meta.url));
const BIN_RISA = fileURLToPath(new URL("../bin/risa", import.meta.url));
const SAMPLE = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const POOL = Math.max(2, Math.min(availableParallelism(), 12));
const NODE = process.execPath;
const TRUNK = SAMPLE.branches.trunk;
const PRD = SAMPLE.branches.prefixes.prd;
const SLICE = SAMPLE.branches.prefixes.slice;
const BACKLOG = SAMPLE.paths.backlog;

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
 * The check hook script: --steps and --files answer (logged); anything else, which the lease
 * stub never reaches, prints what it was given.
 */
const CHECK_HOOK = `#!/usr/bin/env bash
${SHELL_LINES}
case \${1:-} in
  --steps) stub_lines "$@" >> "$STUB_LOG"; echo "typecheck lint unit" ;;
  --files) stub_lines "$@" >> "$STUB_LOG"; echo "3" ;;
  *) stub_lines "$@" ;;
esac
`;

/** The lease: what it was given, on stdout; STUB_LEASE a code to exit with, or capped (exit 0). */
const LEASE = `#!/usr/bin/env bash
${SHELL_LINES}
stub_lines "$@"
case \${STUB_LEASE:-0} in
  capped) touch "$RISA_CHECK_CAPPED"; exit 0 ;;
  *) exit "\${STUB_LEASE:-0}" ;;
esac
`;

/** A Node helper: what it was given (and its stdin with STDIN) goes to STUB_LOG; BODY answers. */
const NODE_STUB = (
  /** @type {string} */ body,
  stdin = false,
) => `import { appendFileSync, readFileSync } from "node:fs";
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
const nvmNode = (/** @type {string} */ version) => `#!/bin/bash
case \${1:-} in -v | --version) echo v${version}; exit 0 ;; esac
exec ${JSON.stringify(NODE)} "$@"
`;

/** git ARGS (with -C CWD when CWD is set): its stdout, trimmed; a failure throws with its stderr. */
const gitRun = (/** @type {string | null} */ cwd, /** @type {string[]} */ args) => {
  const r = runGroup("git", cwd ? ["-C", cwd, ...args] : args, { encoding: "utf8", limit: 30 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return String(r.stdout).trim();
};
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) => gitRun(cwd, a);

/** The tool in DIR: loops/ (prd.sh, lib.sh, unsynced.sh and what they run), bin/risa, the stubs. */
function installTool(/** @type {string} */ dir) {
  copyLoops(dir, {
    roots: ["loops/machine.mjs", "loops/config.mjs", "loops/host.mjs"],
    extra: ["prd.sh", "lib.sh", "unsynced.sh", "backlog-config.sh"],
  });
  mkdirSync(join(dir, "bin"), { recursive: true });
  copyFileSync(BIN_RISA, join(dir, "bin/risa"));
  chmodSync(join(dir, "bin/risa"), 0o755);
  const stub = (/** @type {string} */ rel, /** @type {string} */ text) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text, { mode: 0o755 });
  };
  stub("loops/check-plan.mjs", PLAN_STUB);
  stub("loops/check-hook.sh", CHECK_HOOK);
  stub("loops/check-budget.mjs", BUDGET_STUB);
  stub("loops/check-times.mjs", TIMES_STUB);
  stub("loops/lease.sh", LEASE);
  // The notice board runs in the front door: silenced, and no part of a block.
  stub("loops/notice.mjs", "// The notice board, silenced.\n");
}

/** The sample config with the serve and migrations hooks. */
const withHooks = (/** @type {any} */ c) => {
  c.hooks.serve = "bash tools/serve.sh";
  c.hooks.migrationsBehind = "bash tools/migrations.sh";
};

/**
 * A case's temp project: ROOT/repo (main on the trunk with the tool, the config, the hooks'
 * scripts), .loops/t on topic/t (one commit, t.txt), .loops/t-1 on part/t/1 (one more, s.txt),
 * ROOT/home (nvm with a v23.1.0), ROOT/outside (no repo), ROOT/tmp; with ORIGIN, ROOT/origin.git
 * (bare, the repo's origin, holding the trunk) and ROOT/other (a clone of it).
 */
function project(/** @type {{ config?: (c: any) => void, origin?: boolean }} */ opts = {}) {
  const root = realpathSync(testTempDir("arms-checkout-"));
  const repo = join(root, "repo");
  const home = join(root, "home");
  for (const d of [repo, home, join(root, "outside"), join(root, "tmp")]) mkdirSync(d);
  gitRun(null, ["init", "-q", "-b", TRUNK, repo]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
    ["core.hooksPath", "/dev/null"],
  ])
    git(repo, "config", k, v);
  installTool(repo);
  const config = structuredClone(SAMPLE);
  withHooks(config);
  opts.config?.(config);
  writeFileSync(join(repo, "risa.json"), `${JSON.stringify(config, null, 2)}\n`);
  mkdirSync(join(repo, "tools"));
  writeFileSync(join(repo, "tools/serve.sh"), SERVE_HOOK, { mode: 0o755 });
  writeFileSync(join(repo, "tools/migrations.sh"), MIGRATIONS_HOOK, { mode: 0o755 });
  mkdirSync(join(repo, dirname(BACKLOG)), { recursive: true });
  writeFileSync(join(repo, BACKLOG), "# Backlog\n");
  writeFileSync(join(repo, ".gitignore"), ".loops/\n.nvmrc\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  const wt = join(repo, ".loops/t");
  const slice = join(repo, ".loops/t-1");
  git(repo, "worktree", "add", "-q", "-b", `${PRD}t`, wt);
  writeFileSync(join(wt, "t.txt"), "t\n");
  git(wt, "add", "-A");
  git(wt, "commit", "-qm", "feat: the topic's own");
  git(repo, "worktree", "add", "-q", "-b", `${SLICE}t/1`, slice, `${PRD}t`);
  writeFileSync(join(slice, "s.txt"), "s\n");
  git(slice, "add", "-A");
  git(slice, "commit", "-qm", "feat: the slice's own");
  const bin = join(home, "nvm/versions/node/v23.1.0/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "node"), nvmNode("23.1.0"), { mode: 0o755 });
  const other = join(root, "other");
  if (opts.origin) {
    gitRun(null, ["init", "-q", "--bare", "-b", TRUNK, join(root, "origin.git")]);
    git(repo, "remote", "add", "origin", join(root, "origin.git"));
    git(repo, "push", "-q", "origin", TRUNK);
    gitRun(null, ["clone", "-q", "-b", TRUNK, join(root, "origin.git"), other]);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
      ["core.hooksPath", "/dev/null"],
    ])
      git(other, "config", k, v);
  }
  return { root, repo, home, tool: repo, wt, slice, other };
}

/** @typedef {ReturnType<typeof project>} Project */

/**
 * @typedef {object} Case
 * @property {string} name what the block shows
 * @property {string[]} args the command line after `risa`
 * @property {string} [at] where it runs: main (default), wt, slice, sub, outside, or a path from the repo
 * @property {(f: Project) => Record<string, string>} [env] variables over the base
 * @property {(c: any) => void} [config] the project config's change
 * @property {boolean} [origin] the project has a bare origin (dev-sync)
 * @property {(f: Project) => void} [setup] more set-up after the project is made
 * @property {(f: Project) => string} [tool] the tool folder (default: the repo's own)
 * @property {(f: Project) => string} [after] lines the block adds after the run
 */

const nvmrc = (/** @type {string} */ v) => (/** @type {Project} */ f) =>
  writeFileSync(join(f.repo, ".nvmrc"), `${v}\n`);
const release = (/** @type {Project} */ f) => join(f.home, ".risa/releases/v9.9.9");
const listed = (/** @type {Project} */ f) => {
  const file = join(f.root, "machine.json");
  writeFileSync(file, `${JSON.stringify({ repos: [{ path: f.repo }] }, null, 2)}\n`);
  return { RISA_MACHINE_CONFIG: file };
};
const installed = {
  env: listed,
  tool: release,
  setup: (/** @type {Project} */ f) => installTool(release(f)),
};
const gitDir = (/** @type {string} */ dir) => git(dir, "rev-parse", "--absolute-git-dir");

/** The last line of the served file of the checkout at DIR (a path from the repo, "" the main one). */
const served = (/** @type {string} */ rel) => (/** @type {Project} */ f) => {
  const file = join(gitDir(join(f.repo, rel)), `${SAMPLE.name}-served`);
  const lines = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
  return `served ${rel || "main"}: ${lines.at(-1) ?? "(none)"} (${lines.length} line${lines.length === 1 ? "" : "s"})\n`;
};
const servedBoth = (/** @type {Project} */ f) =>
  served("")(f) + served(".loops/t")(f) + served(".loops/t-1")(f);

/** The record file check writes in the checkout at REL. */
const checked = (/** @type {string} */ rel) => (/** @type {Project} */ f) => {
  const file = join(gitDir(join(f.repo, rel)), `${SAMPLE.name}-checked`);
  return `record ${rel}: ${existsSync(file) ? readFileSync(file, "utf8") : "(none)\n"}`;
};

/** A commit on origin's trunk, made from the second clone. */
const remote = (/** @type {Project} */ f, /** @type {string} */ file, /** @type {string} */ msg) => {
  writeFileSync(join(f.other, file), `${file}\n`);
  git(f.other, "add", "-A");
  git(f.other, "commit", "-qm", msg);
  git(f.other, "push", "-q", "origin", TRUNK);
};
/** A commit on the main checkout's trunk. */
const local = (
  /** @type {Project} */ f,
  /** @type {string} */ file,
  /** @type {string} */ text,
  msg = "feat: local",
) => {
  writeFileSync(join(f.repo, file), text);
  git(f.repo, "add", "-A");
  git(f.repo, "commit", "-qm", msg);
};
const backlogCommit = (/** @type {Project} */ f) =>
  local(f, BACKLOG, "# Backlog\n\n- mine\n", "chore(backlog): mine\n\nBacklog-Tool: ingest");

/** Where the trunk went, said by name: its tip before, origin's tip, or a new commit and its parents. */
const trunkMoved = (/** @type {string} */ before) => (/** @type {Project} */ f) => {
  const now = git(f.repo, "rev-parse", `refs/heads/${TRUNK}`);
  const there = existsSync(join(f.root, "origin.git"))
    ? git(join(f.root, "origin.git"), "rev-parse", TRUNK)
    : "";
  const name = (/** @type {string} */ s) =>
    s === before ? "the trunk before" : s === there ? "origin's tip" : "a new commit";
  if (now === before) return "trunk: unchanged\n";
  if (now === there) return "trunk: moved to origin's tip\n";
  const parents = git(f.repo, "rev-list", "--parents", "-n", "1", now).split(" ").slice(1).map(name);
  return `trunk: moved to a new commit, parents ${parents.join(", ")}; ${git(f.repo, "status", "--porcelain") || "clean"}\n`;
};
/** A dev-sync case's after: the trunk as the setup left it, read before the run. */
const devSyncAfter = () => {
  /** @type {Map<Project, string>} */
  const before = new Map();
  return {
    mark: (/** @type {Project} */ f) => before.set(f, git(f.repo, "rev-parse", `refs/heads/${TRUNK}`)),
    after: (/** @type {Project} */ f) => trunkMoved(before.get(f) ?? "")(f),
  };
};
/** A dev-sync case: setup SET, then the trunk read; its block says where the trunk went. */
const devSync = (
  /** @type {Omit<Case, "setup" | "after" | "origin"> & { set?: (f: Project) => void }} */ c,
) => {
  const d = devSyncAfter();
  const { set, ...rest } = c;
  return /** @type {Case} */ ({
    ...rest,
    origin: true,
    setup: (f) => {
      set?.(f);
      d.mark(f);
    },
    after: d.after,
  });
};

/** @type {Case[]} */
const SERVE = [
  {
    name: "no serve hook",
    args: ["serve"],
    config: (c) => {
      delete c.hooks.serve;
    },
  },
  { name: "a name, from the main checkout", args: ["serve", "t", "--port", "a b"], after: servedBoth },
  { name: "no name, in a topic's worktree", args: ["serve"], at: "wt", after: servedBoth },
  { name: "no name, in a slice's worktree", args: ["serve"], at: "slice", after: servedBoth },
  { name: "no name, in the main checkout", args: ["serve"], after: servedBoth },
  { name: "no name, from a subfolder of a worktree", args: ["serve"], at: ".loops/t/sub", after: servedBoth },
  { name: "an empty name, then a flag", args: ["serve", "", "--dev"], at: "wt", after: servedBoth },
  { name: "a flag first, in a worktree", args: ["serve", "--restart"], at: "wt", after: servedBoth },
  { name: "--stop", args: ["serve", "--stop"], at: "wt", after: servedBoth },
  {
    name: "--stop with migrations trailing",
    args: ["serve", "t", "--stop"],
    env: () => ({ STUB_MIGRATIONS: "behind" }),
    after: servedBoth,
  },
  { name: "--built", args: ["serve", "--built"], at: "wt", after: servedBoth },
  { name: "--dev", args: ["serve", "t", "--dev"], after: servedBoth },
  {
    name: "the last call's kind kept",
    args: ["serve"],
    at: "wt",
    setup: (f) => writeFileSync(join(gitDir(f.wt), `${SAMPLE.name}-served`), "built 1 2\n"),
    after: servedBoth,
  },
  {
    name: "migrations trailing",
    args: ["serve", "--built"],
    at: "wt",
    env: () => ({ STUB_MIGRATIONS: "behind" }),
    after: servedBoth,
  },
  {
    name: "the hook failing",
    args: ["serve", "t"],
    env: () => ({ STUB_SERVE_EXIT: "4" }),
    after: servedBoth,
  },
  { name: "a name with no worktree", args: ["serve", "nope"], after: servedBoth },
  { name: "an installed copy", args: ["serve"], at: "wt", ...installed, after: servedBoth },
  { name: "an .nvmrc naming a Node not installed", args: ["serve"], at: "wt", setup: nvmrc("19") },
];

/** @type {Case[]} */
const DEV_SYNC = [
  { name: "two names", args: ["dev-sync", "a", "b"] },
  devSync({
    name: "off the trunk",
    args: ["dev-sync"],
    set: (f) => git(f.repo, "checkout", "-q", "-b", "other"),
  }),
  devSync({
    name: "mid-merge",
    args: ["dev-sync"],
    set: (f) => writeFileSync(join(gitDir(f.repo), "MERGE_HEAD"), `${git(f.repo, "rev-parse", "HEAD")}\n`),
  }),
  devSync({
    name: "no origin to fetch",
    args: ["dev-sync"],
    set: (f) => git(f.repo, "remote", "set-url", "origin", join(f.root, "gone.git")),
  }),
  devSync({ name: "up to date", args: ["dev-sync"] }),
  devSync({ name: "a fast-forward", args: ["dev-sync"], set: (f) => remote(f, "b.txt", "feat: remote") }),
  devSync({
    name: "a fast-forward, from a topic's worktree",
    args: ["dev-sync", `${PRD}t`],
    at: "wt",
    set: (f) => remote(f, "b.txt", "feat: remote"),
  }),
  devSync({
    name: "a backlog commit rebased",
    args: ["dev-sync"],
    set: (f) => {
      backlogCommit(f);
      remote(f, "b.txt", "feat: remote");
    },
  }),
  devSync({
    name: "a commit of the user's merged, a name given",
    args: ["dev-sync", `${PRD}x`],
    set: (f) => {
      local(f, "a.txt", "mine\n");
      remote(f, "b.txt", "feat: remote");
    },
  }),
  devSync({
    name: "a conflict",
    args: ["dev-sync"],
    set: (f) => {
      local(f, "b.txt", "mine\n");
      remote(f, "b.txt", "feat: remote");
    },
  }),
  devSync({
    name: "an uncommitted change the update touches",
    args: ["dev-sync"],
    set: (f) => {
      remote(f, "b.txt", "feat: remote");
      writeFileSync(join(f.repo, "b.txt"), "edited\n");
    },
  }),
  devSync({
    name: "an .nvmrc naming a Node not installed",
    args: ["dev-sync"],
    set: (f) => {
      nvmrc("19")(f);
      remote(f, "b.txt", "feat: remote");
    },
  }),
];

const inWt = checked(".loops/t");
const inSlice = checked(".loops/t-1");
const failing = () => ({ STUB_LEASE: "3" });

/** @type {Case[]} */
const CHECK = [
  { name: "--times", args: ["check", "--times"] },
  {
    name: "--times with --since, in a worktree",
    args: ["check", "--since", "2026-01-01", "--times"],
    at: "wt",
  },
  {
    name: "--times with RISA_CHECK_LOG set",
    args: ["check", "--times"],
    at: "wt",
    env: (f) => ({ RISA_CHECK_LOG: join(f.root, "times.log") }),
  },
  { name: "--times, --since with no date", args: ["check", "--times", "--since"], at: "wt" },
  { name: "--times with another flag", args: ["check", "--times", "--quick", "x"], at: "wt" },
  { name: "outside a worktree", args: ["check"] },
  { name: "outside any repo", args: ["check"], at: "outside" },
  { name: "an unknown argument", args: ["check", "--bogus"], at: "wt" },
  { name: "--quick with no why", args: ["check", "--quick"], at: "wt" },
  { name: "--quick with a flag for a why", args: ["check", "--quick", "--force"], at: "wt" },
  {
    name: "a dirty tree",
    args: ["check"],
    at: "wt",
    setup: (f) => writeFileSync(join(f.wt, "scratch.txt"), "x\n"),
    after: inWt,
  },
  { name: "full, passing", args: ["check"], at: "wt", after: inWt },
  { name: "full, failing", args: ["check"], at: "wt", env: failing, after: inWt },
  {
    name: "full, passing, a record there before",
    args: ["check"],
    at: "wt",
    setup: (f) => writeFileSync(join(gitDir(f.wt), `${SAMPLE.name}-checked`), "0000000 full\n"),
    after: inWt,
  },
  {
    name: "full, failing, a record there before",
    args: ["check"],
    at: "wt",
    env: failing,
    setup: (f) => writeFileSync(join(gitDir(f.wt), `${SAMPLE.name}-checked`), "0000000 full\n"),
    after: inWt,
  },
  { name: "full, capped", args: ["check"], at: "wt", env: () => ({ STUB_LEASE: "capped" }), after: inWt },
  {
    name: "full, the tooling joining",
    args: ["check"],
    at: "wt",
    env: () => ({ STUB_PLAN: "tooling" }),
    after: inWt,
  },
  { name: "full, from a subfolder", args: ["check"], at: ".loops/t/sub", after: inWt },
  { name: "quick, passing", args: ["check", "--quick", "a why"], at: "wt", after: inWt },
  { name: "quick, failing", args: ["check", "--quick", "a why"], at: "wt", env: failing, after: inWt },
  {
    name: "quick, capped",
    args: ["check", "--quick", "a why"],
    at: "wt",
    env: () => ({ STUB_LEASE: "capped" }),
    after: inWt,
  },
  {
    name: "quick after a full pass on an earlier commit",
    args: ["check", "--quick", "again"],
    at: "wt",
    setup: (f) => {
      const was = git(f.wt, "rev-parse", "HEAD");
      writeFileSync(join(gitDir(f.wt), `${SAMPLE.name}-checked`), `${was} full\n`);
      writeFileSync(join(f.wt, "u.txt"), "u\n");
      git(f.wt, "add", "-A");
      git(f.wt, "commit", "-qm", "feat: more");
    },
    after: inWt,
  },
  { name: "slice, passing", args: ["check", "--quick", "slice hand-off"], at: "slice", after: inSlice },
  {
    name: "slice, failing",
    args: ["check", "--quick", "slice hand-off"],
    at: "slice",
    env: failing,
    after: inSlice,
  },
  {
    name: "slice, having merged the trunk past its base",
    args: ["check", "--quick", "slice hand-off"],
    at: "slice",
    setup: (f) => {
      local(f, "m.txt", "m\n");
      git(f.slice, "merge", "-q", "--no-ff", "-m", "chore: merge the trunk", TRUNK);
    },
    after: inSlice,
  },
  { name: "full in a slice's worktree", args: ["check"], at: "slice", after: inSlice },
  { name: "the plan failing", args: ["check"], at: "wt", env: () => ({ STUB_PLAN: "fail" }), after: inWt },
  {
    name: "the plan giving no mode",
    args: ["check"],
    at: "wt",
    env: () => ({ STUB_PLAN: "empty" }),
    after: inWt,
  },
  { name: "an installed copy", args: ["check", "--quick", "a why"], at: "wt", ...installed, after: inWt },
  {
    name: "an .nvmrc naming a Node not installed",
    args: ["check"],
    at: "wt",
    setup: nvmrc("19"),
    after: inWt,
  },
];

/** The same environment everywhere: no inherited RISA_*, a temp HOME and TMPDIR, no machine config. */
function baseEnv(/** @type {Project} */ f) {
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
    NVM_DIR: join(f.home, "nvm"),
    RISA_MACHINE_CONFIG: "",
    RISA_NO_PIN: "1",
  };
}

/** Where a case runs, from its `at`. */
function cwdOf(/** @type {Project} */ f, /** @type {string | undefined} */ at) {
  if (!at || at === "main") return f.repo;
  if (at === "wt") return f.wt;
  if (at === "slice") return f.slice;
  if (at === "outside") return join(f.root, "outside");
  return join(f.repo, at);
}

/** Runs C through one door (risa: TOOL/bin/risa; prd.sh: bash TOOL/loops/prd.sh): code, stdout, stderr, the log. */
function runDoor(/** @type {Project} */ f, /** @type {Case} */ c, /** @type {string} */ door) {
  const log = join(f.root, "stub.log");
  writeFileSync(log, "");
  const tool = c.tool ? c.tool(f) : f.tool;
  const env = { ...baseEnv(f), ...(c.env ? c.env(f) : {}), STUB_LOG: log };
  const start = door === "risa" ? [join(tool, "bin/risa")] : ["bash", join(tool, "loops/prd.sh")];
  const cwd = cwdOf(f, c.at);
  mkdirSync(cwd, { recursive: true });
  return new Promise((resolve, reject) => {
    const child = spawnGroup(start[0], [...start.slice(1), ...c.args], {
      cwd,
      env: /** @type {NodeJS.ProcessEnv} */ (env),
      stdio: ["ignore", "pipe", "pipe"],
      limit: 60,
    });
    let out = "";
    let err = "";
    child.stdout?.on("data", (d) => {
      out += d;
    });
    child.stderr?.on("data", (d) => {
      err += d;
    });
    child.on("error", reject);
    child.on("close", (code, signal) =>
      resolve({ code: code ?? `signal ${signal}`, out, err, log: readFileSync(log, "utf8") }),
    );
  });
}

/** Every commit in F's repo and its origin: full and short shas, longest first. */
function shasOf(/** @type {Project} */ f) {
  const all = new Set(git(f.repo, "log", "--all", "--format=%H").split("\n").filter(Boolean));
  if (existsSync(join(f.root, "origin.git")))
    for (const s of git(join(f.root, "origin.git"), "log", "--all", "--format=%H").split("\n"))
      if (s) all.add(s);
  return [...all];
}

/** Temp paths, shas, epoch seconds, mktemp's suffix and the running Node's version, as markers. */
function normal(/** @type {Project} */ f, /** @type {string[]} */ shas, /** @type {string} */ text) {
  let t = text.replaceAll(f.root, "<root>").replaceAll(process.version, "<node>");
  for (const s of shas) t = t.replaceAll(s, "<sha>");
  for (const s of shas) t = t.replaceAll(s.slice(0, 7), "<short>");
  return t.replace(/\b\d{10}\b/g, "<epoch>").replace(/(risa-check-capped)\.\w+/g, "$1.<rand>");
}

const quote = (/** @type {string} */ a) => (/^[\w./=@:-]+$/.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`);

/** C's block from one door's run R in F: its header, stdout, stderr, the log, then C's after. */
function blockOf(
  /** @type {Project} */ f,
  /** @type {string} */ group,
  /** @type {Case} */ c,
  /** @type {any} */ r,
) {
  const shas = shasOf(f);
  const parts = [
    `===== ${group}: ${c.name}\nrisa ${c.args.map(quote).join(" ")}  ·  in ${c.at ?? "main"}  ·  exit ${r.code}\n`,
  ];
  if (r.out) parts.push(`--- stdout\n${normal(f, shas, r.out)}`);
  if (r.err) parts.push(`--- stderr\n${normal(f, shas, r.err)}`);
  if (r.log) parts.push(`--- log\n${normal(f, shas, r.log)}`);
  if (c.after) parts.push(`--- after\n${normal(f, shas, c.after(f))}`);
  return parts.map((p) => (p.endsWith("\n") ? p : `${p}\n(no newline at end)\n`)).join("");
}

/** C through DOOR in a fresh project of its own: the block. */
async function caseBlock(/** @type {string} */ group, /** @type {Case} */ c, /** @type {string} */ door) {
  const f = project({ config: c.config, origin: c.origin });
  try {
    c.setup?.(f);
    return blockOf(f, group, c, await runDoor(f, c, door));
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
}

/** Runs each [group, case] through both doors, POOL at once: the blocks, in order, and what differed. */
async function record(/** @type {[string, Case][]} */ cases) {
  const jobs = cases.flatMap(([g, c], i) => ["risa", "prd.sh"].map((door) => ({ i, g, c, door })));
  /** @type {Record<string, string>[]} */
  const got = cases.map(() => ({}));
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const j = jobs[next++];
      got[j.i][j.door] = await caseBlock(j.g, j.c, j.door);
    }
  };
  await Promise.all(Array.from({ length: POOL }, worker));
  const differ = got
    .filter((b) => b.risa !== b["prd.sh"])
    .map((b) => `bin/risa:\n${b.risa}\nprd.sh:\n${b["prd.sh"]}`);
  return { blocks: got.map((b) => b.risa), differ };
}

describe("the record of serve, dev-sync and check", () => {
  it("each starts and prints as the record says, through both doors", async () => {
    /** @type {[string, Case][]} */
    const cases = [
      ...SERVE.map((c) => /** @type {[string, Case]} */ (["serve", c])),
      ...DEV_SYNC.map((c) => /** @type {[string, Case]} */ (["dev-sync", c])),
      ...CHECK.map((c) => /** @type {[string, Case]} */ (["check", c])),
    ];
    const { blocks, differ } = await record(cases);
    expect(differ).toEqual([]);
    await expect(blocks.join("\n")).toMatchFileSnapshot(GOLDEN);
  }, 150_000);
});
