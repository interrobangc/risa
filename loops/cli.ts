// cli.ts: the front door every `risa` command passes through (ddd-command-router-1-2), the
// setup prd.sh's first lines did, in TypeScript. Its steps, in prd.sh's order: the command
// word and its route (route.ts: by `--route <record>` when bin/risa hands one in, else
// looked up here); a front entry refused; where it runs (here.ts: a config or machine
// config that doesn't load ends it with lib.sh's line and code); `<command> --help` for a
// `lines` entry (usage.ts); a shell whose folder is gone; the flag check of plan, start,
// slice and hotfix; the notice board; the start.
//
// Every start replaces this process (process.execve): a pass entry starts its file, through
// the `node` on the start's PATH or by itself, with lib.sh's exports, the route's variable
// defaults (set only when unset), the project's Node first on PATH and CDPATH gone; a bash
// entry starts the `bash` on the PATH it received, on prd.sh, with the arguments and the
// environment exactly as received, plus RISA_FRONT_PID (this process's id), since prd.sh
// sources lib.sh itself and lib.sh run on its own exports gives another answer.
//
// Standard input, output and error: before a start this file writes only by descriptor
// (writeSync on 1 and 2) and never touches process.stdin, stdout or stderr, which would
// hand the command non-blocking pipes; the console's methods and Node's warnings write by
// descriptor too, set before any other module loads (hence the dynamic imports). Node
// ignores SIGPIPE and an ignored signal stays ignored across exec; a caught one goes back
// to its default, so an empty handler is installed. A failed execve aborts Node, so each
// start is checked first: 127 for a missing file or interpreter, 126 for a script that
// can't run, as bash gives. It writes no state.
//
// Run as a file:  node loops/cli.ts [--route <record>] [<command> [<argument>…]]
import type { Route } from "./routes.ts";
import type { Env, Here } from "./here.ts";
import type { Names } from "./usage.ts";

// An old Node runs nothing: no process.execve, or a major version under 24.
if (typeof process.execve !== "function" || Number(String(process.versions.node).split(".")[0]) < 24)
  process.exit(1);

const fs = await import("node:fs");
const { format } = await import("node:util");

/** Writes TEXT whole to descriptor FD; false when the reader has gone (a closed pipe). */
function put(fd: number, text: string): boolean {
  const buf = Buffer.from(text);
  try {
    for (let at = 0; at < buf.length;) at += fs.writeSync(fd, buf, at);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EPIPE") return false;
    throw e;
  }
  return true;
}

for (const [method, fd] of [
  ["log", 1],
  ["info", 1],
  ["debug", 1],
  ["warn", 2],
  ["error", 2],
  ["trace", 2],
] as const)
  console[method] = (...args: unknown[]) => {
    put(fd, `${format(...args)}\n`);
  };
process.removeAllListeners("warning");
process.on("warning", (w: Error) => {
  put(2, `(node:${process.pid}) ${w.name}: ${w.message}\n`);
});
process.on("SIGPIPE", () => {});

const { spawnSync } = await import("node:child_process");
const { join } = await import("node:path");
const { findRoute, parseRecord, unknownLine } = await import("./route.ts");
const { HereError, LOOPS_DIR, goneCwd, here, hereSession, nodeDir } = await import("./here.ts");
const { commandUsage } = await import("./usage.ts");
const { getValue } = await import("./config.mjs");
const { onPath } = await import("./host.mjs");

/** Ends the command: TEXT as one line on stderr, exit CODE. */
function fail(text: string, code: number): never {
  put(2, `${text}\n`);
  process.exit(code);
  throw new Error("unreachable");
}

/** The shell's folder: PWD when it names the folder Node runs in (or Node's is gone), else Node's. */
function shellDir(): string {
  const pwd = process.env.PWD;
  let cwd: string;
  try {
    cwd = process.cwd();
  } catch {
    return pwd ?? "/";
  }
  let real: string | null = null;
  try {
    real = pwd ? fs.realpathSync(pwd) : null;
  } catch {
    real = null;
  }
  return pwd && real === cwd ? pwd : cwd;
}

/** The eight names the help text prints, from H's config (TRUNK over the config's trunk). */
function namesOf(h: Here): Names {
  const value = (key: string): string => {
    const v = getValue(h.config, key).value;
    return Array.isArray(v) ? v.join("\n") : (v ?? "");
  };
  return {
    prd: value("tool.prd"),
    backlog: value("tool.backlog"),
    idPrefix: `${value("backlog.idPrefix")}-`,
    prdPrefix: value("branches.prefixes.prd"),
    slicePrefix: value("branches.prefixes.slice"),
    planPrefix: value("branches.prefixes.plan"),
    hotfixPrefix: value("branches.prefixes.hotfix"),
    trunk: process.env.TRUNK || value("branches.trunk"),
  };
}

/** The flag check's first refused argument of COMMAND's ARGS (plan, start, slice, hotfix), or null. */
function unknownFlag(command: string, args: string[]): string | null {
  if (!["plan", "start", "slice", "hotfix"].includes(command)) return null;
  let skip = false;
  for (const a of args) {
    if (skip) {
      skip = false;
      continue;
    }
    const at = `${command}:${a}`;
    if (
      ["plan:--open", "hotfix:--open", "slice:--restart", "slice:--continue", "start:--by-user"].includes(
        at,
      ) ||
      /^(plan|hotfix):--model=/.test(at) ||
      /^hotfix:--(by|item)=/.test(at)
    )
      continue;
    if (["plan:--model", "hotfix:--model", "hotfix:--by", "hotfix:--item"].includes(at)) {
      skip = true;
      continue;
    }
    if (a.startsWith("-")) return a;
  }
  return null;
}

