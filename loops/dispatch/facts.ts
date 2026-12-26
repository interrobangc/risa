// The dispatcher's facts (moved from loops/dispatch.mjs): superseded sessions, the push
// lines, the worktrees and the facts builder every tick reads (gather).
import { realpathSync } from "node:fs";
import { hostname } from "node:os";
import { COORDINATOR_LINE, doneTopicsOf, listAsks, TENDER_LINE } from "../attention/door.ts";
import { thisMachine } from "../store/live-backend.ts";
import { jobState, readRecords as readJobRecords, liveWait } from "../jobs/door.ts";
import {
  heartbeatDirOf,
  idleEndOf,
  isHeadless,
  liveState,
  readHeartbeats,
  readRecord,
  wrappedAs,
  writeRecord,
} from "../sessions/door.ts";
import { workSwitch } from "../config/machine.ts";
import { idleOf } from "./finish.ts";
import { wordsSince } from "../messaging/door.ts";
import {
  blockedOf,
  holdsCode,
  inProgressOf,
  itemsLeft,
  itemsOf,
  landedTopics,
  triagedOf,
  workItemsLeft,
} from "../landing/door.ts";
import { sessionsMayHaveChanged, withTickMemo } from "../shared/tick-memo.ts";
import {
  URGENT_TOPIC,
  claimedBy,
  readGoes,
  selfEndMemory,
  standingMemory,
  waitedItems,
  waveMinOf,
} from "../scheduling/door.ts";
import { readLoadGate } from "../queueing/door.ts";
import { isOurs, isService } from "../providers/door.ts";
import "../config/config-or-exit.ts";
import { readBacklog, tickRead } from "../../backlog/door.ts";
import { areasIn } from "../context-map.ts";
import { storeTopics, isLateCard } from "../planning/door.ts";
import { cwdOf, processOf, processTable } from "../shared/processes.ts";
import { backlogIds, branchKinds, configPath, loadConfig, toolCmd } from "../config/config.ts";
import { positive, prdCapOf, readState } from "./state.ts";
import type { DispatchState, pathsOf } from "./state.ts";
import { endSession } from "./end-session.ts";
import { inHandOf } from "./finish-facts.ts";
import { endedThemselves, recordsNow, selfEndedOf, sessionFacts } from "./facts-sessions.ts";
import type { Handed } from "./handed.ts";
import { nowOf } from "./cadence.ts";
import { endedWaits, laneWaits, waitHolds } from "./live-work.ts";
import type { TopicItems } from "./topic-items.ts";
import { worktreesOf } from "./worktrees.ts";
import type { Drain, UrgentItem } from "../scheduling/door.ts";

/** A tick's scope for the landed guard's trunk facts (landed.ts withTickMemo, RISA-3585). */
export { withTickMemo };

export type ProcessTable = Map<number, { ppid: number; args: string }>;

/** A tick's process table (tickProcesses): call it for the table; `stale()` after an act ends or rotates a session. */
export type TickProcesses = (() => ProcessTable) & { stale: () => void };

/**
 * One tick's process table (RISA-3006): READ (`ps -A`, shared/processes.ts processTable) on the first
 * call, the same table after, so a tick runs ps -A once however many steps read it, and none
 * when no step does. A failed read throws the same error on every call. `stale()`, called by a
 * step that ends or rotates a session (RISA-3046), drops the table: the next call reads it
 * again, once, so a later step (the keep-alive, the requests) never reads a killed session live.
 */
export function tickProcesses(read: () => ProcessTable = processTable): TickProcesses {
  let got: { table: ProcessTable } | { error: unknown } | null = null;
  const processes = () => {
    if (!got)
      try {
        got = { table: read() };
      } catch (error) {
        got = { error };
      }
    if ("error" in got) throw got.error;
    return got.table;
  };
  return Object.assign(processes, { stale: () => void (got = null) });
}

/** Marks PROCESSES stale when it is a tick's table (tickProcesses); a plain reader reads afresh anyway. */
export const staleProcesses = (processes: () => ProcessTable) =>
  (processes as Partial<TickProcesses>).stale?.();

