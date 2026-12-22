// A side session (an agent job's, agent-job.ts) from outside: whether it runs, and its stop at
// whatever stage it is.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { mainCheckout } from "../shared/checkout.ts";
import { sessionOf } from "./agent-job-result.ts";
import type { AgentJob } from "./agent-job-result.ts";
import { pendingPid, processOf, processTable, readRecord, recordLive, wrapperName } from "./sessions.ts";

type Env = Record<string, string | undefined>;

// A side session's stop, step by step; all of it (about 9 s) fits inside `risa job stop`'s
// grace (`jobs.killGraceSeconds`, 10 s), so `run` is never killed halfway.
/** How long a TERMed opener has to exit (its trap revokes an unrun launcher). */
export const OPENER_EXIT_MS = 2000;
/** From the TERM to a starting wrapper (and all under it) to the KILL. */
export const TERM_TO_KILL_MS = 2000;
/** How long a stopped wrapper's record may take to show (it is then ended too). */
export const LATE_RECORD_MS = 3000;
/** end-session.sh's own wait (RISA_END_WAIT, seconds) inside a stop. */
export const STOP_END_WAIT = "2";
/**
 * end-session.sh's wait once a side session's result is in (a clean end, no stop's grace
 * to fit): Claude Code archives a Remote Control session as it exits, taking up to about
 * 10 s, and a KILL before then leaves it unarchived (RISA-2531).
 */
export const CLEAN_END_WAIT = "15";
/** The session records' folder for a job in CWD. */
export function sessionsDirOf(env: Env, cwd: string) {
  if (env.RISA_SESSIONS_DIR) return env.RISA_SESSIONS_DIR;
  const main = mainCheckout(cwd);
  return join(main ?? cwd, ".loops", ".sessions");
}

/**
 * Whether job ID's side session still runs, whatever its job reads: its record live, or unknown
 * (RISA-3880). A record with no start time reads on its pid alone. CWD: any checkout of its repo.
 */
export function sideRuns(id: string, env: Env, cwd: string): boolean {
  return recordLive(readRecord(sessionsDirOf(env, cwd), sessionOf(id)), { startless: true });
}

/** Whom a stop is for. */
type Side = Pick<AgentJob, "session" | "cwd">;

/**
 * `end-session.sh <session>` for an agent record (a headless one's through headless.ts
 * stop); returns its last line.
 */
