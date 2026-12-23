// The parts `status` prints after the worktree table: the dispatcher
// (running, its code current or stale, paused and why, or stopped, and its log's last entry), the recorded
// sessions (.loops/.sessions: name, kind, live or ended, age, run-through or not,
// managed by the dispatcher or opened by hand) and the open asks (the count,
// split into questions awaiting an answer, reports and those decided for you;
// the oldest awaiting one, else the oldest, and its age), and the workers: every lease
// holder (and waiter), every `prd` command under a live session and every slice
// agent, each with its age, its usual time (metrics.ts; a check's, testing's door) and its state. The sessions,
// asks and workers parts print nothing, heading included, when they have nothing to
// show; the dispatcher's always prints. After the workers, the waits part (watchesPart,
// RISA-1708): one line per live wait (jobs/record.ts's `liveWait`) in the jobs folder: id,
// condition, role, age, and "restarting" on one whose runner is gone; nothing, heading
// included, when there is none. Last, the link part (fleet/link-check.ts's linkPart):
// a flag while an installed release is newer than the one the `risa` link runs, and the
// configured repos pinned below it (RISA-1316). Then the services part (servicesPart):
// `Services:` and one line per service this machine runs for the main checkout
// (~/.risa/services.json), after a `services: <problem>` line per problem. Its serve
// warnings (jobs/service-serve.ts) go under each service's line, or `serve: unknown (...)`
// once at the end; nothing when it runs none. Their health checks share SERVICES_HEALTH_MS.
// Ended sessions older than a day are left out to keep the list short; under
// RISA_STATUS_ENDED=count (`status`, unless `--ended`) the day's are one count line. The parts of
// one child share one read of the records and their liveness (sessionPass, RISA-4561). The parts run
// one after another in one child process (RISA-4457): one still running at its bound
// (RISA_STATUS_BOUND seconds, 15 by default) is killed and prints
// `status: <part> skipped after <n>s` in its place, and the rest run in a fresh child (RISA-1031).
// All of them share one bound (RISA_STATUS_WHOLE seconds, 75 by default; RISA-4361): the parts that
// need no hub run first, and once the hub has failed to answer one of HUB_PARTS, or the whole
// bound is spent, each part left prints its `status: <part> skipped: …` line untried.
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
// `--into DIR` (RISA-4483, the full `status`) runs the parts ls.sh once started a Node each for in
// the same child, and writes each text to its file in DIR (INTO_FILES) for ls.sh to print in its
// place: the holds, the parts above (`extra`), the usage, the notices, the CI verdicts
// (RISA_STATUS_BRANCHES's, one a line), the load gate and the lease holders (under
// RISA_LEASE_ROOT, else the checkout RISA_STATUS_MAIN's). ls.sh starts it
// before its worktree table (RISA-4558): TABLE_PARTS wait, unbounded, for the line `go` on stdin, which
// says the table is read; stdin ended without it (ls.sh is gone) ends the child with them unrun.
//
//   node status-extra.ts [--short "<counts>" | --json | --into <dir>]
//                              RISA_SESSIONS_DIR and RISA_ASKS_DIR name the folders;
//                              the dispatcher's files are in the main checkout's .loops
//                              (RISA_DISPATCH_MAIN names another main checkout); the
//                              workers' worktrees, heartbeats, leases (RISA_LEASE_ROOT,
//                              RISA_BROWSER_LEASES) and logs (RISA_RUN_LOG,
//                              RISA_CHECK_LOG) are beside the sessions folder; the worktrees
//                              ls.sh has read are in RISA_STATUS_WORKTREES (workers.ts readProgress)
import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { pauseText } from "../dispatch/dispatch-pause.ts";
import { isStuck, pidAlive, staleLimitS, tickAgeS } from "../dispatch/dispatch-tick.ts";
import { awaitsAnswer, decidedForYou, listAsks, shorten } from "../attention/door.ts";
import { age } from "../shared/age.ts";
import { span } from "../shared/span.ts";
import { contextDirOf, liveSizes, recordLimits, sizeNote, sizeRecord } from "../sessions/context.ts";
import { otherRelease, otherReleaseLine } from "../dispatch/autostart.ts";
import { serviceInstalled } from "../dispatch/dispatcher-service.ts";
import {
  codeHash,
  codeTarget,
  linkedRoot,
  lockHolder,
  mainCheckout,
  pathsOf,
  readState,
  staleCode,
  stopText,
} from "../dispatch.mjs";
import { branchKind, readData, usualTime } from "../cost/metrics.ts";
import { pendingPart } from "../sessions/session-requests.ts";
import { type LiveState, liveState, passProbe, readRecords } from "../sessions/sessions.ts";
import { linkPart } from "../fleet/door.ts";
import { LEASE_KINDS, ciClient, usualCheck } from "../testing/door.ts";
import type { Usual } from "../testing/door.ts";
import { toldOf } from "../messaging/door.ts";
import { jobState, readRecords as readJobs, liveWait, serviceLines } from "../jobs/door.ts";
import type { JobRecord } from "../jobs/door.ts";
import type { Gate } from "../queueing/door.ts";
import { positive } from "../shared/load.ts";
import { commandLineArgs } from "./route.ts";
import {
  ancestorsOf,
  gitProgress,
  mayBeCommand,
  processCwds,
  readBranches,
  readLeases,
  readProgress,
  workerFacts,
} from "./workers.ts";
import { branchKinds, toolCmd } from "../config/config.ts";
import { readName } from "../roles/door.ts";
import { isLateCard } from "../planning/door.ts";

/** A session record as readRecords names it. */
type Recorded = { name: string; record: Record<string, any> };

/** The session records of a folder, read once, and each one's liveness. */
export type SessionPass = { records: Recorded[]; stateOf: (record: Recorded["record"]) => LiveState };

