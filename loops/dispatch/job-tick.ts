// Jobs' triggers (RISA-1202): a job that waits for a time, and the tick that starts
// again what a reboot (or a crash) left without a runner. `jobs/record.ts` owns the records;
// this module reads and writes them through its reader and writer.
//
//   job.ts tick [--drain <state>] [--codex-drain <state>] [--dry-run]
//       one line an action: re-arms a `waiting` job whose runner is gone (it ran
//       nothing, so always), and a `lost` one started with `--rearm`, once, only when
//       its command's process group is dead (a crashed runner can leave the command
//       running); never a waiting `agent` job while DRAIN is `draining` or `limited`. Reports
//       any other `lost` job once (`risa ask --topic jobs --report`), kept as
//       `reported`. A lost `agent` job (it takes no --rearm) is `stop-lost` instead
//       (RISA-2178): job-agent.ts `stopLostAgent` stops its still-waiting opener, then its
//       side session (a live record, a claim's wrapper or a run launcher); once the
//       opener group is gone it is reported as `report` does (`stopped <id>: … (<what>)`,
//       or `reported <id>: … isn't running`), else left for the next tick. A re-arm appends `--- re-armed: <why>` to the log, sets `rearmed`
//       on a lost one, stamps `rearmedAt` (ISO), and spawns the runner as `start` does. --dry-run prints the
//       lines and acts on nothing. The dispatcher runs it once a tick in each project.
//       A wait (a record with `watch`, jobs/waits.ts) is re-armed whenever its runner
//       and group are gone, however often, and is never reported lost nor signalled:
//       when its runner is gone but its poll's group runs, the tick ends that group
//       (`reap`: TERM, stamping `watch.reapAt`; KILL when a later tick finds the stamp
//       and the group still there), and re-arms it once the group is gone. An ended wait
//       whose follow-up failed, or was cut off (`thenFailed`), has it run again, limited to
//       THEN_LIMIT_MS (30 s), each failed try counted in `then.tries`; the third files one
//       report under `jobs` and stamps `then.gaveUp`.
//       A wait stamped `watch.stopAsked` (job stop) is never re-armed or reaped, nor its follow-up run;
//       one still `running` with its runner gone (a stop that died halfway) is finished
//       (`finish-stop`: its group ended if one lives, the record written `stopped`). The
//       record is read again just before each re-arm, and a stamped one skipped.
//       Each action rereads its record first and acts only while the job is still in
//       the state it was read in with its runner still gone (RISA-1282): a runner that
//       wrote `done` or `failed` and exited in between leaves nothing to do.
//       Signals (self-healing, signal.ts, loaded only when one is due): a lost job's
//       report also sends `job-lost:<label>` unless it was last started (its
//       `rearmedAt`, else `started`) before the machine's last boot (a reboot loses
//       every job by design; a re-armed run that crashes after it still signals); a `failed` job whose command
//       couldn't start (exit 127) or died on a signal it wasn't stopped by, ended after
//       the cut-off (`.signals-since` in the jobs dir, written by the first tick), sends
//       `job-failed:<label>` once (`reported`). The label is folded (foldLabel), else
//       the command's first word; the evidence is the log's last lines.
//
// signal.ts's module graph holds a top-level await, so neither this module nor a
// require can load it: each signal runs it in a child (`node -e`, its import), which
// calls signalReport in-process there and prints its outcome. A missing signal.ts
// (the job modules alone, as dispatch-fixture.mjs copies them) reads `not sent`.
//
//
// The cleanup: `oldJobs` picks the ended jobs (`done`, `failed`, `stopped`, `lost`)
// whose end is past the keep; `oldJobFiles` keeps those still named (by a live job's
// record, an unsettled `--then`, or a lander file: its `<topic>.jobs` beside a live
// marker) and gives each one's files. `risa tidy` lists them as safe and `--yes`
// deletes them; each tick deletes them too (RISA-2159), so the folder stays small.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { uptime } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  JobRefusal,
  comesBack,
  exitOf,
  groupLive,
  jobState,
  jobsDir,
  logPath,
  exitPath,
  readRecord,
  jobFolder,
  readRecords,
  rerunWords,
  runnerAlive,
  settledOf,
  spawnRunner,
  STATES,
  writeRecord,
} from "../jobs/door.ts";
import { resultOf } from "../asks/wait-rules.ts";
import { lostNext } from "./job.ts";
import { mainCheckout } from "../shared/checkout.ts";
import { agentOnCodex, lastMessagePath, stopLostAgent, workAlive } from "./job-agent.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
/** The signal cut-off's file in the jobs dir: only a failed job ended after it signals. */
export const SIGNALS_SINCE = ".signals-since";
/** How many of a job's last log lines a signal's evidence carries. */
const EVIDENCE_LINES = 5;
const TICK_USAGE = "usage: risa job tick [--drain <state>] [--codex-drain <state>] [--dry-run]";
/** The drain states under which no `agent` job is re-armed. */
const HELD = ["draining", "limited"];
/** The states a job has ended in. */
export const ENDED = ["done", "failed", "stopped", "lost"];
/**
 * Whether a live record whose runner is gone ended by the exit its command wrote
 * (jobState's `done`/`failed`, RISA-4407): the tick neither reports nor re-arms it.
 */
