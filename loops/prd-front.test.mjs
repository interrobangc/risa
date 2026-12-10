// prd.sh run by path starts the front door (loops/cli.ts, ddd-command-router-1-2 slice 5), as
// the dispatcher, land and the login job run it: `bash loops/prd.sh <arguments>` in a temp git
// repo with the sample project's config and the loops/ files prd.sh reaches (copyLoops), every
// pass entry's file and the notice board a stub, and lib.sh logging each source. A pass
// command must start as its route (loops/routes.ts) says, in the bash the test started.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { routes } from "./routes.ts";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";
import { copyLoops } from "./test-support/test-loops-files.mjs";
import { startLines } from "./test-support/start-lines.ts";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";

const ARGS = ["alpha", "--beta"];
const PASS = routes.filter((r) => r.kind === "pass");
const GROUP = 8;
const LINE = "risa: the route lookup needs Node 24 or newer (this is v22.0.0)";
const trunk = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")).branches.trunk;

/** A pass entry's stub: its path, arguments and RISA_* variables; with STUB_LOG, its pid. */
const SHELL_STUB = (/** @type {string} */ rel) => `#!/usr/bin/env bash
printf 'file %s\\n' '${rel}'
for a in "$@"; do printf 'arg %s\\n' "$a"; done
env | grep '^RISA_' | LC_ALL=C sort | sed 's/^/env /'
[[ -z \${STUB_LOG:-} ]] || echo "ran ${rel} $$" >>"$STUB_LOG"
exit 0
`;
const NODE_STUB = (/** @type {string} */ rel) => `import { appendFileSync } from "node:fs";
const out = [${JSON.stringify(`file ${rel}`)}];
for (const a of process.argv.slice(2)) out.push(\`arg \${a}\`);
for (const k of Object.keys(process.env).filter((k) => k.startsWith("RISA_")).sort())
  out.push(\`env \${k}=\${process.env[k]}\`);
if (process.env.STUB_LOG) appendFileSync(process.env.STUB_LOG, \`ran ${rel} \${process.pid}\\n\`);
process.stdout.write(\`\${out.join("\\n")}\\n\`);
`;
const NOTICE_STUB = `import { appendFileSync } from "node:fs";
if (process.env.STUB_LOG) appendFileSync(process.env.STUB_LOG, \`notice \${process.argv.slice(2).join(" ")}\\n\`);
`;

const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) =>
  execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" });

/** A temp root: `repo` (the fixture repo), `home`, `outside` (no repo), `stubs` (an empty bin folder). */
function fixture() {
  const root = realpathSync(testTempDir("prd-front-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", trunk, repo]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(repo, "config", k, v);
  copyLoops(repo, { roots: [], extra: ["prd.sh", "shared/lib.sh"] });
  writeFileSync(join(repo, "risa.json"), readFileSync(SAMPLE_CONFIG, "utf8"));
  writeFileSync(join(repo, ".gitignore"), ".loops/\n");
  const stub = (/** @type {string} */ rel, /** @type {string} */ text) => {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), text, { mode: 0o755 });
  };
  for (const r of PASS) stub(r.file, r.runner === "script" ? SHELL_STUB(r.file) : NODE_STUB(r.file));
  stub("loops/notice.mjs", NOTICE_STUB);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  for (const d of ["home", "outside", "stubs"]) mkdirSync(join(root, d));
  return {
    root,
    repo,
    prd: join(repo, "loops", "prd.sh"),
    home: join(root, "home"),
    outside: join(root, "outside"),
    stubs: join(root, "stubs"),
  };
}

/** The same environment everywhere: no inherited RISA_*, a temp HOME, no machine config, this Node first. */
function envFor(/** @type {{ home: string }} */ f) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !k.startsWith("RISA_") && !["TRUNK", "CDPATH", "STUB_LOG"].includes(k),
    ),
  );
  return {
    ...env,
    HOME: f.home,
    PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
    NVM_DIR: join(f.home, "nvm"),
    RISA_MACHINE_CONFIG: "",
    RISA_NO_PIN: "1",
  };
}

/**
 * `<opts.bash> <opts.prd> ARGS…` (default: the bash on PATH, F's prd.sh) in opts.cwd (F's repo),
 * with opts.env over envFor: code, pid, stdout, stderr.
 */
function run(f, /** @type {string[]} */ args, { env = {}, cwd = f.repo, bash = "bash", prd = f.prd } = {}) {
  const r = runGroup(bash, [prd, ...args], {
    cwd,
    env: { ...envFor(f), ...env },
    encoding: "utf8",
    limit: 30,
  });
  return { status: r.status, pid: r.pid, out: String(r.stdout), err: String(r.stderr) };
}

