// launch.ts: what `risa <argument>…` runs (RISA-1939). `decide` is the pure part: from the
// arguments, this release's root, the pin's answer, the route and Node's major version to a
// plan, the program and its arguments, which bin/risa `exec`s (never evaluates).
//
// Run as a command:
//   node loops/commands/launch.ts [<word> [<argument>…]]
//                                bin/risa's own arguments (no word: help). The pin and the
//                                lookup run in this process; the plan goes to stdout, each
//                                item ended by a NUL, exit 0. A missing pinned release
//                                is installed (`install <v> --no-link`, its output on
//                                stderr) and run (RISA-1538); a failed install prints
//                                why and the install line, exit 2; a lookup failure exits 1.
//                                A leading `--no-pin` is dropped and skips the pin. A line
//                                with no plan (Node under 24 for the front door) exits 1,
//                                writing nothing: bin/risa retries on nvm's Node 24.
//   node loops/commands/launch.ts --exec [<word> [<argument>…]]
//                                the same, run here instead of printed (launchExec,
//                                RISA-4449): bin/risa's start on a Node it knows is 24+.
//
// A route with the backlog's config (`config`, the table's) has it chosen in this process, as
// backlog-config.sh does for the shell callers (RISA-4555), once the pin has had its say: the
// printed plan sets it through `env`, and --exec runs the route's file here. One that doesn't
// load exits 2, its line on stderr, the file never started.
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, realpathSync, statSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { lookup, recordOf } from "./route.ts";
import type { Route } from "./routes.ts";

/** The pin's answer: none to follow, or another release and whether its bin/risa runs. */
export type Pin = { kind: "none" } | { kind: "run"; root: string; executable: boolean };

export type Inputs = {
  /** bin/risa's arguments, as given. */
  args: string[];
  /** The folder of the release running. */
  root: string;
  pin: Pin;
  /** The lookup's route; undefined for an unknown word. */
  route: Route | undefined;
  nodeMajor: number;
  /** Variables a followed pin's command runs without (foreignDirs). */
  unset?: string[];
  /** The config a front route with the backlog's config runs on; null: the environment's own. */
  config?: string | null;
};

/**
 * Whether ARGS is `db migrate … --db <url>`: it builds a project CI's test hub database from
 * that URL alone, reading no machine config, pin store or hub, so it goes ahead of the route
 * (the table routes no subcommands).
 */
function isDbMigrate(args: string[]): boolean {
  return args[0] === "db" && args[1] === "migrate" && ` ${args.slice(2).join(" ")} `.includes(" --db ");
}

/** The front door's command: the program and its file, from the release at ROOT. */
export function frontDoor(root: string): string[] {
  return ["node", join(root, "loops/commands/cli.ts")];
}

/** The program and arguments to run for the line; null when none can run on this Node. */
export function decide({
  args,
  root,
  pin,
  route,
  nodeMajor,
  unset = [],
  config = null,
}: Inputs): string[] | null {
  // A pinned folder whose command isn't one to run fails open: this release, no pin.
  if (pin.kind === "run" && pin.executable) {
    const bin = join(pin.root, "bin", "risa");
    return unset.length ? ["env", ...unset.flatMap((v) => ["-u", v]), bin, ...args] : [bin, ...args];
  }
  // The folder this command runs from: a dispatcher run from a release asks it between
  // ticks where `risa` now points.
  if (args[0] === "--root") return ["printf", "%s\n", root];
  const tool = (file: string) => join(root, file);
  if (isDbMigrate(args)) return ["node", tool("loops/store/db-cli.ts"), ...args.slice(1)];
  // An unknown word: the front door prints its refusal. Under Node 24 there is no plan.
  if (!route) return nodeMajor >= 24 ? [...frontDoor(root), ...args] : null;
  if (route.kind === "front") {
    // Its fixed words go after the command word, before the user's arguments.
    const rest = [...(route.passWord ? args.slice(0, 1) : []), ...route.words, ...args.slice(1)];
    const line = ["node", tool(route.file), ...rest];
    // Chosen, not found from the current folder: the found mark goes, so config.ts's
    // ownConfigElsewhere (RISA-1356) never trades it for a worktree's own.
    return config ? ["env", "-u", "RISA_CONFIG_FOUND", `RISA_CONFIG=${config}`, ...line] : line;
  }
  // The front door, given the record so it doesn't look it up again (an argument, never a
  // variable, which would reach every `risa` the command starts). A Node under 24 gives no
  // plan: bin/risa retries with nvm's Node 24 first on PATH.
  if (nodeMajor < 24) return null;
  return [...frontDoor(root), "--route", recordOf(route), ...args];
}

/** P's real path, else P itself (a folder gone or unreadable). */
function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    // fallback: a path that can't be resolved is compared as written
    return p;
  }
}

