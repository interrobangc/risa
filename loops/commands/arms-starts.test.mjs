// What the 12 starting commands start (ddd-command-router-1-3 slice 1): ask, asks, answer,
// skeptic, notice (and its spelling notices), watch, status-trim, anchors, metrics, wait, queue and
// slice, each run through the front door (`node loops/commands/cli.ts`), and through bin/risa too where its
// hand-off could differ (both: each command once, each place, the Node it picks, odd arguments), in a temp project holding
// a copy of loops/, every program the commands start replaced by a stub that prints its path, its
// arguments, its folder, every RISA_* variable and TRUNK, whether CDPATH is set and the folder put
// first on PATH. The two doors must print the same. Each case checks what it started against the
// rules the commands keep (want() below): the exit code, the program and its arguments, the folder
// it ran in, the project and folders it was told and the Node put first on PATH. No output is
// compared as text.
// Tests ./arms.ts and ./arms-checkout.ts through bin/risa and ./cli.ts.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { startsIn } from "../test-support/arms-record.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { poolCores, scaledWait } from "../test-support/test-limits.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const BIN_RISA = fileURLToPath(new URL("../../bin/risa", import.meta.url));
const NODE_STUBS = [
  "loops/cost/metrics.ts",
  "loops/planning/anchors.ts",
  "loops/commands/ask-front.ts",
  "loops/attention/notice.ts",
  "loops/commands/skeptic-front.ts",
  "loops/sessions/wait-any.ts",
  "loops/commands/watch-front.ts",
  "loops/commands/queue-front.ts",
  "loops/planning/status-trim.ts",
];
const SCRIPT_STUBS = ["loops/lease.sh", "loops/commands/new.sh"];
const RELEASE = ".risa/releases/v9.9.9";
const NVM_VERSION = "v23.1.0";
const POOL = poolCores();
const NODE = process.execPath;
/** The run's limit and the case's: some 550 node starts, so it grows with the machine's load (RISA-3884). */
const LIMIT_MS = scaledWait(170_000);

/** A Node stub at ABS: the record's lines on stdout. */
const NODE_STUB = (/** @type {string} */ abs) => `const a = process.argv.slice(2);
const out = [${JSON.stringify(`file ${abs}`)}];
for (const x of a) out.push(\`arg \${x}\`);
let cwd = "gone";
try {
  cwd = process.cwd();
} catch {}
out.push(\`pwd \${cwd}\`);
for (const k of Object.keys(process.env).filter((k) => k.startsWith("RISA_") || k === "TRUNK").sort())
  out.push(\`env \${k}=\${process.env[k]}\`);
out.push(\`cdpath \${process.env.CDPATH === undefined ? "unset" : "set"}\`);
const path = process.env.PATH ?? "", given = process.env.STUB_PATH ?? "";
out.push(path === given ? "path same" : path.endsWith(\`:\${given}\`) ? \`path first \${path.slice(0, -given.length - 1)}\` : \`path other \${path}\`);
process.stdout.write(\`\${out.join("\\n")}\\n\`);
`;

/** A script stub at ABS: the same lines, from bash. */
const SCRIPT_STUB = (/** @type {string} */ abs) => `#!/usr/bin/env bash
printf 'file %s\\n' '${abs}'
for a in "$@"; do printf 'arg %s\\n' "$a"; done
printf 'pwd %s\\n' "$(pwd)"
for k in $(compgen -e | grep -E '^(RISA_[A-Za-z0-9_]*|TRUNK)$' | LC_ALL=C sort); do printf 'env %s=%s\\n' "$k" "\${!k}"; done
if compgen -e | grep -qx CDPATH; then echo "cdpath set"; else echo "cdpath unset"; fi
if [[ $PATH == "$STUB_PATH" ]]; then echo "path same"
elif [[ $PATH == *":$STUB_PATH" ]]; then echo "path first \${PATH%":$STUB_PATH"}"
else echo "path other $PATH"; fi
exit 0
`;

