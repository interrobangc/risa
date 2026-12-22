// The tick (RISA-1202, RISA-4773): what a dispatcher runs again and again so that a job goes on after
// a reboot or a crash took its runner.
//
//   job.ts tick [--on-lost "<command>"] [--keep <id>]… [--dry-run]
//       acts on `tickActions`, one line an action; --dry-run prints the lines and acts on nothing.
//       - a `waiting` job whose runner is gone is started again (it ran nothing, so always); a
//         `lost` one started with `--rearm` once, only when its command's process group is dead (a
//         crashed runner can leave the command running). A re-arm appends `--- re-armed: <why>` to
//         the log and stamps `rearmedAt`, and `rearmed` on a lost one
//       - any other `lost` job is told of once: first its caller's own clean-up (`onLost`), left for
//         the next tick while that asks to be run again (exit 75, RISA-2178), then --on-lost
//       - a `failed` job whose command couldn't start (exit 127) or died on a signal it wasn't
//         stopped by, ended after the cut-off (SIGNALS_SINCE, written by the first tick), is told of
//         once too
//       - a wait (jobs/waits.ts) is started again whenever its runner and group are gone, however
//         often, and never told of as lost: when its runner is gone but its poll's group runs, that
//         group is ended first (TERM, stamping `watch.reapAt`; KILL when a later tick finds the stamp
//         and the group still there). An ended one whose follow-up failed, or was cut off, has it run
//         again, THEN_LIMIT_MS a try, counted in `then.tries`; after THEN_TRIES failures it is told
//         of, and `then.gaveUp` stamped. One stamped `watch.stopAsked` gets only its stop finished
//       - the ended jobs past their keep go (prune.ts); --keep names one its caller still wants
//
// --on-lost is a shell line, run in the tick's folder with RISA_JOBS_DIR, RISA_JOB_ID, RISA_JOB_LOG,
// RISA_JOB_EVENT (`lost`, `failed`, `then-failed`), RISA_JOB_WHY, and RISA_JOB_REBOOTED=1 when the
// machine started since the job did, which explains its loss. Exit 0 is told, and stamped; any
// other is one line, and the next tick tries again. What it prints is in the tick's line.
//
// Each action reads its record again first, and acts only while the job is still in the state it was
// read in with its runner still gone (RISA-1282): one that wrote its end and exited in between
// leaves nothing to do.
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import { boundedRun } from "../shared/bounded-run.ts";
import { cleanOnce } from "./clean-up.ts";
import { ENDED, PROBES, oldIn } from "./prune.ts";
import type { Probes } from "./prune.ts";
import {
  JobRefusal,
  comesBack,
  exitOf,
  exitPath,
  followUpOver,
  groupLive,
  jobState,
  jobsDir,
  logPath,
  patchRecord,
  readRecord,
  readRecords,
  sleep,
} from "./record.ts";
import type { JobRecord } from "./record.ts";
import { kill, spawnRunner, stopped } from "./runner.ts";

type Env = Record<string, string | undefined>;

/** The cut-off's file in the jobs folder: only a failed job ended after it is told of. */
export const SIGNALS_SINCE = ".signals-since";
export const TICK_USAGE = 'tick [--on-lost "<command>"] [--keep <id>]… [--dry-run]';
/** How long one more run of a wait's follow-up may take. */
const THEN_LIMIT_MS = 30_000;
/** How many more runs of it may fail before the tick gives up on it. */
const THEN_TRIES = 3;
/** How long --on-lost may take for one job. */
const TELL_LIMIT_MS = 90_000;

// ---- pure ----------------------------------------------------------------------

/**
 * Whether a live record whose runner is gone ended by the exit its command wrote (jobState's
 * `done`/`failed`, RISA-4407): the tick neither tells of it nor re-arms it.
 */
const endedByExit = (r: JobRecord) => ["done", "failed"].includes(jobState(r, false));

/**
 * A failed record's end worth telling, or null: its command couldn't start (exit 127) or
 * died on a signal (a stopped job's state is `stopped`, never `failed`).
 */
