// What finish.ts decides from, for one topic: git, the registry, the session records, the process table
// (the providers' oursIn), the heartbeat folder and the landing journals.
import { execFileSync } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { slotOf } from "../build/door.ts";
import { branchKinds, loadConfig, toolCmd } from "../config/config.ts";
import {
  type Journal,
  JournalDown,
  blockedOf,
  forgetLocalBranches,
  gitWithin,
  inProgressOf,
  itemsLeft,
  itemsOf,
  journalOf,
  landedTopics,
  landedWithCode,
  planLeft,
  planOn,
  tailOf,
  triagedOf,
} from "../landing/door.ts";
import { planFile } from "../planning/door.ts";
import { oursIn } from "../providers/door.ts";
import {
  heartbeatDirOf,
  isHeadless,
  liveState,
  openedMs,
  processIdOf,
  readHeartbeats,
  readRecords,
  recordLive,
  sessionsDirFor,
} from "../sessions/door.ts";
import type { SessionRecord } from "../sessions/door.ts";
import { msLeft, withDeadline } from "../shared/deadline.ts";
import { type CwdsRead, START_ROUNDING_MS, processTable } from "../shared/processes.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { IDLE_MIN, lastEvent } from "./finish.ts";
import type { FinishFacts, Heartbeat, FinishWait } from "./finish.ts";
import { run } from "./run.ts";
import { runLimit } from "./worktrees.ts";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Git gave no answer a topic could be judged on: the topic waits, and holds up no other (RISA-5585). */
export class GitUnread extends Error {
  override name = "GitUnread";
}

/** What a finish of TOPIC waits on after E, git giving no answer on it; any other E is thrown on. */
export function waitUnread(topic: string, e: unknown): FinishWait {
  if (!(e instanceof GitUnread)) throw e;
  const why = `it can't be read: ${e.message}`;
  return { kind: "wait", topic, why, waits: [why] };
}

/** git ARGS in REPO, its trimmed output; null: no such ref, or it failed (said on stderr; STRICT: that throws GitUnread). One killed at its limit throws GitUnread. */
export const tryGit = (repo: string, args: string[], { strict = false, timeout = runLimit() } = {}) => {
  try {
    return execFileSync("git", ["--no-optional-locks", "-C", repo, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
      timeout,
      killSignal: "SIGKILL",
    }).trim();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ETIMEDOUT")
      throw new GitUnread(`git ${args[0]} in ${repo} gave no answer in ${timeout / 1000} s`, { cause: e });
    // git's exit 1 is "no such ref" (rev-parse --verify --quiet): a normal absence.
    const absent = (e as { status?: number }).status === 1;
    if (strict && !absent)
      throw new GitUnread(`git ${args[0]} in ${repo} failed: ${(e as Error).message.split("\n")[0]}`, {
        cause: e,
      });
    if (!absent) console.error(`finish: git ${args[0]} failed: ${(e as Error).message}`);
    return null;
  }
};

/** What FN reads of one topic by landing's git calls, all within MS; one that failed or ran out of it throws GitUnread. */
function landingRead<T>(topic: string, ms: number, fn: () => T): T {
  let own: unknown;
  try {
    return gitWithin(ms, () => {
      try {
        return fn();
      } catch (e) {
        own = e;
        throw e;
      }
    });
  } catch (e) {
    if (own !== undefined) throw own;
    throw new GitUnread(`what ${topic} landed: ${(e as Error).message}`, { cause: e });
  }
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    // fallback: a path that doesn't resolve stands as written
    return p;
  }
};