/**
 * Whether DIR (an inherited RISA_SESSIONS_DIR) is another project's records folder
 * (RISA-3909): `<owner>/.loops/.sessions` whose owner holds a project config (risa.json or
 * .risa/config.json), with CWD outside that owner. A coordinator's shell carries its own
 * project's; a release before v0.22.0 (lib.sh's RISA-1910 rule) kept it in another project,
 * so a hotfix it opened there waited on that folder while its tab's session recorded in its
 * own, and was stopped as never started. A followed pin's command runs without it.
 */
export function foreignSessions(
  dir: string | undefined,
  cwd: string,
  hasConfig: (owner: string) => boolean = (o) =>
    existsSync(join(o, "risa.json")) || existsSync(join(o, ".risa", "config.json")),
): boolean {
  const tail = "/.loops/.sessions";
  if (!dir || !dir.endsWith(tail)) return false;
  const owner = dir.slice(0, -tail.length);
  if (!owner || !hasConfig(owner)) return false;
  const o = real(owner);
  const here = real(cwd);
  return here !== o && !here.startsWith(`${o}/`);
}

/**
 * The RISA_*_DIR variables in ENV that are another project's folders (RISA-4213): each
 * `<owner>/.loops/.<name>` foreignSessions' rule finds foreign (a launching shell's
 * landing journals or asks, not only its sessions). A followed pin's command runs
 * without them, so it takes its own project's.
 */
export function foreignDirs(
  env: NodeJS.ProcessEnv,
  cwd: string,
  hasConfig?: (owner: string) => boolean,
): string[] {
  return Object.keys(env)
    .filter((k) => /^RISA_\w+_DIR$/.test(k))
    .filter((k) => {
      const v = env[k] ?? "";
      const m = /^(.+)\/\.loops\/(\.[^/]+)$/.exec(v);
      return m ? foreignSessions(`${m[1]}/.loops/.sessions`, cwd, hasConfig) : false;
    })
    .sort();
}

/** The pin's answer for a pinned release not installed: its version and the folder it runs from. */
export type Missing = { kind: "missing"; line: string; version: string; root: string };

/** Runs a program with its arguments; its output goes to stderr (stdout carries the plan). */
export type InstallRunner = (program: string, args: string[]) => { status: number | null; error?: Error };

/**
 * A missing pinned release (RISA-1538): the install script of the release at ROOT run with
 * RUN (`install <version> --no-link`: no relink, no install steps), then the pin to follow
 * when it exited 0 and left the release's bin/risa (EXECUTABLE says whether it runs); else
 * the refusal, why and the pin's own install line.
 */
export function installMissing(
  missing: Missing,
  {
    root,
    run,
    executable: canRun,
  }: { root: string; run: InstallRunner; executable: (file: string) => boolean },
): { pin: Pin } | { refusal: string } {
  const script = join(root, "loops", "landing", "install.ts");
  let why: string;
  try {
    const r = run(process.execPath, [script, "install", missing.version, "--no-link"]);
    const bin = join(missing.root, "bin", "risa");
    if (r.status === 0 && !r.error && canRun(bin))
      return { pin: { kind: "run", root: missing.root, executable: true } };
    why = r.error
      ? r.error.message
      : r.status === 0
        ? `it left no ${bin}`
        : `it exited ${r.status ?? "on a signal"}`;
  } catch (e) {
    why = e instanceof Error ? e.message : String(e);
  }
  return { refusal: `risa: installing v${missing.version} failed (${why})\n${missing.line}` };
}

/** The install runner: the install's output, stdout and stderr, on this process's stderr. */
const runInstall: InstallRunner = (program, args) => spawnSync(program, args, { stdio: ["ignore", 2, 2] });

/** Whether FILE is one this user can execute. */
function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    // fallback: a command that can't be run is the answer, and decide fails open on it
    return false;
  }
}

/**
 * What the entry works out: the plan (null: none runs on this Node) and a warning, or a refusal
 * (the pin's, a config's); HERE is the backlog's route (its file, arguments and config), which
 * --exec runs in this process.
 */
type Resolved =
  | {
      plan: string[] | null;
      warning: string;
      here?: { file: string; args: string[]; config: string | null };
    }
  | { refusal: string };

