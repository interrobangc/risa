// What the four commands that hold logic (start, status-watch, tier, test-db) start
// (ddd-command-router-1-3 slice 2, RISA-1985). Each case builds its own temp project (a git repo
// with the sample config, a copy of loops/ and bin/risa, a topic's worktree .loops/t on its
// branch) in which every program the arms start or read is a stub: the design gate
// (asks/skeptic.ts), the worktree script (commands/new.sh), the status script (ls.sh), the plan checker
// (check-plan.mjs), the backlog (backlog/backlog.mjs) and the config's testDb hook
// (tools/test-db.sh). A stub prints its path, its arguments, its folder, each RISA_* variable and
// TRUNK, whether CDPATH is set and the folder put first on PATH; one whose output the command
// reads keeps that output in the shape the command parses and writes those lines to a log. Each
// case runs through both doors, bin/risa and `node loops/commands/cli.ts`, which must give the same, and
// checks what it did, as data (test-support/arms-record.ts's startsIn): the exit code, the programs started and
// the helpers run (each its file, folder, arguments and the variables the case is about), the
// Node put first on PATH, the hook's own lines (its stdin) and the session command printed. Temp
// paths read <root>, a commit <sha>. No output is compared as text.
// Tests ./arms.ts and ./arms-checkout.ts through bin/risa and ./cli.ts.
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
import { execFileSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { launches, startsIn } from "../test-support/arms-record.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { spawnGroup, testTempDir } from "../test-support/test-temp.mjs";

const BIN_RISA = fileURLToPath(new URL("../../bin/risa", import.meta.url));
const SAMPLE = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const POOL = Math.max(2, Math.min(availableParallelism(), 12));
const NODE = process.execPath;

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

/** The worktree script: what it was given, on stdout. */
const NEW_STUB = `#!/usr/bin/env bash
${SHELL_LINES}
stub_lines "$@"
`;

/**
 * The status script: what it was given, on stdout; STUB_STATUS=fail adds a line on stderr and
 * exits 1. Past STUB_STATUS_MAX calls it waits, so no frame after the last the test reads.
 */
const LS_STUB = `#!/usr/bin/env bash
${SHELL_LINES}
count=$STUB_LOG.status-count
n=$(( $(cat "$count" 2>/dev/null || echo 0) + 1 ))
echo "$n" >"$count"
if (( n > \${STUB_STATUS_MAX:-1} )); then sleep 30; fi
stub_lines "$@"
if [[ \${STUB_STATUS:-} == fail ]]; then echo "status stub: the poll failed" >&2; exit 1; fi
`;

/** The testDb hook's script: what it was given, its stdin, exit STUB_HOOK_EXIT. */
const HOOK_STUB = `#!/usr/bin/env bash
${SHELL_LINES}
stub_lines "$@"
while IFS= read -r line; do printf 'stdin %s\\n' "$line"; done
exit "\${STUB_HOOK_EXIT:-0}"
`;

/** A helper whose output the command reads: what it was given goes to STUB_LOG; BODY answers. */
const NODE_STUB = (/** @type {string} */ body) => `import { appendFileSync } from "node:fs";
const env = process.env;
const lines = [\`file \${process.argv[1]}\`, ...process.argv.slice(2).map((a) => \`arg \${a}\`), \`pwd \${process.cwd()}\`];
for (const k of Object.keys(env).filter((k) => /^RISA_/.test(k) || k === "TRUNK").sort()) lines.push(\`env \${k}=\${env[k]}\`);
lines.push(env.CDPATH === undefined ? "cdpath unset" : "cdpath set");
const p = env.PATH ?? "";
const base = env.STUB_PATH ?? "";
lines.push(p === base ? "path same" : p.endsWith(\`:\${base}\`) ? \`path first \${p.slice(0, -base.length - 1)}\` : "path other");
if (env.STUB_LOG) appendFileSync(env.STUB_LOG, \`\${lines.join("\\n")}\\n\`);
${body}
`;

/** The design gate: STUB_GATE pass (exit 0), refuse (a reason, exit 1), silent (exit 1). */
const GATE_STUB = NODE_STUB(`const mode = env.STUB_GATE ?? "pass";
if (mode === "refuse") {
  console.log("its plan changed after the review");
  process.exit(1);
}
if (mode === "silent") process.exit(1);
`);

/** The plan checker: three lines, or STUB_PLAN=fail (a line on stderr, exit 1). */
const PLAN_STUB = NODE_STUB(`if (env.STUB_PLAN === "fail") {
  console.error("check-plan stub: can't read the diff");
  process.exit(1);
}
process.stdout.write("tier-2\\nthe stub's reason\\nok\\n");
`);

/** The backlog's row list: STUB_ROWS standing (t is standing), plain (u is), fail (exit 1). */
const ROWS_STUB = NODE_STUB(`const mode = env.STUB_ROWS ?? "plain";
if (mode === "fail") {
  console.error("backlog stub: no rows");
  process.exit(1);
}
const rows = mode === "standing"
  ? [{ topic: "t", flags: ["standing"] }, { topic: "u", flags: [] }]
  : [{ topic: "t", flags: [] }, { topic: "u", flags: ["standing"] }];
console.log(JSON.stringify(rows));
`);

/** The hook: reads STUB_HOOK_VAR (unset: what the strict options make of it), then the script. */
const HOOK = `printf 'hook var %s\\n' "$STUB_HOOK_VAR"; bash tools/test-db.sh`;

/** A Node in nvm's layout saying it is VERSION; OLD: it refuses a .ts file, as a Node before 22.6 does. */
const nvmNode = (/** @type {string} */ version, old = false) => `#!/bin/bash
case \${1:-} in -v | --version) echo v${version}; exit 0 ;; esac
${old ? `for a in "$@"; do case $a in *.ts) echo "node v${version}: can't run $a" >&2; exit 9 ;; esac; done\n` : ""}exec ${JSON.stringify(NODE)} "$@"
`;

