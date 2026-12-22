// The session a failed launch left running (RISA-4610): a launch killed at its time limit may have
// started its session and never written the record, so nothing knows it is there. findLaunched has
// the programs look for one (the providers' findLaunch) and adds what its record needs beside.
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { defaultHome } from "../config/host.ts";
import { findLaunch } from "../providers/door.ts";
import type { LaunchFound } from "../providers/door.ts";
import { processTable } from "../shared/processes.ts";
import { accountDirs, headlessSettingsFile, stopDirs } from "./headless.ts";

export type { LaunchFound };

/** The marks of an earlier end, cleared as session.sh clears them at a start. */
const STARTED = {
  ended: undefined,
  exit: undefined,
  bye: undefined,
  removing: undefined,
  selfEnded: undefined,
  rotating: undefined,
  lander: undefined,
  plain: undefined,
  headless: true,
};

/** The session NAME's launch in DIR (its worktree) left running, its records in SESSIONS. */
export function findLaunched(sessions: string, name: string, dir: string): LaunchFound {
  try {
    const found = findLaunch({
      name,
      cwd: existsSync(dir) ? realpathSync(dir) : dir,
      files: join(sessions, ".headless"),
      settingsFile: headlessSettingsFile(sessions, name),
      homes: stopDirs(process.env.CLAUDE_CONFIG_DIR, accountDirs(), defaultHome()),
      table: processTable(),
    });
    return found.state === "live" ? { ...found, fields: { ...STARTED, ...found.fields, dir } } : found;
  } catch (e) {
    return { state: "unknown", cause: e instanceof Error ? e.message : String(e) };
  }
}
