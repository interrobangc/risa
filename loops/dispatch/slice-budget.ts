// The slice budget (RISA-1279): how many slices may run on this machine at once.
// Checks, not slices, are a machine's binding cost, so the budget comes from its
// check leases: the check slots (RISA_CHECK_SLOTS, else 2, as lease.sh reads them)
// times 3, or RISA_MAX_SLICES when it is a positive whole number. The PRD cap
// (dispatch --cap) counts PRDs and stays as it is; this counts slices.
//
// A live slice is a slice worktree (.loops/<topic>-<n> on a slice branch ending
// <topic>/<n>) whose headless session (record slice-<topic>-<n>) is live and not
// ended, or that a live session's subagent works in and hasn't stopped in (its
// heartbeat, heartbeat.mjs). Every repo the machine config names counts, and the
// repo at --main (the caller's) always does. A slice worktree whose session
// record outlived its session (ended, or its process gone: a merged slice whose
// record was never ended, RISA-2378) never counts; it is named as stale, so the
// wait line can say which to end. A slice that has handed off and waits for its merge
// (RISA-2380: its final hand-off is in, slice-handoff.mjs readHandoff, and its session's
// own heartbeat is stopped, with no call or background work out but its own dev server,
// RISA-2400, or its mail wait, RISA-2577, and no wake since) is
// finished, not live: it holds no slot. One handed off and at work again (a fix after
// review) is live. A slice whose branch is merged into its topic's prd branch never holds a
// slot, whatever its session or heartbeat shows (RISA-2577, isMergedSlice: merged headless
// slices still read live, and the next slices waited for a slot until ended by hand).
//
// new.sh waits, before a new slice's worktree, while the live slices reach the
// budget (a restart takes no new slot), re-counting on each poll. RISA_LOAD_GATE=off or RISA_LEASES=off is
// off (never full), as for the load gate; a reading that fails is never full.
//
//   node slice-budget.ts [--main M]           "<full|ok|off> <count> <budget> <stale>"
//                                             (<stale>: the stale worktrees, comma-joined, or -)
//   node slice-budget.ts [--main M] --say     one line for people (status)
//   node slice-budget.ts [--main M] --json    the whole reading
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { isMain } from "../is-main.mjs";
import { heartbeatDirOf, readHeartbeats } from "../heartbeat.mjs";
import { loadMachineConfig } from "../machine.mjs";
import { isLive, parseEtime, readRecords } from "../sessions.mjs";
import { isHeadless } from "../slice-session.mjs";
import { readHandoff } from "../slice-handoff.mjs";

/** Slices per check slot. */
export const SLICES_PER_CHECK = 3;
/** The check slots when RISA_CHECK_SLOTS sets none (lease.sh's default). */
export const DEFAULT_CHECK_SLOTS = 2;

const whole = (s: string | undefined) =>
  s !== undefined && /^\s*\d+\s*$/.test(s) && Number(s) > 0 ? Number(s) : null;

/** The machine's slice budget. Pure. */
export function sliceBudget(env: Record<string, string | undefined> = {}): {
  budget: number;
  slots: number;
  from: "RISA_MAX_SLICES" | "check slots";
} {
  const slots = whole(env.RISA_CHECK_SLOTS) ?? DEFAULT_CHECK_SLOTS;
  const set = whole(env.RISA_MAX_SLICES);
  return set !== null
    ? { budget: set, slots, from: "RISA_MAX_SLICES" }
    : { budget: slots * SLICES_PER_CHECK, slots, from: "check slots" };
}

/** Whether a session's subagent is still at work: not stopped, or a call started since. */
const working = (h: { stoppedAt?: string | null; running?: Record<string, unknown> | null }) =>
  !h.stoppedAt || Object.keys(h.running ?? {}).length > 0;

type Beat = {
  session: string;
  agent?: string | null;
  worktree?: string | null;
  stoppedAt?: string | null;
  busyAt?: string | null;
  running?: Record<string, unknown> | null;
  background?: Record<string, unknown> | null;
};

/** A step of a command that only sets up: a cd, or an env assignment's export. */
const SETUP = /^(cd|export)\s/;
/**
 * The session's own dev server (`risa serve`, or `pnpm prd serve`), bare or in a job, never
 * its stop. In a job only the command right after the job's first bare `--` counts (RISA-2406).
 */
