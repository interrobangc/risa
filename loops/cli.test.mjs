// The front door (loops/cli.ts, ddd-command-router-1-2 slice 4), run by itself: a temp git
// repo with the sample project's config and the loops/ files the front door reaches
// (copyLoops), every pass entry's file, prd.sh and the notice board stubs that print their
// path, arguments and RISA_* variables, and (with STUB_LOG set) log their process id, the
// blocking flag of descriptors 0 to 2 and the exit status of `yes | head -1`. Every pass
// entry must start as its route (loops/routes.ts) says, replacing
// the front door's process; a bash entry gets prd.sh with the arguments and environment
// as received.
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { recordOf, unknownLine } from "./route.ts";
import { routes } from "./routes.ts";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";
import { copyLoops } from "./test-loops-files.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";
import { commandUsage } from "./usage.ts";

const ARGS = ["alpha", "--beta"];
const PASS = routes.filter((r) => r.kind === "pass");
const GROUP = 8;

const sample = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
/** The help text's names for the sample config. */
const NAMES = {
  prd: sample.tool.prd,
  backlog: sample.tool.backlog,
  idPrefix: `${sample.backlog.idPrefix}-`,
  prdPrefix: sample.branches.prefixes.prd,
  slicePrefix: sample.branches.prefixes.slice,
  planPrefix: sample.branches.prefixes.plan,
  hotfixPrefix: sample.branches.prefixes.hotfix,
  trunk: sample.branches.trunk,
};

/** With STUB_LOG set, a shell stub logs that it ran with its pid, its descriptors' blocking flags and a pipe status. */
const SHELL_LOG = (/** @type {string} */ rel) => `if [[ -n \${STUB_LOG:-} ]]; then
  echo "ran ${rel} $$" >>"$STUB_LOG"
  perl -MFcntl -e 'open(my $o, ">>", shift) or die; my $i = 0;
    for my $h (*STDIN, *STDOUT, *STDERR) {
      print $o "fd ", $i++, " ", ((fcntl($h, F_GETFL, 0) & O_NONBLOCK) ? "nonblocking" : "blocking"), "\\n" }' "$STUB_LOG"
  yes | head -1 >/dev/null
  echo "pipe \${PIPESTATUS[0]}" >>"$STUB_LOG"
fi`;

/** A stub run by itself (or by bash): its path, arguments and RISA_* variables, sorted. */
const SHELL_STUB = (/** @type {string} */ rel) => `#!/usr/bin/env bash
printf 'file %s\\n' '${rel}'
for a in "$@"; do printf 'arg %s\\n' "$a"; done
env | grep '^RISA_' | LC_ALL=C sort | sed 's/^/env /'
${SHELL_LOG(rel)}
exit 0
`;

