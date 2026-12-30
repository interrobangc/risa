// What the machine's courier is told of the sessions of a records folder (realtime-chat-courier-1): messaging's
// CourierFacts, as far as sessions knows them, from the records and the run files (chat-run.ts).
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { KEEP_MS } from "../messaging/door.ts";
import type { CourierFacts, HandAsk, LogHere, RunHere, RunRef, TakeId } from "../messaging/door.ts";
import { adapterFor, unknownProgram } from "../providers/door.ts";
import * as logs from "./chat-logs.ts";
import * as chat from "./chat-run.ts";
import { postToInbox } from "./inbox-post.ts";
import { movedSocket } from "./inbox-targets.ts";
import { isHosted, isLive, liveState, passProbe, pidLive, readAhead } from "./liveness.ts";
import { launchFolder, readRecord, readRecords } from "./record.ts";
import type { SessionRecord } from "./record.ts";

/** How long a session's life is taken as read: asking its program's service takes a second or more. */
const LIVE_MS = 20_000;

/** How long a run's lock may stay held before that is told. */
const BUSY_MS = 5_000;

/** How long a step of a take waits for its run's lock: what it says must not be lost. */
const TAKE_WAIT_MS = 5_000;
/** The same for its first step, before anything is claimed, whose hand waits two seconds in all. */
const BEGIN_WAIT_MS = 1_000;
/** The same for what the next pass or round tries again: a holder that runs lets go within it. */
const BRIEF_WAIT_MS = 100;
const RETRY_MS = 25;

/**
 * CHANGE's answer once its run's lock is free, waited for WAITMS; then it throws ChatBusy. The wait holds up nothing
 * else of the courier's, which has one thread for every session's takes and replies. CHANGE may be made in part and
 * then again from its start.
 */
async function whenFree<T>(change: () => T, waitMs: number): Promise<T> {
  for (let left = waitMs; ; left -= RETRY_MS) {
    try {
      return chat.atOnce(change);
    } catch (e) {
      if (!(e instanceof chat.ChatBusy) || left <= 0) throw e;
    }
    await sleep(RETRY_MS);
  }
}

type Row = { name: string; record: SessionRecord };
/** Whether a session ran when it was last asked, and under which pid. */
type Life = { at: number; pid: number | null };
const runOf = ({ folder, name, launch }: RunRef): chat.Run => ({
  sessions: folder,
  name,
  launch,
});

const refOf = ({ sessions, name, launch }: chat.Run): RunRef => ({ folder: sessions, name, launch });

/** What RUN's program wrote, null for one unknown here: its launch's own record's, else the one its run file names (PROGRAM), else the default one. */
function wroteOf(run: chat.Run, program?: string) {
  const record = readRecord(run.sessions, run.name);
  const of = record && chat.launchOf(record) === run.launch ? record : { cli: program };
  return unknownProgram(of) ? null : adapterFor(of).wrote;
}

/** The file RUN's conversation is in, by its run file FILE, or, while that names none, by its launch. */
const transcriptOf = (run: chat.Run, file: chat.RunFile) =>
  file.transcript ??
  wroteOf(run, file.program)?.launchFile?.(launchFolder(run.sessions), run.name, run.launch);

/**
 * When RUN's conversation was last written, or, with no file of it, its run file FILE (ms); null: that can't be told.
 */
function lastWrite(run: chat.Run, file: chat.RunFile): number | null {
  const transcript = transcriptOf(run, file);
  try {
    const stat = transcript ? statSync(transcript, { throwIfNoEntry: false }) : null;
    return stat?.mtimeMs ?? chat.runWrittenAt(run);
  } catch {
    // fallback: the caller keeps the run, whose fault takeIn tells
    return null;
  }
}

/**
 * LOG with each run's program's reading of its file; a run whose program gives none is left out.
 */
