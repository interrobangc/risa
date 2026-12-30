// What releases of Risa a machine's configured checkouts run, for the state tender's `dispatcher` facts: `risa db
// clear` asks them before it removes a file an older release still reads (RISA-1827). A command runs the release its
// checkout pins, a worktree's own pin before its main checkout's, else the one the `risa` link runs (pin.ts
// pinTarget); a dispatcher runs the one it was started from.
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { configIn, inboxStore, storeNameOf } from "../config/config.ts";
import { pinIn } from "../config/project-pin.ts";
import { binLink, linkedVersion } from "./link-check.ts";
import { runningRelease } from "./pin.ts";
import type { Fact } from "./state-facts.ts";
import { message } from "./tender-text.ts";

/** The release the dispatcher with command line ARGS runs, null when it doesn't run from a release's own folder. */
export function dispatcherRelease(args: string | null, home: string): string | null {
  const root = /(\/\S.*?)\/loops\/dispatch(?:\.mjs|\/main\.ts)(?:\s|$)/.exec(
    args?.replace(/^\S+\s+/, "") ?? "",
  )?.[1];
  // A folder named by its version alone: a link's target may have moved since the dispatcher started.
  return root && /^v?\d+\.\d+\.\d+/.test(basename(root)) ? runningRelease(root, home) : null;
}

/** The entries of folder DIR; none when it isn't there. */
const entries = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch (e) {
    if (["ENOENT", "ENOTDIR"].includes(String((e as NodeJS.ErrnoException).code))) return [];
    throw e;
  }
};

/** What the `risa` link runs: its version (null: no link, or one that can't be told), and whether it follows a pin: a checkout's never does. */
function linkRuns(env: Record<string, string | undefined>, home: string) {
  const link = binLink(env);
  const linked = link && linkedVersion(link);
  if (!link || !linked) return { linked: null, follows: true };
  return { linked, follows: runningRelease(dirname(dirname(realpathSync(link))), home) !== null };
}

/**
 * MAIN's other worktrees that are still there, each with the pin of its own config (null: none, or one that doesn't
 * read, where the link's release runs); one with no config of its own goes by MAIN's and is left out. By git's own
 * files, no git run: the tender asks at every scan. Throws when one's place can't be read: its pin is unknown.
 */
function worktreePins(main: string): { name: string; pin: string | null }[] {
  const admin = join(main, ".git", "worktrees");
  return entries(admin).flatMap((name) => {
    let gitdir: string;
    try {
      gitdir = readFileSync(join(admin, name, "gitdir"), "utf8").trim();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
    // Relative to its own admin folder under git's worktree.useRelativePaths.
    const top = dirname(resolve(admin, name, gitdir));
    try {
      const config = configIn(top);
      return config ? [{ name: basename(top), pin: pinIn(config) }] : [];
    } catch {
      // fallback: a config with no readable pin pins nothing, as pinTarget reads it
      return [{ name: basename(top), pin: null }];
    }
  });
}

/**
 * One `dispatcher` fact per checkout of CHECKOUTS ([project, main checkout]), whoever leads its project: { project
 * (its store name, else CHECKOUTS'), store (whether it has a private store; null: its config doesn't load), pin (its
 * config's risaVersion), linked (the `risa` link's version), follows (whether it follows a pin), worktrees (worktreePins; null: they couldn't be read),
 * up, release (the running dispatcher's; null when it can't be told) }. DISPATCHER: the scanner's.
 */
export function dispatcherFacts(
  checkouts: [string, string][],
  configs: Map<string, Record<string, any> | null | false>,
  dispatcher: (path: string) => string | null | false,
  { home, env, log }: { home: string; env: Record<string, string | undefined>; log: (line: string) => void },
): Fact[] {
  const { linked, follows } = linkRuns({ ...env, HOME: home }, home);
  return checkouts.map(([project, path]) => {
    const config = configs.get(path);
    const read = <T>(what: string, fn: () => T): T | null => {
      try {
        return fn();
      } catch (e) {
        log(`${what} of ${project} (${path}) couldn't be read, published as unknown: ${message(e)}`);
        return null;
      }
    };
    const args = read("the dispatcher", () => dispatcher(path));
    return {
      kind: "dispatcher",
      key: path,
      fact: {
        project: config ? storeNameOf(config) : project,
        store: config === false ? null : Boolean(config && inboxStore(config)),
        pin: (config && config.risaVersion) || null,
        linked,
        follows,
        worktrees: read("the worktrees", () => worktreePins(path)),
        up: args !== false,
        release: args === false ? null : dispatcherRelease(args, home),
      },
    };
  });
}
