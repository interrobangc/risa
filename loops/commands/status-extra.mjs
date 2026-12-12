// The parts `status` prints after the worktree table: the dispatcher
// (running, its code current or stale, paused and why, or stopped, and its log's last entry), the recorded
// sessions (.loops/.sessions: name, kind, live or ended, age, run-through or not,
// managed by the dispatcher or opened by hand) and the open asks (the count,
// split into questions awaiting an answer, reports and those decided for you;
// the oldest awaiting one, else the oldest, and its age), and the workers: every lease
// holder (and waiter), every `prd` command under a live session and every slice
// agent, each with its age, its usual time (metrics.mjs) and its state. The sessions,
// asks and workers parts print nothing, heading included, when they have nothing to
// show; the dispatcher's always prints. After the workers, the waits part (watchesPart,
// RISA-1708): one line per live wait (dispatch/job-watch.ts's `live`) in the jobs folder: id,
// condition, role, age, and "restarting" on one whose runner is gone; nothing, heading
// included, when there is none. Last, the link part (landing/link-check.mjs's linkPart):
// a flag while an installed release is newer than the one the `risa` link runs, and the
// configured repos pinned below it (RISA-1316). Then the services part (servicesPart):
// `Services:` and one line per service this machine runs for the main checkout
// (~/.risa/services.json), after a `services: <problem>` line per problem. Its serve
// warnings (config/service-serve.ts) go under each service's line, or `serve: unknown (...)`
// once at the end; nothing when it runs none. Their health checks share SERVICES_HEALTH_MS.
// Ended sessions older than a day are left out to keep the list short. Each part
// runs in a child process of its own, side by side: one still running at its bound
// (RISA_STATUS_BOUND seconds, 15 by default) is killed and prints
// `status: <part> skipped after <n>s` in its place (RISA-1031).
//
// `--short` (RISA-1322, `status --short`) prints only a counts line (its argument, then
// the live sessions), the dispatcher's first line and what's stuck or dead: each stuck
// session the dispatcher's stuck watch holds, a `watchdog:` line when the autostart job
// runs another release's watchdog (RISA-1436), a check over its usual time, a `RISA:`
// flag line and a part skipped at its bound (shortStatus).
//
// `--json` (RISA-2904, `status --json`) prints one JSON object instead (jsonStatus): the
// live recorded sessions (sessionRows: kind, topic, slice, context size and limits) and
// the workers (workerRows), from the functions the text parts use.
//
//   node status-extra.mjs [--short "<counts>" | --json]
//                              RISA_SESSIONS_DIR and RISA_ASKS_DIR name the folders;
//                              the dispatcher's files are in the main checkout's .loops
//                              (RISA_DISPATCH_MAIN names another main checkout); the
//                              workers' worktrees, heartbeats, leases (RISA_LEASE_ROOT,
//                              RISA_BROWSER_LEASES) and logs (RISA_RUN_LOG,
//                              RISA_CHECK_LOG) are beside the sessions folder
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { pauseText } from "../dispatch/dispatch-pause.ts";
import { isStuck, pidAlive, staleLimitS, tickAgeS } from "../dispatch/dispatch-tick.ts";
import { age, awaitsAnswer, decidedForYou, listAsks, shorten, span } from "../asks/asks.mjs";
import { contextDirOf, limitsFor, liveSizes, sizeNote, sizeRecord } from "../sessions/context.mjs";
import { otherRelease, otherReleaseLine } from "../dispatch/autostart.ts";
import {
  codeHash,
  codeTarget,
  linkedRoot,
  lockHolder,
  mainCheckout,
  pathsOf,
  readState,
  staleCode,
} from "../dispatch.mjs";
import { branchKind, readData, usualTime } from "../cost/metrics.mjs";
import { pendingPart } from "../sessions/session-requests.ts";
import { liveState, readRecords, recordLive } from "../sessions/sessions.mjs";
import { linkPart } from "../landing/link-check.mjs";
import { jobState, readRecords as readJobs, runnerAlive } from "../dispatch/job.mjs";
import { live as liveWait } from "../dispatch/job-watch.ts";
import { commandLineArgs } from "./route.ts";
import { ancestorsOf, processCwds, readLeases, workerFacts } from "./workers.mjs";
import { branchKinds, loadConfig, toolCmd } from "../config/config.mjs";
import { serviceHost } from "../config/host.mjs";
import { loadServicesFile, servicesFor } from "../config/service-config.ts";
import { SERVE_UNKNOWN, serveCheck } from "../config/service-serve.ts";
import { serviceLine, stateOf } from "../config/service-state.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** How much of the dispatcher's log's end is read for its last entry. */
const LOG_TAIL_BYTES = 64 * 1024;

/** The first line of the log's last entry (entries start unindented; their reasons are indented). */
export function lastEntry(/** @type {string} */ file) {
  let text;
  try {
    const size = statSync(file).size;
    const n = Math.min(size, LOG_TAIL_BYTES);
    const buf = Buffer.alloc(n);
    const fd = openSync(file, "r");
    try {
      readSync(fd, buf, 0, n, size - n);
    } finally {
      closeSync(fd);
    }
    text = buf.toString("utf8");
  } catch {
    return null;
  }
  const heads = text.split("\n").filter((l) => l && !/^\s/.test(l));
  return heads.length ? heads[heads.length - 1] : null;
}

