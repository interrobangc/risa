// The dispatcher's facts (moved from loops/dispatch.mjs): superseded sessions, the push
// lines, the worktrees, the facts builder every tick reads (gather), and the design step.
import { execFileSync } from "node:child_process";
import { readdirSync, realpathSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { TENDER_LINE, doneTopicsOf, listAsks } from "../asks.mjs";
import { thisMachine } from "../live-backend.mjs";
import {
  DISPATCH_SESSION,
  designFindings,
  designNotes,
  standingMemory,
  waitedItems,
} from "../dispatch-pick.mjs";
import { jobState, jobsDir, readRecords as readJobRecords, runnerAlive } from "../job.mjs";
import { live as liveWait } from "../job-watch-rules.mjs";
import { listRecords, planHash } from "../skeptics.mjs";
import { heartbeatDirOf, readHeartbeats } from "../heartbeat.mjs";
import { workSwitch } from "../machine.mjs";
import { idleOf } from "../finish.mjs";
import { blockedOf, inProgressOf, itemsLeft, itemsOf, landedTopics, workItemsLeft } from "../landed.mjs";
import { URGENT_TOPIC } from "../urgent-hotfix.mjs";
import { readGoes, waveMinOf } from "../wave-min.mjs";
import { readLoadGate } from "../load-gate.mjs";
import { createMessage, ownMailbox } from "../messages.mjs";
import { claudeName } from "../host.mjs";
import { archivedRowsOf } from "../../backlog/registry.mjs";
import { archiveText } from "../../backlog/backlog-home.mjs";
import {
  cwdOf,
  isLive,
  isSessionName,
  pendingPid,
  processOf,
  processTable,
  readRecord,
  readRecords,
  runs,
  wrappedAs,
  writeRecord,
} from "../sessions.mjs";
import { backlogIds, branchKinds, inboxStore, loadConfig, toolCmd } from "../config.mjs";
import { HERE } from "./base.ts";
import { positive, prdCapOf, readState, updateState } from "./state.ts";
import type { pathsOf } from "./state.ts";
import { backlog, endSession, nowOf, runLimit } from "./run.ts";
import type { UrgentItem } from "../urgent-hotfix.mjs";
import type { DesignFact, Pick } from "../dispatch-pick.mjs";

/**
 * The earlier sessions a launch of SESSION supersedes (RISA-1249): its record's pid while
 * the record is live, and every live claude under `session.sh <session>` working in this
 * project's checkout (a reopen the record doesn't name, or one left running after its
 * worktree went): its cwd under the record's dir or MAIN (the main checkout, its `.loops/`
 * worktrees within), so another project's session of the same name is never ended
 * (RISA-1506). One running a call (finish.mjs idleOf) is `busy`: never ended mid-call, the
 * launch waits a tick. Pure.
 */
export function supersededOf(
  session: string,
  {
    record,
    live,
    table,
    claude,
    cwdOf,
    main,
    heartbeats,
  }: {
    record: Record<string, any> | null;
    live: boolean;
    table: Map<number, { ppid: number; args: string }>;
    claude: string;
    cwdOf: (pid: number) => string | null;
    main: string;
    heartbeats: { session: string; pid: number; running?: Record<string, { tool?: string }> }[];
  },
): { end: { pid: number; headless: boolean }[]; busy: { pid: number; tool: string }[] } {
  const headless = live && (record?.headless === true || record?.headless === "true");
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
    if (runs(table.get(pid)?.args ?? "", claude) && wrappedAs(pid, table, claude) === session && ours(pid))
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
 * through `headless.mjs stop`, any other with TERM, its record marked ended (only while it
 * still names that pid). Returns false, ending nothing, when one is running a call: the
 * launch waits a tick, as finish does.
 */
export function endSuperseded(
  p: ReturnType<typeof pathsOf>,
  env: NodeJS.ProcessEnv,
  session: string,
  out: (l: string) => void,
) {
  const record = readRecord(p.sessions, session);
  const live = !!record && isLive(record, processOf(record.pid ?? 0));
  let table: Map<number, { ppid: number; args: string }> = new Map();
  try {
    table = processTable();
  } catch {
    /* ps refused: the record alone */
  }
  const heartbeats = readHeartbeats(heartbeatDirOf(p.sessions), (s) => s === session);
  let main = p.main;
  try {
    main = realpathSync(p.main);
  } catch {
    /* gone: its path as given */
  }
  const { end, busy } = supersededOf(session, {
    record,
    live,
    table,
    claude: claudeName(env),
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
  return true;
}

const PUSH_PREFIX = "Now send a PushNotification: ";
/**
 * The push line `risa ask` printed for the dispatcher's own question, or null when it
 * printed none: a live go-between relays it (asks.mjs RELAY_LINE), so no helper starts.
 */
export const pushLineOf = (printed: string) =>
  printed
    .split("\n")
    .find((l) => l.startsWith(PUSH_PREFIX))
    ?.slice(PUSH_PREFIX.length) ?? null;
/**
 * Why no helper starts for a filed question that printed no push line: one `risa ask`
 * addressed to a live tender (asks.mjs TENDER_LINE, `for: tender`) is held for it; any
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
    else if (l === "detached" && basename(dir).startsWith("plan-"))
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
 * Finish's rule (landed.mjs workItemsLeft, RISA-1308): a landed topic has no slice left
 * (landedTopics), so its in-progress items are rm's close-out sweep's, not left, and its blocked
 * ones wait with the topic closed (RISA-1268): its dead orchestrator isn't reopened.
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
      return !list || !workItemsLeft(itemsLeft(list), inProgressOf(list), [], blockedOf(list)).length;
    }),
  );
}

/**
 * The done topics the tidy retires reports on (asks.mjs doneTopicsOf): ROWS (the tick's
 * `prd list`) flagged done, and the archive's rows, read in-process with no fetch (the tick's
 * `prd list --fetch` just fetched; `prd list` leaves them out). An unreadable archive adds none.
 */
export function doneTopicsFor(
  main: string,
  rows: { topic: string; flags?: string[]; state?: string }[],
  env: NodeJS.ProcessEnv,
) {
  let archived = [];
  try {
    archived = archivedRowsOf(archiveText(loadConfig({ env }).config, main, { fetch: false, env }) ?? "");
  } catch {
    /* no archive to read */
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
 * The urgent topic's triaged and in-progress items, an in-progress one with its notes (a hotfix's
 * claim, urgent-hotfix.mjs), when ROWS has its row and it isn't done; else undefined (the pick
 * reads the row's waiting ids then), as when the backlog doesn't list.
 */
export function urgentItemsOf(
  main: string,
  rows: { topic: string; state: string }[],
): UrgentItem[] | undefined {
  const row = rows.find((r) => r.topic === URGENT_TOPIC);
  if (!row || row.state === "done") return undefined;
  const listed = backlog(main, ["list", "--json", "--prd", URGENT_TOPIC]);
  if (!listed.ok) return undefined;
  let items: { id: string; status: string; prd?: string }[];
  try {
    items = JSON.parse(listed.out);
  } catch {
    return undefined;
  }
  return items
    .filter((i) => i.prd === URGENT_TOPIC && (i.status === "triaged" || i.status === "in-progress"))
    .map((i) => {
      if (i.status !== "in-progress") return { id: i.id, status: i.status };
      const shown = backlog(main, ["show", i.id]);
      // Its notes follow the first blank line; unreadable, none (so no claim of a hotfix).
      const notes = shown.ok ? shown.out.split("\n\n").slice(1).join("\n\n") : "";
      return { id: i.id, status: i.status, notes };
    });
}

/** The backlog command's exit for a moved project whose hub is down, too old or not configured (backlog.mjs). */
const BACKLOG_HUB_EXIT = 69;

/**
 * The error for a backlog child that exited BACKLOG_HUB_EXIT: named HubDown, so the tick
 * reads it as the hub's outage, its message the child's own line, `backlog` set.
 */
function backlogHubError(listed: { out: string; err: string }) {
  const said = `${listed.err}\n${listed.out}`
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return Object.assign(new Error(said[0] ?? "backlog: the hub is down"), { name: "HubDown", backlog: true });
}

/**
 * Everything the pick needs, and the records for the bookkeeping. ASKS false (the outage
 * tick's): no asks read, an empty list. BACKLOG false (the outage tick's, the backlog on
 * the hub, fleet-backlog): no backlog command runs: no rows, urgent items, design facts or
 * landed topics, and the standing memory as the state holds it, not recomputed from rows.
 * A `prd list` that exits 69 throws HubDown carrying its line (backlogHubError).
 */
export function gather(
  p: ReturnType<typeof pathsOf>,
  env = process.env,
  { asks = true, backlog: readBacklog = true } = {},
) {
  let rows: any[] = [];
  if (readBacklog) {
    // --fetch: the tick's fresh look at the store's backlog (a plain list reads the last fetched copy, RISA-1250).
    const listed = backlog(p.main, ["prd", "list", "--json", "--fetch"]);
    if (!listed.ok && listed.code === BACKLOG_HUB_EXIT) throw backlogHubError(listed);
    // A timeout too: never read as an empty registry, which could start or close work.
    if (!listed.ok)
      throw new Error(
        `${toolCmd.backlog} prd list ${listed.timedOut ? listed.err : `failed: ${listed.err || listed.out}`}`,
      );
    rows = JSON.parse(listed.out);
  }
  const records = readRecords(p.sessions).map(({ name, record }) => {
    // When it went rotating: the record's own time if it has one, else the file's mtime (the
    // last write is rotate-into.sh's marking), so an old marking reads as old, never as just now.
    let rotatingAt = record.rotating ? ((record as { rotatingAt?: string }).rotatingAt ?? null) : null;
    if (record.rotating && rotatingAt === null)
      try {
        rotatingAt = statSync(join(p.sessions, `${name}.json`)).mtimeMs;
      } catch {
        /* gone */
      }
    const live = isLive(record, processOf(record.pid ?? 0));
    // A session.sh still starting it (its start claim, RISA-1961): live to the pick and the
    // keep-alive, so neither opens a second one while its wrapper is slow to reach claude.
    return { name, record, live, starting: !live && pendingPid(p.sessions, name) !== null, rotatingAt };
  });
  // ps refused (a sandbox): no record's liveness is known, and the pick reads none as a death (RISA-1193).
  const psFailed = processOf(process.pid) === null;
  const state = readState(p.state);
  const gate = readLoadGate(env);
  const worktrees = worktreesOf(p.main);
  // The landed guard's candidates (dispatch-pick.mjs, rule 8): a planned row, or a prd/ worktree's topic.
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
  return {
    state,
    records,
    gate,
    standing: memory.runs,
    facts: {
      parked: memory.parked,
      rows,
      worktrees,
      landed: readBacklog ? withItemsLanded(p.main, landedTopics(p.main, [...candidates])) : {},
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
          ...(psFailed ? { unknown: true } : {}),
        })),
        // A name whose first session.sh is still starting: a start claim, no record yet (RISA-1961).
        ...startingUnrecorded(p.sessions, new Set(records.map((r) => r.name))).map((name) => ({
          name,
          live: true,
          managed: false,
          rotating: false,
          rotatingAt: null,
        })),
      ],
      asks: asks ? listAsks(p.asks) : [],
      machine: thisMachine(env),
      reopens: state.reopens ?? {},
      planRestarts: state.planRestarts ?? {},
      busy: gate.busy,
      paused: Boolean(state.paused),
      caps: {
        prds: prdCapOf(p.cap, env).cap,
        planners: positive(env.RISA_MAX_PLANNERS, 1),
        fixesMin: waveMinOf(p.waveMin, env).min,
      },
      waveGo: readGoes(p.waveGo),
      urgentItems: readBacklog ? urgentItemsOf(p.main, rows) : undefined,
      now: nowOf(env),
      // The work switch (machine.mjs): off, nothing starts or is planned here.
      work: workSwitch({ main: p.main, env }),
      design: readBacklog ? designFacts(p, rows, env) : {},
      waited: waitedOf(p.main, env),
    },
  };
}

/**
 * The items the live declared waits in MAIN's jobs name (RISA-1972, dispatch-pick.mjs
 * waitedItems): a standing topic whose waiting items are all among them doesn't start.
 * Ids keyed as the backlog names them (a former B-772 as RISA-772). Unreadable jobs: none.
 */
function waitedOf(main: string, env: NodeJS.ProcessEnv) {
  try {
    const waits = readJobRecords(jobsDir(env, main)).filter((r: any) =>
      liveWait(r, jobState(r, runnerAlive(r))),
    );
    let normalize: ((id: string) => string) | undefined;
    try {
      normalize = backlogIds(loadConfig({ env }).config).normalize;
    } catch {
      normalize = undefined;
    }
    return waitedItems(waits, normalize);
  } catch {
    return {};
  }
}

/**
 * The names in SESSIONS with a live start claim (sessions.mjs pendingPid) and no record among
 * RECORDED: a first session.sh still on its way to claude (RISA-1961).
 */
function startingUnrecorded(sessions: string, recorded: Set<string>) {
  let files;
  try {
    files = readdirSync(sessions);
  } catch {
    return [];
  }
  return files
    .filter((f) => f.endsWith(".pending"))
    .map((f) => f.slice(0, -".pending".length))
    .filter((name) => !recorded.has(name) && isSessionName(name) && pendingPid(sessions, name) !== null);
}

/**
 * Each planned `design` row's plan hash (the text `plans show` prints, as the design brief
 * and `skeptic record` hash it) and whether its latest design record is findings for that
 * plan: the pick's facts for its design gate (RISA-1412).
 */
function designFacts(
  p: ReturnType<typeof pathsOf>,
  rows: { topic: string; state: string; flags?: string[] }[],
  env: NodeJS.ProcessEnv,
) {
  const out: Record<string, DesignFact> = {};
  const dir = env.RISA_SKEPTIC_DIR || join(p.loops, ".skeptic");
  for (const r of rows) {
    if (r.state !== "planned" || !r.flags?.includes("design")) continue;
    let text = null;
    try {
      text = execFileSync(
        process.execPath,
        [join(HERE, "../backlog/backlog.mjs"), "plans", "show", r.topic, "plan"],
        {
          cwd: p.main,
          env,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 30_000,
        },
      );
    } catch {
      /* no plan text: no go can match */
    }
    const hash = text?.trim() ? planHash(text) : null;
    out[r.topic] = { hash, findings: designFindings(listRecords(dir, { topic: r.topic }), hash) };
  }
  return out;
}

/**
 * The design topics waiting only on their review (the pick's reasons): one message to this
 * project's backlog session (its own mailbox) per topic and plan hash, findings its own, the
 * key kept in the state so a tick never repeats it (RISA-1412). Returns the lines it printed.
 */
/** This machine's name, as home.mjs machineName has it (not loaded here: see designStep). */
export const machineOf = (env: NodeJS.ProcessEnv) =>
  env.RISA_MACHINE_NAME || hostname().split(".")[0] || "unknown";

export function designStep(
  p: ReturnType<typeof pathsOf>,
  choice: Pick,
  facts: { design?: Record<string, DesignFact> },
  { dryRun, env, now }: { dryRun: boolean; env: NodeJS.ProcessEnv; now: number },
) {
  const sent = readState(p.state).designSent ?? {};
  const notes = designNotes(choice.reasons, facts.design, sent);
  if (!notes.length) return [];
  if (dryRun) return notes.map((n) => `design: would tell the backlog session: ${n.text}`);
  // The project's store name (peers.mjs storeNameOf) and this machine's (home.mjs machineName),
  // without loading either module: home.mjs loads only for a project with `inbox`.
  const config = loadConfig({ env }).config;
  const store = inboxStore(config);
  const project = store ? store.file.replace(/\.md$/, "") : config.name;
  const from = { project, machine: machineOf(env), session: DISPATCH_SESSION };
  const lines = [];
  for (const n of notes) {
    createMessage(ownMailbox(p.main, env), { from, to: project, text: n.text, now });
    updateState(p.state, (s) => void ((s.designSent ??= {})[n.topic] = n.key));
    lines.push(`design: told the backlog session: ${n.text}`);
  }
  return lines;
}