const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) =>
  execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" });

/** The tool in DIR: loops/ (the front door, lib.sh and what they run), bin/risa, the stubs. */
function installTool(/** @type {string} */ dir) {
  copyLoops(dir, {
    roots: [
      "loops/commands/cli.ts",
      "loops/commands/launch.ts",
      "loops/config/machine.mjs",
      "loops/config/config.mjs",
      "loops/config/host.mjs",
    ],
    extra: ["shared/lib.sh", "backlog-config.sh"],
  });
  mkdirSync(join(dir, "bin"), { recursive: true });
  copyFileSync(BIN_RISA, join(dir, "bin/risa"));
  chmodSync(join(dir, "bin/risa"), 0o755);
  const stub = (/** @type {string} */ rel, /** @type {string} */ text) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text, { mode: 0o755 });
  };
  stub("loops/asks/skeptic.ts", GATE_STUB);
  stub("loops/commands/new.sh", NEW_STUB);
  stub("loops/commands/ls.sh", LS_STUB);
  stub("loops/check-plan.mjs", PLAN_STUB);
  stub("backlog/backlog.mjs", ROWS_STUB);
  // The notice board runs in the front door: silenced, and no part of a block.
  stub("loops/asks/notice.ts", "// The notice board, silenced.\n");
}

/**
 * A case's temp project: ROOT/repo (main on the trunk, the tool, the config with opts.config
 * over the sample's, the hook's script, .loops/t on topic/t), ROOT/home (nvm with a v23.1.0
 * and an old v20.1.0), ROOT/outside (no repo), ROOT/tmp.
 */
function project(/** @type {{ config?: (c: any) => void }} */ opts = {}) {
  const root = realpathSync(testTempDir("arms-logic-"));
  const repo = join(root, "repo");
  const home = join(root, "home");
  for (const d of [repo, home, join(root, "outside"), join(root, "tmp")]) mkdirSync(d);
  execFileSync("git", ["init", "-q", "-b", SAMPLE.branches.trunk, repo]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(repo, "config", k, v);
  installTool(repo);
  const config = structuredClone(SAMPLE);
  opts.config?.(config);
  writeFileSync(join(repo, "risa.json"), `${JSON.stringify(config, null, 2)}\n`);
  mkdirSync(join(repo, "tools"));
  writeFileSync(join(repo, "tools/test-db.sh"), HOOK_STUB, { mode: 0o755 });
  writeFileSync(join(repo, ".gitignore"), ".loops/\n.nvmrc\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  git(repo, "worktree", "add", "-q", "-b", `${SAMPLE.branches.prefixes.prd}t`, join(repo, ".loops/t"));
  for (const [v, old] of [
    ["23.1.0", false],
    ["20.1.0", true],
  ]) {
    const bin = join(home, `nvm/versions/node/v${v}/bin`);
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "node"), nvmNode(String(v), Boolean(old)), { mode: 0o755 });
  }
  return { root, repo, home, tool: repo, wt: join(repo, ".loops/t") };
}

/** @typedef {ReturnType<typeof project>} Project */

