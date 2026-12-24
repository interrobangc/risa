// Which code a dispatcher runs (cut from base.ts): the hash of the tool's code, the release the `risa`
// link runs now, whether a dispatcher's code is stale against it, and the main checkout. Light: the door
// loads it at once. The hash a dispatcher started with is launch-bin.ts's (CODE_AT_START), never here: it is
// read as the dispatcher loads.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { MACHINE_DIR } from "../config/machine.ts";

/** The loops folder (this file is one folder deeper, in loops/dispatch/). */
export const HERE = join(import.meta.dirname, "..");

/** The main checkout: the first worktree of the repo this file is in. */
export function mainCheckout(from?: string) {
  // The repo lib.sh found for this command (RISA_MAIN), else the one this file is in.
  if (!from && process.env.RISA_MAIN) return process.env.RISA_MAIN;
  return execFileSync("git", ["-C", from ?? HERE, "worktree", "list", "--porcelain"], { encoding: "utf8" })
    .split("\n")[0]
    .replace(/^worktree /, "");
}

/** What the hash reads of a folder entry. */
type Entry = { name: string; isDirectory(): boolean };

/** The folders whose code files' hash says which dispatcher runs. */
const CODE_DIRS = ["loops", "backlog"];

/** A code file for the hash: a module or a TypeScript file, never a test, a fixture or a declaration file. */
const isCodeFile = (f: string) =>
  /\.(mjs|ts)$/.test(f) &&
  !/\.test\.(mjs|ts)$/.test(f) &&
  !/-fixture\.(mjs|ts)$/.test(f) &&
  !f.endsWith(".d.ts");

/**
 * The hash of the dispatcher's code under ROOT (a checkout): every code file (isCodeFile)
 * directly in each of CODE_DIRS, then those directly in each of its code folders, in name
 * order: a folder, never node_modules, holding at least one TypeScript code file (the rule
 * by which test-loops-files.mjs copyLoopsFolders picks one), or shared/, then the TypeScript code
 * files directly in each folder inside it (loops/providers/adapters/). Each file by its path from
 * ROOT and its content; with no code folder, the flat files' hash. Null when it can't be read.
 */
export function codeHash(root: string) {
  try {
    const h = createHash("sha256");
    const add = (path: string) =>
      h
        .update(`${path}\0`)
        .update(readFileSync(join(root, path)))
        .update("\0");
    for (const d of CODE_DIRS) {
      const entries = readdirSync(join(root, d), { withFileTypes: true });
      const names = entries
        .filter((e: Entry) => !e.isDirectory() && isCodeFile(e.name))
        .map((e: Entry) => e.name)
        .sort();
      for (const f of names) add(`${d}/${f}`);
      const folders = entries
        .filter((e: Entry) => e.isDirectory() && e.name !== "node_modules")
        .map((e: Entry) => e.name)
        .sort();
      for (const sub of folders) {
        const inner = readdirSync(join(root, d, sub), { withFileTypes: true })
          .filter((e: Entry) => !e.isDirectory() && isCodeFile(e.name))
          .map((e: Entry) => e.name)
          .sort();
        if (sub !== "shared" && !inner.some((f: string) => f.endsWith(".ts"))) continue;
        for (const f of inner) add(`${d}/${sub}/${f}`);
        // A context's own folders of TypeScript (loops/providers/adapters/) count too.
        for (const deep of readdirSync(join(root, d, sub), { withFileTypes: true })
          .filter((e: Entry) => e.isDirectory() && e.name !== "node_modules")
          .map((e: Entry) => e.name)
          .sort())
          for (const f of readdirSync(join(root, d, sub, deep)).sort())
            if (f.endsWith(".ts") && isCodeFile(f)) add(`${d}/${sub}/${deep}/${f}`);
      }
    }
    return h.digest("hex").slice(0, 12);
  } catch (e) {
    // fallback: a code folder this root lacks (a partial copy), or a file gone mid-read
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`base: hashing the code under ${root} failed: ${(e as Error).message}`);
    return null;
  }
}

/** A path with its symlinks resolved, when it exists. */
const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch (e) {
    // fallback: no such path, so nothing to resolve
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`base: resolving ${p} failed: ${(e as Error).message}`);
    return resolve(p);
  }
};

/**
 * The tool folder the `risa` on PATH runs from now, asked of bin/risa itself
 * (`risa --root` prints the folder its own link resolution found), so a moved
 * install link is seen; null when no `risa` answers with one.
 */
export function linkedRoot(env = process.env) {
  try {
    const out = execFileSync("risa", ["--root"], {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    }).trim();
    return out && !out.includes("\n") && isAbsolute(out) ? out : null;
  } catch (e) {
    // fallback: no `risa` on PATH
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`base: risa --root failed: ${(e as Error).message}`);
    return null;
  }
}

/**
 * Whether a dispatcher whose code is in OWN follows the `risa` link: it runs from
 * a release install (a folder of HOME/.risa/releases) or from the folder the link
 * (LINKED: linkedRoot's) resolves to now. A checkout elsewhere follows its own code.
 */
export function followsLink(own: string, linked: string | null, home: string = homedir()) {
  const o = real(own);
  return (linked !== null && real(linked) === o) || dirname(o) === real(join(home, MACHINE_DIR, "releases"));
}

/** The folder a dispatcher compares and re-execs into: the link's when it follows one that answers, else its own. */
export const codeTarget = (own: string, follows: boolean | undefined, linked: string | null) =>
  follows && linked ? linked : own;

/**
 * The staleness check between ticks: the target folder (codeTarget, the link read
 * now when FOLLOWS), its code's hash, whether that differs from STARTED, and the
 * dispatch.mjs a re-exec runs.
 */
export function staleness({
  started,
  own,
  follows,
  env = process.env,
}: {
  started: string | null;
  own: string;
  follows: boolean;
  env?: NodeJS.ProcessEnv;
}) {
  const root = codeTarget(own, follows, follows ? linkedRoot(env) : null);
  const hash = codeHash(root);
  return { root, hash, stale: staleCode(started, hash), script: join(root, "loops", "dispatch.mjs") };
}

/** Stale: both hashes known and different (an unreadable one is never stale). */
export const staleCode = (started: string | null | undefined, now: string | null) =>
  Boolean(started && now && started !== now);
