// wait any [--timeout <s>]: a session's one wait (RISA-4702). It ends on the first answer to a
// question of the session's, message to it or end of a job of its own, prints each under a line
// naming it, and exits 0. It runs the waits there are as children and watches them:
//   - `ask --wait <id>` for each question the session filed (its `asker`, caller-session.ts; one
//     from before that field, its `session`) whose answer it hasn't heard;
//   - `job wait <id>` for each job `job list --mine` would list whose end it hasn't heard;
//   - `messages --wait`; and, for the main backlog session, `asks --watch`.
// It looks for new questions and jobs again every RISA_WAIT_ANY_POLL_MS (15000).
//
// What the session has heard is `.loops/.waits/<session>.json`, { since, heard: { <id>: <when> } }:
// so what came while no wait ran is told by the next one, a successor of the name's too, and
// nothing is told twice. `since` is when the first wait's session started: what ended before it,
// or over HEARD_MS ago, never counts as unheard.
//
// When a child ends with a result, those for things already over are let finish, the rest are
// sent TERM (KILL after KILL_MS) and read to their end: a child stopped as it took a message still
// prints it, and that is a result too. All are printed, and only then recorded.
//
// Exits: 0 something came; 75 the timeout, nothing recorded; 3 the session has ended, or this
// wait's shell is gone; 1 a child failed with no result, its output printed. A signal stops the
// children, then exits with its usual code, nothing recorded.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { entries as queueEntries, hubOut } from "../asks/asks-queue.ts";
import { listStored } from "../asks/asks-store.ts";
import { fromHere, getAsk, shorten } from "../asks/asks.ts";
import { WAIT_ENDED_EXIT, orphanTest } from "../asks/message.ts";
import { toolCmd } from "../config/config.ts";
import {
  callerOwner,
  checkoutOf,
  inCheckout,
  jobState,
  jobsDir,
  logPath,
  readRecord as readJob,
  readRecords as readJobs,
  runnerAlive,
  settledOf,
  tailLines,
  waitExitOf,
} from "../dispatch/job.ts";
import type { JobRecord } from "../dispatch/job.ts";
import { comesBack } from "../dispatch/job-tick.ts";
import { isMain } from "../shared/is-main.mjs";
import { callerSession } from "./caller-session.ts";
import { isSessionName, readRecord, sessionsDirOf } from "./sessions.ts";

const LOOPS = join(dirname(fileURLToPath(import.meta.url)), "..");
/** What was heard is kept this long, and nothing older is told. */
export const HEARD_MS = 7 * 86_400_000;
/** The most children at once: the messages' and the relay's, then the things waited on, oldest first. */
export const MAX_CHILDREN = 20;
const TIMED_OUT = 75;
const PUSH_YOURSELF = 76;
/** A child sent TERM has this long to end before KILL: its mark on what it took is a hub call of up to 30 s, and it prints after it. */
const KILL_MS = 35_000;
/** How long the children for things already over have to tell them, once one has. */
const SETTLE_MS = 10_000;
/** How often this wait looks whether its shell is still there. */
const ORPHAN_MS = 500;
const SIGNALS = { SIGTERM: 143, SIGINT: 130, SIGHUP: 129 } as const;
/** The last lines of a job's log it prints. */
const TAIL_LINES = 40;

type Env = NodeJS.ProcessEnv;
type Heard = { since: string; heard: Record<string, string> };

/** Something waited on: its child's command, and OVER, when it is known to have ended already. */
type Thing = {
  key: string;
  kind: "ask" | "job" | "messages" | "relay";
  /** The ids recorded once it is told. */
  ids: string[];
  title: string;
  args: string[];
  at: number;
  over: boolean;
};
type Child = {
  thing: Thing;
  proc: ReturnType<typeof spawn>;
  out: string;
  err: string;
  done: boolean;
  code: number | null;
};
/** What a child that ended told: TEXT under TITLE, and the ids heard by it. */
type Result = { title: string; text: string; heard: string[] };

const ms = (iso: unknown): number => Date.parse(String(iso ?? "")) || 0;