/**
 * The earlier sessions a launch of SESSION supersedes (RISA-1249): its record's pid while
 * the record is live, and every live claude under `session.sh <session>` working in this
 * project's checkout (a reopen the record doesn't name, or one left running after its
 * worktree went): its cwd under the record's dir or MAIN (the main checkout, its `.loops/`
 * worktrees within), so another project's session of the same name is never ended
 * (RISA-1506). One running a call (finish.ts idleOf) is `busy`: never ended mid-call, the
 * launch waits a tick. The scan's ends are signalled, so it never takes a background session's
 * claude (isOurs without `background`, RISA-4249), nor the program's own service
 * (isService, RISA-4491); a live record's own pid, such a
 * claude included, is taken by the record (a headless one through `headless.ts stop`, RISA-4463). Pure.
 */
export function supersededOf(
  session: string,
  {
    record,
    live,
    table,
    env,
    cwdOf,
    main,
    heartbeats,
  }: {
    record: Record<string, any> | null;
    live: boolean;
    table: Map<number, { ppid: number; args: string }>;
    /** Where the program's command is looked up. */
    env?: NodeJS.ProcessEnv;
    cwdOf: (pid: number) => string | null;
    main: string;
    /** SESSION's, read only once a pid is there to judge. */
    heartbeats: () => { session: string; pid: number; running?: Record<string, { tool?: string }> }[];
  },
): { end: { pid: number; headless: boolean }[]; busy: { pid: number; tool: string }[] } {
  const headless = live && isHeadless(record);
  const pids = new Set(live && Number(record?.pid) > 0 ? [Number(record?.pid)] : []);
  const roots = [record?.dir, main]
    .filter((d) => typeof d === "string" && d)
    .map((d) => (d as string).replace(/\/+$/, ""))
    .filter(Boolean);
  const ours = (pid: number) => {
    const cwd = cwdOf(pid);
    return !!cwd && roots.some((r) => cwd === r || cwd.startsWith(`${r}/`));
  };
  for (const pid of table.keys())
    if (
      isOurs(table.get(pid)?.args ?? "", { env }) &&
      !isService(table.get(pid)?.args ?? "") &&
      wrappedAs(pid, table, env) === session &&
      ours(pid)
    )
      pids.add(pid);
  const end: { pid: number; headless: boolean }[] = [];
  const busy: { pid: number; tool: string }[] = [];
  const beats = pids.size ? heartbeats() : [];
  for (const pid of pids) {
    const hb = beats.filter((h) => h.session === session && h.pid === pid);
    const { call } = idleOf(hb, 0, 0);
    if (call) busy.push({ pid, tool: call.tool ?? "a tool" });
    else end.push({ pid, headless: headless && pid === Number(record?.pid) });
  }
  return { end, busy };
}

/**
 * Before a launch of SESSION (a start, plan or reopen), ends the earlier sessions it
 * supersedes (supersededOf), so one topic never has two orchestrators: a headless one
 * through `headless.ts stop`, any other with TERM, its record marked ended (only while it
 * still names that pid). Returns false, ending nothing, when one is running a call: the
 * launch waits a tick, as finish does.
 */
export function endSuperseded(
  p: ReturnType<typeof pathsOf>,
  env: NodeJS.ProcessEnv,
  session: string,
  out: (l: string) => void,
  processes: () => ProcessTable = processTable,
) {
  const record = readRecord(p.sessions, session);
  // Ending one needs it known live, by a read made now: an unknown liveness ends nothing (RISA-3340).
  sessionsMayHaveChanged();
  const live = !!record && liveState(record).state === "live";
  let table: ProcessTable = new Map();
  try {
    table = processes();
  } catch (e) {
    // the record alone
    console.error(`warning: facts: reading the process list failed: ${(e as Error).message}`);
  }
  let main = p.main;
  try {
    main = realpathSync(p.main);
  } catch (e) {
    // fallback: gone, its path as given
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`warning: facts: resolving ${p.main} failed: ${(e as Error).message}`);
  }
  const { end, busy } = supersededOf(session, {
    record,
    live,
    table,
    env,
    cwdOf,
    main,
    heartbeats: () =>
      readHeartbeats(heartbeatDirOf(p.sessions), undefined, { sessions: (s) => s === session }),
  });
  if (busy.length) {
    const calls = busy.map((b) => `pid ${b.pid} is running ${b.tool}`).join("; ");
    out(`  ${session}: waits a tick: the earlier ${session} is mid-call (${calls})`);
    return false;
  }
  for (const s of end) {
    const how = endSession(p, env, { name: session, pid: s.pid, headless: s.headless, signal: "SIGTERM" });
    if (!s.headless)
      writeRecord(
        p.sessions,
        session,
        { ended: new Date().toISOString(), exit: "superseded" },
        { ifPid: s.pid },
      );
    out(`  ${session}: ended the earlier ${session} (pid ${s.pid}, ${how}): superseded by this launch`);
  }
  if (end.length) staleProcesses(processes);
  return true;
}