/** prd.sh's stub: the shell stub, with its PATH. */
const PRD_STUB = `${SHELL_STUB("loops/prd.sh").replace(/\nexit 0\n$/, "")}
printf 'path %s\\n' "$PATH"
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

/** The notice board's stub: logs its arguments, prints one line (NOTICE_FAIL: fails instead). */
const NOTICE_STUB = `import { appendFileSync } from "node:fs";
if (process.env.STUB_LOG) appendFileSync(process.env.STUB_LOG, \`notice \${process.argv.slice(2).join(" ")}\\n\`);
if (process.env.NOTICE_FAIL) { process.stderr.write("the board broke\\n"); process.exit(3); }
process.stdout.write("notice: a line from the board\\n");
`;

/** git in a process group of its own (runGroup); throws on a non-zero exit, as execFileSync did. */
const gitRun = (/** @type {string[]} */ a) => {
  const r = runGroup("git", a, { encoding: "utf8", limit: 60 });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.status ?? r.signal}\n${r.stderr}`);
  return String(r.stdout);
};
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) => gitRun(["-C", cwd, ...a]);

/** The first executable NAME on PATH, as `which` finds it, with no child process. */
function onPath(/** @type {string} */ name) {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    try {
      accessSync(join(dir, name), constants.X_OK);
      return join(dir, name);
    } catch {
      // Not here.
    }
  }
  throw new Error(`${name}: not on PATH`);
}

/**
 * Makes `plan` and `hotfix` bash entries in ROUTES (the fixture's copy of the route table),
 * whatever kind the real table gives them: the front door's bash start stays tested until
 * ddd-command-router-1-4 removes it.
 */
function keepBashEntries(/** @type {string} */ routesFile) {
  let text = readFileSync(routesFile, "utf8");
  for (const name of ["plan", "hotfix"]) {
    const line = new RegExp(`^([ \\t]*)\\w+\\("${name}", .*\\),$`, "m");
    if (!line.test(text)) throw new Error(`routes.ts: no entry line for ${name}`);
    text = text.replace(line, `$1bash("${name}", "sessions", { gone: true }),`);
  }
  writeFileSync(routesFile, text);
}

/** A temp root: `repo` (the fixture repo), `home`, `outside` (no repo), `stubs` (an empty bin folder). */
function fixture({ warn = false } = {}) {
  const root = realpathSync(testTempDir("cli-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  gitRun(["init", "-q", "-b", NAMES.trunk, repo]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(repo, "config", k, v);
  copyLoops(repo, { roots: ["loops/cli.ts"], extra: ["cli.ts", "prd.sh"] });
  keepBashEntries(join(repo, "loops", "routes.ts"));
  writeFileSync(join(repo, "risa.json"), readFileSync(SAMPLE_CONFIG, "utf8"));
  writeFileSync(join(repo, ".gitignore"), ".loops/\n");
  const stub = (/** @type {string} */ rel, /** @type {string} */ text) => {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), text, { mode: 0o755 });
  };
  for (const r of PASS) stub(r.file, r.runner === "script" ? SHELL_STUB(r.file) : NODE_STUB(r.file));
  stub("loops/prd.sh", PRD_STUB);
  stub("loops/notice.mjs", NOTICE_STUB);
  stub("loops/check-times.mjs", NODE_STUB("loops/check-times.mjs"));
  // A module that warns as it loads (config.mjs, which the setup imports).
  if (warn)
    stub(
      "loops/config.mjs",
      `${readFileSync(join(repo, "loops/config.mjs"), "utf8")}\nconsole.warn("config: a warning as it loads");\n`,
    );
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  for (const d of ["home", "outside", "stubs"]) mkdirSync(join(root, d));
  return { root, repo, home: join(root, "home"), outside: join(root, "outside"), stubs: join(root, "stubs") };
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
 * `node loops/cli.ts ARGS…` in F's repo (opts.cwd), with opts.env over envFor (an undefined
 * value unsets it) and opts.nodeArgs before the file: code, signal, pid, stdout, stderr.
 */
function run(f, /** @type {string[]} */ args, { env = {}, cwd = f.repo, nodeArgs = [], via = [] } = {}) {
  const e = { ...envFor(f), ...env };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete e[k];
  const [cmd, ...pre] = [...via, process.execPath];
  const r = runGroup(cmd, [...pre, ...nodeArgs, join(f.repo, "loops", "cli.ts"), ...args], {
    cwd,
    env: e,
    encoding: "utf8",
    limit: 30,
  });
  return { status: r.status, signal: r.signal, pid: r.pid, out: String(r.stdout), err: String(r.stderr) };
}

/** RUNS (argument lists) GROUP at once in F's repo: each one's code and stdout, the root written <root>. */
function runAll(f, /** @type {string[][]} */ runs) {
  const outs = join(f.root, "outs");
  mkdirSync(outs, { recursive: true });
  const quote = (/** @type {string} */ a) => `'${a.replaceAll("'", "'\\''")}'`;
  const cli = [process.execPath, join(f.repo, "loops", "cli.ts")];
  const results = [];
  for (let i = 0; i < runs.length; i += GROUP) {
    const group = runs.slice(i, i + GROUP);
    const lines = group.map((args, j) => {
      const to = quote(join(outs, String(i + j)));
      return `(${[...cli, ...args].map(quote).join(" ")} >${to}.out 2>${to}.err </dev/null; echo $? >${to}.rc) &`;
    });
    const r = runGroup("bash", ["--norc", "--noprofile", "-c", `${lines.join("\n")}\nwait`], {
      cwd: f.repo,
      encoding: "utf8",
      env: envFor(f),
      limit: 60,
    });
    if (r.status !== 0) throw new Error(`the group from ${i} failed: ${r.stderr}`);
    const at = (/** @type {string} */ file) =>
      readFileSync(join(outs, file), "utf8").replaceAll(f.root, "<root>");
    group.forEach((_, j) =>
      results.push({ status: Number(at(`${i + j}.rc`)), out: at(`${i + j}.out`), err: at(`${i + j}.err`) }),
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

/** F's stub log as lines ([] when nothing wrote it). */
const logOf = (/** @type {string} */ log) =>
  existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];

describe("the front door's pass starts", () => {
  it("every pass entry, under each spelling, with and without a route handed in, starts as its route says", () => {
    const f = fixture();
    /** @type {{ want: string, args: string[] }[]} */
    const runs = [];
    for (const r of PASS)
      for (const word of [r.name, ...r.spellings]) {
        const want = startLines(r, word, ARGS);
        runs.push({ want, args: [word, ...ARGS] });
        runs.push({ want, args: ["--route", recordOf(r), word, ...ARGS] });
      }
    const results = runAll(
      f,
      runs.map((r) => r.args),
    );
    runs.forEach((run, i) => {
      const want = run.want;
      expect(results[i].status, `${run.args.join(" ")}: ${results[i].err}`).toBe(0);
      expect(results[i].out, run.args.join(" ")).toBe(want);
    });
  }, 120_000);

  it("replaces its own process: the command has the front door's process id and no RISA_FRONT_PID", () => {
    const f = fixture();
    const log = join(f.root, "stub.log");
    for (const word of ["doc", "stack"]) {
      const r = run(f, [word, "x"], { env: { STUB_LOG: log } });
      expect(r.status, r.err).toBe(0);
      expect(r.out).not.toContain("RISA_FRONT_PID");
      expect(logOf(log)).toContain(`ran ${word === "doc" ? "loops/doc.mjs" : "loops/stack.sh"} ${r.pid}`);
    }
  });

  it("hands the command blocking pipes after the notice board and a config warning wrote", () => {
    const f = fixture({ warn: true });
    const log = join(f.root, "stub.log");
    const r = run(f, ["ready", "x"], { env: { STUB_LOG: log } });
    expect(r.status, r.err).toBe(0);
    expect(r.out).toMatch(/^file loops\/ready\.sh\narg x\n/);
    expect(r.err).toContain("notice: a line from the board\n");
    expect(r.err).toContain("config: a warning as it loads\n");
    expect(logOf(log).filter((l) => l.startsWith("fd "))).toEqual([
      "fd 0 blocking",
      "fd 1 blocking",
      "fd 2 blocking",
    ]);
  });

  it("starts the node of the project's .nvmrc and the bash on PATH, never its own Node", () => {
    const f = fixture();
    const log = join(f.root, "stub.log");
    const nvmBin = join(f.home, "nvm/versions/node/v23.1.0/bin");
    mkdirSync(nvmBin, { recursive: true });
    writeFileSync(join(nvmBin, "node"), `#!/bin/sh\necho "nvm-node $*" >>"$STUB_LOG"\n`, { mode: 0o755 });
    writeFileSync(
      join(f.stubs, "bash"),
      `#!/bin/sh\necho "stub-bash $*" >>"$STUB_LOG"\nexec /bin/bash "$@"\n`,
      {
        mode: 0o755,
      },
    );
    const sub = join(f.repo, "sub");
    mkdirSync(sub);
    writeFileSync(join(sub, ".nvmrc"), "23\n");
    const doc = run(f, ["doc", "x"], { cwd: sub, env: { STUB_LOG: log } });
    expect(doc.status, doc.err).toBe(0);
    expect(logOf(log)).toContain(`nvm-node ${f.repo}/loops/doc.mjs x`);
    const env = { STUB_LOG: log, PATH: `${f.stubs}:${envFor(f).PATH}` };
    const hotfix = run(f, ["hotfix", "x"], { env });
    expect(hotfix.status, hotfix.err).toBe(0);
    expect(logOf(log)).toContain(`stub-bash ${f.repo}/loops/prd.sh hotfix x`);
  });
});

