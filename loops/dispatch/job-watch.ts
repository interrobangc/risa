// Waits (RISA-1708): a job that checks a condition until it is met, then tells a role.
// A wait is a job record (job.mjs) with a `watch` field; its command is this module's
// `poll`, its follow-up this module's `tell`, and it is re-armed by the job tick
// (job-tick.mjs) whenever its runner is found gone. All pure but `poll`'s loop, the
// condition readers and `tell`'s write.
//
// The pure rules (declare, the role table, live, sameWatch, untold, told, the message
// text) are job-watch-rules.mjs's, re-exported here.
//
//   job-watch.ts poll [--since <sha>] [--cwd <dir>] --for <condition> [-- <command…>]
//       checks the condition every POLL_MS (60 s) until met, each check limited to
//       CHECK_LIMIT_MS (5 min: one still running then is ended with its process group
//       and read as not met); a reader that throws is not met. Prints one line,
//       `wait met: <result>`, and exits 0. Run from the main checkout (the record's cwd);
//       `--cwd`, a `cmd` wait's declaring worktree, is where its checks run (RISA-2418).
//       RISA_WATCH_POLL_MS replaces POLL_MS (tests).
//   job-watch.ts tell <id>
//       the wait's follow-up: one message to its role's mailbox (in the record's main
//       checkout: `cwd`), then the `watch.toldAt` stamp; exits 1 when it couldn't write
//   job-watch.ts told <session>
//       the live waits that will tell SESSION, one line each: id, condition, note (tabs)
//
// Conditions: `time:<when>` (HH:MM, an ISO time or +<n>m, as `job --at` reads them,
// fixed to an ISO time when declared), `cmd -- <command>` (the command exits 0; its
// last output line is the result), and `commit:<text>`, `ci:<sha>` and `review:<topic>`
// (dispatch/job-watch-conditions.ts; the poll's `--since` is the declarer's head, for `commit`). Roles: `backlog` (the project's mailbox, which the
// coordinator reads while one is live, else the backlog session; a wait the main backlog
// session declared, its record's owner `backlog`, wakes the backlog session's own folder
// instead while that session is live: messages.mjs backlogMailbox, RISA-1761),
// `orchestrator:<topic>` (`prd-<topic>`), `planner:<topic>` (`plan-<topic>`).
//
// The record keeps `watch: { condition, tell, note, since, checkout }` (`since`: the
// declarer's head; `checkout`: its worktree's top) and, for `orchestrator:<topic>` or a declarer on a slice branch, `topic`. The tell
// adds `watch.tellKey` (random, kept across tries: the message's storeId is
// `wait:<id>:<tellKey>`, so a retry writes no second message and only a local wait's
// message carries a key a local record holds), `watch.result` and `watch.toldAt`. Other
// slices add `watch.stopAsked` (job stop) and `watch.tellGaveUp` (the tick).
//
// `poll` and `tell` read neither RISA_SESSION_NAME nor RISA_MESSAGES_DIR: both work from
// the record's main checkout, so a re-armed wait (the dispatcher's environment) behaves
// as its first runner (the declarer's) did.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { branchKinds, loadConfig, storeNameOf } from "../config/config.mjs";
import { machineName } from "../fleet/home.mjs";
import { JobRefusal, exitOf, jobsDir, logPath, readRecord, readRecords, writeRecord } from "./job.mjs";
import {
  RESULT_PREFIX,
  live,
  parseCondition,
  resultOf,
  sameWatch,
  sessionOf,
  told,
  untold,
  waitMessage,
  declare,
} from "./job-watch-rules.mjs";
import { deliverLocal } from "../asks/message.mjs";
import { backlogMailbox, listMessages, mailboxDir, movedBox, sessionMailbox } from "../asks/messages.mjs";
import { headOf } from "../shared/is-main.mjs";
import { ciMet, commitMet, reviewMet, reviewRunner, runner } from "./job-watch-conditions.ts";

const SELF = fileURLToPath(import.meta.url);
const require = createRequire(import.meta.url);
/** How often a poll checks its condition. */
export const POLL_MS = 60_000;
/** How long one check may run before it is ended and read as not met. */
export const CHECK_LIMIT_MS = 5 * 60_000;
/** The longest result and note a message carries. */
const MAX_RESULT = 300;
const MAX_NOTE = 1000;

