#!/usr/bin/env node
// tend: the lane problems the tender acts on, and the step for each (queue-tender).
//
//   tend [--json]                     first line `tender: live` or `tender: none` (a live
//                                     record named `tender`, kind `tender`), second line
//                                     `coordinator: live` or `coordinator: none`
//                                     (coordinator-live.ts coordinatorLive); then each item:
//                                     its step, key, session and ask, the line to run or send,
//                                     and why; last, a `watchdog:` line when the autostart
//                                     job runs another release's watchdog (RISA-1436).
//                                     --json: { tender, coordinator, items }
//   tend --mark <key> nudged|answered|restarted|handed
//                                     record what the tender did for an item, in
//                                     .loops/.tender.json (written atomically: tmp, then rename)
//   tend --stop-stuck <pid>           stop a stuck dispatcher (TERM, KILL after the grace:
//                                     dispatch/dispatch-tick.ts stopPid), only while its lock still
//                                     names PID and its tick is still past the stale limit
//   tend --watch                      poll every RISA_TEND_POLL seconds (30), on the hub also
//                                     woken by the asks channel (asks/asks-listen.ts), and exit 0 printing
//                                     the keys of items new since it started (a stall that
//                                     appeared, a nudged stall whose wait has passed, a dead
//                                     dispatcher, a report, a new ingest count, mail to the tender
//                                     not yet shown to it, RISA-4138); never on a timer.
//                                     It fetches the inbox store on its first read and then
//                                     once every INBOX_FETCH_POLLS polls' time (ten minutes at
//                                     the default poll), however often it wakes; plain `tend`
//                                     always fetches it. While the asks can't be listed (a hub
//                                     outage) it backs off and says so once, and once more when
//                                     they can again (sessions/tend-backoff.ts, RISA-4335)
//   tend --done <id>                  mark a message of the tender's own box done (read); one
//                                     already done, as by a reply, is a success (RISA-4539)
//                                     (sessions/tend-mail.ts, RISA-4138)
//
// The plan is pure (tendPlan) over facts the CLI gathers from the main checkout's .loops,
// found from the asks folder (RISA_ASKS_DIR, as asks.ts factsPaths does): the dispatcher's
// state (.dispatch.json: `stuck.sessions`, dispatch-stuck's StuckEntry, and `stopped`, its
// stop mark), its lock (.dispatch.lock, commands/status-extra's lockPid; alive or not), the open asks
// of the dispatcher's stall session (STUCK_SESSION), the session records (RISA_SESSIONS_DIR)
// and the tender's own state (.loops/.tender.json: { marks: { <key>: { mark, at } },
// restarts: [<ISO>…] }), whether a coordinator is live (the same records), the project's
// name as `message` takes it (the config's store name, as report.ts reportTarget finds it),
// the report messages left to the tender (the project's own mailbox, messages.ts
// ownMailbox: each undone message leftToTender holds with a coordinator live, under
// REPORT_MIN minutes, RISA_REPORT_MIN), the oldest message there left undone past
// UNDONE_MIN minutes with a coordinator live (messages.ts staleUndone, RISA_UNDONE_MIN;
// not one leftToTender holds) and the inbox lines an ingest would still file
// (sessions/tend-inbox.ts inboxPending). It reads the dispatcher's files and never writes them.
//
// The steps:
//   - nudge: a stall (key `stall:<session>:<since>`) whose question is open, not an idle
//     standing topic's, not yet nudged: `line` is the SendMessage text for the session.
//   - answer: an idle standing topic's stall (StuckEntry `idle`) with its question open, at
//     once: `line` is the `answer <id> "close it out"` (STUCK_IDLE_OPTIONS[0]) to run, then
//     the report to file.
//   - to-user: with no coordinator live, a nudged stall whose question is still open
//     RISA_TENDER_NUDGE_MIN (10) minutes after the nudge: `line` is `asks --to-user <id>`; or
//     a dead dispatcher after two restarts by the tender within 24 hours: `line` is what the
//     question should say (the tender files it past its skeptic).
//   - to-coordinator: the same two with a coordinator live (agent-roles-tender): the stall's
//     `line` is `asks --to-coordinator <id>`; the dead dispatcher's is a `message <project>
//     "The tender: …"` saying it died again and wasn't restarted. Marked `handed`, as to-user.
//   - restart: the dispatcher's lock names a gone pid (key `dispatch:<pid>`) with no stop
//     mark for it (it died, RISA-1030): `line` is `dispatch --restart`. One stopped on
//     purpose is never restarted. A live lock pid whose last tick (.dispatch.json
//     lastTickAt) is older than the stale limit (RISA_DISPATCH_STALE, dispatch/dispatch-tick.ts) is
//     stuck (key `dispatch-stuck:<pid>`, RISA-1461): `line` is `tend --stop-stuck <pid>`,
//     then `dispatch --restart`; a repeat within a day says "stuck again", and past
//     RESTART_MAX restarts it goes to the user as a death does. An unknown age is never stuck.
//   - nudge (RISA-1493): with a coordinator live, the oldest message left undone in the
//     mailbox past UNDONE_MIN minutes (key `undone:<message id>`), not yet marked: `line` is
//     the SendMessage text for the coordinator, naming the message. Once per message id: the
//     tender marks it nudged. None with no coordinator live (dispatch/keep-alive.ts reopens a dead one).
//   - file (agent-roles-tender): one per report the tender owns (key `report:<message id>`),
//     its `text` the report's: `line` is `messages --done <id>`, run once it is filed. No mark:
//     it goes when the message is done, or when its window ends (then it is the coordinator's).
//   - ingest: the inbox store holds lines not filed yet (key `ingest:<count>`): `line` is the
//     project's own `backlog ingest`. No mark: it goes when none is left. None with no store.
//   - to-coordinator / to-user (RISA-2524): a live session waiting on the user (a permission
//     prompt or a dialog) RISA_TEND_WAIT_MIN (5) minutes or more (key `waiting:<session>:<since>`,
//     sessions/tend-waiting.ts): with a coordinator live, `line` is the `message` telling it;
//     with none, the question to ask. Marked `handed`.
//   - read (RISA-4138): one per undone message in the tender's own box (key `mail:<id>`,
//     sessions/tend-mail.ts), its `text` the message's: `line` is `tend --done <id>`, run once
//     it is acted on. No mark: it goes when the message is done.
// The file, read and ingest items come after the lane items.
// Never `rotate it now`: a stall that outlasts its nudge goes to the user (or the coordinator). A stall whose
// question is answered or gone, or that the state marks answered or handed, gives nothing.
import { renameSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { awaitsAnswer, factsPaths, fromHere, listAsks, tenderLive } from "../asks/asks.ts";
import type { Ask } from "../asks/asks.ts";
import { asksWaiter } from "../asks/asks-listen.ts";
import { asksProjectOf, storeFor } from "../asks/asks-store.ts";
import { otherRelease, otherReleaseLine } from "../dispatch/autostart.ts";
import { loadConfig, toolCmd } from "../config/config.ts";
import { coordinatorLive } from "./coordinator-live.ts";
import { STUCK_IDLE_OPTIONS, STUCK_SESSION } from "../dispatch/dispatch-stuck.ts";
import {
  STALE_S,
  isStuck,
  minutesOf,
  pidAlive,
  pidDying,
  staleLimitS,
  stopPid,
  tickAgeS,
} from "../dispatch/dispatch-tick.ts";
import { isMain } from "../shared/is-main.mjs";
import { COORDINATOR } from "./coordinator-live.ts";
import {
  REPORT_MIN,
  leftToTender,
  listMessagesHere,
  mayHold,
  ownMailbox,
  staleUndone,
  undoneMinOf,
} from "../asks/messages.ts";
import { liveState, readRecords, passProbe } from "./sessions.ts";
import { thisMachine } from "../store/live-backend.ts";
import { storeNameOf } from "../fleet/peers.ts";
import { lockPid } from "../commands/status-extra.ts";
import { inboxPending } from "./tend-inbox.ts";
import { asksBackoff, watchLoop } from "./tend-backoff.ts";
import { TENDER, stampShown, tenderDone, tenderMail } from "./tend-mail.ts";
import { type LiveRecord, WAIT_MIN, waitingItems, waitingSessions } from "./tend-waiting.ts";
import type { Waiting } from "./tend-waiting.ts";

/** Whether a tender is live: asks.ts tenderLive, exported here for tend's readers. */
export { tenderLive };

/** Minutes after a nudge before a stall still open goes to the user (RISA_TENDER_NUDGE_MIN). */
export const NUDGE_MIN = 10;
/** Restarts by the tender within RESTART_WINDOW_MS before a death goes to the user. */
export const RESTART_MAX = 2;
export const RESTART_WINDOW_MS = 24 * 60 * 60_000;
/** The marks `tend --mark` takes. */
export const MARKS = ["nudged", "answered", "restarted", "handed"];
/** Seconds between `tend --watch`'s polls (RISA_TEND_POLL). */
export const POLL_S = 30;
/** `tend --watch` fetches the inbox store on one poll in this many (ten minutes at POLL_S). */
export const INBOX_FETCH_POLLS = 20;

export type Stall = { pid?: number; since: number; askId?: string; idle?: boolean; answer?: string };
/**
 * `asks`: the open asks of STUCK_SESSION; `tickAge`: the dispatcher's last tick's age in
 * seconds (null: unknown); `staleS`: the stale limit; `coordinator`: whether one is live;
 * `project`: the project's name as `message` takes it; `reports`: the report messages the
 * tender owns; `undone`: the mailbox's messages left undone past the limit, oldest first;
 * `inboxNew`: the inbox store's lines not filed yet; `waiting`: the live sessions waiting
 * on the user (sessions/tend-waiting.ts, RISA-2524)
 */
export type TendFacts = {
  stuck?: Record<string, Stall>;
  asks?: any[];
  lock?: { pid: number | null; alive: boolean };
  stopped?: { pid?: number; why?: string; stoppedAt?: string } | null;
  tickAge?: number | null;
  staleS?: number;
  coordinator?: boolean;
  project?: string;
  reports?: { id: string; text: string }[];
  undone?: { id: string; sentAt: string }[];
  inboxNew?: number;
  waiting?: Waiting[];
  mail?: { id: string; text: string; from?: string }[];
};
export type TendState = { marks?: Record<string, { mark: string; at: string }>; restarts?: string[] };
/** `text`: a file item's report */
export type TendItem = {
  key: string;
  step: "nudge" | "answer" | "to-user" | "to-coordinator" | "restart" | "file" | "read" | "ingest";
  session?: string;
  askId?: string;
  line: string;
  why: string;
  text?: string;
};

/** An ISO time as hh:mm UTC. */
const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16) + " UTC";

