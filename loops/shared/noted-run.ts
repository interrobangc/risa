// Runs a command and ends as it ended, for a shell between the two that keeps only a number: Bash reads
// an exit of 137 and a KILL the same (RISA-5772). A signal's name goes to the file RISA_LEASE_SIGNAL
// names, which lease-run.sh reads; a plain exit writes nothing.
//   node loops/shared/noted-run.ts -- <cmd…>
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

if (isMain(import.meta.url)) {
  const [, file = "", ...args] = process.argv.slice(2);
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
