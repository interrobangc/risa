// What the release cycle (sessions/release-cycle.ts) is handed: the release a repo's sessions are cycled
// onto, its landings' folder, and whether a landing runs under a session.
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { ConfigError, configIn, loadConfig } from "../config/config.ts";
import { landingUnder } from "../dispatch/drain-core.ts";
import { binLink, linkedVersion } from "../fleet/door.ts";
import {
  JournalDown,
  foreignLanding,
  journalOf,
  landingDirOf,
  landingPids,
} from "../landing/journal-store.ts";
import type { Journal } from "../landing/journal-store.ts";
import { processTable } from "../shared/processes.ts";

type Env = Record<string, string | undefined>;

/**
 * The tool folder a cycle targets for MAIN: for a repo whose config pins no risaVersion,
 * the folder the machine's `risa` link runs (its bin/risa's parent), when that resolves to
 * a release; else FALLBACK (launchBin's folder: the pinned release, or the dispatcher's).
 */
export function cycleTarget({
  main,
  fallback,
  env = process.env,
}: {
  main: string;
  fallback: string;
  env?: Env;
}): string {
  try {
    const path = configIn(main);
    if (!path || loadConfig({ path, env }).config.risaVersion) return fallback;
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    return fallback;
  }
  const link = binLink(env);
  if (!link || !linkedVersion(link)) return fallback;
  try {
    return dirname(dirname(realpathSync(link)));
  } catch {
    return fallback; // fallback: the link went away since its version was read
  }
}

/**
 * MAIN's landings as a cycle is handed them. The folder is never another project's (RISA-4216): the
 * sessions a cycle opens read it. JOURNAL: the project's unless given (tests).
 */
export function cycleLandings({
  main,
  env = process.env,
  landingDir = foreignLanding(env, main) ? join(main, ".loops", ".landing") : landingDirOf(main, env),
  journal,
}: {
  main: string;
  env?: Env;
  landingDir?: string;
  journal?: Journal;
}): { landingDir: string; landingBusy: (pid: number) => boolean } {
  // A journal, or a process list, that can't be read is "a landing may be under way" (RISA-4186).
  const landingBusy = (pid: number) => {
    let pids: Set<number>;
    try {
      const own = { ...env, RISA_LANDING_DIR: landingDir };
      pids = landingPids((journal ?? journalOf({ env: own, root: join(main, ".loops") })).list());
    } catch (e) {
      if (!(e instanceof JournalDown)) throw e;
      console.error(
        `release-cycle: the landing journal couldn't be read (${e.message}): a landing may be under way`,
      );
      return true;
    }
    try {
      return landingUnder(pid, processTable(), pids);
    } catch (e) {
      console.error(`release-cycle: reading the process table failed: ${String(e)}`);
      return true;
    }
  };
  return { landingDir, landingBusy };
}