/**
 * @typedef {object} Case
 * @property {string} name what the block shows
 * @property {string[]} args the command line after `risa`
 * @property {string} [at] where it runs: main (default), wt, sub, outside, gone, or a path from the repo
 * @property {(f: Project) => Record<string, string>} [env] variables over the base
 * @property {(c: any) => void} [config] the project config's change
 * @property {(f: Project) => void} [setup] more set-up after the project is made
 * @property {(f: Project) => string} [tool] the tool folder (default: the repo's own)
 * @property {string} [stdin] text on stdin (default: none)
 * @property {{ signal: NodeJS.Signals, frames: number }} [stop] read FRAMES time lines, then signal the group
 * @property {boolean} [stderrSet] the stderr holds the bash's own file and line: only "not empty" is kept
 */
/** @typedef {import("../test-support/arms-record.ts").Seen} Seen */
/** @typedef {import("../test-support/arms-record.ts").Start} Start */
/**
 * What a case does: its exit code; the programs it started (stdout) and the helpers it ran (the
 * log), each [file from the tool, folder from <root>, ...arguments], a trailing object the
 * variables it was given; the nvm Node put first on PATH (none: PATH as given); the hook's other
 * lines; the session command printed ([how, folder, name, model, prompt]); the tool installed.
 * @typedef {{ code: number, started?: any[][], logged?: any[][], first?: string, lines?: string[], launch?: [string, string, string, string, string[]], installed?: boolean }} Want
 * @typedef {Case & { want: Want }} LogicCase
 */

const withHook = (/** @type {any} */ c) => {
  c.hooks.testDb = HOOK;
};
const machine = (/** @type {(f: Project) => any} */ body) => (/** @type {Project} */ f) => {
  const file = join(f.root, "machine.json");
  const b = body(f);
  writeFileSync(file, typeof b === "string" ? b : `${JSON.stringify(b, null, 2)}\n`);
  return { RISA_MACHINE_CONFIG: file };
};
const listed = machine((f) => ({ repos: [{ path: f.repo }] }));
const workOff = machine((f) => ({ repos: [{ path: f.repo, work: false }] }));
const workOn = machine((f) => ({ repos: [{ path: f.repo, work: true }] }));
const unlisted = machine((f) => {
  mkdirSync(join(f.root, "elsewhere"), { recursive: true });
  return { repos: [{ path: join(f.root, "elsewhere") }] };
});
const broken = machine(() => "{ this is not json\n");
const nvmrc = (/** @type {string} */ v) => (/** @type {Project} */ f) =>
  writeFileSync(join(f.repo, ".nvmrc"), `${v}\n`);
const selfConfig = (/** @type {any} */ c) => {
  c.tool.self = true;
};
const release = (/** @type {Project} */ f) => join(f.home, ".risa/releases/v9.9.9");

const SKEPTIC_DIR = "<root>/repo/.loops/.skeptic";
/** The design gate's start from FROM for ARG, given the skeptic folder DIR. */
const gate = (/** @type {string} */ arg, from = "repo", env = {}) => [
  "loops/asks/skeptic.ts",
  from,
  "gate",
  arg,
  { RISA_SKEPTIC_DIR: SKEPTIC_DIR, ...env },
];
/** The worktree script's start from FROM, its arguments after prd. */
const made = (/** @type {string} */ from, /** @type {any[]} */ ...rest) => [
  "loops/commands/new.sh",
  from,
  "prd",
  ...rest,
];
/** A start that passed the gate and made topic x's worktree, from FROM, ENV given both. */
const startedX = (from = "repo", env = {}) => ({
  code: 0,
  started: [made(from, "x", env)],
  logged: [gate("x", from, env)],
});