const endedByExit = (r: any) => ["done", "failed"].includes(jobState(r, false));
/** How long one more run of a wait's follow-up may take. */
const THEN_LIMIT_MS = 30_000;
/** How many more runs of it may fail before the tick gives up and reports. */
const THEN_TRIES = 3;

// ---- pure ----------------------------------------------------------------------

/**
 * Whether a waiting record's time has come.
 */
export const due = (record: { state: string; at?: string }, now: number) =>
  record.state === "waiting" && Date.parse(record.at ?? "") <= now;

/**
 * A failed record's signal-worthy end, or null: its command couldn't start (exit 127) or
 * died on a signal (a stopped job's state is `stopped`, never `failed`).
 */
const failedWhy = (r: any) =>
  r.state !== "failed"
    ? null
    : r.exit === 127
      ? "failed: its command couldn't start (exit 127)"
      : r.signal
        ? `failed: its command died on ${r.signal}`
        : null;

/**
 * Whether R is an ended wait, not asked to stop, whose follow-up failed, or was cut off with its
 * runner (ALIVE: the runner's liveness; one still running is left alone), and wasn't given up.
 */
const thenFailed = (r: any, alive: (r: any) => boolean) =>
  Boolean(r.watch && r.then) &&
  (r.state === "done" || r.state === "failed") &&
  !r.watch.stopAsked &&
  !r.then.gaveUp &&
  r.then.exit !== 0 &&
  (settledOf(r) || !alive(r));

/** The text a job's signal key folds: its label, else its command's first word. */
const labelOf = (record: { label?: string; cmd?: string[] }) =>
  String(record.label ?? "").trim() || String(record.cmd?.[0] ?? "").trim() || "job";

/**
 * A job's signal key: `job-<what>:` and its label folded, else its command's first word.
 * FOLD is signal.ts's foldLabel (passed in: this module can't import it).
 */
export const jobKey = (
  what: "lost" | "failed",
  record: { label?: string; cmd?: string[] },
  fold: (text: string) => string,
) => `job-${what}:${fold(labelOf(record))}`;

/**
 * What the tick does, one action a job: `rearm` a waiting job whose runner is gone; a
 * lost (running, runner gone) `rearm` job not yet re-armed whose command's group is
 * dead; `stop-lost` a lost `agent` job not yet reported (whether or not its side session
 * reads live: a start claim doesn't); `report` any other lost job not yet reported; each
 * with `signal` set unless it was last
 * started (its `rearmedAt`, else `started`) before BOOTAT; `signal` a failed job not yet reported that couldn't start (exit 127) or
 * died on a signal, ended after SINCE (the cut-off; none when null). A lost wait (`watch`)
 * is re-armed whenever its group is dead (also one already `rearmed`), else `reap`ed
 * (`hard` once `watch.reapAt` is stamped), never reported; `then` for each `thenFailed` one. A
 * wait stamped `watch.stopAsked` gets only `finish-stop`, once its runner is gone.
 */
