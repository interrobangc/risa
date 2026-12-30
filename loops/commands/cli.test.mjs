// The front door (loops/commands/cli.ts, ddd-command-router-1-2 slice 4), run by itself: a temp git
// repo with the sample project's config and the loops/ files the front door reaches
// (copyLoops), every pass entry's file and the notice board stubs that print their
// path, arguments and RISA_* variables, and (with STUB_LOG set) log their process id, the
// blocking flag of descriptors 0 to 2 and the exit status of `yes | head -1`. Every pass
// entry must start as its route (loops/commands/routes.ts) says, replacing
// the front door's process.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { createNotice } from "../attention/door.ts";
import { parseRecord, recordOf, unknownLine } from "./route.ts";
import { routes } from "./routes.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { startLines } from "../test-support/start-lines.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { copyFixture, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { commandUsage } from "./usage.ts";
import { lineWith } from "../test-support/line-with.ts";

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

const NODE_STUB = (/** @type {string} */ rel) => `import { appendFileSync } from "node:fs";
const out = [${JSON.stringify(`file ${rel}`)}];
for (const a of process.argv.slice(2)) out.push(\`arg \${a}\`);
for (const k of Object.keys(process.env).filter((k) => k.startsWith("RISA_")).sort())
  out.push(\`env \${k}=\${process.env[k]}\`);
if (process.env.STUB_LOG) appendFileSync(process.env.STUB_LOG, \`ran ${rel} \${process.pid}\\n\`);
process.stdout.write(\`\${out.join("\\n")}\\n\`);
`;

/** The notice board's gate, stubbed: logs its session, gives one line (NOTICE_FAIL: throws instead). */
const NOTICE_STUB = `import { appendFileSync } from "node:fs";
export function gateText({ self }) {
  if (process.env.STUB_LOG) appendFileSync(process.env.STUB_LOG, \`notice gate --self \${self} \${process.pid}\\n\`);
  if (process.env.NOTICE_FAIL) throw new Error("the board broke");
  return "notice: a line from the board\\n";
}
export const statusText = () => "";
`;

/** git in a process group of its own (runGroup); throws on a non-zero exit, as execFileSync did. */
const gitRun = (/** @type {string[]} */ a) => {
  const r = runGroup("git", a, { encoding: "utf8", limit: 60 });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.status ?? r.signal}\n${r.stderr}`);
  return String(r.stdout);
};
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) => gitRun(["-C", cwd, ...a]);

/** The temp root the cases copy: `repo` (the fixture repo, with the real notice board), `home`, `outside` (no repo), `stubs` (an empty bin folder). */
function build() {
  const root = realpathSync(tempDir("cli-base-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  gitRun(["init", "-q", "-b", NAMES.trunk, repo]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(repo, "config", k, v);
  copyLoops(repo, { roots: ["loops/commands/cli.ts"], extra: ["commands/cli.ts"] });
  writeFileSync(join(repo, "risa.json"), readFileSync(SAMPLE_CONFIG, "utf8"));
  writeFileSync(join(repo, ".gitignore"), ".loops/\n");
  const stub = (/** @type {string} */ rel, /** @type {string} */ text) => {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), text, { mode: 0o755 });
  };
  for (const r of PASS) stub(r.file, r.runner === "script" ? SHELL_STUB(r.file) : NODE_STUB(r.file));
  stub("loops/testing/check-times.ts", NODE_STUB("loops/testing/check-times.ts"));
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  for (const d of ["home", "outside", "stubs"]) mkdirSync(join(root, d));
  return root;
}

/** @type {string | undefined} build's root, made once */
let built;

/** A case's copy of it, the notice board a stub unless BOARD; WARN: config.ts warns as it loads. */
function fixture({ warn = false, board = false } = {}) {
  built ??= build();
  const root = copyFixture(built, "cli-", ["repo"]);
  const repo = join(root, "repo");
  if (!board) writeFileSync(join(repo, "loops/attention/notice-gate.ts"), NOTICE_STUB);
  // A module that warns as it loads (config.ts, which the setup imports).
  if (warn)
    writeFileSync(
      join(repo, "loops/config/config.ts"),
      `${readFileSync(join(repo, "loops/config/config.ts"), "utf8")}\nconsole.warn("config: a warning as it loads");\n`,
    );
  return { root, repo, home: join(root, "home"), outside: join(root, "outside"), stubs: join(root, "stubs") };
}

const compileCache = useCompileCache();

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
    ...compileCache(dirname(f.home)),
    RISA_MACHINE_CONFIG: "",
    RISA_NO_PIN: "1",
  };
}

/**
 * `node loops/commands/cli.ts ARGS…` in F's repo (opts.cwd), with opts.env over envFor (an undefined
 * value unsets it) and opts.nodeArgs before the file: code, signal, pid, stdout, stderr.
 */
function run(f, /** @type {string[]} */ args, { env = {}, cwd = f.repo, nodeArgs = [], via = [] } = {}) {
  const e = { ...envFor(f), ...env };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete e[k];
  const [cmd, ...pre] = [...via, process.execPath];
  const r = runGroup(cmd, [...pre, ...nodeArgs, join(f.repo, "loops", "commands", "cli.ts"), ...args], {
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
  const cli = [process.execPath, join(f.repo, "loops", "commands", "cli.ts")];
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

/** F's stub log as lines ([] when nothing wrote it). */
const logOf = (/** @type {string} */ log) =>
  existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];

describe("the front door's pass starts", () => {
  it(
    "every pass entry, under each spelling, starts as its route says; one of each shape with its route handed in, too",
    () => {
      const f = fixture();
      /** @type {{ want: string, args: string[] }[]} */
      const runs = [];
      // A route handed in is read back whole, so one start of each shape shows it is used.
      const shapes = new Set();
      for (const r of PASS) {
        expect(parseRecord(recordOf(r)), r.name).toEqual(r);
        const shape = JSON.stringify([r.runner, r.passWord, r.main, r.words.length, r.defaults.length]);
        if (!shapes.has(shape))
          runs.push({ want: startLines(r, r.name, ARGS), args: ["--route", recordOf(r), r.name, ...ARGS] });
        shapes.add(shape);
        for (const word of [r.name, ...r.spellings]) {
          const want = startLines(r, word, ARGS);
          runs.push({ want, args: [word, ...ARGS] });
        }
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
    },
    scaledWait(120_000),
  );

  it("replaces its own process: the command has the front door's process id", () => {
    const f = fixture();
    const log = join(f.root, "stub.log");
    for (const word of ["doc", "stack"]) {
      const r = run(f, [word, "x"], { env: { STUB_LOG: log } });
      expect(r.status, r.err).toBe(0);
      expect(logOf(log)).toContain(
        `ran ${word === "doc" ? "loops/roles/doc.ts" : "loops/commands/stack.sh"} ${r.pid}`,
      );
    }
  });

  it("hands the command blocking pipes after the notice board and a config warning wrote", () => {
    const f = fixture({ warn: true });
    const log = join(f.root, "stub.log");
    const r = run(f, ["ready", "x"], { env: { STUB_LOG: log } });
    expect(r.status, r.err).toBe(0);
    expect(r.out).toMatch(/^file loops\/landing\/ready\.sh\narg x\n/);
    expect(r.err).toContain("notice: a line from the board\n");
    expect(r.err).toContain("config: a warning as it loads\n");
    expect(logOf(log).filter((l) => l.startsWith("fd "))).toEqual([
      "fd 0 blocking",
      "fd 1 blocking",
      "fd 2 blocking",
    ]);
  });

  it("starts the node of the project's .nvmrc, never its own Node", () => {
    const f = fixture();
    const log = join(f.root, "stub.log");
    const nvmBin = join(f.home, "nvm/versions/node/v23.1.0/bin");
    mkdirSync(nvmBin, { recursive: true });
    writeFileSync(join(nvmBin, "node"), `#!/bin/sh\necho "nvm-node $*" >>"$STUB_LOG"\n`, { mode: 0o755 });
    const sub = join(f.repo, "sub");
    mkdirSync(sub);
    writeFileSync(join(sub, ".nvmrc"), "23\n");
    const doc = run(f, ["doc", "x"], { cwd: sub, env: { STUB_LOG: log } });
    expect(doc.status, doc.err).toBe(0);
    expect(logOf(log)).toContain(`nvm-node ${f.repo}/loops/roles/doc.ts x`);
  });
});