/** @type {LogicCase[]} */
const START = [
  { name: "no topic", want: { code: 1 }, args: ["start"], stderrSet: true },
  { name: "the work switch off", want: { code: 3 }, args: ["start", "x"], env: workOff },
  {
    name: "the work switch off, from a worktree",
    want: { code: 3 },
    args: ["start", "x"],
    at: "wt",
    env: workOff,
  },
  {
    name: "the work switch on",
    want: startedX("repo", { RISA_CONFIG: "<root>/repo/risa.json" }),
    args: ["start", "x"],
    env: workOn,
  },
  {
    name: "the work switch on, from a worktree",
    want: startedX("repo/.loops/t", { RISA_CONFIG: "<root>/repo/.loops/t/risa.json" }),
    args: ["start", "x"],
    at: "wt",
    env: workOn,
  },
  {
    name: "off by the tool.self default",
    want: { code: 3 },
    args: ["start", "x"],
    env: listed,
    config: selfConfig,
  },
  {
    name: "off by the tool.self default, from a worktree",
    want: { code: 3 },
    args: ["start", "x"],
    at: "wt",
    env: listed,
    config: selfConfig,
  },
  {
    // No start: the orchestrator's command printed for the user.
    name: "the topic's worktree exists",
    want: { code: 0, launch: ["hint", "repo/.loops/t", "prd-t", "opus", ["orchestrator", "t"]] },
    args: ["start", "t", "a"],
  },
  {
    name: "a folder at the topic's place that isn't a worktree, holding a file (RISA-2232)",
    want: { code: 1 },
    args: ["start", "x"],
    setup: (f) => {
      mkdirSync(join(f.repo, ".loops/x"), { recursive: true });
      writeFileSync(join(f.repo, ".loops/x/notes.txt"), "mine\n");
    },
  },
  {
    name: "a topic with a path in it, refused before any folder is cleared (PR #574)",
    want: { code: 1 },
    args: ["start", "../outside"],
    setup: (f) => mkdirSync(join(f.repo, "outside/node_modules/p"), { recursive: true }),
  },
  {
    name: "the gate passes",
    want: { code: 0, started: [made("repo", "x", "a b", "")], logged: [gate("x")] },
    args: ["start", "x", "a b", ""],
  },
  {
    name: "the gate refuses",
    want: { code: 1, logged: [gate("x")] },
    args: ["start", "x", "a"],
    env: () => ({ STUB_GATE: "refuse" }),
  },
  {
    // The gate is asked about the topic started, not --by-user (RISA-2989).
    name: "the gate refuses, --by-user first",
    want: { code: 0, started: [made("repo", "x", "a")], logged: [gate("x")] },
    args: ["start", "--by-user", "x", "a"],
    env: () => ({ STUB_GATE: "refuse" }),
  },
  {
    name: "the gate refuses, --by-user last",
    want: { code: 0, started: [made("repo", "x", "a")], logged: [gate("x")] },
    args: ["start", "x", "a", "--by-user"],
    env: () => ({ STUB_GATE: "refuse" }),
  },
  {
    name: "the gate fails silent",
    want: { code: 1, logged: [gate("x")] },
    args: ["start", "x"],
    env: () => ({ STUB_GATE: "silent" }),
  },
  {
    name: "RISA_SKEPTIC_DIR preset",
    want: startedX("repo", { RISA_SKEPTIC_DIR: "<root>/skeptic-dir" }),
    args: ["start", "x"],
    env: (f) => ({ RISA_SKEPTIC_DIR: join(f.root, "skeptic-dir") }),
  },
  {
    name: "RISA_SKEPTIC_DIR preset empty",
    want: { code: 0, started: [made("repo", "x", { RISA_SKEPTIC_DIR: "" })], logged: [gate("x")] },
    args: ["start", "x"],
    env: () => ({ RISA_SKEPTIC_DIR: "" }),
  },
  {
    name: "an installed copy",
    want: { ...startedX("repo", { RISA_CONFIG: "<root>/repo/risa.json" }), installed: true },
    args: ["start", "x"],
    env: listed,
    tool: release,
    setup: (f) => installTool(release(f)),
  },
  {
    name: "a folder removed after the shell entered it",
    want: startedX("repo", { RISA_GONE_CWD: "<root>/repo/gone" }),
    args: ["start", "x"],
    at: "gone",
  },
  {
    name: "an .nvmrc naming another Node",
    want: { ...startedX(), first: "v23.1.0" },
    args: ["start", "x"],
    setup: nvmrc("23"),
  },
  {
    name: "an .nvmrc naming a Node not installed",
    want: startedX(),
    args: ["start", "x"],
    setup: nvmrc("19"),
  },
];

const POLL = ["loops/commands/ls.sh", "repo"];

/** @type {LogicCase[]} */
const STATUS_WATCH = [
  { name: "seconds zero", want: { code: 1 }, args: ["status-watch", "0"] },
  { name: "seconds not a number", want: { code: 1 }, args: ["status-watch", "x"] },
  {
    name: "a pipe, then SIGINT",
    want: { code: 0, started: [POLL] },
    args: ["status-watch"],
    stop: { signal: "SIGINT", frames: 1 },
  },
  {
    name: "a pipe, then SIGTERM",
    want: { code: 0, started: [POLL] },
    args: ["status-watch", "5"],
    stop: { signal: "SIGTERM", frames: 1 },
  },
  {
    // A failed poll is retried at the next frame.
    name: "the status script failing",
    want: { code: 0, started: [POLL, POLL] },
    args: ["status-watch", "1"],
    env: () => ({ STUB_STATUS: "fail", STUB_STATUS_MAX: "2" }),
    stop: { signal: "SIGINT", frames: 2 },
  },
  {
    name: "an .nvmrc naming another Node",
    want: { code: 0, started: [POLL], first: "v23.1.0" },
    args: ["status-watch"],
    setup: nvmrc("23"),
    stop: { signal: "SIGINT", frames: 1 },
  },
  {
    name: "an .nvmrc naming a Node not installed",
    want: { code: 0, started: [POLL] },
    args: ["status-watch"],
    setup: nvmrc("19"),
    stop: { signal: "SIGINT", frames: 1 },
  },
  {
    name: "an .nvmrc naming an old Node",
    want: { code: 0, started: [POLL], first: "v20.1.0" },
    args: ["status-watch"],
    setup: nvmrc("20"),
    stop: { signal: "SIGINT", frames: 1 },
  },
];