/**
 * The lane problems and the step for each. Pure.
 * opts: cmd: the command's name in the lines; backlogCmd: the backlog command's (default
 *   `<cmd> backlog`); reportMin: the tender's report window, for the file items' why
 */
export function tendPlan(
  facts: TendFacts,
  state: TendState,
  now: number,
  {
    nudgeMin = NUDGE_MIN,
    cmd = "risa",
    backlogCmd = `${cmd} backlog`,
    reportMin = REPORT_MIN,
    waitMin = WAIT_MIN,
  }: { nudgeMin?: number; cmd?: string; backlogCmd?: string; reportMin?: number; waitMin?: number } = {},
): TendItem[] {
  const marks = state?.marks ?? {};
  const open = new Map((facts.asks ?? []).filter(awaitsAnswer).map((a) => [a.id, a]));
  const items: TendItem[] = [];
  for (const [session, e] of Object.entries(facts.stuck ?? {})) {
    const ask = e?.askId ? open.get(e.askId) : undefined;
    if (!ask || e.answer) continue; // no question, or answered or gone
    const key = `stall:${session}:${e.since}`;
    const mark = marks[key];
    if (mark?.mark === "handed" || mark?.mark === "answered") continue;
    const since = Number.isFinite(e.since) ? hhmm(e.since) : "a while";
    if (e.idle) {
      const close = STUCK_IDLE_OPTIONS[0];
      items.push({
        key,
        step: "answer",
        session,
        askId: ask.id,
        line:
          `${cmd} answer ${ask.id} "${close}"; then ${cmd} ask --topic ${ask.topic} --report ` +
          `"The tender answered ${ask.id} '${close}': ${session} was idle and holding a lane since ${since}. Veto: say so."`,
        why: `${session} is an idle standing topic stalled since ${since}; its question ${ask.id} is open`,
      });
      continue;
    }
    if (mark?.mark !== "nudged") {
      items.push({
        key,
        step: "nudge",
        session,
        askId: ask.id,
        line:
          `The dispatcher sees you stalled since ${since} (its question ${ask.id}). ` +
          "Check your waits and background jobs, and carry on with your topic.",
        why: `${session} stalled since ${since} with ${ask.id} open, not yet nudged`,
      });
      continue;
    }
    const at = Date.parse(mark.at);
    if (Number.isNaN(at) || now - at >= nudgeMin * 60_000)
      items.push({
        key,
        step: facts.coordinator ? "to-coordinator" : "to-user",
        session,
        askId: ask.id,
        line: `${cmd} asks --${facts.coordinator ? "to-coordinator" : "to-user"} ${ask.id}`,
        why: `${session} is still stalled ${nudgeMin}+ minutes after its nudge; ${ask.id} is still open`,
      });
  }
  const pid = facts.lock?.pid ?? null;
  const recentRestarts = () =>
    (state?.restarts ?? []).filter((t) => {
      const ms = Date.parse(t);
      return !Number.isNaN(ms) && now - ms < RESTART_WINDOW_MS && ms <= now;
    });
  const age = facts.tickAge;
  if (pid !== null && isStuck(facts.lock?.alive === true, age, facts.staleS ?? STALE_S)) {
    const key = `dispatch-stuck:${pid}`;
    const mark = marks[key]?.mark;
    if (mark !== "handed" && mark !== "restarted") {
      const recent = recentRestarts();
      const ago = minutesOf(age as number);
      const again = recent.length
        ? ` again, after ${recent.length} restart${recent.length > 1 ? "s" : ""} by the tender within a day`
        : "";
      items.push(
        recent.length >= RESTART_MAX
          ? {
              key,
              step: "to-user",
              line:
                `The dispatcher is stuck again (pid ${pid} alive, last ticked ${ago} min ago) after ${recent.length} ` +
                `restarts by the tender within a day. Stop and restart it once more, or leave it to look into why?`,
              why: `a third stuck dispatcher within 24 hours: the tender's restarts didn't hold`,
            }
          : {
              key,
              step: "restart",
              line: `${cmd} tend --stop-stuck ${pid} && ${cmd} dispatch --restart`,
              why: `the dispatcher's pid ${pid} is alive but last ticked ${ago} min ago: stuck${again}`,
            },
      );
    }
  }
  const stopped = facts.stopped && typeof facts.stopped.why === "string" ? facts.stopped : null;
  if (pid !== null && !facts.lock?.alive && !(stopped && stopped.pid === pid)) {
    const key = `dispatch:${pid}`;
    const mark = marks[key]?.mark;
    if (mark !== "handed" && mark !== "restarted") {
      const recent = recentRestarts();
      const died = `The dispatcher died again (pid ${pid} gone, no clean stop) after ${recent.length} restarts by the tender within a day`;
      items.push(
        recent.length >= RESTART_MAX
          ? facts.coordinator
            ? {
                key,
                step: "to-coordinator",
                line: `${cmd} message ${facts.project ?? "<project>"} "The tender: ${died}; I haven't restarted it. Restart it once more, or leave it stopped to look into why?"`,
                why: `a third death within 24 hours: the tender's restarts didn't hold`,
              }
            : {
                key,
                step: "to-user",
                line: `${died}. Restart it once more, or leave it stopped to look into why?`,
                why: `a third death within 24 hours: the tender's restarts didn't hold`,
              }
          : {
              key,
              step: "restart",
              line: `${cmd} dispatch --restart`,
              why: `the dispatcher's lock names pid ${pid}, gone, with no stop mark: it died`,
            },
      );
    }
  }
  items.push(
    ...waitingItems(facts.waiting ?? [], marks, now, {
      waitMin,
      coordinator: facts.coordinator === true,
      cmd,
      project: facts.project,
    }),
  );
  const oldest = facts.coordinator ? facts.undone?.[0] : undefined;
  if (oldest && !marks[`undone:${oldest.id}`]) {
    const at = Date.parse(oldest.sentAt);
    const since = Number.isFinite(at) ? hhmm(at) : "a while";
    items.push({
      key: `undone:${oldest.id}`,
      step: "nudge",
      session: COORDINATOR,
      line:
        `Message ${oldest.id} has waited undone in your mailbox since ${since}. ` +
        `Read your messages (${cmd} messages) and act on it, or mark it done (${cmd} messages --done ${oldest.id}).`,
      why: `the coordinator is live but ${oldest.id} has been undone since ${since}, not yet nudged`,
    });
  }
  for (const r of facts.reports ?? [])
    items.push({
      key: `report:${r.id}`,
      step: "file",
      line: `${cmd} messages --done ${r.id}`,
      text: r.text,
      why: `report ${r.id} is the tender's to file for its first ${reportMin} minutes; after that it is the coordinator's`,
    });
  for (const m of facts.mail ?? [])
    items.push({
      key: `mail:${m.id}`,
      step: "read",
      line: `${cmd} tend --done ${m.id}`,
      text: m.text,
      why: `message ${m.id} was sent to the tender${m.from ? ` by ${m.from}` : ""}; act on it, then mark it done`,
    });
  const n = facts.inboxNew ?? 0;
  if (n > 0)
    items.push({
      key: `ingest:${n}`,
      step: "ingest",
      line: `${backlogCmd} ingest`,
      why: `the inbox store holds ${n} line${n > 1 ? "s" : ""} not filed yet`,
    });
  return items;
}

