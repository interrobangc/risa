// A session's run file (realtime-chat-courier-1): what phone chat needs to know of one launch of a session, kept
// by its hand (chat-hand.ts, inside the session), the machine's courier, and whoever is about to end it. Which
// conversation the launch holds, whether a turn is open, the takes under way, the messages the open turn
// holds, and what may never have been answered. No message's text is ever here.
//
// A session's folder is `.loops/.chat/<name>/`:
//   <launch>.json     the run file: LAUNCH is the launch's id, or a tab's pid
//   <launch>.bound    there while the launch has a conversation: the hook's shell reads it, starting no node
//   <launch>.asking   there while a question is open in it (the same)
//   <launch>.*.giving a token whose text a hand is about to print; `.given` once it is out (chat-hand.sh)
//   <launch>.stops    how many Stops in a row went on with mail; the shell deletes it at any tool call
//   mail              the flag the courier raises while mail waits for the name
//   lock              guards every change here. It is never held across a call to the hub: a take is begun,
//                     then made, then settled, and one whose answer was lost is told apart by its token.
//
// A message is `claimed` while the open turn holds it. The turn's own Stop clears it, when its text went out; any
// other end of that turn (cut off, a restart, a process gone), or a hand gone before it printed, moves it to `left`, which the courier tells as "may not have been
// answered". So nothing here is ever dropped unsaid.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { STALE_MS, withLock } from "../shared/lock.ts";
import { sessionPidFor } from "./heartbeat.ts";
import { pidLive, rotatingNow } from "./liveness.ts";
import { launchOf, processIdOf, readRecord } from "./record.ts";
import type { SessionRecord } from "./record.ts";

/** A conversation the launch held before a clear, or its own in the file it was in before, not yet read to its end. */
export type EarlierLog = { conversation: string; transcript: string };
/**
 * A turn that ended with an answer: what it SAID as a hash (providers' saidAtStop), kept until the answer is found in
 * the conversation's file. ENTRY, once it is settled: the message that is it, or null, none was.
 */
export type StopNote = {
  id: string;
  conversation: string;
  turn: string | null;
  at: number;
  said: string;
  entry?: string | null;
};

/** How long a run being closed takes no mail: one still there after was never ended. */
const CLOSED_TO_MAIL_MS = 5 * 60_000;
/** A take older than this has no hand waiting for it: the hook's own limit. */
export const HAND_GONE_MS = 10_000;
/** How long a text its program has is waited for: under a long tool call it enters the conversation only after it. */
export const HELD_MS = 60 * 60_000;
/**
 * How much longer a look leaves such a text alone: its hand ends the wait itself, and one that died just before has the
 * time to be started again and hear that the text is in the conversation after all.
 */
export const HAND_BACK_MS = 60_000;
/** An open question older than this no longer counts: one dismissed may leave no event. */
const ASKING_MS = 60 * 60_000;
/** How long a launch may go without a record of its own. */
const STARTING_MS = 10 * 60_000;
/** Claude Code ends a turn whose Stop hooks went on this many times in a row. */
export const MAX_STOPS = 8;
/** The longest a change waits for the lock: less than the hook's own limit. */
const LOCK_WAIT_MS = 5_000;
/** A wait that outlasts the lock of a holder that was killed. */
export const PAST_STALE_MS = STALE_MS + LOCK_WAIT_MS;
/** A wait of none: the lock is tried once. */
export const NO_WAIT = -1;
/** The lock stayed held. */
export class ChatBusy extends Error {}

/** The folder of phone chat's files, beside the records'. */
export const CHAT_FOLDER = ".chat";

