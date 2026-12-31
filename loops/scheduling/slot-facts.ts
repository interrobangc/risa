// What the slice slots are counted from (slot-reading.ts counts): each repo's slice worktrees and which are
// merged (git), its session records, heartbeats and hand-offs, and every process's start (one ps). Every repo
// the machine config names counts, and the caller's own always does.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { readBranchMerged, readHandoff, recordOf, worktreeHeads } from "../build/door.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { heartbeatDirOf, readHeartbeats, readRecords, recordLive, sessionsDirOf } from "../sessions/door.ts";
import type { SessionRecord } from "../sessions/door.ts";
import { parseEtime } from "../shared/processes.ts";
import { real } from "./slice-claims.ts";
import { budgetState, quietOf, sayAge, sliceHolders, sliceStarts, staleSlices } from "./slot-reading.ts";
import type { Beat, Starts } from "./slot-reading.ts";

/** The slice branch a worktree has checked out, from its .git file, or null. */
function branchOf(dir: string) {
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(dir, ".git"), "utf8"));
    if (!m) return null;
    const gitdir = isAbsolute(m[1].trim()) ? m[1].trim() : resolve(dir, m[1].trim());
    const head = /^ref:\s*refs\/heads\/(.+)$/m.exec(readFileSync(join(gitdir, "HEAD"), "utf8"));
    return head ? head[1].trim() : null;
  } catch (e) {
    // fallback: no .git file (not a worktree) is no branch
    if (!["ENOENT", "EISDIR", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? ""))
      console.error(`slice-budget: reading ${dir}'s branch failed: ${(e as Error).message}`);
    return null;
  }
}

/** A repo's slice worktrees: .loops/<topic>-<n> on a branch ending <topic>/<n>. */
export function sliceWorktrees(loops: string) {
  const out: string[] = [];
  let entries;
  try {
    entries = readdirSync(loops, { withFileTypes: true });
  } catch (e) {
    // fallback: no .loops folder, no slice worktrees
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`slice-budget: listing ${loops} failed: ${(e as Error).message}`);
    return out;
  }
  for (const d of entries) {
    const m = /^(.+)-(\d+)$/.exec(d.name);
    if (!m || !d.isDirectory() || d.name.startsWith(".")) continue;
    if (branchOf(join(loops, d.name))?.endsWith(`/${m[1]}/${m[2]}`)) out.push(d.name);
  }
  return out;
}

/**
 * Whether a slice's branch is merged into its topic's prd branch (RISA-2577), by the reading
 * the watch shares (build/slice-merged.ts). The prd branch is the one `.loops/<topic>`
 * checks out, else `prd/<topic>`. `error`: git's failure, when it couldn't be read (then not
 * merged, so the slice may count live, and the reading names it). MERGES: readBranchMerged's;
 * HEADS: the repo's worktreeHeads; TIMEOUT: the longest each git call may take (ms).
 */
export function isMergedSlice(
  loops: string,
  name: string,
  merges?: Map<string, string>,
  heads?: Map<string, string>,
  timeout?: number,
): { merged: boolean; error: string | null } {
  const m = /^(.+)-(\d+)$/.exec(name);
  if (!m) return { merged: false, error: null };
  const prd = branchOf(join(loops, m[1])) ?? `prd/${m[1]}`;
  return readBranchMerged(join(loops, name), prd, merges, heads?.get(join(loops, name)), timeout);
}