const PUSH_PREFIX = "Now send a PushNotification: ";
/**
 * The push line `risa ask` printed for the dispatcher's own question, or null when it
 * printed none: a live go-between relays it (asks.ts RELAY_LINE), so no helper starts.
 */
export const pushLineOf = (printed: string) =>
  printed
    .split("\n")
    .find((l) => l.startsWith(PUSH_PREFIX))
    ?.slice(PUSH_PREFIX.length) ?? null;
/**
 * Why no helper starts for a filed question that printed no push line: one `risa ask`
 * addressed to a live coordinator or tender (COORDINATOR_LINE, TENDER_LINE) is held for it; any
 * other the backlog session relays.
 */
export const noPushWhy = (printed: string) => {
  const lines = printed.split("\n");
  if (lines.includes(COORDINATOR_LINE)) return "none started: held for the coordinator";
  return `none started: ${lines.includes(TENDER_LINE) ? "held for the tender" : "the backlog session relays it"}`;
};

/**
 * The landed topics (rule 8's guard) less any with an item truly left (RISA-1248): merged is
 * not finished, so such a topic's orchestrator is reopened, not left for finish to remove.
 * Finish's rule (landing/landed-items.ts workItemsLeft, RISA-1308): a landed topic has no slice left
 * (landedTopics), so its in-progress items are rm's close-out sweep's, not left, and its blocked
 * ones wait with the topic closed (RISA-1268): its dead orchestrator isn't reopened. Its triaged
 * ones too, as rm's work-left reads them (RISA-2504): rm parks such a topic, and a guard that
 * counted them left started it again on every tick (RISA-4080). Only planned, non-standing rows
 * are candidates (a standing row's triaged items are its work).
 * An unreadable item list keeps the topic landed, as before. ITEMS reads a topic's items.
 */
export function withItemsLanded(
  main: string,
  landed: Record<string, { sha: string }>,
  items: (topic: string) => { id: string; status: string }[] | null = (t) => itemsOf(main, t),
) {
  return Object.fromEntries(
    Object.entries(landed).filter(([t]) => {
      const list = items(t);
      return (
        !list ||
        !workItemsLeft(itemsLeft(list), inProgressOf(list), [], blockedOf(list), triagedOf(list)).length
      );
    }),
  );
}

/**
 * The done topics the tidy retires reports on (attention/tidy.ts doneTopicsOf): ROWS (the tick's
 * `prd list`) flagged done, and the archive's rows, read in-process with no fetch (the tick's
 * `prd list --fetch` just fetched; `prd list` leaves them out). An unreadable archive adds none.
 */
export function doneTopicsFor(
  main: string,
  rows: { topic: string; flags?: string[]; state?: string }[],
  env: NodeJS.ProcessEnv,
) {
  let archived: { topic: string }[] = [];
  try {
    const { config } = loadConfig({ env });
    archived = readBacklog(config, main, {
      fetch: false,
      env,
      archived: true,
      wanted: "none",
    }).archivedTopics();
  } catch (e) {
    console.error(`warning: facts: reading the backlog archive failed: ${(e as Error).message}`);
  }
  return doneTopicsOf(rows, archived);
}

/**
 * `no row: <id> waits on <topic>` for each triaged item whose topic has no row in ROWS
 * (the tick's `prd list`): the dry run's warning that nothing picks it up (RISA-1291).
 */
export function noRowLines(items: { id: string; status: string; prd?: string }[], rows: { topic: string }[]) {
  const topics = new Set(rows.map((r) => r.topic));
  return items
    .filter((i) => i.status === "triaged" && i.prd && !topics.has(i.prd))
    .map((i) => `no row: ${i.id} waits on ${i.prd}`);
}

/**
 * An open item as the tick's backlog read lists it (`prd list --json --items`): an in-progress one
 * with its notes; its other fields too (type, title, waits) when the read was the digest's as well.
 */
export type TickItem = { id: string; status: string; prd?: string; notes?: string };