const SERVE = /^(?:risa\s+job\s+run(?:\s+(?!--(?:\s|$))\S+)*\s+--\s+)?(?:risa|pnpm\s+prd)\s+serve(?:\s|$)/;
/**
 * Where a command splits into steps, each its own command (RISA-2406): `&&`, `||`, `;`, a
 * newline, a pipe and a background `&`, never the `&` of a redirect (`2>&1`, `&>`).
 */
const STEP = /&&|\|\||\|&?|;|\n|(?<![<>])&(?!>)/;

/**
 * Whether a background entry is the session's own dev server, as the heartbeat records its
 * Bash command (RISA-2400): every step a cd or the serve, and one the serve. Pure.
 */
export function isDevServer(entry: unknown) {
  const command = (entry as { command?: unknown } | null)?.command;
  if (typeof command !== "string") return false;
  const steps = command
    .split(STEP)
    .map((s) => s.trim())
    .filter(Boolean);
  const serves = steps.filter((s) => SERVE.test(s) && !/\s--stop\b/.test(s));
  return serves.length > 0 && steps.every((s) => serves.includes(s) || SETUP.test(s));
}

/** The session's mail wait (`risa messages --wait`, or `pnpm prd messages --wait`), bare. */
const MAIL = /^(?:risa|pnpm\s+prd)\s+messages(?:\s+\S+)*\s+--wait(?:\s|$)/;

/**
 * Whether a background entry is the session's mail wait, which the headless brief keeps
 * running after the hand-off (RISA-2577): every step a set-up or the wait, and one the wait.
 * A job wait, or any other command, is work. Pure.
 */
export function isMailWait(entry: unknown) {
  const command = (entry as { command?: unknown } | null)?.command;
  if (typeof command !== "string") return false;
  const steps = command
    .split(STEP)
    .map((s) => s.trim())
    .filter(Boolean);
  const waits = steps.filter((s) => MAIL.test(s));
  return waits.length === 1 && steps.every((s) => waits.includes(s) || SETUP.test(s));
}

/**
 * Whether a session's own heartbeat is idle: its turn stopped, nothing out but its own dev
 * server (a stack slice's runs in the background, RISA-2400) or its mail wait (RISA-2577),
 * no wake since.
 */
const idle = (h: Beat) =>
  !working(h) &&
  Object.values(h.background ?? {}).every((e) => isDevServer(e) || isMailWait(e)) &&
  !(h.busyAt && Date.parse(h.busyAt) > Date.parse(h.stoppedAt as string));

/**
 * The live slices of one repo, by worktree name. Pure.
 * `slices`: the repo's slice worktrees; `records`: its session records, each with whether it
 * is live; `heartbeats`: the live sessions' heartbeat records; `handedOff`: the slices whose
 * final hand-off is in (a headless one among them whose session is idle is finished);
 * `merged`: the slices whose branch is merged into their topic's prd branch (never live).
 */
export function liveSlices({
  slices,
  records,
  heartbeats,
  handedOff = [],
  merged = [],
}: {
  slices: string[];
  records: { name: string; record: Record<string, any>; live: boolean }[];
  heartbeats: Beat[];
  handedOff?: string[];
  merged?: string[];
}): string[] {
  const byName = new Map(records.map((r) => [r.name, r]));
  const done = new Set(handedOff);
  const landed = new Set(merged);
  return slices.filter((name) => {
    if (landed.has(name)) return false;
    const rec = byName.get(`slice-${name}`);
    if (rec && isHeadless(rec.record) && rec.live && !rec.record.ended) {
      const own = heartbeats.find((h) => h.session === rec.name && !h.agent);
      return !(done.has(name) && own && idle(own));
    }
    return heartbeats.some((h) => h.agent && h.worktree === name && working(h));
  });
}

/**
 * The stale slices of one repo, by worktree name: a slice worktree with a session record that
 * outlived its session (ended or dead), and no working subagent (a finished slice isn't stale). Pure; arguments as liveSlices.
 */