/** The tool folder status runs from: a dispatcher's own when its record predates `root`. */
const STATUS_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * The folder a running dispatcher compares its code with (dispatch.mjs's
 * codeTarget): the one the `risa` link points to now when it follows the link (a
 * release install), else its own folder.
 * @param {import("../dispatch.mjs").DispatchState["code"]} code
 */
export const targetOf = (code) =>
  codeTarget(code?.root ?? STATUS_ROOT, code?.follows, code?.follows ? linkedRoot() : null);

/**
 * The dispatcher's code against its target's (ROOT, the folder; CURRENT: its hash,
 * null unreadable): "" when unknown, else ", code current" or ", code stale …",
 * naming the dispatch.mjs it re-execs onto. A running dispatcher with no code
 * record of its pid started before the check (B-809).
 * @param {import("../dispatch.mjs").DispatchState["code"]} code
 * @param {number} pid @param {string | null} current @param {string} [root]
 */
export function codePart(code, pid, current, root = STATUS_ROOT) {
  if (!code || code.pid !== pid)
    return `, code unknown (it predates the code check: ${toolCmd.prd} dispatch --stop, then ${toolCmd.prd} dispatch)`;
  if (!current) return "";
  const where = code.follows ? "the release installed now" : "the tool's checkout";
  return staleCode(code.hash, current)
    ? `, code stale (${code.hash}; ${where} has ${current}: it re-execs onto ${join(root, "loops", "dispatch.mjs")} before its next tick)`
    : ", code current";
}

/**
 * The pid a lock file names, alive or not: null with no lock or no pid in it. The
 * dispatcher removes its lock on a clean stop (SIGTERM, SIGINT, exit), so a lock
 * naming a gone pid is one that died (RISA-1030).
 */
