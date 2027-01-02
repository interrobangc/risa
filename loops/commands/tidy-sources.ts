// The facts tidy sorts (../build/tidy.ts), for one main checkout: it writes nothing.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { sessionPids } from "../providers/door.ts";
import { collectFacts } from "./inventory-facts.ts";
import { type CwdsRead, cwdsOf, processTable } from "../shared/processes.ts";
import { branchKinds } from "../config/config.ts";
import { git, lines, livePids } from "./tidy-read.ts";
import {
  processCwds,
  worktreeFacts,
  collectBranches,
  collectSessionTmp,
  readSessions,
  sessionFacts,
  liveClaudes,
  remoteRefs,
} from "./tidy-sources-work.ts";
import {
  collectQuarantineDone,
  collectOldJobs,
  backlogRows,
  landedLeft,
  sentAskFiles,
  planningFacts,
} from "./tidy-sources-rows.ts";
import {
  collectPictures,
  collectSentFiles,
  collectPreviews,
  collectReleases,
  collectLooseFiles,
  ticketFacts,
  leftovers,
  hangLogFacts,
} from "./tidy-sources-machine.ts";
import { collectSimulators } from "./tidy-simulators.ts";

type Processes = Map<number, { ppid: number; args: string }>;

/** The process table; null when it can't be read. */
function readProcesses(): Processes | null {
  try {
    return processTable();
  } catch {
    // fallback: an unread table is unknown: every release stays, and no topic's claudes are counted
    return null;
  }
}

/**
 * Every process's working folder by pid (FOLDERS) from the lsof sweep, then one more read (CLAUDECWDS) for the
 * claudes it left out: one started since, one it couldn't read, or all of them when it failed.
 */
function claudeFolders(
  lsof: Parameters<typeof processCwds>[0],
  procs: Processes | null,
  { env, readCwds }: { env: NodeJS.ProcessEnv; readCwds: CwdsRead },
) {
  const folders: Map<number, string | null> = new Map(processCwds(lsof)?.map((c) => [c.pid, c.cwd]));
  const missed = procs ? sessionPids(procs, env).filter((pid) => !folders.has(pid)) : [];
  const claudeCwds = missed.length ? readCwds(missed) : new Map<number, string | null>();
  for (const [pid, cwd] of claudeCwds) folders.set(pid, cwd);
  return { folders, claudeCwds };
}

/** The simulators up, against every session on the machine: those the process table tells, and those a record does. */
const simulatorsUp = (
  procs: Processes | null,
  read: ReturnType<typeof readSessions>,
  { env, now }: { env: NodeJS.ProcessEnv; now: number },
) =>
  collectSimulators(procs, () => {
    const recorded = livePids(read, now);
    return recorded && [...recorded, ...(procs ? sessionPids(procs, env) : [])];
  });

/** Git's list of worktrees, the branches checked out in them, and the topics with a prd/ one. */
function checkouts(main: string) {
  const listedWorktrees = git(main, ["worktree", "list", "--porcelain"]);
  const checkedOut = new Set(
    lines(listedWorktrees.out)
      .filter((l) => l.startsWith("branch refs/heads/"))
      .map((l) => l.slice("branch refs/heads/".length)),
  );
  // Unreadable is null, never "no PRD is running": their finished items stay.
  const prdWorktrees = listedWorktrees.ok
    ? [...checkedOut].flatMap((b) => branchKinds().nameOf(b, "prd") ?? [])
    : null;
  return { listedWorktrees, checkedOut, prdWorktrees };
}

/** The copies kept of what the user and the agents show each other, each for its days. */
const shownCopies = (of: { env: NodeJS.ProcessEnv; now: number }) => ({
  pictures: collectPictures(of),
  sentFiles: collectSentFiles(of),
  previews: collectPreviews(of),
});

/**
 * The facts tidy() sorts, for the main checkout MAIN. BASE: collectFacts' for
 * MAIN, when the caller already has it.
 */
export function collectTidyFacts({
  main = "",
  env = process.env,
  now = Date.now(),
  lsof = spawnSync("lsof", ["-nP", "-d", "cwd", "-Fn"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env,
    // A read past it is killed, so unknown: every worktree stays (RISA-3804).
    timeout: 30_000,
    killSignal: "SIGKILL",
  }),
  outstanding = undefined,
  base = collectFacts({ main, env, now }),
  table = undefined,
  readCwds = cwdsOf,
}: {
  main?: string;
  env?: NodeJS.ProcessEnv;
  now?: number;
  lsof?: Parameters<typeof processCwds>[0];
  outstanding?: Parameters<typeof worktreeFacts>[0]["outstanding"];
  base?: ReturnType<typeof collectFacts>;
  table?: Processes;
  readCwds?: CwdsRead;
} = {}) {
  const loops = join(main, ".loops");
  const procs = table ?? readProcesses();
  const { folders, claudeCwds } = claudeFolders(lsof, procs, { env, readCwds });
  const { worktrees, cwds } = worktreeFacts({ main, base, env, lsof, claudes: claudeCwds, outstanding });

  const read = readSessions(main, env, now);
  const { probe, pass } = read;
  const sessions = sessionFacts(read, worktrees, { loops, now });

  const { listedWorktrees, checkedOut, prdWorktrees } = checkouts(main);
  const branches = collectBranches({ main, env, checkedOut });
  const { staleRemotes, ciRefs } = remoteRefs(main, now);
  const locks = ticketFacts(base, now);
  const { testDbOrphans, volumes, volumesSkipped } = leftovers(worktrees, base, loops, env);
  const hangLogs = hangLogFacts(loops, now);
  const looseFiles = collectLooseFiles(loops, listedWorktrees, now);
  const { allItems, registry } = backlogRows(main, env);
  const landed = landedLeft(main, env, { registry, worktrees, prdWorktrees });
  const { planning, planningLeaks } = planningFacts(main, env);
  const releases = collectReleases({ main, env, now, cwds, procs, probe });
  const claudes = procs ? liveClaudes(worktrees, { loops, env, procs, folders }) : [];
  const sentAsks = sentAskFiles(main, env, now);

  return {
    worktrees,
    sessions,
    branches,
    staleRemotes,
    ciRefs,
    quarantineDone: collectQuarantineDone(main, allItems),
    locks,
    testDbOrphans,
    volumes,
    ...(volumesSkipped ? { volumesSkipped } : {}),
    hangLogs,
    looseFiles,
    jobs: collectOldJobs(main, env, now),
    // --all: a plain list leaves out live and dropped items, which are what gets archived.
    items: allItems && allItems.filter((i: { archived?: boolean }) => !i.archived),
    prdWorktrees,
    registry,
    landed,
    dispatcherRunning: !!base.dispatcher?.running,
    claudes,
    planning,
    planningLeaks,
    ...(sentAsks ? { sentAsks } : {}),
    sessionTmp: collectSessionTmp({ main, env, now, probe, pass }),
    ...(releases ? { releases } : {}),
    ...shownCopies({ env, now }),
    simulators: simulatorsUp(procs, read, { env, now }),
  };
}
