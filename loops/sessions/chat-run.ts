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
import { withLock } from "../shared/lock.ts";
import { sessionPidFor } from "./heartbeat.ts";
import { liveState, pidLive, rotatingNow } from "./liveness.ts";
import { isHeadless, readRecord } from "./record.ts";
import type { SessionRecord } from "./record.ts";

/** A conversation the launch held before a clear, not yet read to its end. */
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

/** How long an end waits for the turn that holds a message. It stays under ROTATING_GRACE_MS with the stop and the start. */
export const CLOSE_WAIT_MS = 3 * 60_000;
/** How long a run being closed takes no mail: one still there after was never ended. */
const CLOSED_TO_MAIL_MS = 5 * 60_000;
/** How long a closing mark stands: until then no later ask waits again. */
const CLOSING_KEPT_MS = 60 * 60_000;
/** A take older than this has no hand waiting for it: the hook's own limit. */
export const HAND_GONE_MS = 10_000;
/** An open question older than this no longer counts: one dismissed may leave no event. */
const ASKING_MS = 60 * 60_000;
/** How long a launch may go without a record of its own. */
const STARTING_MS = 10 * 60_000;
/** Claude Code ends a turn whose Stop hooks went on this many times in a row. */
export const MAX_STOPS = 8;
/** The longest a change waits for the lock: less than the hook's own limit. */
const LOCK_WAIT_MS = 5_000;

/** The folder of phone chat's files, beside the records'. */
export const CHAT_FOLDER = ".chat";

