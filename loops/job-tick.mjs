// Jobs' triggers (RISA-1202): a job that waits for a time, and the tick that starts
// again what a reboot (or a crash) left without a runner. `job.mjs` owns the records;
// this module reads and writes them through its reader and writer.
//
//   job.mjs tick [--drain <state>] [--dry-run]
//       one line an action: re-arms a `waiting` job whose runner is gone (it ran
//       nothing, so always), and a `lost` one started with `--rearm`, once, only when
//       its command's process group is dead (a crashed runner can leave the command
//       running; for an `agent` job, its side session); never an `agent` job while DRAIN is `draining` or `limited`. Reports
//       any other `lost` job once (`risa ask --topic jobs --report`), kept as
//       `reported`. A re-arm appends `--- re-armed: <why>` to the log, sets `rearmed`
//       on a lost one, and spawns the runner as `start` does. --dry-run prints the
//       lines and acts on nothing. The dispatcher runs it once a tick in each project.
//       Each action rereads its record first and acts only while the job is still in
//       the state it was read in with its runner still gone (RISA-1282): a runner that
//       wrote `done` or `failed` and exited in between leaves nothing to do.
//
// `--at` reads `HH:MM` (today, else tomorrow once past), an ISO time, or `+<n>m`.
//
// The cleanup: `oldJobs` picks the ended jobs (`done`, `failed`, `stopped`, `lost`)
// whose end is past the keep, which `risa tidy` lists as safe and `--yes` deletes
// (record, log and result file).
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  JobRefusal,
  jobState,
  jobsDir,
  logPath,
  mainCheckout,
  readRecord,
  readRecords,
  runnerAlive,
  STATES,
  spawnRunner,
  writeRecord,
} from "./job.mjs";
import { workAlive } from "./job-agent.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const TICK_USAGE = "usage: risa job tick [--drain <state>] [--dry-run]";
/** The drain states under which no `agent` job is re-armed. */
const HELD = ["draining", "limited"];
/** The states a job has ended in. */
export const ENDED = ["done", "failed", "stopped", "lost"];

// ---- pure ----------------------------------------------------------------------

/**
 * Whether a waiting record's time has come.
 * @param {{ state: string, at?: string }} record @param {number} now
 */
export const due = (record, now) => record.state === "waiting" && Date.parse(record.at ?? "") <= now;

/**
 * `--at`'s time as an ISO string: `HH:MM` today (tomorrow when already past), an ISO
 * time, or `+<n>m` from NOW; null when unreadable.
 * @param {string} text @param {Date} now
 */
export function parseAt(text, now) {
  const t = String(text ?? "").trim();
  const rel = /^\+(\d+)m$/.exec(t);
  if (rel) return new Date(now.getTime() + Number(rel[1]) * 60_000).toISOString();
  const clock = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (clock) {
    const [h, m] = [Number(clock[1]), Number(clock[2])];
    if (h > 23 || m > 59) return null;
    const at = new Date(now);
    at.setHours(h, m, 0, 0);
    if (at.getTime() < now.getTime()) at.setDate(at.getDate() + 1);
    return at.toISOString();
  }
  if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(t)) return null;
  const ms = Date.parse(t);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * What the tick does, one action a job: `rearm` a waiting job whose runner is gone; a
 * lost (running, runner gone) `rearm` job not yet re-armed whose command's group is
 * dead, unless it is an `agent` one while DRAIN holds; `report` any other lost job not
 * yet reported (a held agent job waits for a later tick).
 * @param {any[]} records the records as written
 * @param {{ now: number, alive: (r: any) => boolean, groupAlive: (r: any) => boolean, drain?: string }} o
 * @returns {{ type: "rearm" | "report", id: string, why: string }[]}
 */
export function tickActions(records, { alive, groupAlive, drain }) {
  /** @type {{ type: "rearm" | "report", id: string, why: string }[]} */
  const actions = [];
  const held = (/** @type {any} */ r) => r.kind === "agent" && HELD.includes(drain ?? "");
  for (const r of records) {
    if (r.state !== "waiting" && r.state !== "running") continue;
    if (alive(r)) continue;
    if (r.state === "waiting") {
      if (!held(r)) actions.push({ type: "rearm", id: r.id, why: "its runner was gone while it waited" });
      continue;
    }
    const groupLive = groupAlive(r);
    if (r.rearm && !r.rearmed && !groupLive) {
      if (!held(r)) actions.push({ type: "rearm", id: r.id, why: "lost (its runner and command were gone)" });
      continue;
    }
    if (r.reported) continue;
    const why = groupLive
      ? r.kind === "agent"
        ? `lost: its runner is gone but its side session ${r.session} still runs`
        : `lost: its runner is gone but its command (group ${r.pid}) still runs`
      : r.rearmed
        ? "lost again after its re-arm"
        : "lost: its runner is gone (not --rearm)";
    actions.push({ type: "report", id: r.id, why });
  }
  return actions;
}

