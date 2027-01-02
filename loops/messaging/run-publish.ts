// The publisher (realtime-chat-turns-2, RISA-5549): the courier's second loop, which reads each agent's conversation
// file as it grows and puts what is new on the hub (hub-run-turns.ts), for the projects switched on to phone chat. It
// has a connection of its own, so neither it nor a session's take waits for the other.
//
// How far a conversation is stored is the hub's to say, and what is left to read the run files' (CourierFacts.logs):
// what is kept here is only what a restart asks for again. A conversation is one append after another, each from where
// the hub is; one that got no answer is simply made again, and where it was made after all the hub says so.
import { statSync } from "node:fs";
import type { LogEntries, LogEntry, SaidAsk, SentFiles } from "../providers/door.ts";
import { isUsedUp } from "../shared/used-up.ts";
import { HubDown, HubOld } from "../store/hub-db.ts";
import type { Db, connect as connectHub } from "../store/hub-db.ts";
import { readTakeMark } from "./console-envelope.ts";
import type { CourierFacts, CourierOp, TakeId } from "./courier.ts";
import type { Owner } from "./hub-console.ts";
import { RETRY_MS, backoff, hubLink } from "./hub-link.ts";
import type { Sender } from "./sent-file-store.ts";
import type { AppendAnswer, LogPosition, RunTurnEntry } from "./hub-run-turns.ts";
import { KEEP_DAYS, KEEP_MS } from "./hub-turns.ts";

const TICK_MS = 500;
/** How long an append under way at the stop may still take; then it is cut off, and the next courier asks the hub whether it was made. */
const STOP_MS = 2_000;
/** The most of one file read at a time: the others have their turn between two reads. */
const READ_BYTES = 1024 * 1024;
/** How long after a Stop its answer may still come to the file, and how long a file is left alone before it counts as over. */
const SETTLE_MS = 10_000;
/** A hub call out longer than this holds every conversation up. */
const HELD_UP_MS = 2_000;

/** A run, by its records' folder, its name and its launch. */
export type RunRef = Pick<TakeId, "folder" | "name" | "launch">;
/** A turn of RUN's that ended with an answer: SAID its hash; ENTRY, once settled, the message that is it, or null: none was. */
export type StopHere = {
  run: RunRef;
  id: string;
  turn: string | null;
  at: number;
  said: string;
  entry?: string | null;
};
/** A run whose file names a conversation: HELD, it is on it now; its TRANSCRIPT there, with its program's reading of it. */
export type LogRun = RunRef & {
  held: boolean;
  transcript: string;
  /** When the run's file was last written (ms). */
  writtenAt: number;
  /** Its transcript may be removed and made anew under the same name. */
  rereads: boolean;
  /** TAIL: a last line with no newline too. */
  entries(opts: { from: number; maxBytes: number; tail?: boolean }): LogEntries;
  said(ask: SaidAsk): string | null;
};
/** A conversation to be published, and the runs whose files name it, the newest first. */
export type LogHere = { conversation: string; runs: LogRun[]; stops: StopHere[] };
/** One as its owner has it: that name's runs and Stops alone, READ in its newest one's file; HELD: one of them is on it now. */
type OwnLog = LogHere & { read: LogRun; held: boolean };

/** SINCE: when it was switched on. */
type Project = { project: string; folder: string; since?: string };

/** What is known of a conversation while its log is there. */
type Followed = {
  /** As its log last had them. */
  runs: LogRun[];
  stops: StopHere[];
  /** The hub's position (null: not asked), and how far the file is read: past it only where no turn was in between. */
  stored: number | null;
  read: number;
  /** The transcript READ is of (fileOf); null: not opened since the hub was asked. */
  reader: string | null;
  /** How far each other file of it is read, by fileOf: an older run's, or one its run had it in before. */
  others: Map<string, number>;
  /** The launch in whose file the hub's position is. */
  storedBy: string | null;
  caughtUp: boolean;
  closed: boolean;
  /** Since when the file has had turns the hub hasn't, as far as is known. */
  behind: number | null;
  /** All of it is on the hub, and its runs' files are told so. */
  done: boolean;
  /** Whose the conversation is, for good; null: not asked. Only that name's runs and Stops count. */
  owner: Owner | null;
  /** The wait after a fault of its own. */
  retryAt: number;
  retry: ReturnType<typeof backoff>;
};

