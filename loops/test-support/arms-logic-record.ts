// arms-logic-record.ts: the harness of commands/arms-logic*.test.mjs (what start, status-watch, tier
// and test-db start; ddd-command-router-1-3 slice 2, RISA-1985). Each case has its own temp project, a copy of the one built for its config (a git repo
// with the sample config, a copy of loops/ and bin/risa, a topic's worktree .loops/t on its
// branch) in which every program the arms start or read is a stub: the design gate
// (commands/skeptic-front.ts), the worktree script (commands/new.sh), the status script (ls.sh), the plan checker
// (check-plan.mjs), the backlog (loops/commands/backlog-front.ts) and the config's testDb hook
// (tools/test-db.sh). A stub prints its path, its arguments, its folder, each RISA_* variable and
// TRUNK, whether CDPATH is set and the folder put first on PATH; one whose output the command
// reads keeps that output in the shape the command parses and writes those lines to a log. Each
// case runs through the front door, `node loops/commands/cli.ts`, and those its file names (what bin/risa's
// own lines could change) through bin/risa too, which must give the same, and
// checks what it did, as data (./arms-record.ts's startsIn): the exit code, the programs started and
// the helpers run (each its file, folder, arguments and the variables the case is about), the
// Node put first on PATH, the hook's own lines (its stdin) and the session command printed. Temp
// paths read <root>, a commit <sha>. No output is compared as text.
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
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { launches, startsIn, type Seen, type Start } from "./arms-record.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { feedStdin } from "./run-async.ts";
import { poolCores, scaledWait } from "./test-limits.mjs";
import { useCompileCache } from "./compile-cache.ts";
import { copyLoops } from "./test-loops-files.mjs";
import { copyFixture, spawnGroup, tempDir } from "./test-temp.mjs";

const BIN_RISA = fileURLToPath(new URL("../../bin/risa", import.meta.url));
const SAMPLE = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
const POOL = Math.max(2, Math.min(poolCores(), 12));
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

/** The worktree script: what it was given, on stdout; exit STUB_NEW_EXIT. It makes nothing. */
const NEW_STUB = `#!/usr/bin/env bash
${SHELL_LINES}
stub_lines "$@"
exit "\${STUB_NEW_EXIT:-0}"
`;

/**
 * A poll that waits, in Node: its pid named by a rename, its last act, so a signal sent once the file
 * is there ends it at once (a bash waiting for a child could let a SIGINT pass).
 */
const WAITING = `const fs = require("node:fs"); const file = process.argv[1];
fs.writeFileSync(file + ".new", String(process.pid)); fs.renameSync(file + ".new", file);
setTimeout(() => {}, 30000);`;

/**
 * The status script: what it was given, on stdout; STUB_STATUS=fail adds a line on stderr and
 * exits 1. Past STUB_STATUS_MAX calls it waits, its pid in STUB_LOG.status-pid, so no frame after
 * the last the test reads.
 */
const LS_STUB = `#!/usr/bin/env bash
${SHELL_LINES}
count=$STUB_LOG.status-count
n=$(( $(cat "$count" 2>/dev/null || echo 0) + 1 ))
echo "$n" >"$count"
if (( n > \${STUB_STATUS_MAX:-1} )); then exec ${JSON.stringify(NODE)} -e '${WAITING}' "$STUB_LOG.status-pid"; fi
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
const NODE_STUB = (body: string) => `import { appendFileSync } from "node:fs";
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
// \`prd show\`: a planned row with STUB_FLAGS' flags for its topic.
if (process.argv[2] === "prd" && process.argv[3] !== "list") {
  if (process.argv[3] === "show") {
    const flags = JSON.parse(env.STUB_FLAGS ?? "{}")[process.argv[4]] ?? [];
    console.log(JSON.stringify({ topic: process.argv[4], flags, state: "planned" }));
  }
  process.exit(0);
}
const rows = mode === "standing"
  ? [{ topic: "t", flags: ["standing"] }, { topic: "u", flags: [] }]
  : [{ topic: "t", flags: [] }, { topic: "u", flags: ["standing"] }];