export {
  RESULT_PREFIX,
  declare,
  live,
  parseCondition,
  resultOf,
  sameWatch,
  sessionOf,
  told,
  untold,
  waitMessage,
};

// ---- the poll ------------------------------------------------------------------

export type Reader = (
  cond: { kind: string; value: string; cmd: string[]; text: string },
  ctx: {
    signal: AbortSignal;
    now: () => number;
    cwd: string;
    since: string | null;
    seen: Record<string, any>;
    /** When this check's limit runs out (epoch ms): a reader's synchronous lookups stop there (RISA-1872). */
    deadline: number;
  },
) => Promise<string | null> | string | null;

/** `time`: met once its time has come; the result is the time. */
const timeMet: Reader = (cond, { now }) => (now() >= Date.parse(cond.value) ? cond.value : null);

/**
 * `cmd`: runs the command in its own process group in CWD; met on exit 0, the result its
 * last output line. An abort ends the group and reads as not met. A CWD that is gone (a
 * removed declaring worktree) runs it in the process's own folder, the main checkout.
 */
const cmdMet: Reader = (cond, { signal, cwd }) =>
  new Promise<string | null>((resolve) => {
    let out = "";
    const child = spawn(cond.cmd[0], cond.cmd.slice(1), {
      cwd: existsSync(cwd) ? cwd : process.cwd(),
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // fallback: the group is gone
      }
      resolve(null);
    };
    signal.addEventListener("abort", kill, { once: true });
    child.stdout?.on("data", (d: Uint8Array) => {
      out = (out + d).slice(-65_536);
    });
    child.on("error", () => resolve(null));
    child.on("close", (code: number | null) => {
      signal.removeEventListener("abort", kill);
      if (code !== 0) return resolve(null);
      const last = out
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .pop();
      resolve(last ?? "exit 0");
    });
  });

/** `commit`: dispatch/job-watch-conditions.ts's commitMet, with git run in CWD. */
const commitReader: Reader = (cond, { signal, cwd, since }) =>
  commitMet(cond.value, {
    git: (args) => runner("git", args, { cwd, signal }),
    trunk: branchKinds().trunk,
    since,
  });

type IoResult = { ok: boolean; out: string; err?: string };
type CiIo = {
  gh: (args: string[], timeoutMs?: number) => IoResult;
  git: (args: string[], input?: string, timeoutMs?: number) => IoResult;
  [k: string]: any;
};

/** What an out-of-time lookup returns: not ok, so a lookup reads it as "can't read". */
const OUT_OF_TIME = { ok: false, out: "", err: "the check's limit ran out" };

/**
 * IO with its `gh` and `git` bounded by DEADLINE (RISA-1872): both are synchronous
 * (spawnSync), so the check's timer can't fire while one hangs. Each call gets at most
 * the time left (or the caller's smaller timeout); once none is left, or SIGNAL has
 * aborted, it returns not ok without spawning.
 */
export function withDeadline<T extends CiIo>(
  io: T,
  { deadline, now, signal }: { deadline: number; now: () => number; signal?: AbortSignal },
): T {
  const left = () => (signal?.aborted ? 0 : deadline - now());
  return {
    ...io,
    gh: (args: string[], t?: number) => {
      const l = left();
      return l <= 0 ? { ...OUT_OF_TIME } : io.gh(args, Math.min(t ?? Infinity, l));
    },
    git: (args: string[], input?: string, t?: number) => {
      const l = left();
      return l <= 0 ? { ...OUT_OF_TIME } : io.git(args, input, Math.min(t ?? Infinity, l));
    },
  };
}

/** ciMet's lookups: ci-runs.mjs's (RUNS) over IO. */
export const ciLookups = (io: CiIo, runs: typeof import("../../ci/ci-runs.mjs")) => ({
  findVerdict: (r: { sha: string }) => runs.findVerdict(r, io as any),
  findTrunkVerdict: (r: { sha: string }) => runs.findTrunkVerdict(r, io as any),
  commitRuns: (s: string) => runs.commitRuns(io as any, s),
});

