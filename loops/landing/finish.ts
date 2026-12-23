#!/usr/bin/env node
// The finish of a landed topic whose orchestrator stopped short (RISA-811): its
// sessions ended, its worktree and slot removed, its row done, with one report.
// Pure decision, thin CLI (the dispatch/resume-decision.ts and commands/tidy.ts pattern).
//
//   - finishDecision(facts): what to do with one topic:
//       running  not landed, a standing topic (it never finishes), or landed with
//                work left (RISA-1248): a slice its plan still has to run
//                (landed.ts planLeft) or an item not landed (itemsLeftOf), as
//                commands/rm.sh's done check reads them; the why names it, and the
//                dispatcher reopens the topic rather than finishing it. With no
//                slice left, an in-progress item isn't left (RISA-1293): rm's
//                close-out sweep lands it; an inbox one still is. Nor is a blocked
//                one (RISA-1268) or a triaged one (RISA-4392, as rm and the pick's
//                landed guard read them): the topic closes (finish removes its
//                worktree) but isn't marked done, and the why names them
//       clean    landed, and nothing is left: no worktree, no slot, its row done
//       wait     a recorded session is busy (a running call in any of its
//                heartbeat records, or an event in the last idle minutes), or a
//                landing journal names its branch, or the registry or the
//                topic's items can't be read; or, with no report reason, a live
//                claude's folder can't be read, so it may work in the worktree
//                (RISA-4588)
//       report   kept, nothing ended: a code tail, a dirty worktree, slice
//                worktrees left, a live claude in the worktree no record names,
//                a live recorded session with no heartbeat record, or no worktree
//                left with a slot or a row not done (the line that clears it);
//                null instead when its key (reportKey: topic, reasons, tip) is
//                in facts.reported, so a kept tip is reported once
//       act      { end: [the recorded live sessions], rm: true }: only once every
//                report reason is ruled out
//   - finishPick(candidates, { paused, draining, reported }): the dispatcher's one
//     topic this tick (finishStep in dispatch.mjs): the first in row order whose
//     decision is act, or a report not yet filed; passing over a standing one, one
//     that waits, a report already filed (a null decision, or its key in
//     reported), and an act that failed at this tip (failedKey in reported).
//     None while paused or draining.
//   - idleOf(heartbeats, now, idleMs): the idle reading finishDecision waits on, shared
//     with land-idle.ts: the running call in any record, else the minutes since the
//     last event; idle when no call runs and that event is at least the window old.
//   - landedWithCode(repo, topics, trunk): the topics whose last landing is in
//     the trunk and with code past it (landed.ts's tailOf `code`): { [topic]:
//     { sha } }. The caller leaves standing topics out, as for landedTopics.
//   - gatherFinish(topic, opts): the facts, from git, the registry, the session
//     records, the process table (the providers' oursIn), the heartbeat folder and
//     the landing journals.
//
// CLI: node landing/finish.ts <topic> [--dry-run] [--json]   (prd finish)
//   acts on the decision: end-session.sh for each recorded session, then commands/rm.sh
//   <topic> from the main checkout (never --force), then one report (session
//   `finish`) naming what it ended and rm's lines, or what it kept and why.
//   --dry-run prints the decision and changes nothing; --json prints JSON. Its
//   report keys are the dispatcher's (.loops/.dispatch.json `finish.reported`):
//   it reads them and adds each report's it files, so an unchanged reason is
//   reported once whichever of the two files it. An act appends a `rescue` event
//   (landing/land-retry.ts recordRescue; the dispatcher's own finish isn't one).
// Env: TRUNK, RISA_MAIN, RISA_SESSIONS_DIR (the heartbeat folder beside it),
// RISA_LANDING_DIR, RISA_ASKS_DIR, RISA_FINISH_IDLE_MIN (10).
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { branchKinds, loadConfig, toolCmd } from "../config/config.ts";
import { heartbeatDirOf, readHeartbeats } from "../sessions/heartbeat.ts";
import { type Journal, JournalDown, journalOf } from "./journal-store.ts";
import {
  blockedOf,
  doneFlags,
  forgetLocalBranches,
  inProgressOf,
  itemsLeft,
  itemsOf,
  landedTopics,
  localBranches,
  planLeft,
  tailOf,
  triagedOf,
  trunkFactsAt,
  workItemsLeft,
} from "./landed.ts";
import { type CwdsRead, processTable } from "../shared/processes.ts";
import { oursIn } from "../providers/door.ts";
import { readRecords, recordLive } from "../sessions/sessions.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { planFile, planText } from "../planning/door.ts";
import { asksDirOf } from "../attention/door.ts";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A recorded session is idle once its last heartbeat event is this many minutes old. */
export const IDLE_MIN = 10;

