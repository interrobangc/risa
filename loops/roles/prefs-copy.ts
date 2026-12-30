// The pulled copy of the preferences: the store's doc (prefs-home.ts) as a file in a
// worktree, so a session edits it as it edits the repo's, and saves it back in one store
// commit. Modelled on the plan's pulled copy (plan-copy.ts), with its own small helpers.
//
// `pull` writes the store's copy to `<dir>/<paths.preferences>`, adds
// `/<paths.preferences>` to the repo's `info/exclude` (once), and keeps the base, the
// store blob or "-", in the worktree's git dir (`risa-prefs.base`). A local copy that
// differs from its base is unsaved: `pull` refuses over it, `save` writes it (one store
// commit), refusing when the store's copy is no longer its base, and keeps the new
// base. With the repo home (no `inbox.planning`, or a store without the doc) the doc is
// the branch's file: `pull` writes nothing and `save` says to commit it on the branch.
// Either home's `save` first checks that every order says what carries it (orders.ts).
// `show` prints the doc by its home. A blob is git's id of the text, so no git runs in
// the store here.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { planningStore } from "../config/config.ts";
import { gitMissingPath } from "../shared/is-main.mjs";
import { markFaults } from "./orders.ts";
import type { Known } from "./orders.ts";
import { prefsHome, prefsPath, prefsText } from "./prefs-home.ts";
import { storeFor } from "../store/private-store-write.ts";

type Opts = { env?: Record<string, string | undefined>; log?: (line: string) => void };
/** What a command prints, and its exit code. */
type Result = { code: number; lines: string[] };
type Config = Record<string, any>;

/** A command on the preferences' copy refused: its message is the line to print. */
export class PrefsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrefsError";
  }
}

/** git's blob id of TEXT. */
const blob = (text: string) => {
  const body = Buffer.from(text, "utf8");
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`blob ${body.length}\0`), body]))
    .digest("hex");
};
const git = (dir: string, args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const readLocal = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);
/** The doc's path in the repo (`paths.preferences`). */
const rel = (config: Config) => config.paths.preferences as string;
const localPath = (config: Config, dir: string) => join(dir, rel(config));
const basePath = (dir: string) => resolve(dir, git(dir, ["rev-parse", "--git-path", "risa-prefs.base"]));

/** The base kept (a blob, "-": none), or null when the worktree never pulled. */
function readBase(dir: string) {
  const text = readLocal(basePath(dir));
  return text === null ? null : text.trim() || "-";
}
function writeBase(dir: string, base: string) {
  const path = basePath(dir);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${base}\n`);
}

/** Adds `/<paths.preferences>` to the repo's info/exclude, once. */
function exclude(config: Config, dir: string) {
  const path = join(resolve(dir, git(dir, ["rev-parse", "--git-common-dir"])), "info", "exclude");
  const text = readLocal(path) ?? "";
  const line = `/${rel(config)}`;
  if (text.split("\n").includes(line)) return;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${text && !text.endsWith("\n") ? "\n" : ""}${line}\n`);
}