console.log(JSON.stringify(rows));
`);

/** The rows' flags: STUB_FLAGS, each topic's as JSON; one not in it has none. */
const FLAGS_STUB = `export const flagsOrNull = (topic) => JSON.parse(process.env.STUB_FLAGS ?? "{}")[topic] ?? [];\n`;

/** A Node in nvm's layout saying it is VERSION; OLD: it refuses a .ts file, as a Node before 22.6 does. */
const nvmNode = (version: string, old = false) => `#!/bin/bash
case \${1:-} in -v | --version) echo v${version}; exit 0 ;; esac
${old ? `for a in "$@"; do case $a in *.ts) echo "node v${version}: can't run $a" >&2; exit 9 ;; esac; done\n` : ""}exec ${JSON.stringify(NODE)} "$@"
`;

export const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" });

/** The tool in DIR: loops/ (the front door, lib.sh and what they run), bin/risa, the stubs. */
export function installTool(dir: string) {
  copyLoops(dir, {
    roots: [
      "loops/commands/cli.ts",
      "loops/commands/launch.ts",
      "loops/config/machine.ts",
      "loops/config/config.ts",
      "loops/config/host.ts",
    ],
    extra: ["shared/lib.sh", "backlog-config.sh"],
  });
  mkdirSync(join(dir, "bin"), { recursive: true });
  copyFileSync(BIN_RISA, join(dir, "bin/risa"));
  chmodSync(join(dir, "bin/risa"), 0o755);
  const stub = (rel: string, text: string) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text, { mode: 0o755 });
  };
  stub("loops/commands/skeptic-front.ts", GATE_STUB);
  stub("loops/commands/new.sh", NEW_STUB);
  stub("loops/commands/ls.sh", LS_STUB);
  stub("loops/check-plan.mjs", PLAN_STUB);
  stub("loops/commands/backlog-front.ts", ROWS_STUB);
  stub("loops/planning/planner-model.ts", FLAGS_STUB);
  silenceNotices(dir);
}

/** The notice board of the tool in DIR, which its front door runs: silenced, and no part of a block. */
export function silenceNotices(dir: string) {
  const file = join(dir, "loops/attention/notice-gate.ts");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, 'export const gateText = () => "";\nexport const statusText = gateText;\n');
}

/**
 * A project with CONFIG: ROOT/repo (main on the trunk, the tool, the config, the hook's script,
 * .loops/t on topic/t), ROOT/home (nvm with a v23.1.0 and an old v20.1.0), ROOT/outside (no
 * repo), ROOT/tmp. Returns ROOT.
 */
function buildProject(config: object): string {
  const root = realpathSync(tempDir("arms-logic-base-"));
  const repo = join(root, "repo");
  const home = join(root, "home");
  for (const d of [repo, home, join(root, "outside"), join(root, "tmp")]) mkdirSync(d);
  execFileSync("git", ["init", "-q", "-b", SAMPLE.branches.trunk, repo]);
  const ident: [string, string][] = [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ];
  for (const [k, v] of ident) git(repo, "config", k, v);
  installTool(repo);
  writeFileSync(join(repo, "risa.json"), `${JSON.stringify(config, null, 2)}\n`);
  mkdirSync(join(repo, "tools"));
  writeFileSync(join(repo, "tools/test-db.sh"), HOOK_STUB, { mode: 0o755 });
  writeFileSync(join(repo, ".gitignore"), ".loops/\n.nvmrc\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  git(repo, "worktree", "add", "-q", "-b", `${SAMPLE.branches.prefixes.prd}t`, join(repo, ".loops/t"));
  const nodes: [string, boolean][] = [
    ["23.1.0", false],
    ["20.1.0", true],
  ];
  for (const [v, old] of nodes) {
    const bin = join(home, `nvm/versions/node/v${v}/bin`);
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "node"), nvmNode(v, old), { mode: 0o755 });
  }
  return root;
}

/** The project built for each config, by its text: once a file. */
const built = new Map<string, string>();
/** A case's temp project: a copy of the one built for its config, opts.config over the sample's. */
export function project(opts: { config?: ((c: any) => void) | undefined } = {}) {
  const config = structuredClone(SAMPLE);
  opts.config?.(config);
  const key = JSON.stringify(config);
  const from = built.get(key) ?? buildProject(config);
  built.set(key, from);
  const root = copyFixture(from, "arms-logic-", ["repo"]);
  const repo = join(root, "repo");
  return { root, repo, home: join(root, "home"), tool: repo, wt: join(repo, ".loops/t") };
}

export type Project = ReturnType<typeof project>;

export interface Case {
  /** what the block shows */
  name: string;
  /** the command line after `risa` */
  args: string[];
  /** where it runs: main (default), wt, sub, outside, gone, or a path from the repo */
  at?: string;
  /** variables over the base */
  env?: (f: Project) => Record<string, string | undefined>;
  /** the project config's change */
  config?: (c: any) => void;
  /** more set-up after the project is made */
  setup?: (f: Project) => void;
  /** the tool folder (default: the repo's own) */
  tool?: (f: Project) => string;
  /** text on stdin (default: none) */
  stdin?: string;
  /** read FRAMES time lines, then signal the group; pollFirst: the waiting poll alone, then the group once the next poll waits */
  stop?: { signal: NodeJS.Signals; frames: number; pollFirst?: boolean };
  /** the stderr holds the bash's own file and line: only "not empty" is kept */
  stderrSet?: boolean;
}
/**
 * What a case does: its exit code; the programs it started (stdout) and the helpers it ran (the
 * log), each [file from the tool, folder from <root>, ...arguments], a trailing object the
 * variables it was given; the nvm Node put first on PATH (none: PATH as given); the hook's other
 * lines; the session command printed ([how, folder, name, model, prompt]); the tool installed.
 */
export interface Want {
  code: number;
  started?: any[][];
  logged?: any[][];
  first?: string;
  lines?: string[];
  /** how many frames status-watch drew */
  frames?: number;
  launch?: [string, string, string, string, string[]];
  installed?: boolean;
}
export type LogicCase = Case & { want: Want };

export const machine = (body: (f: Project) => unknown) => (f: Project) => {
  const file = join(f.root, "machine.json");
  const b = body(f);
  writeFileSync(file, typeof b === "string" ? b : `${JSON.stringify(b, null, 2)}\n`);
  return { RISA_MACHINE_CONFIG: file };
};
export const listed = machine((f) => ({ repos: [{ path: f.repo }] }));
export const nvmrc = (v: string) => (f: Project) => writeFileSync(join(f.repo, ".nvmrc"), `${v}\n`);

const compileCache = useCompileCache();

/** The same environment everywhere: no inherited RISA_*, a temp HOME and TMPDIR, no machine config. */
function baseEnv(f: Project): Record<string, string | undefined> {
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
    ...compileCache(f.root),
    NVM_DIR: join(f.home, "nvm"),
    RISA_MACHINE_CONFIG: "",
    RISA_NO_PIN: "1",
    RISA_MACHINE_PROBE: "off",
    STUB_HOOK_VAR: "set",
  };
}

/** The pid of the status stub that waits, once it isn't WAS. */
async function waitingPoll(log: string, was = 0): Promise<number> {
  const file = `${log}.status-pid`;
  const end = Date.now() + scaledWait(20_000);
  for (;;) {
    const pid = existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
    if (pid > 0 && pid !== was) return pid;
    if (Date.now() > end) throw new Error(`no poll waited${was ? ` after ${was}` : ""}: ${file}`);
    await new Promise((next) => setTimeout(next, 20));
  }
}

/** Where a case runs, from its `at`. */
function cwdOf(f: Project, at: string | undefined) {
  if (!at || at === "main") return f.repo;
  if (at === "wt") return f.wt;
  if (at === "sub") return join(f.repo, "sub");
  if (at === "outside") return join(f.root, "outside");
  if (at === "gone") return join(f.repo, "gone");
  return join(f.repo, at);
}

/** One door's run, as it came. */
export interface Ran {
  code: number | string;
  out: string;
  err: string;
  log: string;
}

/**
 * Runs C through one door (risa: TOOL/bin/risa; cli.ts: NODE TOOL/loops/commands/cli.ts) with LOG as
 * the stubs' log: code, stdout, stderr and the log's text.
 */
export function runDoor(f: Project, c: Case, door: string, log: string): Promise<Ran> {
  const tool = c.tool ? c.tool(f) : f.tool;
  const env: Record<string, string | undefined> = {
    ...baseEnv(f),
    ...(c.env ? c.env(f) : {}),
    STUB_LOG: log,
  };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  const start = door === "risa" ? [join(tool, "bin/risa")] : [NODE, join(tool, "loops/commands/cli.ts")];
  let cmd = start[0]!;
  let args = [...start.slice(1), ...c.args];
  let cwd = cwdOf(f, c.at);
  if (c.at === "sub") mkdirSync(cwd, { recursive: true });
  if (c.at === "gone") {
    mkdirSync(cwd, { recursive: true });
    args = ["-c", 'cd "$1" && rmdir "$1" && exec "${@:2}"', "_", cwd, cmd, ...args];
    cmd = "bash";
    cwd = f.repo;
  }
  return new Promise<Ran>((resolve, reject) => {
    const child = spawnGroup(cmd, args, {
      cwd,
      env: env as NodeJS.ProcessEnv,
      stdio: [c.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      limit: 40,
    });
    let out = "";
    let err = "";
    let sent = false;
    let stopped = false;
    child.stdout?.on("data", (d: unknown) => {
      out += d;
      if (c.stop && !sent && (out.match(/Ctrl-C to stop\n/g) ?? []).length >= c.stop.frames) {
        sent = true;
        const { signal, pollFirst } = c.stop;
        const stop = () => {
          process.kill(-(child.pid as number), signal);
          stopped = true;
        };
        if (!pollFirst) return void stop();
        waitingPoll(log)
          .then((poll) => {
            process.kill(poll, signal);
            return waitingPoll(log, poll);
          })
          .then(stop)
          .catch(reject);
      }
    });
    child.stderr?.on("data", (d: unknown) => {
      err += d;
    });
    if (c.stdin !== undefined) feedStdin(child, c.stdin, reject);
    child.on("error", reject);
    child.on("close", (code: number | null, signal: NodeJS.Signals | null) =>
      resolve({
        code:
          c.stop?.pollFirst && !stopped ? "ended before the group's signal" : (code ?? `signal ${signal}`),
        out,
        err,
        log: existsSync(log) ? readFileSync(log, "utf8") : "",
      }),
    );
  });
}

/** Temp paths, clock times and the running Node's version, as markers. */
function normal(f: Project, text: string) {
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
 */
function seenOf(f: Project, c: LogicCase, r: Ran): Seen {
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

/** Runs each case of GROUP through the front door, those named in BOTH through bin/risa too, POOL at once: the front door's runs, in order, and what differed. */
async function runAll(group: string, cases: LogicCase[], both: string[]) {
  const seen = new Array<Seen>(cases.length);
  const differ: string[] = [];
  let next = 0;
  const worker = async () => {
    while (next < cases.length) {
      const i = next++;
      const c = cases[i]!;
      const f = project({ config: c.config });
      c.setup?.(f);
      const viaFront = seenOf(f, c, await runDoor(f, c, "cli.ts", join(f.root, "front.log")));
      seen[i] = viaFront;
      if (both.includes(c.name)) {
        // Each start's lines, the time of a status frame aside, are the same through both doors.
        const a = JSON.stringify(seenOf(f, c, await runDoor(f, c, "risa", join(f.root, "risa.log"))));
        const b = JSON.stringify(viaFront);
        if (a !== b) differ.push(`${group}: ${c.name}\nbin/risa: ${a}\ncli.ts: ${b}`);
      }
      rmSync(f.root, { recursive: true, force: true });
    }
  };
  await Promise.all(Array.from({ length: POOL }, worker));
  return { seen, differ };
}

/** A start as a want names it: [file (from the tool), folder (from <root>), ...args (from <root>)]. */
const flat = (tool: string) => (s: Start) => [
  s.file.replace(tool, ""),
  ...[s.pwd, ...s.args].map((a) => a.replaceAll("<root>/", "")),
];

/** Checks one run SEEN of case C against its want. */
function check(c: LogicCase, seen: Seen) {
  const w = c.want;
  const at = `${c.name}: `;
  const tool = w.installed ? "<root>/home/.risa/releases/v9.9.9/" : "<root>/repo/";
  expect(seen.code, `${at}exit code (stderr: ${seen.err})`).toBe(w.code);
  /** A want's starts: their tuples without the variables, and the variables each was given. */
  const split = (starts: any[][] = []) => ({
    tuples: starts.map((s) => s.filter((x) => typeof x === "string")),
    envs: starts.map((s) => s.find((x) => typeof x === "object") ?? {}),
  });
  for (const [what, got, want] of [
    ["the programs started", seen.started, w.started],
    ["the helpers run", seen.logged, w.logged],
  ] as const) {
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
  if (w.frames !== undefined)
    expect(seen.lines.filter((l) => /Ctrl-C to stop$/.test(l)).length, `${at}the frames drawn`).toBe(
      w.frames,
    );
  if (w.lines) expect(seen.lines, `${at}the hook's lines`).toEqual(w.lines);
  if (w.launch) {
    const got = launches(seen).map((l) => [l.how, l.dir.replace("<root>/", ""), l.name, l.model, l.prompt]);
    expect(got, `${at}the session`).toEqual([w.launch]);
  }
}

/**
 * Runs the cases of one command, each as its want says: through the front door, and those named in
 * BOTH (one at least) through bin/risa too, the same through both.
 */
export async function runCases(group: string, cases: LogicCase[], both: [string, ...string[]]) {
  const names = cases.map((c) => c.name);
  expect(both.filter((name) => !names.includes(name))).toEqual([]);
  const { seen, differ } = await runAll(group, cases, both);
  expect(differ).toEqual([]);
  cases.forEach((c, i) => check(c, seen[i]!));
}