/** RUN's transcript on the disk. Risa's own copy may never have been made, where the disk took none of it: it is empty. */
const statFile = ({ transcript, rereads, writtenAt }: LogRun) => {
  const stat = statSync(transcript, { throwIfNoEntry: !rereads });
  return { size: stat?.size ?? 0, mtimeMs: stat?.mtimeMs ?? writtenAt };
};

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));
const iso = (ms: number) => new Date(ms).toISOString();
const unsettled = (log: LogHere) => log.stops.filter((s) => s.entry === undefined);

/** RUN's transcript, told apart from one made anew under its name where that may be. */
const fileOf = ({ transcript, rereads }: LogRun) =>
  rereads ? `${transcript}#${statSync(transcript, { throwIfNoEntry: false })?.ino}` : transcript;

/** ENTRIES as the hub takes them: of a hook's texts only phone mail is the conversation's, and only by its ids. */
const published = (entries: LogEntry[]): RunTurnEntry[] =>
  entries.flatMap(({ id: entry, block, role, text, at }): RunTurnEntry[] => {
    if (role === "unreadable") return [{ entry, block, role, text: null, at }];
    if (role !== "hook") return [{ entry, block, role, text, at }];
    const mark = readTakeMark(text);
    return mark ? [{ entry, block, role: "mail", text: mark.ids.join(","), at, token: mark.token }] : [];
  });

export type Publisher = {
  /** Since when RUN has had turns the hub hasn't got (ms), or null. */
  behind(run: RunRef): number | null;
  /** Whether LOG, as the file of a run that is over names it, is still to be read. */
  keep(log: LogHere): boolean;
  /** Resolves once it has stopped, an append under way made or cut off (STOP_MS). */
  done: Promise<void>;
};

