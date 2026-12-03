// Waits (RISA-1708): a job that checks a condition until it is met, then tells a role.
// A wait is a job record (job.mjs) with a `watch` field; its command is this module's
// `poll`, its follow-up this module's `tell`, and it is re-armed by the job tick
// (job-tick.mjs) whenever its runner is found gone. All pure but `poll`'s loop, the
// condition readers and `tell`'s write.
//
//   job-watch.mjs poll --for <condition> [-- <command…>]
//       checks the condition every POLL_MS (60 s) until met, each check limited to
//       CHECK_LIMIT_MS (5 min: one still running then is ended with its process group
//       and read as not met); a reader that throws is not met. Prints one line,
//       `wait met: <result>`, and exits 0. Run from the main checkout (the record's cwd).
//   job-watch.mjs tell <id>
//       the wait's follow-up: one message to its role's mailbox (in the record's main
//       checkout: `cwd`), then the `watch.toldAt` stamp; exits 1 when it couldn't write
//   job-watch.mjs told <session>
//       the live waits that will tell SESSION, one line each: id, condition, note (tabs)
//
// Conditions: `time:<when>` (HH:MM, an ISO time or +<n>m, as `job --at` reads them,
// fixed to an ISO time when declared) and `cmd -- <command>` (the command exits 0; its
// last output line is the result). Roles: `backlog` (the project's mailbox, which the
// coordinator reads while one is live, else the backlog session), `orchestrator:<topic>`
// (`prd-<topic>`), `planner:<topic>` (`plan-<topic>`).
//
// The record keeps `watch: { condition, tell, note, since }` (`since`: the declarer's
// head) and, for `orchestrator:<topic>` or a declarer on a slice branch, `topic`. The tell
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
import { readFileSync, realpathSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, storeNameOf } from "./config.mjs";
import { machineName } from "./home.mjs";
import {
  JobRefusal,
  exitOf,
  jobState,
  jobsDir,
  logPath,
  readRecord,
  readRecords,
  runnerAlive,
  settledOf,
  writeRecord,
} from "./job.mjs";
import { parseAt } from "./job-tick.mjs";
import { createMessage, sessionMailbox } from "./messages.mjs";

const SELF = fileURLToPath(import.meta.url);
/** How often a poll checks its condition. */
export const POLL_MS = 60_000;
/** How long one check may run before it is ended and read as not met. */
export const CHECK_LIMIT_MS = 5 * 60_000;
/** The line a met poll prints; the tell reads the result after it. */
export const RESULT_PREFIX = "wait met: ";
/** The longest result and note a message carries. */
const MAX_RESULT = 300;
const MAX_NOTE = 1000;
/** The condition forms, by kind (a refusal names them). */
const FORMS = { time: "time:<when>", cmd: "cmd -- <command>" };
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const USAGE =
  'usage: risa job watch --for <condition> --tell backlog|orchestrator:<topic>|planner:<topic> [--label L] [--note "<text>"] [-- <command…>]';

// ---- pure ----------------------------------------------------------------------