/**
 * The urgent topic's triaged and in-progress items, an in-progress one with its notes (a hotfix's
 * claim, urgent-hotfix.ts), and its done ones whose notes hold a claim, with them (the hotfix's
 * worktree keeps its lane until `risa rm`, RISA-1746), from ITEMS (the tick's one backlog read, RISA-3725), when ROWS has
 * its row and it isn't done; else undefined (the pick reads the row's waiting ids then), as when
 * the backlog's items weren't read. Pure.
 */
export function urgentItemsOf(
  rows: { topic: string; state: string }[],
  items: TickItem[] | undefined,
): UrgentItem[] | undefined {
  const row = rows.find((r) => r.topic === URGENT_TOPIC);
  if (!row || row.state === "done" || !items) return undefined;
  return items
    .filter(
      (i) =>
        i.prd === URGENT_TOPIC &&
        (i.status === "triaged" ||
          i.status === "in-progress" ||
          (i.status === "done" && claimedBy(i.notes).length > 0)),
    )
    .map((i) =>
      i.status !== "triaged"
        ? { id: i.id, status: i.status, notes: i.notes ?? "" }
        : { id: i.id, status: i.status },
    );
}

/** The tick's backlog read; CLOSED, the ids of the items left out, only in a read that was the digest's too. */
export type BacklogRead = { rows: any[]; items?: TickItem[]; blocked?: number; closed?: string[] };

type BacklogHow = Pick<Handed, "sendNotices"> & { digest?: boolean; fetch?: boolean; open?: boolean };

/**
 * The one backlog read, in this process with no node child (RISA-4473, backlog/tick-read.ts): the
 * items with the rows, not a list and a show each (RISA-3725); DIGEST, the fleet digest's items
 * and the closed ids too, not a `list --all` of its own (RISA-3734); FETCH, a fresh look at the
 * store's backlog (a plain list reads the last fetched copy, RISA-1250); OPEN, no archived item read
 * but for the digest (RISA-5272). The hub down, too old or
 * not configured throws HubDown carrying the backlog command's line, any other failure an error
 * naming the command; a timed-out git call too, never read as an empty registry, which could
 * start or close work. SENDNOTICES sends what the backlog has to tell.
 */
export function readBacklogOf(
  main: string,
  { digest = false, fetch = false, open = false, sendNotices }: BacklogHow,
): BacklogRead {
  try {
    // MAIN's own config, not that of the folder the tick started in (RISA-4578).
    const config = loadConfig({ path: configPath(process.env, main) });
    const handed = { env: process.env, planned: storeTopics, areas: areasIn };
    const { notices, ...read } = tickRead(config, main, { digest, fetch, open, ...handed });
    sendNotices(notices, () => {});
    return read;
  } catch (e) {
    if ((e as { backlog?: unknown } | null)?.backlog === true) throw e;
    const { stderr, message } = (e ?? {}) as { stderr?: unknown; message?: string };
    throw new Error(`${toolCmd.backlog} prd list failed: ${String(stderr || message || e).trim()}`, {
      cause: e,
    });
  }
}

type Row = { topic: string; state: string; flags?: string[] };
type Tree = { branch: string };
const topicOn = (w: Tree) => branchKinds().nameOf(w.branch, "prd");

/** The landed guard's candidates (scheduling/pick.ts, rule 8): a planned row, or a prd/ worktree's topic. */
const landable = (rows: Row[], worktrees: Tree[]) => [
  ...new Set([
    ...rows.filter((r) => r.state === "planned" && !r.flags?.includes("standing")).map((r) => r.topic),
    ...worktrees.flatMap((w) => {
      const t = topicOn(w);
      return t && !t.includes("/") ? [t] : [];
    }),
  ]),
];

/**
 * The fix topics with work still to land: their builder marks fixes done before their landing (RISA-4689), so
 * only the branch says so. Read for the marked rows with a worktree alone.
 */
const unlandedOf = (main: string, rows: Row[], worktrees: Tree[]) =>
  worktrees.flatMap((w) => {
    const t = topicOn(w);
    const flags = rows.find((r) => r.topic === t)?.flags ?? [];
    return t && flags.includes("standing") && flags.includes("builder") && holdsCode(main, t) ? [t] : [];
  });

/**
 * The standing starts remembered (RISA-1569: a topic that closed with nothing runnable stays parked), with no
 * backlog read: as they stand, since recomputed from no rows it would forget them all.
 */
const memoryKept = (standing: NonNullable<DispatchState["standing"]>) => ({
  runs: standing,
  parked: Object.fromEntries(Object.entries(standing).filter(([, r]) => r.parked)),
});