/** The state with KEY marked MARK at NOW (restarted also counts a restart). Pure. */
export function markState(state: TendState, key: string, mark: string, now: number): TendState {
  if (!MARKS.includes(mark)) throw new Error(`a mark is one of ${MARKS.join(", ")}: not ${mark}`);
  if (!key) throw new Error("a mark needs a key");
  const at = new Date(now).toISOString();
  return {
    ...state,
    marks: { ...state.marks, [key]: { mark, at } },
    restarts: mark === "restarted" ? [...(state.restarts ?? []), at] : (state.restarts ?? []),
  };
}

/**
 * The items as text: the tender and coordinator lines, then one block per item (a file
 * item's report text under its line, indented). Pure.
 */
export function formatPlan(live: boolean, coordinator: boolean, items: TendItem[]) {
  const head = `tender: ${live ? "live" : "none"}\ncoordinator: ${coordinator ? "live" : "none"}`;
  if (!items.length) return `${head}\nnothing to do`;
  const blocks = items.map(
    (i) =>
      `${i.step}  ${i.key}${i.session ? `  ${i.session}` : ""}${i.askId ? `  ${i.askId}` : ""}\n` +
      `    ${i.line}\n` +
      (i.text
        ? i.text
            .split("\n")
            .map((l) => `      ${l}\n`)
            .join("")
        : "") +
      `    why: ${i.why}`,
  );
  return [head, ...blocks].join("\n");
}

