// arms-checkout.ts: the glue of the checkout commands that were prd.sh's arms
// (ddd-command-router-1-3-2): serve and dev-sync, each a function of the command map's shape
// (commands.ts). Neither copies the bash library: each starts the library's own function
// (serve_stack, dev_sync) in a fresh bash, since landing, the browser checks and recovery call
// the same functions and their locks (the backlog lock, the typegen lock) stay one copy.
//
// The record (loops/arms-checkout.test.mjs, sample-project/arm-checkout-golden.txt) holds what
// each starts and prints to what the bash arm did.
import type { Command, Start } from "./commands.ts";
import { LOOPS_DIR } from "./here.ts";
import type { Env } from "./here.ts";
import { onPath } from "./host.mjs";
import { child, handedOn, refuse } from "./arms-base.ts";

/** The library runner's options: whether the function sits in unsynced.sh too. */
interface Lib {
  unsynced?: boolean;
}

/**
 * A fresh bash's arguments running the bash library's function FN with ARGS, as prd.sh ran
 * its arms: under the strict options, lib.sh (and unsynced.sh when asked) sourced from this
 * release's loops/ folder, the Node on PATH as its setup set it, then the function. The
 * environment handed on already has that Node first and wrote its line: `use_node`'s own
 * line would be a second, so its stderr goes.
 */
function libArgv(fn: string, args: string[], lib: Lib = {}): string[] {
  const q = (path: string): string => `'${path.replaceAll("'", `'\\''`)}'`;
  const sources = [`source ${q(`${LOOPS_DIR}/lib.sh`)}`];
  if (lib.unsynced) sources.push(`source ${q(`${LOOPS_DIR}/unsynced.sh`)}`);
  const script = ["set -euo pipefail", ...sources, "use_node 2> /dev/null || true", `${fn} "$@"`].join("\n");
  return ["bash", "-c", script, `${LOOPS_DIR}/prd.sh`, ...args];
}

/** Starts the library's function FN with ARGS in this process's place, with ENV; its code. */
export function startLib(start: Start, fn: string, args: string[], env: Env, lib: Lib = {}): number {
  const bash = onPath("bash", env);
  if (!bash) return refuse("risa: bash: command not found", 127);
  return start(bash, libArgv(fn, args, lib), env);
}

/** Runs the library's function FN with ARGS as a child in DIR with ENV: its stdout read, its stderr passed on. */
export function libChild(fn: string, args: string[], dir: string, env: Env, lib: Lib = {}) {
  const bash = onPath("bash", env);
  if (!bash) return { status: null, out: "" };
  const [, ...rest] = libArgv(fn, args, lib);
  return child(bash, rest, dir, env);
}

/** serve: the library's serve_stack with the arguments as typed. */
const serve: Command = (_word, args, h, start) => startLib(start, "serve_stack", args, handedOn(h));

/** dev-sync: at most one branch name; the library's dev_sync with it, or an empty one. */
const devSync: Command = (_word, args, h, start) => {
  const env = handedOn(h);
  if (args.length > 1) return refuse("dev-sync: at most one branch name");
  return startLib(start, "dev_sync", [args[0] ?? ""], env);
};

/** Each command's name (its route entry's) to its function. */
export const checkoutArms: [string, Command][] = [
  ["serve", serve],
  ["dev-sync", devSync],
];
