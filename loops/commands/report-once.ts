// A report to the user that a program files by itself (`risa ask --report … --once <key>`), once under its key however
// often it is told, and how a command of this folder is run beside its caller for a project.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { asksDirOf } from "../attention/door.ts";
import { CONFIG_NAME, configIn } from "../config/config.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

/** How long each command may take. */
const LIMIT_MS = 40_000;

/** The project told, by its main checkout, the environment its commands get, and what ends them. */
export type Told = { main: string; env: NodeJS.ProcessEnv; stop?: AbortSignal };

/** ENV for the commands of the project whose main checkout is MAIN: no other project's config or folders are in it. */
export function projectEnv(main: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const its: NodeJS.ProcessEnv = { ...env, RISA_CONFIG: configIn(main) ?? join(main, CONFIG_NAME) };
  for (const name of ["RISA_ASKS_DIR", "RISA_MESSAGES_DIR", "RISA_SESSIONS_DIR"]) delete its[name];
  return { ...its, RISA_ASKS_DIR: asksDirOf(main, its) };
}

/**
 * Runs SCRIPT, a command of this folder, with ARGS in TOLD's project; throws saying why it failed. It runs
 * beside its caller, whose own work it doesn't hold up, in a process group of its own: at its limit, or once told to
 * stop, the whole group gets a TERM at once, a hub call it waits in too, and nothing of it holds this process any more.
 */
export async function runCommand(script: string, args: string[], { main, env, stop }: Told): Promise<void> {
  stop?.throwIfAborted();
  const child = spawn(process.execPath, [...TS_HOOK_ARGS, join(import.meta.dirname, script), ...args], {
    cwd: main,
    env,
    detached: true,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let said = "";
  child.stderr.setEncoding("utf8").on("data", (d: string) => void (said += d));
  const ends = AbortSignal.any([...(stop ? [stop] : []), AbortSignal.timeout(LIMIT_MS)]);
  const [status, signal] = await new Promise<[number | null, string | null]>((done, failed) => {
    let ended = false;
    const end = () => {
      try {
        // Once it has ended its number may be another process's.
        if (!ended) process.kill(-(child.pid as number), "SIGTERM");
      } catch {
        // fallback: gone, or never started: nothing is left to stop
      }
      // What it had warned of by then is said too.
      if (said.trim()) console.error(said.trimEnd());
      child.stderr.destroy();
      child.unref();
      failed(new Error(stop?.aborted ? "stopped with the review" : `no end in ${LIMIT_MS / 1000} s`));
    };
    ends.addEventListener("abort", end, { once: true });
    child.once("exit", () => void (ended = true));
    child.once("error", (e: Error) => {
      ends.removeEventListener("abort", end);
      failed(e);
    });
    child.once("close", (code: number | null, sig: string | null) => {
      ends.removeEventListener("abort", end);
      done([code, sig]);
    });
  });
  if (status !== 0) {
    const lines = said.trim().split("\n");
    // A crash ends with its stack and node's version: its own line says more.
    const line = lines.find((l) => /^\w*Error: /.test(l)) || lines.at(-1);
    throw new Error(line || (signal ? `killed (${signal})` : `exit ${status}`));
  }
  // What it warned of is said here, as it would be by itself.
  if (said.trim()) console.error(said.trimEnd());
}

/** Files TEXT in TOLD's asks as a report to the user under TOPIC, once under KEY; throws saying why it couldn't. */
export const reportOnce = (told: Told, { topic, text, key }: { topic: string; text: string; key: string }) =>
  runCommand("ask-front.ts", ["ask", "--topic", topic, "--report", text, "--once", key], told);
