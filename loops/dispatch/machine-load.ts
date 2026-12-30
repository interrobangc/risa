// What the brake on starts over the load (scheduling's loadBrake, RISA-6015) reads of this machine: the CPU's
// counters, whether memory is short, and when a session last began to work here.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { loadMachineConfig } from "../config/machine.ts";
import type { CpuMark, MachineReads } from "../scheduling/door.ts";
import { readRecords } from "../sessions/door.ts";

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

/** When the last working session of a project of this machine (its config's repos, and the one with SESSIONS) began. */
export function lastStartOf(sessions: string, env: NodeJS.ProcessEnv): number | null {
  try {
    const repos = loadMachineConfig({ env })?.repos ?? [];
    const dirs = new Set([sessions, ...repos.map((r) => join(r.path, ".loops", ".sessions"))]);
    const starts = [...dirs]
      .flatMap((dir) => readRecords(dir))
      .filter(({ record }) => WORKERS.has(String(record?.kind)))
      .map(({ record }) => Date.parse(String(record?.started)))
      .filter((at) => Number.isFinite(at));
    return Math.max(0, ...starts);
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