/** A route's file, absolute: under this loops/ folder, else the tool's root. */
const pathOf = (file: string): string =>
  file.startsWith("loops/") ? join(LOOPS_DIR, file.slice("loops/".length)) : join(LOOPS_DIR, "..", file);

/** ENV with no unset values, as execve takes it. */
const defined = (env: Env): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined));

/** Replaces this process with FILE, ARGV (its first: the program's name) and ENV, checked first. */
function start(file: string, argv: string[], env: Env, opts: { runs?: boolean } = {}): never {
  if (!fs.existsSync(file)) fail(`risa: ${file}: No such file or directory`, 127);
  if (opts.runs) {
    try {
      fs.accessSync(file, fs.constants.X_OK);
    } catch {
      fail(`risa: ${file}: Permission denied`, 126);
    }
  }
  process.execve(file, argv, defined(env));
  throw new Error(`risa: ${file} did not start`);
}

/** The interpreter NAME along ENV's PATH, or the line and 127. */
function interpreter(name: string, env: Env): string {
  return onPath(name, env) ?? fail(`risa: ${name}: command not found`, 127);
}

const received = process.argv.slice(2);
let args = received;
let route: Route | undefined;
if (args[0] === "--route" && args.length >= 2) {
  try {
    route = parseRecord(args[1]);
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e), 1);
  }
  args = args.slice(2);
}
// 1. The command word (none: help).
const word = args[0] || "help";
const rest = args.slice(1);
route ??= findRoute(word);
if (!route) fail(unknownLine(word), 1);
// 2. A front command runs through bin/risa, before this file and its setup.
if (route.kind === "front") fail(`risa: ${word} runs through bin/risa (risa ${word})`, 1);

// 3. Where it runs: lib.sh's setup.
const pwd = shellDir();
const gone = goneCwd(pwd, process.env);
if (gone.dir !== pwd) process.chdir(gone.dir);
let h: Here;
try {
  h = here(pwd, process.env);
} catch (e) {
  if (e instanceof HereError) fail(e.message, e.code);
  throw e;
}

// 4. <command> --help (or -h) first: the command's lines of the help text, nothing started.
if (route.help === "lines" && (rest[0] === "--help" || rest[0] === "-h")) {
  if (!put(1, commandUsage(namesOf(h), word))) process.exit(141);
  process.exit(0);
}
// 5. From a shell whose folder is gone, only the commands marked gone run.
if (h.env.RISA_GONE_CWD && !route.gone)
  fail(
    `${word}: this shell's folder ${h.env.RISA_GONE_CWD} is gone (its worktree was removed): run it from the main checkout (cd ${h.main})`,
    1,
  );
// 6. The commands that take a topic or name first refuse a flag not their own.
const flag = unknownFlag(word, rest);
if (flag !== null) {
  put(2, `${word}: unknown flag ${flag}\n${commandUsage(namesOf(h), word)}`);
  process.exit(1);
}

/** The environment a pass entry and the notice board get: lib.sh's exports, no CDPATH, the project's Node first. */
function startEnv(h: Here): Env {
  const env: Env = { ...h.env };
  delete env.CDPATH;
  const dir = nodeDir(h.dir, h.main, env);
  if (dir) env.PATH = `${dir}:${env.PATH ?? ""}`;
  return env;
}
let env: Env | undefined;

// 7. The notice board, on stderr; it never fails the command.
if (route.notices && !(word === "check" && rest.includes("--times"))) {
  try {
    env = startEnv(h);
    const node = onPath("node", env);
    let self = "";
    try {
      self = hereSession(h.dir, h.env, h.loops, h.prefixes) ?? "";
    } catch {
      self = "";
    }
    if (node)
      spawnSync(node, [join(LOOPS_DIR, "notice.mjs"), "gate", "--self", self], {
        cwd: h.dir,
        env: defined({ ...env, RISA_NOTICES_DIR: process.env.RISA_NOTICES_DIR || `${h.loops}/.notices` }),
        stdio: ["ignore", 2, "ignore"],
      });
  } catch {
    /* advisory only */
  }
}

// 8. The start.
if (route.kind === "pass") {
  env ??= startEnv(h);
  for (const d of route.defaults) if (!env[d.name]) env[d.name] = `${h.loops}/${d.dir}`;
  const argv: string[] = [];
  if (route.passWord) argv.push(word);
  argv.push(...route.words);
  if (route.main === "before") argv.push("--main", h.main);
  argv.push(...rest);
  if (route.main === "after") argv.push("--main", h.main);
  const file = pathOf(route.file);
  if (route.runner === "node") {
    const node = interpreter("node", env);
    if (!fs.existsSync(file)) fail(`risa: ${file}: No such file or directory`, 127);
    start(node, ["node", file, ...argv], env);
  }
  start(file, [file, ...argv], env, { runs: true });
}
if (route.kind === "bash") {
  const bash = interpreter("bash", process.env);
  const file = pathOf(route.file);
  if (!fs.existsSync(file)) fail(`risa: ${file}: No such file or directory`, 127);
  start(bash, ["bash", file, ...received], { ...process.env, RISA_FRONT_PID: String(process.pid) });
}
fail(`risa: ${word}: a ${route.kind} command has no start here yet`, 1);