describe("the front door's bash starts", () => {
  it("starts prd.sh with the arguments and environment as received, and RISA_FRONT_PID its own id", () => {
    const f = fixture();
    const args = ["hotfix", "a b", "--by=beta", ""];
    for (const [cwd, extra] of [
      [f.repo, { RISA_SESSION: "s1" }],
      [f.outside, { RISA_MAIN: f.repo }],
    ]) {
      const r = run(f, args, { cwd, env: extra });
      expect(r.status, r.err).toBe(0);
      const vars = { ...extra, RISA_MACHINE_CONFIG: "", RISA_NO_PIN: "1", RISA_FRONT_PID: String(r.pid) };
      const want = [
        "file loops/prd.sh",
        ...args.map((a) => `arg ${a}`),
        ...Object.keys(vars)
          .sort()
          .map((k) => `env ${k}=${vars[k]}`),
        `path ${envFor(f).PATH}`,
      ];
      expect(r.out, cwd).toBe(`${want.join("\n")}\n`);
    }
  });

  it("a bash start and a self-run script start get the broken-pipe signal back at its default", () => {
    const f = fixture();
    const log = join(f.root, "stub.log");
    for (const word of ["hotfix", "stack"]) expect(run(f, [word], { env: { STUB_LOG: log } }).status).toBe(0);
    expect(logOf(log).filter((l) => l.startsWith("pipe "))).toEqual(["pipe 141", "pipe 141"]);
  });
});

