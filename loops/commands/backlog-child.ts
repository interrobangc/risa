// The backlog's command in a process of its own, for a front that wants one answer of it: one that fails or
// exits on a broken config costs that answer alone, and what asks for none loads no backlog.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { backlogConfig } from "./backlog-config.ts";

type Child = { status: number | null; stdout: string } | null;

/** `risa backlog ARGS` from MAIN, on the config lib.sh's backlog_run gives it; null when that can't be chosen. */
export const backlogOn = (main: string, args: string[]): Child => onBacklog(main, "backlog-front.ts", args);

/**
 * FILE of this folder run so on ARGS. With TIMEOUT (ms), one that runs past it is killed, its status null; what it
 * says on stderr is the caller's to show (SAYS) or dropped.
 */
export function onBacklog(
  main: string,
  file: string,
  args: string[],
  { timeout, says = false }: { timeout?: number; says?: boolean } = {},
): Child {
  const env = { ...process.env };
  try {
    const config = backlogConfig(env, main);
    if (config) {
      env.RISA_CONFIG = config;
      delete env.RISA_CONFIG_FOUND;
    }
  } catch {
    // fallback: a machine or project config that doesn't load answers nothing, as backlog_run's exit 2
    return null;
  }
  return spawnSync(process.execPath, [...TS_HOOK_ARGS, join(import.meta.dirname, file), ...args], {
    cwd: main,
    env,
    timeout,
    killSignal: "SIGKILL",
    encoding: "utf8",
    stdio: ["ignore", "pipe", says ? "inherit" : "ignore"],
    maxBuffer: 64 * 1024 * 1024,
  });
}
