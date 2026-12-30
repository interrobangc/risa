// `git init` for the test fixtures that run git through spawnSync, which never
// throws: a failed init (an old git rejects `-b`) stops the fixture there, before a
// later git command can run in a folder that is no repo of its own, so walks up to
// whatever repo holds it. And an old git for the tests that show it (test-support/old-git.sh),
// first on PATH, that rejects `init -b` as git 2.24 does and records every call.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The fixtures' git identity: the one the core's test setup names in the test home's global
 * config (test-env.mjs hermeticEnv's `gitIdentity`), never the machine's (RISA-2478), and for a
 * test's env that names it outright (`{ ...env, ...GIT_IDENTITY }`).
 */
export const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: "Sam Gardener",
  GIT_AUTHOR_EMAIL: "sam@example.test",
  GIT_COMMITTER_NAME: "Sam Gardener",
  GIT_COMMITTER_EMAIL: "sam@example.test",
};

const OLD_GIT = new URL("./old-git.sh", import.meta.url).pathname;

/**
 * Runs `git init ARGS` (spawnSync's OPTIONS) and returns its result; throws, naming
 * the init, when it fails.
 * @param {string[]} args
 * @param {import("node:child_process").SpawnSyncOptions} [options]
 */
export function gitInit(args, options = {}) {
  const r = spawnSync("git", ["init", ...args], { encoding: "utf8", ...options });
  if (r.status !== 0) {
    const why = r.error ? r.error.message : `exit ${r.status}`;
    const said = String(r.stderr ?? "").trim();
    throw new Error(`git init ${args.join(" ")} failed (${why})${said ? `: ${said}` : ""}`);
  }
  return r;
}

/**
 * Runs FN with test-support/old-git.sh first on PATH as `git` (it rejects `init -b` with exit 129
 * and succeeds at anything else), then puts PATH back. Returns what FN threw (or
 * undefined) and the stub's calls, one argument string each. The stub is a link to
 * the one checked-in script, not a new file each time: a first exec of a new file
 * can cost seconds where the OS scans it.
 * @param {() => unknown} fn
 */
export function withOldGit(fn) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "old-git-")));
  const log = join(dir, "calls");
  symlinkSync(OLD_GIT, join(dir, "git"));
  const saved = { PATH: process.env.PATH, RISA_OLD_GIT_LOG: process.env.RISA_OLD_GIT_LOG };
  process.env.PATH = `${dir}:${saved.PATH}`;
  process.env.RISA_OLD_GIT_LOG = log;
  /** @type {any} */ let error;
  try {
    fn();
  } catch (e) {
    error = e;
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  const calls = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  rmSync(dir, { recursive: true, force: true });
  return { error, calls };
}

/** The urls of REPO's remotes, to fetch from or push to, read from its config with no git started: a fixture's guard on every test. */
export const remoteUrls = (/** @type {string} */ repo) =>
  Array.from(
    readFileSync(join(repo, ".git/config"), "utf8").matchAll(/^\s*(?:push)?url = (.*)$/gim),
    (m) => m[1],
  );

/** REF's commit in the git folder DIR, or "" for none. Refs kept as a table are no files: it throws. */
function lookUp(/** @type {string} */ dir, /** @type {string} */ ref) {
  if (existsSync(join(dir, "reftable"))) throw new Error(`${dir} keeps its refs in a table, not in files`);
  const loose = join(dir, ref);
  if (existsSync(loose)) {
    const text = readFileSync(loose, "utf8").trim();
    return text.startsWith("ref: ") ? lookUp(dir, text.slice(5)) : text;
  }
  const packed = join(dir, "packed-refs");
  const lines = existsSync(packed) ? readFileSync(packed, "utf8").split("\n") : [];
  return lines.find((l) => l.endsWith(` ${ref}`))?.split(" ")[0] ?? "";
}

/**
 * The commit REF (a full name, or HEAD) of the git folder DIR points at, read from its files with no
 * git started (RISA-3698); throws for none, so that two missing refs never read as the same commit (RISA-5967).
 * @param {string} dir @param {string} ref @returns {string}
 */
export function refIn(dir, ref) {
  const sha = lookUp(dir, ref);
  if (!sha) throw new Error(`no ${ref} in ${dir}`);
  return sha;
}

/** Whether the git folder DIR has REF, read as refIn reads it. */
export const hasRef = (/** @type {string} */ dir, /** @type {string} */ ref) => lookUp(dir, ref) !== "";
