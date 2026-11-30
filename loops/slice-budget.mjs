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
// repo at --main (the caller's) always does.
//
// new.sh waits, before a new slice's worktree, while the live slices reach the
// budget (a restart takes no new slot). RISA_LOAD_GATE=off or RISA_LEASES=off is
// off (never full), as for the load gate; a reading that fails is never full.
//
//   node slice-budget.mjs [--main M]          "<full|ok|off> <count> <budget>"
//   node slice-budget.mjs [--main M] --say    one line for people (status)
//   node slice-budget.mjs [--main M] --json   the whole reading
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { isMain } from "./is-main.mjs";
import { heartbeatDirOf, readHeartbeats } from "./heartbeat.mjs";
import { loadMachineConfig } from "./machine.mjs";
import { isLive, parseEtime, readRecords } from "./sessions.mjs";
import { isHeadless } from "./slice-session.mjs";

/** Slices per check slot. */
export const SLICES_PER_CHECK = 3;
/** The check slots when RISA_CHECK_SLOTS sets none (lease.sh's default). */
export const DEFAULT_CHECK_SLOTS = 2;

const whole = (/** @type {string | undefined} */ s) =>
  s !== undefined && /^\s*\d+\s*$/.test(s) && Number(s) > 0 ? Number(s) : null;

/**
 * The machine's slice budget. Pure.
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ budget: number, slots: number, from: "RISA_MAX_SLICES" | "check slots" }}
 */
export function sliceBudget(env = {}) {
  const slots = whole(env.RISA_CHECK_SLOTS) ?? DEFAULT_CHECK_SLOTS;
  const set = whole(env.RISA_MAX_SLICES);
  return set !== null
    ? { budget: set, slots, from: "RISA_MAX_SLICES" }
    : { budget: slots * SLICES_PER_CHECK, slots, from: "check slots" };
}

/**
 * Whether a session's subagent is still at work: not stopped, or a call started since.
 * @param {{ stoppedAt?: string | null, running?: Record<string, unknown> | null }} h
 */
const working = (h) => !h.stoppedAt || Object.keys(h.running ?? {}).length > 0;

/**
 * The live slices of one repo, by worktree name. Pure.
 * @param {{
 *   slices: string[],
 *   records: { name: string, record: Record<string, any>, live: boolean }[],
 *   heartbeats: { session: string, agent?: string | null, worktree?: string | null,
 *     stoppedAt?: string | null, running?: Record<string, unknown> | null }[],
 * }} gathered `slices`: the repo's slice worktrees; `records`: its session records,
 *   each with whether it is live; `heartbeats`: the live sessions' heartbeat records
 * @returns {string[]}
 */
export function liveSlices({ slices, records, heartbeats }) {
  const byName = new Map(records.map((r) => [r.name, r]));
  return slices.filter((name) => {
    const rec = byName.get(`slice-${name}`);
    if (rec && isHeadless(rec.record) && rec.live && !rec.record.ended) return true;
    return heartbeats.some((h) => h.agent && h.worktree === name && working(h));
  });
}

/** The full reading. Pure. */
export function budgetState(
  /** @type {number | null} */ count,
  /** @type {Record<string, string | undefined>} */ env = {},
) {
  const b = sliceBudget(env);
  const off = env.RISA_LOAD_GATE === "off" || env.RISA_LEASES === "off";
  const state = off ? "off" : count === null ? "unread" : count >= b.budget ? "full" : "ok";
  return { state, count, ...b };
}

/** One line for people. Pure. @param {ReturnType<typeof budgetState>} s */
export function sayBudget(s) {
  const why =
    s.from === "RISA_MAX_SLICES" ? "RISA_MAX_SLICES" : `${s.slots} check slots x ${SLICES_PER_CHECK}`;
  if (s.state === "off") return `slice budget: off (${s.budget}, ${why})`;
  if (s.count === null) return `slice budget: can't count the live slices (budget ${s.budget}, ${why})`;
  return `slice budget: ${s.count} of ${s.budget} live slices (${why})${
    s.state === "full" ? ": FULL, new slices wait" : ""
  }`;
}

/** The slice branch a worktree has checked out, from its .git file, or null. */
function branchOf(/** @type {string} */ dir) {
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
export function sliceWorktrees(/** @type {string} */ loops) {
  /** @type {string[]} */
  const out = [];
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

/** Every process's start time (ms), by pid, from one ps. */
function startTimes(now = Date.now()) {
  /** @type {Map<number, number>} */
  const out = new Map();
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

const real = (/** @type {string} */ p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/** The repos counted: the machine config's, and MAIN. */
export function reposOf(/** @type {string | null} */ main, env = process.env) {
  /** @type {string[]} */
  let repos = [];
  try {
    repos = (loadMachineConfig({ env })?.repos ?? []).map((r) => r.path);
  } catch {
    /* a broken machine config: this repo alone */
  }
  return [...new Set([...(main ? [main] : []), ...repos].map(real))].filter((p) => existsSync(p));
}

/**
 * The live slices across REPOS, each "<repo>/.loops/<name>".
 * @param {string[]} repos @param {{ now?: number }} [opts]
 */
export function countLiveSlices(repos, { now = Date.now() } = {}) {
  const procs = startTimes(now);
  /** @type {string[]} */
  const out = [];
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
    /** @type {Map<number, string>} */
    const live = new Map();
    for (const r of records) if (r.live) live.set(Number(r.record.pid), r.name);
    const heartbeats = readHeartbeats(heartbeatDirOf(sessionsDir), (s, pid) => live.get(pid) === s);
    for (const name of liveSlices({ slices, records, heartbeats })) out.push(join(loops, name));
  }
  return out;
}

/** The reading on this machine for the repo at MAIN. */
export function readSliceBudget(/** @type {string | null} */ main, env = process.env) {
  let count = null;
  /** @type {string[]} */
  let slices = [];
  try {
    slices = countLiveSlices(reposOf(main, env));
    count = slices.length;
  } catch {
    /* unread: never full */
  }
  return { ...budgetState(count, env), slices };
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  let main = null;
  let mode = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--main") main = args[++i] ?? null;
    else if (args[i] === "--say" || args[i] === "--json") mode = args[i];
    else {
      console.error(`slice-budget.mjs: unknown argument ${args[i]} (--main M, --say, --json)`);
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
  else if (mode === "--say") console.log(sayBudget(s));
  else console.log(`${s.state} ${s.count ?? "-"} ${s.budget}`);
}