/** The backlog's row list, read from the main checkout. */
const rows = (env = {}) => ["backlog/backlog.mjs", "repo", "prd", "list", "--json", env];
/** The plan checker asked for a tier from FROM against BASE, then REST (the branch, --standing). */
const propose = (/** @type {string} */ from, /** @type {string} */ base, /** @type {any[]} */ ...rest) => [
  "loops/check-plan.mjs",
  from,
  ...["--propose", "--repo", "repo", "--base", base, "--head", "<sha>"],
  ...rest,
];
const WT = "repo/.loops/t";
const BRANCH = ["--branch", "topic/t"];
/** A tier proposed in the topic's worktree against main, the row list read first. */
const proposed = (/** @type {any[]} */ ...rest) => ({
  code: 0,
  logged: [rows(), propose(WT, "main", ...BRANCH, ...rest)],
});

/** @type {LogicCase[]} */
const TIER = [
  {
    name: "--base with a ref",
    want: { code: 0, logged: [rows(), propose(WT, "some/ref", ...BRANCH)] },
    args: ["tier", "--base", "some/ref"],
    at: "wt",
  },
  { name: "--base with no value", want: { code: 1 }, args: ["tier", "--base"], at: "wt", stderrSet: true },
  { name: "an unknown flag", want: { code: 1 }, args: ["tier", "--bogus"], at: "wt" },
  { name: "outside a git worktree", want: { code: 1 }, args: ["tier"], at: "outside" },
  {
    name: "the topic's row standing",
    want: proposed("--standing"),
    args: ["tier"],
    at: "wt",
    env: () => ({ STUB_ROWS: "standing" }),
  },
  { name: "the topic's row not standing", want: proposed(), args: ["tier"], at: "wt" },
  {
    // The row list failing reads as the row standing.
    name: "the row list failing",
    want: proposed("--standing"),
    args: ["tier"],
    at: "wt",
    env: () => ({ STUB_ROWS: "fail" }),
  },
  {
    name: "a machine config listing the project",
    want: {
      code: 0,
      logged: [
        rows({ RISA_CONFIG: "<root>/repo/risa.json" }),
        propose(WT, "main", ...BRANCH, { RISA_CONFIG: "<root>/repo/.loops/t/risa.json" }),
      ],
    },
    args: ["tier"],
    at: "wt",
    env: listed,
  },
  {
    name: "a machine config not listing the project",
    want: proposed(),
    args: ["tier"],
    at: "wt",
    env: unlisted,
  },
  {
    name: "RISA_CONFIG pinned, the project listed",
    want: {
      code: 0,
      logged: [
        rows({ RISA_CONFIG: "<root>/repo/risa.json" }),
        propose(WT, "main", ...BRANCH, { RISA_CONFIG: "<root>/repo/risa.json" }),
      ],
    },
    args: ["tier"],
    at: "wt",
    env: (f) => ({ ...listed(f), RISA_CONFIG: join(f.repo, "risa.json") }),
  },
  { name: "a machine config that doesn't load", want: { code: 2 }, args: ["tier"], at: "wt", env: broken },
  {
    name: "a branch without the topic prefix",
    want: { code: 0, logged: [propose("repo", "main", "--branch", "main")] },
    args: ["tier"],
  },
  {
    name: "detached",
    want: { code: 0, logged: [propose("repo/.loops/d", "main")] },
    args: ["tier"],
    at: ".loops/d",
    setup: (f) => git(f.repo, "worktree", "add", "-q", "--detach", join(f.repo, ".loops/d")),
  },
  {
    name: "the checker failing",
    want: { ...proposed(), code: 1 },
    args: ["tier"],
    at: "wt",
    env: () => ({ STUB_PLAN: "fail" }),
  },
  {
    name: "uncommitted changes",
    want: proposed(),
    args: ["tier"],
    at: "wt",
    setup: (f) => writeFileSync(join(f.wt, "scratch.txt"), "x\n"),
  },
  {
    name: "TRUNK set",
    want: {
      code: 0,
      logged: [
        rows({ TRUNK: "release-base" }),
        propose(WT, "release-base", ...BRANCH, { TRUNK: "release-base" }),
      ],
    },
    args: ["tier"],
    at: "wt",
    env: () => ({ TRUNK: "release-base" }),
  },
  {
    name: "an .nvmrc naming another Node",
    want: { ...proposed(), first: "v23.1.0" },
    args: ["tier"],
    at: "wt",
    setup: nvmrc("23"),
  },
  {
    name: "an .nvmrc naming a Node not installed",
    want: proposed(),
    args: ["tier"],
    at: "wt",
    setup: nvmrc("19"),
  },
];