/** A run, by its session's records folder and name, and the launch's id. */
export type Run = { sessions: string; name: string; launch: string };
export type ChatOwner = { project: string; name: string };
/** BAD: those of its messages whose signature is bad, until the hub has them rejected. */
type Take = { at: number; gaveUp?: true; bad?: string[] };
/** HELD: since when its text is with the program, which hasn't said yet that it is in the conversation. */
type Claim = { id: string; token: string; at: number; held?: number };
export type RunFile = {
  v: 1;
  /** When the file was made. */
  made: number;
  /** The program the launch runs, by its id; none: the default one, or a release before this field made it. */
  program?: string;
  /** Null while the launch is only reserved. */
  conversation: string | null;
  /** The pid the launch's record named when the conversation was bound; null: it had none yet. */
  pid: number | null;
  /** Whose the conversation is on the hub: null: not asked yet; "ours"; or the other name's. */
  owner: null | "ours" | ChatOwner;
  transcript: string | null;
  socket: string | null;
  turn: { id: string | null; at: number } | null;
  asking: { call: string | null; at: number } | null;
  takes: Record<string, Take>;
  /** A list: an id is the sender's own word, which no object's key is safe for. */
  claimed: Claim[];
  left: string[];
  closing: number | null;
  /** When an ask to end it was last told to wait; null: the last one wasn't. */
  waited: number | null;
  /** What is still to be read (chat-logs.ts); a release before them wrote neither. */
  earlier?: EarlierLog[];
  stops?: StopNote[];
};
/** What a hook's event says of itself. */
export type HandEvent = {
  /** The conversation it is from, its transcript, and the socket of the process it runs in. */
  conversation: string | null;
  transcript?: string | null;
  socket: string | null;
  /** The process, for a program with no socket: it tells one started again, as the socket does for the others. */
  pid?: number;
};

const folderOf = (sessions: string, name: string) => join(dirname(sessions), CHAT_FOLDER, name);
const fileOf = (run: Run, ext = "json") => join(folderOf(run.sessions, run.name), `${run.launch}.${ext}`);
/** The flag that says mail waits for NAME. */
export const mailFlag = (sessions: string, name: string) => join(folderOf(sessions, name), "mail");

/** The run ENV's session is, or null: a tab's by its pid, which a tab opened from a background session has beside that one's id. */
export function runOf(env: NodeJS.ProcessEnv): Run | null {
  const { RISA_SESSIONS_DIR: sessions, RISA_SESSION_NAME: name } = env;
  const launch = env.RISA_SESSION_PID || env.RISA_SESSION_ID;
  return sessions && name && launch && /^[\w-]+$/.test(launch) ? { sessions, name, launch } : null;
}

export { launchOf, processIdOf };

const fresh = (now: number, program?: string): RunFile => ({
  v: 1,
  made: now,
  ...(program ? { program } : {}),
  conversation: null,
  pid: null,
  owner: null,
  transcript: null,
  socket: null,
  turn: null,
  asking: null,
  takes: {},
  claimed: [],
  left: [],
  closing: null,
  waited: null,
});

type Is = (v: unknown) => boolean;
type Fields = Record<string, unknown>;
const isObject = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);
const isText: Is = (v) => typeof v === "string";
/** An id or a name: the hub refuses an empty one, and Postgres one with a NUL or half a character, with all that is asked beside it. */
const isName: Is = (v) => typeof v === "string" && v !== "" && !v.includes("\0") && v.isWellFormed();
const isNumber: Is = (v) => typeof v === "number";
const orNull =
  (is: Is): Is =>
  (v) =>
    v === null || is(v);
const orAbsent =
  (is: Is): Is =>
  (v) =>
    v === undefined || is(v);
const isList =
  (is: Is): Is =>
  (v) =>
    Array.isArray(v) && v.every(is);
/** An object each of whose fields named in FIELDS is what that says. */
const isOf =
  (fields: Record<string, Is>): Is =>
  (v) =>
    isObject(v) && Object.entries(fields).every(([name, is]) => is(v[name]));

/**
 * Whether a file holds every field its readers use without a look, in its shape: one that didn't would throw in them,
 * and cost every session. EARLIER and STOPS came later (RunFile).
 */