export type Heartbeat = {
  running?: Record<string, { tool?: string; at?: string }>;
  firstAt?: string | null;
  lastStart?: string | null;
  lastEnd?: string | null;
  stoppedAt?: string | null;
  agent?: string | null;
};
export type FinishFacts = {
  topic: string;
  /** in landedTopics or landedWithCode */
  landed: boolean;
  /** the landing merge */
  sha?: string | null;
  /** landed.ts's tail kind */
  tail?: string | null;
  tailCommits?: number;
  branch?: string | null;
  /** the branch's tip */
  tip?: string | null;
  worktree?: { name: string; dir: string; dirty: boolean } | null;
  /** the slot its worktree's name holds */
  slot?: string | null;
  sliceWorktrees?: string[];
  /** null: no row */
  row?: { topic: string; flags: string[] } | null;
  /** why the registry couldn't be read */
  registryError?: string;
  /** the plan's path in the repo, as messages name it */
  planPath?: string;
  /** the plan's slices still to run (planLeft; null: no slice table to read); left out: none */
  slicesLeft?: string[] | null;
  /** the topic's items not landed (null: unreadable); left out: none */
  itemsLeft?: string[] | null;
  /** those of them in-progress, which rm's close-out sweep lands once no slice is left (RISA-1293); left out: none */
  itemsInProgress?: string[];
  /** those of them blocked (RISA-1268): with no slice left, not work left, but the topic isn't marked done; left out: none */
  itemsBlocked?: string[];
  /** those of them triaged (RISA-4392): follow-ups awaiting rehome, read as the blocked ones are; left out: none */
  itemsTriaged?: string[];
  /** the recorded live ones */
  sessions?: { name: string; pid: number; heartbeats: Heartbeat[] }[];
  /** live claude pids in the worktree no record names */
  unrecorded?: number[];
  /** live claude pids no record of the topic names, whose folder couldn't be read: they may work in the worktree */
  unread?: number[];
  journal?: { branch: string; step?: string } | null;
  /** the journal is on the hub and the hub couldn't be asked: journal stays null, and finish waits */
  journalError?: string;
  now?: number;
  idleMin?: number;
  /** the report keys already filed */
  reported?: string[];
};

export type Reason = { reason: string; why: string; line?: string };
export type FinishDecision =
  | { kind: "running" | "clean"; topic: string; why: string }
  | { kind: "wait"; topic: string; why: string; waits: string[] }
  | { kind: "report"; topic: string; why: string; reasons: Reason[]; key: string }
  | { kind: "act"; topic: string; why: string; end: string[]; rm: true };

/** The key a report is filed under: once per topic, reasons and tip. */
export const reportKey = (topic: string, reasons: string[], tip: string | null | undefined) =>
  `${topic}\t${reasons.join("+")}\t${tip || "-"}`;

/** The key a failed act is filed under, so the dispatcher tries it once per tip. */
export const failedKey = (topic: string, tip: string | null | undefined) => reportKey(topic, ["failed"], tip);

/** CANDIDATES in row order. */
export function finishPick<
  C extends { topic: string; standing?: boolean; tip?: string | null; decision: FinishDecision | null },