/**
 * `ci`: ciMet over ci-runs.mjs's lookups on the real Io (quiet) bounded by the check's
 * deadline (withDeadline), a short SHA expanded in CWD.
 */
const ciReader: Reader = async (cond, { signal, cwd, now, deadline }) => {
  let sha = cond.value;
  if (sha.length < 40) {
    const r = await runner("git", ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`], { cwd, signal });
    if (r.code !== 0) return null;
    sha = r.out.trim();
  }
  const [{ realIo }, runs] = await Promise.all([
    import("../../ci/ci-io.mjs"),
    import("../../ci/ci-runs.mjs"),
  ]);
  const io = withDeadline({ ...realIo(), log: () => {} }, { deadline, now, signal });
  return ciMet(sha, ciLookups(io, runs));
};

/** `review`: reviewMet with the review script run in CWD; SEEN is the poll's. */
const reviewReader: Reader = (cond, { signal, cwd, seen }) =>
  reviewMet(cond.value, reviewRunner({ cwd, signal }), seen);

/** The readers by condition kind. */
export const READERS = {
  time: timeMet,
  cmd: cmdMet,
  commit: commitReader,
  ci: ciReader,
  review: reviewReader,
};

/**
 * One check: the reader's result, or null when it throws or runs past LIMITMS (then its
 * signal aborts, ending its work).
 */
async function check(
  reader: Reader,
  cond: any,
  {
    now,
    cwd,
    since,
    seen,
    limitMs,
    onAbort,
  }: {
    now: () => number;
    cwd: string;
    since: string | null;
    seen: Record<string, any>;
    limitMs: number;
    onAbort?: (abort: () => void) => void;
  },
) {
  const ac = new AbortController();
  onAbort?.(() => ac.abort());
  const deadline = now() + limitMs;
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      ac.abort();
      resolve(null);
    }, limitMs);
  });
  try {
    const run = (async () => reader(cond, { signal: ac.signal, now, cwd, since, seen, deadline }))().catch(
      () => null,
    );
    return await Promise.race([run, limit]);
  } finally {
    clearTimeout(timer);
    onAbort?.(() => {});
  }
}

/**
 * The poll: checks COND every INTERVALMS until met, then prints the result line and
 * returns 0. READERS, NOW, SLEEP and LIMITMS are injected for tests; ONABORT is handed
 * the running check's abort (the CLI ends it on a signal). SINCE is the declarer's head
 * (`commit`); every check gets one SEEN object, this run's alone (`review`'s count).
 */
export async function poll(
  cond: { kind: string; value: string; cmd: string[]; text: string },
  o: {
    readers?: Record<string, Reader>;
    since?: string | null;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
    out?: (s: string) => void;
    cwd?: string;
    intervalMs?: number;
    limitMs?: number;
    onAbort?: (abort: () => void) => void;
  } = {},
) {
  const reader = (o.readers ?? (READERS as Record<string, Reader>))[cond.kind];
  if (!reader) throw new JobRefusal(`no reader for ${cond.kind}`);
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const out = o.out ?? ((s: string) => process.stdout.write(s));
  const opts = {
    now,
    cwd: o.cwd ?? process.cwd(),
    since: o.since ?? null,
    seen: {},
    limitMs: o.limitMs ?? CHECK_LIMIT_MS,
    onAbort: o.onAbort,
  };
  for (;;) {
    const result = await check(reader, cond, opts);
    if (typeof result === "string") {
      out(`${RESULT_PREFIX}${result.replace(/\s+/g, " ").trim()}\n`);
      return 0;
    }
    await sleep(o.intervalMs ?? POLL_MS);
  }
}

// ---- the tell ------------------------------------------------------------------

/** This project's name: its config's store name, else its main checkout's folder. */
const projectOf = (main: string, env: Record<string, string | undefined>) => {
  try {
    return storeNameOf(loadConfig({ env }).config);
  } catch (e) {
    console.error(
      `job-watch.ts: couldn't load the config for the project name: ${e instanceof Error ? e.message : String(e)}`,
    );
    return basename(main);
  }
};

/**
 * Whether the main backlog session is live in MAIN's records (coordinator-live.mjs
 * backlogLiveIn). Loaded when first used, as job-agent.mjs loads sessions.mjs: a copy of
 * the job modules without it has none, so the wake goes to the project mailbox.
 */
