// lib.sh's and landing-lib.sh's functions, for a landing's phases: what pr.sh, ready.sh or sync share
// with a landing is still the shell's, and a child that sources them runs it.
import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { type LiveOptions, exitOf, runLive, trimmed } from "./phase-run.ts";

const LOOPS = join(import.meta.dirname, "..");
const HEAD = `set -euo pipefail
source "$1/shared/lib.sh"; source "$1/landing/landing-lib.sh"; source "$1/landing/unsynced.sh"
main=$2 loops=$3 branch=$4 drift_ref=$5; shift 5
`;

/** What land.sh's own shell had set: the main checkout, its .loops, the branch and the trunk it sees. */
export type Where = { main: string; loops: string; branch: string; base: string };

const words = (w: Where, body: string, args: string[]) => [
  ...["-c", `${HEAD}${body}`, "landing", LOOPS, w.main, w.loops, w.branch, w.base],
  ...args,
];

/** BODY in a shell with lib.sh, landing-lib.sh and unsynced.sh, ARGS its arguments: its exit and its output. */
export function lib(w: Where, body: string, ...args: string[]): { code: number; out: string } {
  const r = spawnSync("bash", words(w, body, args), {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: exitOf(r), out: trimmed(r.stdout) };
}

/** The same, its words on stderr heard too and not shown. */
export function libQuiet(w: Where, body: string, ...args: string[]) {
  const r = spawnSync("bash", words(w, body, args), { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { code: exitOf(r), out: trimmed(r.stdout), err: trimmed(r.stderr) };
}

/** The same to its end, its output live. */
export const libLive = (w: Where, body: string, args: string[], opts?: LiveOptions): Promise<number> =>
  runLive("bash", words(w, body, args), opts);