export function tickActions(
  records: any[],
  {
    alive,
    groupAlive,
    drain,
    codexDrain,
    onCodex = () => false,
    since = null,
    bootAt = null,
  }: {
    now: number;
    alive: (r: any) => boolean;
    groupAlive: (r: any) => boolean;
    drain?: string;
    /** Codex's drain state: holds an agent job whose role is on Codex (ONCODEX), in place of DRAIN. */
    codexDrain?: string;
    onCodex?: (r: any) => boolean;
    since?: number | null;
    bootAt?: number | null;
  },
): TickAction[] {
  const actions: TickAction[] = [];
  const held = (r: any) => r.kind === "agent" && HELD.includes((onCodex(r) ? codexDrain : drain) ?? "");
  for (const r of records) {
    if (r.state === "failed") {
      const why = failedWhy(r);
      const ended = Date.parse(r.ended ?? "");
      if (why && !r.reported && since !== null && Number.isFinite(ended) && ended > since)
        actions.push({ type: "signal", id: r.id, why, signal: "failed" });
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
      if (comesBack(r) && !held(r))
        actions.push({ type: "rearm", id: r.id, why: "its runner was gone while it waited" });
      continue;
    }
    const groupLive = groupAlive(r);
    if (r.watch) {
      if (groupLive)
        actions.push({
          type: "reap",
          id: r.id,
          why: `its runner is gone but its poll (group ${r.pid}) still runs`,
          ...(r.watch.reapAt ? { hard: true } : {}),
        });
      else if (comesBack(r)) actions.push({ type: "rearm", id: r.id, why: "a wait whose runner was gone" });
      continue;
    }
    const started = Date.parse(r.rearmedAt ?? r.started ?? "");
    const rebooted = bootAt !== null && Number.isFinite(started) && started < bootAt;
    if (r.kind === "agent") {
      // Its side session may run, or be starting (a claim workAlive can't see): stop it.
      if (!r.reported)
        actions.push({
          type: "stop-lost",
          id: r.id,
          why: `its runner is gone; its side session ${r.session ?? "(none named)"}${groupLive ? " runs" : " may be starting"}`,
          ...(rebooted ? {} : { signal: "lost" }),
        });
      continue;
    }
    if (comesBack(r) && !groupLive) {
      actions.push({ type: "rearm", id: r.id, why: "lost (its runner and command were gone)" });
      continue;
    }
    if (r.reported) continue;
    const why = groupLive
      ? `lost: its runner is gone but its command (group ${r.pid}) still runs`
      : r.rearmed
        ? "lost again after its re-arm"
        : "lost: its runner is gone (not --rearm)";
    actions.push({ type: "report", id: r.id, why, ...(rebooted ? {} : { signal: "lost" }) });
  }
  for (const r of records)
    if (thenFailed(r, alive))
      actions.push({ type: "then", id: r.id, why: "it ended and its follow-up failed" });
  return actions;
}

type TickAction = {
  type: "rearm" | "report" | "stop-lost" | "signal" | "reap" | "then" | "finish-stop";
  id: string;
  why: string;
  signal?: "lost" | "failed";
  hard?: boolean;
};

/**
 * The ended jobs (`done`, `failed`, `stopped`, `lost`) whose end is more than KEEPMS
 * before NOW, oldest first: never a `running` or `waiting` one (its runner lives), nor
 * a `lost` one whose command's group is live (its record is `stop`'s only handle), nor
 * one whose runner lives on running its unsettled `--then` (it writes the exit there). A
 * job's end is its `ended`; a lost one's is its record's last write (`written`, ms,
 * which the caller reads from the file), else its `ended` or `started`.
 */
