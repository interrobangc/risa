// session-processes.ts: what the process table says of sessions, read here alone: every process with its
// folder, whether one waits under a session, and a process's environment.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readlinkSync } from "node:fs";
import { parseEtime } from "../shared/processes.ts";
import type { ProcTable } from "../shared/processes.ts";

/**
 * Every process, with its parent, age, command and working directory (Linux's /proc,
 * else lsof; null when unreadable). Empty when ps fails. WANT picks, by its command, whose
 * folder is read (default: all; the others' are null): lsof's time goes with the processes
 * it is asked about (RISA-4593), and none wanted starts no lsof.
 */
export function processCwds({ want }: { want?: (command: string) => boolean } = {}): {
  pid: number;
  ppid: number;
  cwd: string | null;
  ageSeconds: number | null;
  command: string;
}[] {
  const table: Map<number, { ppid: number; ageSeconds: number | null; command: string }> = new Map();
  try {
    const out = execFileSync("ps", ["-A", "-o", "pid=", "-o", "ppid=", "-o", "etime=", "-o", "args="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 16 * 1024 * 1024,
    });
    for (const line of out.split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      if (m) table.set(Number(m[1]), { ppid: Number(m[2]), ageSeconds: parseEtime(m[3]), command: m[4] });
    }
  } catch {
    return []; // fallback: no ps: no processes seen
  }
  const cwds: Map<number, string> = new Map();
  const asked = [...table].filter(([, p]) => !want || want(p.command)).map(([pid]) => pid);
  if (!asked.length) {
    // Nobody's folder is wanted.
  } else if (existsSync("/proc/self/cwd")) {
    for (const pid of asked) {
      try {
        cwds.set(pid, readlinkSync(`/proc/${pid}/cwd`));
      } catch {
        // fallback: gone, or not ours
      }
    }
  } else {
    try {
      const out = execFileSync(
        "lsof",
        ["-a", ...(want ? ["-p", asked.join(",")] : []), "-d", "cwd", "-Fpn"],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          maxBuffer: 16 * 1024 * 1024,
        },
      );
      let pid = 0;
      for (const line of out.split("\n")) {
        if (line[0] === "p") pid = Number(line.slice(1));
        else if (line[0] === "n" && pid) cwds.set(pid, line.slice(1));
      }
    } catch (e) {
      // lsof exits 1 when it can't read some processes; what it printed still counts.
      const out = (e as any).stdout;
      if (typeof out === "string") {
        let pid = 0;
        for (const line of out.split("\n")) {
          if (line[0] === "p") pid = Number(line.slice(1));
          else if (line[0] === "n" && pid) cwds.set(pid, line.slice(1));
        }
      }
    }
  }
  return [...table].map(([pid, p]) => ({ pid, ...p, cwd: cwds.get(pid) ?? null }));
}

/** Whether a process under PID (never PID itself) runs `ask --wait ID`. */
export function waitsUnder(pid: number, table: ProcTable, id: string): boolean {
  const wanted = new RegExp(`(^|\\s)ask\\s+(.*\\s)?--wait\\s+${id}(\\s|$)`);
  const children = new Map<number, number[]>();
  for (const [p, row] of table) children.set(row.ppid, [...(children.get(row.ppid) ?? []), p]);
  const seen = new Set([pid]);
  const todo = [...(children.get(pid) ?? [])];
  while (todo.length) {
    const p = todo.pop() as number;
    if (seen.has(p)) continue;
    seen.add(p);
    if (wanted.test(table.get(p)?.args ?? "")) return true;
    todo.push(...(children.get(p) ?? []));
  }
  return false;
}

const ENV_WORD = /(?:^|\s)([A-Za-z_][A-Za-z0-9_]*)=/g;

/** The NAME=value words of a `ps eww` line, as an object. Pure. */
export function envFromPs(line: string): Record<string, string> {
  const text = (line ?? "").replace(/\n+$/, "");
  const marks: { name: string; from: number; to: number }[] = [];
  for (const m of text.matchAll(ENV_WORD)) {
    const at = m.index as number;
    marks.push({ name: m[1], from: at + m[0].length, to: at });
  }
  const env: Record<string, string> = {};
  marks.forEach((m, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].to : text.length;
    env[m.name] = text.slice(m.from, end).replace(/\s+$/, "");
  });
  return env;
}

/** The environment of /proc/<pid>/environ's NUL-separated text. Pure. */
const envFromProc = (text: string) =>
  Object.fromEntries(
    text
      .split("\0")
      .filter((w) => w.includes("="))
      .map((w) => [w.slice(0, w.indexOf("=")), w.slice(w.indexOf("=") + 1)]),
  );

/** PID's environment, or {} when it can't be read. */
export function envOf(pid: number): Record<string, string> {
  try {
    return envFromProc(readFileSync(`/proc/${pid}/environ`, "utf8"));
  } catch {
    // fallback: not Linux, or not readable: ps
  }
  try {
    const out = execFileSync("ps", ["eww", "-o", "command=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return envFromPs(out);
  } catch {
    return {}; // fallback: gone, or not ours
  }
}