/**
 * SESSIONSDIR's records with one `ps` for all their pids (passProbe, RISA-4561), each record's
 * state read on first ask and kept, so parts sharing the pass ask ps and the daemon once. A read
 * that fails stays `unknown`, never gone (RISA-2803).
 */
export function sessionPass(sessionsDir: string, now = Date.now()): SessionPass {
  const records: Recorded[] = readRecords(sessionsDir);
  let probe: ReturnType<typeof passProbe> | undefined;
  const states = new Map<Recorded["record"], LiveState>();
  const stateOf = (record: Recorded["record"]) => {
    const known =
      states.get(record) ?? liveState(record, { now, probe: (probe ??= passProbe(records, now)) });
    states.set(record, known);
    return known;
  };
  return { records, stateOf };
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** How much of the dispatcher's log's end is read for its last entry. */
const LOG_TAIL_BYTES = 64 * 1024;

/** The first line of the log's last entry (entries start unindented; their reasons are indented). */
export function lastEntry(file: string) {
  let text: string;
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
 */
export const targetOf = (code: import("../dispatch.mjs").DispatchState["code"]) =>
  codeTarget(code?.root ?? STATUS_ROOT, code?.follows, code?.follows ? linkedRoot() : null);

/**
 * The dispatcher's code against its target's (ROOT, the folder; CURRENT: its hash,
 * null unreadable): "" when unknown, else ", code current" or ", code stale …",
 * naming the dispatch.mjs it re-execs onto. A running dispatcher with no code
 * record of its pid started before the check (B-809).
 */
export function codePart(
  code: import("../dispatch.mjs").DispatchState["code"],
  pid: number,
  current: string | null,
  root: string = STATUS_ROOT,
) {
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
export function lockPid(lock: string) {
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
 * @param [opts] raw: the lock's pid, alive or not
 */
export function dispatcherPart(
  files: { main?: string; lock: string; state: string; log: string },
  {
    now = Date.now(),
    holder = lockHolder,
    target = targetOf,
    current = codeHash,
    raw = lockPid,
    alive = pidAlive,
  }: {
    now?: number;
    holder?: (lock: string) => number | null;
    target?: (code: import("../dispatch.mjs").DispatchState["code"]) => string;
    current?: (root: string) => string | null;
    raw?: (lock: string) => number | null;
    alive?: (pid: number) => boolean;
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
  // With the dispatcher service installed, a plain start reloads it (RISA-4164).
  const start = () =>
    `start it ${serviceInstalled() ? "" : "in a tab of its own "}with ${toolCmd.prd} dispatch`;
  const state = pid
    ? `running (pid ${pid})${code}${paused ? `, ${why} (${toolCmd.prd} dispatch --resume)` : ""}`
    : gone && !marked
      ? `dead (pid ${gone} gone; ${ticked ? `last tick ${span(now - tickAt)} ago, ` : ""}no clean stop)${paused ? `, and ${why}` : ""}: restart it with ${toolCmd.prd} dispatch --restart`
      : marked
        ? `stopped (${stopText(marked)}${markAge}${paused ? `; and ${why}` : ""}): ${start()}`
        : `stopped${paused ? ` (and ${why})` : ""}: ${start()}`;
  const last = lastEntry(files.log);
  const tick = ticked
    ? `last tick ${span(now - tickAt)} ago (${new Date(tickAt).toISOString().replace(/\.\d+Z$/, "Z")})${pid && isStuck(true, tickAgeS(st, now), staleLimitS()) ? " · stuck: alive but not ticking (RISA_DISPATCH_STALE)" : ""}${pid && typeof st.busy?.at === "number" ? ` · waiting on ${st.busy.what} for ${span(now - st.busy.at)}` : ""}`
    : "";
  const lines = last ? [`last: ${shorten(last, 120)}${tick ? ` · ${tick}` : ""}`] : tick ? [tick] : [];
  return [`DISPATCHER: ${state}`, ...lines, ""].join("\n") + "\n";
}

/**
 * The sessions and open asks parts together.
 * @param [opts] live: the liveness test (default: a pid check)
 * @returns the parts, each ending in a newline, or ""
 */
export function statusParts(
  sessionsDir: string,
  asksDir: string,
  opts: { now?: number; live?: (record: any) => boolean } = {},
): string {
  return sessionsPart(sessionsDir, opts) + asksPart(asksDir, opts);
}

/**
 * The sessions part: "" when there are none. An ended record is never probed (its
 * pid may be anyone's now). COUNTENDED: those ended in the last day as one count line, not a row each;
 * a dead one with no readable end keeps its row.
 */
export function sessionsPart(
  sessionsDir: string,
  {
    now = Date.now(),
    live,
    pass = sessionPass(sessionsDir, now),
    countEnded = false,
  }: { now?: number; live?: (record: any) => boolean; pass?: SessionPass; countEnded?: boolean } = {},
) {
  const isUp = live ?? ((r: any) => pass.stateOf(r).state !== "dead");
  const out = [];

  const rows: string[][] = [];
  let counted = 0;
  for (const { name, record } of pass.records) {
    const up = isUp(record);
    const since = Date.parse(record.started ?? "");
    const ended = Date.parse(record.ended ?? "");
    if (!up && !Number.isNaN(ended) && now - ended > DAY_MS) continue;
    if (!up && countEnded && !Number.isNaN(ended)) {
      counted++;
      continue;
    }
    rows.push([
      name,
      record.kind ?? "?",
      up ? (record.rotating ? "live, rotating" : "live") : "ended",
      Number.isNaN(since) ? "?" : age(record.started, now),
      record.auto ? "run-through" : "asks first",
      record.managed ? "managed" : "by hand",
      up
        ? sizeNote(sizeRecord(contextDirOf(sessionsDir), name, record.pid ?? 0), {
            limit: recordLimits(record).soft,
            hard: recordLimits(record).hard,
            now,
          })
        : "",
    ]);
  }
  if (rows.length || counted) {
    const w = [0, 1, 2, 3, 4].map((i) => Math.max(...rows.map((r) => r[i].length)));
    out.push(countEnded ? "SESSIONS" : "SESSIONS (ended over a day ago left out)");
    for (const r of rows)
      out.push(
        `${r
          .slice(0, 5)
          .map((c, i) => c.padEnd(w[i]))
          .join("  ")}  ${r[5]}${r[6] ? `  ${r[6]}` : ""}`,
      );
    if (counted) out.push(`${counted} ended in the last day (${toolCmd.prd} status --ended lists them)`);
    out.push("");
  }
  return out.length ? out.join("\n") + "\n" : "";
}

/**
 * The open asks part: "" when there are none.
 */
export function asksPart(asksDir: string, { now = Date.now() }: { now?: number } = {}) {
  const out = [];
  const asks = existsSync(asksDir) ? listAsks(asksDir, { owed: isLateCard }) : [];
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
export function prdArgs(command: string) {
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
 * @param sessions a live session's pid to its name
 */
export function prdCommands(
  table: { pid: number; ppid: number; ageSeconds: number | null; command: string }[],
  sessions: Map<number, string>,
): { session: string; pid: number; args: string; ageSeconds: number | null }[] {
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

/** Work whose usual time is asked: a check's is testing's to say, a slice's and a landing's metrics'. */
type UsualQuestion = { kind: "check" | "slice" | "landing"; mode?: string; branchKind?: string };

/** "slow" past the slowest usual sample (with at least three), else "". Pure. */
export function againstUsual(seconds: number | null, u: Usual | null) {
  if (seconds === null || !u || u.samples < 3 || u.slowestSeconds === null) return "";
  return seconds > u.slowestSeconds ? "slow" : "";
}

/** A call or process "Bash: check --quick" for an agent's state. */
const callNote = (c: any) =>
  shorten(
    c.command ? `${c.source === "process" ? `pid ${c.pid}` : c.tool}: ${c.command}` : (c.tool ?? "?"),
    60,
  );

/**
 * The workers part's rows as data (`status --json`'s workers, RISA-2904): each lease,
 * `prd` command and slice agent with what it is, whose, what it does, its age and usual
 * time in seconds (null when unknown) and its state ("slow" appended past its slowest
 * usual time). Pure.
 * @param input `leases`: every live lease, `facts` the worktrees
 */
export function workerRows({
  facts,
  leases,
  commands,
  usual,
  now,
}: {
  facts: ReturnType<typeof workerFacts>;
  leases: ReturnType<typeof readLeases>;
  commands: ReturnType<typeof prdCommands>;
  usual: (q: UsualQuestion) => Usual | null;
  now: number;
}): {
  what: string;
  who: string;
  doing: string;
  ageSeconds: number | null;
  usualSeconds: number | null;
  state: string;
}[] {
  const byName = new Map(facts.map((f) => [f.name, f]));
  const rows: ReturnType<typeof workerRows> = [];
  const row = (
    what: string,
    who: string,
    doing: string,
    secs: number | null,
    u: Usual | null,
    state: string,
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
  const secsSince = (t: string | null | undefined) => {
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
 * @returns the part ending in a blank line, or ""
 */
export function workersPart(input: Parameters<typeof workerRows>[0]): string {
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
 * What the workers are gathered with: PASS, the records' read another part made (default: its own);
 * CHECKSONLY, for `--short`, which prints the leases and commands alone: no process's folder and
 * no worktree's files are read, so an agent's row says less (RISA-4593).
 */
type GatherOpts = { now?: number; env?: NodeJS.ProcessEnv; pass?: SessionPass; checksOnly?: boolean };

/**
 * The workers part, gathered (gatherWorkerRows). Any failure is no part.
 */
export function gatherWorkers(sessionsDir: string, opts: GatherOpts = {}) {
  const input = gatherWorkerInput(sessionsDir, opts);
  return input ? workersPart(input) : "";
}

/**
 * The workers part's rows, gathered: the worktrees in LOOPS, the heartbeats, leases and
 * processes, and the usual times from the logs; [] with none.
 */
export function gatherWorkerRows(sessionsDir: string, opts: GatherOpts = {}) {
  const input = gatherWorkerInput(sessionsDir, opts);
  return input ? workerRows(input) : [];
}

/**
 * What workerRows reads, gathered; null with no lease, command or slice worktree.
 */
function gatherWorkerInput(
  sessionsDir: string,
  {
    now = Date.now(),
    env = process.env,
    pass = sessionPass(sessionsDir, now),
    checksOnly = false,
  }: GatherOpts = {},
): Parameters<typeof workerRows>[0] | null {
  const loops = dirname(sessionsDir);
  const live: Map<number, string> = new Map();
  const records = pass.records.map(({ name, record }) => {
    const s = pass.stateOf(record);
    // A headless session the daemon resumed runs under the daemon's pid (RISA-3329).
    return { name, record, live: s.state !== "dead", pid: s.state === "live" ? s.pid : record.pid };
  });
  for (const { name, pid, live: up } of records) if (up && pid) live.set(pid, name);
  const names = new Set(live.values());
  // The process table only when it's needed: commands need a live session, workerFacts a worktree.
  const table = live.size ? processCwds({ want: checksOnly ? () => false : mayBeCommand }) : undefined;
  // What ls.sh read, or every branch from one git: only an unknown slice's row asks more (below).
  const kept = readProgress(env.RISA_STATUS_WORKTREES);
  const read = kept.size ? kept : readBranches(loops);
  const facts = workerFacts({
    loops,
    sessionsDir,
    env,
    processes: table ?? (checksOnly ? [] : undefined),
    live: (session, pid) => live.get(pid) === session,
    sessions: (name) => names.has(name),
    records,
    now,
    read,
  });
  if (!kept.size && !checksOnly)
    for (const f of facts) {
      if (!f.unknown || !read.has(f.dir)) continue;
      const { lastCommitAt, lastChangeAt } = gitProgress(f.dir);
      f.lastProgressAt =
        [lastCommitAt, lastChangeAt]
          .filter((t) => t !== null)
          .sort()
          .at(-1) ?? null;
    }
  const leases = readLeases({ main: dirname(loops) }, env).filter((l) => l.live);
  const commands = table ? prdCommands(table, live) : [];
  if (!leases.length && !commands.length && !facts.some((f) => branchKinds().is(f.branch, "slice")))
    return null;
  const data = readData({
    runLog: env.RISA_RUN_LOG || join(loops, ".run-log.jsonl"),
    checkLog: env.RISA_CHECK_LOG || join(loops, ".check-times.log"),
  });
  // Each question once: every slice asks the same one, over the whole log (RISA-4483).
  const answers = new Map<string, Usual>();
  const usual = (q: UsualQuestion) => {
    const key = JSON.stringify(q);
    const { kind, ...of } = q;
    const known =
      answers.get(key) ?? (kind === "check" ? usualCheck(data.checks, of) : usualTime(data, { kind, ...of }));
    answers.set(key, known);
    return known;
  };
  return { facts, leases, commands, usual, now };
}

/**
 * The live recorded sessions as data (`status --json`, RISA-2904), from liveSizes
 * (context.ts): name, kind, topic (or null), slice (the number of a `slice-<topic>-<n>`
 * record of kind `slice`, else null), pid, model and the context size and limits.
 * A subagent slice has no record of its own, so it is never listed here: it shows only
 * among the workers (a slice worktree's agent).
 */
export function sessionRows(
  sessionsDir: string,
  { now = Date.now(), pass = sessionPass(sessionsDir, now) }: { now?: number; pass?: SessionPass } = {},
) {
  const records = new Map<string, Recorded["record"]>(pass.records.map(({ name, record }) => [name, record]));
  // No flavor: a label, which no row here has, reads every session on the machine (RISA-4593).
  return liveSizes(sessionsDir, { now, pass, flavor: "none" }).map(
    (s: ReturnType<typeof liveSizes>[number]) => {
      const record = records.get(s.name) ?? {};
      const kind = record.kind ?? null;
      const n = kind === "slice" ? readName(s.name)?.n : undefined;
      return {
        name: s.name,
        kind,
        topic: record.topic ?? null,
        slice: n ?? null,
        pid: s.pid ?? null,
        model: s.model,
        context: { size: s.size, limit: s.limit, hard: s.hard, over: s.over, overHard: s.overHard },
      };
    },
  );
}

/**
 * The waits part (RISA-1708): one line per live wait among RECORDS (job records; STATEOF
 * reads one's state, jobs/record.ts jobState): id, condition, role, age, and "restarting" on
 * one reading `lost` (the tick is about to re-arm it). "" when none is live.
 */
export function watchesPart({
  records,
  stateOf,
  now = Date.now(),
}: {
  records: JobRecord[];
  stateOf: (record: JobRecord) => string;
  now?: number;
}) {
  const rows: string[][] = [];
  for (const r of records) {
    const state = stateOf(r);
    if (!liveWait(r, state)) continue;
    rows.push([
      String(r.id),
      String(r.watch?.condition),
      toldOf(r).tell ?? "?",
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
 * The waits part, gathered: the jobs of the checkout whose sessions folder this
 * is, each state read from its runner.
 */
export function gatherWatches(
  sessionsDir: string,
  { now = Date.now(), env = process.env }: { now?: number; env?: NodeJS.ProcessEnv } = {},
) {
  const main = dirname(dirname(sessionsDir));
  const records = readJobs({ env, main }).filter((r) => r.watch);
  return watchesPart({ records, stateOf: (r) => jobState(r), now });
}

/** How long each part may take before status skips it, in seconds (RISA_STATUS_BOUND; RISA-1031). */
export const PART_BOUND_S = 15;
/** How long the parts may take together, in seconds (RISA_STATUS_WHOLE, as ls.sh has it left; RISA-4361). */
export const WHOLE_BOUND_S = 75;

/**
 * What the services part's health checks share, in ms: each service gets its share, so
 * the part ends inside PART_BOUND_S with room for the serve lines' 5 s tailscale read.
 */
export const SERVICES_HEALTH_MS = 8000;

/**
 * The machine's services for MAIN (the services PRD, _Status_): `Services:` and one
 * line each (jobs' serviceLines), after a `services: <problem>` line per problem in the machine's
 * services file or its entries. "" when the machine runs none for MAIN and has no
 * problem to report.
 */
export function servicesPart({
  main,
  env = process.env,
  now = Date.now(),
}: {
  main: string;
  env?: NodeJS.ProcessEnv;
  now?: number;
}) {
  const read = serviceLines({ main, env, now, healthMs: SERVICES_HEALTH_MS });
  const lines = read.problems.map((p) => `services: ${p}`);
  if (read.lines.length) lines.push("Services:", ...read.lines);
  return lines.length ? `${lines.join("\n")}\n\n` : "";
}

/**
 * The parts, in the order status prints them, each gathered from the environment: the
 * folders (RISA_SESSIONS_DIR, RISA_ASKS_DIR) and the dispatcher's main checkout. A
 * failure is no part.
 */
export const PARTS: Record<string, (env: NodeJS.ProcessEnv, pass?: () => SessionPass) => string> = {
  dispatcher: (env) => dispatcherPart(pathsOf(env.RISA_DISPATCH_MAIN || mainCheckout())),
  sessions: (env, pass) =>
    sessionsPart(env.RISA_SESSIONS_DIR as string, {
      pass: pass?.(),
      countEnded: env.RISA_STATUS_ENDED === "count",
    }),
  asks: (env) => asksPart(env.RISA_ASKS_DIR as string),
  workers: (env, pass) => gatherWorkers(env.RISA_SESSIONS_DIR as string, { env, pass: pass?.() }),
  watches: (env) => gatherWatches(env.RISA_SESSIONS_DIR as string, { env }),
  requests: (env) =>
    pendingPart(env.RISA_REQUESTS_DIR || join(dirname(env.RISA_SESSIONS_DIR as string), ".requests"), {
      throwDown: true,
    }),
  link: (env) => linkPart(env),
  services: (env) => servicesPart({ main: env.RISA_DISPATCH_MAIN || mainCheckout(), env }),
};

/**
 * How many recorded sessions are live.
 * @param [opts] live: the liveness test (default: a pid check)
 */
export function liveSessions(
  sessionsDir: string,
  {
    now = Date.now(),
    live,
    pass = sessionPass(sessionsDir, now),
  }: { now?: number; live?: (record: any) => boolean; pass?: SessionPass } = {},
) {
  const isUp = live ?? ((r: any) => pass.stateOf(r).state !== "dead");
  return pass.records.filter(({ record }) => isUp(record)).length;
}

/**
 * The sessions the dispatcher's stuck watch holds as stuck (its state's
 * `stuck.sessions`, dispatch/dispatch-stuck.ts), one `stuck:` line each: how long, its
 * question, its answer and what stopped a rotation. "" with none.
 */
export function stuckPart(stateFile: string, { now = Date.now() }: { now?: number } = {}) {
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
 */
export const SHORT_PARTS: Record<string, Part> = {
  live: (env, pass) =>
    `sessions live: ${liveSessions(env.RISA_SESSIONS_DIR as string, { pass: pass?.() })}\n`,
  stuck: (env) => stuckPart(pathsOf(env.RISA_DISPATCH_MAIN || mainCheckout()).state),
  watchdog: (env) => watchdogPart(env),
  checks: (env, pass) =>
    gatherWorkers(env.RISA_SESSIONS_DIR as string, { env, pass: pass?.(), checksOnly: true }),
  "short holds": async (env) => (await import("./status-holds.ts")).holdsPart(env, true),
};

/** PARTS' that `--short` reads a line of; its checks come from SHORT_PARTS, and the rest it never prints. */
const SHORT_READS = ["dispatcher", "link"];

/** A part: its text, gathered from the environment and, when given, its child's one read of the sessions. */
type Part = (env: NodeJS.ProcessEnv, pass?: () => SessionPass) => string | Promise<string>;

/**
 * The parts only the full `status` prints (`--into`, RISA-4483), each a Node of its own before.
 * Each loads its modules when it runs: the other modes need none of them, and one that
 * doesn't load loses its own part alone.
 */
export const FULL_PARTS: Record<string, Part> = {
  holds: async (env) => (await import("./status-holds.ts")).holdsPart(env),
  usage: async (env) => {
    const { readUsage, staleMsOf, statusLine, usageDirOf } = await import("../usage/door.ts");
    const now = Date.now();
    return `${statusLine(readUsage(usageDirOf(env), { now, env }), { now, staleMs: staleMsOf(env) })}\n`;
  },
  notices: async (env) => (await import("../attention/door.ts")).statusText(env),
  // Each live branch's latest whole-tier CI verdict: cached, and nothing when GitHub is away.
  CI: async (env) => {
    const branches = (env.RISA_STATUS_BRANCHES ?? "").split("\n").filter(Boolean);
    if (!branches.length) return "";
    const { ciStatus, realIo } = await ciClient();
    const { ciPorts, trunkSweep } = await import("../landing/ci-ports.ts");
    const lines: string[] = [];
    const io = { ...realIo(ciPorts()), log: (line: string) => void lines.push(line) };
    ciStatus(branches, io, await trunkSweep(io));
    return lines.map((l) => `${l}\n`).join("");
  },
  "load gate": async (env) => {
    const { readLoadGate, sayGate } = await import("../queueing/door.ts");
    const gate = readLoadGate(env);
    return `${sayGate(gate, whoWaits(gate, env))}\n`;
  },
  "lease holders": async (env) => {
    const { holderLines } = await import("../queueing/door.ts");
    const main = env.RISA_STATUS_MAIN;
    if (!main) return "";
    return `${holderLines({ main }, { kinds: LEASE_KINDS, env }).join("\n")}\n`;
  },
};

/**
 * What waits while the load gate G is busy, and for how long: a check up to RISA_LOAD_WAIT
 * (testing/check-gate.sh), a slice's start for RISA_SLICE_LOAD_WAIT, when that is set (new.sh, RISA-4052).
 */
export function whoWaits(g: Pick<Gate, "setting" | "light">, env: NodeJS.ProcessEnv = {}): string {
  const wait = positive(env.RISA_LOAD_WAIT) ?? 600;
  const start = Math.min(wait, positive(env.RISA_LOAD_TREND) || 150, positive(env.RISA_SLICE_LOAD_WAIT) ?? 0);
  const checks = g.setting ? "checks wait" : `full checks wait (quick checks and slices above ${g.light})`;
  return `${checks} up to ${wait}s, ${start ? `slice starts up to ${start}s` : "slice starts don't wait"}`;
}

/** `--into`'s files, each with the parts whose texts it holds. */
export const INTO_FILES: Record<string, string[]> = {
  holds: ["holds"],
  extra: Object.keys(PARTS),
  usage: ["usage"],
  notices: ["notices"],
  ci: ["CI"],
  gate: ["load gate"],
  leases: ["lease holders"],
};

/** The parts `--into` runs last, once ls.sh's table is read: the workers, and the sessions, whose read they share. */
const TABLE_PARTS = ["sessions", "workers"];

/**
 * The least bound, in seconds, of a part that may write (the holds' read files the backlog's
 * queued entries first; the CI part withdraws fixed notices): both limit their own calls, and
 * neither is cut off mid-write by a short RISA_STATUS_BOUND.
 */
const WRITER_BOUND_S: Record<string, number> = { holds: 60, "short holds": 60, CI: 60 };

/** The parts that may ask the hub: once it has failed to answer one, the rest are skipped (RISA-4361). */
export const HUB_PARTS = new Set(["asks", "requests", "holds", "short holds"]);

/** NAMES as they run: those that need nothing outside this machine, the hub's, GitHub's, then LATE. */
const runOrder = (names: string[], late: string[]) => {
  const rank = (n: string) => (late.includes(n) ? 3 : n === "CI" ? 2 : HUB_PARTS.has(n) ? 1 : 0);
  return [...names].sort((a, b) => rank(a) - rank(b));
};

/**
 * The `watchdog:` line when the installed autostart job runs another release's watchdog
 * (dispatch/autostart.ts otherRelease, RISA-1436), with the fix; "" otherwise.
 * @param [tool] the release's loops/ (default this one's)
 */
export function watchdogPart(env: NodeJS.ProcessEnv = process.env, tool?: string) {
  const r = otherRelease({ env, ...(tool ? { tool } : {}) });
  return r ? `${otherReleaseLine(r)}\n` : "";
}

const WORKERS_HEADING = "WORKERS (age, usual time, state)";

/**
 * `status --short`'s text from the parts' texts: COUNTS and the live sessions on one
 * line, then the dispatcher's first line, each stuck session, the watchdog's line, each check (a check
 * lease or a `check` command) past its slowest usual time, each `RISA:` flag line and
 * each part skipped at its bound. Pure.
 * @param input `full`: PARTS'
 *   texts (SHORT_READS' and the checks'); `short`: SHORT_PARTS', less those and the holds; `holds`: theirs, printed after the counts
 */
export function shortStatus({
  counts = "",
  full,
  short,
  holds = "",
}: {
  counts?: string;
  full: string;
  short: string;
  holds?: string;
}) {
  const lines = full.split("\n");
  const own = short.split("\n");
  const live = own.find((l) => l.startsWith("sessions live: ")) ?? "sessions live: ?";
  const at = lines.indexOf(WORKERS_HEADING);
  const end = at < 0 ? -1 : lines.indexOf("", at);
  const rows = at < 0 ? [] : lines.slice(at + 1, end < 0 ? undefined : end);
  const slow = rows
    .filter((r) => (/^lease check /.test(r) || /^command .*\bcheck\b/.test(r)) && /\bslow$/.test(r))
    .map((r) => `check over its time: ${r.replace(/ {2,}/g, "  ")}`);
  const skipped = (ls: string[]) => ls.filter((l) => /^status: .+ skipped(?: after \d+s$|: )/.test(l));
  return (
    [
      [counts, live].filter(Boolean).join(" · "),
      ...holds.split("\n").filter(Boolean),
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
 */
export const JSON_PARTS: Record<string, (env: NodeJS.ProcessEnv, pass?: () => SessionPass) => string> = {
  "json-sessions": (env, pass) =>
    JSON.stringify(sessionRows(env.RISA_SESSIONS_DIR as string, { pass: pass?.() })),
  "json-workers": (env, pass) =>
    JSON.stringify(gatherWorkerRows(env.RISA_SESSIONS_DIR as string, { env, pass: pass?.() })),
};

/**
 * `status --json`'s object from JSON_PARTS' texts in their order: the live sessions and
 * the workers, each null when its part failed or was skipped at its bound (named in
 * `skipped`). Pure.
 */
export function jsonStatus(texts: string[]) {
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
const partsOf = (name: string): Record<string, Part> | undefined =>
  [PARTS, SHORT_PARTS, JSON_PARTS, FULL_PARTS].find((p) => Object.hasOwn(p, name));

/** Whether E, or what caused it, is a failure to reach the hub. */
const isHubDown = (e: unknown): boolean => e instanceof Error && (e.name === "HubDown" || isHubDown(e.cause));

/** One part's text (partText) and whether the hub failed to answer it. */
async function readPart(
  name: string,
  env: NodeJS.ProcessEnv,
  pass?: () => SessionPass,
): Promise<{ text: string; down: boolean }> {
  try {
    return { text: (await partsOf(name)?.[name]?.(env, pass)) ?? "", down: false };
  } catch (e) {
    const down = HUB_PARTS.has(name) && isHubDown(e);
    return { text: down ? hubSkippedLine(name) : "", down };
  }
}

/**
 * One part's text, "" when it fails (no git, an unreadable store), or hubSkippedLine when the hub
 * can't be reached. PASS gives the sessions' shared read (by default each part makes its own).
 */
export const partText = async (
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  pass?: () => SessionPass,
): Promise<string> => (await readPart(name, env, pass)).text;

/** The line a part skipped at its bound prints in its place, a blank line after it. */
export const skippedLine = (name: string, secs: number) => `status: ${name} skipped after ${secs}s\n\n`;
/** The line of a part the hub failed to answer, or one left untried after that. */
const hubSkippedLine = (name: string) => `status: ${name} skipped: the hub didn't answer\n\n`;
/** The line of a part the WHOLE bound (seconds) ran out on, begun or not. */
const wholeSkippedLine = (name: string, whole: number) =>
  `status: ${name} skipped: status's ${whole}s ran out\n\n`;

/**
 * Every part, all in one child process (RISA-4457: a child each started nine Nodes per
 * status), run one after another in runOrder's order. The child says when each part starts and
 * what it printed; a part still running at BOUND seconds from its start (the first one's
 * from the child's) is killed with the child's process group (a hung ps, lsof or git under
 * it goes too) and prints skippedLine instead, and the parts after it run in a fresh child
 * (RISA-1031), as they do when a part ends its child. Once a hub part was cut off or found the
 * hub down, the other hub parts are skipped untried (RISA-4361).
 *   names: the parts to run (names of any part set), PARTS' by default
 *   started: told each part's name and its child's pid as the child starts it
 *   late: the last of NAMES, which wait for a `go` line on the file descriptor STDIN; no part's
 *   bound runs meanwhile. STDIN ended without one leaves them empty
 *   whole: the seconds all of them have together (no limit by default), the last of it kept for
 *   LATE. A part cut off at it is skipped, as are those not begun; one that may write
 *   (WRITER_BOUND_S) is left to end by itself, not killed
 * @returns the parts in NAMES' order
 */
export async function boundedParts(
  opts: {
    bound?: number;
    whole?: number;
    env?: NodeJS.ProcessEnv;
    script?: string;
    names?: string[];
    started?: (name: string, pid: number) => void;
    late?: string[];
    stdin?: number;
  } = {},
): Promise<string> {
  return (await boundedTexts(opts)).join("");
}

/**
 * The child's own lines: `{"start":name,"pid"}` as a part starts, `{"name","text"}` once it has
 * printed; `{"wait":true}` before the first of LATE, which waits for GO, and `{"gone":true}`, the end,
 * when that is false. A part's `down` says the hub failed to answer it; the hub parts after it
 * aren't tried. Run by `--parts a,b,…`, with `--late c,…`.
 */
async function runParts(
  names: string[],
  write: (line: string) => void,
  env: NodeJS.ProcessEnv = process.env,
  late: string[] = [],
  go: () => boolean = () => true,
) {
  let waited = false;
  let hubOut = false;
  // Read when the first part asks, so it is that part's time.
  let kept: SessionPass | undefined;
  const pass = () => (kept ??= sessionPass(env.RISA_SESSIONS_DIR as string));
  for (const name of names) {
    if (!waited && late.includes(name)) {
      waited = true;
      write(`${JSON.stringify({ wait: true })}\n`);
      if (!go()) return write(`${JSON.stringify({ gone: true })}\n`);
    }
    if (hubOut && HUB_PARTS.has(name)) {
      write(`${JSON.stringify({ name, text: hubSkippedLine(name), down: true })}\n`);
      continue;
    }
    write(`${JSON.stringify({ start: name, pid: process.pid })}\n`);
    const { text, down } = await readPart(name, env, pass);
    hubOut ||= down;
    write(`${JSON.stringify({ name, text, down })}\n`);
  }
}

/**
 * Writes LINE to stdout now, whole: the next part may block before the event loop turns.
 */
function writeAll(line: string) {
  let buf = Buffer.from(line);
  while (buf.length) {
    try {
      buf = buf.subarray(writeSync(1, buf));
    } catch (e) {
      // fallback: a full pipe (EAGAIN) is written again once the reader drains it; any other error ends the child
      if ((e as NodeJS.ErrnoException).code !== "EAGAIN") throw e;
    }
  }
}

/** Waits for a whole line on stdin: whether it is `go`; false when stdin ends first. */
function goLine(): boolean {
  const byte = Buffer.alloc(1);
  let line = "";
  for (;;) {
    try {
      if (!readSync(0, byte, 0, 1, null)) return false;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EAGAIN") throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); // fallback: a non-blocking stdin, nothing there yet
      continue;
    }
    if (byte[0] === 10) return line === "go";
    line += byte.toString("latin1");
  }
}

/**
 * boundedParts' texts, one per name, not joined.
 */
export async function boundedTexts({
  bound = PART_BOUND_S,
  whole = Infinity,
  env = process.env,
  script = fileURLToPath(import.meta.url),
  names = Object.keys(PARTS),
  started,
  late = [],
  stdin,
}: Parameters<typeof boundedParts>[0] = {}): Promise<string[]> {
  /** A late part has begun: the `go` is read, so a fresh child waits for none. */
  let released = !late.length;
  const texts = new Map<string, string>();
  const secondsOf = (name: string) => Math.max(bound, WRITER_BOUND_S[name] ?? 0);
  const end = Date.now() + whole * 1000;
  /** What the late parts are sure of: their own bounds, or half the whole when that is less. */
  const keptMs = late.length ? Math.min(bound * late.length, whole / 2) * 1000 : 0;
  const leftMs = (name: string) => end - (late.includes(name) ? 0 : keptMs) - Date.now();
  let hubOut = false;
  /** TODO without the parts there is no hub or no time for: each of those gets its line. */
  const worthTrying = (todo: string[]) =>
    todo.filter((n) => {
      const line =
        hubOut && HUB_PARTS.has(n) ? hubSkippedLine(n) : leftMs(n) <= 0 ? wholeSkippedLine(n, whole) : null;
      if (line !== null) texts.set(n, line);
      return line === null;
    });
  /** Runs ALL in one child; resolves once each has a text, a skipped one's included. */
  const run = (all: string[]): Promise<void> => {
    const todo = worthTrying(all);
    if (!todo.length) return Promise.resolve();
    return new Promise<void>((done) => {
      let buf = "";
      let current = todo[0];
      let over = false;
      let begun = false;
      let waiting = false;
      const waits = released ? [] : ["--late", late.join(",")];
      const child = spawn(process.execPath, [script, "--parts", todo.join(","), ...waits], {
        env,
        stdio: [released ? "ignore" : (stdin ?? "ignore"), "pipe", "ignore"],
        detached: true,
      });
      const finish = () => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        // A part that ended its child (a crash, an exit) is empty, as a failed one is, and the
        // parts after it run in a fresh child; a child that began none leaves them all empty.
        const rest = begun ? todo.slice(todo.indexOf(current) + 1) : [];
        for (const n of todo) if (!texts.has(n) && !rest.includes(n)) texts.set(n, "");
        run(rest).then(done);
      };
      /** Ends the child at the current part's own bound, or at the WHOLE's end (BYWHOLE). */
      const cut = (byWhole: boolean) => {
        if (over) return;
        over = true;
        if (byWhole && !waiting && WRITER_BOUND_S[current])
          child.unref(); // it may be writing: its next line, to no reader, ends it
        else
          try {
            if (child.pid) process.kill(-child.pid, "SIGKILL");
          } catch {
            /* gone already */
          }
        child.stdout.destroy();
        if (!waiting) {
          texts.set(
            current,
            byWhole ? wholeSkippedLine(current, whole) : skippedLine(current, secondsOf(current)),
          );
          hubOut ||= HUB_PARTS.has(current);
        }
        run(todo.filter((n) => !texts.has(n))).then(done);
      };
      /** The current part's clock: its own bound, or what is left of the whole when that is less. */
      const clock = () => {
        const own = secondsOf(current) * 1000;
        const left = leftMs(current);
        return setTimeout(cut, Math.max(0, Math.min(own, left)), left < own);
      };
      let timer = clock();
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (d: string) => {
        if (over) return;
        buf += d;
        let at;
        while ((at = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, at);
          buf = buf.slice(at + 1);
          let msg: {
            wait?: boolean;
            gone?: boolean;
            start?: string;
            pid?: number;
            name?: string;
            text?: string;
            down?: boolean;
          };
          try {
            msg = JSON.parse(line);
          } catch {
            continue; // fallback: a stray line is no frame
          }
          if (typeof msg.start === "string") {
            current = msg.start;
            begun = true;
            waiting = false;
            if (late.includes(current)) released = true;
            clearTimeout(timer);
            timer = clock();
            started?.(msg.start, Number(msg.pid));
          } else if (msg.wait) {
            clearTimeout(timer);
            waiting = true;
            if (Number.isFinite(whole)) timer = setTimeout(cut, Math.max(0, end - Date.now()), true);
          } else if (msg.gone) begun = false;
          else if (typeof msg.name === "string") {
            texts.set(msg.name, String(msg.text ?? ""));
            hubOut ||= msg.down === true;
          }
        }
      });
      child.on("error", finish);
      child.on("close", finish);
    });
  };
  await run(runOrder(names, late));
  return names.map((n) => texts.get(n) ?? "");
}

if (isMain(import.meta.url)) {
  const s = process.env.RISA_SESSIONS_DIR;
  const a = process.env.RISA_ASKS_DIR;
  if (!s || !a) {
    console.error("RISA_SESSIONS_DIR and RISA_ASKS_DIR must be set");
    process.exit(2);
  }
  const at = process.argv.indexOf("--parts");
  if (at > 0) {
    // The parts, one after another, for boundedTexts.
    const names: string[] = (process.argv[at + 1] ?? "").split(",").filter(Boolean);
    if (!names.length || !names.every((n: string) => partsOf(n))) process.exit(2);
    const last = process.argv.indexOf("--late");
    const late = last > 0 ? (process.argv[last + 1] ?? "").split(",") : [];
    await runParts(names, writeAll, process.env, late, goLine);
    process.exit(0); // a module a part loaded may hold the loop open (a connection, a timer)
  } else {
    const seconds = (value: string | undefined, usual: number) => {
      const n = Number(value);
      return Number.isFinite(n) && n > 0 ? n : usual;
    };
    const bound = seconds(process.env.RISA_STATUS_BOUND, PART_BOUND_S);
    const whole = seconds(process.env.RISA_STATUS_WHOLE, WHOLE_BOUND_S);
    const brief = process.argv.indexOf("--short");
    const into = process.argv.indexOf("--into");
    let text = "";
    if (process.argv.includes("--json")) {
      const texts = await boundedTexts({ bound, whole, names: Object.keys(JSON_PARTS) });
      text = `${JSON.stringify(jsonStatus(texts))}\n`;
    } else if (brief > 0) {
      // One child for both sets.
      const full = [...SHORT_READS, "checks"];
      const own = Object.keys(SHORT_PARTS).filter((n) => n !== "short holds" && n !== "checks");
      const texts = await boundedTexts({ bound, whole, names: [...full, ...own, "short holds"] });
      text = shortStatus({
        counts: process.argv[brief + 1] ?? "",
        full: texts.slice(0, full.length).join(""),
        short: texts.slice(full.length, -1).join(""),
        holds: texts[texts.length - 1],
      });
    } else if (into > 0) {
      const names = Object.values(INTO_FILES).flat();
      let now = { name: "", pid: 0 };
      // ls.sh exited early: its child goes too, but a part that may write ends first (its next
      // line, to no reader, ends the child).
      process.on("SIGTERM", () => {
        try {
          if (now.pid && !WRITER_BOUND_S[now.name]) process.kill(-now.pid, "SIGKILL");
        } catch {
          // fallback: the child has ended already, which is all this wants
        }
        process.exit(143);
      });
      const texts = await boundedTexts({
        bound,
        whole,
        names,
        late: TABLE_PARTS,
        stdin: 0,
        started: (name, pid) => void (now = { name, pid }),
      });
      for (const [file, parts] of Object.entries(INTO_FILES))
        writeFileSync(
          join(process.argv[into + 1] ?? "", file),
          parts.map((n) => texts[names.indexOf(n)]).join(""),
        );
    } else text = await boundedParts({ bound, whole });
    // Exit now: an orphan a killed part left can't keep status waiting.
    process.stdout.write(text, () => process.exit(0));
  }
}