export function oldJobs(
  records: any[],
  now: number,
  keepMs: number,
  { alive, groupAlive }: { alive: (r: any) => boolean; groupAlive: (r: any) => boolean },
): { id: string; state: string; endedMs: number; ageMs: number }[] {
  const old: { id: string; state: string; endedMs: number; ageMs: number }[] = [];
  for (const r of records) {
    if (!r?.id || !STATES.includes(r.state)) continue;
    const state = r.state === "waiting" || r.state === "running" ? jobState(r, alive(r)) : r.state;
    if (!ENDED.includes(state)) continue;
    if (state === "lost" && groupAlive(r)) continue;
    if (r.then && typeof r.then.exit !== "number" && alive(r)) continue;
    const endedMs =
      state === "lost" && typeof r.written === "number" ? r.written : Date.parse(r.ended ?? r.started ?? "");
    if (!Number.isFinite(endedMs) || now - endedMs <= keepMs) continue;
    old.push({ id: r.id, state, endedMs, ageMs: now - endedMs });
  }
  return old.sort((a, b) => a.endedMs - b.endedMs);
}

/** Days an ended job's files are kept, by its end state (RISA_JOB_KEEP_DAYS overrides all). */
export const JOB_KEEP_DAYS = { done: 1, failed: 3, stopped: 3, lost: 3 };

/**
 * The text that names jobs still wanted: each live job's record (a watch's poll, a
 * `job wait <id>`), each unsettled follow-up's command, and each lander file
 * `<topic>.jobs` (the ids its wave names) whose marker `<topic>.json` is there. A job in
 * ACTING (one this tick re-arms or reports) counts as live: its watch still names its jobs.
 */
export function namingText(
  records: any[],
  landerDir: string,
  alive: (r: any) => boolean,
  acting: Set<string> = new Set(),
) {
  const parts: string[] = [];
  for (const r of records) {
    const state = r.state === "waiting" || r.state === "running" ? jobState(r, alive(r)) : r.state;
    if (!ENDED.includes(state) || acting.has(r.id))
      parts.push(JSON.stringify({ cmd: r.cmd, then: r.then, watch: r.watch, data: r.data }));
    else if (r.then && typeof r.then.exit !== "number" && state !== "stopped") parts.push(String(r.then.cmd));
  }
  let files: string[] = [];
  try {
    files = readdirSync(landerDir);
  } catch {
    // no lander folder: nothing named there
  }
  for (const f of files) {
    if (!f.endsWith(".jobs") || !files.includes(`${f.slice(0, -".jobs".length)}.json`)) continue;
    try {
      parts.push(readFileSync(join(landerDir, f), "utf8"));
    } catch {
      // gone since the listing
    }
  }
  return parts.join("\n");
}

/** The lander folder (dispatch/lander-store.ts landerDir's rule, without its imports). */
const landerDirOf = (env: Record<string, string | undefined>, cwd: string) => {
  if (env.RISA_LANDER_DIR) return resolve(env.RISA_LANDER_DIR);
  const main = mainCheckout(cwd);
  return main ? join(main, ".loops", ".lander") : "";
};

/**
 * The ended jobs in DIR past their state's keep (JOB_KEEP_DAYS, or RISA_JOB_KEEP_DAYS for
 * every state), less any still named (`namingText`), oldest first, each with its files
 * (result, a last message left over, log, its caller's folder, record: the record last, the job's handle). RECORDS default to DIR's.
 * ACTING (ids this tick acts on) are kept, with the jobs they name.
 */
export function oldJobFiles(
  dir: string,
  env: Record<string, string | undefined>,
  cwd: string,
  now: number,
  {
    alive,
    groupAlive,
    records = readRecords(dir),
    acting = new Set(),
  }: {
    alive: (r: any) => boolean;
    groupAlive: (r: any) => boolean;
    records?: any[];
    acting?: Set<string>;
  },
): { id: string; state: string; ageMs: number; paths: string[] }[] {
  const raw = env.RISA_JOB_KEEP_DAYS;
  const set = raw && Number.isFinite(Number(raw)) && Number(raw) >= 0 ? Number(raw) : null;
  const keeps: Record<string, number> =
    set === null ? JOB_KEEP_DAYS : { done: set, failed: set, stopped: set, lost: set };
  const withWritten = records.map((r) => {
    try {
      return { ...r, written: statSync(join(dir, `${r.id}.json`)).mtimeMs };
    } catch {
      return r;
    }
  });
  const old = oldJobs(withWritten, now, Math.min(...Object.values(keeps)) * 86400_000, {
    alive,
    groupAlive,
  }).filter((j) => j.ageMs > keeps[j.state] * 86400_000);
  if (!old.length) return [];
  const named = namingText(records, landerDirOf(env, cwd), alive, acting);
  return old
    .filter((j) => !acting.has(j.id) && !named.includes(j.id))
    .map((j) => ({
      id: j.id,
      state: j.state,
      ageMs: j.ageMs,
      paths: [
        join(dir, `${j.id}.result.json`),
        lastMessagePath(dir, j.id),
        logPath(dir, j.id),
        exitPath(dir, j.id),
        jobFolder(dir, j.id),
        join(dir, `${j.id}.json`),
      ],
    }));
}

