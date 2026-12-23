// One reading of the watch (RISA-5043): what is known of a topic's slices is gathered, decided on
// (watch-decision.ts) and kept (watch-state.ts). What other areas know of the workers, the jobs and the
// usual times is handed in (WatchSources), each called where it is read.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { asksIn, awaitingAsks, awaitsAnswer, getAsk } from "../attention/door.ts";
import { planFileIn, statusRows } from "../planning/door.ts";
import { rotatingNow, sessionFacts } from "../sessions/door.ts";
import { readIdle, readProcesses } from "./idle-command.ts";
import type { IdleReading } from "./idle-command.ts";
import { sayUnread } from "./slice-merged.ts";
import { decide, hasAction } from "./watch-decision.ts";
import type { DecideInput } from "./watch-decision.ts";
import { escapeRe, leftRunning, watchFacts } from "./watch-facts.ts";
import type { WatchJob, WorkerFacts } from "./watch-facts.ts";
import { readSlices } from "./watch-git.ts";
import { readUnreadMail, sayLeftOut } from "./watch-mail.ts";
import { ago, iso, readingClock, settingsFrom } from "./watch-settings.ts";
import { nextState, readMarks, readState, watchDirOf, writeState } from "./watch-state.ts";

type Recorded = {
  name: string;
  pid?: number;
  started?: string;
  live: boolean;
  rotating: boolean;
  record: Record<string, any>;
};

/** What the watch is handed of other areas (loops/commands/watch-sources.ts). */
export type WatchSources = {
  /** The workers of the worktrees ONLY picks, git's progress read for those PROGRESS does. */
  workers: (ask: {
    loops: string;
    sessionsDir: string;
    env: NodeJS.ProcessEnv;
    live: (session: string, pid: number) => boolean;
    records: Recorded[];
    now: number;
    only: (name: string) => boolean;
    progress: (name: string) => boolean;
  }) => WorkerFacts[];
  /** The jobs of the checkout MAIN, each one's state read: one whose runner is gone reads lost. */
  liveJobs: (where: { env: NodeJS.ProcessEnv; main: string }) => WatchJob[];
  /** How long a slice usually takes, from the logs in LOOPS. */
  usual: (where: { env: NodeJS.ProcessEnv; loops: string }) => DecideInput["usual"];
};

export type WatchAsk = {
  topic: string;
  env: NodeJS.ProcessEnv;
  sources: WatchSources;
  now?: number;
  raise?: boolean;
};