// ---- what was heard ----------------------------------------------------------------

/** SESSION's heard file in MAIN, or null with none, or an unreadable one (said on stderr). */
function readHeard(file: string): Heard | null {
  try {
    const got = JSON.parse(readFileSync(file, "utf8"));
    if (ms(got?.since) && got.heard && typeof got.heard === "object") return got;
    console.error(`wait any: ${file} isn't a heard file: starting a new one`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`wait any: ${file} can't be read, starting a new one: ${(e as Error).message}`);
  }
  return null;
}

/** Writes the heard file whole, those heard over HEARD_MS ago left out. */
function writeHeard(file: string, { since, heard }: Heard, now: number): void {
  const kept = Object.fromEntries(Object.entries(heard).filter(([, at]) => now - ms(at) < HEARD_MS));
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ since, heard: kept }, null, 2)}\n`);
  renameSync(tmp, file);
}

// ---- what is waited on --------------------------------------------------------------

type Scan = { session: string; asksDir: string; env: Env; unheard: (id: string, end: number) => boolean };

/** The questions of SESSION's to wait on; ALL reads the archive too. */
async function questions({ session, asksDir, env, unheard }: Scan, all: boolean): Promise<Thing[]> {
  const thing = (id: string, ask: any, end: number): Thing => ({
    // An ask queued here keeps its text and time once the hub files it under another id.
    key: `ask ${ask.askedAt} ${ask.text}`,
    kind: "ask",
    ids: [id],
    title: `${id}, your question: ${shorten(ask.text, 120)}`,
    args: ["asks/ask.ts", "ask", "--wait", id],
    at: ms(ask.askedAt),
    over: end > 0,
  });
  const mine = (ask: any) => ask?.kind === "question" && (ask.asker ?? ask.session) === session;
  // Only what is queued on this machine for the hub: filed ones are the hub's to list.
  const queued = queueEntries(asksDir)
    .filter((e) => !e.hubId && mine(e.doc) && unheard(e.id, ms(e.refusedAt)))
    .map((e) => thing(e.id, e.doc, ms(e.refusedAt)));
  const filed = (await listStored(asksDir, { archived: all, env }))
    .map(({ ask }) => ask)
    // One a skeptic decided was answered as it was filed: its asker has carried on.
    .filter((a) => mine(a) && fromHere(a) && a.skeptic?.verdict !== "decide")
    .filter((a) => unheard(a.id, ms(a.answeredAt ?? a.doneAt)))
    .map((a) => thing(a.id, a, ms(a.answeredAt ?? a.doneAt)));
  return [...queued, ...filed];
}

/** Whether a job is over: ended, its follow-up with it, or lost for good. */
const jobOver = (r: JobRecord): boolean => {
  const state = jobState(r, runnerAlive(r));
  if (state === "lost") return !comesBack(r);
  return !["waiting", "running"].includes(state) && (settledOf(r) || !runnerAlive(r));
};

/**
 * The id under which a lost job the tick is to start again is told lost, once for each start:
 * never the job's own, under which its real end is still to tell. Null for any other; a
 * declared wait (`watch`) has none, as its `job wait` goes on through the loss.
 */
const lostId = (r: JobRecord): string | null =>
  !r.watch && comesBack(r) && jobState(r, runnerAlive(r)) === "lost"
    ? `${r.id} lost ${r.rearmedAt ?? r.started}`
    : null;

/** The jobs of OWNER's started in CHECKOUT to wait on. */
function jobs({ unheard }: Scan, dir: string, owner: string, checkout: string | null): Thing[] {
  return readJobs(dir)
    .filter((r: JobRecord) => r.owner === owner && inCheckout(r, checkout))
    .map((r: JobRecord) => ({ r, lost: lostId(r), over: jobOver(r) }))
    .filter(({ r, lost, over }: { r: JobRecord; lost: string | null; over: boolean }) =>
      // Told lost already, a later look finds it running again. One lost for good has no end
      // of its own: its start stands for it.
      lost ? unheard(lost, 0) : unheard(r.id, over ? ms(r.ended) || ms(r.started) : 0),
    )
    .map(({ r, lost, over }: { r: JobRecord; lost: string | null; over: boolean }) => ({
      key: `job ${r.id}`,
      kind: "job" as const,
      ids: [r.id],
      title: `job ${r.id}${r.label ? ` (${r.label})` : ""}`,
      args: ["dispatch/job.ts", "wait", r.id],
      at: ms(r.started),
      over: over || lost !== null,
    }));
}

// ---- the children -------------------------------------------------------------------

function start(thing: Thing, env: Env, ended: () => void): Child {
  // A job's log is read from its file at the end, not through this pipe.
  const proc = spawn(process.execPath, [join(LOOPS, thing.args[0] as string), ...thing.args.slice(1)], {
    env,
    stdio: ["ignore", thing.kind === "job" ? "ignore" : "pipe", "pipe"],
  });
  const child: Child = { thing, proc, out: "", err: "", done: false, code: null };
  proc.stdout?.setEncoding("utf8").on("data", (d: string) => (child.out += d));
  proc.stderr?.setEncoding("utf8").on("data", (d: string) => (child.err += d));
  proc.on("error", (e: Error) => (child.err += e.message));
  // close, not exit: its output has been read to the end.
  proc.on("close", (code: number | null) => {
    child.done = true;
    child.code = code;
    ended();
  });
  return child;
}

/** CHILDREN sent TERM, then KILL after KILL_MS; resolves once each has ended. */
async function stop(children: Child[]): Promise<void> {
  const left = children.filter((c) => !c.done);
  for (const c of left) c.proc.kill("SIGTERM");
  await Promise.all(
    left.map(async (c) => {
      const kill = setTimeout(() => c.proc.kill("SIGKILL"), KILL_MS);
      if (!c.done) await new Promise((r) => c.proc.once("close", r));
      clearTimeout(kill);
    }),
  );
}

/** What an ended child told, or null when it told nothing (stopped in time, or failed). */
function resultOf({ thing, out, code, err }: Child, asksDir: string, jobDir: string | null): Result | null {
  if (thing.kind === "job") {
    const [id] = thing.ids as [string];
    const record = jobDir && readJob(jobDir, id);
    if (!record) return null;
    const lost = lostId(record);
    if (lost)
      return {
        title: `${thing.title} is lost: the dispatcher starts it again, and its end is told then`,
        text: err.trim(),
        heard: [lost],
      };
    if (!jobOver(record)) return null;
    const state = jobState(record, runnerAlive(record));
    const log = logPath(jobDir, id);
    return {
      title: `${thing.title} ${state === "lost" ? "is lost" : `ended, exit ${waitExitOf(record, state)}`}`,
      text: [...tailLines(log, TAIL_LINES), ...(err.trim() ? [err.trim()] : []), `log: ${log}`].join("\n"),
      heard: thing.ids,
    };
  }
  // A queued question's wait says first what the hub filed it as; all after it is the answer's.
  const queued = thing.kind === "ask" && /^(q\d+) is filed as (a\d+)(?:\n|$)/.exec(out);
  const renamed = queued && queued[1] === thing.ids[0] ? queued : null;
  const filed = renamed ? [renamed[2] as string] : [];
  const said = out.slice(renamed ? renamed[0].length : 0).trim();
  if (thing.kind === "ask") {
    const heard = [...thing.ids, ...filed];
    // The asker's own push: told, and still waiting for its answer.
    // Stopped just after it printed the line, it has a signal's code; an answer (0) may say anything.
    if (code === PUSH_YOURSELF || (code !== 0 && said.startsWith("Now send a PushNotification: ")))
      return { title: thing.title, text: said, heard: [] };
    if (said || code === 0) return { title: thing.title, text: said, heard };
    // Dismissed, or refused by the hub: over, with no answer.
    return code === 1 && overUnanswered(asksDir, heard.at(-1) as string)
      ? { title: thing.title, text: err.trim(), heard }
      : null;
  }
  // Its line that the session has ended is no message.
  if (code === WAIT_ENDED_EXIT) return null;
  return said ? { title: thing.title, text: said, heard: [] } : null;
}

/** Whether question ID is over with no answer: dismissed, or queued here and refused by the hub. */
function overUnanswered(asksDir: string, id: string): boolean {
  if (id.startsWith("q")) return queueEntries(asksDir).some((e) => e.id === id && e.refused != null);
  try {
    const ask = getAsk(asksDir, id);
    return Boolean(ask?.doneAt && !ask.answeredAt);
  } catch (e) {
    console.error(`wait any: ${id} can't be read: ${(e as Error).message}`);
    return false;
  }
}

