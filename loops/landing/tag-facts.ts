// What the tag proposal's steps read: git's tags and landings, the ship that runs, the backlog's items.
//
//   shipHeld(dir)         `{ version, pid }` while DIR's ship lock names a live pid, or a dead
//                         ship's live `hook=<pid>` (pid: the hook's) (an empty or unparsable lock
//                         too, as takeLock treats it), else null
//   newestOriginTag(git)  origin's newest `v*` tag (the local tags with no `origin`), null, or
//                         "unknown" when origin can't be read
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { readBacklog } from "../../backlog/door.ts";
import { type backlogIds } from "../config/config.ts";
import { compareVersions, versionParts } from "../shared/versions.ts";
import { pidAlive } from "./line-hold.ts";
import { lockHolder } from "./ship-record.ts";

/** A git runner: the args, its stdout. */
export type Git = (args: string[]) => string;
/** How long one git call in the dispatcher's tick may run: origin's lookup must not hold the tick. */
export const GIT_BOUND_MS = 10_000;

/**
 * The tick's git runner in CWD: killed past BOUNDMS (it throws, so a hung origin or credential
 * helper reads as an unread origin), and never prompting for credentials.
 */
export const boundedGit =
  (cwd: string, boundMs = GIT_BOUND_MS): Git =>
  (args) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: boundMs,
      killSignal: "SIGKILL",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
/** A backlog item as the proposal reads it. */
export type BacklogItem = {
  id: string;
  type?: string;
  title?: string;
  notify?: string;
  prd?: string;
  commit?: string;
  status?: string;
  archived?: boolean;
};

/** The project's backlog items, the archive's too, as `risa ship` reads them. */
export function backlogItems(config: Record<string, any>, main: string): BacklogItem[] {
  const read = readBacklog(config, main, { archived: true });
  return [...read.items(), ...read.archivedItems()];
}

/** The project's finished topics: the archive's, and the rows marked done that aren't there yet. */
export function doneTopics(config: Record<string, any>, main: string): string[] {
  const read = readBacklog(config, main, { archived: true, wanted: "none" });
  const done = read.topics().filter((t) => t.flags.includes("done"));
  return [...read.archivedTopics(), ...done].map((t) => t.topic);
}

/**
 * The running ship in DIR (the ships folder): `{ version, pid }` while its `.lock` (ship-record.ts
 * takeLock's `<pid> <version> [hook=<pid>]` line) names a live pid, or names a dead ship whose
 * `hook=<pid>` is live (pid: the hook's; takeLock refuses then too, RISA-1097, RISA-3861); an
 * empty or unparsable lock is held too (pid 0), as takeLock treats it; a missing lock, or one
 * whose pid and hook (if any) are dead, is none.
 */
export function shipHeld(dir: string): { version: string; pid: number } | null {
  const holder = lockHolder(join(dir, ".lock"));
  if (!holder) return null;
  const { pid, version, hook } = holder;
  if (!holder.valid) return { version, pid: 0 };
  if (pidAlive(pid)) return { version, pid };
  return pidAlive(hook) ? { version, pid: hook } : null;
}

/** The newest `v*` tag merged into REF, or null. */
export function newestTag(git: Git, ref: string) {
  const tags = git(["tag", "--list", "v*", "--merged", ref])
    .split("\n")
    .map((t) => t.trim())
    .filter((t) => versionParts(t));
  return tags.sort(compareVersions).at(-1) ?? null;
}

/** The ids a landing names: those in the subjects of REF's first-parent commits since TAG. */
export function namedByLanding(git: Git, tag: string, ref: string, ids: ReturnType<typeof backlogIds>) {
  const subjects = git(["log", "--first-parent", "--format=%s", `${tag}..${ref}`, "--"]);
  const found = subjects.matchAll(new RegExp(`\\b${ids.lookupPattern}\\b`, "gi"));
  return new Set([...found].map((m) => ids.normalize(m[0])));
}

/**
 * Each id's landing time (ms): the newest first-parent commit on REF since TAG naming it;
 * failing that, the newest commit naming it.
 */
export function landedAt(
  git: Git,
  tag: string,
  ref: string,
  wanted: string[],
  ids: ReturnType<typeof backlogIds>,
) {
  const find = new RegExp(`\\b${ids.lookupPattern}\\b`, "gi");
  const at = new Map<string, number>();
  for (const firstParent of [true, false]) {
    const log = git([
      "log",
      ...(firstParent ? ["--first-parent"] : []),
      "--format=%ct%x09%s",
      `${tag}..${ref}`,
      "--",
    ]);
    for (const line of log.split("\n")) {
      const tab = line.indexOf("\t");
      if (tab < 0) continue;
      const when = Number(line.slice(0, tab)) * 1000;
      for (const m of line.slice(tab + 1).matchAll(find)) {
        const id = ids.normalize(m[0]);
        if (wanted.includes(id) && !at.has(id)) at.set(id, when);
      }
    }
    if (wanted.every((id) => at.has(id))) break;
  }
  return at;
}

/**
 * Origin's newest `v*` tag (`release/ship` tags before it pushes, so a local tag alone isn't a
 * ship), or the local tags' with no `origin` remote; null with none; "unknown" when origin
 * can't be read, a timed-out lookup included.
 */
export function newestOriginTag(git: Git): string | null | "unknown" {
  let refs: string[];
  let hasOrigin = true;
  try {
    git(["remote", "get-url", "origin"]);
  } catch {
    // fallback: no origin remote, so the local tags are the record
    hasOrigin = false;
  }
  if (hasOrigin) {
    try {
      refs = git(["ls-remote", "--tags", "origin", "refs/tags/v*"])
        .split("\n")
        .map((l) => (l.split("\t")[1] ?? "").replace(/^refs\/tags\//, "").replace(/\^\{\}$/, ""));
    } catch {
      // fallback: unread origin; the caller says so in one line and keeps the ship
      return "unknown";
    }
  } else refs = git(["tag", "--list", "v*"]).split("\n");
  return (
    refs
      .map((t) => t.trim())
      .filter((t) => versionParts(t))
      .sort(compareVersions)
      .at(-1) ?? null
  );
}

/** Whether a `v*` tag at or above VERSION is on origin (newestOriginTag), or "unknown". */
export function tagged(git: Git, version: string): boolean | "unknown" {
  const newest = newestOriginTag(git);
  if (newest === "unknown") return newest;
  return !!newest && compareVersions(newest, `v${version}`) >= 0;
}