/** The pin first, then the lookup, then the plan for ARGV (bin/risa's arguments). */
async function resolve(argv: string[]): Promise<Resolved> {
  // A hidden leading `--no-pin`: this release runs, whatever the project pins.
  const noPin = argv[0] === "--no-pin";
  const args = noPin ? argv.slice(1) : argv;
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const word = args[0] || "help";
  let pin: Pin = { kind: "none" };
  let warning = "";
  if (!noPin)
    try {
      const { pinTarget } = await import("../landing/pin.ts");
      const t = pinTarget({ toolRoot: root, command: word });
      if (t.kind === "run")
        pin = { kind: "run", root: t.root, executable: executable(join(t.root, "bin", "risa")) };
      if (t.kind === "missing") {
        // Installed here and run (RISA-1538); a failed install refuses as before.
        const got = installMissing(t, { root, run: runInstall, executable });
        if ("pin" in got) pin = got.pin;
        else return { refusal: got.refusal };
      }
    } catch (e) {
      // Fails open: no pin followed, said in one line.
      const why = (e instanceof Error ? e.message : String(e)).split("\n")[0];
      warning = `risa: the pin check failed (${why}): running this release\n`;
    }
  const route = lookup(word, args.slice(1));
  // Said only for a line that takes its route: an unknown word, `--root` and `db migrate`
  // print what they run prints and nothing more.
  if (!(route && !isDbMigrate(args))) warning = "";
  const unset = foreignDirs(process.env, process.cwd());
  const inputs = { args, root, pin, route, nodeMajor: Number(process.versions.node.split(".")[0]), unset };
  const plan = decide(inputs);
  // A followed pin's plan is its own bin/risa, which chooses the config itself.
  if (!route?.config || plan?.[0] !== "node") return { plan, warning };
  let config: string | null;
  try {
    const { backlogConfig } = await import("./backlog-config.ts");
    config = backlogConfig(process.env);
  } catch (e) {
    return { refusal: `${warning}risa: ${e instanceof Error ? e.message : String(e)}` };
  }
  return {
    plan: decide({ ...inputs, config }),
    warning,
    here: { file: plan[1], args: plan.slice(2), config },
  };
}

/** The entry printing the plan: on stdout, each item ended by a NUL, for bin/risa to exec. */
async function launch(argv: string[]): Promise<void> {
  const r = await resolve(argv);
  if ("refusal" in r) {
    process.stderr.write(`${r.refusal}\n`);
    return process.exit(2);
  }
  if (r.warning) process.stderr.write(r.warning);
  // No plan: exit 1 with nothing written, so bin/risa's retry runs.
  if (!r.plan) return process.exit(1);
  process.stdout.write(r.plan.map((item) => `${item}\0`).join(""));
}

/** NAME's file along PATH, as bash's exec finds it, or null. */
function onPath(name: string): string | null {
  for (const d of (process.env.PATH ?? "").split(":"))
    if (d && executable(join(d, name)) && statSync(join(d, name)).isFile()) return join(d, name);
  return null;
}

/** Writes TEXT whole to descriptor FD (never through process.stderr, which a start would inherit non-blocking). */
function put(fd: number, text: string): void {
  const buf = Buffer.from(text);
  try {
    for (let at = 0; at < buf.length;) at += writeSync(fd, buf, at);
  } catch {
    // fallback: a reader gone (a closed pipe) loses the line, as bash's printf would
  }
}

/**
 * The entry that runs the plan itself (`--exec`, RISA-4449): bin/risa execs it when the
 * PATH's Node is 24 or newer, so no plan goes through a file and the front door runs in this
 * process, not a second Node's (each Node's start is most of a line's wait on a loaded
 * machine). The front door's plan imports commands/cli.ts with its arguments, the backlog's
 * its own file on the config chosen (RISA-4555); any other is exec'd as bin/risa would. A
 * refusal exits 2 and no plan exits 1, as bin/risa's own path says them; it writes by
 * descriptor only, as cli.ts does, but for the backlog, which gets Node's console back.
 */
async function launchExec(argv: string[]): Promise<void> {
  // Node ignores SIGPIPE and an ignored signal stays ignored across exec; a caught one goes
  // back to its default, so a plan exec'd from here (a shell's `head` pipe) dies of it as
  // it would from bin/risa. cli.ts installs the same.
  process.on("SIGPIPE", () => {});
  const own = { log: console.log, error: console.error };
  for (const [method, fd] of [
    ["log", 1],
    ["error", 2],
  ] as const)
    console[method] = (...a: unknown[]) => put(fd, `${a.join(" ")}\n`);
  const r = await resolve(argv);
  if ("refusal" in r) {
    put(2, `${r.refusal}\n`);
    return process.exit(2);
  }
  if (r.warning) put(2, r.warning);
  if (!r.plan) {
    put(2, `risa: the route lookup needs Node 24 or newer (this is ${process.version})\n`);
    return process.exit(1);
  }
  if (r.here) {
    const { file, args, config } = r.here;
    // Nothing is exec'd from here on: the console is Node's own again, as in a fresh start.
    Object.assign(console, own);
    if (config) {
      process.env.RISA_CONFIG = config;
      delete process.env.RISA_CONFIG_FOUND;
    }
    process.argv = [process.execPath, file, ...args];
    await import(pathToFileURL(file).href);
    return;
  }
  const plan = r.plan;
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const [node, cli] = frontDoor(root);
  if (plan[0] === node && plan[1] === cli) {
    process.argv = [process.execPath, cli, ...plan.slice(2)];
    await import("./cli.ts");
    return;
  }
  const file = plan[0].includes("/") ? plan[0] : onPath(plan[0]);
  if (!file) {
    put(2, `risa: ${plan[0]}: command not found\n`);
    return process.exit(127);
  }
  process.execve(
    file,
    plan,
    Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)),
  );
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (argv[0] === "--exec") await launchExec(argv.slice(1));
  else await launch(argv);
}
