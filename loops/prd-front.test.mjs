// prd.sh run by path starts the front door (loops/cli.ts, ddd-command-router-1-2 slice 5), as
// the dispatcher, land and the login job run it: `bash loops/prd.sh <arguments>` in a temp git
// repo with the sample project's config and the loops/ files prd.sh reaches (copyLoops), every
// pass entry's file and the notice board a stub, lib.sh logging each source, and a stub arm
// for hotfix put first in prd.sh's command case. A pass command must start as its route
// (loops/routes.ts) says, in the bash the test started; a bash command must reach its arm
// once, as typed, with the RISA_* variables the bash file gave it before the front door.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { routes } from "./routes.ts";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";
import { copyLoops } from "./test-loops-files.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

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

/**
 * The stub arm, first in prd.sh's command case: its arguments, RISA_* variables and folder on
 * stdout; with STUB_LOG, its pid, command line, whether a child sees RISA_FRONT_PID, the
 * blocking flag of descriptors 0 to 2 and the exit status of `yes | head -1`.
 */
const ARM = `  hotfix)
    set +eu +o pipefail
    printf 'file arm\\n'
    for a in "$@"; do printf 'arg %s\\n' "$a"; done
    env | grep '^RISA_' | LC_ALL=C sort | sed 's/^/env /'
    printf 'pwd %s\\n' "$PWD"
    if [[ -n \${STUB_LOG:-} ]]; then
      echo "ran arm $$" >>"$STUB_LOG"
      echo "cmdline $(ps -o args= -p $$)" >>"$STUB_LOG"
      echo "front-env $(env | grep -c '^RISA_FRONT_PID=')" >>"$STUB_LOG"
      perl -MFcntl -e 'open(my $o, ">>", shift) or die; my $i = 0;
        for my $h (*STDIN, *STDOUT, *STDERR) {
          print $o "fd ", $i++, " ", ((fcntl($h, F_GETFL, 0) & O_NONBLOCK) ? "nonblocking" : "blocking"), "\\n" }' "$STUB_LOG"
      yes | head -1 >/dev/null
      echo "pipe \${PIPESTATUS[0]}" >>"$STUB_LOG"
    fi
    exit 0 ;;
`;

/**
 * Puts the stub arm into LOOPS's prd.sh and a logged source into its lib.sh, and makes
 * `hotfix` a bash entry in its copy of the route table, whatever kind the real table gives
 * it, so the front door still hands it to prd.sh (until ddd-command-router-1-4).
 */
function stubLoops(/** @type {string} */ loops) {
  const table = join(loops, "routes.ts");
  const entries = readFileSync(table, "utf8");
  const line = /^([ \t]*)\w+\("hotfix", .*\),$/m;
  if (!line.test(entries)) throw new Error("routes.ts: no entry line for hotfix");
  writeFileSync(table, entries.replace(line, '$1bash("hotfix", "sessions", { gone: true }),'));
  const prd = join(loops, "prd.sh");
  const text = readFileSync(prd, "utf8");
  const at = text.lastIndexOf("\ncase $cmd in\n") + "\ncase $cmd in\n".length;
  if (at < "\ncase $cmd in\n".length) throw new Error("prd.sh: no command case");
  writeFileSync(prd, text.slice(0, at) + ARM + text.slice(at), { mode: 0o755 });
  const lib = join(loops, "lib.sh");
  writeFileSync(
    lib,
    `${readFileSync(lib, "utf8")}\n[[ -z \${STUB_LOG:-} ]] || echo "lib $$" >>"$STUB_LOG"\n`,
  );
}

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
  copyLoops(repo, { roots: [], extra: ["prd.sh", "lib.sh"] });
  writeFileSync(join(repo, "risa.json"), readFileSync(SAMPLE_CONFIG, "utf8"));
  writeFileSync(join(repo, ".gitignore"), ".loops/\n");
  const stub = (/** @type {string} */ rel, /** @type {string} */ text) => {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), text, { mode: 0o755 });
  };
  for (const r of PASS) stub(r.file, r.runner === "script" ? SHELL_STUB(r.file) : NODE_STUB(r.file));
  stub("loops/notice.mjs", NOTICE_STUB);
  stubLoops(join(repo, "loops"));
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