describe("the front door's self-run script start", () => {
  it("a self-run script start gets the broken-pipe signal back at its default", () => {
    const f = fixture();
    const log = join(f.root, "stub.log");
    expect(run(f, ["stack"], { env: { STUB_LOG: log } }).status).toBe(0);
    expect(logOf(log).filter((l) => l.startsWith("pipe "))).toEqual(["pipe 141"]);
  });
});

describe("the front door's steps before a start", () => {
  it("an unknown command and a front command: one line, exit 1", () => {
    const f = fixture();
    const unknown = run(f, ["bogus", "x"]);
    expect(unknown).toMatchObject({ status: 1, out: "", err: `${unknownLine("bogus")}\n` });
    const front = run(f, ["job", "list"]);
    expect(front).toMatchObject({
      status: 1,
      out: "",
      err: expect.stringMatching(/^risa: (?=.*bin\/risa)(?=.*risa job\b)/),
    });
  });

  it("the flag check: an unknown flag refuses with the command's lines; each allowed flag starts it", () => {
    const f = fixture();
    const log = join(f.root, "stub.log");
    const r = run(f, ["plan", "--bogus"], { env: { STUB_LOG: log } });
    expect(r).toMatchObject({
      status: 1,
      out: "",
      err: expect.stringContaining(`--bogus\n${commandUsage(NAMES, "plan")}`),
    });
    expect(logOf(log)).toEqual([]);
    // slice, start and hotfix are ts entries: stood in for by one that prints what it was called with (RISA-5758).
    writeFileSync(
      join(f.repo, "loops/commands/commands.ts"),
      `const say = (own: string) => (word: string, args: string[]) => (console.log(JSON.stringify([own, word, ...args])), 0);
export const commands = new Map(["plan", "slice", "start", "hotfix"].map((w) => [w, say(w)]));
`,
    );
    for (const args of [
      ["slice", "t", "--restart"],
      ["slice", "t", "--continue"],
      ["start", "t", "--by-user"],
      ["hotfix", "h-1", "--open", "--follows", "t", "the fix"],
      ["hotfix", "h-1", "--follows=t"],
      ["hotfix", "h-1", "--by", "--odd", "--item=R-1", "--now", "--interactive", "--model", "opus"],
    ])
      expect(run(f, args), args.join(" ")).toMatchObject({
        ...{ status: 0, out: `${JSON.stringify([args[0], ...args])}\n` },
      });
    for (const bad of ["--open=yes", "--bogus", "--modelx=opus"])
      expect(run(f, ["hotfix", "h-1", bad])).toMatchObject({
        ...{ status: 1, out: "", err: expect.stringMatching(new RegExp(`hotfix: .*${bad}\n`)) },
      });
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
    expect(doc.out).toMatch(/^file loops\/roles\/doc\.ts\narg --help\n/);
  });

  it("a shell whose folder is gone: a command not marked gone refuses, one marked gone runs", () => {
    const f = fixture();
    const gone = join(f.root, "gone-away");
    const stack = run(f, ["stack", "x"], { env: { RISA_GONE_CWD: gone } });
    expect(stack).toMatchObject({
      status: 1,
      out: "",
      err: expect.stringContaining(gone),
    });
    expect(stack.err).toContain(`cd ${f.repo}`);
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
    // The gate ran in the command's own process: no Node of its own (RISA-4482).
    expect(logOf(log)[0]).toMatch(new RegExp(`^notice gate --self .* ${ready.pid}$`));
    expect(logOf(log)[1]).toMatch(/^ran loops\/landing\/ready\.sh /);
    rmSync(log);
    const times = { STUB_LOG: log, RISA_CHECK_LOG: join(f.root, "none.log") };
    expect(run(f, ["check", "--times"], { env: times }).status).toBe(0);
    expect(logOf(log).filter((l) => l.startsWith("notice "))).toEqual([]);
    expect(run(f, ["check"], { env: { STUB_LOG: log } }).err).toContain("notice: a line from the board\n");
    const broken = run(f, ["ready", "x"], { env: { NOTICE_FAIL: "1" } });
    expect(broken.status, broken.err).toBe(0);
    expect(broken.out).toMatch(/^file loops\/landing\/ready\.sh\n/);
  });

  it("the real board: nothing of it before land --queue, which still prints; land <topic> shows it (RISA-2148)", () => {
    const f = fixture({ board: true });
    const dir = join(f.root, "notices");
    mkdirSync(dir);
    const env = { RISA_NOTICES_DIR: dir, RISA_HUB_URL: "" };
    const { id } = createNotice(dir, { text: "landing y soon", session: "prd-y", topic: "y" });
    const queue = run(f, ["land", "--queue"], { env });
    expect(queue.status, queue.err).toBe(0);
    expect(queue.err).not.toContain(id);
    expect(queue.out).toMatch(/^file loops\/landing\/land\.sh\narg --queue\n/);
    const land = run(f, ["land", "x"], { env });
    expect(land.status, land.err).toBe(0);
    expect(land.err).toContain(`notice ${id} `);
    expect(land.out).toMatch(/^file loops\/landing\/land\.sh\narg x\n/);
  });

  it("a config that doesn't load: lib.sh's line, exit 1; a machine config that doesn't: its line, exit 2", () => {
    const f = fixture();
    const config = run(f, ["doc", "x"], { env: { RISA_CONFIG: join(f.root, "none.json") } });
    expect(config.status).toBe(1);
    expect(config.out).toBe("");
    expect(config.err.trimEnd().split("\n").at(-1)).toMatch(/^lib\.sh: .*config/);
    const machine = join(f.root, "machine.json");
    writeFileSync(machine, "{ not json\n");
    const m = run(f, ["doc", "x"], { env: { RISA_MACHINE_CONFIG: machine } });
    expect(m.status).toBe(2);
    expect(m.out).toBe("");
    expect(m.err).toMatch(/^machine config: /);
  });

  it("a start that can't happen: one line and the shell's code, never Node's abort", () => {
    const f = fixture();
    rmSync(join(f.repo, "loops/roles/doc.ts"));
    chmodSync(join(f.repo, "loops/commands/stack.sh"), 0o644);
    const doc = run(f, ["doc", "x"]);
    expect(doc).toMatchObject({
      status: 127,
      signal: null,
      out: "",
      err: lineWith(/^risa: /, `${f.repo}/loops/roles/doc.ts`, "No such file"),
    });
    const stack = run(f, ["stack", "x"]);
    expect(stack).toMatchObject({
      status: 126,
      signal: null,
      out: "",
      err: lineWith(/^risa: /, `${f.repo}/loops/commands/stack.sh`, "Permission denied"),
    });
    for (const r of [doc, stack]) expect(r.err).toMatch(/^.*\n$/);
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
