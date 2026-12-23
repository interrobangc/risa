// The backlog's command in a process of its own, for a front that wants one answer of it: one that fails or
// exits on a broken config costs that answer alone, and what asks for none loads no backlog.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { backlogConfig } from "./backlog-config.ts";

/** `risa backlog ARGS` from MAIN, on the config lib.sh's backlog_run gives it; null when that can't be chosen. */
export function backlogOn(main: string, args: string[]): { status: number | null; stdout: string } | null {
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
  return spawnSync(
    process.execPath,
    [...TS_HOOK_ARGS, join(import.meta.dirname, "backlog-front.ts"), ...args],
    {
      cwd: main,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    },
  );
}