>(
  candidates: C[],
  {
    paused = false,
    draining = false,
    reported = [],
  }: { paused?: boolean; draining?: boolean; reported?: string[] } = {},
): C | null {
  if (paused || draining) return null;
  for (const c of candidates) {
    const d = c.decision;
    if (c.standing || !d) continue;
    if (d.kind === "act" && !reported.includes(failedKey(c.topic, c.tip))) return c;
    if (d.kind === "report" && !reported.includes(d.key)) return c;
  }
  return null;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The newest event in a session's heartbeat records, in ms (0: none). */
const lastEvent = (hb: Heartbeat[]) =>
  Math.max(
    0,
    ...hb.flatMap((r) =>
      [r.firstAt, r.lastStart, r.lastEnd, r.stoppedAt].map((t) => Date.parse(t ?? "") || 0),
    ),
  );

/**
 * The idle reading of one session's heartbeat records (finishDecision's, and land-idle.ts's):
 * the running call in any of them, else how long since the last event. Idle: no call running
 * and the last event at least IDLE_MS old.
 */
export function idleOf(
  hb: Heartbeat[],
  now: number,
  idleMs: number,
): { call: { tool?: string; at?: string } | null; ago: number; minutes: number; idle: boolean } {
  const call = hb.flatMap((r) => Object.values(r.running ?? {}))[0] ?? null;
  const ago = now - lastEvent(hb);
  return { call, ago, minutes: Math.max(0, Math.floor(ago / 60_000)), idle: !call && ago >= idleMs };
}

/** null: a report already filed for this key. */
export function finishDecision(facts: FinishFacts): FinishDecision | null {
  const { topic } = facts;
  const branch = facts.branch ?? branchKinds().branch("prd", topic);
  if (facts.row?.flags?.includes("standing"))
    return { kind: "running", topic, why: `${topic} is standing: it never finishes` };
  if (facts.registryError)
    return {
      kind: "wait",
      topic,
      why: "the PRD registry can't be read",
      waits: [`the PRD registry can't be read (${facts.registryError})`],
    };
  if (facts.journalError)
    return {
      kind: "wait",
      topic,
      why: "the landing journal can't be read",
      waits: [`the landing journal can't be read, so a landing may be under way (${facts.journalError})`],
    };
  if (!facts.landed)
    return { kind: "running", topic, why: `${branch} hasn't landed with nothing left to run` };
  // Merged is not finished (RISA-1248): the plan's slices and the items, as commands/rm.sh's done check reads them.
  if (facts.itemsLeft === null)
    return {
      kind: "wait",
      topic,
      why: `${topic}'s items can't be read`,
      waits: [`${topic}'s items can't be read (${toolCmd.backlog} list --all --prd ${topic})`],
    };
  const left: string[] = [];
  if (facts.slicesLeft === null)
    left.push(`${facts.planPath ?? planFile({}, topic, "plan")} has no _Status_ slice table to read`);
  else if (facts.slicesLeft?.length) left.push(`slices ${facts.slicesLeft.join(", ")} are still to run`);
  // No slice left: the in-progress items are the close-out sweep's (commands/rm.sh), not work left (RISA-1293).
  // Nor blocked ones (RISA-1268) or triaged ones (RISA-4392): the topic closes, its worktree freed, but
  // isn't marked done. The pick's landed guard (dispatch/facts.ts withItemsLanded) reads the same rule: an
  // item left here and not there is a dead lane neither reopened nor finished.
  const items = workItemsLeft(
    facts.itemsLeft ?? [],
    facts.itemsInProgress,
    facts.slicesLeft,
    facts.itemsBlocked,
    facts.itemsTriaged,
  );
  if (items.length) left.push(`${items.join(", ")} aren't landed yet`);
  const parkedAs = (word: string, ids: string[] = []) => {
    const of = facts.slicesLeft?.length === 0 ? (facts.itemsLeft ?? []).filter((id) => ids.includes(id)) : [];
    return of.length ? [`${of.join(", ")} ${word}`] : [];
  };
  const parked = [...parkedAs("blocked", facts.itemsBlocked), ...parkedAs("triaged", facts.itemsTriaged)];
  const notDone = parked.length ? `; ${parked.join("; ")}: not marked done` : "";
  if (left.length)
    return {
      kind: "running",
      topic,
      why: `${branch} has landed, but its work isn't done: ${left.join("; ")}`,
    };

  const now = facts.now ?? Date.now();
  const idleMs = (facts.idleMin ?? IDLE_MIN) * 60_000;
  const sessions = facts.sessions ?? [];
  const waits: string[] = [];
  if (facts.journal)
    waits.push(
      `a landing of ${facts.journal.branch} is in flight (its journal is at ${facts.journal.step ?? "?"}; if it was cut off: ${toolCmd.prd} land --resume ${facts.journal.branch})`,
    );
  for (const s of sessions) {
    const hb = s.heartbeats ?? [];
    if (!hb.length) continue; // a report reason, below
    const { call, idle, minutes } = idleOf(hb, now, idleMs);
    if (call) waits.push(`${s.name} is running a call (${call.tool ?? "a tool"})`);
    else if (!idle) waits.push(`${s.name}'s last event was ${minutes} min ago`);
  }
  if (waits.length) return { kind: "wait", topic, why: waits.join("; "), waits };

  const reasons: Reason[] = [];
  if (facts.tail === "code")
    reasons.push({
      reason: "code",
      why: `${branch} has ${plural(facts.tailCommits ?? 0, "commit")} past its last landing that aren't Markdown only`,
      line: `land it (${toolCmd.prd} land ${branch}) or drop it by hand`,
    });
  const wt = facts.worktree ?? null;
  if (wt) {
    if (wt.dirty)
      reasons.push({
        reason: "dirty",
        why: `its worktree ${wt.name} has uncommitted changes`,
        line: `commit or drop them in ${wt.dir}`,
      });
    const slices = facts.sliceWorktrees ?? [];
    if (slices.length)
      reasons.push({
        reason: "slices",
        why: `slice worktrees ${slices.join(", ")} are left`,
        line: slices.map((n) => `${toolCmd.prd} rm ${n}`).join("; "),
      });
    const unrecorded = facts.unrecorded ?? [];
    if (unrecorded.length)
      reasons.push({
        reason: "unrecorded",
        why: `a claude no session record names works in ${wt.name} (pid ${unrecorded.join(", ")})`,
        line: "ask it, then close it",
      });
    for (const s of sessions.filter((s) => !(s.heartbeats ?? []).length))
      reasons.push({
        reason: "no-heartbeat",
        why: `${s.name} (pid ${s.pid}) is live with no heartbeat record, so whether it is idle is unknown`,
        line: `ask it, then ${toolCmd.prd} end ${s.name}`,
      });
  } else {
    if (facts.slot)
      reasons.push({
        reason: "slot",
        why: `its slot ${facts.slot} is left with no worktree`,
        line: `${toolCmd.prd} tidy --yes`,
      });
    // A blocked or triaged item keeps the row from done (RISA-1268): no line offers to mark it.
    const flags = facts.row && !parked.length ? doneFlags([facts.row], topic) : null;
    if (flags && "flags" in flags)
      reasons.push({
        reason: "row",
        why: `its registry row isn't done`,
        line: `${toolCmd.backlog} prd set ${topic} flags=${flags.flags.join(",")}`,
      });
    if (!reasons.length)
      return {
        kind: "clean",
        topic,
        why: parked.length ? `landed${notDone}` : "landed, and nothing is left",
      };
  }
  if (reasons.length) {
    const key = reportKey(
      topic,
      reasons.map((r) => r.reason),
      facts.tip,
    );
    if ((facts.reported ?? []).includes(key)) return null;
    return { kind: "report", topic, why: reasons.map((r) => r.why).join("; "), reasons, key };
  }
  // An unread folder is never "not here" (RISA-4588): the next try reads it again.
  if (wt && facts.unread?.length) {
    const why = `the folder of a live claude can't be read (pid ${facts.unread.join(", ")}), so it may work in ${wt.name}`;
    return { kind: "wait", topic, why, waits: [why] };
  }
  const end = sessions.map((s) => s.name);
  return {
    kind: "act",
    topic,
    why: `landed${facts.tail && facts.tail !== "merged" ? ` (a ${facts.tail} tail)` : ""}, and ${end.length ? `${end.join(", ")} ${end.length === 1 ? "is" : "are"} idle` : "no session is live"}${notDone}`,
    end,
    rm: true,
  };
}

const tryGit = (repo: string, args: string[]) => {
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

/** The topics whose last landing is in the trunk with code past it. Never throws. */
export function landedWithCode(
  repo: string,
  topics: string[],
  trunk?: string,
): Record<string, { sha: string }> {
  const out: Record<string, { sha: string }> = {};
  try {
    const kinds = branchKinds();
    const tr = trunk ?? kinds.trunk;
    // One read of the branches, not a rev-parse per topic (RISA-3585); no topic, no read.
    const heads = topics.length ? localBranches(repo) : new Map<string, string>();
    for (const topic of topics) {
      const branch = kinds.branch("prd", topic);
      if (!heads.has(branch)) continue;
      const tail = tailOf(repo, branch, tr, topic, trunkFactsAt(repo, tr, heads));
      if (tail.landing && tail.kind === "code") out[topic] = { sha: tail.landing };
    }
  } catch (e) {
    console.error(`finish: couldn't read the landed topics with code: ${(e as Error).message}`);
  }
  return out;
}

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

/** The facts finishDecision reads, for TOPIC in the main checkout MAIN. opts.items: a stand-in for itemsOf. */
export function gatherFinish(
  topic: string,
  opts: {
    main: string;
    env?: NodeJS.ProcessEnv;
    now?: number;
    reported?: string[];
    table?: Map<number, { ppid: number; args: string }>;
    /** reads the claudes' folders; default sessions.ts cwdsOf */
    cwds?: CwdsRead;
    rows?: { topic: string; flags: string[] }[] | null;
    items?: (topic: string) => { id: string; status: string }[] | null;
    live?: Parameters<typeof recordLive>[1];
    /** the landing journal; default the project's (journalOf) */
    journal?: Journal;
  },
): FinishFacts {
  const { main, env = process.env, now = Date.now(), reported = [] } = opts;
  const kinds = branchKinds();
  const trunk = env.TRUNK || kinds.trunk;
  const loops = join(main, ".loops");
  const branch = kinds.branch("prd", topic);
  const tip = tryGit(main, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]) || null;
  // The decision reads the branches as they are now, not as the tick's gather found them (RISA-4427).
  forgetLocalBranches(main);

  let reg: Partial<FinishFacts> = {};
  let rows = opts.rows;
  if (rows === undefined) {
    const r = spawnSync(
      process.execPath,
      [...TS_HOOK_ARGS, join(HERE, "commands/backlog-front.ts"), "prd", "list", "--json"],
      {
        cwd: main,
        env,
        encoding: "utf8",
      },
    );
    try {
      rows = r.status === 0 ? JSON.parse(r.stdout) : null;
    } catch (e) {
      console.error(`finish: couldn't parse the PRD list: ${(e as Error).message}`);
      rows = null;
    }
    if (!rows)
      reg = { registryError: `${toolCmd.backlog} prd list failed: ${(r.stderr || r.stdout || "").trim()}` };
  }
  const row = rows?.find((r) => r.topic === topic) ?? null;

  const standing = !!row?.flags?.includes("standing");
  const readItems = opts.items ?? ((t: string) => itemsOf(main, t, env));
  const plain =
    !standing && tip ? landedTopics(main, [topic], trunk, { rows, items: readItems })[topic] : undefined;
  const code = !standing && tip && !plain ? landedWithCode(main, [topic], trunk)[topic] : undefined;
  const tail = tip && (plain || code) ? tailOf(main, branch, trunk, topic) : null;
  // What's left of a landed topic's work (RISA-1248): its plan's slices and its items.
  let work: Partial<FinishFacts> = {};
  if (tip && (plain || code)) {
    let plan = "";
    let planPath: string | undefined;
    try {
      const { config } = loadConfig();
      planPath = planFile(config, topic, "plan");
      plan = planText(config, main, topic, "plan", { ref: branch }) ?? "";
    } catch (e) {
      console.error(`finish: couldn't read the plan of ${topic}: ${(e as Error).message}`);
    }
    const items = readItems(topic);
    work = {
      planPath,
      slicesLeft: planLeft(main, branch, trunk, plan),
      itemsLeft: items && itemsLeft(items),
      itemsInProgress: inProgressOf(items ?? []),
      itemsBlocked: blockedOf(items ?? []),
      itemsTriaged: triagedOf(items ?? []),
    };
  }

  const listed = worktreeList(main);
  const own = listed.find((w) => w.branch === branch);
  const dir = own ? real(own.path) : null;
  const worktree =
    own && dir ? { name: basename(own.path), dir, dirty: !!tryGit(dir, ["status", "--porcelain"]) } : null;
  const sliceWorktrees = listed
    .filter((w) => kinds.sliceOf(w.branch)?.topic === topic)
    .map((w) => basename(w.path));

  const slotName = worktree?.name ?? topic;
  const slots = join(loops, ".slots");
  let slot: string | null = null;
  if (existsSync(slots))
    for (const n of readdirSync(slots)) {
      let holder = "";
      try {
        holder = readFileSync(join(slots, n, "name"), "utf8").trim();
      } catch {
        // fallback: not a slot
      }
      if (holder === slotName) slot = join(slots, n);
    }

  const sessionsDir = env.RISA_SESSIONS_DIR || join(loops, ".sessions");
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
    heartbeats: readHeartbeats(heartbeatDir, (s: string, pid: number) => s === name && pid === record?.pid),
  }));
  const pids = new Set(sessions.map((s) => s.pid));
  const scan = dir
    ? oursIn(dir, { table: opts.table ?? processTable(), env, read: opts.cwds })
    : { live: [], unread: [] };
  const unrecorded = scan.live.filter((p) => !pids.has(p));
  const unread = scan.unread.filter((p) => !pids.has(p));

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
    sessions,
    unrecorded,
    unread,
    ...journal,
    now,
    idleMin: Number.isFinite(idleMin) && env.RISA_FINISH_IDLE_MIN ? idleMin : IDLE_MIN,
    reported,
  };
}

