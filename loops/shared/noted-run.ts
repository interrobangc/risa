// Runs a command and ends as it ended, for a shell between the two that keeps only a number: Bash reads
// an exit of 137 and a KILL the same (RISA-5772). A signal's name goes to the file RISA_LEASE_SIGNAL
// names, which lease-run.sh reads; a plain exit writes nothing.
//   node loops/shared/noted-run.ts -- <cmd…>
//   node loops/shared/noted-run.ts --as <signal>    ends by that signal: the shell's own last act
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { constants } from "node:os";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";
import { TS_HOOK_ARGS } from "./ts-hook-args.ts";

/** The command that runs CMD so. */
export const noted = (cmd: string[]): string[] => [
  process.execPath,
  ...TS_HOOK_ARGS,
  fileURLToPath(import.meta.url),
  "--",
  ...cmd,
];

/** Ends this process as a command killed by SIGNAL ends. */
export function dieBy(signal: NodeJS.Signals): void {
  // Its default action back first: Node ignores or takes some for itself, and a listener come and
  // gone resets that. SIGKILL takes no listener, and needs none.
  if (signal !== "SIGKILL") process.on(signal, () => {});
  process.removeAllListeners(signal);
  process.kill(process.pid, signal);
}

/** Runs FILE with ARGS, its end noted. */
function run(file: string, args: string[]): void {
  const { RISA_LEASE_SIGNAL: note, ...env } = process.env;
  // A stop reaches the command through their process group: held here until it has ended.
  for (const s of ["SIGTERM", "SIGINT"] as const) process.on(s, () => {});
  const child = spawn(file, args, { stdio: "inherit", env });
  child.on("error", (e: NodeJS.ErrnoException) => {
    console.error(`risa-job: ${file}: ${e.message}`);
    process.exit(e.code === "EACCES" ? 126 : 127);
  });
  child.on("exit", (code: number | null, signal: NodeJS.Signals | null) => {
    if (signal && note) writeFileSync(note, signal.slice("SIG".length));
    process.exit(signal ? 128 + constants.signals[signal] : (code ?? 1));
  });
}

if (isMain(import.meta.url)) {
  const [how, file = "", ...args] = process.argv.slice(2);
  if (how === "--as") dieBy(`SIG${file}` as NodeJS.Signals);
  else run(file, args);
}