/** The testDb hook's start with ARGS: its script run from the main checkout, the variable it read set. */
const hooked = (/** @type {string[]} */ ...args) => ({
  code: 0,
  started: [["tools/test-db.sh", "repo", ...args]],
  lines: ["hook var set"],
});

/** @type {LogicCase[]} */
const TEST_DB = [
  { name: "no hook in the config", want: { code: 127 }, args: ["test-db", "use"] },
  { name: "no hook in the config, the other spelling", want: { code: 127 }, args: ["testdb", "use"] },
  {
    name: "use with no name, in a worktree",
    want: hooked("use", "t"),
    args: ["test-db", "use"],
    at: "wt",
    config: withHook,
  },
  {
    name: "create with no name, in a worktree",
    want: hooked("create", "t"),
    args: ["test-db", "create"],
    at: "wt",
    config: withHook,
  },
  {
    name: "the other spelling, in a worktree",
    want: hooked("use", "t"),
    args: ["testdb", "use"],
    at: "wt",
    config: withHook,
  },
  {
    name: "use with no name, in the main checkout",
    want: hooked("use"),
    args: ["test-db", "use"],
    config: withHook,
  },
  {
    name: "create with no name, in the main checkout",
    want: hooked("create"),
    args: ["test-db", "create"],
    config: withHook,
  },
  {
    name: "use with a name",
    want: hooked("use", "other"),
    args: ["test-db", "use", "other"],
    at: "wt",
    config: withHook,
  },
  { name: "another word", want: hooked("drop"), args: ["test-db", "drop"], at: "wt", config: withHook },
  {
    name: "from a subfolder",
    want: hooked("status", "a b", ""),
    args: ["test-db", "status", "a b", ""],
    at: "sub",
    config: withHook,
  },
  {
    name: "stdin passed, the exit code returned",
    want: { ...hooked("load"), code: 3, lines: ["hook var set", "stdin line one", "stdin line two"] },
    args: ["test-db", "load"],
    config: withHook,
    stdin: "line one\nline two\n",
    env: () => ({ STUB_HOOK_EXIT: "3" }),
  },
  {
    // The hook runs under the strict options: an unset variable stops it before its script.
    name: "the hook reading an unset variable",
    want: { code: 1 },
    args: ["test-db", "status"],
    config: withHook,
    env: () => ({ STUB_HOOK_VAR: undefined }),
  },
  {
    name: "an .nvmrc naming another Node",
    want: { ...hooked("status"), first: "v23.1.0" },
    args: ["test-db", "status"],
    config: withHook,
    setup: nvmrc("23"),
  },
  {
    name: "an .nvmrc naming a Node not installed",
    want: hooked("status"),
    args: ["test-db", "status"],
    config: withHook,
    setup: nvmrc("19"),
  },
];

/** The same environment everywhere: no inherited RISA_*, a temp HOME and TMPDIR, no machine config. */
function baseEnv(/** @type {Project} */ f) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !k.startsWith("RISA_") && !k.startsWith("STUB_") && !["TRUNK", "CDPATH"].includes(k),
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
    STUB_HOOK_VAR: "set",
  };
}

/** Where a case runs, from its `at`. */
function cwdOf(/** @type {Project} */ f, /** @type {string | undefined} */ at) {
  if (!at || at === "main") return f.repo;
  if (at === "wt") return f.wt;
  if (at === "sub") return join(f.repo, "sub");
  if (at === "outside") return join(f.root, "outside");
  if (at === "gone") return join(f.repo, "gone");
  return join(f.repo, at);
}

/**
 * SIGNAL to each process in group PGID, as Ctrl-C sends it, but spawnGroup's watchdog (the
 * subshell whose command names risa-test-group, and its sleep): signalled, the watchdog's sleep
 * ends and it kills the group before the command's own trap can run.
 */
