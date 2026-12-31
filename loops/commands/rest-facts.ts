// What a session that ends itself is asked of its topic (RISA-5225, RISA-5570): whether it is at rest, by
// scheduling's rule (restOf) on facts read once, here, each through its area's door. A fact that can't be read, or
// not in time, is named, and then the topic isn't at rest: a read that fails or hangs never holds the end.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { asksDirOf, awaitingAsks, inOneWait } from "../attention/door.ts";
import { readHandoff, recordOf } from "../build/door.ts";
import { branchKinds, configPath, loadConfig } from "../config/config.ts";
import { landedNow, laneWaits, worktreesOf } from "../dispatch/door.ts";
import { LIVE_STATES, readRecords, runnerRead } from "../jobs/door.ts";
import { gitWithin, unlandedWork } from "../landing/door.ts";
import { wordsSince } from "../messaging/door.ts";
import { copyStatus } from "../planning/door.ts";
import { awaited, isMergedSlice, readGoes, restOf, waveFiles, worksIn } from "../scheduling/door.ts";
import { heartbeatDirOf, readHeartbeats, readRecord, sessionsDirOf } from "../sessions/door.ts";
import type { EndingSession, EndRest } from "../sessions/door.ts";
import { heldHub } from "../store/hub-worker.ts";
import { defaultHub } from "../store/live-backend.ts";
import { withHeldHub } from "../store/tick-hub.ts";
import type { RestRead } from "./rest-read.ts";

/** The longest one read may take, and all of them. */
export const REST_LIMITS = { each: 20_000, all: 60_000 };

/**
 * Whether ENDING's topic is at rest in MAIN: what it waits for, or why it isn't; null for a standing topic, whose
 * self-end the dispatcher remembers by itself. BACKLOG: the rows and the awaited topics' items, just read; null: they can't be. Its hub calls go
 * over one connection of this process: a Node for each would make the end slower.
 */
export const restHere = (...asked: Parameters<typeof judge>): EndRest | null =>
  withHeldHub(heldHub, () => judge(...asked));

/**
 * Where the slice in MAIN's worktree NAME stands (RISA-6259): `working` while BUSY, its session or an agent in it at
 * work, a file isn't committed, or its branch is neither merged nor at the commit its final hand-off names (a fix
 * since is work). MS: the time it has; what git can't say in it throws.
 */
function sliceStands(main: string, name: string, busy: boolean, ms: number): "working" | "handed" | "merged" {
  const by = Date.now() + ms;
  const left = () => Math.max(1, by - Date.now());
  const loops = join(main, ".loops");
  if (busy) return "working";
  const git = (...args: string[]) =>
    execFileSync("git", ["--no-optional-locks", "-C", join(loops, name), ...args], {
      ...{ encoding: "utf8", timeout: left(), killSignal: "SIGKILL", stdio: ["ignore", "pipe", "pipe"] },
    }).trim();
  if (git("status", "--porcelain", "--untracked-files=all")) return "working";
  const { merged, error } = isMergedSlice(loops, name, undefined, undefined, left());
  if (error) throw new Error(`whether ${name} is merged: ${error}`);
  if (merged) return "merged";
  const [, topic = "", n = ""] = /^(.+)-(\d+)$/.exec(name) ?? [];
  const handoff = readHandoff(main, topic, n);
  return handoff?.final === true && handoff.head === git("rev-parse", "HEAD") ? "handed" : "working";
}