const backlogLive = (main: string) => {
  try {
    const mod: typeof import("../sessions/coordinator-live.mjs") = require("../sessions/coordinator-live.mjs");
    return mod.backlogLiveIn(join(main, ".loops", ".sessions"));
  } catch (e) {
    // fallback: a copy of the job modules without coordinator-live.mjs has no backlog session
    if ((e as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND")
      console.error(
        `job-watch.ts: couldn't tell whether the backlog session is live: ${e instanceof Error ? e.message : String(e)}`,
      );
    return false;
  }
};

/**
 * The mailbox a wait's wake goes to in MAIN: its role's session mailbox, but for a
 * `backlog` wait the main backlog session declared (its record's owner `backlog`) the
 * backlog session's own folder while that session is live (RISA-1761).
 */
const tellBox = (main: string, session: string, owner: unknown) =>
  session === "backlog" && owner === "backlog" && backlogLive(main)
    ? backlogMailbox(main)
    : roleBox(main, session);

/** A role's session mailbox in MAIN, `backlog`'s the project mailbox (sessionMailbox names its own folder). */
const roleBox = (main: string, session: string) =>
  session === "backlog" ? mailboxDir(main) : sessionMailbox(main, session, {});

/**
 * Whether a `backlog` wake from a backlog-owned wait is already in either of the pair's
 * folders (the backlog session's own and the project mailbox), done ones too (RISA-2210):
 * a try that wrote into one, then crashed before the stamp, finds it whichever folder the
 * backlog session's liveness picks now. Every other tell has one folder: false. So does a
 * moved checkout (movedBox): the row's id is the wait's own, so a second try writes nothing.
 */
const toldElsewhere = (main: string, session: string, owner: unknown, storeId: string, now: number) =>
  session === "backlog" &&
  owner === "backlog" &&
  !movedBox(mailboxDir(main)) &&
  [backlogMailbox(main), roleBox(main, session)].some((box) =>
    listMessages(box, { now, done: true }).some((m: any) => m.storeId === storeId),
  );

/** A text cut to MAX characters, never inside one. */
const cut = (s: string, max: number) => (s.length > max ? `${headOf(s, max - 1)}…` : s);

/** The message a tell writes for an ended record, or null for one that tells nothing. */
function tellText(record: any, result: string): string | null {
  const note = record.watch?.note ? ` ${cut(record.watch.note, MAX_NOTE)}` : "";
  const label = record.label || "wait";
  if (record.state === "done")
    return `wait ${record.id} (${label}) ended: ${cut(result, MAX_RESULT)}.${note}`;
  if (record.state === "failed")
    return `wait ${record.id} (${label}) failed (exit ${exitOf(record)}): risa job show ${record.id}.${note}`;
  return null;
}

/**
 * The tell: for an ended wait (done or failed; not stopped, stop-stamped, given up or
 * already told), one message `via: "wait"` into its role's mailbox (tellBox) in the
 * record's main checkout (its `cwd`), then the `watch.toldAt` stamp. The key is written
 * on the record first and kept across tries, so a second try after a crash between the
 * message and the stamp writes no second message, in either backlog folder (toldElsewhere).
 * Returns the message written, or null.
 * Reads no session name or mailbox path from the environment.
 */
export function tell(
  id: string,
  {
    dir,
    now = Date.now,
    key = () => randomBytes(8).toString("hex"),
    project,
    machine,
    env = process.env,
  }: {
    dir: string;
    now?: () => number;
    key?: () => string;
    project?: string;
    machine?: string;
    env?: Record<string, string | undefined>;
  },
) {
  const record = readRecord(dir, id);
  if (!record) throw new JobRefusal(`no job ${id}`);
  const w = record.watch;
  if (!w) throw new JobRefusal(`job ${id} is not a wait`);
  if (w.toldAt || w.stopAsked || w.tellGaveUp) return null;
  if (record.state !== "done" && record.state !== "failed") return null;
  const main = record.cwd;
  const session = sessionOf(w.tell);
  let result = w.result;
  if (record.state === "done" && result == null) {
    let log = "";
    try {
      log = readFileSync(logPath(dir, id), "utf8");
    } catch (e) {
      // fallback: no log: no result line
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(
          `job-watch.ts: couldn't read the log of ${id}: ${e instanceof Error ? e.message : String(e)}`,
        );
    }
    result = resultOf(log) ?? "(no result line)";
  }
  const text = tellText(record, result ?? "");
  if (!text) return null;
  const tellKey = w.tellKey || key();
  if (!w.tellKey || w.result !== result)
    writeRecord(dir, { ...record, watch: { ...w, tellKey, ...(result == null ? {} : { result }) } });
  const storeId = `wait:${id}:${tellKey}`;
  const message = toldElsewhere(main, session, record.owner, storeId, now())
    ? null
    : deliverLocal(
        tellBox(main, session, record.owner),
        {
          from: {
            project: project ?? projectOf(main, env),
            machine: machine ?? machineName(env),
            session: "wait",
          },
          to: session,
          text,
          storeId,
          via: "wait",
          now: now(),
        },
        { env },
      );
  const after = readRecord(dir, id) ?? record;
  writeRecord(dir, { ...after, watch: { ...after.watch, tellKey, toldAt: new Date(now()).toISOString() } });
  return message && { to: session, ...message };
}

// ---- CLI ---------------------------------------------------------------------

const POLL_USAGE = "job-watch.ts poll [--since <sha>] [--cwd <dir>] --for <condition> [-- <command…>]";

/**
 * Reads `poll`'s arguments: `[--since <sha>] [--cwd <dir>] --for <condition> [-- <command…>]`.
 * No `--cwd` (a record from before RISA-2418) polls in the process's own folder.
 */
function pollArgs(argv: string[]) {
  let since: string | null = null;
  let cwd: string | undefined;
  let args = argv;
  if (args[0] === "--since" && args[1]) [since, args] = [args[1], args.slice(2)];
  if (args[0] === "--cwd" && args[1]) [cwd, args] = [args[1], args.slice(2)];
  if (args[0] !== "--for" || args.length < 2) throw new JobRefusal(`usage: ${POLL_USAGE}`);
  const rest = args.slice(2);
  if (rest.length && rest[0] !== "--") throw new JobRefusal(`unknown argument ${rest[0]}`);
  return { cond: parseCondition(args[1], rest.slice(1)), since, cwd };
}

/** Runs the poll as a process: a TERM or INT ends the running check's group, then itself. */
async function pollMain(args: string[]) {
  const { cond, since, cwd } = pollArgs(args);
  let abort = () => {};
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as NodeJS.Signals[])
    process.once(sig, () => {
      abort();
      process.kill(process.pid, sig);
    });
  const every = Number(process.env.RISA_WATCH_POLL_MS);
  return poll(cond, {
    since,
    ...(cwd ? { cwd } : {}),
    onAbort: (a) => (abort = a),
    ...(every > 0 ? { intervalMs: every } : {}),
  });
}

/** The CLI: `poll`, `tell` or `told` (exported for the tests). */
export async function main(argv: string[]): Promise<number> {
  const [sub, ...args] = argv;
  if (sub === "poll") return pollMain(args);
  if (sub === "tell" && args[0]) {
    const m = tell(args[0], { dir: jobsDir(process.env, process.cwd()) });
    console.log(m ? `told ${m.to}: ${m.id}` : `wait ${args[0]}: nothing to tell`);
    return 0;
  }
  if (sub === "told" && args[0]) {
    for (const r of told(readRecords(jobsDir(process.env, process.cwd())), args[0]))
      console.log([r.id, r.watch.condition, r.watch.note ?? ""].join("\t"));
    return 0;
  }
  throw new JobRefusal(`usage: ${POLL_USAGE} | tell <id> | told <session>`);
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(SELF);
  } catch {
    // fallback: no real file at argv[1]: this module was imported, not run
    return false;
  }
};

if (isMain())
  main(process.argv.slice(2)).then(
    (code) => process.stdout.write("", () => process.exit(code)),
    (e) => {
      console.error(`job-watch: ${e instanceof JobRefusal ? e.message : (e?.stack ?? e)}`);
      process.exit(1);
    },
  );
