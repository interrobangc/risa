// Which checkout a folder is in, and the name its work goes by: a session's, a worktree's or `main`.
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { tickRead } from "./tick-memo.ts";

/**
 * CWD's git common dir (`git rev-parse --git-common-dir`, resolved against CWD), or null
 * outside a repo: mainCheckout and the lander folder share one read a tick.
 */
export function gitCommonDir(cwd: string = process.cwd()): string | null {
  return tickRead(`common-dir\0${cwd}`, () => {
    const r = spawnSync("git", ["rev-parse", "--git-common-dir"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (r.status !== 0) return null;
    const common = r.stdout.trim();
    return isAbsolute(common) ? common : resolve(cwd, common);
  });
}

/** The main checkout of the repo CWD is in, or null outside one: one read a dispatcher tick (RISA-4427). */
export function mainCheckout(cwd: string) {
  const common = gitCommonDir(cwd);
  return common === null ? null : dirname(common);
}

/**
 * The main checkout CWD is in (the parent of a git common dir named `.git`), else CWD itself: outside
 * a repo, or in a bare one. The lander's folder rule, in one place (RISA-5173).
 */
export function mainOrHere(cwd: string) {
  const common = gitCommonDir(cwd) ?? "";
  return common && basename(common) === ".git" ? dirname(common) : cwd;
}

/** The checkout CWD is in (its top), or null. */
function checkoutTop(cwd: string) {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** The checkout CWD is in (its top, a realpath), or null. */
export function checkoutOf(cwd: string) {
  const top = checkoutTop(cwd);
  return top ? realpathSync(top) : null;
}

/**
 * Whose job it is: the session's name, else the worktree's (CWD is the checkout's top,
 * MAIN the main checkout's), else `main`.
 */
export function ownerOf(env: Record<string, string | undefined>, cwd: string, main: string) {
  const name = env.RISA_SESSION_NAME?.trim();
  if (name) return name;
  if (cwd && main && resolve(cwd) !== resolve(main)) return basename(cwd);
  return "main";
}

/**
 * What a job's id is named after: the linked worktree's name when CWD (the checkout's
 * top) is one (not MAIN), else the owner (RISA-1361).
 */
export function idNameOf(env: Record<string, string | undefined>, cwd: string, main: string) {
  if (cwd && main && resolve(cwd) !== resolve(main)) return basename(cwd);
  return ownerOf(env, cwd, main);
}

/** The caller's owner. */
export function callerOwner(env: Record<string, string | undefined>, cwd: string) {
  const top = checkoutTop(cwd);
  const main = mainCheckout(cwd);
  return ownerOf(env, top ? realpathSync(top) : "", main ? realpathSync(main) : "");
}

/** The name the caller's job ids take. */
export function callerIdName(env: Record<string, string | undefined>, cwd: string) {
  const top = checkoutTop(cwd);
  const main = mainCheckout(cwd);
  return idNameOf(env, top ? realpathSync(top) : "", main ? realpathSync(main) : "");
}

/** The commit CWD's checkout has checked out (`HEAD`), or null outside a repo. */
export function headCommit(cwd: string) {
  const r = spawnSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}