const failedWhy = (r: JobRecord) =>
  r.state !== "failed"
    ? null
    : r.exit === 127
      ? "failed: its command couldn't start (exit 127)"
      : r.signal
        ? `failed: its command died on ${r.signal}`
        : null;

/**
 * Whether R is an ended wait, not asked to stop, whose follow-up failed, or was cut off with its
 * runner (one still running is left alone), and wasn't given up.
 */
const thenFailed = (r: JobRecord, alive: Probes["alive"]) =>
  (r.state === "done" || r.state === "failed") &&
  Boolean(r.watch && !r.watch.stopAsked && r.then && !r.then.gaveUp && r.then.exit !== 0) &&
  followUpOver(r, alive(r));

type TickAction = {
  type: "rearm" | "lost" | "failed" | "reap" | "then" | "finish-stop";
  id: string;
  why: string;
  /** A lost one last started before the machine did. */
  rebooted?: true;
  /** A reap whose TERM was sent by an earlier tick. */
  hard?: true;
};

/**
 * What the tick does, one action a job: `rearm` a waiting job whose runner is gone, and a
 * lost (running, runner gone) `rearm` one not yet re-armed whose command's group is dead; tell of
 * any other `lost` job not yet reported, `rebooted` when it was last started (its `rearmedAt`, else
 * `started`) before BOOTAT; tell of a `failed` job not yet reported that couldn't start or died on
 * a signal, ended after SINCE (none when null). A lost wait is re-armed whenever its group is dead
 * (also one already `rearmed`), else `reap`ed (`hard` once `watch.reapAt` is stamped); `then` for
 * each `thenFailed` one. A wait stamped `watch.stopAsked` gets only `finish-stop`, once its runner
 * is gone.
 */
export function tickActions(
  records: JobRecord[],
  {
    alive,
    groupAlive,
    since = null,
    bootAt = null,
  }: Probes & { since?: number | null; bootAt?: number | null },
): TickAction[] {
  const actions: TickAction[] = [];
  for (const r of records) {
    if (r.state === "failed") {
      const why = failedWhy(r);
      const ended = Date.parse(r.ended ?? "");
      if (why && !r.reported && since !== null && Number.isFinite(ended) && ended > since)
        actions.push({ type: "failed", id: r.id, why });
      continue;
    }
    if (r.state !== "waiting" && r.state !== "running") continue;
    if (alive(r)) continue;
    // Its command wrote its exit: it ended (done or failed), never lost (RISA-4407).
    if (endedByExit(r)) continue;
    if (r.watch?.stopAsked) {
      actions.push({ type: "finish-stop", id: r.id, why: "a stop was asked and its runner is gone" });
      continue;
    }
    if (r.state === "waiting") {
      if (comesBack(r)) actions.push({ type: "rearm", id: r.id, why: "its runner was gone while it waited" });
      continue;
    }
    const running = groupAlive(r);
    if (r.watch) {
      if (running)
        actions.push({
          type: "reap",
          id: r.id,
          why: `its runner is gone but its poll (group ${r.pid}) still runs`,
          ...(r.watch.reapAt ? { hard: true } : {}),
        });
      else if (comesBack(r)) actions.push({ type: "rearm", id: r.id, why: "a wait whose runner was gone" });
      continue;
    }
    if (comesBack(r) && !running) {
      actions.push({ type: "rearm", id: r.id, why: "lost (its runner and command were gone)" });
      continue;
    }
    if (r.reported) continue;
    const started = Date.parse(r.rearmedAt ?? r.started ?? "");
    const rebooted = bootAt !== null && Number.isFinite(started) && started < bootAt;
    const why = r.onLost
      ? "lost: its runner is gone"
      : running
        ? `lost: its runner is gone but its command (group ${r.pid}) still runs`
        : r.rearmed
          ? "lost again after its re-arm"
          : "lost: its runner is gone (not --rearm)";
    actions.push({ type: "lost", id: r.id, why, ...(rebooted ? { rebooted } : {}) });
  }
  for (const r of records)
    if (thenFailed(r, alive))
      actions.push({ type: "then", id: r.id, why: "it ended and its follow-up failed" });
  return actions;
}