export function lockPid(/** @type {string} */ lock) {
  try {
    const pid = Number(readFileSync(lock, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * The dispatcher's part: its state from its lock (a live pid: running; a gone
 * one: dead, no clean stop; none: stopped) and its stop mark (a gone pid with its
 * mark, or none with any: stopped, why and how long ago; RISA-1037), its
 * code (current or stale against targetOf's folder) and its state file (paused, by whom,
 * on which machine and why), its log's last entry (the last logged change) and its last tick's time.
 * @param {{ main?: string, lock: string, state: string, log: string }} files
 * @param {{ now?: number, holder?: (lock: string) => number | null,
 *   target?: (code: import("../dispatch.mjs").DispatchState["code"]) => string,
 *   current?: (root: string) => string | null, raw?: (lock: string) => number | null,
 *   alive?: (pid: number) => boolean }} [opts] raw: the lock's pid, alive or not
 */
export function dispatcherPart(
  files,
  {
    now = Date.now(),
    holder = lockHolder,
    target = targetOf,
    current = codeHash,
    raw = lockPid,
    alive = pidAlive,
  } = {},
) {
  const pid = holder(files.lock);
  const named = pid ? null : raw(files.lock);
  const gone = named !== null && !alive(named) ? named : null;
  const st = readState(files.state);
  // Its stop mark (RISA-1037): a gone pid with its mark stopped and said why; one without crashed.
  const mark = st.stopped && typeof st.stopped.why === "string" ? st.stopped : null;
  const marked = mark && (gone === null || mark.pid === gone) ? mark : null;
  const markAge =
    marked && !Number.isNaN(Date.parse(marked.stoppedAt)) ? `, ${age(marked.stoppedAt, now)} ago` : "";
  const paused = st.paused;
  const since = paused?.at && !Number.isNaN(Date.parse(paused.at)) ? age(paused.at, now) : null;
  const why = paused ? pauseText(paused, since) : "";
  const root = pid && st.code?.pid === pid ? target(st.code) : STATUS_ROOT;
  const code = pid ? codePart(st.code, pid, st.code?.pid === pid ? current(root) : null, root) : "";
  // The tick's own heartbeat; a state an older release wrote has only the stuck watch's.
  const tickAt = typeof st.lastTickAt === "number" ? st.lastTickAt : st.stuck?.lastTickAt;
  const ticked = typeof tickAt === "number" && Number.isFinite(tickAt);
  const state = pid
    ? `running (pid ${pid})${code}${paused ? `, ${why} (${toolCmd.prd} dispatch --resume)` : ""}`
    : gone && !marked
      ? `dead (pid ${gone} gone; ${ticked ? `last tick ${span(now - tickAt)} ago, ` : ""}no clean stop)${paused ? `, and ${why}` : ""}: restart it with ${toolCmd.prd} dispatch --restart`
      : marked
        ? `stopped (${marked.why}${markAge}${paused ? `; and ${why}` : ""}): start it in a tab of its own with ${toolCmd.prd} dispatch`
        : `stopped${paused ? ` (and ${why})` : ""}: start it in a tab of its own with ${toolCmd.prd} dispatch`;
  const last = lastEntry(files.log);
  const tick = ticked
    ? `last tick ${span(now - tickAt)} ago (${new Date(tickAt).toISOString().replace(/\.\d+Z$/, "Z")})${pid && isStuck(true, tickAgeS(st, now), staleLimitS()) ? " · stuck: alive but not ticking (RISA_DISPATCH_STALE)" : ""}`
    : "";
  const lines = last ? [`last: ${shorten(last, 120)}${tick ? ` · ${tick}` : ""}`] : tick ? [tick] : [];
  return [`DISPATCHER: ${state}`, ...lines, ""].join("\n") + "\n";
}

/**
 * The sessions and open asks parts together.
 * @param {string} sessionsDir @param {string} asksDir
 * @param {{ now?: number, live?: (record: any) => boolean }} [opts] live: the liveness test (default: a pid check)
 * @returns {string} the parts, each ending in a newline, or ""
 */
export function statusParts(sessionsDir, asksDir, opts = {}) {
  return sessionsPart(sessionsDir, opts) + asksPart(asksDir, opts);
}

/**
 * The sessions part: "" when there are none. An ended record is never probed (its
 * pid may be anyone's now).
 * @param {string} sessionsDir
 * @param {{ now?: number, live?: (record: any) => boolean }} [opts]
 */
export function sessionsPart(sessionsDir, { now = Date.now(), live } = {}) {
  const isUp = live ?? ((/** @type {any} */ r) => recordLive(r, { now }));
  const out = [];

  const rows = [];
  for (const { name, record } of readRecords(sessionsDir)) {
    const up = isUp(record);
    const since = Date.parse(record.started ?? "");
    const ended = Date.parse(record.ended ?? "");
    if (!up && !Number.isNaN(ended) && now - ended > DAY_MS) continue;
    rows.push([
      name,
      record.kind ?? "?",
      up ? (record.rotating ? "live, rotating" : "live") : "ended",
      Number.isNaN(since) ? "?" : age(record.started, now),
      record.auto ? "run-through" : "asks first",
      record.managed ? "managed" : "by hand",
      up
        ? sizeNote(sizeRecord(contextDirOf(sessionsDir), name, record.pid ?? 0), {
            limit: limitsFor(record.kind).soft,
            hard: limitsFor(record.kind).hard,
            now,
          })
        : "",
    ]);
  }
  if (rows.length) {
    const w = [0, 1, 2, 3, 4].map((i) => Math.max(...rows.map((r) => r[i].length)));
    out.push("SESSIONS (ended over a day ago left out)");
    for (const r of rows)
      out.push(
        `${r
          .slice(0, 5)
          .map((c, i) => c.padEnd(w[i]))
          .join("  ")}  ${r[5]}${r[6] ? `  ${r[6]}` : ""}`,
      );
    out.push("");
  }
  return out.length ? out.join("\n") + "\n" : "";
}

/**
 * The open asks part: "" when there are none.
 * @param {string} asksDir @param {{ now?: number }} [opts]
 */
export function asksPart(asksDir, { now = Date.now() } = {}) {
  const out = [];
  const asks = existsSync(asksDir) ? listAsks(asksDir) : [];
  if (asks.length) {
    // Questions awaiting an answer, reports, and the questions decided for you, counted apart.
    const awaiting = asks.filter(awaitsAnswer);
    const defaulted = asks.filter(decidedForYou);
    const reports = asks.filter((a) => a.kind === "report");
    const counts = [
      [awaiting.length, `question${awaiting.length === 1 ? "" : "s"} awaiting an answer`],
      [reports.length, `report${reports.length === 1 ? "" : "s"}`],
      [defaulted.length, "decided for you"],
    ].flatMap(([n, what]) => (n ? [`${n} ${what}`] : []));
    const o = awaiting[0] ?? asks[0];
    out.push(`OPEN ASKS: ${asks.length} (${toolCmd.prd} asks): ${counts.join(", ")}`);
    out.push(`oldest: ${o.id} ${o.kind} ${o.topic}, ${age(o.askedAt, now)} ago: ${shorten(o.text, 80)}`);
    out.push("");
  }
  return out.length ? out.join("\n") + "\n" : "";
}

/** How long an agent may go without a call before status calls it quiet. */
const QUIET_MS = 10 * 60_000;
/** How recent a slice worktree's progress or process must be to show its agent as unknown. */
const UNKNOWN_RECENT_MS = 30 * 60_000;

/** A `risa` or `prd` command line's arguments ("check --quick …"), or null for any other process. */
export function prdArgs(/** @type {string} */ command) {
  const risa = commandLineArgs(command);
  if (risa !== null) return risa;
  const m =
    /^(?:\S*node\s+)?\S*\bpnpm(?:\.c?js)?\s+(?:(?:-s|--silent|-C\s+\S+|--dir\s+\S+)\s+)*prd(?:\s+(.*))?$/.exec(
      command,
    );
  return m ? (m[1] ?? "").trim() : null;
}

/**
 * Every `risa` or `prd` command under a live session: the outermost of each (bin/risa,
 * then the front door and the route file it runs, count once). Pure.
 * @param {{ pid: number, ppid: number, ageSeconds: number | null, command: string }[]} table
 * @param {Map<number, string>} sessions a live session's pid to its name
 * @returns {{ session: string, pid: number, args: string, ageSeconds: number | null }[]}
 */
export function prdCommands(table, sessions) {
  const byPid = new Map(table.map((p) => [p.pid, p]));
  const out = [];
  for (const p of table) {
    const args = prdArgs(p.command);
    if (args === null) continue;
    const up = ancestorsOf(p.ppid, table);
    const session = up.find((pid) => sessions.has(pid));
    if (session === undefined) continue;
    // A command above this one, below the session: this is what it runs.
    const below = up.slice(0, up.indexOf(session));
    if (below.some((pid) => prdArgs(byPid.get(pid)?.command ?? "") !== null)) continue;
    out.push({ session: sessions.get(session) ?? "?", pid: p.pid, args, ageSeconds: p.ageSeconds });
  }
  return out;
}

/** "slow" past the slowest usual sample (with at least three), else "". Pure. */
export function againstUsual(
  /** @type {number | null} */ seconds,
  /** @type {ReturnType<typeof usualTime> | null} */ u,
) {
  if (seconds === null || !u || u.samples < 3 || u.slowestSeconds === null) return "";
  return seconds > u.slowestSeconds ? "slow" : "";
}

/** A call or process "Bash: check --quick" for an agent's state. */
const callNote = (/** @type {any} */ c) =>
  shorten(
    c.command ? `${c.source === "process" ? `pid ${c.pid}` : c.tool}: ${c.command}` : (c.tool ?? "?"),
    60,
  );

/**
 * The workers part's rows as data (`status --json`'s workers, RISA-2904): each lease,
 * `prd` command and slice agent with what it is, whose, what it does, its age and usual
 * time in seconds (null when unknown) and its state ("slow" appended past its slowest
 * usual time). Pure.
 * @param {{ facts: ReturnType<typeof workerFacts>, leases: ReturnType<typeof readLeases>,
 *   commands: ReturnType<typeof prdCommands>, usual: (q: Parameters<typeof usualTime>[1]) => ReturnType<typeof usualTime> | null,
 *   now: number }} input `leases`: every live lease, `facts` the worktrees
 * @returns {{ what: string, who: string, doing: string, ageSeconds: number | null,
 *   usualSeconds: number | null, state: string }[]}
 */
export function workerRows({ facts, leases, commands, usual, now }) {
  const byName = new Map(facts.map((f) => [f.name, f]));
  /** @type {ReturnType<typeof workerRows>} */
  const rows = [];
  const row = (
    /** @type {string} */ what,
    /** @type {string} */ who,
    /** @type {string} */ doing,
    /** @type {number | null} */ secs,
    /** @type {ReturnType<typeof usualTime> | null} */ u,
    /** @type {string} */ state,
  ) => {
    const slow = againstUsual(secs, u);
    rows.push({
      what,
      who,
      doing,
      ageSeconds: secs,
      usualSeconds: u?.medianSeconds ?? null,
      state: [state, slow].filter(Boolean).join(", "),
    });
  };
  const secsSince = (/** @type {string | null | undefined} */ t) => {
    const ms = Date.parse(t ?? "");
    return Number.isNaN(ms) ? null : Math.max(0, Math.round((now - ms) / 1000));
  };

  for (const l of leases) {
    const w = byName.get(l.worktree);
    const mode = /\((quick|slice|full)\)/.exec(l.what)?.[1];
    const u =
      l.kind === "check" && !l.waiting
        ? usual({ kind: "check", mode, branchKind: w ? branchKind(w.branch) : undefined })
        : null;
    row(
      `lease ${l.kind} ${l.waiting ? "queued" : l.n}`,
      l.worktree,
      l.what || "?",
      secsSince(l.started),
      u,
      l.waiting ? "waiting" : "held",
    );
  }

  for (const c of commands) {
    const verb = c.args.split(/\s+/)[0];
    const u =
      verb === "check" ? usual({ kind: "check" }) : verb === "land" ? usual({ kind: "landing" }) : null;
    row("command", c.session, `${toolCmd.prd} ${c.args}`, c.ageSeconds, u, "running");
  }

  for (const f of facts) {
    if (!branchKinds().is(f.branch, "slice")) continue;
    const u = usual({ kind: "slice", branchKind: "slice" });
    const processes = f.running.filter((r) => r.source === "process");
    for (const a of f.agents) {
      if (!a.agent) continue;
      const calls = a.running.map((c) => ({ source: "call", ...c }));
      const last = secsSince(a.lastActivityAt);
      let state;
      if (calls.length) state = `running ${callNote(calls[0])}`;
      else if (a.stoppedAt && a.stoppedAt === a.lastActivityAt)
        state = `stopped ${age(a.stoppedAt, now)} ago`;
      else if (last !== null && last * 1000 >= QUIET_MS) state = `quiet ${span(last * 1000)}`;
      else state = `active${last === null ? "" : `, last call ${span(last * 1000)} ago`}`;
      if (processes.length && !calls.length) state += `; ${callNote(processes[0])}`;
      row(`agent ${a.agent.slice(0, 8)}`, f.name, a.session, secsSince(a.firstAt), u, state);
    }
    if (f.unknown) {
      const recent = [f.lastProgressAt, ...processes.map((p) => p.since)].some((t) => {
        const s = secsSince(t);
        return s !== null && s * 1000 < UNKNOWN_RECENT_MS;
      });
      if (processes.length || recent)
        row(
          "agent ?",
          f.name,
          "no heartbeat",
          null,
          u,
          `unknown${processes.length ? `; ${callNote(processes[0])}` : ""}`,
        );
    }
  }

  return rows;
}

/**
 * The workers part. Pure.
 * @param {Parameters<typeof workerRows>[0]} input
 * @returns {string} the part ending in a blank line, or ""
 */
export function workersPart(input) {
  const rows = workerRows(input).map((r) => [
    r.what,
    r.who,
    shorten(r.doing, 50),
    r.ageSeconds === null ? "?" : span(r.ageSeconds * 1000),
    r.usualSeconds != null ? `usual ${span(r.usualSeconds * 1000)}` : "usual -",
    r.state,
  ]);
  if (!rows.length) return "";
  const w = [0, 1, 2, 3, 4].map((i) => Math.max(...rows.map((r) => r[i].length)));
  const lines = ["WORKERS (age, usual time, state)"];
  for (const r of rows)
    lines.push(
      r
        .map((c, i) => (i < 5 ? c.padEnd(w[i]) : c))
        .join("  ")
        .trimEnd(),
    );
  return `${lines.join("\n")}\n\n`;
}

/**
 * The workers part, gathered (gatherWorkerRows). Any failure is no part.
 * @param {string} sessionsDir @param {{ now?: number, env?: NodeJS.ProcessEnv }} [opts]
 */
export function gatherWorkers(sessionsDir, opts = {}) {
  const input = gatherWorkerInput(sessionsDir, opts);
  return input ? workersPart(input) : "";
}

/**
 * The workers part's rows, gathered: the worktrees in LOOPS, the heartbeats, leases and
 * processes, and the usual times from the logs; [] with none.
 * @param {string} sessionsDir @param {{ now?: number, env?: NodeJS.ProcessEnv }} [opts]
 */
export function gatherWorkerRows(sessionsDir, opts = {}) {
  const input = gatherWorkerInput(sessionsDir, opts);
  return input ? workerRows(input) : [];
}

/**
 * What workerRows reads, gathered; null with no lease, command or slice worktree.
 * @param {string} sessionsDir @param {{ now?: number, env?: NodeJS.ProcessEnv }} [opts]
 * @returns {Parameters<typeof workerRows>[0] | null}
 */
function gatherWorkerInput(sessionsDir, { now = Date.now(), env = process.env } = {}) {
  const loops = dirname(sessionsDir);
  /** @type {Map<number, string>} */
  const live = new Map();
  const records = readRecords(sessionsDir).map(({ name, record }) => {
    const s = liveState(record, { now });
    // A headless session the daemon resumed runs under the daemon's pid (RISA-3329).
    return { name, record, live: s.state !== "dead", pid: s.state === "live" ? s.pid : record.pid };
  });
  for (const { name, pid, live: up } of records) if (up && pid) live.set(pid, name);
  const leaseRoot = env.RISA_LEASE_ROOT || join(loops, ".lease");
  const browserRoot = env.RISA_BROWSER_LEASES || undefined;
  // The process table only when it's needed: commands need a live session, workerFacts a worktree.
  const table = live.size ? processCwds() : undefined;
  const facts = workerFacts({
    loops,
    sessionsDir,
    leaseRoot,
    browserRoot,
    processes: table,
    live: (session, pid) => live.get(pid) === session,
    records,
    now,
  });
  const leases = readLeases(leaseRoot, { browserRoot }).filter((l) => l.live);
  const commands = table ? prdCommands(table, live) : [];
  if (!leases.length && !commands.length && !facts.some((f) => branchKinds().is(f.branch, "slice")))
    return null;
  const data = readData({
    runLog: env.RISA_RUN_LOG || join(loops, ".run-log.jsonl"),
    checkLog: env.RISA_CHECK_LOG || join(loops, ".check-times.log"),
  });
  return { facts, leases, commands, usual: (q) => usualTime(data, q), now };
}

/**
 * The live recorded sessions as data (`status --json`, RISA-2904), from liveSizes
 * (context.mjs): name, kind, topic (or null), slice (the number of a `slice-<topic>-<n>`
 * record of kind `slice`, else null), pid, model and the context size and limits.
 * A subagent slice has no record of its own, so it is never listed here: it shows only
 * among the workers (a slice worktree's agent).
 * @param {string} sessionsDir @param {{ now?: number }} [opts]
 */
export function sessionRows(sessionsDir, { now = Date.now() } = {}) {
  const records = new Map(readRecords(sessionsDir).map(({ name, record }) => [name, record]));
  return liveSizes(sessionsDir, { now }).map((s) => {
    const record = records.get(s.name) ?? {};
    const kind = record.kind ?? null;
    const n = kind === "slice" ? /^slice-.+-(\d+)$/.exec(s.name)?.[1] : undefined;
    return {
      name: s.name,
      kind,
      topic: record.topic ?? null,
      slice: n === undefined ? null : Number(n),
      pid: s.pid ?? null,
      model: s.model,
      context: { size: s.size, limit: s.limit, hard: s.hard, over: s.over, overHard: s.overHard },
    };
  });
}

/**
 * The waits part (RISA-1708): one line per live wait among RECORDS (job records; STATEOF
 * reads one's state, dispatch/job.mjs jobState): id, condition, role, age, and "restarting" on
 * one reading `lost` (the tick is about to re-arm it). "" when none is live.
 * @param {{ records: any[], stateOf: (record: any) => string, now?: number }} input
 */
export function watchesPart({ records, stateOf, now = Date.now() }) {
  const rows = [];
  for (const r of records) {
    const state = stateOf(r);
    if (!liveWait(r, state)) continue;
    rows.push([
      String(r.id),
      String(r.watch.condition),
      String(r.watch.tell),
      Number.isNaN(Date.parse(r.started ?? "")) ? "?" : age(r.started, now),
      state === "lost" ? "restarting" : "",
    ]);
  }
  if (!rows.length) return "";
  const w = [0, 1, 2, 3].map((i) => Math.max(...rows.map((r) => r[i].length)));
  const lines = rows.map((r) =>
    `${r
      .slice(0, 4)
      .map((c, i) => c.padEnd(w[i]))
      .join("  ")}${r[4] ? `  ${r[4]}` : ""}`.trimEnd(),
  );
  return `WAITS (id, condition, role, age)\n${lines.join("\n")}\n\n`;
}

/**
 * The waits part, gathered: the job records in the jobs folder (RISA_JOBS_DIR, else
 * `.jobs` beside the sessions folder), each state read from its runner.
 * @param {string} sessionsDir @param {{ now?: number, env?: NodeJS.ProcessEnv }} [opts]
 */
export function gatherWatches(sessionsDir, { now = Date.now(), env = process.env } = {}) {
  const dir = env.RISA_JOBS_DIR || join(dirname(sessionsDir), ".jobs");
  const records = readJobs(dir).filter((r) => r?.watch);
  return watchesPart({ records, stateOf: (r) => jobState(r, runnerAlive(r)), now });
}

/** How long each part may take before status skips it, in seconds (RISA_STATUS_BOUND; RISA-1031). */
export const PART_BOUND_S = 15;

/**
 * What the services part's health checks share, in ms: each service gets its share, so
 * the part ends inside PART_BOUND_S with room for the serve lines' 5 s tailscale read.
 */
export const SERVICES_HEALTH_MS = 8000;

/**
 * The machine's services for MAIN (the services PRD, _Status_): `Services:` and one
 * serviceLine each, after a `services: <problem>` line per problem in the machine's
 * services file or its entries. "" when the machine runs none for MAIN and has no
 * problem to report.
 * @param {{ main: string, env?: NodeJS.ProcessEnv, now?: number }} opts
 */
export function servicesPart({ main, env = process.env, now = Date.now() }) {
  const file = loadServicesFile({ env });
  const { services, problems } = servicesFor({ config: loadConfig({ env }).config, file, main });
  const lines = [...file.problems, ...problems].map((p) => `services: ${p}`);
  if (services.length) {
    const host = serviceHost(env);
    const boundMs = Math.floor(SERVICES_HEALTH_MS / services.length);
    lines.push("Services:");
    const states = services.map((svc) => stateOf(svc, { host, env, boundMs }));
    const serve = serveCheck(services, { env });
    services.forEach((svc, i) => {
      lines.push(serviceLine(svc, states[i], now));
      for (const w of serve.warnings.get(svc.name) ?? []) lines.push(`  ${w}`);
    });
    if (serve.unknown) lines.push(SERVE_UNKNOWN);
  }
  return lines.length ? `${lines.join("\n")}\n\n` : "";
}

/**
 * The parts, in the order status prints them, each gathered from the environment: the
 * folders (RISA_SESSIONS_DIR, RISA_ASKS_DIR) and the dispatcher's main checkout. A
 * failure is no part.
 * @type {Record<string, (env: NodeJS.ProcessEnv) => string>}
 */
export const PARTS = {
  dispatcher: (env) => dispatcherPart(pathsOf(env.RISA_DISPATCH_MAIN || mainCheckout())),
  sessions: (env) => sessionsPart(/** @type {string} */ (env.RISA_SESSIONS_DIR)),
  asks: (env) => asksPart(/** @type {string} */ (env.RISA_ASKS_DIR)),
  workers: (env) => gatherWorkers(/** @type {string} */ (env.RISA_SESSIONS_DIR), { env }),
  watches: (env) => gatherWatches(/** @type {string} */ (env.RISA_SESSIONS_DIR), { env }),
  requests: (env) =>
    pendingPart(
      env.RISA_REQUESTS_DIR || join(dirname(/** @type {string} */ (env.RISA_SESSIONS_DIR)), ".requests"),
    ),
  link: (env) => linkPart(env),
  services: (env) => servicesPart({ main: env.RISA_DISPATCH_MAIN || mainCheckout(), env }),
};

/**
 * How many recorded sessions are live.
 * @param {string} sessionsDir
 * @param {{ now?: number, live?: (record: any) => boolean }} [opts] live: the liveness test (default: a pid check)
 */
export function liveSessions(sessionsDir, { now = Date.now(), live } = {}) {
  const isUp = live ?? ((/** @type {any} */ r) => recordLive(r, { now }));
  return readRecords(sessionsDir).filter(({ record }) => isUp(record)).length;
}

/**
 * The sessions the dispatcher's stuck watch holds as stuck (its state's
 * `stuck.sessions`, dispatch/dispatch-stuck.ts), one `stuck:` line each: how long, its
 * question, its answer and what stopped a rotation. "" with none.
 * @param {string} stateFile @param {{ now?: number }} [opts]
 */
export function stuckPart(stateFile, { now = Date.now() } = {}) {
  const entries = readState(stateFile).stuck?.sessions ?? {};
  return Object.entries(entries)
    .map(([name, e]) => {
      const since =
        typeof e?.since === "number" && Number.isFinite(e.since) ? ` for ${span(now - e.since)}` : "";
      const notes = [
        e?.askId ? `ask ${e.askId}` : "",
        e?.answer ? `answered ${e.answer}` : "",
        e?.gated ? `not rotated: ${e.gated}` : "",
      ].filter(Boolean);
      return `stuck: ${name}${since}${notes.length ? ` (${notes.join("; ")})` : ""}\n`;
    })
    .join("");
}

/**
 * The parts only `status --short` prints, gathered as PARTS' are.
 * @type {Record<string, (env: NodeJS.ProcessEnv) => string>}
 */
export const SHORT_PARTS = {
  live: (env) => `sessions live: ${liveSessions(/** @type {string} */ (env.RISA_SESSIONS_DIR))}\n`,
  stuck: (env) => stuckPart(pathsOf(env.RISA_DISPATCH_MAIN || mainCheckout()).state),
  watchdog: (env) => watchdogPart(env),
};

/**
 * The `watchdog:` line when the installed autostart job runs another release's watchdog
 * (dispatch/autostart.ts otherRelease, RISA-1436), with the fix; "" otherwise.
 * @param {NodeJS.ProcessEnv} [env] @param {string} [tool] the release's loops/ (default this one's)
 */
export function watchdogPart(env = process.env, tool) {
  const r = otherRelease({ env, ...(tool ? { tool } : {}) });
  return r ? `${otherReleaseLine(r)}\n` : "";
}

const WORKERS_HEADING = "WORKERS (age, usual time, state)";

/**
 * `status --short`'s text from the parts' texts: COUNTS and the live sessions on one
 * line, then the dispatcher's first line, each stuck session, the watchdog's line, each check (a check
 * lease or a `check` command) past its slowest usual time, each `RISA:` flag line and
 * each part skipped at its bound. Pure.
 * @param {{ counts?: string, full: string, short: string }} input `full`: PARTS'
 *   texts; `short`: SHORT_PARTS'
 */
export function shortStatus({ counts = "", full, short }) {
  const lines = full.split("\n");
  const own = short.split("\n");
  const live = own.find((l) => l.startsWith("sessions live: ")) ?? "sessions live: ?";
  const at = lines.indexOf(WORKERS_HEADING);
  const end = at < 0 ? -1 : lines.indexOf("", at);
  const rows = at < 0 ? [] : lines.slice(at + 1, end < 0 ? undefined : end);
  const slow = rows
    .filter((r) => (/^lease check /.test(r) || /^command .*\bcheck\b/.test(r)) && /\bslow$/.test(r))
    .map((r) => `check over its time: ${r.replace(/ {2,}/g, "  ")}`);
  const skipped = (/** @type {string[]} */ ls) => ls.filter((l) => /^status: .+ skipped after \d+s$/.test(l));
  return (
    [
      [counts, live].filter(Boolean).join(" · "),
      ...lines.filter((l) => l.startsWith("DISPATCHER: ")),
      ...own.filter((l) => l.startsWith("stuck: ")),
      ...own.filter((l) => l.startsWith("watchdog: ")),
      ...slow,
      ...lines.filter((l) => l.startsWith("RISA:")),
      ...skipped(lines),
      ...skipped(own),
    ].join("\n") + "\n"
  );
}

/**
 * The parts only `status --json` prints (RISA-2904), each a JSON text, gathered as PARTS' are.
 * @type {Record<string, (env: NodeJS.ProcessEnv) => string>}
 */
export const JSON_PARTS = {
  "json-sessions": (env) => JSON.stringify(sessionRows(/** @type {string} */ (env.RISA_SESSIONS_DIR))),
  "json-workers": (env) =>
    JSON.stringify(gatherWorkerRows(/** @type {string} */ (env.RISA_SESSIONS_DIR), { env })),
};

/**
 * `status --json`'s object from JSON_PARTS' texts in their order: the live sessions and
 * the workers, each null when its part failed or was skipped at its bound (named in
 * `skipped`). Pure.
 * @param {string[]} texts
 */
export function jsonStatus(texts) {
  const names = Object.keys(JSON_PARTS);
  const parsed = texts.map((t) => {
    try {
      return JSON.parse(t);
    } catch {
      // fallback: a part that failed or hit its bound prints no JSON; it is named in `skipped`
      return null;
    }
  });
  return {
    sessions: parsed[0] ?? null,
    workers: parsed[1] ?? null,
    skipped: names.filter((_, i) => parsed[i] === null),
  };
}

/** Which part set NAME is in. */
const partsOf = (/** @type {string} */ name) =>
  [PARTS, SHORT_PARTS, JSON_PARTS].find((p) => Object.hasOwn(p, name));

/**
 * One part's text, or "" when it fails (no git, an unreadable store).
 * @param {string} name @param {NodeJS.ProcessEnv} [env]
 */
export function partText(name, env = process.env) {
  try {
    return /** @type {Record<string, (env: NodeJS.ProcessEnv) => string>} */ (partsOf(name))[name](env);
  } catch {
    return "";
  }
}

/** The line a part skipped at its bound prints in its place, a blank line after it. */
export const skippedLine = (/** @type {string} */ name, /** @type {number} */ secs) =>
  `status: ${name} skipped after ${secs}s\n\n`;

/**
 * Every part, each in a child process of its own run side by side, so none waits on
 * another: a part still running at BOUND seconds is killed with its process group (a
 * hung ps, lsof or git under it goes too) and prints skippedLine instead (RISA-1031).
 * @param {{ bound?: number, env?: NodeJS.ProcessEnv, script?: string, names?: string[] }} [opts]
 *   names: the parts to run (PARTS', SHORT_PARTS' or JSON_PARTS' names), PARTS' by default
 * @returns {Promise<string>} the parts in NAMES' order
 */
export async function boundedParts(opts = {}) {
  return (await boundedTexts(opts)).join("");
}

/**
 * boundedParts' texts, one per name, not joined.
 * @param {Parameters<typeof boundedParts>[0]} [opts]
 * @returns {Promise<string[]>}
 */
export async function boundedTexts({
  bound = PART_BOUND_S,
  env = process.env,
  script = fileURLToPath(import.meta.url),
  names = Object.keys(PARTS),
} = {}) {
  const run = (/** @type {string} */ name) =>
    new Promise((/** @type {(text: string) => void} */ done) => {
      let out = "";
      let settled = false;
      const finish = (/** @type {string} */ text) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        done(text);
      };
      const child = spawn(process.execPath, [script, "--part", name], {
        env,
        stdio: ["ignore", "pipe", "ignore"],
        detached: true,
      });
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (/** @type {string} */ d) => (out += d));
      child.on("error", () => finish(""));
      child.on("close", () => finish(out));
      const timer = setTimeout(() => {
        try {
          if (child.pid) process.kill(-child.pid, "SIGKILL");
        } catch {
          /* gone already */
        }
        child.stdout.destroy();
        finish(skippedLine(name, bound));
      }, bound * 1000);
    });
  return Promise.all(names.map(run));
}

if (isMain(import.meta.url)) {
  const s = process.env.RISA_SESSIONS_DIR;
  const a = process.env.RISA_ASKS_DIR;
  if (!s || !a) {
    console.error("RISA_SESSIONS_DIR and RISA_ASKS_DIR must be set");
    process.exit(2);
  }
  const at = process.argv.indexOf("--part");
  if (at > 0) {
    // One part, for boundedParts.
    const name = process.argv[at + 1] ?? "";
    if (!partsOf(name)) process.exit(2);
    process.stdout.write(partText(name));
  } else {
    const n = Number(process.env.RISA_STATUS_BOUND);
    const bound = Number.isFinite(n) && n > 0 ? n : PART_BOUND_S;
    const brief = process.argv.indexOf("--short");
    let text;
    if (process.argv.includes("--json")) {
      const texts = await boundedTexts({ bound, names: Object.keys(JSON_PARTS) });
      text = `${JSON.stringify(jsonStatus(texts))}\n`;
    } else if (brief > 0) {
      const [full, short] = await Promise.all([
        boundedParts({ bound }),
        boundedParts({ bound, names: Object.keys(SHORT_PARTS) }),
      ]);
      text = shortStatus({ counts: process.argv[brief + 1] ?? "", full, short });
    } else text = await boundedParts({ bound });
    // Exit now: an orphan a killed part left can't keep status waiting.
    process.stdout.write(text, () => process.exit(0));
  }
}
