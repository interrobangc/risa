// The session a failed launch left running (RISA-4610): a launch killed at its time limit may have
// started its session and never written the record, so nothing knows it is there. findLaunched has
// the programs look for one (the providers' findLaunch) and adds what its record needs beside.
import { existsSync, realpathSync } from "node:fs";
import { findLaunch } from "../providers/door.ts";
import type { LaunchFound } from "../providers/door.ts";
import { processTable } from "../shared/processes.ts";
import { accountDirs, defaultHome, stopDirs } from "./headless.ts";
import { launchFolder, readRecords } from "./record.ts";

export type { LaunchFound };

/** The marks of an earlier end, cleared as session.sh clears them at a start. */
export const STARTED = {
  ended: undefined,
  exit: undefined,
  bye: undefined,
  removing: undefined,
  selfEnded: undefined,
  idleEnd: undefined,
  rotating: undefined,
  lander: undefined,
  plain: undefined,
  // A former launch's: what was found says its own.
  chat: undefined,
  headless: true,
};

/**
 * The session NAME's launch in DIR (its worktree) left running, its records in SESSIONS. SINCE: when the
 * launch began (ms), for a DIR other sessions work in too: only one begun since that no record names is it,
 * or, for a dead session opened again, the conversation OWN it had (null: none known) and no other.
 */
export function findLaunched(
  sessions: string,
  name: string,
  dir: string,
  since?: number,
  own?: string | null,
): LaunchFound {
  try {
    // NAME's own record may be this launch's, written just before it was cut off.
    const others = () => readRecords(sessions).filter((r) => r.name !== name);
    const taken = () => new Set(others().map((r) => String(r.record.sessionId ?? "")));
    const found = findLaunch({
      name,
      cwd: existsSync(dir) ? realpathSync(dir) : dir,
      files: launchFolder(sessions),
      homes: stopDirs(process.env.CLAUDE_CONFIG_DIR, accountDirs(), defaultHome()),
      table: processTable(),
      ...(since === undefined ? {} : { among: { since, taken: taken(), own } }),
    });
    return found.state === "live" ? { ...found, fields: { ...STARTED, ...found.fields, dir } } : found;
  } catch (e) {
    return { state: "unknown", cause: e instanceof Error ? e.message : String(e) };
  }
}