export function staleSlices(args: Parameters<typeof liveSlices>[0]): string[] {
  const live = new Set(liveSlices(args));
  const byName = new Map(args.records.map((r) => [r.name, r]));
  return args.slices.filter((name) => {
    const rec = byName.get(`slice-${name}`);
    // A finished slice (handed off, its session idle and up) isn't stale: it waits for its merge.
    return !live.has(name) && rec !== undefined && !(isHeadless(rec.record) && rec.live && !rec.record.ended);
  });
}

/** The full reading. Pure. */
export function budgetState(count: number | null, env: Record<string, string | undefined> = {}) {
  const b = sliceBudget(env);
  const off = env.RISA_LOAD_GATE === "off" || env.RISA_LEASES === "off";
  const state = off ? "off" : count === null ? "unread" : count >= b.budget ? "full" : "ok";
  return { state, count, ...b };
}

/** One line for people. Pure. */
export function sayBudget(s: ReturnType<typeof budgetState>) {
  const why =
    s.from === "RISA_MAX_SLICES" ? "RISA_MAX_SLICES" : `${s.slots} check slots x ${SLICES_PER_CHECK}`;
  if (s.state === "off") return `slice budget: off (${s.budget}, ${why})`;
  if (s.count === null) return `slice budget: can't count the live slices (budget ${s.budget}, ${why})`;
  return `slice budget: ${s.count} of ${s.budget} live slices (${why})${
    s.state === "full" ? ": FULL, new slices wait" : ""
  }`;
}

/** The stale records skipped, for people, or "" with none. Pure. */
export function sayStale(stale: string[]) {
  return stale.length
    ? `skipped ${stale.length} stale slice record(s) with no live session (end them with risa rm): ${stale.join(", ")}`
    : "";
}

/** The slice branch a worktree has checked out, from its .git file, or null. */
function branchOf(dir: string) {
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(dir, ".git"), "utf8"));
    if (!m) return null;
    const gitdir = isAbsolute(m[1].trim()) ? m[1].trim() : resolve(dir, m[1].trim());
    const head = /^ref:\s*refs\/heads\/(.+)$/m.exec(readFileSync(join(gitdir, "HEAD"), "utf8"));
    return head ? head[1].trim() : null;
  } catch {
    return null;
  }
}