function readable({ conversation, runs, stops }: logs.Log): LogHere[] {
  const read = runs.flatMap((run): LogHere["runs"] => {
    const { held, transcript, writtenAt } = run;
    const { entries, said, discard, isWhole } = wroteOf(run, run.program) ?? {};
    if (!entries || !said) return [];
    return [
      {
        ...refOf(run),
        held,
        transcript,
        writtenAt,
        rereads: !!discard,
        isWhole: () => isWhole?.(transcript) ?? true,
        entries: (opts) => entries(transcript, opts),
        said: (ask) => said(transcript, ask),
      },
    ];
  });
  if (!read.length) return [];
  return [{ conversation, runs: read, stops: stops.map((s) => ({ ...s, run: refOf(s.run) })) }];
}

/** Why ASK's session may take no mail, by its record: it is being replaced or over, or its name has a newer launch. */
function whyNot({ folder, name, launch }: HandAsk): string | null {
  const record = readRecord(folder, name);
  if (!record) return null;
  if (chat.launchOf(record) === launch) return chat.closedToMail(folder, name, record);
  // Another launch's record: a session about to write its own, or, beside a live one (signed off or not), an old
  // conversation started again, which stands down (stand-down.ts).
  return !record.ended && pidLive(record) ? "another launch has its name" : null;
}

