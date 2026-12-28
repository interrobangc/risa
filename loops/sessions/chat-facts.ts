// What the machine's courier is told of the sessions of a records folder (realtime-chat-courier-1): messaging's
// CourierFacts, as far as sessions knows them, from the records and the run files (chat-run.ts).
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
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

/** How long a run whose conversation can't be asked for is kept: as long as the publisher keeps one it can't read. */
const UNREAD_MS = 30 * 24 * 60 * 60_000;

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

/**
 * LOG with each run's program's reading of its file; a run whose program gives none is left out.
 */
function readable({ conversation, runs, stops }: logs.Log): LogHere[] {
  const read = runs.flatMap((run): LogHere["runs"] => {
    const { held, transcript, writtenAt } = run;
    const { entries, said, discard } = wroteOf(run, run.program) ?? {};
    if (!entries || !said) return [];
    return [
      {
        ...refOf(run),
        held,
        transcript,
        writtenAt,
        rereads: !!discard,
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
export function chatFacts(): Omit<CourierFacts, "machine" | "projects" | "holders"> {
  const lives = new Map<string, Life>();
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
   * for which that failed, by their name and launch, and why: they are tried again at the next call.
   */
  function takeIn(folder: string): Map<string, string> {
    const failed = new Map<string, string>();
    for (const run of chat.runsIn(folder))
      try {
        const file = chat.readRun(run);
        const { launchLog, lost } = (file && wroteOf(run, file.program)) ?? {};
        if (!file || !lost) continue;
        const log =
          file.conversation === null ? launchLog?.(launchFolder(folder), run.name, run.launch) : null;
        if (log) chat.bindRun(run, { ...log, socket: null }, "", {});
        const transcript = log?.transcript ?? file.transcript;
        for (const a of transcript ? lost(transcript) : []) {
          logs.noteStop(run, a.conversation, a, a.at);
          a.noted();
        }
      } catch (e) {
        // fallback: the run is kept (`look`) and told (`logs`), and the next call tries again
        failed.set(`${run.name}/${run.launch}`, e instanceof Error ? e.message : String(e));
      }
    return failed;
  }

  async function look(folder: string, now: number, keep: (log: LogHere) => boolean) {
    const failed = takeIn(folder);
    const rows = readRecords(folder).filter(
      ({ record }) => record.pid && !record.ended && !unknownProgram(record),
    );
    await readLives(folder, rows, now);
    const pidOf = (r: Row) => lives.get(keyOf(folder, r))?.pid ?? null;
    const runs = rows.flatMap((r): Omit<RunHere, "project">[] => {
      const pid = pidOf(r);
      if (pid === null) return [];
      const { name, record } = r;
      const launch = chat.launchOf(record);
      const file = launch ? chat.readRun({ sessions: folder, name, launch }) : null;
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
            chat.closedToMail(folder, name, record) ?? (file && chat.isClosing(file, now) ? "closing" : null),
        },
      ];
    });
    // A record this look didn't read is a session's that has just started.
    const live = (record: SessionRecord) => {
      const r = rows.find((row) => row.record.pid === record.pid && row.record.started === record.started);
      return !r || pidOf(r) !== null;
    };
    const names = [...new Set(chat.chatRuns(folder).map(({ run }) => run.name))];
    const left = names
      .map((name) => ({
        name,
        ids: chat.leftOf(folder, name, {
          now,
          live,
          keep: (run, file) =>
            (failed.has(`${run.name}/${run.launch}`) && now - file.made < UNREAD_MS) ||
            logs.logsIn(run, file, true).flatMap(readable).some(keep),
          discard: (run, file) => {
            const { discard } = wroteOf(run, file.program) ?? {};
            for (const log of discard ? logs.logsIn(run, file, true).flatMap((l) => l.runs) : [])
              discard?.(log.transcript);
          },
        }),
      }))
      .filter(({ ids }) => ids.length);
    return { runs, left };
  }

  return {
    look,
    whyNot,
    beginTake: (t) => chat.beginTake(runOf(t), t.token),
    badTake: (t, ids) => chat.badTake(runOf(t), t.token, ids),
    settleTake: (t, ids) => chat.settleTake(runOf(t), t.token, ids),
    lostTake: (t, ids) => {
      // As its hook would have: whatever it claimed never reached the agent.
      chat.dropTake(runOf(t), t.token);
      chat.settleTake(runOf(t), t.token, ids);
      chat.forgetTake(runOf(t), t.token);
    },
    openTakes: (folder, now) =>
      chat
        .openTakes(folder, now)
        .map(({ run, ...take }) => ({ folder, name: run.name, launch: run.launch, ...take })),
    setOwner: (run, conversation, owner, ours) => chat.setOwner(runOf(run), conversation, owner, ours),
    clearLeft: chat.clearLeft,
    logs: (folder) => {
      // As the last look read them: a session that has just started runs.
      const live = (record: SessionRecord) => lives.get(keyOf(folder, { record }))?.pid !== null;
      // First, on the publisher's own beat: a launch nobody bound is read as soon as any other.
      const failed = [...takeIn(folder)].map(([run, why]) => `${run}'s conversation isn't taken in: ${why}`);
      const found = logs.logsOf(folder, { live });
      return { logs: found.logs.flatMap(readable), faults: [...found.faults, ...failed] };
    },
    readLog: (run, conversation, seen) => logs.readLog(runOf(run), conversation, seen),
    stopTold: (stop, entry) => logs.stopTold(runOf(stop.run), stop.id, entry),
    forgetLogs: logs.forgetLogs,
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
