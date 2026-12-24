// The facts tidy sorts (../build/tidy.ts), for one main checkout: it writes nothing.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { oursIn, sessionPids } from "../providers/door.ts";
import {
  isHeadless,
  liveState,
  passProbe,
  readRecords,
  recordChangedAt,
  sessionsDirFor,
  sessionsDirOf,
} from "../sessions/door.ts";
import { collectFacts } from "./inventory-facts.ts";
import { landedTopics, landedWithCode } from "../landing/door.ts";
import { type CwdsRead, cwdsOf, processTable } from "../shared/processes.ts";
import type { SessionRecord } from "../sessions/door.ts";
import { factList, runHook } from "../config/hooks.ts";
import { branchKinds, loadConfig, planningStore } from "../config/config.ts";
import { ageOf } from "../shared/age.ts";
import { clearableAsks } from "../attention/asks-import.ts";
import { machineRepos } from "../fleet/door.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { kindOfName, topicOfName } from "../roles/door.ts";
import { asksDirOf } from "../attention/door.ts";
import { run, git, lines, ageSecs } from "./tidy-read.ts";
import {
  processCwds,
  worktreeFacts,
  collectBranches,
  collectCiRefs,
  collectSessionTmp,
} from "./tidy-sources-work.ts";
import { collectQuarantineDone, collectOldJobs, collectPlanningLeaks } from "./tidy-sources-rows.ts";
import { collectReleases, collectLooseFiles } from "./tidy-sources-machine.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