/** macOS's last wake (sysctl kern.waketime), or null; RISA_WATCH_WAKE=off (tests): none. */
function wakeTime(env: NodeJS.ProcessEnv) {
  if (env.RISA_WATCH_WAKE === "off") return null;
  try {
    const out = execFileSync("sysctl", ["-n", "kern.waketime"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const sec = Number(/sec = (\d+)/.exec(out)?.[1]);
    return sec > 0 ? sec * 1000 : null;
  } catch {
    // fallback: no kern.waketime (not macOS): no wake time
    return null;
  }
}

/** READ's answer; NONE when what it reads isn't there, or can't be read, which says so naming WHAT. */
function orNone<T>(what: string, none: T, read: () => T): T {
  try {
    return read();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`watch: reading ${what}: ${(e as Error).message}`);
    return none;
  }
}

/** The sessions recorded in SESSIONSDIR, each with whether it is live and rotating, its record for those who take one whole. */
function sessionsIn(sessionsDir: string, now: number): Recorded[] {
  const facts = sessionFacts(sessionsDir, { now });
  return facts.seats.map(({ name, pid, started, live }) => {
    const record = facts.recordOf(name) as Record<string, any>;
    return { name, pid, started, live, record, rotating: rotatingNow(sessionsDir, name, record, now) };
  });
}

/** What each slice left running as its turn ended (RISA-4641), by number: one ps, only with such a slice. */
function readLeftRunning(
  slices: { n: string; name: string }[],
  facts: WorkerFacts[],
  prev: Record<string, IdleReading> | undefined,
  { clockFrom, now }: { clockFrom: number | null; now: number },
) {
  const idle: Record<string, IdleReading> = {};
  let table: ReturnType<typeof readProcesses> | null = null;
  for (const s of slices) {
    const f = facts.find((x) => x.name === s.name);
    const left = f ? leftRunning(f) : null;
    if (!left) continue;
    const kept = readIdle({
      roots: left.pids,
      table: (table ??= readProcesses()),
      prev: prev?.[s.n] ?? null,
      from: Math.max(left.endedAt, clockFrom ?? 0),
      now,
    });
    if (kept) idle[s.n] = kept;
  }
  return idle;
}

/** One reading: gather, decide, write the state. Never throws on a failed write. */
export function reading({ topic, env, sources, now = Date.now(), raise = false }: WatchAsk) {
  const settings = settingsFrom(env);
  const sessionsDir = env.RISA_SESSIONS_DIR ?? "";
  const loops = dirname(sessionsDir);
  const main = dirname(loops);
  const watchDir = watchDirOf(loops, env);
  const asksDir = asksIn(loops, env);
  const records = sessionsIn(sessionsDir, now);
  const live = new Map(records.filter((r) => r.live).map((r) => [r.pid, r.name]));
  const ownSlice = new RegExp(`^${escapeRe(topic)}-\\d+$`);
  const facts = sources.workers({
    loops,
    sessionsDir,
    env,
    live: (session, pid) => live.get(pid) === session,
    records,
    now,
    // Its own topic's worktrees alone, the orchestrator's with no git (RISA-3417): watchFacts
    // reads no other, and only the orchestrator's heartbeats from its own.
    only: (name) => name === topic || ownSlice.test(name),
    progress: (name) => name !== topic,
  });
  const plan = orNone<Record<string, string>>("the plan's status", {}, () => {
    const text = readFileSync(planFileIn(join(loops, topic), topic, "plan", env), "utf8");
    return Object.fromEntries((statusRows(text) ?? []).map((r) => [r.n, r.state]));
  });
  const asks = orNone<any[]>("the asks", [], () => awaitingAsks(asksDir).filter((a) => a.topic === topic));
  const { slices, unread, ...read } = readSlices(facts, topic, { main, plan, now });
  const mail = readUnreadMail(slices, records, { main, env, now });
  const jobs = orNone<WatchJob[]>("the jobs", [], () => sources.liveJobs({ env, main }));
  const prev = readState(watchDir, topic);
  const { clockFrom, gapSeconds } = readingClock(prev, now, settings.sleepGapSec, wakeTime(env));
  const idle = readLeftRunning(slices, facts, prev?.idle, { clockFrom, now });
  const d = decide({
    now,
    ...watchFacts({ topic, facts, plan, asks, jobs, idle, unread: mail.unread, ...read }),
    marks: readMarks(watchDir, topic),
    usual: sources.usual({ env, loops }),
    settings,
    clockFrom,
    askOpen: (id) => {
      try {
        const a = getAsk(asksDir, id);
        return a ? awaitsAnswer(a) : false;
      } catch (e) {
        console.error(`watch: reading ask ${id}: ${(e as Error).message}`);
        return true;
      }
    },
    raised: Array.isArray(prev?.findings) ? prev.findings : [],
    handoffsRaised: prev?.handoffs ?? {},
    handoffsUnread: prev?.handoffsUnread ?? {},
  });
  writeState(watchDir, topic, nextState(prev, d, now, clockFrom, { raise: raise && hasAction(d), idle }));
  // The lines of the hand-off writers late or still at work: none, no key.
  const writers = slices.flatMap(({ n, name }) =>
    read.writers[n] ? [`${name}: its hand-off: ${read.writers[n].said}`] : [],
  );
  return {
    topic,
    at: iso(now),
    clockFrom: clockFrom === null ? null : iso(clockFrom),
    gapSeconds,
    ...(writers.length ? { writers } : {}),
    unread,
    mailLeftOut: mail.leftOut,
    ...d,
  };
}

/**
 * The first reading with something to act on, raised, or null after TIMEOUT seconds with none. A
 * hand-off raised and unread counts, raised before this wait started or since (RISA-3316).
 */
export async function nextReading({
  timeout,
  ...ask
}: Omit<WatchAsk, "now" | "raise"> & { timeout: number }) {
  const deadline = Date.now() + timeout * 1000;
  for (;;) {
    const r = reading({ ...ask, raise: true });
    if (hasAction(r, true)) return r;
    const left = deadline - Date.now();
    if (left <= 0) return null;
    await new Promise((res) => setTimeout(res, Math.min(left, settingsFrom(ask.env).pollSec * 1000)));
  }
}

/** The reading as text. */
export function formatReading(r: ReturnType<typeof reading>) {
  const lines = [`WATCH ${r.topic} (state, action, why)`];
  if (r.gapSeconds !== null) lines.push(`clocks reset: ${ago(r.gapSeconds * 1000)} since the last reading`);
  if (!r.workers.length) lines.push("no slice worktree");
  const w = Math.max(...r.workers.map((x) => x.name.length), 4);
  for (const x of r.workers)
    lines.push(`${x.name.padEnd(w)}  ${x.state.padEnd(11)}  ${x.action.padEnd(7)}  ${x.reason}`.trimEnd());
  if (r.orchestrator) lines.push(`orchestrator: ${r.orchestrator.state}`);
  if (r.finding) lines.push(`finding${r.finding.raised ? " (raised)" : ""}: ${r.finding.text}`);
  lines.push(...(r.writers ?? []));
  if (r.unread?.length) lines.push(sayUnread(r.unread));
  if (r.mailLeftOut?.length) lines.push(sayLeftOut(r.mailLeftOut));
  return `${lines.join("\n")}\n`;
}
