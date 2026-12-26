// What finish.ts decides from, for one topic: git, the registry, the session records, the process table
// (the providers' oursIn), the heartbeat folder and the landing journals.
import { execFileSync, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { slotOf } from "../build/door.ts";
import { branchKinds, loadConfig, toolCmd } from "../config/config.ts";
import {
  type Journal,
  JournalDown,
  blockedOf,
  forgetLocalBranches,
  inProgressOf,
  itemsLeft,
  itemsOf,
  journalOf,
  landedTopics,
  landedWithCode,
  planLeft,
  tailOf,
  triagedOf,
} from "../landing/door.ts";
import { planFile, planText } from "../planning/door.ts";
import { oursIn } from "../providers/door.ts";
import { heartbeatDirOf, readHeartbeats, readRecords, recordLive, sessionsDirFor } from "../sessions/door.ts";
import { type CwdsRead, processTable } from "../shared/processes.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { IDLE_MIN } from "./finish.ts";
import type { FinishFacts } from "./finish.ts";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");

/** git ARGS in REPO, its trimmed output; null: no such ref, or it failed (said on stderr). */
export const tryGit = (repo: string, args: string[]) => {
  try {
    return execFileSync("git", ["--no-optional-locks", "-C", repo, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    }).trim();
  } catch (e) {
    // git's exit 1 is "no such ref" (rev-parse --verify --quiet): a normal absence.
    if ((e as { status?: number }).status !== 1)
      console.error(`finish: git ${args[0]} failed: ${(e as Error).message}`);
    return null;
  }
};

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    // fallback: a path that doesn't resolve stands as written
    return p;
  }
};