const quote = (/** @type {string} */ a) => `'${a.replaceAll("'", "'\\''")}'`;
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) =>
  execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" });

/** Copies loops/ (the front door, the launch, the library) and bin/risa into TOP, and the stubs over them. */
function install(/** @type {string} */ top) {
  copyLoops(top, {
    roots: [
      "loops/commands/cli.ts",
      "loops/commands/launch.ts",
      "loops/commands/route.ts",
      "loops/config/host.ts",
      "loops/config/machine.ts",
      "loops/config/config.ts",
    ],
    extra: ["shared/lib.sh"],
  });
  mkdirSync(join(top, "bin"), { recursive: true });
  copyFileSync(BIN_RISA, join(top, "bin/risa"));
  for (const rel of NODE_STUBS) {
    mkdirSync(dirname(join(top, rel)), { recursive: true });
    // Planning's door imports anchors.ts: its stub speaks only when it is the file started.
    const imported = rel === "loops/planning/anchors.ts";
    const stub = NODE_STUB(join(top, rel));
    writeFileSync(
      join(top, rel),
      imported
        ? `export const anchorsRun = undefined;\nif (process.argv[1]?.endsWith("${rel}")) {\n${stub}}\n`
        : stub,
      { mode: 0o755 },
    );
  }
  for (const rel of SCRIPT_STUBS) writeFileSync(join(top, rel), SCRIPT_STUB(join(top, rel)), { mode: 0o755 });
}

/**
 * A temp project: `repo` (the sample config, patched by opts.config; opts.nvmrc as its .nvmrc), its
 * worktrees `.loops/plan-x` (draft/x), `.loops/x` (topic/x, with a `sub` folder) and `.loops/x-1`
 * (part/x/1), `home` (a stub nvm Node, and with opts.installed an installed copy under .risa/releases),
 * `outside` (no repo), `cdpath` (CDPATH's folder) and the machine files `listed`, `off`, `on`.
 * @param {{ config?: (c: any) => any, nvmrc?: string, installed?: boolean }} [opts]
 */