/** When NAME's record in DIR was last written (ms), or null. */
const changedAt = (dir: string, name: string) => {
  try {
    return recordChangedAt(dir, name);
  } catch {
    // fallback: the record went since its read
    return null;
  }
};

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
  table?: Map<number, { ppid: number; args: string }>;
  readCwds?: CwdsRead;
} = {}) {
  const loops = join(main, ".loops");
  let procs: Map<number, { ppid: number; args: string }> | null = table ?? null;
  if (!procs)
    try {
      procs = processTable();
    } catch {
      // fallback: an unread table is unknown: every release stays, and no topic's claudes are counted
      procs = null;
    }
  // The claudes' folders: from the lsof sweep above, then one more read for those it left out
  // (one started since, one it couldn't read, or all of them when it failed).
  const folders: Map<number, string | null> = new Map(processCwds(lsof)?.map((c) => [c.pid, c.cwd]));
  const missed = procs ? sessionPids(procs, env).filter((pid) => !folders.has(pid)) : [];
  const claudeCwds = missed.length ? readCwds(missed) : new Map<number, string | null>();
  for (const [pid, cwd] of claudeCwds) folders.set(pid, cwd);
  const { worktrees, cwds } = worktreeFacts({ main, base, env, lsof, claudes: claudeCwds, outstanding });
  const byName = new Map(worktrees.map((w) => [w.name, w]));

  const sessionsDir = sessionsDirFor(main, env);
  const records = readRecords(sessionsDir);
  // Every record the list reads, this checkout's and each machine repo's, read in one pass:
  // one ps (passProbe) and one daemon read serve them all (RISA-4038).
  const pass: Map<string, Map<string, SessionRecord>> = new Map([
    [sessionsDir, new Map(records.map((r) => [r.name, r.record]))],
  ]);
  for (const r of machineRepos(env)) {
    const d = sessionsDirOf(r);
    if (!pass.has(d))
      try {
        pass.set(d, new Map(readRecords(d).map((x) => [x.name, x.record])));
      } catch {
        // fallback: an unreadable folder is releaseKeep's to name; its records are read alone
      }
  }
  const probe = passProbe(
    [...pass.values()].flatMap((m) => [...m.values()].map((record) => ({ record }))),
    now,
  );
  const sessions = records.map(({ name, record }: ReturnType<typeof readRecords>[number]) => {
    // An orchestrator's worktree is its topic's, a planner's and a hotfix's their session's name.
    const kind = kindOfName(name);
    const worktree =
      kind === "prd" ? topicOfName(name, kind) : kind === "plan" || kind === "hotfix" ? name : null;
    const w = worktree ? byName.get(worktree) : undefined;
    const state = liveState(record, { now, probe }).state;
    const mtime = changedAt(sessionsDir, name);
    const startedMs = Date.parse(record.started ?? "");
    const changed = Math.max(mtime ?? NaN, Number.isNaN(startedMs) ? -Infinity : startedMs);
    return {
      name,
      // An unknown read is never taken for a dead session (recordLive).
      live: state !== "dead",
      state,
      headless: isHeadless(record),
      ended: !!record.ended,
      ...(record.pid ? { pid: record.pid } : {}),
      ageSecs: mtime === null ? null : Math.floor((now - changed) / 1000),
      rotating: !!record.rotating,
      worktree,
      worktreeless: record.kind === "backlog" || record.kind === "recovery",
      worktreeExists: worktree ? existsSync(join(loops, worktree)) : undefined,
      ...(w ? { branch: w.branch, landed: w.landed } : {}),
    };
  });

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
  const branches = collectBranches({ main, env, checkedOut });

  const remotes = lines(git(main, ["remote"]).out);
  const staleRemotes = remotes.includes("origin")
    ? lines(git(main, ["remote", "prune", "--dry-run", "origin"]).out)
        .map((l) => /\[would prune\]\s+(\S+)/.exec(l)?.[1])
        .filter((r): r is string => !!r)
    : [];

  const ciRefs = remotes.includes("origin") ? collectCiRefs(main, now) : [];

  const locks = (base.locks ?? [])
    .filter((l) => ["slot", "lease"].includes(l.kind))
    .map((l) => ({
      kind: l.kind,
      path: l.path,
      alive: l.alive,
      holder: l.holder,
      pid: l.pid ?? null,
      ageSecs: ageSecs(l.path, now),
    }));

  // The hooks decide what's left over: test databases no worktree owns (by name
  // alone, B-440), and the stack's data no worktree's stack uses.
  const names = worktrees.map((w) => w.name);
  const testDbOrphans = factList("orphan", runHook("testDb", ["orphans", ...names], { env }).out);
  // Only when every stack is known: a failed stackReady could drop a stack in
  // use from the projects, and a failed listing may be partial.
  const projects = worktrees.flatMap((w) => (w.stack ? [w.stack] : []));
  const unknownStacks = base.worktrees.filter((w) => w.stackFailed).map((w) => w.name);
  const left = unknownStacks.length ? null : runHook("stackLeftovers", projects, { env });
  const volumesSkipped = unknownStacks.length
    ? `the stackReady hook failed for ${unknownStacks.join(", ")}, so which stacks are in use is unknown`
    : left && !left.ok && left.status !== 127
      ? `the stackLeftovers hook failed${left.err ? ` (${left.err.split("\n")[0]})` : ""}`
      : undefined;
  const volumes = (left?.ok ? factList("volume", left.out) : []).map((l) => {
    const [name, , ...why] = l.split(" ");
    return { name, why: why.join(" ") };
  });

  const hangs = join(loops, ".browser-hangs");
  const hangLogs = existsSync(hangs)
    ? readdirSync(hangs)
        .filter((f: string) => f.endsWith(".log"))
        .map((f: string) => ({ path: join(hangs, f), ageSecs: ageSecs(join(hangs, f), now) ?? 0 }))
    : [];

  const looseFiles = collectLooseFiles(loops, listedWorktrees, now);

  const backlog = join(HERE, "backlog-front.ts");
  const json = (args: string[]) => {
    if (!existsSync(backlog)) return null;
    const r = run(process.execPath, [...TS_HOOK_ARGS, backlog, ...args], { cwd: main, env });
    try {
      return r.ok ? JSON.parse(r.out) : null;
    } catch {
      // fallback: an unread backlog lists nothing to remove
      return null;
    }
  };

  const allItems = json(["list", "--all", "--json"]);
  const registry:
    { topic: string; flags: string[]; state: string; waiting: number; notes?: string }[] | null = json([
    "prd",
    "list",
    "--json",
  ]);

  // Landed topics with leftovers: every topic the registry or a prd/ worktree names.
  const kinds = branchKinds();
  const prdWorktree = (topic: string) =>
    worktrees.find((w) => w.branch === kinds.branch("prd", topic))?.name ?? null;
  const topics = [...new Set([...(registry ?? []).map((r) => r.topic), ...(prdWorktrees ?? [])])];
  // The configured trunk, as dispatch/finish-facts.ts reads it.
  const landTrunk = env.TRUNK || kinds.trunk;
  const plain = landedTopics(main, topics, landTrunk, { rows: registry });
  const code = landedWithCode(
    main,
    topics.filter((t) => !plain[t]),
    landTrunk,
  );
  const landed = topics
    .filter((t) => plain[t] || code[t])
    .map((topic) => {
      const row = registry?.find((r) => r.topic === topic);
      return {
        topic,
        code: !plain[topic],
        standing: !!row?.flags.includes("standing"),
        worktree: prdWorktree(topic),
        rowDone: row ? row.flags.includes("done") : null,
      };
    });

  // Branches still carrying planning files, only when they belong in the store.
  const { config } = loadConfig();
  const planning = !!planningStore(config);
  const planningLeaks = planning ? collectPlanningLeaks(main, landTrunk, kinds.kept, config.paths.plans) : [];

  // Live claudes in each topic's prd/ and slice worktrees.
  const claudes: { topic: string; pid: number; worktree: string }[] = [];
  const releases = collectReleases({ main, env, now, cwds, procs, probe });
  if (procs) {
    const reals: Map<string, string> = new Map();
    const realOf = (p: string) => {
      if (!reals.has(p))
        try {
          reals.set(p, realpathSync(p));
        } catch {
          // fallback: a folder gone since is known by its own path
          reals.set(p, p);
        }
      return reals.get(p) as string;
    };
    const cwdFor = (pid: number) => {
      const c = folders.get(pid);
      return c ? realOf(c) : null;
    };
    const folderOf: CwdsRead = (pids) => new Map(pids.map((pid) => [pid, cwdFor(pid)]));
    for (const w of worktrees) {
      const topic = kinds.nameOf(w.branch, "prd") ?? kinds.sliceOf(w.branch)?.topic;
      if (!topic) continue;
      let dir = join(loops, w.name);
      try {
        dir = realpathSync(dir);
      } catch {
        // fallback: a worktree gone since the list has no claude in it
        continue;
      }
      for (const pid of oursIn(dir, { table: procs, env, read: folderOf }).live)
        claudes.push({ topic, pid, worktree: w.name });
    }
  }

  // A moved asks folder's sent files; an unreadable folder or mark gives none.
  const asksDir = asksDirOf(main, env);
  let sentAsks: { dir: string; go: string[]; kept: string[]; age: string } | undefined;
  try {
    const { at, go, kept } = clearableAsks(asksDir, { now });
    if (at) sentAsks = { dir: asksDir, go, kept, age: ageOf(now - Date.parse(at)) };
  } catch {
    // fallback: an unreadable folder or mark gives no file to delete
    sentAsks = undefined;
  }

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
  };
}