// ---- the wait -----------------------------------------------------------------------

async function waitAny(main: string, timeoutS: number | null): Promise<number> {
  const env = process.env;
  const orphaned = orphanTest();
  const session = callerSession(main, env);
  if (!session || !isSessionName(session)) {
    console.error(
      `${toolCmd.prd}: wait any is a session's own wait, and this shell is no session's: wait on one thing with ask --wait <id> or job wait <id>`,
    );
    return 1;
  }
  const asksDir = (env.RISA_ASKS_DIR ||= join(main, ".loops", ".asks"));
  const record = readRecord(env.RISA_SESSIONS_DIR || sessionsDirOf(main), session);
  const file = join(main, ".loops", ".waits", `${session}.json`);
  const started = Date.now();
  let known = readHeard(file);
  if (!known) {
    known = { since: record?.started ?? new Date(started).toISOString(), heard: {} };
    writeHeard(file, known, started);
  }
  const { since, heard } = known;
  const scan: Scan = {
    session,
    asksDir,
    env,
    unheard: (id, end) => !(id in heard) && (!end || end >= Math.max(ms(since), Date.now() - HEARD_MS)),
  };
  const jobDir = jobsDir(env, process.cwd());
  const owner = callerOwner(env, process.cwd());
  const checkout = checkoutOf(process.cwd());

  let wake = (): void => {};
  /** Resolves at the next child's end, signal or orphaning, or after MS. */
  const next = (wait: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, Math.max(0, wait));
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  let signal: keyof typeof SIGNALS | null = null;
  for (const s of Object.keys(SIGNALS) as (keyof typeof SIGNALS)[])
    process.on(s, () => {
      signal ??= s;
      wake();
    });
  let alone = false;
  const look = setInterval(() => {
    alone ||= Boolean(orphaned?.());
    if (alone) wake();
  }, ORPHAN_MS);

  const children: Child[] = [];
  const running = () => children.filter((c) => !c.done);
  const begin = (thing: Thing) => children.push(start(thing, env, () => wake()));
  const standing = (kind: "messages" | "relay", title: string, args: string[]) =>
    begin({ key: kind, kind, ids: [], title, args, at: 0, over: false });
  const missed = new Set<string>();
  let readAll = true;
  let over = false;
  /** Starts a child for each thing not yet waited on, what is over first, then the oldest. */
  const find = async (): Promise<void> => {
    let asks: Thing[] = [];
    try {
      asks = await questions(scan, readAll);
      readAll = false;
    } catch (e) {
      if (!hubOut(e)) throw e;
      // The hub is down: its waits ride it out, and the next look reads all it missed.
      readAll = true;
    }
    // The wait ended while the hub was read: nothing more is started.
    if (over) return;
    const waited = new Set(children.map((c) => c.thing.key));
    const todo = [...asks, ...jobs(scan, jobDir, owner, checkout)]
      .filter((t) => !waited.has(t.key))
      .sort((a, b) => Number(b.over) - Number(a.over) || a.at - b.at);
    // What is over ends its child at once, so it needs no free place: it is never held back.
    const room = Math.max(
      MAX_CHILDREN - running().length,
      Math.min(MAX_CHILDREN, todo.filter((t) => t.over).length),
      0,
    );
    todo.slice(0, room).forEach(begin);
    for (const t of todo.slice(room).filter((t) => !missed.has(t.key))) {
      missed.add(t.key);
      console.error(
        `wait any: ${MAX_CHILDREN} waits run already, so this one doesn't yet wait on ${t.title}`,
      );
    }
  };

  const poll = Number(env.RISA_WAIT_ANY_POLL_MS) || 15_000;
  const deadline = timeoutS === null ? Infinity : started + timeoutS * 1000;
  let came: Child[] = [];
  let broke: unknown = null;
  try {
    standing("messages", "a message", ["asks/message.ts", "messages", "--wait", "--main", main]);
    if (session === "backlog" && (record ? record.kind === "backlog" : true))
      standing("relay", "other sessions' questions to relay", ["asks/ask.ts", "asks", "--watch"]);
    let lookAt = 0;
    let looking = false;
    let failed: { error: unknown } | null = null;
    while (!signal && !alone && !came.length && Date.now() < deadline) {
      // Beside the wait, never in its way: a hub that hangs holds up no timeout, signal or child.
      if (!looking && Date.now() >= lookAt) {
        looking = true;
        void find()
          .catch((error: unknown) => (failed = { error }))
          .finally(() => {
            looking = false;
            lookAt = Date.now() + poll;
            wake();
          });
      }
      await next(Math.min(looking ? Infinity : lookAt, deadline, Date.now() + poll) - Date.now());
      if (failed) throw (failed as { error: unknown }).error;
      came = children.filter((c) => c.done);
    }
    // What was over before this wait saw it is told with the first: its child is on its way out.
    const until = Date.now() + SETTLE_MS;
    while (!signal && !alone && came.length && Date.now() < until) {
      if (!running().some((c) => c.thing.over)) break;
      await next(until - Date.now());
    }
  } catch (e) {
    // What the children told by now is printed before this is thrown on.
    broke = e;
  }
  over = true;
  clearInterval(look);
  await stop(children);

  const results = children.map((c) => resultOf(c, asksDir, jobDir)).filter((r) => r !== null);
  for (const r of results) console.log(`== ${r.title}\n${r.text}\n`);
  if (broke) throw broke;
  if (signal) return SIGNALS[signal];
  if (alone) {
    console.error(
      "wait any: this wait's shell is gone, or it was started detached (`&`), so no session wakes on it: run it as a background task of the session (run_in_background)",
    );
    return WAIT_ENDED_EXIT;
  }
  const mail = children.find((c) => c.thing.kind === "messages");
  if (came.some((c) => c === mail) && mail?.code === WAIT_ENDED_EXIT) {
    // The messages' wait says why: the session has ended, had no record, or its own parent was lost.
    console.log([mail.out.trim(), mail.err.trim(), "wait any: it stops"].filter(Boolean).join("\n"));
    return WAIT_ENDED_EXIT;
  }
  const failed = came.filter((c) => !resultOf(c, asksDir, jobDir));
  for (const c of failed)
    console.error(
      `wait any: the wait on ${c.thing.title} failed (exit ${c.code ?? "by a signal"}): ${c.err.trim() || c.out.trim()}`,
    );
  if (results.length) {
    const now = Date.now();
    const at = new Date(now).toISOString();
    // Read again: another wait of this session may have written since.
    const latest = readHeard(file) ?? known;
    const told = Object.fromEntries(results.flatMap((r) => r.heard.map((id) => [id, at])));
    writeHeard(file, { since: latest.since, heard: { ...latest.heard, ...told } }, now);
    console.log(`Start the next wait: ${toolCmd.prd} wait any`);
  }
  if (failed.length) return 1;
  return results.length ? 0 : TIMED_OUT;
}

/** The command: `--main <main checkout>` first, as the front door gives it. */
async function run(argv: string[]): Promise<number> {
  const main = argv[0] === "--main" ? argv[1] : undefined;
  const rest = argv.slice(2);
  const timeout = rest[0] === "--timeout" ? Number(rest[1] || NaN) : null;
  if (!main || rest.length > (timeout === null ? 0 : 2) || (timeout !== null && !(timeout >= 0))) {
    console.error(`usage: ${toolCmd.prd} wait any [--timeout <s>]`);
    return 2;
  }
  return waitAny(main, timeout);
}

if (isMain(import.meta.url)) process.exitCode = await run(process.argv.slice(2));