/** The decision as text lines. */
export function formatDecision(d: FinishDecision | null, topic: string) {
  if (!d) return [`finish ${topic}: reported already (this tip, these reasons): nothing to do`];
  const head = `finish ${topic}: ${d.kind}: ${d.why}`;
  if (d.kind === "report")
    return [head, ...d.reasons.map((r) => `  - ${r.why}${r.line ? ` (${r.line})` : ""}`)];
  if (d.kind === "act")
    return [head, `  end: ${d.end.length ? d.end.join(", ") : "none"}`, `  then: ${toolCmd.prd} rm ${topic}`];
  return [head];
}

/**
 * Applies an act or report decision: ends the sessions, runs commands/rm.sh, files the
 * report. Returns what it did. opts.name: the worktree's name for rm.
 */
export function applyFinish(
  d: FinishDecision,
  { main, env = process.env, name = d.topic }: { main: string; env?: NodeJS.ProcessEnv; name?: string },
) {
  const bash = (script: string, args: string[]) => {
    const r = spawnSync("bash", [join(HERE, script), ...args], { cwd: main, env, encoding: "utf8" });
    return {
      ok: r.status === 0,
      lines: `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter((l) => l.trim()),
    };
  };
  const ended: string[] = [];
  let text: string[];
  let ok = true;
  if (d.kind === "act") {
    let failed: string | null = null;
    let failLines: string[] = [];
    for (const s of d.end) {
      const r = bash("sessions/end-session.sh", [s]);
      if (!r.ok) {
        failed = s;
        failLines = r.lines;
        break;
      }
      ended.push(s);
    }
    if (failed) {
      ok = false;
      text = [
        `${toolCmd.prd} finish ${d.topic}: kept it: couldn't end ${failed}${ended.length ? ` (ended ${ended.join(", ")})` : ""}:`,
        ...failLines.map((l) => `  ${l}`),
      ];
    } else {
      const rm = bash("commands/rm.sh", [name]);
      ok = rm.ok;
      text = [
        `${toolCmd.prd} finish ${d.topic}: ${ended.length ? `ended ${ended.join(", ")}; ` : ""}${rm.ok ? `removed ${name}` : `${toolCmd.prd} rm ${name} failed`}:`,
        ...rm.lines.map((l) => `  ${l}`),
      ];
    }
  } else if (d.kind === "report") {
    text = [
      `${toolCmd.prd} finish ${d.topic}: kept it, nothing ended:`,
      ...d.reasons.map((r) => `- ${r.why}${r.line ? ` (${r.line})` : ""}`),
    ];
  } else return { ok, ended, report: null, filed: false };
  const r = spawnSync(
    process.execPath,
    [
      join(HERE, "commands", "ask-front.ts"),
      "ask",
      "--topic",
      d.topic,
      "--session",
      "finish",
      "--report",
      text.join("\n"),
    ],
    {
      cwd: main,
      encoding: "utf8",
      env: { ...env, RISA_ASKS_DIR: asksDirOf(main, env) },
    },
  );
  if (r.status !== 0) console.error(`finish: couldn't file the report: ${(r.stderr || "").trim()}`);
  return { ok: ok && r.status === 0, ended, report: text.join("\n"), filed: r.status === 0 };
}