// ---- the acts ---------------------------------------------------------------------

/** One tick: where it runs, what it was given, and where its lines go. */
type Tick = { dir: string; env: Env; cwd: string; onLost: string; say: (line: string) => void };

/**
 * The cut-off in DIR (ms): its SIGNALS_SINCE, written as NOW on the first tick
 * (not on a dry run, which reads NOW); null when DIR is missing.
 */
function signalsSince(dir: string, now: number, dry: boolean) {
  const file = join(dir, SIGNALS_SINCE);
  try {
    const at = Date.parse(readFileSync(file, "utf8").trim());
    if (Number.isFinite(at)) return at;
  } catch {
    // fallback: not written yet
  }
  if (!existsSync(dir)) return null;
  if (dry) return now;
  try {
    writeFileSync(file, `${new Date(now).toISOString()}\n`);
  } catch {
    // fallback: no cut-off kept, so no failed job is told of by this tick
    return null;
  }
  return now;
}

/** Why RAN failed, in a line: its error's own when it crashed (a stack follows that), else its last. */
function whyFailed(ran: { err: string; out: string; code: number | null }) {
  const text = ran.err || ran.out;
  return (
    /^(?:\w*Error|Error \[\w+\]): .*$/m.exec(text)?.[0] ?? (text.split("\n").pop() || `exit ${ran.code}`)
  );
}

/** What a run printed, as one part of a line: "" with nothing. */
const joined = (open: string, lines: string[], close = "") =>
  lines.length ? `${open}${lines.join("; ")}${close}` : "";

/**
 * EVENT of job R told to --on-lost: what it printed as ` (…)`, or null when it couldn't be told,
 * said in a line.
 */
function tellOf(
  t: Tick,
  r: JobRecord,
  event: "lost" | "failed" | "then-failed",
  why: string,
  rebooted = false,
): string | null {
  if (!t.onLost) {
    t.say(`nobody to tell of ${r.id} (no --on-lost): ${why}`);
    return null;
  }
  const ran = boundedRun("bash", ["-c", t.onLost], {
    cwd: t.cwd,
    env: {
      ...t.env,
      RISA_JOBS_DIR: t.dir,
      RISA_JOB_ID: r.id,
      RISA_JOB_LOG: logPath(t.dir, r.id),
      RISA_JOB_EVENT: event,
      RISA_JOB_WHY: why,
      RISA_JOB_REBOOTED: rebooted ? "1" : undefined,
    },
    timeout: TELL_LIMIT_MS,
  });
  if (ran.ok)
    return joined(
      " (",
      ran.out.split("\n").filter((l) => l.trim()),
      ")",
    );
  t.say(`couldn't report ${r.id}: ${whyFailed(ran)}`);
  return null;
}

/** Job R, lost: its own clean-up, then told. */
function lost(t: Tick, r: JobRecord, a: TickAction) {
  // Stamped first: what the clean-up ends writes an exit, and the job is still to be told of.
  if (r.onLost) patchRecord(t.dir, r.id, { lostAt: r.lostAt ?? new Date().toISOString() });
  const { lines, again } = cleanOnce(t.dir, r, t.env);
  const did = joined("; ", lines);
  if (again) return t.say(`cleaning up after ${r.id}${did}; left for the next tick`);
  // Kept before it is told: a tick ended between the telling and its stamp comes back with the same words.
  const why = r.lostWhy ?? `${a.why}${did}`;
  if (!r.lostWhy) patchRecord(t.dir, r.id, { lostWhy: why });
  const told = tellOf(t, r, "lost", why, a.rebooted);
  if (told === null) return;
  patchRecord(t.dir, r.id, { reported: true });
  t.say(`reported ${r.id}: ${why}${told}`);
}