// ---- the CLI ----

/** The files, from the asks folder: the main checkout's .loops is its parent. */
export function tendPaths(asksDir: string, env = process.env) {
  const loops = dirname(asksDir);
  return {
    main: dirname(loops),
    asks: asksDir,
    sessions: factsPaths(asksDir, env).sessionsDir,
    dispatchState: join(loops, ".dispatch.json"),
    lock: join(loops, ".dispatch.lock"),
    state: join(loops, ".tender.json"),
  };
}

const readJson = (file: string) => {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return v && typeof v === "object" ? v : {};
  } catch (e) {
    // A file not written yet is normal.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`tend: can't read ${file}: ${(e as Error).message}`);
    return {};
  }
};

/**
 * The lock's facts: its pid and whether it is alive, read as the dispatcher reads its own
 * (dispatch-tick's pidAlive: a zombie or exiting pid is stopped, RISA-2512).
 */
export function lockFacts(lock: string, alive: (pid: number) => boolean = pidAlive) {
  const pid = lockPid(lock);
  return { pid, alive: pid !== null && alive(pid) };
}

/** The report window, in minutes: RISA_REPORT_MIN (0 or more), else REPORT_MIN. */
function reportMinOf(env = process.env) {
  const v = env.RISA_REPORT_MIN;
  const n = v == null || v === "" ? NaN : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : REPORT_MIN;
}