/**
 * The ended jobs (`done`, `failed`, `stopped`, `lost`) whose end is more than KEEPMS
 * before NOW, oldest first: never a `running` or `waiting` one (its runner lives), nor
 * a `lost` one whose command's group is live (its record is `stop`'s only handle). A
 * job's end is its `ended`; a lost one's is its record's last write (`written`, ms,
 * which the caller reads from the file), else its `ended` or `started`.
 * @param {any[]} records the records as written
 * @param {number} now @param {number} keepMs
 * @param {{ alive: (r: any) => boolean, groupAlive: (r: any) => boolean }} o
 * @returns {{ id: string, state: string, endedMs: number, ageMs: number }[]}
 */
export function oldJobs(records, now, keepMs, { alive, groupAlive }) {
  /** @type {{ id: string, state: string, endedMs: number, ageMs: number }[]} */
  const old = [];
  for (const r of records) {
    if (!r?.id || !STATES.includes(r.state)) continue;
    const state = r.state === "waiting" || r.state === "running" ? jobState(r, alive(r)) : r.state;
    if (!ENDED.includes(state)) continue;
    if (state === "lost" && groupAlive(r)) continue;
    const endedMs =
      state === "lost" && typeof r.written === "number" ? r.written : Date.parse(r.ended ?? r.started ?? "");
    if (!Number.isFinite(endedMs) || now - endedMs <= keepMs) continue;
    old.push({ id: r.id, state, endedMs, ageMs: now - endedMs });
  }
  return old.sort((a, b) => a.endedMs - b.endedMs);
}

// ---- the CLI --------------------------------------------------------------------

/**
 * Files the report on a lost job; returns null, or why it couldn't.
 * @param {any} record @param {string} why @param {Record<string, string | undefined>} env @param {string} cwd
 */
function report(record, why, env, cwd) {
  const text = `Job ${record.id} (${record.label}, owner ${record.owner}) is ${why}; see \`risa job show ${record.id}\`.`;
  const main = mainCheckout(cwd);
  const asks = env.RISA_ASKS_DIR || (main ? join(main, ".loops", ".asks") : "");
  if (!asks) return "no asks folder (RISA_ASKS_DIR unset, not in a git repo)";
  const r = spawnSync("node", [join(HERE, "ask.mjs"), "ask", "--topic", "jobs", "--report", text], {
    cwd,
    env: { ...env, RISA_ASKS_DIR: asks },
    encoding: "utf8",
  });
  if (r.status === 0) return null;
  return (r.stderr || r.stdout || `ask exited ${r.status}`).trim().split("\n").pop() ?? "ask failed";
}

/**
 * `tick`: acts on `tickActions`, one line an action; returns 0. Before each action it
 * rereads the record and skips the job unless it is still in the state the action was
 * computed from and its runner still reads gone (a job that ended in between).
 * PROBES replace the runner and command probes (tests).
 * @param {string[]} args @param {Record<string, string | undefined>} env @param {string} cwd @param {(s: string) => void} out
 * @param {{ alive?: (r: any) => boolean, groupAlive?: (r: any) => boolean }} [probes]
 */
export function tick(args, env, cwd, out, probes = {}) {
  let drain = "";
  let dry = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--drain" && i + 1 < args.length) drain = args[++i];
    else if (args[i] === "--dry-run") dry = true;
    else throw new JobRefusal(`unknown option ${args[i]}; ${TICK_USAGE}`);
  }
  const dir = jobsDir(env, cwd);
  const alive = probes.alive ?? runnerAlive;
  const records = readRecords(dir);
  const readIn = new Map(records.map((r) => [r.id, r.state]));
  const actions = tickActions(records, {
    now: Date.now(),
    alive,
    groupAlive: probes.groupAlive ?? workAlive(env, cwd),
    drain,
  });
  for (const a of actions) {
    const verb = a.type === "rearm" ? "re-arm" : "report";
    const r = readRecord(dir, a.id);
    if (!r) continue;
    if (r.state !== readIn.get(a.id) || alive(r)) {
      if (dry)
        out(
          `job tick: won't ${verb} ${a.id}: it ${ENDED.includes(r.state) ? `ended (${r.state})` : "changed"} since the tick read it\n`,
        );
      continue;
    }
    if (dry) {
      out(`job tick: would ${verb} ${a.id}: ${a.why}\n`);
      continue;
    }
    if (a.type === "report") {
      const failed = report(r, a.why, env, cwd);
      if (failed) {
        out(`job tick: couldn't report ${a.id}: ${failed}\n`);
        continue;
      }
      writeRecord(dir, { ...r, reported: true });
      out(`job tick: reported ${a.id}: ${a.why}\n`);
      continue;
    }
    appendFileSync(logPath(dir, a.id), `--- re-armed: ${a.why}\n`);
    const waits = r.at && Date.parse(r.at) > Date.now();
    writeRecord(dir, {
      ...r,
      state: r.state === "waiting" || waits ? "waiting" : "running",
      runnerPid: null,
      runnerCmd: null,
      pid: null,
      ...(r.state === "running" ? { rearmed: true } : {}),
    });
    try {
      spawnRunner(dir, a.id, env, r.cwd && existsSync(r.cwd) ? r.cwd : cwd);
      out(`job tick: re-armed ${a.id}: ${a.why}\n`);
    } catch (e) {
      out(`job tick: couldn't re-arm ${a.id}: ${e instanceof Error ? e.message : e}\n`);
    }
  }
  return 0;
}