export function startPublisher(
  facts: Pick<CourierFacts, "machine" | "logs" | "readLog" | "stopTold">,
  {
    env,
    signal,
    log: tell,
    connect,
    call: hubCall,
    projects,
    passMs,
    takeFiles,
    tickMs = TICK_MS,
    now = Date.now,
  }: {
    env: NodeJS.ProcessEnv;
    signal: AbortSignal;
    log: (line: string) => void;
    connect: typeof connectHub;
    call: (db: Db, op: CourierOp, args: any) => Promise<any>;
    /** The projects switched on, with their folders, as the courier's last pass knew them. */
    projects: () => Project[];
    /** How often the courier passes: by then a project switched off is out of PROJECTS. */
    passMs: number;
    /** The files SENT in what was read of WHO's conversation, if any: taken before its place moves. */
    takeFiles: (who: Sender, sent: SentFiles[] | undefined) => void;
    tickMs?: number;
    now?: () => number;
  },
): Publisher {
  const link = hubLink({ env, connect, log: tell });
  let followed = new Map<string, Followed>();
  /** Since when each project is on, as the last round had it. */
  const onSince = new Map<string, string | undefined>();
  /** Since when a hub call has been out, or none has gone well. */
  let outSince: number | null = null;
  /** The last thing said of each subject: a fault that lasts is one line. */
  const said = new Map<string, string>();
  const say = (of: string, line: string) => {
    if (said.get(of) !== line) tell(line);
    said.set(of, line);
  };

  /** The stop's time is up: nothing more is asked of the hub. */
  let isCut = false;
  const call = async (op: CourierOp, args: unknown) => {
    outSince ??= now();
    if (isCut) throw new Error("the courier is stopping");
    const answer = await hubCall(await link.open(), op, args);
    link.served();
    outSince = null;
    said.delete("hub");
    return answer;
  };

  /** What LOG's conversation is followed by. */
  const follow = (log: LogHere): Followed => {
    const known = followed.get(log.conversation);
    if (known) {
      known.runs = log.runs;
      known.stops = log.stops;
      return known;
    }
    const f: Followed = {
      runs: log.runs,
      stops: log.stops,
      stored: null,
      reader: null,
      others: new Map(),
      storedBy: null,
      read: 0,
      caughtUp: false,
      closed: false,
      // Until the hub has said how far it is.
      behind: now(),
      done: false,
      owner: null,
      retryAt: 0,
      retry: backoff(),
    };
    followed.set(log.conversation, f);
    return f;
  };

  /**
   * Reads whose each conversation in LOGS is and how far the hub has it, where that isn't known. One that is no one's
   * yet becomes the name's that is on it, else its newest run's: nothing is read before it has an owner.
   */
  async function place({ project }: Project, logs: LogHere[]) {
    const asked = logs.filter((l) => {
      const f = followed.get(l.conversation);
      return !!f && (f.stored === null || f.owner === null);
    });
    if (!asked.length) return;
    const conversations = asked.map((l) => l.conversation);
    const known: Record<string, LogPosition> = await call("run_turns.positions", { conversations });
    for (const { conversation, runs } of asked) {
      const f = followed.get(conversation) as Followed;
      const p = known[conversation];
      const { name } = (runs.find((r) => r.held) ?? runs[0]) as LogRun;
      try {
        f.owner = p?.owner ?? (await call("console.bind", { project, name, conversation }));
      } catch (e) {
        if (e instanceof HubDown || e instanceof HubOld) throw e;
        // fallback: one the hub won't have costs only itself, and is asked for again at the next round
        say(
          `bind ${conversation}`,
          `${project}/${name}'s conversation ${conversation} has no owner: ${why(e)}`,
        );
        continue;
      }
      f.stored = f.read = p?.position ?? 0;
      f.storedBy = p?.run ?? null;
      f.reader = null;
      f.caughtUp = p?.caughtUp ?? false;
      f.closed = p?.closed ?? false;
    }
  }

  /** Whether RUN is of the name F's conversation belongs to; any may be until that is known. */
  const isOwners = ({ folder, name }: RunRef, { owner }: Followed) =>
    !owner ||
    (name === owner.name && projects().some((p) => p.folder === folder && p.project === owner.project));

  /** LOG as its owner's; null where that name has no run here. */
  function ownLog(log: LogHere, f: Followed): OwnLog | null {
    const runs = log.runs.filter((r) => isOwners(r, f));
    const [read] = runs;
    if (!read) return null;
    const stops = log.stops.filter((s) => isOwners(s.run, f));
    return { ...log, runs, stops, read, held: runs.some((r) => r.held) };
  }

  /** RUN's transcript as the disk has it; null where it is gone or can't be asked, which is told. */
  function statOf(run: LogRun) {
    const { name, transcript } = run;
    const of = `stat ${transcript}`;
    try {
      const stat = statFile(run);
      said.delete(of);
      return stat;
    } catch (e) {
      // fallback: the caller goes by the run's own file, and keeps the run
      say(of, `${name}'s conversation file can't be checked: ${why(e)}`);
      return null;
    }
  }

  /** Whether RUN's transcript was last written, or where that can't be told its own file, too long ago to keep trying. */
  const tooOld = (run: LogRun) => now() - (statOf(run)?.mtimeMs ?? run.writtenAt) >= KEEP_MS;

  /** LOG is done with, but where a run of it has had more than was read since, its STOPS among it; null: whatever there is. */
  const finish = async (log: OwnLog, f: Followed, stops: string[] | null) => {
    let done = true;
    const told = new Set<string>();
    for (const run of log.runs) {
      // Once for its launch, with every file that had it in.
      if (told.has(run.launch)) continue;
      told.add(run.launch);
      const its = log.runs.filter((r) => r.launch === run.launch);
      const sizes = () => Object.fromEntries(its.map((r) => [r.transcript, readOf(r, f) ?? 0]));
      const seen = stops && { sizes: sizes(), stops };
      done = (await facts.readLog(run, log.conversation, seen)) && done;
    }
    f.done = done;
    f.behind = null;
  };

  /** How far RUN's file of F is read; null: not at all. */
  const readOf = (run: LogRun, f: Followed): number | null => {
    const file = fileOf(run);
    return (file === f.reader ? f.read : f.others.get(file)) ?? null;
  };

  /** Whether RUN's file of F is read to its end; one gone or out of reach may have more. */
  const isRead = (run: LogRun, f: Followed): boolean => {
    const stat = statOf(run);
    return !!stat && readOf(run, f) === stat.size;
  };

  /**
   * One read of each other file of LOG than the one it is read in: it may end with what that one never had. What the
   * hub has of it is added no second time, and the hub's place, which is the other file's, doesn't move. MORE: there
   * is more to do at once; ALL: each is read to its end. One that can't be read costs only itself.
   */
  async function readOthers(p: Project, log: OwnLog, f: Followed): Promise<{ more: boolean; all: boolean }> {
    const main = fileOf(log.read);
    // What it was read in until now has another in its place: it goes on from there, once, as it is read on below.
    if (f.reader === main) f.others.delete(main);
    else if (f.reader !== null && !f.others.has(f.reader)) f.others.set(f.reader, f.read);
    if (f.stored === null) return { more: false, all: false };
    let more = false;
    let all = true;
    const seen = new Set([main]);
    for (const run of log.runs) {
      const of = `other ${run.transcript}`;
      let file: string;
      let from: number;
      let got: LogEntries;
      try {
        file = fileOf(run);
        if (seen.has(file)) continue;
        seen.add(file);
        const { size, mtimeMs } = statFile(run);
        from = f.others.get(file) ?? 0;
        if (from === size) continue;
        if (from > size) from = 0;
        got = run.entries({ from, maxBytes: READ_BYTES });
        if (got.end === from) {
          // A last line with no newline: all there will be, once nothing was written for a while.
          if (now() - mtimeMs >= SETTLE_MS) got = run.entries({ from, maxBytes: READ_BYTES, tail: true });
          // One that isn't whole yet is left while its writer lives, as in the file LOG is read in (takeTail).
          const torn = run.held && got.entries.some((e) => e.role === "unreadable");
          if (got.end === from || torn) {
            all = false;
            continue;
          }
        }
        said.delete(of);
      } catch (e) {
        // fallback: its run is kept, and the next round tries again
        say(of, `${p.project}/${run.name}'s conversation file from before can't be read: ${why(e)}`);
        all = false;
        continue;
      }
      filesOf(p, log, got);
      const entries = published(got.entries);
      const a = { to: f.stored, end: false, entries, run: run.launch, beside: true };
      if (entries.length && !(await append(p, log, f, a))) return { more: true, all: false };
      f.others.set(file, got.end);
      if (got.end < got.size) {
        more = true;
        all = false;
      }
    }
    return { more, all };
  }

  /** GOT, read of LOG: the files sent in it are taken, before its texts are stored and it is read no more. */
  const filesOf = ({ project }: Project, log: OwnLog, got: LogEntries) =>
    takeFiles(
      { project, name: log.read.name, machine: facts.machine, conversation: log.conversation },
      got.sent,
    );

  /** One append for LOG, of RUN's file where it is one BESIDE the one read, up to TO, whose answer F takes in; false where the hub had it otherwise. */
  async function append(
    { project }: Project,
    log: OwnLog,
    f: Followed,
    a: {
      to: number;
      end: boolean;
      entries: RunTurnEntry[];
      closedAt?: string;
      run?: string;
      beside?: boolean;
    },
  ): Promise<boolean> {
    const { name, launch } = log.read;
    const { conversation } = log;
    const who = { project, name, machine: facts.machine, run: launch, conversation };
    const answer: AppendAnswer = await call("run_turns.append", {
      ...who,
      from: f.stored,
      ...a,
      remade: log.read.rereads,
    });
    if ("refused" in answer) {
      if (answer.refused === "off") {
        // Switched off since the courier's last pass, whose next one ends this. On again, the hub is asked anew.
        f.stored = null;
        f.retryAt = now() + passMs;
        return false;
      }
      const { owner } = answer;
      f.owner = owner;
      tell(`${project}/${name}'s conversation is ${owner.project}/${owner.name}'s: it isn't published`);
      return false;
    }
    if (answer.added === undefined) {
      // Another writer was here, or this one before a crash: its place is asked for again.
      f.stored = null;
      return false;
    }
    f.owner = { project, name };
    f.stored = answer.position;
    if (a.end) {
      f.caughtUp = true;
      f.closed = a.closedAt !== undefined;
    }
    return true;
  }

  /** The message in a file of LOG that is the answer STOP ended with, none of USED; null: it is in none; undefined: one couldn't be looked in. */
  function answerOf(stop: StopHere, log: OwnLog, f: Followed, used: string[]): string | null | undefined {
    const ask = { hash: stop.said, turn: stop.turn, settled: used, stop: stop.id };
    const found = log.read.said({ ...ask, end: f.read });
    if (found !== null) return found;
    let all = true;
    for (const run of log.runs) {
      const of = `answer ${run.transcript}`;
      try {
        const file = fileOf(run);
        const end = f.others.get(file);
        const entry = end === undefined || file === f.reader ? null : run.said({ ...ask, end });
        said.delete(of);
        if (entry !== null) return entry;
      } catch (e) {
        // fallback: its answer is looked for again at the next round
        say(of, `${run.name}'s conversation file from before can't be looked in for an answer: ${why(e)}`);
        all = false;
      }
    }
    return all ? null : undefined;
  }

  /**
   * LOG's finished turns whose answer had its time to come: each found in a file, or told as not captured, that only
   * where ALL its files are read to their ends. False: later.
   */
  async function settleStops(p: Project, log: OwnLog, f: Followed, all: boolean): Promise<boolean> {
    const used = log.stops.flatMap((s) => s.entry ?? []);
    let settled = true;
    const open = new Set(unsettled(log));
    for (const stop of [...open].sort((a, b) => a.at - b.at)) {
      const age = now() - stop.at;
      if (age < SETTLE_MS) return false;
      let entry: string | null | undefined = null;
      if (age >= KEEP_MS) tell(`an answer of ${iso(stop.at)} of ${p.project}/${stop.run.name} is given up`);
      else entry = answerOf(stop, log, f, used);
      if (entry === undefined || (entry === null && !all && age < KEEP_MS)) {
        // It may be in what wasn't read: one after it that is found is settled all the same.
        settled = false;
        continue;
      }
      if (entry !== null) used.push(entry);
      else if (age < KEEP_MS) {
        const missing: RunTurnEntry = {
          entry: `stop:${stop.id}`,
          block: 0,
          role: "uncaptured",
          text: null,
          at: iso(stop.at),
        };
        if (!(await append(p, log, f, { to: f.read, end: true, entries: [missing] }))) return false;
      }
      open.delete(stop);
      await facts.stopTold(
        stop,
        entry,
        [...open].map((s) => s.turn),
      );
    }
    return settled;
  }

  /**
   * What is left of LOG's file past its last whole line, once nothing was written for a while: its writer is gone, so
   * it is all there will be. False: later. A torn line of a live run is left, as its next one ends it.
   */
  async function takeTail(p: Project, log: OwnLog, f: Followed): Promise<boolean> {
    const got = log.read.entries({ from: f.read, maxBytes: READ_BYTES, tail: true });
    const { entries, end } = got;
    const { size, mtimeMs } = statSync(log.read.transcript);
    if (size !== end || now() - mtimeMs < SETTLE_MS) return false;
    if (log.held && entries.some((e) => e.role === "unreadable")) return true;
    filesOf(p, log, got);
    if (!(await append(p, log, f, { to: end, end: true, entries: published(entries) }))) return false;
    f.read = end;
    return true;
  }

  /** One read of LOG and what follows from it. Whether there is more to do at once. */
  async function step(p: Project, log: OwnLog, f: Followed): Promise<boolean> {
    const others = await readOthers(p, log, f);
    if (f.stored === null || others.more) return others.more;
    const file = fileOf(log.read);
    if (f.reader !== file) {
      // The hub's position may be another file's, where no answer is to be skipped: this one is read from its start,
      // and what the hub has of it is added no second time. One that may have been made anew is never known to be the same.
      // Nor is it where its launch has had the conversation in two files, or came back to one it was done with, which
      // may be over again by now.
      const { launch, rereads } = log.read;
      const moved = f.closed || log.runs.filter((r) => r.launch === launch).length > 1;
      const same = f.reader === null && f.storedBy === launch && !rereads && !moved;
      f.reader = file;
      f.read = same ? f.stored : 0;
      f.others.delete(file);
    }
    // A program makes its file only after its first hook: until a turn has ended there is nothing to read.
    const waits = log.held && f.read === 0 && !unsettled(log).some((s) => now() - s.at >= SETTLE_MS);
    if (waits && !statSync(log.read.transcript, { throwIfNoEntry: false })) {
      f.behind = null;
      return false;
    }
    // A run is on it again: its end is one to be told anew.
    if (log.held) f.done = false;
    let got = log.read.entries({ from: f.read, maxBytes: READ_BYTES });
    // The file shrank: it is another one now.
    if (got.size < f.read) {
      f.read = 0;
      got = log.read.entries({ from: 0, maxBytes: READ_BYTES });
    }
    filesOf(p, log, got);
    const entries = published(got.entries);
    const more = got.end > f.read && got.end < got.size;
    if (entries.length) {
      f.behind ??= now();
      f.done = false;
    }
    if (entries.length || (!more && (!f.caughtUp || (f.closed && log.held))))
      if (!(await append(p, log, f, { to: got.end, end: !more, entries }))) return true;
    f.read = got.end;
    if (more) return true;
    if (got.end < got.size && !(await takeTail(p, log, f))) return false;
    f.behind = null;
    if (!(await settleStops(p, log, f, others.all)) || log.held || f.done) return false;
    const { mtimeMs, size } = statFile(log.read);
    if (now() - mtimeMs < SETTLE_MS || size !== f.read) return false;
    const stops = log.stops.map((s) => s.id);
    if (f.closed || (await append(p, log, f, { to: f.read, end: true, entries: [], closedAt: iso(mtimeMs) })))
      if (others.all) await finish(log, f, stops);
    return false;
  }

  /** LOG's turn in a round: a fault of its own costs only it. */
  async function visit(p: Project, log: LogHere): Promise<boolean> {
    const f = follow(log);
    if (now() < f.retryAt) return false;
    const own = ownLog(log, f);
    const label = `${p.project}/${(own?.read ?? log.runs[0])?.name}'s conversation ${log.conversation}`;
    try {
      // Another name's run has nothing of its own to be read here.
      for (const run of log.runs)
        if (!run.held && !isOwners(run, f)) await facts.readLog(run, log.conversation, null);
      if (!own) return false;
      let more = false;
      if (!own.held && !f.done && own.runs.every(tooOld)) {
        tell(`${label} was last written over ${KEEP_DAYS} days ago: it is given up`);
        await finish(own, f, null);
      } else more = await step(p, own, f);
      f.retry.reset();
      said.delete(log.conversation);
      return more;
    } catch (e) {
      f.retryAt = now() + f.retry.next();
      if (e instanceof HubDown || e instanceof HubOld) throw e;
      say(log.conversation, `${label} isn't published now: ${why(e)}`);
      return false;
    }
  }

  /** One read of every conversation. Whether any has more. */
  async function round(): Promise<boolean> {
    let more = false;
    const there = new Set<string>();
    for (const p of projects()) {
      const { logs, faults } = facts.logs(p.folder);
      // Off and on again since: the hub no longer has these caught up, and is asked anew.
      if (onSince.has(p.project) && onSince.get(p.project) !== p.since)
        for (const log of logs) followed.delete(log.conversation);
      onSince.set(p.project, p.since);
      for (const fault of faults) say(fault, `it is left out: ${fault}`);
      for (const log of logs) {
        there.add(log.conversation);
        follow(log);
      }
      await place(p, logs);
      for (const log of logs) {
        if (signal.aborted) return false;
        more = (await visit(p, log)) || more;
        // A session's take is answered between two reads.
        await rest(0);
      }
    }
    followed = new Map([...followed].filter(([c]) => there.has(c)));
    return more;
  }

  const rest = (ms: number) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      const end = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", end);
        resolve();
      };
      const timer = setTimeout(end, ms);
      signal.addEventListener("abort", end);
    });

  async function run() {
    let cut: NodeJS.Timeout | undefined;
    const cutOff = () => {
      isCut = true;
      void link.close();
    };
    signal.addEventListener("abort", () => (cut = setTimeout(cutOff, STOP_MS)));
    while (!signal.aborted) {
      let restMs = tickMs;
      try {
        if (await round()) continue;
      } catch (e) {
        say("hub", `publishing failed: ${why(e)}`);
        restMs = (await link.lost(e)) ?? RETRY_MS;
      }
      await rest(restMs);
    }
    clearTimeout(cut);
    await link.close();
  }

  return {
    behind({ folder, name, launch }) {
      const mine = (r: RunRef) => r.folder === folder && r.name === name && r.launch === launch;
      const logs = [...followed.values()].filter((f) => f.runs.some((r) => mine(r) && isOwners(r, f)));
      const since = logs.flatMap((f) => f.behind ?? []);
      if (logs.length && outSince !== null && now() - outSince >= HELD_UP_MS) since.push(outSince);
      return since.length ? Math.min(...since) : null;
    },
    keep(log) {
      const run = log.runs[0] as LogRun;
      if (!projects().some((p) => p.folder === run.folder)) return false;
      const f = followed.get(log.conversation);
      if (f && !isOwners(run, f)) return false;
      // Its launch may have had it in several files: the last one written counts.
      if (log.runs.every(tooOld)) {
        const label = `${run.name}'s conversation ${log.conversation}`;
        say(log.conversation, `${label} was last written over ${KEEP_DAYS} days ago: it is given up`);
        return false;
      }
      if (!f || f.owner === null || f.stored === null || unsettled(log).length) return true;
      // Gone or out of reach, it may have more: the run is kept until it is too old.
      if (f.done && log.runs.every((r) => isRead(r, f))) return false;
      // A newer run's file names it too: what this one still has is its own answers, each a message used up until a
      // later turn's is settled, and every one of its own turn, whichever run's.
      const [newest, ...older] = f.runs.filter((r) => isOwners(r, f));
      if (!older.some((r) => r.launch === run.launch) || !newest || newest.launch === run.launch) return true;
      // And what its files have that the newest's lacks.
      const { transcript } = newest;
      if (!log.runs.every((r) => r.transcript === transcript || isRead(r, f))) return true;
      return log.stops.some((s) => !isUsedUp(s, f.stops));
    },
    done: run(),
  };
}
