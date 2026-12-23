// The dispatcher's facts (moved from loops/dispatch.mjs): superseded sessions, the push
// lines, the worktrees and the facts builder every tick reads (gather).
import { execFileSync } from "node:child_process";
import { readdirSync, realpathSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { doneTopicsOf } from "../asks/asks.ts";
import { listAsks, TENDER_LINE } from "../attention/door.ts";
import { sendNotices } from "../commands/backlog-notices.ts";
import { thisMachine } from "../store/live-backend.ts";
import { selfEndMemory, standingMemory, waitedItems } from "./dispatch-pick.ts";
import { jobState, readRecords as readJobRecords, liveWait } from "../jobs/door.ts";
import { heartbeatDirOf, readHeartbeats } from "../sessions/heartbeat.ts";
import { workSwitch } from "../config/machine.ts";
import { idleOf } from "../landing/finish.ts";
import {
  blockedOf,
  holdsCode,
  inProgressOf,
  itemsLeft,
  itemsOf,
  landedTopics,
  triagedOf,
  withTickMemo,
  workItemsLeft,
} from "../landing/landed.ts";
import { URGENT_TOPIC, claimedBy } from "./urgent-hotfix.ts";
import { readGoes, waveMinOf } from "./wave-min.ts";
import { readLoadGate } from "../queueing/door.ts";
import { isOurs, isService } from "../providers/door.ts";
import { isHeadless } from "../sessions/headless.ts";
import "../config/config-or-exit.ts";
import { readBacklog, tickRead } from "../../backlog/door.ts";
import { areasIn } from "../context-map.ts";
import { storeTopics, isLateCard } from "../planning/door.ts";
import { cwdOf, processOf, processTable } from "../shared/processes.ts";
import {
  liveState,
  pendingPid,
  readRecord,
  readRecords,
  wrappedAs,
  writeRecord,
} from "../sessions/sessions.ts";
import { isSessionName } from "../shared/session-name.ts";
import { backlogIds, branchKinds, configPath, loadConfig, toolCmd } from "../config/config.ts";
import { positive, prdCapOf, readState } from "./state.ts";
import type { DispatchState, pathsOf } from "./state.ts";
import { endSession, nowOf, runLimit } from "./run.ts";
import type { UrgentItem } from "./urgent-hotfix.ts";
import type { PickSession } from "./dispatch-pick.ts";
import type { Drain } from "./drain-core.ts";
import { kindOfName } from "../roles/door.ts";

/** A tick's scope for the landed guard's trunk facts (landed.ts withTickMemo, RISA-3585). */
export { withTickMemo };

export type ProcessTable = Map<number, { ppid: number; args: string }>;

/** A tick's process table (tickProcesses): call it for the table; `stale()` after an act ends or rotates a session. */
export type TickProcesses = (() => ProcessTable) & { stale: () => void };

/**
 * One tick's process table (RISA-3006): READ (`ps -A`, sessions.ts processTable) on the first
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
 * (RISA-1506). One running a call (landing/finish.ts idleOf) is `busy`: never ended mid-call, the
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
    heartbeats: { session: string; pid: number; running?: Record<string, { tool?: string }> }[];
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
  for (const pid of pids) {
    const hb = heartbeats.filter((h) => h.session === session && h.pid === pid);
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
  // Ending one needs it known live: an unknown liveness ends nothing (RISA-3340).
  const live = !!record && liveState(record).state === "live";
  let table: ProcessTable = new Map();
  try {
    table = processes();
  } catch (e) {
    // the record alone
    console.error(`warning: facts: reading the process list failed: ${(e as Error).message}`);
  }
  const heartbeats = readHeartbeats(heartbeatDirOf(p.sessions), (s) => s === session);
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
    heartbeats,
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
 * addressed to a live tender (asks.ts TENDER_LINE, `for: tender`) is held for it; any
 * other the backlog session relays.
 */
export const noPushWhy = (printed: string) =>
  `none started: ${printed.split("\n").includes(TENDER_LINE) ? "held for the tender" : "the backlog session relays it"}`;

/**
 * The .loops worktrees in PORCELAIN (`git worktree list --porcelain` of MAIN): { name, branch, dir }
 * for each on a branch, and { name, branch: "", dir, detached: true } for a detached plan-<topic>
 * checkout (a store topic's planner). Any other detached worktree is left out.
 */
export function parseWorktrees(
  porcelain: string,
  main: string,
): { name: string; branch: string; dir: string; detached?: boolean }[] {
  const loops = join(main, ".loops");
  const out = [];
  let dir = "";
  for (const l of porcelain.split("\n")) {
    if (l.startsWith("worktree ")) dir = l.slice(9);
    else if (dirname(dir) !== loops) continue;
    else if (l.startsWith("branch "))
      out.push({ name: basename(dir), branch: l.slice(7).replace(/^refs\/heads\//, ""), dir });
    else if (l === "detached" && kindOfName(basename(dir)) === "plan")
      out.push({ name: basename(dir), branch: "", dir, detached: true });
  }
  return out;
}

/** The .loops worktrees: parseWorktrees of MAIN's. */
export function worktreesOf(main: string) {
  return parseWorktrees(
    execFileSync("git", ["-C", main, "worktree", "list", "--porcelain"], {
      encoding: "utf8",
      timeout: runLimit(),
      killSignal: "SIGKILL",
    }),
    main,
  );
}

/**
 * The landed topics (rule 8's guard) less any with an item truly left (RISA-1248): merged is
 * not finished, so such a topic's orchestrator is reopened, not left for finish to remove.
 * Finish's rule (landing/landed.ts workItemsLeft, RISA-1308): a landed topic has no slice left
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
 * The done topics the tidy retires reports on (asks.ts doneTopicsOf): ROWS (the tick's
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
    archived = readBacklog(config, main, { fetch: false, env, archived: true }).archivedTopics();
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

/**
 * The one backlog read, in this process with no node child (RISA-4473, backlog/tick-read.ts): the
 * items with the rows, not a list and a show each (RISA-3725); DIGEST, the fleet digest's items
 * and the closed ids too, not a `list --all` of its own (RISA-3734); FETCH, a fresh look at the
 * store's backlog (a plain list reads the last fetched copy, RISA-1250). The hub down, too old or
 * not configured throws HubDown carrying the backlog command's line, any other failure an error
 * naming the command; a timed-out git call too, never read as an empty registry, which could
 * start or close work.
 */
export function readBacklogOf(main: string, { digest = false, fetch = false } = {}): BacklogRead {
  try {
    // MAIN's own config, not that of the folder the tick started in (RISA-4578).
    const config = loadConfig({ path: configPath(process.env, main) });
    const handed = { env: process.env, planned: storeTopics, areas: areasIn };
    const { notices, ...read } = tickRead(config, main, { digest, fetch, ...handed });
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

/**
 * Everything the pick needs, and the records for the bookkeeping. ASKS false (the outage
 * tick's): no asks read, an empty list. BACKLOG false (the outage tick's, the backlog on
 * the hub, fleet-backlog): no backlog command runs: no rows, urgent items, design facts or
 * landed topics, and the standing memory as the state holds it, not recomputed from rows.
 * The hub down throws HubDown carrying the backlog command's line (readBacklogOf). DIGEST says
 * from the state whether this tick builds the fleet digest: its backlog read then has the
 * digest's items and the closed ids (RISA-3734); another tick's reads no archived item.
 */
export function gather(
  p: ReturnType<typeof pathsOf>,
  env = process.env,
  {
    asks = true,
    backlog: readBacklog = true,
    digest = (_state: DispatchState, _now: number) => false as boolean,
  } = {},
) {
  // The rows, the open items and the blocked count, from the one read; unread: no rows, undefined.
  const read: BacklogRead = readBacklog
    ? readBacklogOf(p.main, { fetch: true, digest: digest(readState(p.state), nowOf(env)) })
    : { rows: [] };
  const { rows, items, blocked } = read;
  // readRecords drops the unreadable (null) ones.
  const found = readRecords(p.sessions) as { name: string; record: Record<string, any> }[];
  const records = found.map(({ name, record }) => {
    // When it went rotating: the record's own time if it has one, else the file's mtime (the
    // last write is rotate-into.sh's marking), so an old marking reads as old, never as just now.
    let rotatingAt = record.rotating ? ((record as { rotatingAt?: string }).rotatingAt ?? null) : null;
    if (record.rotating && rotatingAt === null)
      try {
        rotatingAt = statSync(join(p.sessions, `${name}.json`)).mtimeMs;
      } catch (e) {
        // fallback: the record went since its read
        if ((e as NodeJS.ErrnoException).code !== "ENOENT")
          console.error(`warning: facts: stat of ${name}'s record failed: ${(e as Error).message}`);
      }
    // A headless session the daemon moved to a new pid reads live (RISA-3340); a failed
    // ps or daemon read is unknown, never a death.
    const probed = liveState(record);
    const live = probed.state === "live";
    // A session.sh still starting it (its start claim, RISA-1961): live to the pick and the
    // keep-alive, so neither opens a second one while its wrapper is slow to reach claude.
    return {
      name,
      record,
      live,
      unknown: probed.state === "unknown",
      starting: !live && pendingPid(p.sessions, name) !== null,
      rotatingAt,
    };
  });
  // ps refused (a sandbox): no record's liveness is known, and the pick reads none as a death (RISA-1193).
  const psFailed = processOf(process.pid) === null;
  const state = readState(p.state);
  const gate = readLoadGate(env);
  const worktrees = worktreesOf(p.main);
  // The landed guard's candidates (dispatch-pick.ts, rule 8): a planned row, or a prd/ worktree's topic.
  const candidates = new Set([
    ...rows
      .filter(
        (r: { state: string; flags?: string[] }) => r.state === "planned" && !r.flags?.includes("standing"),
      )
      .map((r: { topic: string }) => r.topic),
    ...worktrees.flatMap((w) => {
      const t = branchKinds().nameOf(w.branch, "prd");
      return t && !t.includes("/") ? [t] : [];
    }),
  ]);
  // The standing starts it remembers (RISA-1569): a topic that closed with nothing runnable stays parked.
  // With no backlog read, the memory as it stands: recomputed from no rows it would forget them all.
  const memory = readBacklog
    ? standingMemory(state.standing ?? {}, { rows, worktrees })
    : {
        runs: state.standing ?? {},
        parked: Object.fromEntries(Object.entries(state.standing ?? {}).filter(([, r]) => r.parked)),
      };
  const gathered = {
    state,
    records,
    gate,
    // The tick's one process table, read when a step first asks, again after one ends a session (tickProcesses).
    processes: tickProcesses(),
    // The backlog read's open items and blocked count (RISA-3725): the dry run's no-row lines
    // and the unblock pass read them; undefined, unread.
    items,
    blocked,
    // The closed items' ids, in a read that was the digest's too (RISA-3734); else undefined.
    closed: read.closed,
    standing: memory.runs,
    facts: {
      parked: memory.parked,
      rows,
      worktrees,
      // A fix topic's builder marks its fixes done before their landing (RISA-4689): only its branch
      // says they are still to land. Read for the marked rows with a worktree alone.
      unlanded: worktrees.flatMap((w) => {
        const t = branchKinds().nameOf(w.branch, "prd");
        const flags = rows.find((r: { topic: string }) => r.topic === t)?.flags ?? [];
        return t && flags.includes("standing") && flags.includes("builder") && holdsCode(p.main, t)
          ? [t]
          : [];
      }),
      landed: readBacklog
        ? withItemsLanded(p.main, landedTopics(p.main, [...candidates], undefined, { rows }))
        : {},
      sessions: [
        ...records.map((r) => ({
          name: r.name,
          live: r.live || r.starting,
          managed: r.record.managed === true,
          rotating: r.record.rotating === true,
          rotatingAt: r.rotatingAt,
          ...(r.record.bye ? { bye: r.record.bye } : {}),
          ...(r.record.removing ? { removing: r.record.removing } : {}),
          ...(r.record.lander ? { lander: String(r.record.lander) } : {}),
          ...(selfEndedOf(r.record)
            ? { selfEnded: String(r.record.selfEnded), ...selfEndItemsOf(r.record) }
            : {}),
          ...(psFailed || r.unknown ? { unknown: true } : {}),
        })),
        // A name whose first session.sh is still starting: a start claim, no record yet (RISA-1961).
        ...startingUnrecorded(p.sessions, new Set(records.map((r) => r.name))).map((name) => ({
          name,
          live: true,
          managed: false,
          rotating: false,
          rotatingAt: null,
        })),
      ] as PickSession[],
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
      waited: waitedOf(p.main, env),
      // The drain in force (limitsOf fills it each tick, the swap's hold included): none read yet.
      drain: undefined as (Pick<Drain, "state" | "why"> & { allow: string | null }) | undefined,
      // The drain of each program with an account of its own (limitsOf), by its id, and the one of those
      // each kind's (`prd`, `plan`) role runs on, for a kind judged by it.
      ownDrains: {} as Record<string, Pick<Drain, "state" | "why"> & { allow: string | null }>,
      ownKinds: {} as Record<string, string>,
      loginHeld: undefined as Record<string, string> | undefined,
    },
  };
  // The self-ended orchestrators' snapshots (RISA-3188), taken the first tick that sees each;
  // with no backlog read, kept as the state holds them: from no rows they would be wrong.
  const selfEnds = readBacklog ? selfEndMemory(state.selfEnds ?? {}, gathered.facts) : (state.selfEnds ?? {});
  return { ...gathered, selfEnds, facts: { ...gathered.facts, selfEnds } };
}

/**
 * Whether RECORD's session ended itself since its last start (end-session.sh's selfEnded,
 * RISA-3188): a mark older than its start is a session.sh from before the mark was cleared.
 */
export function selfEndedOf(record: { selfEnded?: unknown; started?: unknown }) {
  if (typeof record.selfEnded !== "string") return false;
  const ended = Date.parse(record.selfEnded);
  const started = typeof record.started === "string" ? Date.parse(record.started) : NaN;
  return Number.isNaN(ended) || Number.isNaN(started) || ended >= started;
}

/**
 * The waiting ids RECORD's self-end recorded (end-session.sh's selfEndItems, a JSON array,
 * RISA-3324), as a session fact; none (an older release's mark): no field; unreadable: no field,
 * with a warning on stderr.
 */
export function selfEndItemsOf(record: { selfEndItems?: unknown }): { selfEndItems?: string[] } {
  if (typeof record.selfEndItems !== "string") return {};
  let ids: unknown;
  try {
    ids = JSON.parse(record.selfEndItems);
  } catch (e) {
    console.error(`warning: unreadable selfEndItems ${record.selfEndItems}: ${(e as Error).message}`);
    return {};
  }
  return Array.isArray(ids) && ids.every((id) => typeof id === "string") ? { selfEndItems: ids } : {};
}

/**
 * The items the live declared waits in MAIN's jobs name (RISA-1972, dispatch-pick.ts
 * waitedItems): a standing topic whose waiting items are all among them doesn't start.
 * Ids keyed as the backlog names them (a former B-772 as RISA-772). Unreadable jobs: none.
 */
function waitedOf(main: string, env: NodeJS.ProcessEnv) {
  try {
    const waits = readJobRecords({ env, main }).filter((r) => liveWait(r, jobState(r)));
    let normalize: ((id: string) => string) | undefined;
    try {
      normalize = backlogIds(loadConfig({ env }).config).normalize;
    } catch (e) {
      console.error(`warning: facts: loading the config failed: ${(e as Error).message}`);
      normalize = undefined;
    }
    return waitedItems(waits, normalize);
  } catch {
    // fallback: no waits read; the job tick reports a broken jobs folder
    return {};
  }
}

/**
 * The names in SESSIONS with a live start claim (sessions.ts pendingPid) and no record among
 * RECORDED: a first session.sh still on its way to claude (RISA-1961).
 */
function startingUnrecorded(sessions: string, recorded: Set<string>) {
  let files: string[];
  try {
    files = readdirSync(sessions);
  } catch (e) {
    // fallback: no sessions folder yet, no start claims
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`warning: facts: listing the start claims failed: ${(e as Error).message}`);
    return [];
  }
  return files
    .filter((f) => f.endsWith(".pending"))
    .map((f) => f.slice(0, -".pending".length))
    .filter((name) => !recorded.has(name) && isSessionName(name) && pendingPid(sessions, name) !== null);
}

/** This machine's name, as home.ts machineName has it (home.ts is not loaded here). */
export const machineOf = (env: NodeJS.ProcessEnv) =>
  env.RISA_MACHINE_NAME || hostname().split(".")[0] || "unknown";