/** Every process's start time (ms), by pid, from one ps. */
function startTimes(now = Date.now()) {
  const out: Map<number, number> = new Map();
  const text = execFileSync("ps", ["-A", "-o", "pid=", "-o", "stat=", "-o", "etime="], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  for (const line of text.split("\n")) {
    const [pid, stat, etime] = line.trim().split(/\s+/);
    const secs = parseEtime(etime ?? "");
    if (pid && stat && !stat.startsWith("Z") && secs !== null) out.set(Number(pid), now - secs * 1000);
  }
  return out;
}

/** The repos counted: the machine config's, and MAIN. */
export function reposOf(main: string | null, env = process.env) {
  let repos: string[] = [];
  try {
    repos = (loadMachineConfig({ env })?.repos ?? []).map((r) => r.path);
  } catch (e) {
    // this repo alone
    console.error(`slice-budget: loading the machine config failed: ${(e as Error).message}`);
  }
  return [...new Set([...(main ? [main] : []), ...repos].map(real))].filter((p) => existsSync(p));
}

/**
 * The live and the stale slices across REPOS, each "<repo>/.loops/<name>", the live ones'
 * holders with their start (ms, or null), and each slice's latest start (`starts`).
 */
export function readSlices(
  repos: string[],
  { now = Date.now(), env = process.env }: { now?: number; env?: Record<string, string | undefined> } = {},
) {
  const procs = startTimes(now);
  const out: string[] = [];
  const stale: string[] = [];
  const unread: { slice: string; error: string }[] = [];
  const holders: { path: string; since: number | null }[] = [];
  const starts: Starts = {};
  for (const main of repos) {
    const loops = join(main, ".loops");
    const slices = sliceWorktrees(loops);
    if (!slices.length) continue;
    const merges = new Map<string, string>();
    const heads = worktreeHeads(main);
    const merged = slices.filter((name) => {
      const r = isMergedSlice(loops, name, merges, heads);
      if (r.error) unread.push({ slice: join(loops, name), error: r.error });
      return r.merged;
    });
    const sessionsDir = sessionsDirOf(main);
    // The one ps table probes every pid (a moved headless session's daemon pid too, RISA-3340).
    const probe = (pid: number) => {
      const startedMs = procs.get(Number(pid));
      return startedMs === undefined
        ? { state: "gone" as const }
        : { state: "running" as const, proc: { startedMs } };
    };
    // Only what the count reads is probed (RISA-4066: probing each of a repo's thousand-odd
    // records, each live or gone one asking the daemon, was most of a slot claim's seconds): the
    // slices' own records, and the sessions with a heartbeat that counts, a slice's own or a
    // subagent's in a slice; an ended record is never live, so its heartbeats are never read.
    const all = readRecords(sessionsDir);
    const byName = new Map(all.map((r: { name: string; record: SessionRecord }) => [r.name, r.record]));
    const liveOf = new Map<string, boolean>();
    const isLive = (name: string) => {
      if (!liveOf.has(name)) liveOf.set(name, recordLive(byName.get(name), { now, probe }));
      return liveOf.get(name) as boolean;
    };
    const own = new Set(slices.map(recordOf));
    const records = all
      .filter((r: { name: string }) => own.has(r.name))
      .map(({ name, record }: { name: string; record: SessionRecord }) => ({
        name,
        record,
        live: isLive(name),
      }));
    const handedOff = slices.filter((name) => {
      const m = /^(.+)-(\d+)$/.exec(name);
      return m !== null && readHandoff(main, m[1], m[2])?.final === true;
    });
    const names = new Set(slices);
    const open = (s: string) => {
      const r = byName.get(s);
      return r !== undefined && !r.ended && !!r.pid;
    };
    const heartbeats = readHeartbeats(heartbeatDirOf(sessionsDir), () => true, { sessions: open }).filter(
      (h: Beat & { pid?: unknown }) =>
        (own.has(h.session) || (h.agent && h.worktree && names.has(h.worktree))) &&
        Number(byName.get(h.session)?.pid) === h.pid &&
        isLive(h.session),
    );
    const args = { slices, records, heartbeats, handedOff, merged, now, quietMs: quietOf(env) };
    for (const h of sliceHolders(args)) {
      out.push(join(loops, h.name));
      holders.push({ path: join(loops, h.name), since: h.since });
    }
    for (const name of staleSlices(args)) stale.push(join(loops, name));
    for (const [name, t] of Object.entries(sliceStarts(args))) starts[join(loops, name)] = t;
  }
  return { live: out, stale, holders, unread, starts };
}

/** The reading on this machine for the repo at MAIN. */
export function readSliceBudget(main: string | null, env = process.env, now = Date.now()) {
  let count = null;
  let slices: string[] = [];
  let stale: string[] = [];
  let unread: { slice: string; error: string }[] = [];
  let holders: { path: string; since: number | null }[] = [];
  let starts: Starts = {};
  try {
    ({ live: slices, stale, holders, unread, starts } = readSlices(reposOf(main, env), { now, env }));
    count = slices.length;
  } catch (e) {
    // unread: never full
    console.error(`slice-budget: counting the live slices failed: ${(e as Error).message}`);
  }
  const held = holders.map(
    (h) => `${basename(h.path)}${h.since === null ? "" : `(${sayAge(now - h.since)})`}`,
  );
  return { ...budgetState(count, env), slices, stale, held, unread, starts };
}
