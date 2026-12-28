// The TypeScript copies of the bash library's rules (loops/arms.ts) held to the bash ones
// (loops/shared/lib.sh, loops/landing/landing-lib.sh, loops/backlog-config.sh) (ddd-command-router-1-3 slice 8, RISA-1985): other
// bash still calls the bash copies (land, the worktree scripts), so a fix to one side alone
// would leave `risa tier` and land disagreeing with every other test green. For each case, in
// a temp project holding a copy of loops/, `node loops/arms.ts parity <rule> …` must print,
// exit and log what the bash function gives, sourced from the same copy in the same folder
// with the same environment: use_node (the folder put first on PATH, the Node line),
// work_switch (on or off, its line and code), propose_tier with backlog_config (the plan
// checker's arguments; what the backlog was run with, logged by its stub) and stack_hook with
// run_hook (the hook's output: its folder and arguments; 127 with none). A failure names the
// rule, the case and both answers.
//
// It stays until the bash library goes (ddd-command-router-1-4).
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
// Imported, not run here: a change to arms.ts selects this test (vitest related).
import "./arms.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { poolCores, scaledWait } from "../test-support/test-limits.mjs";
import { copyFixture, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

const SAMPLE = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const TRUNK = SAMPLE.branches.trunk;
const PRD = SAMPLE.branches.prefixes.prd;
const NODE = process.execPath;
const POOL = Math.max(2, Math.min(poolCores(), 10));

/** The plan checker: each argument on its own line, as the parity rule prints them. */
const CHECKER_STUB = `for (const a of process.argv.slice(2)) console.log(\`arg \${a}\`);\n`;

/** The backlog's row list: what it was given to STUB_LOG; STUB_ROWS standing, plain or fail. */
const BACKLOG_STUB = `import { appendFileSync } from "node:fs";
const env = process.env;
const v = (k) => \`\${k}=\${env[k] === undefined ? "<unset>" : env[k]}\`;
appendFileSync(env.STUB_LOG, [...process.argv.slice(2).map((a) => \`arg \${a}\`), \`pwd \${process.cwd()}\`, v("RISA_CONFIG"), v("RISA_CONFIG_FOUND"), ""].join("\\n"));
const mode = env.STUB_ROWS ?? "plain";
if (mode === "fail") process.exit(1);
console.log(JSON.stringify([{ topic: "t", flags: mode === "standing" ? ["standing"] : [] }, { topic: "u", flags: [] }]));
`;

/** The hook's script: its folder (logical and real), its arguments. */
const HOOK_STUB = `#!/usr/bin/env bash
printf 'pwd %s\\n' "$PWD" "$(pwd -P)"
for a in "$@"; do printf 'arg %s\\n' "$a"; done
`;

/** A Node in nvm's layout saying it is VERSION. */
const NVM_NODE = (/** @type {string} */ version) => `#!/bin/bash
case \${1:-} in -v | --version) echo v${version}; exit 0 ;; esac
exec ${JSON.stringify(NODE)} "$@"
`;

/** git ARGS in a process group of its own (runGroup): its stdout, trimmed; throws with its stderr on a failure. */
function gitRun(/** @type {string[]} */ args) {
  const r = runGroup("git", args, { encoding: "utf8", stdio: "pipe" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: exit ${r.status}: ${r.stderr}`);
  return String(r.stdout).replace(/\n+$/, "");
}

const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) => gitRun(["-C", cwd, ...a]);

/**
 * A project with the config C: ROOT/repo (on the trunk, loops/ copied with the two stubs, the
 * config, the hook's script; .loops/t on the topic branch, .loops/d detached), ROOT/home (nvm
 * holding a v23.1.0) and ROOT/tmp. Returns ROOT.
 */
function buildProject(/** @type {object} */ c) {
  const root = realpathSync(tempDir("arms-parity-base-"));
  const repo = join(root, "repo");
  for (const d of [repo, join(root, "home"), join(root, "tmp"), join(root, "elsewhere")]) mkdirSync(d);
  gitRun(["init", "-q", "-b", TRUNK, repo]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(repo, "config", k, v);
  copyLoops(repo, {
    roots: [
      "loops/commands/arms.ts",
      "loops/config/machine.ts",
      "loops/config/config.ts",
      "loops/config/host.ts",
    ],
    extra: ["landing/landing-lib.sh", "backlog-config.sh"],
  });
  writeFileSync(join(repo, "loops/check-plan.mjs"), CHECKER_STUB);
  mkdirSync(join(repo, "backlog"), { recursive: true });
  writeFileSync(join(repo, "loops/commands/backlog-front.ts"), BACKLOG_STUB);
  writeFileSync(join(repo, "risa.json"), `${JSON.stringify(c, null, 2)}\n`);
  mkdirSync(join(repo, "tools"));
  writeFileSync(join(repo, "tools/hook.sh"), HOOK_STUB, { mode: 0o755 });
  writeFileSync(join(repo, ".gitignore"), ".loops/\n.nvmrc\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  git(repo, "worktree", "add", "-q", "-b", `${PRD}t`, join(repo, ".loops/t"));
  git(repo, "worktree", "add", "-q", "--detach", join(repo, ".loops/d"));
  const bin = join(root, "home/nvm/versions/node/v23.1.0/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "node"), NVM_NODE("23.1.0"), { mode: 0o755 });
  return root;
}

/** The project built for each config, by its text. @type {Map<string, string>} */
const built = new Map();

/** A case's temp project: a copy of the one built for its config, CONFIG over the sample's, with its machine configs. */
function project(/** @type {(c: any) => void} */ config = () => {}) {
  const c = structuredClone(SAMPLE);
  config(c);
  const key = JSON.stringify(c);
  const from = built.get(key) ?? buildProject(c);
  built.set(key, from);
  const root = copyFixture(from, "arms-parity-", ["repo"]);
  const repo = join(root, "repo");
  const machine = (/** @type {string} */ name, /** @type {any} */ body) => {
    const file = join(root, `${name}.json`);
    writeFileSync(file, typeof body === "string" ? body : `${JSON.stringify(body)}\n`);
    return file;
  };
  return {
    root,
    repo,
    machines: {
      listed: machine("listed", { repos: [{ path: repo }] }),
      unlisted: machine("unlisted", { repos: [{ path: join(root, "elsewhere") }] }),
      broken: machine("broken", "{ this is not json\n"),
      workOn: machine("work-on", { repos: [{ path: repo, work: true }] }),
      workOff: machine("work-off", { repos: [{ path: repo, work: false }] }),
      none: "",
    },
  };
}

/** @typedef {ReturnType<typeof project>} Project */

/**
 * @typedef {object} Case
 * @property {string} rule the parity rule: use-node, work-switch, propose-tier, stack-hook
 * @property {string} name what it holds
 * @property {(f: Project, dir: string) => string[]} args the rule's arguments, from the project and the folder
 * @property {string} [at] the folder, from the repo (default: the repo)
 * @property {keyof Project["machines"]} [machine] the machine config (default: none)
 * @property {Record<string, string>} [env] variables over the base
 * @property {(c: any) => void} [config] the project config's change
 * @property {(f: Project) => void} [setup] more set-up
 */

/** The bash side of each rule: lib.sh sourced (as prd.sh sources it), with landing-lib.sh for the tier, then the function. */
const BASH = {
  "use-node": `before=$PATH; use_node || true
if [[ $PATH == "$before" ]]; then echo 'path same'; else printf 'path first %s\\n' "\${PATH%":$before"}"; fi`,
  "work-switch": `use_node || true; work_switch "$1"; echo on`,
  "propose-tier": `source "\${PARITY_LIB%/shared/*}/landing/landing-lib.sh"; use_node || true; propose_tier "$1" "$2" "" "$3"`,
  "stack-hook": `use_node || true; stack_hook "$@"`,
};

const none = () => [];
const nvmrc = (/** @type {string} */ v) => (/** @type {Project} */ f) =>
  writeFileSync(join(f.repo, ".nvmrc"), `${v}\n`);
/** The tier proposal's arguments: the trunk, the folder's HEAD and its branch (as `tier` passes them). */
const tierArgs = (/** @type {Project} */ _f, /** @type {string} */ dir) => [
  TRUNK,
  git(dir, "rev-parse", "HEAD"),
  git(dir, "branch", "--show-current"),
];
const withHook = (/** @type {any} */ c) => {
  c.hooks.testDb = "bash tools/hook.sh";
};

/** @type {Case[]} */
const CASES = [
  { rule: "use-node", name: "no .nvmrc", args: none },
  { rule: "use-node", name: "an .nvmrc naming the running Node", args: none, setup: nvmrc(process.version) },
  { rule: "use-node", name: "an .nvmrc naming nvm's Node", args: none, setup: nvmrc("23") },
  {
    rule: "use-node",
    name: "an .nvmrc naming nvm's Node, in a worktree",
    args: none,
    at: ".loops/t",
    setup: nvmrc("v23"),
  },
  { rule: "use-node", name: "an .nvmrc naming a Node not installed", args: none, setup: nvmrc("19") },
  {
    rule: "work-switch",
    name: "RISA_WORK_SELF=1",
    args: () => ["start"],
    machine: "workOff",
    env: { RISA_WORK_SELF: "1" },
  },
  { rule: "work-switch", name: "no machine file", args: () => ["queue"] },
  { rule: "work-switch", name: "explicit work on", args: () => ["slice"], machine: "workOn" },
  { rule: "work-switch", name: "explicit work off", args: () => ["start"], machine: "workOff" },
  {
    rule: "work-switch",
    name: "explicit work off, in a worktree",
    args: () => ["queue"],
    machine: "workOff",
    at: ".loops/t",
  },
  {
    rule: "work-switch",
    name: "the tool.self default",
    args: () => ["start"],
    machine: "listed",
    config: (c) => {
      c.tool.self = true;
    },
  },
  { rule: "work-switch", name: "listed, no tool.self", args: () => ["start"], machine: "listed" },
  ...[
    { name: "a topic branch, its row standing", at: ".loops/t", env: { STUB_ROWS: "standing" } },
    { name: "a topic branch, its row plain", at: ".loops/t", env: { STUB_ROWS: "plain" } },
    { name: "a topic branch, the row list failing", at: ".loops/t", env: { STUB_ROWS: "fail" } },
    { name: "a branch without the prefix", at: "", env: {} },
    { name: "detached", at: ".loops/d", env: {} },
  ].flatMap((p) =>
    /** @type {const} */ (["listed", "unlisted", "broken"]).map((m) => ({
      rule: "propose-tier",
      name: `${p.name}, the machine config ${m}`,
      args: tierArgs,
      at: p.at,
      env: p.env,
      machine: m,
    })),
  ),
  {
    rule: "stack-hook",
    name: "set, from a worktree",
    args: () => ["testDb", "use", "a b", ""],
    at: ".loops/t",
    config: withHook,
  },
  {
    rule: "stack-hook",
    name: "set, from a subfolder",
    args: () => ["testDb", "status"],
    at: "sub/deeper",
    config: withHook,
  },
  { rule: "stack-hook", name: "set, from the main checkout", args: () => ["testDb"], config: withHook },
  { rule: "stack-hook", name: "none", args: () => ["testDb", "use"] },
];

const compileCache = useCompileCache();

/** The same environment everywhere: no inherited RISA_*, a temp HOME and TMPDIR, nvm in the project. */
function baseEnv(/** @type {Project} */ f, /** @type {string} */ dir, /** @type {Case} */ c) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !k.startsWith("RISA_") && !k.startsWith("STUB_") && !["TRUNK", "CDPATH"].includes(k),
    ),
  );
  return {
    ...env,
    HOME: join(f.root, "home"),
    TMPDIR: join(f.root, "tmp"),
    PATH: `${dirname(NODE)}:${process.env.PATH}`,
    PWD: dir,
    CDPATH: f.root,
    ...compileCache(f.root),
    NVM_DIR: join(f.root, "home/nvm"),
    RISA_MACHINE_CONFIG: f.machines[c.machine ?? "none"],
    RISA_NO_PIN: "1",
    ...c.env,
  };
}

/** Runs CMD ARGS in DIR with ENV and LOG as the stubs' log: code, stdout, stderr, the log. */
function run(
  /** @type {string} */ cmd,
  /** @type {string[]} */ args,
  /** @type {string} */ dir,
  /** @type {Record<string, string>} */ env,
  /** @type {string} */ log,
) {
  return new Promise((resolve, reject) => {
    const child = spawnGroup(cmd, args, {
      cwd: dir,
      env: { ...env, STUB_LOG: log },
      stdio: ["ignore", "pipe", "pipe"],
      limit: 40,
    });
    let out = "";
    let err = "";
    child.stdout?.on("data", (d) => (out += d));
    child.stderr?.on("data", (d) => (err += d));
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

/** C's two answers, in a new project (EDIT changes its lib.sh first): the TypeScript's, the bash's. */
async function answers(/** @type {Case} */ c, /** @type {(f: Project) => void} */ edit = () => {}) {
  const f = project(c.config);
  c.setup?.(f);
  edit(f);
  const dir = join(f.repo, c.at ?? "");
  mkdirSync(dir, { recursive: true });
  const env = baseEnv(f, dir, c);
  const args = c.args(f, dir);
  const ts = await run(
    NODE,
    [join(f.repo, "loops/commands/arms.ts"), "parity", c.rule, ...args],
    dir,
    env,
    join(f.root, "ts.log"),
  );
  const sh = await run(
    "bash",
    [
      "-c",
      `set -euo pipefail\nsource "$PARITY_LIB"\n${BASH[/** @type {keyof typeof BASH} */ (c.rule)]}`,
      c.rule,
      ...args,
    ],
    dir,
    { ...env, PARITY_LIB: join(f.repo, "loops/shared/lib.sh") },
    join(f.root, "sh.log"),
  );
  rmSync(f.root, { recursive: true, force: true });
  return { ts, sh };
}

/** The cases whose two answers differ, each naming its rule and case with both answers. */
async function differences(/** @type {Case[]} */ cases) {
  /** @type {string[]} */
  const differ = [];
  let next = 0;
  const worker = async () => {
    while (next < cases.length) {
      const c = cases[next++];
      const { ts, sh } = await answers(c);
      if (JSON.stringify(ts) !== JSON.stringify(sh))
        differ.push(
          `${c.rule}: ${c.name}\n  arms.ts: ${JSON.stringify(ts)}\n  lib.sh:  ${JSON.stringify(sh)}`,
        );
    }
  };
  await Promise.all(Array.from({ length: POOL }, worker));
  return differ;
}

describe("the TypeScript copies of the bash library's rules", () => {
  it(
    "answer as the bash functions do, case by case",
    async () => {
      expect(await differences(CASES)).toEqual([]);
    },
    scaledWait(150_000),
  );

  it(
    "fail the comparison on a deliberate difference in the bash copy",
    async () => {
      const c = /** @type {Case} */ (
        CASES.find((k) => k.name === "a topic branch, its row standing, the machine config listed")
      );
      const rule = '?.flags?.includes("standing") ? 0 : 1)';
      const { ts, sh } = await answers(c, (f) => {
        const lib = join(f.repo, "loops/landing/landing-lib.sh");
        const text = readFileSync(lib, "utf8");
        expect(text).toContain(rule);
        writeFileSync(lib, text.replace(rule, '?.flags?.includes("standing") ? 1 : 0)'));
      });
      expect(ts.out).toContain("arg --standing");
      expect(JSON.stringify(ts)).not.toBe(JSON.stringify(sh));
    },
    scaledWait(60_000),
  );
});