/** A repo's slice worktrees: .loops/<topic>-<n> on a branch ending <topic>/<n>. */
export function sliceWorktrees(loops: string) {
  const out: string[] = [];
  let entries;
  try {
    entries = readdirSync(loops, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const d of entries) {
    const m = /^(.+)-(\d+)$/.exec(d.name);
    if (!m || !d.isDirectory() || d.name.startsWith(".")) continue;
    const branch = branchOf(join(loops, d.name));
    if (branch?.endsWith(`/${m[1]}/${m[2]}`)) out.push(d.name);
  }
  return out;
}

const gitOut = (main: string, args: string[]) => {
  try {
    return execFileSync("git", ["-C", main, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
};

/**
 * Whether a slice's branch is merged into its topic's prd branch (RISA-2577): its tip is in the
 * prd branch's history but not on its first-parent line. A slice just cut, its tip the prd
 * branch's tip or an earlier first-parent commit, isn't merged; slices land by --no-ff merge,
 * so a merged tip is a merge's second parent. The prd branch is the one `.loops/<topic>`
 * checks out, else `prd/<topic>`. A failed reading is not merged (the slice may count live).
 */
export function isMergedSlice(main: string, loops: string, name: string) {
  const m = /^(.+)-(\d+)$/.exec(name);
  const branch = branchOf(join(loops, name));
  if (!m || !branch) return false;
  const prd = branchOf(join(loops, m[1])) ?? `prd/${m[1]}`;
  const tip = gitOut(main, ["rev-parse", "--verify", "-q", `refs/heads/${branch}^{commit}`]);
  const head = gitOut(main, ["rev-parse", "--verify", "-q", `refs/heads/${prd}^{commit}`]);
  if (!tip || !head || tip === head) return false;
  if (gitOut(main, ["merge-base", "--is-ancestor", tip, head]) === null) return false;
  // The prd branch's first-parent line down to the slice tip's parents: the tip is on it only
  // if the slice never left it (cut there, no commits of its own).
  const line = gitOut(main, ["rev-list", "--first-parent", head, "--not", `${tip}^@`]);
  return line !== null && !line.split("\n").includes(tip);
}

/** Every process's start time (ms), by pid, from one ps. */
function startTimes(now = Date.now()) {
  const out: Map<number, number> = new Map();
  const text = execFileSync("ps", ["-A", "-o", "pid=", "-o", "stat=", "-o", "etime="], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  for (const line of text.split("\n")) {
    const [pid, stat, etime] = line.trim().split(/\s+/);
    const secs = parseEtime(etime ?? "");
    if (pid && stat && !stat.startsWith("Z") && secs !== null) out.set(Number(pid), now - secs * 1000);
  }
  return out;
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/** The repos counted: the machine config's, and MAIN. */
export function reposOf(main: string | null, env = process.env) {
  let repos: string[] = [];
  try {
    repos = (loadMachineConfig({ env })?.repos ?? []).map((r) => r.path);
  } catch {
    /* a broken machine config: this repo alone */
  }
  return [...new Set([...(main ? [main] : []), ...repos].map(real))].filter((p) => existsSync(p));
}

/** The live slices across REPOS, each "<repo>/.loops/<name>". */
export function countLiveSlices(repos: string[], opts: { now?: number } = {}) {
  return readSlices(repos, opts).live;
}

/** The live and the stale slices across REPOS, each "<repo>/.loops/<name>". */
export function readSlices(repos: string[], { now = Date.now() }: { now?: number } = {}) {
  const procs = startTimes(now);
  const out: string[] = [];
  const stale: string[] = [];
  for (const main of repos) {
    const loops = join(main, ".loops");
    const slices = sliceWorktrees(loops);
    if (!slices.length) continue;
    const sessionsDir = join(loops, ".sessions");
    const records = readRecords(sessionsDir).map(({ name, record }) => {
      const started = record?.pid ? procs.get(Number(record.pid)) : undefined;
      return {
        name,
        record,
        live: Boolean(isLive(record, started === undefined ? null : { startedMs: started }, now)),
      };
    });
    const handedOff = slices.filter((name) => {
      const m = /^(.+)-(\d+)$/.exec(name);
      return m !== null && readHandoff(main, m[1], m[2])?.final === true;
    });
    const live: Map<number, string> = new Map();
    for (const r of records) if (r.live) live.set(Number(r.record.pid), r.name);
    const heartbeats = readHeartbeats(heartbeatDirOf(sessionsDir), (s, pid) => live.get(pid) === s);
    const merged = slices.filter((name) => isMergedSlice(main, loops, name));
    const args = { slices, records, heartbeats, handedOff, merged };
    for (const name of liveSlices(args)) out.push(join(loops, name));
    for (const name of staleSlices(args)) stale.push(join(loops, name));
  }
  return { live: out, stale };
}

/** The reading on this machine for the repo at MAIN. */
export function readSliceBudget(main: string | null, env = process.env) {
  let count = null;
  let slices: string[] = [];
  let stale: string[] = [];
  try {
    ({ live: slices, stale } = readSlices(reposOf(main, env)));
    count = slices.length;
  } catch {
    /* unread: never full */
  }
  return { ...budgetState(count, env), slices, stale };
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  let main = null;
  let mode = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--main") main = args[++i] ?? null;
    else if (args[i] === "--say" || args[i] === "--json") mode = args[i];
    else {
      console.error(`slice-budget.ts: unknown argument ${args[i]} (--main M, --say, --json)`);
      process.exit(2);
    }
  }
  if (!main) {
    try {
      main = dirname(
        execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim(),
      );
    } catch {
      main = null;
    }
  }
  const s = readSliceBudget(main);
  if (mode === "--json") console.log(JSON.stringify(s));
  else if (mode === "--say") console.log([sayBudget(s), sayStale(s.stale)].filter(Boolean).join("\n"));
  // The plain line new.sh reads: state, count, budget, the stale records, then the live
  // slices by worktree name (its repeated wait line names the slices holding the slots).
  else
    console.log(
      `${s.state} ${s.count ?? "-"} ${s.budget} ${s.stale.join(",") || "-"} ${
        s.slices.map((p) => basename(p)).join(",") || "-"
      }`,
    );
}