/** A command's words as one readable line (a word with a space or quote JSON-quoted). @param {string[]} words */
const shownCmd = (words) => words.map((w) => (w && !/[\s"'\\]/.test(w) ? w : JSON.stringify(w))).join(" ");

/**
 * A condition: `{ kind, value, cmd, text }`, TEXT its fixed form (a `time:` fixed to an
 * ISO time, so a second parse leaves it unchanged; `cmd` with its command shown). CMD is
 * the command after `--`, which only `cmd` takes. Throws a one-line JobRefusal.
 * @param {string} text @param {string[]} [cmd] @param {Date} [now]
 * @returns {{ kind: string, value: string, cmd: string[], text: string }}
 */
export function parseCondition(text, cmd = [], now = new Date()) {
  const t = String(text ?? "").trim();
  const kind = t === "cmd" ? "cmd" : t.includes(":") ? t.slice(0, t.indexOf(":")) : t;
  const value = t.slice(kind.length + 1);
  if (!Object.hasOwn(FORMS, kind))
    throw new JobRefusal(`unknown condition ${t || "(none)"}: give ${Object.values(FORMS).join(" or ")}`);
  if (kind !== "cmd" && cmd.length)
    throw new JobRefusal(`a command after -- belongs to --for cmd, not ${kind}`);
  if (kind === "cmd") {
    if (t !== "cmd") throw new JobRefusal(`--for ${t}: give --for cmd -- <command>`);
    if (!cmd.length) throw new JobRefusal("--for cmd: give the command after --");
    return { kind, value: "", cmd: [...cmd], text: `cmd -- ${shownCmd(cmd)}` };
  }
  const at = parseAt(value, now);
  if (!at) throw new JobRefusal(`--for ${t}: give time:HH:MM, time:<ISO time> or time:+<n>m`);
  return { kind, value: at, cmd: [], text: `time:${at}` };
}

/**
 * The session a role tells: `backlog` (its mailbox is the project's), `prd-<topic>`,
 * `plan-<topic>`. Throws a one-line JobRefusal on any other.
 * @param {string} role
 */
export function sessionOf(role) {
  const r = String(role ?? "").trim();
  if (r === "backlog") return "backlog";
  const m = /^(orchestrator|planner):(.+)$/.exec(r);
  if (m && NAME.test(m[2])) return `${m[1] === "orchestrator" ? "prd" : "plan"}-${m[2]}`;
  throw new JobRefusal(
    `unknown role ${r || "(none)"}: give backlog, orchestrator:<topic> or planner:<topic>`,
  );
}

/** A string quoted for bash. @param {string} s */
const shellQuote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * `job watch`'s arguments read: the poll's command line (the fixed condition on it), its
 * directory (MAIN, the main checkout), the follow-up (the tell), the default label (the
 * condition's kind), re-arm on, the record's `watch`, and `topic` for
 * `orchestrator:<topic>` or a declarer on a slice branch (BRANCH `slice/<topic>/<n>`).
 * HEAD, the declarer's commit, is `since`. Throws a one-line JobRefusal.
 * @param {string[]} args
 * @param {{ main: string, branch?: string | null, head?: string | null, now?: Date, node?: string }} ctx
 */
export function declare(
  args,
  { main, branch = null, head = null, now = new Date(), node = process.execPath },
) {
  /** @type {Record<string, string>} */ const opts = {};
  let i = 0;
  for (; i < args.length && args[i] !== "--"; i++) {
    const name = args[i].replace(/^--/, "");
    if (!["for", "tell", "label", "note"].includes(name) || !args[i].startsWith("--"))
      throw new JobRefusal(`unknown option ${args[i]}; ${USAGE}`);
    if (i + 1 >= args.length) throw new JobRefusal(`${args[i]} needs a value; ${USAGE}`);
    opts[name] = args[++i];
  }
  if (!opts.for || !opts.tell) throw new JobRefusal(`give --for and --tell; ${USAGE}`);
  const condition = parseCondition(opts.for, args.slice(i + 1), now);
  sessionOf(opts.tell);
  const role = opts.tell.trim();
  const orchestrator = /^orchestrator:(.+)$/.exec(role);
  const slice = /^slice\/(.+)\/\d+$/.exec(String(branch ?? ""));
  const topic = orchestrator?.[1] ?? slice?.[1] ?? null;
  const pollFor = condition.kind === "cmd" ? ["cmd", "--", ...condition.cmd] : [condition.text];
  return {
    cmd: [node, SELF, "poll", "--for", ...pollFor],
    cwd: main,
    then: `${shellQuote(node)} ${shellQuote(SELF)} tell "$RISA_JOB_ID"`,
    label: opts.label?.trim() || condition.kind,
    rearm: true,
    watch: { condition: condition.text, tell: role, note: opts.note?.trim() ?? "", since: head },
    ...(topic ? { topic } : {}),
  };
}

/**
 * Whether a record is a live wait: a watch record reading `running`, or `lost` (its
 * runner is gone and the tick is about to re-arm it), with no `watch.stopAsked`. STATE
 * is the record's read state (job.mjs jobState). The one rule for which waits are live.
 * @param {any} record @param {string} state
 */
export const live = (record, state) =>
  Boolean(record?.watch) && !record.watch.stopAsked && (state === "running" || state === "lost");

/**
 * Whether RECORD is a twin of DECLARED (declare's output): a live wait with the same
 * condition, role and note.
 * @param {any} record @param {string} state @param {{ watch: { condition: string, tell: string, note?: string } }} declared
 */
export const sameWatch = (record, state, declared) =>
  live(record, state) &&
  record.watch.condition === declared.watch.condition &&
  record.watch.tell === declared.watch.tell &&
  (record.watch.note ?? "") === (declared.watch.note ?? "");

/**
 * The ended waits nobody was told of: `done` or `failed` watch records with no
 * `watch.toldAt`, `stopAsked` or `tellGaveUp`, whose follow-up has settled or whose
 * runner is gone (ALIVE: the runner's liveness), so a tell still running is left alone.
 * @param {any[]} records @param {(record: any) => boolean} alive
 */
export const untold = (records, alive) =>
  records.filter(
    (r) =>
      r?.watch &&
      (r.state === "done" || r.state === "failed") &&
      !r.watch.toldAt &&
      !r.watch.stopAsked &&
      !r.watch.tellGaveUp &&
      (settledOf(r) || !alive(r)),
  );

/** A role's session, or null when it names none. @param {string} role */
const sessionOrNull = (role) => {
  try {
    return sessionOf(role);
  } catch {
    return null;
  }
};

/**
 * The live waits whose role resolves to SESSION. STATEOF reads a record's state.
 * @param {any[]} records @param {string} session @param {(record: any) => string} [stateOf]
 */
export const told = (records, session, stateOf = (r) => jobState(r, runnerAlive(r))) =>
  records.filter((r) => r?.watch && sessionOrNull(r.watch.tell) === session && live(r, stateOf(r)));

/** A text cut to MAX characters. @param {string} s @param {number} max */
const cut = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/**
 * The message a tell writes for an ended record, or null for one that tells nothing.
 * @param {any} record @param {string} result
 */
export function tellText(record, result) {
  const note = record.watch?.note ? ` ${cut(record.watch.note, MAX_NOTE)}` : "";
  const label = record.label || "wait";
  if (record.state === "done")
    return `wait ${record.id} (${label}) ended: ${cut(result, MAX_RESULT)}.${note}`;
  if (record.state === "failed")
    return `wait ${record.id} (${label}) failed (exit ${exitOf(record)}): risa job show ${record.id}.${note}`;
  return null;
}

/** The result a poll printed in its log, or null. @param {string} log */
export function resultOf(log) {
  const lines = String(log ?? "").split("\n");
  for (let k = lines.length - 1; k >= 0; k--)
    if (lines[k].startsWith(RESULT_PREFIX)) return lines[k].slice(RESULT_PREFIX.length).trim();
  return null;
}

const STORE_ID = /^wait:([A-Za-z0-9][A-Za-z0-9._-]*):([0-9a-f]+)$/;

/**
 * Whether MESSAGE is a local wait's: marked `via: "wait"`, its storeId `wait:<id>:<key>`
 * naming a watch record READRECORD finds with that `watch.tellKey`. Another project's
 * message can't know a local key.
 * @param {any} message @param {(id: string) => any} readRecordOf
 */
export function waitMessage(message, readRecordOf) {
  if (message?.via !== "wait") return false;
  const m = STORE_ID.exec(String(message.storeId ?? ""));
  if (!m) return false;
  const record = readRecordOf(m[1]);
  return Boolean(record?.watch?.tellKey) && record.watch.tellKey === m[2];
}

// ---- the poll ------------------------------------------------------------------

/** @typedef {(cond: { kind: string, value: string, cmd: string[], text: string }, ctx: { signal: AbortSignal, now: () => number, cwd: string }) => Promise<string | null> | string | null} Reader */

/** `time`: met once its time has come; the result is the time. @type {Reader} */
const timeMet = (cond, { now }) => (now() >= Date.parse(cond.value) ? cond.value : null);

/**
 * `cmd`: runs the command in its own process group in CWD; met on exit 0, the result its
 * last output line. An abort ends the group and reads as not met.
 * @type {Reader}
 */
const cmdMet = (cond, { signal, cwd }) =>
  new Promise((resolve) => {
    let out = "";
    const child = spawn(cond.cmd[0], cond.cmd.slice(1), {
      cwd,
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // the group is gone
      }
      resolve(null);
    };
    signal.addEventListener("abort", kill, { once: true });
    child.stdout?.on("data", (d) => {
      out = (out + d).slice(-65_536);
    });
    child.on("error", () => resolve(null));
    child.on("close", (code) => {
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

/** The readers by condition kind. */
export const READERS = { time: timeMet, cmd: cmdMet };

/**
 * One check: the reader's result, or null when it throws or runs past LIMITMS (then its
 * signal aborts, ending its work).
 * @param {Reader} reader @param {any} cond @param {{ now: () => number, cwd: string, limitMs: number, onAbort?: (abort: () => void) => void }} o
 */
async function check(reader, cond, { now, cwd, limitMs, onAbort }) {
  const ac = new AbortController();
  onAbort?.(() => ac.abort());
  /** @type {NodeJS.Timeout | undefined} */ let timer;
  const limit = new Promise((resolve) => {
    timer = setTimeout(() => {
      ac.abort();
      resolve(null);
    }, limitMs);
  });
  try {
    const run = (async () => reader(cond, { signal: ac.signal, now, cwd }))().catch(() => null);
    return await Promise.race([run, limit]);
  } finally {
    clearTimeout(timer);
    onAbort?.(() => {});
  }
}

/**
 * The poll: checks COND every INTERVALMS until met, then prints the result line and
 * returns 0. READERS, NOW, SLEEP and LIMITMS are injected for tests; ONABORT is handed
 * the running check's abort (the CLI ends it on a signal).
 * @param {{ kind: string, value: string, cmd: string[], text: string }} cond
 * @param {{ readers?: Record<string, Reader>, now?: () => number, sleep?: (ms: number) => Promise<void>, out?: (s: string) => void, cwd?: string, intervalMs?: number, limitMs?: number, onAbort?: (abort: () => void) => void }} [o]
 */
export async function poll(cond, o = {}) {
  const reader = (o.readers ?? READERS)[cond.kind];
  if (!reader) throw new JobRefusal(`no reader for ${cond.kind}`);
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const out = o.out ?? ((s) => process.stdout.write(s));
  const opts = { now, cwd: o.cwd ?? process.cwd(), limitMs: o.limitMs ?? CHECK_LIMIT_MS, onAbort: o.onAbort };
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

/** This project's name: its config's store name, else its main checkout's folder. @param {string} main @param {Record<string, string | undefined>} env */
const projectOf = (main, env) => {
  try {
    return storeNameOf(loadConfig({ env }).config);
  } catch {
    return basename(main);
  }
};

/**
 * The tell: for an ended wait (done or failed; not stopped, stop-stamped, given up or
 * already told), one message `via: "wait"` into its role's session mailbox in the
 * record's main checkout (its `cwd`), then the `watch.toldAt` stamp. The key is written
 * on the record first and kept across tries, so a second try after a crash between the
 * message and the stamp writes no second message. Returns the message written, or null.
 * Reads no session name or mailbox path from the environment.
 * @param {string} id
 * @param {{ dir: string, now?: () => number, key?: () => string, project?: string, machine?: string, env?: Record<string, string | undefined> }} o
 */
export function tell(
  id,
  { dir, now = Date.now, key = () => randomBytes(8).toString("hex"), project, machine, env = process.env },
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
    } catch {
      // no log: no result line
    }
    result = resultOf(log) ?? "(no result line)";
  }
  const text = tellText(record, result ?? "");
  if (!text) return null;
  const tellKey = w.tellKey || key();
  if (!w.tellKey || w.result !== result)
    writeRecord(dir, { ...record, watch: { ...w, tellKey, ...(result == null ? {} : { result }) } });
  const message = createMessage(sessionMailbox(main, session, {}), {
    from: { project: project ?? projectOf(main, env), machine: machine ?? machineName(env), session: "wait" },
    to: session,
    text,
    storeId: `wait:${id}:${tellKey}`,
    via: "wait",
    now: now(),
  });
  const after = readRecord(dir, id) ?? record;
  writeRecord(dir, { ...after, watch: { ...after.watch, tellKey, toldAt: new Date(now()).toISOString() } });
  return message;
}

// ---- CLI ---------------------------------------------------------------------

/** Reads `poll`'s arguments: `--for <condition> [-- <command…>]`. @param {string[]} args */
function pollArgs(args) {
  if (args[0] !== "--for" || args.length < 2)
    throw new JobRefusal("usage: job-watch.mjs poll --for <condition> [-- <command…>]");
  const rest = args.slice(2);
  if (rest.length && rest[0] !== "--") throw new JobRefusal(`unknown argument ${rest[0]}`);
  return parseCondition(args[1], rest.slice(1));
}

/** Runs the poll as a process: a TERM or INT ends the running check's group, then itself. @param {string[]} args */
async function pollMain(args) {
  const cond = pollArgs(args);
  let abort = () => {};
  for (const sig of /** @type {NodeJS.Signals[]} */ (["SIGTERM", "SIGINT", "SIGHUP"]))
    process.once(sig, () => {
      abort();
      process.kill(process.pid, sig);
    });
  return poll(cond, { onAbort: (a) => (abort = a) });
}

/** @param {string[]} argv @returns {Promise<number>} */
async function main(argv) {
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
  throw new JobRefusal(
    "usage: job-watch.mjs poll --for <condition> [-- <command…>] | tell <id> | told <session>",
  );
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(SELF);
  } catch {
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