function signalGroup(/** @type {number} */ pgid, /** @type {NodeJS.Signals} */ signal) {
  const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,command="], { encoding: "utf8" })
    .split("\n")
    .map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/))
    .filter((m) => m !== null && Number(m[3]) === pgid)
    .map((m) => ({ pid: Number(m?.[1]), ppid: Number(m?.[2]), command: m?.[4] ?? "" }));
  const watchdog = new Set(rows.filter((r) => r.command.includes("risa-test-group")).map((r) => r.pid));
  for (const r of rows) {
    if (watchdog.has(r.pid) || watchdog.has(r.ppid)) continue;
    try {
      process.kill(r.pid, signal);
    } catch {
      // Gone already.
    }
  }
}

/**
 * Runs C through one door (risa: TOOL/bin/risa; cli.ts: NODE TOOL/loops/commands/cli.ts) with LOG as
 * the stubs' log: code, stdout, stderr and the log's text.
 */
function runDoor(
  /** @type {Project} */ f,
  /** @type {Case} */ c,
  /** @type {string} */ door,
  /** @type {string} */ log,
) {
  const tool = c.tool ? c.tool(f) : f.tool;
  const env = { ...baseEnv(f), ...(c.env ? c.env(f) : {}), STUB_LOG: log };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  const start = door === "risa" ? [join(tool, "bin/risa")] : [NODE, join(tool, "loops/commands/cli.ts")];
  let cmd = start[0];
  let args = [...start.slice(1), ...c.args];
  let cwd = cwdOf(f, c.at);
  if (c.at === "sub") mkdirSync(cwd, { recursive: true });
  if (c.at === "gone") {
    mkdirSync(cwd, { recursive: true });
    args = ["-c", 'cd "$1" && rmdir "$1" && exec "${@:2}"', "_", cwd, cmd, ...args];
    cmd = "bash";
    cwd = f.repo;
  }
  return new Promise((resolve, reject) => {
    const child = spawnGroup(cmd, args, {
      cwd,
      env: /** @type {NodeJS.ProcessEnv} */ (env),
      stdio: [c.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      limit: 40,
    });
    let out = "";
    let err = "";
    let sent = false;
    child.stdout?.on("data", (d) => {
      out += d;
      if (c.stop && !sent && (out.match(/Ctrl-C to stop\n/g) ?? []).length >= c.stop.frames) {
        sent = true;
        signalGroup(/** @type {number} */ (child.pid), c.stop.signal);
      }
    });
    child.stderr?.on("data", (d) => {
      err += d;
    });
    if (c.stdin !== undefined) child.stdin?.end(c.stdin);
    child.on("error", reject);
    child.on("close", (code, signal) =>
      resolve({
        code: code ?? `signal ${signal}`,
        out,
        err,
        log: existsSync(log) ? readFileSync(log, "utf8") : "",
      }),
    );
  });
}

/** Temp paths, clock times and the running Node's version, as markers. */
function normal(/** @type {Project} */ f, /** @type {string} */ text) {
  return (
    text
      .replaceAll(f.root, "<root>")
      .replace(/^\d\d:\d\d:\d\d {2}·/gm, "<time>  ·")
      .replaceAll(process.version, "<node>")
      .replace(/\b[0-9a-f]{40}\b/g, "<sha>")
      .replace(/^[^\n]*: line \d+: /gm, "<bash>: line <n>: ")
      // bin/risa's bash, started in a removed folder, says so itself; the front door is Node.
      .replace(/^(?:shell-init|chdir): error retrieving current directory: .*\n/gm, "")
      .replace(/^Terminated\b.*$/gm, "<terminated>")
  );
}

/**
 * One door's run R as data, its text through normal(): the exit code, stdout's starts and other
 * lines, the log's starts, and stderr (only whether it is empty, for a case whose stderr holds
 * the bash's own file and line).
 * @returns {Seen}
 */
function seenOf(/** @type {Project} */ f, /** @type {LogicCase} */ c, /** @type {any} */ r) {
  const out = startsIn(normal(f, r.out));
  const err = c.stderrSet ? (r.err ? "<not empty>" : "") : normal(f, r.err);
  const log = normal(f, r.log);
  return {
    code: r.code,
    out: "",
    err,
    log,
    after: "",
    started: out.starts,
    logged: startsIn(log).starts,
    lines: out.lines,
  };
}

/** Runs each [group, case] through both doors, POOL at once: bin/risa's runs, in order, and what differed. */
async function runAll(/** @type {[string, LogicCase][]} */ cases) {
  /** @type {Seen[]} */
  const seen = new Array(cases.length);
  /** @type {string[]} */
  const differ = [];
  let next = 0;
  const worker = async () => {
    while (next < cases.length) {
      const i = next++;
      const [group, c] = cases[i];
      const f = project({ config: c.config });
      c.setup?.(f);
      const viaRisa = seenOf(f, c, await runDoor(f, c, "risa", join(f.root, "risa.log")));
      const viaFront = seenOf(f, c, await runDoor(f, c, "cli.ts", join(f.root, "front.log")));
      // Each start's lines, the time of a status frame aside, are the same through both doors.
      const a = JSON.stringify(viaRisa);
      const b = JSON.stringify(viaFront);
      if (a !== b) differ.push(`${group}: ${c.name}\nbin/risa: ${a}\ncli.ts: ${b}`);
      seen[i] = viaRisa;
      rmSync(f.root, { recursive: true, force: true });
    }
  };
  await Promise.all(Array.from({ length: POOL }, worker));
  return { seen, differ };
}

/** A start as a want names it: [file (from the tool), folder (from <root>), ...args (from <root>)]. */
const flat = (/** @type {string} */ tool) => (/** @type {Start} */ s) => [
  s.file.replace(tool, ""),
  ...[s.pwd, ...s.args].map((a) => a.replaceAll("<root>/", "")),
];

/** Checks one run SEEN of case C against its want. */
function check(/** @type {LogicCase} */ c, /** @type {Seen} */ seen) {
  const w = c.want;
  const at = `${c.name}: `;
  const tool = w.installed ? "<root>/home/.risa/releases/v9.9.9/" : "<root>/repo/";
  expect(seen.code, `${at}exit code (stderr: ${seen.err})`).toBe(w.code);
  /** A want's starts: their tuples without the variables, and the variables each was given. */
  const split = (/** @type {any[][]} */ starts = []) => ({
    tuples: starts.map((s) => s.filter((x) => typeof x === "string")),
    envs: starts.map((s) => s.find((x) => typeof x === "object") ?? {}),
  });
  for (const [what, got, want] of /** @type {const} */ ([
    ["the programs started", seen.started, w.started],
    ["the helpers run", seen.logged, w.logged],
  ])) {
    const { tuples, envs } = split(want);
    expect(got.map(flat(tool)), `${at}${what}`).toEqual(tuples);
    got.forEach((s, i) => {
      for (const [k, v] of Object.entries(envs[i])) expect(s.env[k], `${at}${s.file}: ${k}`).toBe(v);
    });
  }
  const nvm = w.first ? `<root>/home/nvm/versions/node/${w.first}/bin` : "";
  for (const s of [...seen.started, ...seen.logged]) {
    expect(s.file.startsWith(tool) || s.file === "tools/test-db.sh", `${at}${s.file} from the tool`).toBe(
      true,
    );
    expect([s.env.RISA_MAIN, s.cdpath, s.first], `${at}${s.file}: RISA_MAIN, CDPATH, PATH`).toEqual([
      "<root>/repo",
      false,
      nvm,
    ]);
  }
  if (w.lines) expect(seen.lines, `${at}the hook's lines`).toEqual(w.lines);
  if (w.launch) {
    const got = launches(seen).map((l) => [l.how, l.dir.replace("<root>/", ""), l.name, l.model, l.prompt]);
    expect(got, `${at}the session`).toEqual([w.launch]);
  }
}

describe("start with a path for a topic (PR #574)", () => {
  it("refuses it before clearing a node_modules-only folder outside .loops, through both doors", async () => {
    const c = /** @type {LogicCase} */ (START.find((x) => x.args[1] === "../outside"));
    const f = project({});
    c.setup?.(f);
    try {
      for (const door of ["risa", "cli.ts"]) {
        const r = /** @type {any} */ (await runDoor(f, c, door, join(f.root, `${door}.log`)));
        expect(r.code).toBe(1);
        expect(existsSync(join(f.repo, "outside/node_modules/p"))).toBe(true);
      }
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("what start, status-watch, tier and test-db start", () => {
  it("each case starts what it should, the same through both doors", async () => {
    /** @type {[string, LogicCase][]} */
    const cases = [
      ...START.map((c) => /** @type {[string, LogicCase]} */ (["start", c])),
      ...STATUS_WATCH.map((c) => /** @type {[string, LogicCase]} */ (["status-watch", c])),
      ...TIER.map((c) => /** @type {[string, LogicCase]} */ (["tier", c])),
      ...TEST_DB.map((c) => /** @type {[string, LogicCase]} */ (["test-db", c])),
    ];
    const { seen, differ } = await runAll(cases);
    expect(differ).toEqual([]);
    cases.forEach(([, c], i) => check(c, seen[i]));
  }, 120_000);
});