/** Job R, failed in a way its caller may never hear of: told. */
function failed(t: Tick, r: JobRecord, a: TickAction) {
  const told = tellOf(t, r, "failed", a.why);
  if (told === null) return;
  patchRecord(t.dir, r.id, { reported: true });
  t.say(`reported ${r.id}: ${a.why}${told}`);
}

/**
 * Wait R's failed follow-up run once more, as its runner did; past LIMITMS its whole group is
 * ended. After the THEN_TRIES-th failure it is told of and given up (one that couldn't be told is
 * tried again next tick, the follow-up not).
 */
function runThen(t: Tick, r: JobRecord, limitMs: number) {
  const asked = r.then;
  if (!asked) return;
  const latest = () => readRecord(t.dir, r.id)?.then ?? asked;
  let tries = asked.tries ?? 0;
  if (tries < THEN_TRIES) {
    const ran = boundedRun("bash", ["-c", asked.cmd], {
      cwd: r.cwd && existsSync(r.cwd) ? r.cwd : t.cwd,
      env: {
        ...t.env,
        RISA_JOBS_DIR: t.dir,
        RISA_JOB_ID: r.id,
        RISA_JOB_EXIT: String(exitOf(r)),
        RISA_JOB_LOG: logPath(t.dir, r.id),
      },
      timeout: limitMs,
    });
    const then = latest();
    const exit = ran.code ?? then.exit;
    if (ran.ok) {
      patchRecord(t.dir, r.id, { then: { ...then, exit } });
      return t.say(`ran ${r.id}'s follow-up again: done`);
    }
    const why = ran.timedOut ? `it ran past ${Math.round(limitMs / 1000)} s` : whyFailed(ran);
    tries += 1;
    patchRecord(t.dir, r.id, { then: { ...then, exit, tries } });
    t.say(`${r.id}'s follow-up failed again (try ${tries} of ${THEN_TRIES}): ${why}`);
    if (tries < THEN_TRIES) return;
  }
  const told = tellOf(t, r, "then-failed", `its follow-up failed ${THEN_TRIES} times`);
  if (told === null) return;
  patchRecord(t.dir, r.id, { then: { ...latest(), gaveUp: new Date().toISOString() } });
  t.say(`gave up on ${r.id}'s follow-up after ${THEN_TRIES} tries${told}`);
}

/** Lost wait R's leftover poll ended: TERM, stamped; KILL when that was an earlier tick's. */
function reap(t: Tick, r: JobRecord, a: TickAction) {
  const sig = a.hard ? "SIGKILL" : "SIGTERM";
  if (r.pid) kill(-r.pid, sig);
  if (!a.hard && r.watch)
    patchRecord(t.dir, r.id, { watch: { ...r.watch, reapAt: new Date().toISOString() } });
  t.say(`ended ${r.id}'s poll (${sig}): ${a.why}`);
}

/**
 * A stamped wait whose stop died halfway: its poll's group ended (TERM, then KILL after a
 * second), the record written `stopped`, the stamp kept.
 */
function finishStop(t: Tick, r: JobRecord, a: TickAction) {
  const { pid } = r;
  if (pid && groupLive(pid)) {
    kill(-pid, "SIGTERM");
    for (const until = Date.now() + 1000; Date.now() < until && groupLive(pid);) sleep(50);
    if (groupLive(pid)) kill(-pid, "SIGKILL");
  }
  patchRecord(t.dir, r.id, stopped());
  t.say(`stopped ${r.id}: ${a.why}`);
}