/**
 * Says a mailbox that can't be read once per kind of error (its code, else its name) until one
 * is read again: a `--watch` reads it every poll, and one outage's HubDown has two texts
 * (RISA-3515). WHAT names the box and what is left out; each box has a teller of its own, so
 * one box's good read never resets another's outage (RISA-4524).
 */
export function mailTeller(
  say: (line: string) => void = (line) => console.error(line),
  what = { box: "the mailbox", left: "its reports are" },
) {
  let told: string | null = null;
  return {
    read: () => void (told = null),
    failed: (e: any) => {
      const kind = String(e?.code ?? e?.name);
      if (kind !== told) say(`tend: ${what.box} can't be read, so ${what.left} left out: ${e?.message}`);
      told = kind;
    },
  };
}
const mailbox = mailTeller();
const tenderBox = mailTeller(undefined, { box: "the tender's own box", left: "its mail is" });

/**
 * The facts and the tender's liveness, gathered from the files; `fetch` fetches the inbox
 * store before counting its lines. Exported for its test.
 */
export async function gather(p: ReturnType<typeof tendPaths>, env = process.env, { fetch = false } = {}) {
  const now = Date.now();
  const ds = readJson(p.dispatchState);
  let sessions: { name: string; kind?: string; live: boolean }[] = [];
  let liveRecords: LiveRecord[] = [];
  let tenderStarted: string | null = null;
  try {
    const read = readRecords(p.sessions);
    tenderStarted = read.find((r: any) => r.name === TENDER)?.record?.started ?? null;
    const probe = passProbe(read, now);
    const records = read.map((r: any) => {
      const st = liveState(r.record, { now, probe });
      return { ...r, live: st.state !== "dead", pid: st.state === "live" ? st.pid : undefined };
    });
    sessions = records.map(({ name, record, live }: any) => ({ name, kind: record.kind, live }));
    // The waiting pass reuses this probe (RISA-2528): one ps and one daemon read a
    // poll; a moved headless session's live pid finds its heartbeat (RISA-3357).
    liveRecords = records
      .filter((r: any) => r.live)
      .map(({ name, record, pid }: any) => ({ name, record, ...(pid ? { pid } : {}) }));
  } catch (e) {
    console.error(`tend: can't list the sessions, so none count as live: ${(e as Error).message}`);
  }
  let asks: Ask[] = [];
  let asksError: unknown;
  try {
    // This machine's dispatcher's only (RISA-1798): another's stall question is its own tender's.
    asks = listAsks(p.asks).filter((a) => a.session === STUCK_SESSION && fromHere(a, thisMachine(env)));
  } catch (e) {
    // No asks folder is normal: no open questions.
    // Another error is the caller's to say: once a run, or once an outage (tend-backoff.ts).
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") asksError = e;
  }
  let project;
  try {
    project = storeNameOf(loadConfig({ env }).config);
  } catch {
    // fallback: no loadable config: the line names a placeholder
  }
  const coordinator = coordinatorLive({ sessions });
  let reports: { id: string; text: string }[] = [];
  let undone: { id: string; sentAt: string }[] = [];
  try {
    const reportMin = reportMinOf(env);
    const own = ownMailbox(p.main, env);
    const mail = mayHold(own, now) ? await listMessagesHere(own, { now }) : [];
    const tenders = (m: any) => leftToTender(m, { tender: true, coordinator }, now, reportMin);
    reports = mail.filter(tenders).map((m) => ({ id: m.id, text: m.text }));
    if (coordinator)
      undone = staleUndone(
        mail.filter((m) => !tenders(m)),
        now,
        undoneMinOf(env),
      ).map((m) => ({ id: m.id, sentAt: m.sentAt }));
    mailbox.read();
  } catch (e) {
    // An unreadable mailbox, or one on a hub that can't serve: no reports, said once per kind.
    mailbox.failed(e);
  }
  // The tender's own box (RISA-4138): mail sent `--to tender`.
  let own: Awaited<ReturnType<typeof tenderMail>> | null = null;
  try {
    own = await tenderMail(p.main, tenderStarted, env, now);
    tenderBox.read();
  } catch (e) {
    tenderBox.failed(e);
  }
  const facts: TendFacts = {
    stuck: ds.stuck?.sessions ?? {},
    asks,
    lock: lockFacts(p.lock),
    stopped: ds.stopped ?? null,
    tickAge: tickAgeS(ds, now),
    staleS: staleLimitS(env),
    coordinator,
    project,
    reports,
    undone,
    inboxNew: await inboxPending(p.main, { fetch }),
    waiting: waitingSessions(p.sessions, { now, live: liveRecords }),
    mail: (own?.mail ?? []).map(({ fresh: _, ...m }) => m),
  };
  return { facts, live: tenderLive({ sessions }), coordinator: facts.coordinator === true, asksError, own };
}

