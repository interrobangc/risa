// The commits on `main` whose subjects already name a backlog item (RISA-1734): a claim
// warns with them, so a wave doesn't build an item a landing already fixed.
import { spawnSync } from "node:child_process";
import { limitOf } from "../loops/shared/deadline.ts";

/** One commit naming an item: its short sha and subject. */
export interface LandedName {
  sha: string;
  subject: string;
}

/** At most this many commits per id, newest first. */
const MOST = 3;

/**
 * A backlog bookkeeping commit's subject: the backlog tool's own claim, set, note and add
 * commits (`PREFIX` in `amend.ts`). They landed no work, so they never count (RISA-3841).
 */
const BOOKKEEPING = /^chore\(backlog\)!?:/;

/** As long as the backlog's other git calls. */
const GIT_LIMIT_MS = 120_000;
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The commits on REPO's `main` whose subjects name each of IDS as a whole token (`RISA-17`
 * never matches `RISA-173`), newest first, at most three each; ids with none are absent.
 * Backlog bookkeeping commits never count. No `main` ref or a git failure gives an empty
 * map: a claim never fails on it.
 */
export function landedNames(repo: string, ids: string[]): Map<string, LandedName[]> {
  const found = new Map<string, LandedName[]>();
  if (!ids.length) return found;
  const r = spawnSync(
    "git",
    ["-C", repo, "log", "main", "--format=%h%x09%s", "-E", `--grep=${ids.map(escape).join("|")}`, "--"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: limitOf(GIT_LIMIT_MS) },
  );
  if (r.status !== 0 || typeof r.stdout !== "string") return found;
  const tokens = ids.map((id) => ({ id, re: new RegExp(`(?<![\\w-])${escape(id)}(?!\\d)`) }));
  for (const line of r.stdout.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const hit = { sha: line.slice(0, tab), subject: line.slice(tab + 1) };
    if (BOOKKEEPING.test(hit.subject)) continue;
    for (const { id, re } of tokens) {
      if (!re.test(hit.subject)) continue;
      const list = found.get(id) ?? [];
      if (list.length < MOST) found.set(id, [...list, hit]);
    }
  }
  return found;
}