/**
 * Everything the pick needs, and the records for the bookkeeping. ASKS false (the outage
 * tick's): no asks read, an empty list. BACKLOG false (a tick's with the hub down, the backlog on
 * the hub, fleet-backlog): no backlog command runs: no rows, urgent items, design facts or
 * landed topics, and the standing memory as the state holds it, not recomputed from rows.
 * The hub down throws HubDown carrying the backlog command's line (readBacklogOf). DIGEST says
 * from the state whether this tick builds the fleet digest: its backlog read then has the
 * digest's items and the closed ids (RISA-3734). NARROW, the tick's own (topic-items.ts): one topic's items
 * are read by it, and the backlog read reads no archived item; without it both read as a command does.
 */
export function gather(
  p: ReturnType<typeof pathsOf>,
  env: NodeJS.ProcessEnv,
  {
    asks = true,
    backlog: readBacklog = true,
    digest = () => false,
    narrow,
    sendNotices,
  }: Pick<Handed, "sendNotices"> & {
    asks?: boolean;
    backlog?: boolean;
    digest?: (state: DispatchState, now: number) => boolean;
    narrow?: TopicItems;
  },
) {
  // The rows, the open items and the blocked count, from the one read; unread: no rows, undefined.
  const read: BacklogRead = readBacklog
    ? readBacklogOf(p.main, {
        fetch: true,
        digest: digest(readState(p.state), nowOf(env)),
        open: narrow !== undefined,
        sendNotices,
      })
    : { rows: [] };
  const { rows, items, blocked } = read;
  const records = recordsNow(p.sessions);
  // ps refused (a sandbox): no record's liveness is known, and the pick reads none as a death (RISA-1193).
  const psFailed = processOf(process.pid) === null;
  const state = readState(p.state);
  const gate = readLoadGate(env);
  const worktrees = worktreesOf(p.main);
  const standing = state.standing ?? {};
  // The topics whose mailbox can't be read this time.
  const unread = new Set<string>();
  const memory = readBacklog ? standingMemory(standing, { rows, worktrees }) : memoryKept(standing);
  const gathered = {
    state,
    records,
    gate,
    // The tick's one process table, read when a step first asks, again after one ends a session (tickProcesses).
    processes: tickProcesses(),
    // The backlog read's open items and blocked count (RISA-3725), for the unblock pass; undefined, unread.
    items,
    blocked,
    // The closed items' ids, in a read that was the digest's too (RISA-3734); else undefined.
    closed: read.closed,
    standing: memory.runs,
    facts: {
      parked: memory.parked,
      rows,
      worktrees,
      unlanded: unlandedOf(p.main, rows, worktrees),
      landed: readBacklog
        ? withItemsLanded(
            p.main,
            landedTopics(p.main, landable(rows, worktrees), undefined, { rows, items: narrow }),
            narrow,
          )
        : {},
      sessions: sessionFacts(p.sessions, records, psFailed),
      asks: asks ? listAsks(p.asks, { owed: isLateCard }) : [],
      machine: thisMachine(env),
      reopens: state.reopens ?? {},
      planRestarts: state.planRestarts ?? {},
      codexFailed: state.codexFailed ?? {},
      busy: gate.busy,
      paused: Boolean(state.paused),
      caps: {
        prds: prdCapOf(p.cap, env).cap,
        planners: positive(env.RISA_MAX_PLANNERS, 1),
        fixesMin: waveMinOf(p.waveMin, env).min,
      },
      waveGo: readGoes(p.waveGo),
      urgentItems: urgentItemsOf(rows, items),
      now: nowOf(env),
      // The work switch (machine.ts): off, nothing starts or is planned here.
      work: workSwitch({ main: p.main, env }),
      ...waitsOf(p.main, env, nowOf(env)),
      words: readBacklog ? wordsOf(p.main, records, env, unread) : {},
      // The drain in force (limitsOf fills it each tick, the swap's hold included): none read yet.
      drain: undefined as
        (Pick<Drain, "state" | "why"> & { allow: string | null; unlisted?: string }) | undefined,
      // The drain of each program with an account of its own (limitsOf), by its id, and the one of those
      // each kind's (`prd`, `plan`) role runs on, for a kind judged by it.
      ownDrains: {} as Record<string, Pick<Drain, "state" | "why"> & { allow: string | null }>,
      ownKinds: {} as Record<string, string>,
      // The program of each topic's start whose model a setting names, null for one on the accounts (limitsOf).
      ownTopics: {} as Record<string, string | null>,
      // The drain of the account this repo pins for a kind's role (limitsOf).
      pinDrains: {} as Partial<
        Record<"prd" | "plan", Pick<Drain, "state" | "why"> & { allow: string | null }>
      >,
      loginHeld: undefined as Record<string, string> | undefined,
    },
  };
  // The self-ended orchestrators' snapshots (RISA-3188), taken the first tick that sees each;
  // with no backlog read, kept as the state holds them: from no rows they would be wrong.
  if (!readBacklog) {
    const selfEnds = state.selfEnds ?? {};
    return { ...gathered, selfEnds, facts: { ...gathered.facts, selfEnds } };
  }
  const { facts } = gathered;
  const ended = endedThemselves(records, rows);
  // A new end's snapshot reads every question once: one answered since the end is on no list any more.
  const isNew = facts.laneWaits && ended.some((e) => e.listed && state.selfEnds?.[e.name]?.at !== e.at);
  const known = isNew && asks ? listAsks(p.asks, { all: true }) : facts.asks;
  const inHand = Object.fromEntries(ended.map(({ topic }) => [topic, inHandOf(topic, p, unread.has(topic))]));
  const seen = { ...facts, inHand };
  const selfEnds = selfEndMemory(state.selfEnds ?? {}, { ...seen, asks: asks ? known : undefined });
  return { ...gathered, selfEnds, facts: { ...seen, selfEnds } };
}