/** `git worktree list --porcelain` as { path, branch } rows. */
function worktreeList(main: string) {
  const out: { path: string; branch: string }[] = [];
  for (const block of (tryGit(main, ["worktree", "list", "--porcelain"]) ?? "").split("\n\n")) {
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
};

/** The registry's rows, or why they couldn't be read. */
function rowsNow(main: string, env: NodeJS.ProcessEnv): { rows: Rows; registryError?: string } {
  const r = spawnSync(
    process.execPath,
    [...TS_HOOK_ARGS, join(HERE, "commands/backlog-front.ts"), "prd", "list", "--json"],
    { cwd: main, env, encoding: "utf8" },
  );
  let rows: Rows = null;
  try {
    rows = r.status === 0 ? JSON.parse(r.stdout) : null;
  } catch (e) {
    console.error(`finish: couldn't parse the PRD list: ${(e as Error).message}`);
  }
  if (rows) return { rows };
  const why = (r.stderr || r.stdout || "").trim();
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
    plan = planText(config, main, topic, "plan", { ref: branch }) ?? "";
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
  const sessions = live.map(({ name, record }) => ({
    name,
    pid: Number(record?.pid),
    heartbeats: readHeartbeats(heartbeatDir, (_, pid) => pid === record?.pid, {
      sessions: (s) => s === name,
    }),
  }));
  const pids = new Set(sessions.map((s) => s.pid));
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
export function gatherFinish(topic: string, opts: GatherOpts): FinishFacts {
  const { main, env = process.env, now = Date.now(), reported = [] } = opts;
  const kinds = branchKinds();
  const trunk = env.TRUNK || kinds.trunk;
  const loops = join(main, ".loops");
  const branch = kinds.branch("prd", topic);
  const tip = tryGit(main, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]) || null;
  // The decision reads the branches as they are now, not as the tick's gather found them (RISA-4427).
  forgetLocalBranches(main);

  const { rows, ...reg } = opts.rows === undefined ? rowsNow(main, env) : { rows: opts.rows };
  const row = rows?.find((r) => r.topic === topic) ?? null;

  const standing = !!row?.flags?.includes("standing");
  const readItems = opts.items ?? ((t: string) => itemsOf(main, t, env));
  const plain =
    !standing && tip ? landedTopics(main, [topic], trunk, { rows, items: readItems })[topic] : undefined;
  const code = !standing && tip && !plain ? landedWithCode(main, [topic], trunk)[topic] : undefined;
  const tail = tip && (plain || code) ? tailOf(main, branch, trunk, topic) : null;
  const items = () => readItems(topic);
  const work = tip && (plain || code) ? workFacts(main, topic, { branch, trunk, items }) : {};

  const listed = worktreeList(main);
  const own = listed.find((w) => w.branch === branch);
  const dir = own ? real(own.path) : null;
  const worktree =
    own && dir ? { name: basename(own.path), dir, dirty: !!tryGit(dir, ["status", "--porcelain"]) } : null;
  const sliceWorktrees = listed
    .filter((w) => kinds.sliceOf(w.branch)?.topic === topic)
    .map((w) => basename(w.path));

  const slot = slotOf(loops, worktree?.name ?? topic);
  const inIt = sessionsIn(topic, dir, opts, env, now);
  const journal = journalFacts(branch, () => opts.journal ?? journalOf({ env, root: loops }));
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

/** The files not committed in TOPIC's worktree, each new one by itself whatever git is set to show; null: unread. */
const editsIn = (loops: string, topic: string) =>
  tryGit(join(loops, topic), ["status", "--porcelain", "--untracked-files=all"])
    ?.split("\n")
    .filter(Boolean) ?? null;

/**
 * How many commits of TOPIC's branch neither the trunk here nor origin's has, as last fetched (no network): a
 * landing may be on origin's first. 0 where all they change is the topic's own plan, or nothing. Or what can't be
 * read of them, in words.
 */
function unlandedIn(main: string, topic: string): number | string {
  try {
    const kinds = branchKinds();
    const branch = kinds.branch("prd", topic);
    const plan = planFile(loadConfig().config, topic, "plan");
    const origin = `refs/remotes/origin/${kinds.trunk}`;
    const isThere = tryGit(main, ["rev-parse", "--verify", "--quiet", origin]);
    const counts = [kinds.trunk, ...(isThere ? [origin] : [])].flatMap((trunk) => {
      const commits = tryGit(main, ["rev-list", "--count", `${trunk}..${branch}`, "--"]);
      const files = tryGit(main, ["diff", "--name-only", "--no-renames", `${trunk}...${branch}`, "--"]);
      if (!commits || Number.isNaN(Number(commits)) || files === null) return [];
      return [files.split("\n").every((f: string) => !f || f === plan) ? 0 : Number(commits)];
    });
    return counts.length ? Math.min(...counts) : "its commits can't be read";
  } catch (e) {
    return `its commits can't be read (${(e as Error).message.split("\n")[0]})`;
  }
}

/**
 * The work TOPIC's worktree has in hand (RISA-5225): commits not landed (unlandedIn) and files not committed. A claimed item is none: its work may be landed and wait on the user.
 * NOMAIL: its mailbox can't be read, so what it left undone isn't known.
 */
export function inHandOf(
  topic: string,
  { main, loops }: { main: string; loops: string },
  noMail = false,
): { left?: string; unread?: string } {
  const edits = editsIn(loops, topic);
  if (edits?.length) return { left: "files not committed" };
  const commits = unlandedIn(main, topic);
  if (typeof commits === "number" && commits > 0) return { left: "commits not landed" };
  if (noMail) return { unread: "its mailbox can't be read" };
  if (!edits) return { unread: "its files can't be read" };
  return typeof commits === "string" ? { unread: commits } : {};
}

/** How many of TOPIC's plan parts no landing brought, in words. */
function partsLeftIn(main: string, topic: string): string {
  try {
    const kinds = branchKinds();
    const branch = kinds.branch("prd", topic);
    const plan = planText(loadConfig().config, main, topic, "plan", { ref: branch });
    const left = plan ? planLeft(main, branch, kinds.trunk, plan) : null;
    return left ? `plan parts not built: ${left.length}` : "its plan's parts can't be read";
  } catch (e) {
    return `its plan's parts can't be read (${(e as Error).message.split("\n")[0]})`;
  }
}

/**
 * What TOPIC's lane still holds, in words, so rest is told from forgotten work (RISA-5225): what isn't landed,
 * isn't committed, is claimed or is still to build. What can't be read is said, never taken for nothing, and never thrown: the
 * coordinator is told of the lane all the same.
 */
export function leftIn(
  topic: string,
  { main, loops }: { main: string; loops: string },
  rows: { topic: string; open?: number; waiting?: number }[] = [],
): string {
  const edits = editsIn(loops, topic);
  const commits = unlandedIn(main, topic);
  const row = rows.find((r) => r.topic === topic);
  return [
    typeof commits === "number" ? `commits not landed: ${commits}` : commits,
    edits === null ? "its files can't be read" : `uncommitted files: ${edits.length}`,
    row ? `items claimed: ${Math.max(0, (row.open ?? 0) - (row.waiting ?? 0))}` : "its items can't be read",
    partsLeftIn(main, topic),
  ].join(", ");
}