/** RUNS (argument lists) GROUP at once in F's repo, each with its own STUB_LOG: code, pid, stdout, log. */
function runAll(f, /** @type {string[][]} */ runs) {
  const outs = join(f.root, "outs");
  mkdirSync(outs, { recursive: true });
  const quote = (/** @type {string} */ a) => `'${a.replaceAll("'", "'\\''")}'`;
  const at = (/** @type {string} */ file) => readFileSync(join(outs, file), "utf8");
  const results = [];
  for (let i = 0; i < runs.length; i += GROUP) {
    const group = runs.slice(i, i + GROUP);
    const to = (/** @type {number} */ j) => quote(join(outs, String(i + j)));
    const starts = group.map(
      (args, j) =>
        `STUB_LOG=${to(j)}.log bash ${[f.prd, ...args].map(quote).join(" ")} >${to(j)}.out 2>${to(j)}.err </dev/null & p${j}=$!; echo $p${j} >${to(j)}.pid`,
    );
    const waits = group.map((_, j) => `wait $p${j}; echo $? >${to(j)}.rc`);
    const r = runGroup("bash", ["--norc", "--noprofile", "-c", [...starts, ...waits].join("\n")], {
      cwd: f.repo,
      encoding: "utf8",
      env: envFor(f),
      limit: 90,
    });
    if (r.status !== 0) throw new Error(`the group from ${i} failed: ${r.stderr}`);
    group.forEach((_, j) =>
      results.push({
        status: Number(at(`${i + j}.rc`)),
        pid: Number(at(`${i + j}.pid`)),
        out: at(`${i + j}.out`),
        err: at(`${i + j}.err`),
        log: logOf(join(outs, `${i + j}.log`)),
      }),
    );
  }
  return results;
}

/** A stub log as lines ([] when nothing wrote it). */
const logOf = (/** @type {string} */ log) =>
  existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];

/** A `node` in DIR saying it is v22: SCRIPT the rest of its body. */
function stubNode(/** @type {string} */ dir, /** @type {string} */ script) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "node"),
    `#!/bin/bash\ncase \${1:-} in -v | --version) echo v22.0.0; exit 0 ;; esac\n${script}\n`,
    { mode: 0o755 },
  );
  return dir;
}

describe("prd.sh run by path, through the front door", () => {
  it("every pass entry starts as its route says, in the bash the caller started", () => {
    const f = fixture();
    const runs = PASS.map((r) => [r.name, ...ARGS]);
    const results = runAll(f, runs);
    runs.forEach((args, i) => {
      const r = results[i];
      expect(r.status, `${args.join(" ")}: ${r.err}`).toBe(0);
      expect(r.out.replaceAll(f.root, "<root>"), args.join(" ")).toBe(
        startLines(PASS[i], PASS[i].name, ARGS),
      );
      expect(r.log, args.join(" ")).toContainEqual(expect.stringMatching(new RegExp(` ${r.pid}$`)));
    });
  }, 120_000);

  it("from a folder removed after the shell entered it: a gone command runs from the parent, another refuses", () => {
    const f = fixture();
    const gone = join(f.root, "gone-away");
    const fromGone = (/** @type {string[]} */ args) => {
      mkdirSync(gone);
      const r = runGroup(
        "bash",
        ["-c", 'cd "$1" && rmdir "$1" && exec bash "$2" "${@:3}"', "_", gone, f.prd, ...args],
        { cwd: f.root, env: envFor(f), encoding: "utf8", limit: 30 },
      );
      return { status: r.status, out: String(r.stdout), err: String(r.stderr) };
    };
    const doc = fromGone(["doc", "x"]);
    expect(doc.status, doc.err).toBe(0);
    expect(doc.out).toContain(`env RISA_GONE_CWD=${gone}\n`);
    const stack = fromGone(["stack", "x"]);
    expect(stack).toMatchObject({ status: 1, out: "" });
    // Before it, bash's own lines on the folder it can't read, as today.
    expect(stack.err.trimEnd().split("\n").at(-1)).toBe(
      `stack: this shell's folder ${gone} is gone (its worktree was removed): run it from the main checkout (cd ${f.repo})`,
    );
  });

  it("under /bin/bash with an old node first: Node 24 found, or the Node error and one line", () => {
    const f = fixture();
    const log = join(f.root, "stub.log");
    const nvm = join(f.root, "nvm");
    const nvmBin = join(nvm, "versions/node/v24.0.0/bin");
    mkdirSync(nvmBin, { recursive: true });
    symlinkSync(process.execPath, join(nvmBin, "node"));
    const failing = stubNode(
      join(f.root, "old-node"),
      `for a in "$@"; do case $a in *.ts) echo "stub node: can't run $a" >&2; exit 9 ;; esac; done\nexec ${JSON.stringify(process.execPath)} "$@"`,
    );
    const path = `${failing}:${envFor(f).PATH}`;
    const found = run(f, ["doc", "x"], { bash: "/bin/bash", env: { PATH: path, NVM_DIR: nvm } });
    expect(found.status, found.err).toBe(0);
    expect(found.out).toMatch(/^file loops\/doc\.mjs\narg x\n/);

    const none = run(f, ["doc", "x"], { bash: "/bin/bash", env: { PATH: path } });
    expect(none.status).toBe(1);
    expect(none.out).toBe("");
    expect(none.err).toContain("stub node: can't run");
    expect(none.err.trimEnd().split("\n").at(-1)).toBe(LINE);

    // An old node that does run .ts files: the front door's first statement refuses it.
    const preload = join(f.root, "no-execve.mjs");
    writeFileSync(preload, "delete process.execve;\n");
    const reads = stubNode(
      join(f.root, "old-ts-node"),
      `exec ${JSON.stringify(process.execPath)} --import ${JSON.stringify(preload)} "$@"`,
    );
    const refused = run(f, ["doc", "x"], {
      bash: "/bin/bash",
      env: { PATH: `${reads}:${envFor(f).PATH}`, STUB_LOG: log },
    });
    expect(refused).toMatchObject({ status: 1, out: "", err: `${LINE}\n` });
    expect(logOf(log)).toEqual([]);
  });
});