function stopSession(record: Side, env: Env) {
  const cwd = record.cwd && existsSync(record.cwd) ? record.cwd : process.cwd();
  const r = spawnSync("bash", [join(import.meta.dirname, "end-session.sh"), record.session], {
    cwd,
    env: { ...env, RISA_SESSIONS_DIR: sessionsDirOf(env, cwd) },
    encoding: "utf8",
  });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n").pop() ?? "";
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Polls OK every 100 ms for up to MS; whether it came true. */
export function waitFor(ok: () => boolean, ms: number) {
  for (const until = Date.now() + ms; ; sleep(100)) {
    if (ok()) return true;
    if (Date.now() >= until) return false;
  }
}

/** Signals PID with SIG, ignoring a gone process. */
export const signal = (pid: number, sig: NodeJS.Signals) => {
  try {
    process.kill(pid, sig);
  } catch {
    // fallback: it is gone already
  }
};

/**
 * Whether ps ARGS run NAME's launcher (`bash <sessions>/<name>.<n>.launch`, its pid the
 * `.ran` file's) or, past its exec, `env … session.sh <name>`. Pure.
 */
export function runsLauncher(args: string, name: string) {
  const words = (args ?? "").trim().split(/\s+/);
  const base = (words[1] ?? "").split("/").pop() ?? "";
  if (base.startsWith(`${name}.`) && base.endsWith(".launch")) return true;
  return (
    words[0]?.split("/").pop() === "env" &&
    words.some((w, i) => w.endsWith("/session.sh") && words[i + 1] === name)
  );
}

/** The pid in NAME's newest `.ran` file in DIR (the launcher's stamp), or null. */
function newestRanPid(dir: string, name: string) {
  let files;
  try {
    files = readdirSync(dir).filter((f: string) => f.startsWith(`${name}.`) && f.endsWith(".ran"));
  } catch {
    // fallback: no sessions folder yet, so no launcher ran
    return null;
  }
  const newest = files
    .map((f: string) => ({ f, at: statSync(join(dir, f), { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a: { at: number }, b: { at: number }) => b.at - a.at)[0];
  if (!newest) return null;
  try {
    const pid = Number(readFileSync(join(dir, newest.f), "utf8").split("\n")[0].trim());
    return Number.isInteger(pid) && pid > 1 ? pid : null;
  } catch {
    // fallback: the stamp went since the listing
    return null;
  }
}

/**
 * Stops a side session whatever its stage (RISA-2178); returns a line per thing stopped
 * or left. A live record: `stopSession` (end-session.sh, RISA_END_WAIT the given endWait: STOP_END_WAIT,
 * or CLEAN_END_WAIT for a session whose result is in). A record no longer live: nothing,
 * its wrapper records the end (RISA-2256). No record, a
 * start claim held by a live wrapper: the wrapper, only when its pid
 * runs `session.sh <name>`, else it is left alone; neither: the newest launcher stamp's pid
 * (`.ran`), only while it runs the launcher or `session.sh <name>`. A wrapper or launcher
 * so found gets TERM with every process under it, KILL after TERM_TO_KILL_MS, and then a
 * live record that showed meanwhile (within LATE_RECORD_MS) is ended too.
 */
export function stopSide(record: Side, env: Env, endWait: string = STOP_END_WAIT): string[] {
  const name = record?.session;
  if (!name) return [];
  const cwd = record.cwd && existsSync(record.cwd) ? record.cwd : process.cwd();
  const dir = sessionsDirOf(env, cwd);
  const liveRecord = () => {
    try {
      const s = readRecord(dir, name);
      return Boolean(s && recordLive(s));
    } catch {
      // fallback: it can't be read, so there is nothing to end by it
      return false;
    }
  };
  const end = () => stopSession(record, { ...env, RISA_END_WAIT: endWait }) || `ended ${name}`;
  const written = readRecord(dir, name);
  if (written && recordLive(written)) return [end()];
  // A record written but no longer live: its claude has exited and its wrapper is recording
  // the end (session.sh); a stop of that wrapper would cut the write, and the record would
  // never read ended (RISA-2256: `risa job stop`'s second stopSide, after the runner's).
  if (written) return [];
  /** TERM PID and all under it, KILL what is left, then end a record that showed. */
  const stopTree = (pid: number, what: string) => {
    const table = processTable();
    const tree = [pid];
    for (let i = 0; i < tree.length; i++)
      for (const [p, row] of table) if (row.ppid === tree[i] && !tree.includes(p)) tree.push(p);
    for (const p of tree) signal(p, "SIGTERM");
    const lines = [
      `stopped ${name}'s ${what} (pid ${pid}, ${tree.length} process${tree.length > 1 ? "es" : ""})`,
    ];
    if (!waitFor(() => tree.every((p) => !processOf(p)), TERM_TO_KILL_MS))
      for (const p of tree) if (processOf(p)) signal(p, "SIGKILL");
    waitFor(() => liveRecord() || !processOf(pid), LATE_RECORD_MS);
    if (liveRecord()) lines.push(end());
    return lines;
  };
  const claimPid = pendingPid(dir, name);
  if (claimPid) {
    const args = processTable().get(claimPid)?.args ?? "";
    if (wrapperName(args) === name) return stopTree(claimPid, "starting wrapper");
    return [
      `left ${name}'s start claim alone: its pid ${claimPid} runs ${args.slice(0, 80) || "nothing known"}`,
    ];
  }
  const ran = newestRanPid(dir, name);
  if (ran && processOf(ran)) {
    const args = processTable().get(ran)?.args ?? "";
    if (wrapperName(args) === name || runsLauncher(args, name)) return stopTree(ran, "launcher");
  }
  return [];
}
