// A configured project with no checkout is cloned (RISA-4170): the user's two entries are the yes. The
// machine config lists the checkout (`work: true`), and a file of the user's on the machine,
// ~/.risa/clone-urls.json, gives that path's git URL:
//
//   { "/Users/pat/git/fleet/acme": "git@example.com:pat/acme.git" }
//
// The URL is a file of its own, never a machine.json key: an older release's parser refuses a repo
// key it doesn't know, so a `url` there would make the machine config unreadable to a project pinned
// to it. Nobody is asked about the clone's Claude hooks, as `risa workspace add` asks: nobody is
// there, and listing the project twice is the answer.
//
// - cloneUrls(env): the file's paths and URLs. A missing file is none; a broken one is none and a `problem`.
// - cloneConfigured(path, url): clone into a holding folder under ~/.risa/incoming and rename it to
//   PATH, so a failed or cut-off clone leaves nothing there. A folder already at PATH: nothing is done.
// - the tries (~/.risa/clone-tries.json): when a path's clone last failed and whether that was
//   reported, so the sweep tries again no sooner than RETRY_MS on and reports once.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { cacheDir } from "../store/live-backend.ts";

type Env = NodeJS.ProcessEnv;

export const CLONE_URLS_FILE = "clone-urls.json";
export const CLONE_TRIES_FILE = "clone-tries.json";
/** How long after a failed clone the next one waits. */
export const RETRY_MS = 60 * 60_000;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Where the user's URL file is: beside the machine config's default, in the account's ~/.risa. */
export const cloneUrlsPath = (env: Env = process.env) =>
  join(env.HOME || homedir(), ".risa", CLONE_URLS_FILE);

/**
 * The checkout paths the user gave a git URL (resolved), from cloneUrlsPath. A missing file is no URLs.
 * One that isn't an object of strings is no URLs and a `problem` line for the caller to say.
 */
export function cloneUrls(env: Env = process.env): { urls: Record<string, string>; problem: string | null } {
  const file = cloneUrlsPath(env);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { urls: {}, problem: null };
    return { urls: {}, problem: `${file} can't be read (${message(e)}): no project is cloned` };
  }
  const broken = (why: string) => ({ urls: {}, problem: `${file} ${why}: no project is cloned` });
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return broken(`isn't JSON (${message(e)})`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    return broken("isn't an object of checkout paths and their git URLs");
  const urls: Record<string, string> = {};
  for (const [path, url] of Object.entries(data)) {
    if (typeof url !== "string" || !url.trim()) return broken(`gives ${path} no URL`);
    urls[resolve(path)] = url.trim();
  }
  return { urls, problem: null };
}

export type Cloned = { cloned: true } | { cloned: false; why: string | null };

/**
 * Clone URL to PATH: into a holding folder of this call's own under ~/.risa/incoming, then one rename.
 * `cloned: false` with no `why`: a folder is already at PATH, and nothing was done. With a `why`: the
 * clone failed, and nothing is left at PATH or in the holding folder. Never throws.
 */
export function cloneConfigured(
  path: string,
  url: string,
  { env = process.env }: { env?: Env } = {},
): Cloned {
  const dest = resolve(path);
  if (existsSync(dest)) return { cloned: false, why: null };
  const fail = (why: string): Cloned => ({ cloned: false, why });
  let own = "";
  const drop = () => own && rmSync(own, { recursive: true, force: true });
  try {
    const incoming = join(env.HOME || homedir(), ".risa", "incoming");
    mkdirSync(incoming, { recursive: true });
    let up = dirname(dest);
    while (!existsSync(up) && dirname(up) !== up) up = dirname(up);
    if (statSync(incoming).dev !== statSync(up).dev)
      return fail(`${incoming} is on another filesystem than ${dest} (the clone goes in by a rename)`);
    own = mkdtempSync(join(incoming, `${basename(dest)}-`));
    const hold = join(own, basename(dest));
    const clone = spawnSync("git", ["clone", "--quiet", url, hold], {
      env: { ...env, GIT_TERMINAL_PROMPT: "0" },
      encoding: "utf8",
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 10 * 60_000,
    });
    if (clone.status !== 0) {
      drop();
      const said = (clone.stderr || String(clone.error ?? "")).trim().split("\n").pop() ?? "";
      return fail(`git clone ${url} failed: ${said || `exit ${clone.status ?? "none"}`}`);
    }
    mkdirSync(dirname(dest), { recursive: true });
    if (existsSync(dest)) {
      drop();
      return { cloned: false, why: null };
    }
    renameSync(hold, dest);
    drop();
    return { cloned: true };
  } catch (e) {
    try {
      drop();
    } catch {
      // fallback: the holding folder is this call's own, under ~/.risa/incoming; the failure below is what is told
    }
    return fail(message(e));
  }
}

/** A path's last failed clone: when, why, and whether it was reported. */
export type CloneTry = { at: number; why: string; told: boolean };
export type CloneTries = Record<string, CloneTry>;

const triesPath = (env: Env) => join(cacheDir(env), CLONE_TRIES_FILE);

/**
 * The failed clones kept on this machine. A missing file is none; one that can't be read or isn't an object
 * is none too, with a `problem` line for the caller to say (every clone is then due, the safe reading).
 */
export function readCloneTries(env: Env = process.env): { tries: CloneTries; problem: string | null } {
  const file = triesPath(env);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { tries: {}, problem: null };
    return {
      tries: {},
      problem: `${file} can't be read (${message(e)}): every configured clone is tried now`,
    };
  }
  try {
    const data = JSON.parse(text);
    if (data && typeof data === "object" && !Array.isArray(data)) return { tries: data, problem: null };
  } catch {
    // fallback: said in the problem below, as a file that parses to something else is
  }
  return { tries: {}, problem: `${file} isn't a record of tries: every configured clone is tried now` };
}

/** Keep TRIES (an empty record removes the file). */
export function writeCloneTries(tries: CloneTries, env: Env = process.env): void {
  const file = triesPath(env);
  if (!Object.keys(tries).length) return rmSync(file, { force: true });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(tries, null, 2)}\n`);
}

/** Whether a clone last tried as PREV says (none: never failed) is due at NOW. Pure. */
export const cloneDue = (prev: CloneTry | undefined, now: number): boolean =>
  !prev || now - prev.at >= RETRY_MS;