/** Job R started again under its id. */
function rearm(t: Tick, r: JobRecord, a: TickAction) {
  // A stop may have stamped it since: read again just before the re-arm.
  const fresh = readRecord(t.dir, r.id);
  if (!fresh || fresh.watch?.stopAsked || fresh.state !== r.state || endedByExit(fresh)) return;
  appendFileSync(logPath(t.dir, r.id), `--- re-armed: ${a.why}\n`);
  // An exit its clean-up caused would read as this start's own, should no runner come (RISA-4801).
  rmSync(exitPath(t.dir, r.id), { force: true });
  const waits = r.at && Date.parse(r.at) > Date.now();
  patchRecord(t.dir, r.id, {
    state: r.state === "waiting" || waits ? "waiting" : "running",
    runnerPid: null,
    runnerCmd: null,
    pid: null,
    ...(r.state === "running" ? { rearmed: true } : {}),
    lostAt: undefined,
    ...(r.watch ? { watch: { ...r.watch, reapAt: undefined } } : {}),
    rearmedAt: new Date().toISOString(),
  });
  try {
    spawnRunner(t.dir, r.id, t.env, r.cwd && existsSync(r.cwd) ? r.cwd : t.cwd);
    t.say(`re-armed ${r.id}: ${a.why}`);
  } catch (e) {
    t.say(`couldn't re-arm ${r.id}: ${e instanceof Error ? e.message : e}`);
  }
}

// ---- the command --------------------------------------------------------------------

/** The words of `tick`. */
function words(args: string[]) {
  const got = { onLost: "", keep: [] as string[], dry: false };
  for (let i = 0; i < args.length; i++) {
    const [option, value] = [args[i], args[i + 1]];
    if (option === "--dry-run") got.dry = true;
    else if (option === "--on-lost" && value !== undefined) got.onLost = args[++i];
    else if (option === "--keep" && value !== undefined) got.keep.push(args[++i]);
    else throw new JobRefusal(`unknown option ${option}; usage: risa job ${TICK_USAGE}`);
  }
  return got;
}

/** `tick`: returns 0. PROBES replace the runner and command probes, the last boot and a try's limit (tests). */
export function tick(
  args: string[],
  env: Env,
  cwd: string,
  out: (s: string) => void,
  probes: Partial<Probes> & { bootAt?: number | null; thenLimitMs?: number } = {},
): number {
  const { onLost, keep, dry } = words(args);
  const dir = jobsDir(env, cwd);
  const look: Probes = { ...PROBES, ...probes };
  const now = Date.now();
  const t: Tick = { dir, env, cwd, onLost, say: (line) => out(`job tick: ${line}\n`) };
  const records = readRecords(dir);
  const readIn = new Map(records.map((r: JobRecord) => [r.id, r.state]));
  const actions = tickActions(records, {
    ...look,
    since: signalsSince(dir, now, dry),
    bootAt: probes.bootAt !== undefined ? probes.bootAt : now - uptime() * 1000,
  });
  // A job this tick acts on is kept, with the jobs its record names: a re-armed `job wait <id>` reads <id>.
  const acting = new Set(actions.map((a) => a.id));
  const old = oldIn(dir, { env, cwd, now, keep, probes: look, records, acting });
  if (old.length) {
    if (!dry) for (const j of old) for (const p of j.paths) rmSync(p, { recursive: true, force: true });
    t.say(`${dry ? "would prune" : "pruned"} ${old.length} ended job${old.length === 1 ? "" : "s"}`);
  }
  for (const a of actions) {
    const r = readRecord(dir, a.id);
    if (!r) continue;
    const verb =
      { rearm: "re-arm", then: "run the follow-up of", lost: "report", failed: "report" }[a.type as string] ??
      a.type;
    const stale =
      a.type === "then"
        ? !thenFailed(r, look.alive)
        : r.state !== readIn.get(a.id) ||
          look.alive(r) ||
          (a.type === "failed" ? Boolean(r.reported) : endedByExit(r));
    if (stale) {
      const now = jobState(r, false);
      if (dry)
        t.say(
          `won't ${verb} ${a.id}: it ${ENDED.includes(now) ? `ended (${now})` : "changed"} since the tick read it`,
        );
    } else if (dry) t.say(`would ${verb} ${a.id}: ${a.why}`);
    else if (a.type === "failed") failed(t, r, a);
    else if (a.type === "reap") reap(t, r, a);
    else if (a.type === "then") runThen(t, r, probes.thenLimitMs ?? THEN_LIMIT_MS);
    else if (a.type === "finish-stop") finishStop(t, r, a);
    else if (a.type === "lost") lost(t, r, a);
    else rearm(t, r, a);
  }
  return 0;
}