// ---- the CLI --------------------------------------------------------------------

/** A lost job's report. */
const lostText = (record: any, why: string) =>
  `Job ${record.id} (${record.label}, owner ${record.owner}) is ${why}; its end can't be told, so ${lostNext(record) ?? rerunWords(record)}; see \`risa job show ${record.id}\`.`;

/**
 * Files TEXT as a report under the `jobs` topic; returns null, or why it couldn't.
 */
function report(text: string, env: Record<string, string | undefined>, cwd: string) {
  const main = mainCheckout(cwd);
  const asks = env.RISA_ASKS_DIR || (main ? join(main, ".loops", ".asks") : "");
  if (!asks) return "no asks folder (RISA_ASKS_DIR unset, not in a git repo)";
  const r = spawnSync(
    "node",
    [...TS_HOOK_ARGS, join(HERE, "..", "asks", "ask.ts"), "ask", "--topic", "jobs", "--report", text],
    {
      cwd,
      env: { ...env, RISA_ASKS_DIR: asks },
      encoding: "utf8",
    },
  );
  if (r.status === 0) return null;
  return (r.stderr || r.stdout || `ask exited ${r.status}`).trim().split("\n").pop() ?? "ask failed";
}

/**
 * The signal cut-off in DIR (ms): its `.signals-since`, written as NOW on the first tick
 * (not on a dry run, which reads NOW); null when DIR is missing.
 */
function signalsSince(dir: string, now: number, dry: boolean) {
  const file = join(dir, SIGNALS_SINCE);
  try {
    const at = Date.parse(readFileSync(file, "utf8").trim());
    if (Number.isFinite(at)) return at;
  } catch {
    // not written yet
  }
  if (!existsSync(dir)) return null;
  if (dry) return now;
  try {
    writeFileSync(file, `${new Date(now).toISOString()}\n`);
  } catch {
    return null;
  }
  return now;
}

/** The last lines of job ID's log in DIR, joined, for a signal's evidence. */
function logTail(dir: string, id: string) {
  try {
    const lines = readFileSync(logPath(dir, id), "utf8")
      .split("\n")
      .map((l: string) => l.trim())
      .filter(Boolean)
      .slice(-EVIDENCE_LINES);
    return lines.join(" | ").slice(-400);
  } catch {
    return "";
  }
}

/** The child that sends one job signal: argv signal.ts's path, then the signal as JSON. */
const SIGNAL_CHILD = `
const [mod, json] = process.argv.slice(1);
const { foldLabel, signalReport } = await import(mod);
const s = JSON.parse(json);
const key = \`job-\${s.what}:\${foldLabel(s.label)}\`;
const { outcome } = signalReport({ source: "jobs", key, what: s.text, evidence: s.evidence });
process.stdout.write(outcome);
`;

/**
 * Sends a job's signal (signal.ts, source `jobs`, in a child); returns its outcome, or
 * why it wasn't sent. Never throws.
 */