function fixture({ config = (c) => c, nvmrc, installed = false } = {}) {
  const root = realpathSync(testTempDir("arm-starts-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(repo, "config", k, v);
  install(repo);
  writeFileSync(
    join(repo, "risa.json"),
    JSON.stringify(config(JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8")))),
  );
  writeFileSync(join(repo, ".gitignore"), ".loops/\n");
  if (nvmrc) writeFileSync(join(repo, ".nvmrc"), `${nvmrc}\n`);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  git(repo, "worktree", "add", "-q", ".loops/plan-x", "-b", "draft/x");
  git(repo, "worktree", "add", "-q", ".loops/x", "-b", "topic/x");
  git(repo, "worktree", "add", "-q", ".loops/x-1", "-b", "part/x/1");
  mkdirSync(join(repo, ".loops/x/sub"));
  const home = join(root, "home");
  if (installed) install(join(home, RELEASE));
  const nvmBin = join(home, "nvm/versions/node", NVM_VERSION, "bin");
  mkdirSync(nvmBin, { recursive: true });
  writeFileSync(
    join(nvmBin, "node"),
    `#!/bin/bash\ncase \${1:-} in -v | --version) echo ${NVM_VERSION}; exit 0 ;; esac\nexec ${quote(process.execPath)} "$@"\n`,
    { mode: 0o755 },
  );
  for (const d of ["outside", "cdpath", "machine", "nvm-none"]) mkdirSync(join(root, d));
  const machine = (/** @type {string} */ name, /** @type {object} */ entry) => {
    writeFileSync(
      join(root, "machine", `${name}.json`),
      JSON.stringify({ repos: [{ path: repo, ...entry }] }),
    );
    return join(root, "machine", `${name}.json`);
  };
  return {
    root,
    repo,
    home,
    outside: join(root, "outside"),
    cdpath: join(root, "cdpath"),
    listed: machine("listed", {}),
    off: machine("off", { work: false }),
    on: machine("on", { work: true }),
  };
}

const compileCache = useCompileCache();

/** The environment every case starts from: no inherited RISA_*, a temp HOME, no machine config, CDPATH set, this Node first. */
function envFor(/** @type {ReturnType<typeof fixture>} */ f) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !k.startsWith("RISA_") && !["TRUNK", "CDPATH", "STUB_PATH", "NVM_DIR"].includes(k),
    ),
  );
  const path = `${dirname(process.execPath)}:${process.env.PATH}`;
  return {
    ...env,
    HOME: f.home,
    PATH: path,
    STUB_PATH: path,
    NVM_DIR: join(f.home, "nvm"),
    CDPATH: f.cdpath,
    ...compileCache(f.root),
    RISA_MACHINE_CONFIG: "",
    RISA_NO_PIN: "1",
  };
}

/**
 * The places a command runs from: a label, a folder (or `gone`: one removed after the shell
 * entered it), the environment it adds and whether the doors are the installed copy's.
 * @typedef {{ label: string, cwd: (f: ReturnType<typeof fixture>) => string, env?: (f: ReturnType<typeof fixture>) => Record<string, string>, installed?: boolean, gone?: boolean }} Place
 * @type {Record<string, Place>}
 */
const PLACES = {
  main: { label: "the main checkout", cwd: (f) => f.repo },
  plan: { label: "a .loops/plan-x worktree", cwd: (f) => join(f.repo, ".loops/plan-x") },
  topic: { label: "a topic's worktree (topic/x)", cwd: (f) => join(f.repo, ".loops/x") },
  slice: { label: "a slice's worktree (part/x/1)", cwd: (f) => join(f.repo, ".loops/x-1") },
  sub: { label: "a subfolder of a worktree", cwd: (f) => join(f.repo, ".loops/x/sub") },
  outside: {
    label: "a folder outside any repo, the machine config naming the project",
    cwd: (f) => f.outside,
    env: (f) => ({ RISA_MACHINE_CONFIG: f.listed }),
  },
  installed: {
    label: "an installed copy, the machine config naming the project",
    cwd: (f) => f.repo,
    env: (f) => ({ RISA_MACHINE_CONFIG: f.listed }),
    installed: true,
  },
  gone: {
    label: "a folder removed after the shell entered it",
    cwd: (f) => join(f.root, "gone"),
    gone: true,
  },
};

/**
 * One case: the fixture it runs in, the arguments, the place, what it adds to the environment
 * (each value's {root} the fixture's root), a note for the header, and whether bin/risa runs it too.
 * @typedef {{ both?: boolean, fx: string, args: string[], place: string, env?: Record<string, string>, note?: string }} Case
 */

/** @type {Case[]} */
const CASES = [];
/** @type {Map<string, Case>} */
const seen = new Map();
/** Adds C unless the same case is already there (two rules may name it). */
const add = (/** @type {Case} */ c) => {
  const key = JSON.stringify([c.fx, c.args, c.place, c.env ?? {}]);
  const same = seen.get(key);
  if (same) same.both ||= c.both;
  else CASES.push(c);
  if (!same) seen.set(key, c);
};

// Every command, in the main checkout; in a topic's worktree those that name where they were asked from, the
// other rules there below (RISA-6004: a rule is asked of one command, not of each that shares it).
const EVERY = [
  ["ask", "x"],
  ["asks", "x"],
  ["answer", "x"],
  ["skeptic", "record", "x"],
  ["skeptic", "show", "x"],
  ["notice", "x"],
  ["notices", "x"],
  ["watch", "x"],
  ["status-trim", "x"],
  ["anchors", "x"],
  ["metrics", "x"],
  ["wait", "x"],
  ["queue", "x"],
  ["slice", "x"],
];
for (const args of EVERY) add({ fx: "base", args, place: "main", both: true });
for (const args of [
  ["skeptic", "record", "x"],
  ["skeptic", "show", "x"],
  ["notice", "x"],
])
  add({ fx: "base", args, place: "topic" });

// One command per shared rule in every other place: ask (the worktree's session and topic), watch
// with no topic (the topic argument), metrics (a plain Node start), slice (a script start).
const RULES = [["ask", "x"], ["watch"], ["metrics", "x"], ["slice", "x"]];
for (const place of ["main", "plan", "topic", "slice", "sub", "outside", "installed"])
  // bin/risa hands every command on alike (EVERY, above): in each other place one is enough for it.
  for (const args of RULES) {
    // A worktree's own topic is ask's and watch's; from outside it, what is found is the project.
    if (["plan", "slice", "sub"].includes(place) && !["ask", "watch"].includes(args[0])) continue;
    if (["outside", "installed"].includes(place) && !["ask", "slice"].includes(args[0])) continue;
    add({ fx: "base", args, place, both: args[0] === "ask" });
  }
// The gone folder (one case: its folder is the fixture's), for the rule command the route table marks gone (ask).
add({ fx: "base", args: ["ask", "x"], place: "gone", both: true });

// Each folder variable preset, and preset empty.
for (const [name, args] of [
  ["RISA_ASKS_DIR", ["ask", "x"]],
  ["RISA_SKEPTIC_DIR", ["skeptic", "record", "x"]],
  ["RISA_SESSIONS_DIR", ["watch", "x"]],
  ["RISA_NOTICES_DIR", ["notice", "x"]],
  ["RISA_RUN_LOG", ["metrics", "x"]],
  ["RISA_CHECK_LOG", ["metrics", "x"]],
  ["RISA_BROWSER_FLAKES", ["metrics", "x"]],
])
  for (const value of ["{root}/preset", ""])
    add({ fx: "base", args, place: "main", env: { [name]: value }, note: `${name}=${value}` });

// Arguments holding a space and an empty string.
for (const cmd of ["ask", "wait", "metrics", "slice"])
  add({ fx: "base", args: [cmd, "a b", ""], place: "main", both: true });
add({ fx: "base", args: ["watch", "", "x"], place: "topic" });

// The topic argument: a flag first, and neither topic nor flag.
for (const cmd of ["watch", "status-trim", "anchors"]) {
  add({ fx: "base", args: [cmd, "--json"], place: "topic" });
  add({ fx: "base", args: [cmd], place: "main" });
}
add({ fx: "base", args: ["watch", "--json"], place: "main" });
add({ fx: "base", args: ["anchors", "x"], place: "main", env: { TRUNK: "other" }, note: "TRUNK=other" });
add({ fx: "noplans", args: ["anchors", "x"], place: "main", note: "no paths.plans in the config" });

// wait: a kind, none, a flag first.
add({ fx: "base", args: ["wait"], place: "main" });
add({ fx: "base", args: ["wait", "--json"], place: "main" });
// The session's one wait is a program of its own.
add({ fx: "base", args: ["wait", "any", "--timeout", "5"], place: "topic" });

// The work switch: both commands' in the main checkout, one's in a topic's worktree too.
for (const [cmd, place] of [
  ["queue", "main"],
  ["slice", "main"],
  ["slice", "topic"],
]) {
  for (const [note, env] of [
    ["work off", { RISA_MACHINE_CONFIG: "{root}/machine/off.json" }],
    ["work on", { RISA_MACHINE_CONFIG: "{root}/machine/on.json" }],
    ["work off, RISA_WORK_SELF=1", { RISA_MACHINE_CONFIG: "{root}/machine/off.json", RISA_WORK_SELF: "1" }],
  ])
    if (place === "main" || note === "work off") add({ fx: "base", args: [cmd, "x"], place, env, note });
  add({
    fx: "self",
    args: [cmd, "x"],
    place,
    env: { RISA_MACHINE_CONFIG: "{root}/machine/listed.json" },
    note: 'no "work", the config sets tool.self',
  });
}

// The Node on PATH: an .nvmrc naming 23, held by the stub nvm folder, and not installed.
for (const [note, env] of [
  [`.nvmrc 23, nvm holds ${NVM_VERSION}`, {}],
  [".nvmrc 23, not installed", { NVM_DIR: "{root}/nvm-none" }],
]) {
  add({ fx: "nvm", args: ["ask", "x"], place: "main", env, note, both: true });
  // Held, it goes to every kind of start.
  if ("NVM_DIR" in env) continue;
  for (const args of [
    ["metrics", "x"],
    ["slice", "x"],
  ])
    add({ fx: "nvm", args, place: "main", env, note });
  add({ fx: "nvm", args: ["watch"], place: "topic", env, note });
}

const FIXTURES = {
  base: { installed: true },
  self: { config: (/** @type {any} */ c) => ({ ...c, tool: { ...c.tool, self: true } }) },
  noplans: {
    config: (/** @type {any} */ c) => {
      const { plans: _, ...paths } = c.paths;
      return { ...c, paths };
    },
  },
  nvm: { nvmrc: "23" },
};

/** The case's header: the command line, the place, the note, the exit code. */
const header = (/** @type {Case} */ c, /** @type {number} */ code) =>
  `===== risa ${c.args.map((a) => (a === "" || /\s/.test(a) ? quote(a) : a)).join(" ")} · ${PLACES[c.place].label}${
    c.note ? ` · ${c.note}` : ""
  } (exit ${code})`;

/** The script that runs case I through its doors, one after the other, into OUT/I.<door>.*. */
function caseScript(
  /** @type {Case} */ c,
  /** @type {ReturnType<typeof fixture>} */ f,
  /** @type {string} */ out,
  /** @type {number} */ i,
) {
  const place = PLACES[c.place];
  const fill = (/** @type {string} */ v) => v.replaceAll("{root}", f.root);
  const env = { ...envFor(f), ...(place.env?.(f) ?? {}) };
  for (const [k, v] of Object.entries(c.env ?? {})) env[k] = fill(v);
  const top = place.installed ? join(f.home, RELEASE) : f.repo;
  const cwd = place.cwd(f);
  const enter = place.gone
    ? `mkdir -p ${quote(cwd)} && cd ${quote(cwd)} && rmdir ${quote(cwd)}`
    : `cd ${quote(cwd)}`;
  // A shell exports its folder as PWD; the doors' gone-folder rule reads it.
  env.PWD = cwd;
  const vars = Object.entries(env)
    .map(([k, v]) => quote(`${k}=${v}`))
    .join(" ");
  const doors = {
    ...(c.both ? { a: [join(top, "bin/risa")] } : {}),
    b: [NODE, join(top, "loops/commands/cli.ts")],
  };
  return Object.entries(doors)
    .map(([d, door]) => {
      const to = quote(join(out, `${i}.${d}`));
      const cmd = [...door, ...c.args].map(quote).join(" ");
      return `( ${enter} && exec env -i ${vars} ${cmd} ) >${to}.out 2>${to}.err </dev/null; echo $? >${to}.rc`;
    })
    .join("\n");
}

/** The program each command starts, under loops/. */
const PROGRAM = {
  ask: "commands/ask-front.ts",
  asks: "commands/ask-front.ts",
  answer: "commands/ask-front.ts",
  skeptic: "commands/skeptic-front.ts",
  notice: "attention/notice.ts",
  notices: "attention/notice.ts",
  watch: "commands/watch-front.ts",
  "status-trim": "planning/status-trim.ts",
  anchors: "planning/anchors.ts",
  metrics: "cost/metrics.ts",
  wait: "lease.sh",
  queue: "commands/queue-front.ts",
  slice: "commands/new.sh",
};
/** The topic a place's worktree names, and the session it is part of (a slice's: its topic's). */
const HERE = {
  plan: ["plan-x", "x", "plan-x"],
  topic: ["x", "x", "prd-x"],
  slice: ["x", "x", "prd-x"],
  sub: ["x", "x", "prd-x"],
};

/**
 * What case C starts, by the commands' rules, paths under <root>: its exit code and, when it
 * starts, the program, its arguments, its folder, the variables it is given and PATH's first folder.
 */
function want(/** @type {Case} */ c) {
  const [cmd, ...rest] = c.args;
  /** @type {Record<string, string>} */
  const env = Object.fromEntries(
    Object.entries(c.env ?? {}).map(([k, v]) => [k, v.replaceAll("{root}", "<root>")]),
  );
  const repo = "<root>/repo";
  const dot = (/** @type {string} */ name) => `${repo}/.loops/${name}`;
  const preset = (/** @type {string} */ k, /** @type {string} */ d) => env[k] || d;
  const here = /** @type {Record<string, string[]>} */ (HERE)[c.place];
  // ask, skeptic record and notice in a worktree name where they were asked from.
  const from = here ? ["--here-topic", here[1], "--here-session", here[2]] : [];
  // The topic argument: given (not empty, not a flag), else the worktree's, else a refusal.
  const given = rest.length > 0 && rest[0] !== "" && !rest[0].startsWith("-");
  const topic = given ? rest : here ? [here[0], ...rest] : null;
  const machine = env.RISA_MACHINE_CONFIG ?? "";
  const work = machine.endsWith("/off.json")
    ? env.RISA_WORK_SELF === "1"
    : !(c.fx === "self" && machine.endsWith("/listed.json"));
  const asks = { RISA_ASKS_DIR: preset("RISA_ASKS_DIR", dot(".asks")) };
  const skeptic = { RISA_SKEPTIC_DIR: preset("RISA_SKEPTIC_DIR", dot(".skeptic")) };
  /** @type {[string[] | null, Record<string, string>]} */
  const [args, dirs] = {
    ask: () => [[cmd, ...rest, ...from], { ...asks, ...skeptic }],
    asks: () => [[cmd, ...rest], { ...asks, ...skeptic }],
    answer: () => [[cmd, ...rest], { ...asks, ...skeptic }],
    skeptic: () => [[...rest, ...(rest[0] === "record" ? from : [])], skeptic],
    notice: () => [
      [cmd, ...rest, ...from],
      { RISA_NOTICES_DIR: preset("RISA_NOTICES_DIR", dot(".notices")) },
    ],
    notices: () => [[cmd, ...rest], { RISA_NOTICES_DIR: preset("RISA_NOTICES_DIR", dot(".notices")) }],
    watch: () => [topic, { ...asks, RISA_SESSIONS_DIR: preset("RISA_SESSIONS_DIR", dot(".sessions")) }],
    "status-trim": () => [topic, {}],
    anchors: () => [
      topic && c.fx !== "noplans"
        ? [topic[0], "--base", env.TRUNK ?? "main", "--plans", "work/plans", ...topic.slice(1)]
        : null,
      {},
    ],
    metrics: () => [
      [
        ...["--main", repo],
        ...["--check-log", preset("RISA_CHECK_LOG", dot(".check-times.log"))],
        ...["--flake-log", preset("RISA_BROWSER_FLAKES", dot(".browser-flakes.log"))],
        ...["--skeptic-dir", dot(".skeptic"), ...rest],
      ],
      {},
    ],
    wait: () =>
      rest[0] === "any"
        ? [["--main", repo, ...rest.slice(1)], asks]
        : [["wait", ...(given ? rest : ["check", ...rest])], {}],
    queue: () => [work ? rest : null, {}],
    slice: () => [work ? ["slice", ...rest] : null, {}],
  }[cmd]();
  if (!args) return { code: ["queue", "slice"].includes(cmd) ? 3 : 1 };
  const place = PLACES[c.place];
  const top = place.installed ? `<root>/home/${RELEASE}` : repo;
  const cwd = place.cwd({
    root: "<root>",
    repo,
    home: "",
    outside: "<root>/outside",
    cdpath: "",
    listed: "",
    off: "",
    on: "",
  });
  return {
    code: 0,
    file: `${top}/loops/${rest[0] === "any" ? "sessions/wait-any.ts" : /** @type {Record<string, string>} */ (PROGRAM)[cmd]}`,
    args,
    pwd: place.gone ? "<root>" : cwd,
    env: {
      RISA_MAIN: repo,
      ...dirs,
      ...(env.RISA_WORK_SELF ? { RISA_WORK_SELF: env.RISA_WORK_SELF } : {}),
      ...(env.TRUNK ? { TRUNK: env.TRUNK } : {}),
      ...(place.gone ? { RISA_GONE_CWD: cwd } : {}),
    },
    first: c.fx === "nvm" && !env.NVM_DIR ? `<root>/home/nvm/versions/node/${NVM_VERSION}/bin` : "",
  };
}

describe("what the 12 starting commands start", () => {
  it(
    "each case starts what the rules say, those marked both the same through bin/risa",
    { timeout: LIMIT_MS },
    () => {
      const fixtures = Object.fromEntries(Object.entries(FIXTURES).map(([k, o]) => [k, fixture(o)]));
      const out = realpathSync(testTempDir("arm-starts-out-"));
      CASES.forEach((c, i) =>
        writeFileSync(join(out, `${i}.sh`), `${caseScript(c, fixtures[c.fx], out, i)}\n`),
      );
      const r = runGroup(
        "bash",
        [
          "--norc",
          "--noprofile",
          "-c",
          `printf '%s\\0' "$1"/*.sh | xargs -0 -P ${POOL} -n 1 bash --norc --noprofile`,
          "_",
          out,
        ],
        { encoding: "utf8", limit: LIMIT_MS / 1000 },
      );
      expect(r.status, String(r.stderr)).toBe(0);
      const read = (/** @type {string} */ file) => readFileSync(join(out, file), "utf8");
      const differ = [];
      CASES.forEach((c, i) => {
        const root = fixtures[c.fx].root;
        // bin/risa's bash, started in a removed folder, says so itself; the front door is Node.
        const clean = (/** @type {string} */ s) =>
          s
            .replaceAll(root, "<root>")
            .replace(/got v\d+(\.\d+)*/g, "got <node>")
            .replace(/^(?:shell-init|chdir): error retrieving current directory: .*\n/gm, "");
        const ran = (/** @type {string} */ d) => ({
          code: Number(read(`${i}.${d}.rc`)),
          out: clean(read(`${i}.${d}.out`)),
          err: clean(read(`${i}.${d}.err`)),
        });
        const a = ran("b");
        const at = `${header(c, a.code)}: `;
        if (c.both) {
          const [risa, cli] = [JSON.stringify(ran("a")), JSON.stringify(a)];
          if (risa !== cli) differ.push(`${at}\nbin/risa: ${risa}\ncli.ts: ${cli}`);
        }
        const w = want(c);
        const { starts } = startsIn(a.out);
        expect(a.code, `${at}exit code (stderr: ${a.err})`).toBe(w.code);
        expect(starts.length, `${at}programs started`).toBe(w.code === 0 ? 1 : 0);
        if (w.code !== 0) return;
        const [s] = starts;
        expect([s.file, s.args, s.pwd], `${at}the start`).toEqual([w.file, w.args, w.pwd]);
        for (const [k, v] of Object.entries(w.env ?? {})) expect(s.env[k], `${at}${k}`).toBe(v);
        expect([s.cdpath, s.first], `${at}CDPATH and PATH`).toEqual([false, w.first]);
      });
      expect(differ.join("\n")).toBe("");
    },
  );
});