const minutes = (v: string | undefined, d: number) => (Number(v) > 0 ? Number(v) : d);

async function plan(p: ReturnType<typeof tendPaths>, { fetch = true } = {}) {
  const { facts, live, coordinator, asksError, own } = await gather(p, process.env, { fetch });
  const items = tendPlan(facts, readJson(p.state), Date.now(), {
    nudgeMin: minutes(process.env.RISA_TENDER_NUDGE_MIN, NUDGE_MIN),
    cmd: toolCmd.prd,
    backlogCmd: toolCmd.backlog,
    reportMin: reportMinOf(),
    waitMin: minutes(process.env.RISA_TEND_WAIT_MIN, WAIT_MIN),
  });
  // The mail items not yet shown to the tender's session: a watch wakes on them even at its first read.
  const fresh = new Set((own?.mail ?? []).filter((m) => m.fresh).map((m) => `mail:${m.id}`));
  return { live, coordinator, items, asksError, own, fresh };
}

const sayAsksError = (e: unknown) => e && console.error(`tend: can't list the asks: ${(e as Error).message}`);

async function main(argv: string[]) {
  const asksDir = process.env.RISA_ASKS_DIR;
  if (!asksDir) {
    console.error(`RISA_ASKS_DIR isn't set (run this through ${toolCmd.prd} tend)`);
    return 2;
  }
  const p = tendPaths(asksDir);
  if (argv[0] === "--mark") {
    const [, key, mark, ...rest] = argv;
    if (!key || !mark || rest.length) {
      console.error(`usage: tend --mark <key> ${MARKS.join("|")}`);
      return 2;
    }
    try {
      const next = markState(readJson(p.state), key, mark, Date.now());
      const tmp = `${p.state}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
      renameSync(tmp, p.state);
    } catch (e) {
      console.error(`tend: ${(e as Error).message}`);
      return 2;
    }
    console.log(`${key} ${mark}`);
    return 0;
  }
  if (argv[0] === "--done") {
    if (!argv[1] || argv.length !== 2) {
      console.error("usage: tend --done <id>");
      return 2;
    }
    try {
      console.log(`${(await tenderDone(p.main, argv[1])).id} done`);
    } catch (e) {
      console.error(`tend: ${(e as Error).message}`);
      return 1;
    }
    return 0;
  }
  if (argv[0] === "--stop-stuck") {
    const pid = Number(argv[1]);
    if (!Number.isInteger(pid) || pid <= 0 || argv.length !== 2) {
      console.error("usage: tend --stop-stuck <pid>");
      return 2;
    }
    // Only the one still stuck: the lock still names it, alive, its tick still stale. One
    // already a zombie or exiting (facts read it stopped) still goes to stopPid, which takes
    // it for stopped (RISA-2295, RISA-2512).
    const { facts, asksError } = await gather(p);
    sayAsksError(asksError);
    const named = facts.lock?.pid === pid;
    const dying = named && !facts.lock!.alive && pidDying(pid);
    if (!named || !isStuck(facts.lock!.alive || dying, facts.tickAge, facts.staleS)) {
      console.error(
        `tend: pid ${pid} isn't a stuck dispatcher now (its lock or its tick says otherwise): left alone`,
      );
      return 1;
    }
    if (!(await stopPid(pid))) {
      console.error(`tend: the stuck dispatcher (pid ${pid}) didn't stop after TERM and KILL`);
      return 1;
    }
    console.log(`stopped the stuck dispatcher (pid ${pid})`);
    return 0;
  }
  if (argv[0] === "--watch" && argv.length === 1) {
    const poll =
      (Number(process.env.RISA_TEND_POLL) > 0 ? Number(process.env.RISA_TEND_POLL) : POLL_S) * 1000;
    const first = await plan(p, { fetch: true });
    // Mail not yet shown to the tender isn't seen: a watch started again wakes on what came while none ran.
    const seen = new Set(first.items.filter((i) => !first.fresh.has(i.key)).map((i) => `${i.key} ${i.step}`));
    let last = first;
    const backoff = asksBackoff();
    if (first.asksError) backoff.failed(first.asksError);
    // The inbox fetch is by time (one in INBOX_FETCH_POLLS polls' worth), however often a notification wakes it.
    let fetchedAt = Date.now();
    let waiter: ReturnType<typeof asksWaiter> | null = null as ReturnType<typeof asksWaiter> | null; // set in the wait callback, which TS doesn't follow
    try {
      const keys = await watchLoop({
        poll,
        backoff,
        // Backing off, a plain timer: the asks channel's hub is the one not answering.
        wait: async (ms, backingOff) => {
          let hub = false;
          try {
            hub = !backingOff && storeFor(p.asks).form === "hub";
          } catch {
            // fallback: an unreadable config: poll as on files
          }
          if (hub) {
            waiter ??= asksWaiter({ project: asksProjectOf(p.asks, process.env), env: process.env });
            return waiter.next(ms);
          }
          if (!backingOff) {
            await waiter?.close();
            waiter = null;
          }
          await new Promise((r) => setTimeout(r, ms));
        },
        check: async () => {
          const fetch = Date.now() - fetchedAt >= INBOX_FETCH_POLLS * poll;
          if (fetch) fetchedAt = Date.now();
          last = await plan(p, { fetch });
          const { items, asksError } = last;
          const keys = items.filter((i) => !seen.has(`${i.key} ${i.step}`)).map((i) => i.key);
          return { keys, asksError };
        },
      });
      // Stamp the mail it wakes on shown, so the next watch doesn't wake on it again.
      const shown = keys.filter((k) => k.startsWith("mail:")).map((k) => k.slice("mail:".length));
      if (last.own) {
        try {
          await stampShown(last.own.box, shown, last.own.who);
        } catch (e) {
          tenderBox.failed(e);
        }
      }
      console.log(keys.join(" "));
      return 0;
    } finally {
      await waiter?.close();
    }
  }
  const json = argv[0] === "--json";
  if (argv.length > (json ? 1 : 0)) {
    console.error(`tend: unexpected ${argv.join(" ")}`);
    return 2;
  }
  const { live, coordinator, items, asksError } = await plan(p, { fetch: true });
  sayAsksError(asksError);
  console.log(
    json
      ? JSON.stringify(
          { tender: live ? "live" : "none", coordinator: coordinator ? "live" : "none", items },
          null,
          2,
        )
      : formatPlan(live, coordinator, items),
  );
  const other = json ? null : otherRelease();
  if (other) console.log(otherReleaseLine(other));
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