/** Whether DIR's HEAD tracks the doc (the branch still holds the repo's copy). */
function tracked(config: Config, dir: string) {
  try {
    git(dir, ["cat-file", "-e", `HEAD:${rel(config)}`]);
    return true;
  } catch (e) {
    const why = String((e as { stderr?: unknown }).stderr ?? "").trim() || (e as Error).message;
    // A repo with no commit yet tracks nothing.
    if (!gitMissingPath(why) && !/^fatal: invalid object name '/m.test(why))
      console.error(`prefs-copy: looking for ${rel(config)} at HEAD failed: ${why.split("\n").at(-1)}`);
    return false;
  }
}

/** The doc as DIR's HEAD has it, or null where it has none. */
const committed = (config: Config, dir: string) =>
  tracked(config, dir)
    ? execFileSync("git", ["-C", dir, "show", `HEAD:${rel(config)}`], { encoding: "utf8" })
    : null;

/** Refuses TEXT, the doc after BEFORE, while an order in it doesn't say what carries it. */
function checkMarks(before: string | null, text: string, known: Known) {
  const faults = markFaults(before, text, known);
  if (faults.length)
    throw new PrefsError(["not saved: an order says what carries it", ...faults].join("\n  "));
}

/**
 * The store's copy of the doc into `<dir>/<paths.preferences>`, excluded from git, its
 * base kept. With the repo home, nothing. Refuses over a local copy that differs from
 * its base (and from the store's), and over a branch that tracks the doc.
 * CONFIG: a valid config; DIR: the worktree.
 */
export function pull(config: Config, dir: string, { env = process.env }: Opts = {}): Result {
  if (prefsHome(config, { env }) === "repo")
    return { code: 0, lines: [`nothing to pull: the repo holds the preferences (${rel(config)})`] };
  if (tracked(config, dir))
    throw new PrefsError(
      `this branch tracks ${rel(config)}, and the store holds the preferences: finish the move (backlog to-store) before pulling`,
    );
  const text = prefsText(config, dir, { env, fetch: false }) as string;
  const path = localPath(config, dir);
  const mine = readLocal(path);
  if (mine !== null && mine !== text && blob(mine) !== (readBase(dir) ?? "-"))
    throw new PrefsError(`${rel(config)} differs from the pull: save it (prefs save) or remove it first`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  exclude(config, dir);
  writeBase(dir, blob(text));
  return { code: 0, lines: [`pulled the preferences into ${path}`] };
}

/**
 * The local copy, when it differs from its base, as one store commit; refuses when the
 * store's copy is no longer the base. Keeps the new base. With the repo home (and no
 * pull), says to commit the doc on the branch. With either, refuses a doc whose orders don't
 * all say what carries them.
 * CONFIG: a valid config; DIR: the worktree; MESSAGE: the commit message; KNOWN: whether what
 * a new or changed order names is there.
 */
export function save(
  config: Config,
  dir: string,
  message: string | undefined,
  { env = process.env, log, known }: Opts & { known: Known },
): Result {
  const base = readBase(dir);
  if (base === null && prefsHome(config, { env }) === "repo") {
    const mine = readLocal(localPath(config, dir));
    if (mine !== null) checkMarks(committed(config, dir), mine, known);
    return {
      code: 0,
      lines: [`the preferences are in the repo: commit ${rel(config)} on the branch`],
    };
  }
  if (base === null) throw new PrefsError("this worktree hasn't pulled the preferences: prefs pull first");
  const text = readLocal(localPath(config, dir));
  // An unchanged copy may hold an order saved by a release that didn't ask for its mark.
  if (text !== null && blob(text) === base) checkMarks(text, text, known);
  if (text === null || blob(text) === base)
    return { code: 0, lines: ["nothing to save: the preferences are saved"] };
  const planning = planningStore(config) as { repo: string };
  const sha = storeFor(planning.repo, { env }).write(
    prefsPath(config) as string,
    (now) => {
      if ((now === null ? "-" : blob(now)) !== base)
        throw new PrefsError("the store's preferences changed since the pull: pull again and redo");
      checkMarks(now, text, known);
      return text;
    },
    message || "docs(preferences): save the preferences",
    log ? { log } : {},
  );
  writeBase(dir, blob(text));
  return {
    code: 0,
    lines: [`saved ${rel(config)} to ${planning.repo}${sha ? ` as ${sha.slice(0, 7)}` : ""}`],
  };
}

/**
 * The doc's text by its home (the store's copy, else `<root>/<paths.preferences>`),
 * exit 1 when there is none.
 * CONFIG: a valid config; ROOT: the checkout whose file a repo home reads.
 */
export function show(
  config: Config,
  root: string,
  { env = process.env }: Opts = {},
): Result & { text: string | null } {
  const text = prefsText(config, root, { env });
  return text === null
    ? { code: 1, lines: [`no preferences doc (${rel(config)})`], text }
    : { code: 0, lines: [], text };
}