/** The facts sessions gives. The lives it has read are kept between the passes of one courier. */
export function chatFacts(): Omit<CourierFacts, "machine" | "projects" | "holders" | "tellBad"> {
  const lives = new Map<string, Life>();
  /** Since when each run's lock was held whenever takeIn tried it, and each name's whenever its look did. */
  const busy = new Map<string, number>();
  /** By folder: since when each name's lock was held whenever forgetLogs tried it. */
  const unforgotten = new Map<string, Map<string, number>>();
  const keyOf = (folder: string, { record }: Pick<Row, "record">) =>
    `${folder}/${record.pid}/${record.started}`;

  /** Reads the lives of ROWS that are due. */
  async function readLives(folder: string, rows: Row[], now: number) {
    const due = rows.filter((r) => !((lives.get(keyOf(folder, r))?.at ?? 0) > now - LIVE_MS));
    if (!due.length) return;
    const probe = passProbe(due, now);
    const own = new Set<Row>();
    for (const r of due) {
      const p = probe(Number(r.record.pid), now);
      if (p.state === "unknown" || (p.state === "running" && isLive(r.record, p.proc, now))) own.add(r);
    }
    // One whose own process is gone may have been moved to another by its program's service.
    const moved = due.filter((r) => !own.has(r) && isHosted(r.record));
    await readAhead(moved);
    for (const r of due) {
      const s = moved.includes(r) ? liveState(r.record, { now, probe }) : null;
      const up = own.has(r) || s?.state === "live" || s?.state === "unknown";
      const pid = s?.state === "live" ? s.pid : Number(r.record.pid);
      lives.set(keyOf(folder, r), { at: now, pid: up ? pid : null });
    }
  }

  /**
   * What the drivers of FOLDER's launches left on the disk is put in their run files: which conversation a launch is on,
   * where neither a hook nor a companion was up to say it, and the answers that may be missing in its file. The runs
   * for which that failed, by their name and launch, and why: they are tried again at the next call. No lock is waited
   * for, as every session's replies would wait with it: a run whose lock is held is one that failed, told (a why that
   * isn't null) only once it has been for BUSY_MS.
   */
  function takeIn(folder: string): Map<string, string | null> {
    const failed = new Map<string, string | null>();
    for (const run of chat.runsIn(folder)) {
      const of = `${run.name}/${run.launch}`;
      const key = `${folder}/${of}`;
      try {
        const file = chat.readRun(run);
        const { launchLog, lost } = (file && wroteOf(run, file.program)) ?? {};
        if (!file || !lost) continue;
        const log =
          file.conversation === null ? launchLog?.(launchFolder(folder), run.name, run.launch) : null;
        if (log) chat.bindRun(run, { ...log, socket: null }, "", {}, chat.NO_WAIT);
        const transcript = log?.transcript ?? file.transcript;
        for (const a of transcript ? lost(transcript) : []) {
          logs.noteStop(run, a.conversation, a, a.at, chat.NO_WAIT);
          a.noted();
        }
        busy.delete(key);
      } catch (e) {
        // fallback: the run is kept (`look`) and told (`faultsOf`), and the next call tries again
        const held = e instanceof chat.ChatBusy;
        if (!held) busy.delete(key);
        else if (!busy.has(key)) busy.set(key, Date.now());
        const early = held && Date.now() - (busy.get(key) ?? 0) < BUSY_MS;
        failed.set(of, early ? null : e instanceof Error ? e.message : String(e));
      }
    }
    return failed;
  }
  const faultsOf = (failed: Map<string, string | null>) =>
    [...failed].flatMap(([run, why]) => (why === null ? [] : `${run}'s conversation isn't taken in: ${why}`));
  /** The session that KEY of `busy` is FOLDER's look's of, or null: a run's, or another folder's. */
  const nameIn = (folder: string, key: string): string | null => {
    const name = key.startsWith(`${folder}/`) ? key.slice(folder.length + 1) : "/";
    return name.includes("/") ? null : name;
  };
  /** The sessions of FOLDER whose lock has been held at each look for BUSY_MS. */
  const heldLong = (folder: string) => {
    const looked = [...busy].map(([key, since]) => [nameIn(folder, key), since] as const);
    const long = [...looked, ...(unforgotten.get(folder) ?? [])].flatMap(([name, since]) =>
      name === null || Date.now() - since < BUSY_MS ? [] : [`${name}'s chat stays locked`],
    );
    return [...new Set(long)];
  };
  /** Whether RUN, which couldn't be taken in, is still worth trying. */
  const isRecent = (run: chat.Run, file: chat.RunFile, now: number) =>
    now - (lastWrite(run, file) ?? now) < KEEP_MS;

  async function look(folder: string, now: number, keep: (log: LogHere) => boolean) {
    const failed = takeIn(folder);
    const rows = readRecords(folder).filter(
      ({ record }) => record.pid && !record.ended && !unknownProgram(record),
    );
    await readLives(folder, rows, now);
    const bad = chat.badRuns(folder);
    const isBad = (name: string, launch: string) => bad.some((b) => b.name === name && b.launch === launch);
    const pidOf = (r: Row) => lives.get(keyOf(folder, r))?.pid ?? null;
    const runs = rows.flatMap((r): Omit<RunHere, "project">[] => {
      const pid = pidOf(r);
      if (pid === null) return [];
      const { name, record } = r;
      const launch = chat.launchOf(record);
      const unread = isBad(name, launch);
      const file = launch && !unread ? chat.readRun({ sessions: folder, name, launch }) : null;
      const adapter = adapterFor(record);
      const socket = file?.socket ?? null;
      return [
        {
          folder,
          name,
          launch,
          program: adapter.label,
          // By the record, not the run file: that may be gone just after a resume.
          chat: adapter.can.posts || !!record.chat,
          conversation: file?.conversation ?? null,
          owner: file?.owner ?? null,
          socket: socket && (movedSocket(socket, pid) ?? socket),
          turnAt: file?.turn?.at ?? null,
          asking: !!file && chat.isAsking(file, now),
          closed:
            chat.closedToMail(folder, name, record) ??
            (unread ? "its chat file can't be read" : file && chat.isClosing(file, now) ? "closing" : null),
        },
      ];
    });
    // A record this look didn't read is a session's that has just started.
    const live = (record: SessionRecord) => {
      const r = rows.find((row) => row.record.pid === record.pid && row.record.started === record.started);
      return !r || pidOf(r) !== null;
    };
    // A name's runs share its lock: one that is held now is left to the next look, never waited for.
    const held = (name: string) =>
      [...failed.keys()].some((of) => of.startsWith(`${name}/`) && busy.has(`${folder}/${of}`));
    const names = [...new Set(chat.chatRuns(folder).map(({ run }) => run.name))].filter((n) => !held(n));
    const leftIn = (name: string) =>
      chat.atOnce(() =>
        chat.leftOf(folder, name, {
          now,
          live,
          keep: (run, file) =>
            (failed.has(`${run.name}/${run.launch}`) && isRecent(run, file, now)) ||
            logs.logsIn(run, file, true).flatMap(readable).some(keep),
          discard: (run, file) => {
            const { discard } = wroteOf(run, file.program) ?? {};
            for (const log of discard ? logs.logsIn(run, file, true).flatMap((l) => l.runs) : [])
              discard?.(log.transcript);
            // One nobody bound names none.
            const own = file.conversation === null && transcriptOf(run, file);
            if (own) discard?.(own);
          },
        }),
      );
    // One this look leaves out, gone or told by takeIn, is no longer held by its account.
    for (const key of busy.keys()) {
      const name = nameIn(folder, key);
      if (name !== null && !names.includes(name)) busy.delete(key);
    }
    const left = names.flatMap((name) => {
      const key = `${folder}/${name}`;
      try {
        const ids = leftIn(name);
        busy.delete(key);
        return ids.length ? [{ name, ids }] : [];
      } catch (e) {
        // One whose lock is held costs only its own session, until the next look.
        if (!(e instanceof chat.ChatBusy)) throw e;
        if (!busy.has(key)) busy.set(key, Date.now());
        return [];
      }
    });
    return { runs, left, bad, faults: [...faultsOf(failed), ...heldLong(folder)] };
  }

  return {
    look,
    whyNot,
    beginTake: (t) => whenFree(() => chat.beginTake(runOf(t), t.token), BEGIN_WAIT_MS),
    badTake: (t, ids) => whenFree(() => chat.badTake(runOf(t), t.token, ids), TAKE_WAIT_MS),
    settleTake: (t, ids) => whenFree(() => chat.settleTake(runOf(t), t.token, ids), TAKE_WAIT_MS),
    lostTake: (t, ids) =>
      whenFree(() => {
        // As its hook would have: whatever it claimed never reached the agent.
        chat.dropTake(runOf(t), t.token);
        chat.settleTake(runOf(t), t.token, ids);
        chat.forgetTake(runOf(t), t.token);
      }, BRIEF_WAIT_MS),
    openTakes: (folder, now) =>
      chat
        .openTakes(folder, now)
        .map(({ run, ...take }) => ({ folder, name: run.name, launch: run.launch, ...take })),
    setOwner: (run, conversation, owner, ours) =>
      whenFree(() => chat.setOwner(runOf(run), conversation, owner, ours), BRIEF_WAIT_MS),
    clearLeft: (folder, name, ids) => whenFree(() => chat.clearLeft(folder, name, ids), BRIEF_WAIT_MS),
    logs: (folder) => {
      // As the last look read them: a session that has just started runs.
      const live = (record: SessionRecord) => lives.get(keyOf(folder, { record }))?.pid !== null;
      // Published, it has nothing to forget.
      unforgotten.delete(folder);
      // First, on the publisher's own beat: a launch nobody bound is read as soon as any other.
      const failed = faultsOf(takeIn(folder));
      const found = logs.logsOf(folder, { live });
      return {
        logs: found.logs.flatMap(readable),
        faults: [...found.faults, ...failed, ...heldLong(folder)],
      };
    },
    readLog: (run, conversation, seen) =>
      whenFree(() => logs.readLog(runOf(run), conversation, seen), BRIEF_WAIT_MS),
    stopTold: (stop, entry, open) =>
      whenFree(() => logs.stopTold(runOf(stop.run), stop.id, entry, open), BRIEF_WAIT_MS),
    forgetLogs: (folder) => {
      const was = unforgotten.get(folder);
      const held = logs.forgetLogs(folder).map((name) => [name, was?.get(name) ?? Date.now()] as const);
      unforgotten.set(folder, new Map(held));
    },
    flag: ({ folder, name }, up) => {
      const file = chat.mailFlag(folder, name);
      if (up === existsSync(file)) return;
      if (!up) return rmSync(file, { force: true });
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "");
    },
    wake: (run, text) =>
      run.socket ? postToInbox(run.socket, text) : Promise.resolve({ ok: false, reason: "it has no socket" }),
  };
}