/** The dispatcher's state file in MAIN (dispatch.mjs pathsOf `state`). */
const stateFile = (main: string) => join(main, ".loops", ".dispatch.json");

/** The report keys filed so far: the dispatcher's `finish.reported`, [] when unreadable. */
export function readReported(main: string) {
  try {
    const r = JSON.parse(readFileSync(stateFile(main), "utf8"))?.finish?.reported;
    return Array.isArray(r) ? r.filter((k) => typeof k === "string") : [];
  } catch (e) {
    // fallback: no state file yet is normal; anything else is reported
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`finish: couldn't read the reported keys: ${(e as Error).message}`);
    return [];
  }
}

/** Adds KEY to the dispatcher's `finish.reported` (re-read, then a temp file and a rename). */
export function addReported(main: string, key: string) {
  const file = stateFile(main);
  let s: any = {};
  try {
    s = JSON.parse(readFileSync(file, "utf8")) ?? {};
  } catch (e) {
    // fallback: no state file yet is normal; anything else is reported
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`finish: couldn't read the dispatch state: ${(e as Error).message}`);
  }
  const reported = Array.isArray(s.finish?.reported) ? s.finish.reported : [];
  if (reported.includes(key)) return;
  s.finish = { ...s.finish, reported: [...reported, key] };
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`);
  renameSync(tmp, file);
}

async function main() {
  const argv = process.argv.slice(2);
  let dry = false;
  let json = false;
  let topic: string | null = null;
  const usage = `usage: ${toolCmd.prd} finish <topic> [--dry-run] [--json]`;
  for (const a of argv) {
    if (a === "--dry-run" || a === "-n") dry = true;
    else if (a === "--json") json = true;
    else if (a === "-h" || a === "--help") return console.log(usage);
    else if (!a.startsWith("-") && !topic) topic = a;
    else {
      console.error(usage);
      process.exit(2);
    }
  }
  if (!topic) {
    console.error(usage);
    process.exit(2);
  }
  const named = topic!; // the guard above exits without one
  const mainDir =
    process.env.RISA_MAIN ||
    (tryGit(HERE, ["worktree", "list", "--porcelain"]) ?? "").split("\n")[0].replace(/^worktree /, "");
  const facts = gatherFinish(named, { main: mainDir, reported: readReported(mainDir) });
  const d = finishDecision(facts);
  if (dry || !d || !["act", "report"].includes(d.kind)) {
    if (json) console.log(JSON.stringify({ decision: d }, null, 2));
    else console.log(formatDecision(d, named).join("\n"));
    return;
  }
  // A finish by hand is a rescue (landing/land-retry.ts): the third in 7 days reports itself.
  // Loaded only here (it reaches backlog/ through attention); a rescue record never breaks finish.
  if (d.kind === "act")
    try {
      const { recordRescue } = await import("./land-retry.ts");
      recordRescue("finish", { evidence: `finish ${topic}`, cwd: mainDir });
    } catch {
      // fallback: a signal never fails its caller
    }
  const did = applyFinish(d, { main: mainDir, name: facts.worktree?.name ?? named });
  if (d.kind === "report" && did.filed) addReported(mainDir, d.key);
  if (json) console.log(JSON.stringify({ decision: d, ...did }, null, 2));
  else console.log(did.report ?? formatDecision(d, named).join("\n"));
  if (!did.ok) process.exit(1);
}

if (isMain(import.meta.url)) await main();