describe("the front door's steps before a start", () => {
  it("an unknown command and a front command: one line, exit 1", () => {
    const f = fixture();
    const unknown = run(f, ["bogus", "x"]);
    expect(unknown).toMatchObject({ status: 1, out: "", err: `${unknownLine("bogus")}\n` });
    const front = run(f, ["job", "list"]);
    expect(front).toMatchObject({ status: 1, out: "", err: "risa: job runs through bin/risa (risa job)\n" });
  });

  it("the flag check: an unknown flag refuses with the command's lines; each allowed flag starts it", () => {
    const f = fixture();
    const log = join(f.root, "stub.log");
    const r = run(f, ["plan", "--bogus"], { env: { STUB_LOG: log } });
    expect(r).toMatchObject({
      status: 1,
      out: "",
      err: `plan: unknown flag --bogus\n${commandUsage(NAMES, "plan")}`,
    });
    expect(logOf(log)).toEqual([]);
    for (const args of [
      ["plan", "t", "--open"],
      ["plan", "t", "--model", "x"],
      ["plan", "t", "--model=x"],
      ["hotfix", "--by", "x"],
      ["hotfix", "--item", "x"],
      ["slice", "t", "--restart"],
      ["slice", "t", "--continue"],
      ["start", "t", "--by-user"],
    ]) {
      const ok = run(f, args);
      // slice and start are being converted: only that the flag check let them through.
      if (args[0] === "slice" || args[0] === "start") {
        expect(ok.err, args.join(" ")).not.toContain("unknown flag");
        continue;
      }
      expect(ok.status, `${args.join(" ")}: ${ok.err}`).toBe(0);
      expect(ok.out).toMatch(/^file loops\/prd\.sh\n/);
    }
  });

  it("<command> --help: a lines entry prints its lines and starts nothing; a self entry is started with it", () => {
    const f = fixture();
    for (const args of [
      ["land", "--help"],
      ["check", "-h"],
      ["ls", "--help"],
    ]) {
      const r = run(f, args);
      expect(r).toMatchObject({ status: 0, out: commandUsage(NAMES, args[0]) });
      expect(r.out).not.toMatch(/^file /m);
    }
    const doc = run(f, ["doc", "--help"]);
    expect(doc.status, doc.err).toBe(0);
    expect(doc.out).toMatch(/^file loops\/doc\.mjs\narg --help\n/);
  });

  it("a shell whose folder is gone: a command not marked gone refuses, one marked gone runs", () => {
    const f = fixture();
    const gone = join(f.root, "gone-away");
    const stack = run(f, ["stack", "x"], { env: { RISA_GONE_CWD: gone } });
    expect(stack).toMatchObject({
      status: 1,
      out: "",
      err: `stack: this shell's folder ${gone} is gone (its worktree was removed): run it from the main checkout (cd ${f.repo})\n`,
    });
    const doc = run(f, ["doc", "x"], { env: { RISA_GONE_CWD: gone } });
    expect(doc.status, doc.err).toBe(0);
    expect(doc.out).toContain(`env RISA_GONE_CWD=${gone}\n`);
  });

  it("the notice board: before ready and check, not before check --times; a failing board fails nothing", () => {
    const f = fixture();
    const log = join(f.root, "stub.log");
    const ready = run(f, ["ready", "x"], { env: { STUB_LOG: log } });
    expect(ready.status, ready.err).toBe(0);
    expect(ready.err).toBe("notice: a line from the board\n");
    expect(logOf(log)[0]).toMatch(/^notice gate --self/);
    expect(logOf(log)[1]).toMatch(/^ran loops\/ready\.sh /);
    rmSync(log);
    const times = { STUB_LOG: log, RISA_CHECK_LOG: join(f.root, "none.log") };
    expect(run(f, ["check", "--times"], { env: times }).status).toBe(0);
    expect(logOf(log).filter((l) => l.startsWith("notice "))).toEqual([]);
    expect(run(f, ["check"], { env: { STUB_LOG: log } }).err).toContain("notice: a line from the board\n");
    const broken = run(f, ["ready", "x"], { env: { NOTICE_FAIL: "1" } });
    expect(broken.status, broken.err).toBe(0);
    expect(broken.out).toMatch(/^file loops\/ready\.sh\n/);
  });

  it("a config that doesn't load: lib.sh's line, exit 1; a machine config that doesn't: its line, exit 2", () => {
    const f = fixture();
    const config = run(f, ["doc", "x"], { env: { RISA_CONFIG: join(f.root, "none.json") } });
    expect(config.status).toBe(1);
    expect(config.out).toBe("");
    expect(config.err.trimEnd().split("\n").at(-1)).toBe("lib.sh: the project config didn't load");
    const machine = join(f.root, "machine.json");
    writeFileSync(machine, "{ not json\n");
    const m = run(f, ["doc", "x"], { env: { RISA_MACHINE_CONFIG: machine } });
    expect(m.status).toBe(2);
    expect(m.out).toBe("");
    expect(m.err).toMatch(/^machine config: /);
  });

  it("a start that can't happen: one line and bash's code, never Node's abort", () => {
    const f = fixture();
    rmSync(join(f.repo, "loops/doc.mjs"));
    chmodSync(join(f.repo, "loops/stack.sh"), 0o644);
    const nobash = join(f.root, "nobash");
    mkdirSync(nobash);
    symlinkSync(process.execPath, join(nobash, "node"));
    symlinkSync(onPath("git"), join(nobash, "git"));
    const doc = run(f, ["doc", "x"]);
    expect(doc).toMatchObject({
      status: 127,
      signal: null,
      out: "",
      err: `risa: ${f.repo}/loops/doc.mjs: No such file or directory\n`,
    });
    const stack = run(f, ["stack", "x"]);
    expect(stack).toMatchObject({
      status: 126,
      signal: null,
      out: "",
      err: `risa: ${f.repo}/loops/stack.sh: Permission denied\n`,
    });
    const bashless = run(f, ["hotfix"], { via: ["/usr/bin/env", `PATH=${nobash}`] });
    expect(bashless).toMatchObject({
      status: 127,
      signal: null,
      out: "",
      err: "risa: bash: command not found\n",
    });
  });

  it("a Node with no process.execve runs nothing: exit 1, no output, no notice, no start", () => {
    const f = fixture();
    const log = join(f.root, "stub.log");
    const preload = join(f.root, "no-execve.mjs");
    writeFileSync(preload, "delete process.execve;\n");
    const r = run(f, ["ready", "x"], { env: { STUB_LOG: log }, nodeArgs: ["--import", preload] });
    expect(r).toMatchObject({ status: 1, out: "", err: "" });
    expect(logOf(log)).toEqual([]);
  });
});