function sendSignal(
  record: any,
  what: "lost" | "failed",
  why: string,
  dir: string,
  env: Record<string, string | undefined>,
  cwd: string,
) {
  const mod = join(HERE, "..", "asks", "signal.ts");
  if (!existsSync(mod)) return "not sent (no signal.ts)";
  const tail = logTail(dir, record.id);
  const signal = {
    what,
    label: labelOf(record),
    text:
      what === "lost"
        ? "A job was lost: its runner died while it ran"
        : "A job failed: its command couldn't start or died on a signal",
    evidence: [`job ${record.id} (${record.label}) ${why}`, tail && `log: ${tail}`]
      .filter(Boolean)
      .join("; "),
  };
  try {
    const r = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", SIGNAL_CHILD, pathToFileURL(mod).href, JSON.stringify(signal)],
      { cwd, env, encoding: "utf8", timeout: 60_000 },
    );
    const outcome = (r.stdout ?? "").trim();
    if (r.status === 0 && outcome) return outcome;
    const err = (r.stderr || "").trim().split("\n").pop();
    return `not sent (${err || (r.error ? r.error.message : `exit ${r.status}`)})`;
  } catch (e) {
    return `not sent (${String(e instanceof Error ? e.message : e).split("\n")[0]})`;
  }
}

/**
 * Runs wait R's failed follow-up once more, as its runner did, within the limit. The
 * THEN_TRIES-th failure is reported and the follow-up given up (a report that couldn't be filed is
 * tried again next tick, the follow-up not).
 */
