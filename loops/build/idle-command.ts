// idle-command.ts: whether the background commands a slice left running when its turn ended are
// at work (RISA-4641). One sat 55 minutes on stdin with 0.32 s of processor time while the watch
// read its slice ok. The reading is check-run.sh's at_work over the whole process tree: each
// process's processor time now against a kept baseline, which moves on only when the tree worked.
//
// At work: a new process other than a `sleep` since the baseline (ps shows no time of a child
// that has ended, so a script of short commands shows only as new ones), or WORK_SHARE of a core
// over the stretch. A known wait anywhere in the tree (isKnownWait) is never idle.
//
// Pure: isKnownWait, readIdle. readProcesses runs one ps.
import { execFileSync } from "node:child_process";

export type Processes = Map<number, { ppid: number; seconds: number; command: string }>;
/** A baseline, kept in the watch's state.json: when, and each process's seconds then, by pid. */
export type IdleReading = { at: string; cpu: Record<string, number> };

/** Processor time per second of stretch under which a tree is idle: a hundredth of a core. */
const WORK_SHARE = 0.01;

const NODE = String.raw`^\S*node(?:\s+-\S+)*\s+\S*/`;
const SHELL = String.raw`^(?:\S*/)?(?:ba|z)?sh(?:\s+-\S+)*\s+\S*/loops/`;
/** The processes that only wait, by command line from its start: never words quoted in a longer one. */
const WAITS = [
  // A job's wait, and a declared wait's poller.
  new RegExp(`${NODE}loops/(?:(?:dispatch|jobs)/)?job\\.(?:ts|mjs)\\s+wait\\b`),
  new RegExp(`${NODE}loops/commands/job-front\\.ts\\s+wait\\b`),
  new RegExp(`${NODE}loops/jobs/job\\.ts\\s+poll\\b`),
  // messages --wait, ask --wait, asks --watch, watch --wait, tend --watch.
  new RegExp(
    `${NODE}loops/(?:asks/|sessions/)?(?:message|ask|watch|tend)\\.(?:ts|mjs)\\s(?:.*\\s)?--(?:wait|watch)\\b`,
  ),
  // watch --wait since the command is a front (RISA-5043).
  new RegExp(`${NODE}loops/commands/watch-front\\.ts\\s(?:.*\\s)?--wait\\b`),
  // ask --wait and asks --watch since the command is a front.
  new RegExp(`${NODE}loops/commands/ask-front\\.ts\\s(?:.*\\s)?--(?:wait|watch)\\b`),
  // messages --wait since the command is a front (RISA-4995).
  new RegExp(`${NODE}loops/commands/message-front\\.ts\\s(?:.*\\s)?--wait\\b`),
  // The one wait (its children are waits too).
  new RegExp(`${NODE}loops/sessions/wait-any\\.ts\\b`),
  // CI, and a landing or review, which wait on it.
  new RegExp(`${NODE}ci/ci\\.mjs\\b`),
  new RegExp(`${SHELL}landing/(?:land|pr|review)\\.sh\\b`),
  /^(?:\S*\/)?gh\s+(?:run\s+watch|pr\s+checks\s(?:.*\s)?--watch)\b/,
  // A lease's wait, and a check: it waits for the load and stops itself when silent (check-run.sh).
  new RegExp(`${SHELL}lease\\.sh\\s+wait\\b`),
  new RegExp(`${SHELL}check-run\\.sh\\b`),
];

/** Whether a process's command line is a known wait's. */
export const isKnownWait = (command: string): boolean => WAITS.some((re) => re.test(command.trimStart()));

/** ROOTS and every process under them, those in TABLE. */
function treeOf(roots: number[], table: Processes): number[] {
  const children = new Map<number, number[]>();
  for (const [pid, p] of table) children.set(p.ppid, [...(children.get(p.ppid) ?? []), pid]);
  const seen = new Set<number>();
  const todo = roots.filter((pid) => table.has(pid));
  for (let pid = todo.pop(); pid !== undefined; pid = todo.pop()) {
    if (seen.has(pid)) continue;
    seen.add(pid);
    todo.push(...(children.get(pid) ?? []));
  }
  return [...seen];
}

/**
 * The baseline to keep for the commands at ROOTS: PREV while they have been idle since it, else
 * one taken now; null for a known wait or with none running. FROM (ms): when the turn ended or
 * the clocks were reset; a baseline before it doesn't count. They are idle since its `at`.
 */
export function readIdle({
  roots,
  table,
  prev,
  from,
  now,
}: {
  roots: number[];
  table: Processes;
  prev: IdleReading | null;
  from: number;
  now: number;
}): IdleReading | null {
  const tree = treeOf(roots, table).map((pid) => ({ pid, seconds: 0, command: "", ...table.get(pid) }));
  if (!tree.length || tree.some((p) => isKnownWait(p.command))) return null;
  const fresh = {
    at: new Date(now).toISOString(),
    cpu: Object.fromEntries(tree.map((p) => [p.pid, p.seconds])),
  };
  const since = Date.parse(prev?.at ?? "");
  if (!prev?.cpu || !(since >= from && since <= now)) return fresh;
  let spent = 0;
  for (const p of tree) {
    const before = prev.cpu[p.pid];
    if (before === undefined && !/^(?:\S*\/)?sleep\s/.test(p.command)) return fresh;
    spent += Math.max(0, p.seconds - (before ?? 0));
  }
  return spent > 0 && spent >= ((now - since) / 1000) * WORK_SHARE ? fresh : prev;
}

/** ps's processor time (`[[dd-]hh:]mm:ss[.cc]`) in seconds. */
export const parseCpuTime = (time: string): number =>
  time
    .split(/[-:]/)
    .reverse()
    .reduce((sum, part, i) => sum + Number(part) * ([1, 60, 3600, 86_400][i] ?? 0), 0);

/** Every process with its parent, processor time and command line; empty when ps fails, said on stderr. */
export function readProcesses(): Processes {
  const table: Processes = new Map();
  try {
    const out = execFileSync("ps", ["-A", "-o", "pid=", "-o", "ppid=", "-o", "time=", "-o", "args="], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 16 * 1024 * 1024,
    });
    for (const line of out.split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      if (m) table.set(Number(m[1]), { ppid: Number(m[2]), seconds: parseCpuTime(m[3]), command: m[4] });
    }
  } catch (e) {
    console.error(`watch: reading the processes: ${(e as Error).message}`);
  }
  return table;
}
