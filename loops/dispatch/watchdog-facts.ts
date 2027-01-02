// What the watchdog's decision reads (watchdog-rules.ts WatchdogFacts), read-only: the last boot, the clock,
// the dispatcher's lock, state and marks (marks.ts), the session records and the usage reading.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { asksDirOf } from "../attention/door.ts";
import { loadConfig } from "../config/config.ts";
import { sessionsDirFor } from "../sessions/door.ts";
import type { SessionRecord } from "../sessions/door.ts";
import { usageFolder } from "../usage/door.ts";
import { staleLimitS, tickAgeS } from "./dispatch-tick.ts";
import type { DispatchState } from "./state.ts";
import { readDrain } from "../scheduling/door.ts";
import {
  readDispatchLock,
  readDownRecord,
  readIntent,
  readMark,
  readRecoverLock,
  readStayDown,
  readWatchdogState,
} from "./marks.ts";
import { limitedOf } from "./watchdog-rules.ts";
import type { WatchdogFacts, WatchdogState } from "./watchdog-rules.ts";

/** The watchdog's word on a file it can't read. */
export const unreadable = (file: string, why: string) =>
  console.log(`watchdog.ts: couldn't read ${file}: ${why}`);

/** Where the boot time is read (a test's stand-ins): the platform, Linux's /proc/stat and the Mac's `sysctl`. */
export type BootSource = { platform: string; stat: () => string; sysctl: () => string };

const bootHere: BootSource = {
  platform: process.platform,
  stat: () => readFileSync("/proc/stat", "utf8"),
  sysctl: () =>
    execFileSync("sysctl", ["-n", "kern.boottime"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }),
};

/**
 * The last boot, in ms: RISA_BOOT_TIME (epoch seconds), else on Linux /proc/stat's `btime`, on a Mac
 * `sysctl kern.boottime`; null if unknown, said in one line.
 */
export function bootTime(env = process.env, source: Partial<BootSource> = {}) {
  if (env.RISA_BOOT_TIME) {
    const n = Number(env.RISA_BOOT_TIME);
    return Number.isFinite(n) && n > 0 ? n * 1000 : null;
  }
  const { platform, stat, sysctl } = { ...bootHere, ...source };
  try {
    const m = platform === "linux" ? /^btime\s+(\d+)\s*$/m.exec(stat()) : /sec\s*=\s*(\d+)/.exec(sysctl());
    if (!m) throw new Error(platform === "linux" ? "no btime line in /proc/stat" : "sysctl gave no seconds");
    return Number(m[1]) * 1000;
  } catch (e) {
    // fallback: unknown, so a project taken down before a restart stays down; other systems have no reader by design
    if (platform === "darwin" || platform === "linux")
      console.log(`watchdog.ts: couldn't read the boot time: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** Now, in ms: RISA_CLOCK_FILE's epoch second, else the clock. */
export function nowOf(env = process.env) {
  if (env.RISA_CLOCK_FILE)
    try {
      const n = Number(readFileSync(env.RISA_CLOCK_FILE, "utf8").trim());
      if (Number.isFinite(n)) return n * 1000;
    } catch {
      // fallback: the tests' clock file isn't readable: the real clock
    }
  return Date.now();
}

/** Paths in the main checkout's .loops. */
export function pathsOf(main: string, env = process.env) {
  const loops = join(main, ".loops");
  return {
    loops,
    dispatchState: join(loops, ".dispatch.json"),
    sessions: sessionsDirFor(main, env),
    usage: env.RISA_USAGE_DIR || usageFolder(main),
    asks: asksDirOf(main, env),
  };
}

/** Gather the facts. Read-only. ONSTATE is handed the dispatcher's state they were read from. */
export async function collect(
  main: string,
  env: NodeJS.ProcessEnv = process.env,
  onState: (state: DispatchState | null) => void = () => {},
): Promise<WatchdogFacts> {
  const p = pathsOf(main, env);
  const { readRecords, recordLive } = await import("../sessions/door.ts");
  // A config that doesn't load ends the run here with its one line: the decision's words name the command.
  loadConfig();
  const lock = readDispatchLock(main);
  const ds = readMark(p.dispatchState, unreadable);
  onState(ds);
  const stayDown = readStayDown(main, unreadable);
  const down = readDownRecord(main);
  const intent = readIntent(main);
  // After the reads: a restart that began during them is no later than now.
  const now = nowOf(env);
  return {
    now,
    bootAt: bootTime(env),
    stayDown,
    downRecord: down.record ?? (down.error ? {} : null),
    dispatcher: {
      ...lock,
      paused: ds?.paused ?? null,
      tickAge: tickAgeS(ds, now, lock.pid),
      staleS: staleLimitS(env),
    },
    intent: intent !== null,
    intentWhy: intent?.why ?? null,
    ...(intent?.by === "--restart" ? { restartAt: intent.at } : {}),
    recover: readRecoverLock(main),
    sessions: readRecords(p.sessions).map(({ name, record }: { name: string; record: SessionRecord }) => ({
      name,
      kind: record.kind,
      managed: record.managed === true,
      started: record.started,
      ended: record.ended,
      live: recordLive(record),
    })),
    usage: limitedOf(readDrain(p.usage, { now, env })),
    state: readWatchdogState<WatchdogState>(main, unreadable) ?? {},
  };
}