/**
 * What pass entry R's stub prints when started as WORD with ARGS, from the route table: its
 * file, the command word (passWord), its fixed words, --main around the arguments, and the
 * RISA_* variables sorted (the test's own, RISA_MAIN, and the entry's defaults), the temp
 * root written <root>.
 */
function startLines(
  /** @type {import("./routes.ts").Route} */ r,
  /** @type {string} */ word,
  /** @type {string[]} */ args,
) {
  const main = "<root>/repo";
  const argv = [
    ...(r.passWord ? [word] : []),
    ...r.words,
    ...(r.main === "before" ? ["--main", main] : []),
    ...args,
    ...(r.main === "after" ? ["--main", main] : []),
  ];
  const env = [
    "RISA_MACHINE_CONFIG=",
    `RISA_MAIN=${main}`,
    "RISA_NO_PIN=1",
    ...r.defaults.map((d) => `${d.name}=${main}/.loops/${d.dir}`),
  ].sort();
  return `${[`file ${r.file}`, ...argv.map((a) => `arg ${a}`), ...env.map((e) => `env ${e}`)].join("\n")}\n`;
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

  it("a bash command reaches its arm once, as typed, with the variables the bash file gave it", () => {
    const f = fixture();
    const log = join(f.root, "stub.log");
    const args = ["hotfix", "a b", "--by=beta", ""];
    const r = run(f, args, { env: { STUB_LOG: log } });
    expect(r.status, r.err).toBe(0);
    expect(r.out).toMatch(
      new RegExp(
        `^file arm\\n${args
          .slice(1)
          .map((a) => `arg ${a}\\n`)
          .join("")}env `,
      ),
    );
    const lines = logOf(log);
    expect(lines.filter((l) => l.startsWith("lib "))).toEqual([`lib ${r.pid}`]);
    expect(lines.filter((l) => l.startsWith("notice "))).toHaveLength(0);
    expect(lines).toContain(`ran arm ${r.pid}`);
    expect(lines.find((l) => l.startsWith("cmdline "))?.trimEnd()).toBe(
      `cmdline bash ${f.prd} ${args.join(" ")}`.trimEnd(),
    );
    expect(lines).toContain("front-env 0");

    // The RISA_* variables, as the bash file gave them before the front door.
    const release = join(f.home, ".risa/releases/v9.9.9");
    copyLoops(release, { roots: [], extra: ["prd.sh", "lib.sh"] });
    stubLoops(join(release, "loops"));
    const other = join(f.root, "other");
    mkdirSync(other);
    writeFileSync(join(other, "risa.json"), readFileSync(SAMPLE_CONFIG, "utf8"));
    const cases = [
      { name: "the main checkout", cwd: f.repo },
      { name: "a folder outside any repo", cwd: f.outside },
      { name: "outside, RISA_MAIN inherited", cwd: f.outside, env: { RISA_MAIN: f.repo } },
      {
        name: "a found RISA_CONFIG inherited from another folder",
        cwd: f.repo,
        env: { RISA_CONFIG: join(other, "risa.json"), RISA_CONFIG_FOUND: join(other, "risa.json") },
      },
      { name: "an installed copy", cwd: f.repo, prd: join(release, "loops", "prd.sh") },
    ];
    // Every case finds the main checkout; one that inherits RISA_MAIN or a found RISA_CONFIG
    // gets this checkout's config, never the other folder's.
    const plain = { RISA_MACHINE_CONFIG: "", RISA_MAIN: f.repo, RISA_NO_PIN: "1" };
    const config = join(f.repo, "risa.json");
    const withConfig = { ...plain, RISA_CONFIG: config, RISA_CONFIG_FOUND: config };
    const want = [plain, plain, withConfig, withConfig, plain];
    cases.forEach((c, i) => {
      const out = run(f, ["hotfix", "x"], { cwd: c.cwd, env: c.env ?? {}, prd: c.prd });
      expect(out.status, `${c.name}: ${out.err}`).toBe(0);
      const vars = Object.fromEntries(
        out.out
          .split("\n")
          .filter((l) => l.startsWith("env RISA_"))
          .map((l) => {
            const at = l.indexOf("=");
            return [l.slice("env ".length, at), l.slice(at + 1)];
          }),
      );
      expect(vars, c.name).toEqual(want[i]);
    });
  }, 60_000);

  it("a bash on PATH that starts the real one as a child: one pass through the front door, the arm once", () => {
    const f = fixture();
    const log = join(f.root, "stub.log");
    writeFileSync(
      join(f.stubs, "bash"),
      `#!/bin/bash\necho "stub-bash $*" >>"$STUB_LOG"\n/bin/bash "$@"\nexit $?\n`,
      { mode: 0o755 },
    );
    const r = run(f, ["hotfix", "x"], {
      bash: "/bin/bash",
      env: { STUB_LOG: log, PATH: `${f.stubs}:${envFor(f).PATH}` },
    });
    expect(r.status, r.err).toBe(0);
    const lines = logOf(log);
    // The test's own process-group wrapper goes through the stub too; the front door's pass is the other.
    expect(lines.filter((l) => l.startsWith(`stub-bash ${f.prd} `))).toEqual([`stub-bash ${f.prd} hotfix x`]);
    expect(lines.filter((l) => l.startsWith("ran arm "))).toHaveLength(1);
  });

  it("a stale RISA_FRONT_PID: one pass through the front door, then the arm", () => {
    const f = fixture();
    const log = join(f.root, "stub.log");
    const r = run(f, ["hotfix", "x"], { env: { STUB_LOG: log, RISA_FRONT_PID: "1" } });
    expect(r.status, r.err).toBe(0);
    const lines = logOf(log);
    expect(lines.filter((l) => l.startsWith("notice "))).toHaveLength(0);
    expect(lines).toEqual(expect.arrayContaining([`ran arm ${r.pid}`, "front-env 0"]));
  });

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
    const hotfix = fromGone(["hotfix", "x"]);
    expect(hotfix.status, hotfix.err).toBe(0);
    expect(hotfix.out).toContain(`env RISA_GONE_CWD=${gone}\n`);
    expect(hotfix.out).toContain(`pwd ${f.root}\n`);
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
    const found = run(f, ["hotfix", "x"], { bash: "/bin/bash", env: { PATH: path, NVM_DIR: nvm } });
    expect(found.status, found.err).toBe(0);
    expect(found.out).toMatch(/^file arm\narg x\n/);

    const none = run(f, ["hotfix", "x"], { bash: "/bin/bash", env: { PATH: path } });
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
    const refused = run(f, ["hotfix", "x"], {
      bash: "/bin/bash",
      env: { PATH: `${reads}:${envFor(f).PATH}`, STUB_LOG: log },
    });
    expect(refused).toMatchObject({ status: 1, out: "", err: `${LINE}\n` });
    expect(logOf(log)).toEqual([]);
  });

  it("with stdout and stderr pipes, a bash command gets them blocking and the broken-pipe signal at its default", () => {
    const f = fixture();
    const log = join(f.root, "stub.log");
    const r = run(f, ["hotfix", "x"], { env: { STUB_LOG: log } });
    expect(r.status, r.err).toBe(0);
    const lines = logOf(log);
    expect(lines.filter((l) => l.startsWith("fd "))).toEqual([
      "fd 0 blocking",
      "fd 1 blocking",
      "fd 2 blocking",
    ]);
    expect(lines).toContain("pipe 141");
  });
});