function runThen(
  r: any,
  dir: string,
  env: Record<string, string | undefined>,
  cwd: string,
  out: (s: string) => void,
  limitMs: number,
) {
  let tries = r.then.tries ?? 0;
  if (tries < THEN_TRIES) {
    const run = spawnSync("bash", ["-c", r.then.cmd], {
      cwd: r.cwd && existsSync(r.cwd) ? r.cwd : cwd,
      env: {
        ...env,
        RISA_JOBS_DIR: dir,
        RISA_JOB_ID: r.id,
        RISA_JOB_EXIT: String(exitOf(r)),
        RISA_JOB_LOG: logPath(dir, r.id),
      },
      encoding: "utf8",
      timeout: limitMs,
      killSignal: "SIGKILL",
    });
    const after = readRecord(dir, r.id) ?? r;
    const exit = run.status ?? after.then.exit;
    if (run.status === 0) {
      writeRecord(dir, { ...after, then: { ...after.then, exit } });
      return out(`job tick: ran ${r.id}'s follow-up again: done\n`);
    }
    const why =
      (run.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT"
        ? `it ran past ${Math.round(limitMs / 1000)} s`
        : (run.stderr || run.stdout || "").trim().split("\n").pop() || `exit ${run.status}`;
    tries += 1;
    writeRecord(dir, { ...after, then: { ...after.then, exit, tries } });
    out(`job tick: ${r.id}'s follow-up failed again (try ${tries} of ${THEN_TRIES}): ${why}\n`);
    if (tries < THEN_TRIES) return;
  }
  const latest = readRecord(dir, r.id) ?? r;
  const failed = report(waitText(latest, dir), env, cwd);
  if (failed) return out(`job tick: couldn't report ${r.id}: ${failed}\n`);
  writeRecord(dir, { ...latest, then: { ...latest.then, gaveUp: new Date().toISOString() } });
  out(`job tick: gave up on ${r.id}'s follow-up after ${THEN_TRIES} tries: reported\n`);
}

/** The report on a wait whose follow-up was given up: the wait, its result, the show line. */
function waitText(r: any, dir: string) {
  let result: string | null = null;
  try {
    result = resultOf(readFileSync(logPath(dir, r.id), "utf8"));
  } catch {
    // no log
  }
  const ended = r.state === "done" ? `ended (${result ?? "no result line"})` : `failed (exit ${exitOf(r)})`;
  const whom = r.data?.watch?.tell ? `telling ${r.data.watch.tell}` : "its follow-up";
  return `Wait ${r.id} (${r.label}, for ${r.watch.condition}) ${ended}, but ${whom} failed ${THEN_TRIES} times; see \`risa job show ${r.id}\`.`;
}

/**
 * A stamped wait whose stop died halfway: its poll's group ended (TERM, then KILL after a
 * second), the record written `stopped`, the stamp kept.
 */
function finishStop(r: any, dir: string) {
  const signal = (sig: NodeJS.Signals) => {
    try {
      process.kill(-r.pid, sig);
    } catch {
      // the group is gone
    }
  };
  if (groupLive(r.pid)) {
    signal("SIGTERM");
    for (const until = Date.now() + 1000; Date.now() < until && groupLive(r.pid);)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    if (groupLive(r.pid)) signal("SIGKILL");
  }
  const latest = readRecord(dir, r.id) ?? r;
  writeRecord(dir, {
    ...latest,
    state: "stopped",
    ended: new Date().toISOString(),
    exit: null,
    signal: null,
  });
}

/**
 * `tick`: acts on `tickActions`, one line an action; returns 0. Before each action it
 * rereads the record and skips the job unless it is still in the state the action was
 * computed from and its runner still reads gone (a job that ended in between).
 * PROBES replace the runner and command probes and the last boot (tests).
 */
export function tick(
  args: string[],
  env: Record<string, string | undefined>,
  cwd: string,
  out: (s: string) => void,
  probes: {
    alive?: (r: any) => boolean;
    groupAlive?: (r: any) => boolean;
    bootAt?: number | null;
    thenLimitMs?: number;
  } = {},
) {
  let drain = "";
  let codexDrain = "";
  let dry = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--drain" && i + 1 < args.length) drain = args[++i];
    else if (args[i] === "--codex-drain" && i + 1 < args.length) codexDrain = args[++i];
    else if (args[i] === "--dry-run") dry = true;
    else throw new JobRefusal(`unknown option ${args[i]}; ${TICK_USAGE}`);
  }
  const dir = jobsDir(env, cwd);
  const alive = probes.alive ?? runnerAlive;
  const now = Date.now();
  /** Whether signals are on (RISA_SIGNAL=off turns them off: no line, no load). */
  const on = env.RISA_SIGNAL !== "off";
  const records = readRecords(dir);
  // A role's CLI that can't be known (agentOnCodex: no machine config) is said once a tick.
  let toldUnknown = false;
  const cliUnknown = (why: string) => {
    if (toldUnknown) return;
    toldUnknown = true;
    out(`job tick: an agent job's CLI is unknown (${why}); its re-arm is judged by Claude's drain\n`);
  };
  const readIn = new Map(records.map((r: any) => [r.id, r.state]));
  const actions = tickActions(records, {
    now,
    alive,
    groupAlive: probes.groupAlive ?? workAlive(env, cwd),
    drain,
    codexDrain,
    onCodex: (r) => agentOnCodex(r, env, cliUnknown),
    since: signalsSince(dir, now, dry),
    bootAt: probes.bootAt !== undefined ? probes.bootAt : now - uptime() * 1000,
  });
  // The old ended jobs go each tick (RISA-2159): a folder of thousands made each read slow.
  // A job this tick acts on (a re-arm, a lost report) is kept, with the jobs its watch names:
  // its record is the action's input, and a re-armed `job wait <id>` reads <id>.
  const old = oldJobFiles(dir, env, cwd, now, {
    alive,
    groupAlive: probes.groupAlive ?? workAlive(env, cwd),
    records,
    acting: new Set(actions.map((a) => a.id)),
  });
  if (dry && old.length) out(`job tick: would prune ${old.length} ended job${old.length === 1 ? "" : "s"}\n`);
  else if (old.length) {
    for (const j of old) for (const p of j.paths) rmSync(p, { recursive: true, force: true });
    out(`job tick: pruned ${old.length} ended job${old.length === 1 ? "" : "s"}\n`);
  }
  for (const a of actions) {
    const verb =
      { rearm: "re-arm", "stop-lost": "stop", then: "run the follow-up of" }[a.type as string] ?? a.type;
    const r = readRecord(dir, a.id);
    if (!r) continue;
    const stale =
      a.type === "then"
        ? !thenFailed(r, alive)
        : r.state !== readIn.get(a.id) ||
          alive(r) ||
          (a.type !== "signal" && endedByExit(r)) ||
          (a.type === "signal" && r.reported);
    if (stale) {
      if (dry)
        out(
          `job tick: won't ${verb} ${a.id}: it ${ENDED.includes(jobState(r, false)) ? `ended (${jobState(r, false)})` : "changed"} since the tick read it\n`,
        );
      continue;
    }
    if (dry) {
      out(
        `job tick: would ${verb} ${a.id}: ${a.why}${(a.type === "report" || a.type === "stop-lost") && a.signal && on ? " (and signal)" : ""}\n`,
      );
      continue;
    }
    if (a.type === "signal") {
      writeRecord(dir, { ...r, reported: true });
      if (on)
        out(`job tick: signalled ${a.id}: ${a.why} (${sendSignal(r, "failed", a.why, dir, env, cwd)})\n`);
      continue;
    }
    if (a.type === "reap") {
      const sig = a.hard ? "SIGKILL" : "SIGTERM";
      try {
        if (r.pid) process.kill(-r.pid, sig);
      } catch {
        // the group is gone
      }
      if (!a.hard) writeRecord(dir, { ...r, watch: { ...r.watch, reapAt: new Date().toISOString() } });
      out(`job tick: ended ${a.id}'s poll (${sig}): ${a.why}\n`);
      continue;
    }
    if (a.type === "then") {
      runThen(r, dir, env, cwd, out, probes.thenLimitMs ?? THEN_LIMIT_MS);
      continue;
    }
    if (a.type === "finish-stop") {
      finishStop(r, dir);
      out(`job tick: stopped ${a.id}: ${a.why}\n`);
      continue;
    }
    if (a.type === "stop-lost") {
      const { stopped, openerGone } = stopLostAgent(r, env);
      const what = stopped.join("; ");
      if (!openerGone) {
        out(
          `job tick: stopping ${a.id}: its opener (group ${r.pid}) still runs${what ? ` (${what})` : ""}; left for the next tick\n`,
        );
        continue;
      }
      const why = stopped.length
        ? `its runner is gone; stopped its side session ${r.session} (${what})`
        : `its runner is gone; its side session ${r.session} isn't running`;
      const failed = report(lostText(r, `lost: ${why}`), env, cwd);
      if (failed) {
        out(`job tick: couldn't report ${a.id}: ${failed}\n`);
        continue;
      }
      writeRecord(dir, { ...(readRecord(dir, a.id) ?? r), reported: true });
      const sent = a.signal && on ? ` (signal ${sendSignal(r, "lost", why, dir, env, cwd)})` : "";
      out(`job tick: ${stopped.length ? "stopped" : "reported"} ${a.id}: ${why}${sent}\n`);
      continue;
    }
    if (a.type === "report") {
      const failed = report(lostText(r, a.why), env, cwd);
      if (failed) {
        out(`job tick: couldn't report ${a.id}: ${failed}\n`);
        continue;
      }
      writeRecord(dir, { ...r, reported: true });
      const sent = a.signal && on ? ` (signal ${sendSignal(r, "lost", a.why, dir, env, cwd)})` : "";
      out(`job tick: reported ${a.id}: ${a.why}${sent}\n`);
      continue;
    }
    // A stop may have stamped it since: read again just before the re-arm.
    const fresh = readRecord(dir, a.id);
    if (!fresh || fresh.watch?.stopAsked || fresh.state !== r.state) continue;
    appendFileSync(logPath(dir, a.id), `--- re-armed: ${a.why}\n`);
    const waits = r.at && Date.parse(r.at) > Date.now();
    writeRecord(dir, {
      ...fresh,
      state: r.state === "waiting" || waits ? "waiting" : "running",
      runnerPid: null,
      runnerCmd: null,
      pid: null,
      ...(r.state === "running" ? { rearmed: true } : {}),
      ...(r.watch ? { watch: { ...r.watch, reapAt: undefined } } : {}),
      rearmedAt: new Date().toISOString(),
    });
    try {
      // An agent job's runner is dispatch/job.ts's own.
      const entry = r.kind === "agent" ? join(HERE, "job.ts") : undefined;
      spawnRunner(dir, a.id, env, r.cwd && existsSync(r.cwd) ? r.cwd : cwd, { entry });
      out(`job tick: re-armed ${a.id}: ${a.why}\n`);
    } catch (e) {
      out(`job tick: couldn't re-arm ${a.id}: ${e instanceof Error ? e.message : e}\n`);
    }
  }
  return 0;
}
