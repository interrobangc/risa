// What stack-front.ts reads of a worktree for gc and reclaim (build's gcCandidate, reclaimClass): its git
// facts, what holds a merged slice, whether its server listens, its caches and their sizes. Each read is the
// one commands/gc.sh, reclaim.sh and stack-lib.sh made; whether a slice is merged is the inventory's and
// tidy's reading (build's sliceMerged), a branch's parent the config's.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { sliceMerged, stackRules } from "../build/door.ts";
import { branchKinds } from "../config/config.ts";
import { captured } from "./rm-read.ts";
import { isDir } from "./stack-read.ts";

type Env = NodeJS.ProcessEnv;

const HERE = import.meta.dirname;

const git = (dir: string, args: string[], env: Env) => {
  const r = spawnSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "ignore"],
  });
  return { ok: r.status === 0, out: captured(r.stdout ?? "") };
};

/** A worktree's git facts for gc and reclaim: its branch ("" when git can't say), what it merges into, and whether its PRD branch merged it. */
export function worktreeOf(dir: string, env: Env) {
  const read = git(dir, ["branch", "--show-current"], env);
  const branch = read.ok ? read.out : "";
  const slice = branchKinds().sliceOf(branch);
  const parent = branchKinds().parentOf(branch);
  return {
    branch,
    parent,
    topic: slice?.topic ?? "",
    merged: slice !== null && sliceMerged(dir, parent, env),
  };
}

/** What holds a merged slice's worktree (build's gcHeld), "" for nothing: its tip in TRUNK, then its topic's outstanding runs. */
export function heldOf(dir: string, topic: string, trunk: string, env: Env): string {
  return stackRules().gcHeld({
    landed: git(dir, ["merge-base", "--is-ancestor", "HEAD", trunk], env).ok,
    runs() {
      const r = spawnSync(process.execPath, [join(HERE, "../../ci/outstanding.mjs"), topic, dir], {
        encoding: "utf8",
        env,
        stdio: ["ignore", "pipe", "ignore"],
      });
      return { status: r.status, out: captured(r.stdout ?? "") };
    },
  });
}

/** Whether the worktree has uncommitted changes; git failing says none. */
export const dirtyOf = (dir: string, env: Env): boolean =>
  git(dir, ["status", "--porcelain"], env).out !== "";

/** Whether git tracks anything under PATH of the worktree. */
export const trackedIn = (dir: string, path: string, env: Env): boolean =>
  git(dir, ["ls-files", path], env).out !== "";

/** Whether something listens on PORT: lsof's word, else (no lsof, as on some Linux machines) ss's. */
export function listens(port: string, env: Env): boolean {
  const run = (cmd: string, args: string[]) =>
    spawnSync(cmd, args, { encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] });
  const lsof = run("lsof", ["-nP", `-tiTCP:${port}`, "-sTCP:LISTEN"]);
  if ((lsof.error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT")
    return (lsof.stdout ?? "").trim() !== "";
  return /pid=[0-9]+/.test(run("ss", ["-Hltnp", `sport = :${port}`]).stdout ?? "");
}

/** A path's size in KB as `du -sk` says it, "" when du says nothing. */
export function duKb(path: string, env: Env): string {
  const r = spawnSync("du", ["-sk", path], { encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] });
  const first = (r.stdout ?? "").split("\n")[0] ?? "";
  if (!first) return "";
  // awk's `$1 + 0`: the number the first field starts with, 0 for none.
  return String(Number.parseFloat(first.trim().split(/\s+/)[0] ?? "") || 0);
}

/** The names in a folder a shell's `*` gives: none hidden, in byte order; none when it can't be listed. */
function starred(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name: string) => !name.startsWith("."))
      .sort();
  } catch {
    // fallback: not a folder, or not one it may list: the glob matched nothing there
    return [];
  }
}

/** A worktree's Vite caches there are: its own, then each two folders down (a workspace package's). */
export function vitesOf(dir: string): string[] {
  const own = `${dir}/node_modules/.vite`;
  const down = starred(dir).flatMap((a) =>
    starred(`${dir}/${a}`).map((b) => `${dir}/${a}/${b}/node_modules/.vite`),
  );
  return [own, ...down].filter(isDir);
}
