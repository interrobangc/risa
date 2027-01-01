// cli.ts: the front door every `risa` command passes through (ddd-command-router-1-2), the
// setup prd.sh's first lines did, in TypeScript. Its steps, in prd.sh's order: the command
// word and its route (commands/route.ts: by `--route <record>` when bin/risa hands one in, else
// looked up here); the help gate (`risa help` and a line asking for a `lines` entry's help,
// commands/route.ts's helpAsked: the short list or the command's lines of commands/usage.ts, with the
// configured names when the config loads and Risa's defaults when it doesn't, so help
// never needs a working config); a front entry refused (one handed in as a pass record
// too: it is printed help for or refused, never started); where it runs (commands/here.ts: a config
// or machine config that doesn't load ends it with lib.sh's line and code); a shell whose
// folder is gone; the flag check of plan, start, slice and hotfix; the notice board; the
// start.
//
// A ts entry starts nothing: its function (commands/commands.ts) runs here, with the command word,
// its arguments, where it runs and `start`, and its exit code ends this process.
//
// Every start replaces this process (process.execve): a pass entry starts its file, through
// the `node` on the start's PATH or by itself, with lib.sh's exports, the route's variable
// defaults (set only when unset), the project's Node first on PATH and CDPATH gone.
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
// Run as a file:  node loops/commands/cli.ts [--route <record>] [<command> [<argument>…]]
import type { Route } from "./routes.ts";
import type { Env, Here } from "./here.ts";

// An old Node runs nothing: no process.execve, or a major version under 24.
if (typeof process.execve !== "function" || Number(String(process.versions.node).split(".")[0]) < 24)
  process.exit(1);

const fs = await import("node:fs");
// Not import(): reading every export of node:util touches process.stderr, leaving fd 2 non-blocking.
const { format } = process.getBuiltinModule("node:util");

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

const { join } = await import("node:path");
const { findRoute, helpAsked, parseRecord, setDefaults, unknownLine } = await import("./route.ts");
const { HereError, LOOPS_DIR, branchOf, goneCwd, here, hereSession, nodeDir } = await import("./here.ts");
/** The help text (commands/usage.ts), loaded only for a line that prints it: most commands never do (RISA-2585). */
const helpText = () => import("./usage.ts");
const { onPath } = await import("../config/host.ts");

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
  let real: string | null;
  try {
    real = pwd ? fs.realpathSync(pwd) : null;
  } catch {
    // fallback: a PWD that is gone doesn't name Node's folder
    real = null;
  }
  return pwd && real === cwd ? pwd : cwd;
}

/** The flag check's first refused argument of COMMAND's ARGS (plan, start, slice, hotfix), or null. */
async function unknownFlag(command: string, args: string[]): Promise<string | null> {
  if (!["plan", "start", "slice", "hotfix"].includes(command)) return null;
  // Its flags are the command's own list (RISA-5757).
  const hotfixFlag = command === "hotfix" ? (await import("./hotfix-flags.ts")).hotfixFlag : null;
  let skip = false;
  for (const a of args) {
    if (skip) {
      skip = false;
      continue;
    }
    if (hotfixFlag) {
      const read = hotfixFlag(a);
      if (!read && a.startsWith("-")) return a;
      skip = !!read?.valued && read.given === undefined;
      continue;
    }
    const at = `${command}:${a}`;
    if (
      ["plan:--open", "slice:--restart", "slice:--continue", "start:--by-user"].includes(at) ||
      at.startsWith("plan:--model=") ||
      at.startsWith("start:--on=")
    )
      continue;
    if (["plan:--model", "slice:--redo", "start:--on"].includes(at)) {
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
const pwd = shellDir();
const gone = goneCwd(pwd, process.env);
if (gone.dir !== pwd) process.chdir(gone.dir);

// 2. Help first, before the refusal below and the config load: `risa help` (`--help`, `-h`,
// no word) prints the short list, a line asking for a `lines` entry's help its lines of the
// help text (after a bare first word, only its `<command> <word>` entries when the text has
// any); nothing started. The configured names when the config loads, else the defaults.
if (route.name === "help" || helpAsked(route, rest)) {
  const { BARE_WORD, DEFAULT_NAMES, commandUsage, namesOf, shortList } = await helpText();
  let names: typeof DEFAULT_NAMES;
  try {
    names = namesOf(here(pwd, process.env));
  } catch {
    names = DEFAULT_NAMES;
  }
  const sub = BARE_WORD.test(rest[0] ?? "") ? rest[0] : undefined;
  if (!put(1, route.name === "help" ? shortList(names) : commandUsage(names, word, sub))) process.exit(141);
  process.exit(0);
}
// 3. A front command runs through bin/risa, before this file and its setup; one handed in
// with another kind (commands/route.ts's record for a help line) is refused all the same.
if (route.kind === "front" || findRoute(word)?.kind === "front")
  fail(`risa: ${word} runs through bin/risa (risa ${word})`, 1);

// 4. Where it runs: lib.sh's setup.
let h: Here;
try {
  h = here(pwd, process.env);
} catch (e) {
  if (e instanceof HereError) fail(e.message, e.code);
  throw e;
}

// 5. From a shell whose folder is gone, only the commands marked gone run.
if (h.env.RISA_GONE_CWD && !route.gone)
  fail(
    `${word}: this shell's folder ${h.env.RISA_GONE_CWD} is gone (its worktree was removed): run it from the main checkout (cd ${h.main})`,
    1,
  );
// 6. The commands that take a topic or name first refuse a flag not their own.
const flag = await unknownFlag(word, rest);
if (flag !== null) {
  const { commandUsage, namesOf } = await helpText();
  put(2, `${word}: unknown flag ${flag}\n${commandUsage(namesOf(h), word)}`);
  process.exit(1);
}

/** The environment a pass entry gets: lib.sh's exports, no CDPATH, the project's Node first. */
function startEnv(h: Here): Env {
  const env: Env = { ...h.env };
  delete env.CDPATH;
  const dir = nodeDir(h.dir, h.main, env);
  if (dir) env.PATH = `${dir}:${env.PATH ?? ""}`;
  return env;
}
let env: Env | undefined;

/** A read-only listing the board has no job ahead of: `check --times`, `land --queue` (RISA-2148). */
function listsOnly(word: string, rest: string[]): boolean {
  return (word === "check" && rest.includes("--times")) || (word === "land" && rest.includes("--queue"));
}

// 7. The notice board, on stderr, in this process (RISA-4482); it never fails the command.
if (route.notices && !listsOnly(word, rest)) {
  try {
    const { gateText } = await import("../attention/door.ts");
    const branch = branchOf(h);
    put(
      2,
      gateText({
        self: hereSession(h.dir, h.env, h.loops, h.prefixes, h.top, branch),
        dir: h.env.RISA_NOTICES_DIR || `${h.loops}/.notices`,
        env: defined(h.env),
        branch,
        slicePrefix: h.prefixes.slice,
        tool: h.config.tool?.prd,
      }),
    );
  } catch (e) {
    // Advisory only.
    put(2, `cli: the notices couldn't be read: ${(e as Error).message}\n`);
  }
}

// 8. The start.
if (route.kind === "pass") {
  env ??= startEnv(h);
  setDefaults(route.defaults, env, h.loops);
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
if (route.kind === "ts") {
  const { commands } = await import("./commands.ts");
  const run = commands.get(route.name);
  if (!run) fail(`risa: ${route.name} is a ts command with no function in loops/commands/commands.ts`, 1);
  process.exit(run(word, rest, h, start));
}
fail(`risa: ${word}: a ${route.kind} command has no start here yet`, 1);