/**
 * `waited`: the items the live declared waits in MAIN's jobs name (RISA-1972, scheduling/pick-standing.ts
 * waitedItems): a standing topic whose waiting items are all among them doesn't start.
 * Ids keyed as the backlog names them (a former B-772 as RISA-772). `waitHolds`: the topics a
 * named wait holds a reopen for (live-work.ts waitHolds, RISA-5225). `laneWaits`: every live
 * wait of a topic, bare or named (RISA-5240). `endedWaits`: each that has ended,
 * and when (RISA-5225). Unreadable jobs: none, and `laneWaits` undefined.
 */
function waitsOf(main: string, env: NodeJS.ProcessEnv, now: number) {
  try {
    const all = readJobRecords({ env, main });
    const waits = all.filter((r) => liveWait(r, jobState(r)));
    let normalize: ((id: string) => string) | undefined;
    try {
      normalize = backlogIds(loadConfig({ env }).config).normalize;
    } catch (e) {
      console.error(`warning: facts: loading the config failed: ${(e as Error).message}`);
      normalize = undefined;
    }
    return {
      waited: waitedItems(waits, normalize),
      waitHolds: waitHolds(waits, now),
      laneWaits: laneWaits(waits, now),
      endedWaits: endedWaits(all),
    };
  } catch {
    // fallback: no waits read; the job tick reports a broken jobs folder
    return { waited: {}, waitHolds: {}, laneWaits: undefined };
  }
}

/**
 * Each topic whose session was ended idle, with the first message a session or the user sent it since
 * (RISA-5240), or ended itself, with the first undone one since its start (RISA-5225). One sent before that
 * brings nothing back, so one left undone can't open it twice: an idle end looks for mail first, a session
 * ending itself may have left some, and its next one starts after it. A mailbox that can't be read is said,
 * and read again next tick; UNREAD is given its topic.
 */
export function wordsOf(
  main: string,
  records: ReturnType<typeof recordsNow>,
  env: NodeJS.ProcessEnv,
  unread: Set<string> = new Set(),
  read: typeof wordsSince = wordsSince,
): Record<string, string> {
  const words: Record<string, string> = {};
  for (const { name, record, live } of records) {
    const down = record.kind === "prd" && !live;
    const own = down && selfEndedOf(record) ? String(record.started ?? record.selfEnded) : null;
    const since = down ? (idleEndOf(record)?.at ?? own) : null;
    if (!since || typeof record.topic !== "string") continue;
    try {
      const [first] = read(main, name, Date.parse(since), env);
      if (first) words[record.topic] = first;
    } catch (e) {
      unread.add(record.topic);
      console.error(`warning: facts: reading ${name}'s mailbox failed: ${(e as Error).message}`);
    }
  }
  return words;
}

/** This machine's name, as home.ts machineName has it (home.ts is not loaded here). */
export const machineOf = (env: NodeJS.ProcessEnv) =>
  env.RISA_MACHINE_NAME || hostname().split(".")[0] || "unknown";