/** A run, by its session's records folder and name, and the launch's id. */
export type Run = { sessions: string; name: string; launch: string };
export type ChatOwner = { project: string; name: string };
/** BAD: those of its messages whose signature is bad, until the hub has them rejected. */
type Take = { at: number; gaveUp?: true; bad?: string[] };
type Claim = { id: string; token: string; at: number };
export type RunFile = {
  v: 1;
  /** When the file was made. */
  made: number;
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

/** The launch RECORD is of. */
export const launchOf = (record: SessionRecord): string =>
  String(isHeadless(record) ? (record.launchId ?? record.sessionId ?? "") : (record.pid ?? ""));
/** RECORD's very process, `<launch>.<pid>`: a launch resumed keeps its id under another pid. */
export const processIdOf = (record: SessionRecord): string => `${launchOf(record)}.${record.pid ?? ""}`;

const fresh = (now: number): RunFile => ({
  v: 1,
  made: now,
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

/** RUN's file, or null when there is none. */
export function readRun(run: Run): RunFile | null {
  try {
    return JSON.parse(readFileSync(fileOf(run), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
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

const locked = <T>(sessions: string, name: string, fn: () => T): T =>
  withLock(join(folderOf(sessions, name), "lock"), fn, { what: `${name}'s chat`, waitMs: LOCK_WAIT_MS });

/** FN's change made to RUN's file under the lock (or, by its `remove`, the file gone), and its answer; WITHOUT is the answer with no file. */
export function change<T>(run: Run, without: T, fn: (file: RunFile, remove: () => void) => T): T {
  if (!existsSync(fileOf(run))) return without;
  return locked(run.sessions, run.name, () => {
    const file = readRun(run);
    if (!file) return without;
    const before = JSON.stringify(file);
    let removed = false;
    const answer = fn(file, () => (removed = true));
    if (removed) for (const f of filesOf(run)) rmSync(f, { force: true });
    else if (JSON.stringify(file) !== before) writeRun(run, file);
    return answer;
  });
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

/** A launch's file, made before its program starts: its first event may come before its record is written. */
export function reserveRun(run: Run, now = Date.now()) {
  mkdirSync(folderOf(run.sessions, run.name), { recursive: true });
  locked(run.sessions, run.name, () => {
    if (!existsSync(fileOf(run))) writeRun(run, fresh(now));
  });
}

/** A reservation whose launch failed, taken back. */
export const dropRun = (run: Run) =>
  change(run, undefined, (file, remove) => {
    if (file.conversation === null) remove();
  });

/**
 * Whether EVENT, a main conversation's, is RUN's own, asked at every event; the binding is written as it changes.
 * Not bound yet, a reserved launch takes its first event, and any other is known by its record (INPUT, ENV:
 * sessionPidFor's). Bound, it is the conversation's own events; one from another socket is the process started
 * again. Another conversation is this run's only from the same socket (`/clear`, `/resume`), or where the
 * record names it under another pid than the one bound (a process started again on a copy); else it is another
 * session's that inherited the environment: after a `/clear` the record may still name the conversation before it.
 */
export function bindRun(run: Run, event: HandEvent, input: unknown, env: NodeJS.ProcessEnv): boolean {
  const { conversation, transcript = null, socket } = event;
  if (!conversation) return false;
  const record = () => {
    const r = readRecord(run.sessions, run.name);
    return r && launchOf(r) === run.launch ? r : null;
  };
  if (!existsSync(fileOf(run))) {
    if (!sessionPidFor(env, readRecord(run.sessions, run.name), input)) return false;
    reserveRun(run);
  }
  return change(run, false, (file) => {
    if (file.conversation === conversation && file.socket === socket) {
      // A launch's first events come before its record.
      file.pid ??= record()?.pid ?? null;
      return true;
    }
    if (file.conversation !== null && file.conversation !== conversation) {
      const sameProcess = socket !== null && file.socket === socket;
      const now = sameProcess ? null : record();
      const again = file.pid !== null && now?.pid !== file.pid && now?.sessionId === conversation;
      if (!sameProcess && !again) return false;
    }
    if (file.conversation !== null) {
      cut(file);
      // The end the mark was for has come: the process started again takes mail, and is waited for afresh.
      if (file.socket !== socket) file.closing = null;
    }
    if (file.conversation !== conversation) {
      file.owner = null;
      const earlier = (file.earlier ?? []).filter((e) => e.conversation !== conversation);
      if (file.conversation !== null && file.transcript)
        earlier.push({ conversation: file.conversation, transcript: file.transcript });
      if (earlier.length) file.earlier = earlier;
      else delete file.earlier;
    }
    Object.assign(file, { conversation, transcript, socket, pid: record()?.pid ?? null });
    return true;
  });
}

/** Whose RUN's CONVERSATION is, as the hub answered. */
export const setOwner = (run: Run, conversation: string, owner: ChatOwner, ours: boolean) =>
  change(run, undefined, (file) => {
    if (file.conversation === conversation) file.owner = ours ? "ours" : owner;
  });

/** A prompt: turn ID opens. The open turn's own id again is a message held during it; any other came after a turn that ended unseen. */
export const openTurn = (run: Run, id: string | null, now = Date.now()) =>
  change(run, undefined, (file) => {
    if (file.turn && id !== null && file.turn.id === id) return;
    if (file.turn) cut(file);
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

/** Whether FILE's session must go on a while: its turn holds a message, or a hand waits for a take's answer. */
const holdsMail = (file: RunFile, now: number) =>
  file.claimed.length > 0 || Object.values(file.takes).some((t) => !t.gaveUp && now - t.at < HAND_GONE_MS);

/** Whether RECORD's session runs, its program's service asked where its own pid is gone; unknown counts as running. */
const runs = (record: SessionRecord) => pidLive(record) || liveState(record).state !== "dead";

/** NAME's live run and its file, or null. */
function liveRun(sessions: string, name: string): { run: Run; file: RunFile; process: string } | null {
  const record = readRecord(sessions, name);
  if (!record || record.ended) return null;
  const run = { sessions, name, launch: launchOf(record) };
  const file = run.launch ? readRun(run) : null;
  return file && runs(record) ? { run, file, process: processIdOf(record) } : null;
}

export type CloseAnswer = "clear" | "wait" | "late";
const closeAnswer = (file: RunFile, now: number): CloseAnswer =>
  !holdsMail(file, now) ? "clear" : now - (file.closing ?? now) < closeWaitMs() ? "wait" : "late";
/** The limit; a test's RISA_TEST_CHAT_CLOSE_MS shortens it. */
const closeWaitMs = () => Number(process.env.RISA_TEST_CHAT_CLOSE_MS) || CLOSE_WAIT_MS;

/**
 * Whether NAME's session, about to be ended, may be: `clear`; `wait`, as the turn under way holds a message or a
 * take; or `late`, past the limit. The first ask closes it to mail and starts the limit, and no later one
 * starts it again. With ONLY (processIdOf), no other process of NAME is closed.
 */
export function closeRun(sessions: string, name: string, now = Date.now(), only = ""): CloseAnswer {
  const live = liveRun(sessions, name);
  if (!live || (only && live.process !== only)) return "clear";
  return change(live.run, "clear", (file) => {
    // Its launch may have been resumed while this waited for the lock: that process isn't the one to close.
    const record = readRecord(sessions, name);
    const { socket } = live.file;
    if (!record || processIdOf(record) !== live.process || (socket !== null && file.socket !== socket))
      return "clear";
    if (file.closing === null || now - file.closing >= CLOSING_KEPT_MS) file.closing = now;
    const answer = closeAnswer(file, now);
    file.waited = answer === "wait" ? now : null;
    return answer;
  });
}

/** Whether an end of NAME's session (ONLY: closeRun's) waits for its turn, as closeRun says; a fault costs the wait, never the end. */
export function endWaits(sessions: string, name: string, only = ""): boolean {
  try {
    return closeRun(sessions, name, Date.now(), only) === "wait";
  } catch (e) {
    console.error(`${name}'s end doesn't wait for its turn: ${e instanceof Error ? e.message : e}`);
    return false;
  }
}

/**
 * The sessions of SESSIONS' folder whose end was put off since SINCE, whether or not their turn is over by now.
 * Marks nothing.
 */
export const endsWaiting = (sessions: string, since: number): string[] => [
  ...new Set(
    chatRuns(sessions).flatMap(({ run, file }) => ((file.waited ?? -Infinity) >= since ? [run.name] : [])),
  ),
];

/** Whether NAME's session, which closeRun left to wait, may be ended now. Marks nothing. */
export function closeDue(sessions: string, name: string, now = Date.now()): boolean {
  const live = liveRun(sessions, name);
  return !live || closeAnswer(live.file, now) !== "wait";
}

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

/** Every run file of the sessions of SESSIONS' folder. */
export const chatRuns = (sessions: string): { run: Run; file: RunFile }[] =>
  runsIn(sessions).flatMap((run) => {
    const file = readRun(run);
    return file ? [{ run, file }] : [];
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

/**
 * The messages NAME's runs left with no answer known, those of a session that is over among them and those whose
 * hand was gone before their text was out, and each run file that has nothing more to tell removed. LIVE says whether a
 * record's session runs, KEEP whether something else still needs the file of one that is over.
 */
export function leftOf(
  sessions: string,
  name: string,
  {
    now = Date.now(),
    live = pidLive,
    keep = () => false,
  }: {
    now?: number;
    live?: (record: SessionRecord) => boolean;
    keep?: (run: Run, file: RunFile) => boolean;
  } = {},
): string[] {
  const left = chatRunsOf(sessions, name).flatMap(({ run, file: read }) => {
    if (!isOver(run, read, now, live)) {
      if (!read.claimed.some((c) => now - c.at >= HAND_GONE_MS)) return read.left;
      return change(run, [], (file) => {
        const given = givenIn(run);
        leaveClaims(file, (c) => now - c.at >= HAND_GONE_MS && !given.has(c.token));
        return file.left;
      });
    }
    return change(run, [], (file, remove) => {
      cut(file);
      if (!file.left.length && !Object.keys(file.takes).length && !keep(run, file)) remove();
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
