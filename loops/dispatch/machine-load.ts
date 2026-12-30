// What the brake on starts over the load (scheduling's loadBrake, RISA-6015) reads of this machine: the CPU's
// counters, whether memory is short, and when a session last began to work here.
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { loadMachineConfig } from "../config/machine.ts";
import { READ_MOST_MS } from "../scheduling/door.ts";
import type { CpuMark, MachineReads } from "../scheduling/door.ts";
import { readRecords, sessionsDirOf } from "../sessions/door.ts";
import type { SessionRecord } from "../sessions/door.ts";

/** One core's counters, in ms since the boot. */
type Times = Record<"user" | "nice" | "sys" | "idle" | "irq", number>;

/** The CPU's counters now. */
function cpuNow(): Omit<CpuMark, "at"> {
  const times = (cpus() as { times: Times }[]).map((c) => c.times);
  let [idle, total] = [0, 0];
  for (const t of times) {
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total, cores: times.length };
}

/** Whether memory is short: macOS's own word for it, or under a tenth available on Linux; null when unread. */
export function memoryShort(
  platform: string = process.platform,
  read: { level: () => string; meminfo: () => string } = {
    level: () =>
      spawnSync("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"], {
        encoding: "utf8",
        timeout: 5000,
      }).stdout,
    meminfo: () => readFileSync("/proc/meminfo", "utf8"),
  },
): boolean | null {
  try {
    if (platform === "darwin") {
      const level = Number.parseInt(read.level(), 10);
      return level >= 1 ? level > 1 : null;
    }
    const text = read.meminfo();
    const kb = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+) kB$`, "m").exec(text)?.[1] ?? NaN);
    const share = kb("MemAvailable") / kb("MemTotal");
    return Number.isFinite(share) ? share < 0.1 : null;
  } catch (e) {
    console.error(
      `machine-load: memory can't be read, so no start goes over the load: ${(e as Error).message}`,
    );
    return null;
  }
}

/** The kinds of session that do a topic's work. */
const WORKERS = new Set(["prd", "plan", "hotfix"]);

/**
 * When the session of the record in FILE began (epoch ms; 0: never), or null while one may be coming up: its
 * record is written, and its account chosen, before its launch, which gives it its start. One still without after
 * READ_MOST_MS never came up.
 */
function startOf(record: SessionRecord, file: string, now: number): number | null {
  const at = (value: unknown) => Date.parse(String(value)) || 0;
  const started = at(record.started);
  const opened = at(record.accountAt);
  // A start is known to the second.
  if (started && opened < started + 1000) return started;
  return now - (opened || statSync(file).mtimeMs) < READ_MOST_MS ? null : started;
}

/**
 * When the last working session of a project of this machine (its config's repos, and the one with SESSIONS)
 * began; null when that can't be told: a record can't be read, or a session is coming up.
 */
export function lastStartOf(sessions: string, env: NodeJS.ProcessEnv, now = Date.now()): number | null {
  try {
    const repos = loadMachineConfig({ env })?.repos ?? [];
    const starts = [...new Set([sessions, ...repos.map((r) => sessionsDirOf(r.path))])].flatMap((dir) =>
      readRecords(dir, undefined, { strict: true })
        .filter(({ record }) => WORKERS.has(String(record?.kind)))
        .map(({ name, record }) => startOf(record, join(dir, `${name}.json`), now)),
    );
    return starts.includes(null) ? null : Math.max(0, ...(starts as number[]));
  } catch (e) {
    console.error(`machine-load: the machine's sessions can't be read: ${(e as Error).message}`);
    return null;
  }
}

/** This machine, with the sessions of the project whose records are in SESSIONS. */
export const machineHere = (sessions: string, env: NodeJS.ProcessEnv): MachineReads => ({
  cpu: cpuNow,
  memory: memoryShort,
  lastStart: () => lastStartOf(sessions, env),
});