function judge(
  main: string,
  { topic, session, started }: EndingSession,
  backlog: RestRead | null,
  { env = process.env, limits = REST_LIMITS, now = Date.now() } = {},
): EndRest | null {
  const row = backlog?.rows.find((r) => r.topic === topic);
  if (!backlog || !row) return { why: "its row in the backlog can't be read" };
  if (row.flags?.includes("standing")) return null;
  const until = Date.now() + limits.all;
  const unread: string[] = [];
  /** FN's answer, handed the time it has; NONE where it fails or none is left, WHAT then unread. */
  const read = <T>(what: string, none: T, fn: (ms: number) => T): T => {
    try {
      const left = Math.min(limits.each, until - Date.now());
      if (left <= 0) throw new Error("out of time");
      const by = Date.now() + left;
      const answer = fn(left);
      // One made of several calls may have run over, and a call cut off may read as an absence.
      if (Date.now() > by) throw new Error("out of time");
      return answer;
    } catch (e) {
      unread.push(what);
      console.error(`end: ${what} can't be read: ${e instanceof Error ? e.message : e}`);
      return none;
    }
  };
  const loops = join(main, ".loops");
  const dir = join(loops, topic);

  // Not by the mailbox's note: a message sent since it was written would be older than the mark, and lost.
  const words = read("its mailbox", [], (timeoutMs) =>
    wordsSince(main, session, 0, env, { timeoutMs, sure: true, hub: defaultHub(env, { timeoutMs }) }),
  );
  const worktrees = read("the worktrees", [], (ms) => worktreesOf(main, ms));
  const stand = read("its slices", [], (ms) => {
    const by = Date.now() + ms;
    const names = worktrees
      .filter((w) => branchKinds().sliceOf(w.branch)?.topic === topic)
      .map((w) => w.name);
    if (!names.length) return [];
    // Its own agents' and its slices' sessions alone: a repo keeps the heartbeats of thousands.
    const records = sessionsDirOf(main);
    const up = new Map(
      [session, ...names.map(recordOf)].flatMap((s) => {
        const of = readRecord(records, s);
        return of && !of.ended ? [[s, Number(of.pid)] as const] : [];
      }),
    );
    const beats = readHeartbeats(heartbeatDirOf(records), (s, pid) => up.get(s) === Number(pid), {
      sessions: (s) => up.has(s),
    });
    return names.map((name) => {
      const busy = beats.some((h) => worksIn(h, name, now));
      return { name, at: sliceStands(main, name, busy, Math.max(1, by - Date.now())) };
    });
  });
  const slicesAt = (at: string) => stand.filter((s) => s.at === at).map((s) => s.name);
  const questions = read("its questions", [], () =>
    awaitingAsks(asksDirOf(main, env))
      .filter((a) => inOneWait(a, session))
      .map((a) => a.id),
  );
  const waits = read("its waits", [], (ms) => {
    const bad: string[] = [];
    const records = readRecords({ env, main }, (id) => bad.push(id));
    if (bad.length) throw new Error(`the job record ${bad.join(", ")} is unreadable`);
    const by = Date.now() + ms;
    const alive = (r: (typeof records)[number]) => {
      if (!LIVE_STATES.includes(r.state)) return false;
      const runner = runnerRead(r, Math.max(1, by - Date.now()));
      if (runner === "unknown") throw new Error(`whether the wait ${r.id} still runs can't be told`);
      return runner === "alive";
    };
    return laneWaits(
      records.filter((r) => r.data?.topic === topic),
      now,
      alive,
    );
  });
  const after = read("the topics it waits on", [], (ms) => {
    const only = row.after ?? [];
    if (!only.length) return [];
    // Whether the landed guard asks for them or not: a topic with no branch here is never looked at.
    const bad = only.filter((t) => !backlog.items[t]);
    if (bad.length) throw new Error(`the items of ${bad.join(", ")} can't be read`);
    const items = (t: string) => backlog.items[t] ?? null;
    const landed = gitWithin(ms, () => landedNow(main, { rows: backlog.rows, worktrees, items, only }));
    return awaited(row, backlog.rows, landed);
  });
  const edits = read("its files", false, (timeout) => {
    const args = ["--no-optional-locks", "-C", dir, "status", "--porcelain", "--untracked-files=all"];
    const stdio: ["ignore", "pipe", "pipe"] = ["ignore", "pipe", "pipe"];
    return (
      execFileSync("git", args, { encoding: "utf8", timeout, killSignal: "SIGKILL", stdio }).trim() !== ""
    );
  });
  const unsaved = read("its plan's status", false, () => {
    const { config } = loadConfig({ path: configPath(env, main) });
    // Against the store's copy as last fetched: only an edit made here is work in hand.
    const { lines } = copyStatus(config, topic, dir, { env, fetch: false });
    return !!lines[0]?.startsWith("unsaved:");
  });
  const unlanded = read("its commits", false, (ms) => {
    const answer = unlandedWork(main, topic, ms);
    if (answer === null) throw new Error("git can't say");
    return answer;
  });
  const go = read("its go", false, () => {
    const goes = readGoes(waveFiles(loops).waveGo, (t) => {
      if (t === null || t === topic) throw new Error("its go is there and can't be read");
    });
    if (!Object.hasOwn(goes, topic)) return false;
    // A go is written to the second; an unreadable time, either one, counts as since.
    const at = Date.parse(goes[topic]?.at ?? "");
    const since = Math.floor(Date.parse(started ?? "") / 1000) * 1000;
    return !(at < since);
  });
  const [slices, handed, merged] = [slicesAt("working"), slicesAt("handed"), slicesAt("merged")];
  return restOf({
    unread,
    words,
    go,
    slices,
    handed,
    merged,
    questions,
    waits,
    after,
    edits,
    unsaved,
    unlanded,
  });
}