const isRunFile = isOf({
  made: isNumber,
  program: orAbsent(isText),
  conversation: orNull(isName),
  owner: orNull((v) => v === "ours" || isOf({ project: isName, name: isName })(v)),
  transcript: orNull(isText),
  socket: orNull(isText),
  turn: orNull(isOf({ id: orNull(isText), at: isNumber })),
  asking: orNull(isOf({ at: isNumber })),
  takes: (v) =>
    isObject(v) &&
    Object.keys(v).every(isName) &&
    Object.values(v).every(isOf({ at: isNumber, bad: orAbsent(isList(isText)) })),
  claimed: isList(isOf({ id: isName, token: isName, at: isNumber, held: orAbsent(isNumber) })),
  left: isList(isName),
  closing: orNull(isNumber),
  waited: orAbsent(orNull(isNumber)),
  earlier: orAbsent(isList(isOf({ conversation: isName, transcript: isText }))),
  stops: orAbsent(
    isList(isOf({ id: isName, conversation: isName, turn: orNull(isText), at: isNumber, said: isText })),
  ),
});

/** RUN's file, or null when there is none. Throws where it can't be read, or isn't a run's. */
export function readRun(run: Run): RunFile | null {
  let text: string;
  try {
    text = readFileSync(fileOf(run), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const file: unknown = JSON.parse(text);
  if (!isRunFile(file)) throw new Error("it isn't a run file");
  return file as RunFile;
}

const marker = (file: string, on: boolean) => {
  if (on !== existsSync(file)) on ? writeFileSync(file, "") : rmSync(file, { force: true });
};

function writeRun(run: Run, file: RunFile) {
  const tmp = fileOf(run, `${process.pid}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(file)}\n`);
  renameSync(tmp, fileOf(run));
  marker(fileOf(run, "bound"), file.conversation !== null);
  marker(fileOf(run, "asking"), file.asking !== null);
}

/** RUN's files, its own and those beside it. */
const filesOf = (run: Run): string[] => {
  const folder = folderOf(run.sessions, run.name);
  return (readdirSync(folder) as string[])
    .filter((f) => f.startsWith(`${run.launch}.`))
    .map((f) => join(folder, f));
};

/** How long a change that names no wait of its own waits for the lock. */
let usualWait = LOCK_WAIT_MS;
/** FN, whose changes each try their lock once: one that is held throws ChatBusy. FN waits for nothing itself. */
export function atOnce<T>(fn: () => T): T {
  const was = usualWait;
  usualWait = NO_WAIT;
  try {
    return fn();
  } finally {
    usualWait = was;
  }
}

const locked = <T>(sessions: string, name: string, fn: () => T, waitMs = usualWait): T =>
  withLock(join(folderOf(sessions, name), "lock"), fn, { Error: ChatBusy, what: `${name}'s chat`, waitMs });

/** FN's change made to RUN's file under the lock, waited for WAITMS (or, by its `remove`, the file gone), and its answer; WITHOUT is the answer with no file. */
export function change<T>(
  run: Run,
  without: T,
  fn: (file: RunFile, remove: () => void) => T,
  waitMs?: number,
): T {
  if (!existsSync(fileOf(run))) return without;
  return locked(
    run.sessions,
    run.name,
    () => {
      const file = readRun(run);
      if (!file) return without;
      const before = JSON.stringify(file);
      let removed = false;
      const answer = fn(file, () => (removed = true));
      if (removed) for (const f of filesOf(run)) rmSync(f, { force: true });
      else if (JSON.stringify(file) !== before) writeRun(run, file);
      return answer;
    },
    waitMs,
  );
}

const leave = (file: RunFile, ids: string[]) => {
  file.left = [...new Set([...file.left, ...ids])];
};
/** The messages of FILE that WHICH picks were never surely given: left. */
function leaveClaims(file: RunFile, which: (claim: Claim) => boolean) {
  leave(
    file,
    file.claimed.filter(which).map((c) => c.id),
  );
  file.claimed = file.claimed.filter((c) => !which(c));
}
/** The open turn ended with no Stop of its own: what it held may not have been answered. */
function cut(file: RunFile) {
  leaveClaims(file, () => true);
  file.turn = null;
  file.asking = null;
  for (const take of Object.values(file.takes)) take.gaveUp = true;
}
const dropStops = (run: Run) => rmSync(fileOf(run, "stops"), { force: true });

/**
 * A launch's file, made before its PROGRAM starts: its first event may come before its record is written. One that is
 * there is left as it is, with no lock: a killed session's may stand for STALE_MS, and its resume needs none (RISA-6043).
 */
export function reserveRun(
  run: Run,
  { program, now = Date.now(), waitMs }: { program?: string; now?: number; waitMs?: number } = {},
) {
  if (existsSync(fileOf(run))) return;
  mkdirSync(folderOf(run.sessions, run.name), { recursive: true });
  const make = () => {
    if (!existsSync(fileOf(run))) writeRun(run, fresh(now, program));
  };
  locked(run.sessions, run.name, make, waitMs);
}

/** A reservation whose launch failed, taken back. */
export const dropRun = (run: Run) =>
  change(run, undefined, (file, remove) => {
    if (file.conversation === null) remove();
  });

/**
 * Whether EVENT, a main conversation's, is RUN's own, asked at every event; the binding is written as it changes.
 * Not bound yet, a reserved launch takes its first event, and any other is known by its record (INPUT, ENV:
 * sessionPidFor's). Bound, it is the conversation's own events; one from another socket, or where the event gives a pid
 * another pid, is the process started again. Another conversation is this run's only from the same socket (`/clear`, `/resume`), or where the
 * record names it under another pid than the one bound (a process started again on a copy); else it is another
 * session's that inherited the environment: after a `/clear` the record may still name the conversation before it.
 */
export function bindRun(
  run: Run,
  event: HandEvent,
  input: unknown,
  env: NodeJS.ProcessEnv,
  waitMs?: number,
): boolean {
  const { conversation, transcript = null, socket, pid } = event;
  if (!conversation) return false;
  const record = () => {
    const r = readRecord(run.sessions, run.name);
    return r && launchOf(r) === run.launch ? r : null;
  };
  if (!existsSync(fileOf(run))) {
    if (!sessionPidFor(env, readRecord(run.sessions, run.name), input)) return false;
    reserveRun(run);
  }
  return change(
    run,
    false,
    (file) => {
      const samePlace = pid === undefined ? file.socket === socket : file.pid === pid;
      if (file.conversation === conversation && samePlace) {
        // A launch's first events come before its record.
        file.pid ??= record()?.pid ?? null;
        return true;
      }
      if (file.conversation !== null && file.conversation !== conversation) {
        const sameProcess = samePlace && (socket !== null || pid !== undefined);
        const now = sameProcess ? null : record();
        const again = file.pid !== null && now?.pid !== file.pid && now?.sessionId === conversation;
        if (!sameProcess && !again) return false;
      }
      if (file.conversation !== null) {
        cut(file);
        // The end the mark was for has come: the process started again takes mail, and is waited for afresh.
        if (!samePlace) file.closing = null;
      }
      if (file.conversation !== conversation) file.owner = null;
      if (file.conversation !== conversation || file.transcript !== transcript) {
        const was = { conversation: file.conversation, transcript: file.transcript };
        const isNow = (e: EarlierLog) => e.conversation === conversation && e.transcript === transcript;
        const isWas = (e: EarlierLog) =>
          e.conversation === was.conversation && e.transcript === was.transcript;
        const earlier = (file.earlier ?? []).filter((e) => !isNow(e) && !isWas(e));
        if (was.conversation !== null && was.transcript)
          earlier.push({ conversation: was.conversation, transcript: was.transcript });
        if (earlier.length) file.earlier = earlier;
        else delete file.earlier;
      }
      Object.assign(file, { conversation, transcript, socket, pid: pid ?? record()?.pid ?? null });
      return true;
    },
    waitMs,
  );
}

/** Whose RUN's CONVERSATION is, as the hub answered. */
export const setOwner = (run: Run, conversation: string, owner: ChatOwner, ours: boolean) =>
  change(run, undefined, (file) => {
    if (file.conversation === conversation) file.owner = ours ? "ours" : owner;
  });

/**
 * A prompt: turn ID opens. The open turn's own id again is a message held during it; any other came after a turn that
 * ended unseen, but with KEEP, for a hand that hears each turn's end, if late (endTurnOf).
 */
export const openTurn = (run: Run, id: string | null, now = Date.now(), { keep = false } = {}) =>
  change(run, undefined, (file) => {
    if (file.turn && id !== null && file.turn.id === id) return;
    if (file.turn && !keep) cut(file);
    file.turn = { id, at: now };
    file.asking = null;
    dropStops(run);
  });

/** A tool event: the turn it is in, when its prompt came before the binding; CALL's question is answered. */
export const inTurn = (run: Run, id: string | null, call: string | null, now = Date.now()) =>
  change(run, undefined, (file) => {
    file.turn ??= { id, at: now };
    if (file.asking && file.asking.call === call) file.asking = null;
  });

/** The turn ended with no Stop: an API error, or the user's Esc. */
export const cutTurn = (run: Run) => {
  change(run, undefined, cut);
  dropStops(run);
};

/** The question CALL is about to open. */
export const asks = (run: Run, call: string | null, now = Date.now()) =>
  change(run, undefined, (file) => {
    file.turn ??= { id: null, at: now };
    file.asking = { call, at: now };
  });

/** Whether FILE's session is on an open question. */
export const isAsking = (file: RunFile, now = Date.now()) =>
  file.asking !== null && now - file.asking.at < ASKING_MS;

/** Whether FILE's session takes no mail, as it is about to be ended. */
export const isClosing = (file: RunFile, now = Date.now()) =>
  file.closing !== null && now - file.closing < CLOSED_TO_MAIL_MS;

/** Whether TOKEN's take may be made: `ok`, or why not. Asked again for a take under way, it says whether its hand still waits. */
export const beginTake = (
  run: Run,
  token: string,
  now = Date.now(),
): "ok" | "unbound" | "closing" | "owned" | "gave up" =>
  change(run, "unbound", (file) => {
    const begun = file.takes[token];
    if (begun) return begun.gaveUp ? "gave up" : "ok";
    if (file.conversation === null) return "unbound";
    if (isClosing(file, now)) return "closing";
    if (file.owner !== null && file.owner !== "ours") return "owned";
    file.takes[token] = { at: now };
    return "ok";
  });

/** TOKEN's take claimed IDS on the hub: the open turn holds them, unless its hand gave up. */
export const settleTake = (run: Run, token: string, ids: string[], now = Date.now()) =>
  change(run, undefined, (file) => {
    const take = file.takes[token];
    if (!take || take.gaveUp) return leave(file, ids);
    delete file.takes[token];
    file.claimed.push(...ids.map((id) => ({ id, token, at: now })));
  });

/** TOKEN's text is out; with FILE (a hand's `.giving`), about to be, which its shell tells once it is. */
export const gaveTake = (run: Run, token: string, file = fileOf(run, `${token}.given`)) =>
  writeFileSync(file, token);

/** The tokens whose text went out in RUN, by their files. */
const givenIn = (run: Run) =>
  new Map(
    filesOf(run)
      .filter((f) => f.endsWith(".given"))
      .map((f) => [readFileSync(f, "utf8"), f]),
  );

/** TOKEN's hand got no answer in time: whatever the take claimed never reached the agent. */
export const dropTake = (run: Run, token: string, now = Date.now()) =>
  change(run, undefined, (file) => {
    leaveClaims(file, (c) => c.token === token);
    file.takes[token] = { ...(file.takes[token] ?? { at: now }), gaveUp: true };
  });

/** TOKEN's text is with the program, which hasn't said yet that it is in the conversation: its messages are waited for (HELD_MS). */
export const holdTake = (run: Run, token: string, now = Date.now()) =>
  change(run, undefined, (file) => {
    for (const claim of file.claimed) if (claim.token === token) claim.held = now;
  });

/** IDS of TOKEN's take have a bad signature: kept until the hub has them rejected, as it tells no claimed text again. */
export const badTake = (run: Run, token: string, ids: string[]) =>
  change(run, undefined, (file) => {
    const take = file.takes[token];
    if (take) take.bad = ids;
  });

/** What became of TOKEN is known. */
export const forgetTake = (run: Run, token: string) =>
  change(run, undefined, (file) => {
    delete file.takes[token];
  });

/** How many Stops in a row RUN went on from. */
export const stopsOf = (run: Run): number => {
  try {
    return Number(readFileSync(fileOf(run, "stops"), "utf8")) || 0;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw e;
  }
};
/** A Stop that took mail: the turn goes on. */
export const continueTurn = (run: Run) => writeFileSync(fileOf(run, "stops"), String(stopsOf(run) + 1));

/** The turn's own Stop. A message whose text never went out wasn't in the turn. */
export const endTurn = (run: Run) => {
  change(run, undefined, (file) => {
    const given = givenIn(run);
    file.claimed = file.claimed.filter((c) => !given.has(c.token));
    cut(file);
    for (const f of given.values()) rmSync(f, { force: true });
  });
  dropStops(run);
};

/**
 * Turn TURN's end, by its texts' tokens alone, for a hand that may hear of it late: the messages of those ANSWERED are
 * done with, and those of LEFT may not have been answered. Any other stays, as does an open turn that isn't TURN.
 */
export const endTurnOf = (
  run: Run,
  turn: string,
  { answered, left }: { answered: string[]; left: string[] },
) =>
  change(run, undefined, (file) => {
    file.claimed = file.claimed.filter((c) => !answered.includes(c.token));
    leaveClaims(file, (c) => left.includes(c.token));
    if (file.turn?.id === turn) {
      file.turn = null;
      file.asking = null;
    }
    for (const [token, f] of givenIn(run))
      if (answered.includes(token) || left.includes(token)) rmSync(f, { force: true });
  });

/** The runs of SESSIONS' folder that have a file. */
export function runsIn(sessions: string): Run[] {
  const root = join(dirname(sessions), CHAT_FOLDER);
  const list = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : []);
  return list(root).flatMap((name) =>
    list(join(root, name))
      .filter((f) => f.endsWith(".json"))
      .map((f) => ({ sessions, name, launch: f.slice(0, -".json".length) })),
  );
}

/** Every run file of the sessions of SESSIONS' folder; one that can't be read is left out, and badRuns names it. */
export const chatRuns = (sessions: string): { run: Run; file: RunFile }[] =>
  runsIn(sessions).flatMap((run) => {
    try {
      const file = readRun(run);
      return file ? [{ run, file }] : [];
    } catch {
      // fallback: it costs only its own session, and the courier's look tells of it
      return [];
    }
  });

/** A run file that can't be read: its path, why, and when it was last written (ms), which tells it from a later one. */
export type BadRun = { name: string; launch: string; path: string; why: string; at: number };

/** The run files of SESSIONS' folder that can't be read. */
export const badRuns = (sessions: string): BadRun[] =>
  runsIn(sessions).flatMap((run) => {
    try {
      readRun(run);
      return [];
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      const at = Math.round(runWrittenAt(run) ?? 0);
      return [{ name: run.name, launch: run.launch, path: fileOf(run), why, at }];
    }
  });

/** When RUN's file was last written (ms); null: it is gone. */
export const runWrittenAt = (run: Run): number | null =>
  statSync(fileOf(run), { throwIfNoEntry: false })?.mtimeMs ?? null;

/** Whether RUN's session is over: its record's own launch gone, or another launch's record in its place. */
export function isOver(run: Run, file: RunFile, now: number, live: (r: SessionRecord) => boolean): boolean {
  const record = readRecord(run.sessions, run.name);
  if (record && launchOf(record) === run.launch) return !!record.ended || !live(record);
  // Its own record may not be written yet: the file is older than the record in its place, or too old to be starting.
  return file.made < Date.parse(record?.started ?? "") || now - file.made > STARTING_MS;
}

/** Whether CLAIM's hand is surely gone, or its program has had the text too long. */
const lapsed = ({ at, held }: Claim, now: number) =>
  held === undefined ? now - at >= HAND_GONE_MS : now - held >= HELD_MS + HAND_BACK_MS;

/**
 * The messages NAME's runs left with no answer known, those of a session that is over among them and those whose
 * hand was gone before their text was out, and each run file that has nothing more to tell removed. LIVE says whether a
 * record's session runs, KEEP whether something else still needs the file of one that is over, and DISCARD does what
 * must be done as a file goes: where it throws, the file stays, and is told.
 */
export function leftOf(
  sessions: string,
  name: string,
  {
    now = Date.now(),
    live = pidLive,
    keep = () => false,
    discard = () => {},
  }: {
    now?: number;
    live?: (record: SessionRecord) => boolean;
    keep?: (run: Run, file: RunFile) => boolean;
    discard?: (run: Run, file: RunFile) => void;
  } = {},
): string[] {
  const left = chatRunsOf(sessions, name).flatMap(({ run, file: read }) => {
    if (!isOver(run, read, now, live)) {
      if (!read.claimed.some((c) => lapsed(c, now))) return read.left;
      return change(run, [], (file) => {
        const given = givenIn(run);
        leaveClaims(file, (c) => lapsed(c, now) && !given.has(c.token));
        return file.left;
      });
    }
    return change(run, [], (file, remove) => {
      cut(file);
      if (file.left.length || Object.keys(file.takes).length || keep(run, file)) return file.left;
      try {
        discard(run, file);
        remove();
      } catch (e) {
        // fallback: a later look tries again
        console.error(`${name}'s chat files can't be removed: ${e instanceof Error ? e.message : e}`);
      }
      return file.left;
    });
  });
  return [...new Set(left)];
}

/** NAME's run files. */
export const chatRunsOf = (sessions: string, name: string) =>
  chatRuns(sessions).filter(({ run }) => run.name === name);

/** IDS of NAME are told: the hub has them. */
export function clearLeft(sessions: string, name: string, ids: string[]) {
  for (const { run } of chatRunsOf(sessions, name))
    change(run, undefined, (file) => {
      file.left = file.left.filter((id) => !ids.includes(id));
    });
}

/** The takes no hand waits for, for the courier to ask the hub about. */
export const openTakes = (
  sessions: string,
  now = Date.now(),
): { run: Run; token: string; at: number; bad: string[] }[] =>
  chatRuns(sessions).flatMap(({ run, file }) =>
    Object.entries(file.takes)
      .filter(([, t]) => t.gaveUp || now - t.at >= HAND_GONE_MS)
      .map(([token, t]) => ({ run, token, at: t.at, bad: t.bad ?? [] })),
  );

/** Why RECORD's session, NAME, may take no mail, whatever its run file says: it is being replaced, or over. */
export const closedToMail = (sessions: string, name: string, record: SessionRecord): string | null =>
  record.ended
    ? "ended"
    : record.bye
      ? "signed off"
      : rotatingNow(sessions, name, record)
        ? "rotating"
        : null;