/** Whether nothing stands at DIR; a folder that can't be looked at does. */
const gone = (dir: string) => {
  try {
    statSync(dir);
    return false;
  } catch (e) {
    if (["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "")) return true;
    console.error(`finish: ${dir} can't be looked at, so it counts as there: ${(e as Error).message}`);
    return false;
  }
};

/** The worktree DIR as facts: whether it holds work not committed, or that git can't say (one that is gone holds none). */
function treeIn(dir: string, timeout: number) {
  const status = gone(dir) ? "" : tryGit(dir, ["status", "--porcelain"], { timeout });
  return { dir, dirty: !!status, ...(status === null ? { unread: true } : {}) };
}

/** `git worktree list --porcelain` as { path, branch } rows; throws when git can't list them: none listed isn't none there. */
function worktreeList(main: string, timeout: number) {
  const out: { path: string; branch: string }[] = [];
  const listed = tryGit(main, ["worktree", "list", "--porcelain"], { timeout });
  if (listed === null) throw new GitUnread(`git couldn't list the worktrees of ${main}`);
  for (const block of listed.split("\n\n")) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? "";
    if (path) out.push({ path, branch });
  }
  return out;
}

/** BRANCH's landing in JOURNAL as facts: the record's step, or on JournalDown the error (journal null). */
export function journalFacts(
  branch: string,
  journal: () => Journal,
): { journal: { branch: string; step?: string } | null; journalError?: string } {
  try {
    const record = journal()
      .list()
      .find((r) => r.branch === branch);
    return { journal: record ? { branch, step: record.step } : null };
  } catch (e) {
    if (e instanceof JournalDown) return { journal: null, journalError: e.message };
    throw e;
  }
}

type Rows = { topic: string; flags: string[] }[] | null;
type Items = { id: string; status: string }[] | null;
type GatherOpts = {
  main: string;
  env?: NodeJS.ProcessEnv;
  now?: number;
  reported?: string[];
  table?: Map<number, { ppid: number; args: string }>;
  /** reads the claudes' folders; default shared/processes.ts cwdsOf */
  cwds?: CwdsRead;
  rows?: { topic: string; flags: string[] }[] | null;
  items?: (topic: string) => { id: string; status: string }[] | null;
  live?: Parameters<typeof recordLive>[1];
  /** the landing journal; default the project's (journalOf) */
  journal?: Journal;
  /** What all its git calls together may take, the backlog's and the store's too, ms; default the tick's limit for each. */
  limit?: number;
};

/** The registry's rows, or why they couldn't be read. */
function rowsNow(main: string, env: NodeJS.ProcessEnv): { rows: Rows; registryError?: string } {
  const args = [...TS_HOOK_ARGS, join(HERE, "commands/backlog-front.ts"), "prd", "list", "--json"];
  const r = run(process.execPath, args, { cwd: main, env });
  let rows: Rows = null;
  try {
    rows = r.ok ? JSON.parse(r.out) : null;
  } catch (e) {
    console.error(`finish: couldn't parse the PRD list: ${(e as Error).message}`);
  }
  if (rows) return { rows };
  const why = r.err || r.out;
  return { rows: null, registryError: `${toolCmd.backlog} prd list failed: ${why}` };
}

/** What's left of a landed topic's work (RISA-1248): its plan's slices and its items. */
function workFacts(
  main: string,
  topic: string,
  { branch, trunk, items }: { branch: string; trunk: string; items: () => Items },
): Partial<FinishFacts> {
  let plan = "";
  let planPath: string | undefined;
  try {
    const { config } = loadConfig();
    planPath = planFile(config, topic, "plan");
    plan = planOn(config, main, branch, topic);
  } catch (e) {
    console.error(`finish: couldn't read the plan of ${topic}: ${(e as Error).message}`);
  }
  const read = items();
  return {
    planPath,
    slicesLeft: planLeft(main, branch, trunk, plan),
    itemsLeft: read && itemsLeft(read),
    itemsInProgress: inProgressOf(read ?? []),
    itemsBlocked: blockedOf(read ?? []),
    itemsTriaged: triagedOf(read ?? []),
  };
}

/** Which process RECORD's live session NAME is, for the act to end that one alone, and what was heard from it. */
function processNow(name: string, record: SessionRecord, live: LiveOf, heartbeatDir: string) {
  const now = liveState(record, live);
  const pid = now.state === "live" ? now.pid : Number(record.pid);
  const read: Heartbeat[] = readHeartbeats(heartbeatDir, (_, p) => p === pid, {
    sessions: (s) => s === name,
  });
  // A service restarts its sessions, a pid comes round again, and a live one is opened anew with a prompt: what was
  // heard before that says nothing of what runs now.
  const opened = openedMs(record);
  // A terminal's process is the one its start opened, where the record says when.
  const began = now.state === "live" && (isHeadless(record) || !opened) ? now.startedMs : 0;
  const since = Math.max(began, opened) - START_ROUNDING_MS;
  const heartbeats = read.filter((hb) => lastEvent([hb]) >= since);
  const unheard = !heartbeats.length && (pid !== record.pid || read.length > 0);
  return { name, pid, runs: `${processIdOf(record)}:${pid}:${opened}`, unheard, heartbeats };
}
type LiveOf = Parameters<typeof liveState>[1];

/** The topic's live sessions with their heartbeats, and the live claudes in DIR, its worktree, no record of it names. */
function sessionsIn(
  topic: string,
  dir: string | null,
  opts: GatherOpts,
  env: NodeJS.ProcessEnv,
  now: number,
) {
  const sessionsDir = sessionsDirFor(opts.main, env);
  const records: { name: string; record: Record<string, any> }[] = readRecords(sessionsDir);
  const recorded = records.filter(
    ({ name, record }) =>
      name === `prd-${topic}` || (!!dir && !!record?.dir && real(String(record.dir)) === dir),
  );
  const live = recorded.filter(({ record }) => recordLive(record as any, { ...opts.live, now }));
  const heartbeatDir = heartbeatDirOf(sessionsDir);
  const sessions = live.map(({ name, record }) =>
    processNow(name, record as SessionRecord, { ...opts.live, now }, heartbeatDir),
  );
  const pids = new Set(live.flatMap(({ record }, i) => [Number(record?.pid), sessions[i]?.pid]));
  const scan = dir
    ? oursIn(dir, { table: opts.table ?? processTable(), env, read: opts.cwds })
    : { live: [], unread: [] };
  return {
    sessions,
    unrecorded: scan.live.filter((p) => !pids.has(p)),
    unread: scan.unread.filter((p) => !pids.has(p)),
  };
}

/** The facts finishDecision reads, for TOPIC in the main checkout MAIN. opts.items: a stand-in for itemsOf. */
export const gatherFinish = (topic: string, opts: GatherOpts): FinishFacts =>
  opts.limit === undefined ? factsOn(topic, opts) : withDeadline(opts.limit, () => factsOn(topic, opts));

function factsOn(topic: string, opts: GatherOpts): FinishFacts {
  const { main, env = process.env, now = Date.now(), reported = [] } = opts;
  const kinds = branchKinds();
  const trunk = env.TRUNK || kinds.trunk;
  const loops = join(main, ".loops");
  const branch = kinds.branch("prd", topic);
  /** What the next git call may take, ms. */
  const left = () => {
    const ms = msLeft();
    if (ms === undefined) return runLimit();
    if (ms <= 0) throw new GitUnread(`git's reads of ${topic} ran out of their time`);
    return ms;
  };
  const ref = ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`];
  const tip = tryGit(main, ref, { strict: true, timeout: left() }) || null;
  // The decision reads the branches as they are now, not as the tick's gather found them (RISA-4427).
  forgetLocalBranches(main);

  const { rows, ...reg } = opts.rows === undefined ? rowsNow(main, env) : { rows: opts.rows };
  const row = rows?.find((r) => r.topic === topic) ?? null;

  const standing = !!row?.flags?.includes("standing");
  const readItems = opts.items ?? ((t: string) => itemsOf(main, t, env, runLimit()));
  // With the registry unread the topic waits whatever the rest says: nothing more is asked of it (RISA-5585).
  const judged = !standing && !!tip && !reg.registryError;
  const items = () => readItems(topic);
  const { plain, code, tail, work } = landingRead(topic, left(), () => {
    const plain = judged ? landedTopics(main, [topic], trunk, { rows, items: readItems })[topic] : undefined;
    const code = judged && !plain ? landedWithCode(main, [topic], trunk)[topic] : undefined;
    const tail = plain || code ? tailOf(main, branch, trunk, topic) : null;
    const work = plain || code ? workFacts(main, topic, { branch, trunk, items }) : {};
    return { plain, code, tail, work };
  });

  const listed = worktreeList(main, left());
  const own = listed.find((w) => w.branch === branch);
  const dir = own ? real(own.path) : null;
  const worktree = own && dir ? { name: basename(own.path), ...treeIn(dir, left()) } : null;
  const sliceWorktrees = listed
    .filter((w) => kinds.sliceOf(w.branch)?.topic === topic)
    .map((w) => basename(w.path));

  const slot = slotOf(loops, worktree?.name ?? topic);
  const inIt = sessionsIn(topic, dir, opts, env, now);
  const journal = journalFacts(branch, () => opts.journal ?? journalOf({ env, root: loops }));
  // One that failed as the time ran out is no fault of the journal's: the topic is unread, which its caller is told.
  if (journal.journalError) left();
  const idleMin = Number(env.RISA_FINISH_IDLE_MIN);

  return {
    topic,
    landed: !!(plain || code),
    sha: (plain ?? code)?.sha ?? null,
    tail: tail?.kind ?? null,
    tailCommits: tail?.commits ?? 0,
    branch,
    tip,
    worktree,
    slot,
    sliceWorktrees,
    row,
    ...reg,
    ...work,
    ...inIt,
    ...journal,
    now,
    idleMin: Number.isFinite(idleMin) && env.RISA_FINISH_IDLE_MIN ? idleMin : IDLE_MIN,
    reported,
  };
}
