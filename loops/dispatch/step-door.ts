// The door a step acts through (RISA-5075): the asks, the rotations, the sessions it opens, wakes and ends,
// the finish of a topic, the coordinator's mailbox, the session requests and the dispatcher's own state. The
// real one is built here alone (stepDoor); a test hands a step's act a fake.
import { spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  asksProjectOf,
  createAsk,
  createNotice,
  dismissAsk,
  getAsk,
  markPushed,
  queuePush,
} from "../attention/door.ts";
import {
  applyWatch,
  CAPTAIN_SESSION,
  contextDirOf,
  endWaits,
  areaOf,
  findLaunched,
  liveState,
  markRequest,
  takeUntold,
  nextCaptain,
  readRecord,
  recordLive,
  releaseAsk,
  releaseScript,
  requestLine,
  settleRequest,
  stampRequest,
  writeRecord,
} from "../sessions/door.ts";
import type { AreaLead, LiveState, watchDecision } from "../sessions/door.ts";
import { Refusal, writeAccountState } from "../providers/door.ts";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { lastLine as lastWords } from "../shared/last-line.ts";
import { sh } from "../shared/shell-word.ts";
import { sessionsMayHaveChanged } from "../shared/tick-memo.ts";
import { updateRecord } from "../shared/update-record.ts";
import { defaultHub, thisMachine } from "../store/live-backend.ts";
import { clearStalled, markStalled } from "../usage/door.ts";
import { HELPER_SESSION } from "./names.ts";
import { HERE } from "./code-stamp.ts";
import { launchBin } from "./launch-bin.ts";
import { leadDoor, leadFields } from "./lead-door.ts";
import type { LeadDoor } from "./lead-door.ts";
import { launchHelper } from "./session-line.ts";
import { accountStateAt } from "./drain-reading.ts";
import { endSuperseded, noPushWhy, pushLineOf } from "./facts.ts";
import { applyFinish } from "./finish-act.ts";
import type { FinishDecision } from "./finish.ts";
import { endSession } from "./end-session.ts";
import { openHotfix } from "./open-hotfix.ts";
import { resultOf, run } from "./run.ts";
import { updateState } from "./state.ts";
import type { DispatchState } from "./state.ts";
import type { HubCall } from "./step-early.ts";
import type { Say, StepFacts } from "./step.ts";
import { markSwapEnded, swapDeps } from "./swap-reopen.ts";
import type { SwapDeps } from "./swap-reopen.ts";
import { mailboxTell, tellAsker, tellOnce } from "./tell.ts";
import { wake } from "./wake.ts";
import { launchLimit } from "./worktrees.ts";

/** What the door is built from. */
export type DoorFacts = Pick<StepFacts, "p" | "g" | "env" | "handed" | "tell">;

/** What the start watch says of one request. */
export type WatchDue = ReturnType<typeof watchDecision>[number];
type Request = WatchDue["request"];

/** A question filed: its id, and the line to push, or why none is (`noPush`). */
export type Asked = { id: string; push: string | null; noPush: string };

/** A command that went wrong: its last line, its exit (null: past its limit), and the two in words. */
export type Failed = { failed: string; exit: number | null; said: string };
/** How a command went, in a line. */
export type Outcome = { ok: boolean; said: string };

/** Where one answers "why not", null is that it went well. */
export interface StepDoor extends LeadDoor {
  /**
   * Files a question. RECOMMEND is taken on silence; without one it waits for its answer. PINNED: filed by the
   * release launches run on, not this one.
   */
  ask(q: {
    topic: string;
    text: string;
    session: string;
    options: string[];
    recommend?: string;
    pinned?: boolean;
  }): Asked | Failed;
  report(r: { topic: string; text: string; session: string }): string | null;
  /** Dismisses question ID. */
  settle(id: string, now: number): void;
  /** Starts the helper that pushes LINE to the user's phone. */
  push(line: string): Failed | null;
  /** Starts that helper too, saying how it went either way. */
  helper(line: string): Outcome;
  /** Leaves question ID to the push step, which tries each tick until it goes out. */
  queuePush(id: string): void;
  /** Marks question ID pushed. */
  markPushed(id: string, now: number): void;
  /** Rotates TOPIC's orchestrator, its script waited for; not MIDWAVE: at its end, which closes an idle standing topic. */
  rotate(r: { topic: string; midWave: boolean; reason: string }): string | null;
  /** Rotates TOPIC's idle orchestrator, its script's own close and guards deciding: its first line. */
  rotateIdle(topic: string): Outcome;
  /** Starts SESSION's end and a fresh one after it, not waited for. BRIEF: whether it takes its brief; unset: it has none. */
  rotateInto(r: { session: string; pid: number; reason: string; brief?: boolean }): string | null;
  /** Leaves the nudge in the session's size record, for its hook, while it is still over LIMIT. */
  nudge(r: { session: string; pid: number; limit: number; now: number }): void;
  /** Ends a session by SIGNAL, a headless one through its own stop; how, for the line. */
  end(s: { name: string; pid: number; headless: boolean; signal: "SIGTERM" | "SIGKILL" }): string;
  /** Closes SESSION to phone chat, as it is about to be ended: whether its end waits, as its turn holds a message. */
  closeChat(session: string): boolean;
  /** Wakes the session of WORKTREE after a usage limit, in the background. */
  wake(worktree: string): Outcome;
  /** Drops SESSION's mark of a usage limit. */
  clearStalled(session: string): void;
  /** Marks SESSION as ended at a usage limit or by an account swap, for the resume; throws when it can't. */
  markStalled(session: string, mark: NonNullable<Parameters<typeof markStalled>[2]>): void;
  /** Notes that an account swap ends SESSION, until it is live again. */
  markSwapEnded(session: string, how: Parameters<typeof markSwapEnded>[2]): void;
  /** Claims a slice slot for the worktree: null when it has one, else why not. */
  claimSlice: SwapDeps["claim"];
  /** Restarts a slice a swap ended: null when it started, else how it failed. */
  restartSlice: SwapDeps["restart"];
  /** Why a slice a swap ended needs no reopening, or null, read now. */
  sliceDone: SwapDeps["done"];
  /** Ends the earlier sessions a launch of SESSION supersedes; false, ending none: one is mid-call. */
  supersede(session: string, say: Say): boolean;
  /** Reopens the dead session of WORKTREE in the background. */
  reopen(worktree: string): Outcome;
  /** Writes FIELDS into SESSION's record. */
  writeRecord(session: string, fields: Parameters<typeof writeRecord>[2]): void;
  /** Takes SESSION's idle end of the time AT off its record; false: it has another by now, or none. */
  clearIdleEnd(session: string, at: string): boolean;
  /** SESSION's record, read now. */
  recordOf(session: string): ReturnType<typeof readRecord>;
  /** Writes the account state FILE: the account new sessions open on. */
  swapAccount(file: string, state: Parameters<typeof writeAccountState>[1]): void;
  /** Whether kept session KIND is live, read now. */
  isUp(kind: string): boolean;
  /** The account state's time, read now. */
  accountAt(): ReturnType<typeof accountStateAt>;
  /** Writes KIND's record for an opening: the dispatcher's, with nothing of an earlier run; LEAD's, an area's, by its row. */
  recordKept(kind: string, lead?: AreaLead | null): void;
  /** Opens kept session KIND in the background. */
  openKept(kind: string): Outcome;
  /** Ends a landed topic's sessions and removes its worktree, or files why not. TIP: its branch's. */
  finish(d: FinishDecision, name: string, tip?: string | null): ReturnType<typeof applyFinish>;
  /** Opens a hotfix of the dispatcher's own; whether it opened. A failed one is told to the coordinator once. */
  hotfix(h: Parameters<typeof openHotfix>[1], now: number, say: Say): boolean;
  /** Tells the coordinator's mailbox TEXT once per KEY. */
  tellOnce(key: string, text: string, now: number, say: Say): boolean;
  /** Tells the coordinator's mailbox TEXT, or that of session TO; throws when it can't. STOREID: its own id, where it may be sent again. */
  mail(text: string, to?: string, storeId?: string): void;
  /** Tells the asker of REQUEST what came of it; returns whether it sent. */
  tell(request: Request, what: Parameters<typeof tellAsker>[2], say: Say): boolean;
  /** Puts TEXT on the notice board; throws when it can't. */
  notice(text: string, now: number): void;
  /** Writes the watch's decisions; returns those written. */
  applyWatch(due: WatchDue[], now: number): WatchDue[];
  /** Takes the request ID here to tell its asker of UNTOLD, another machine having left it; whether it did. */
  takeUntold(id: string, untold: Request["untold"]): boolean;
  markRequest(id: string, fields: Parameters<typeof markRequest>[2]): void;
  /** Marks request ID as being opened now; throws a request's error when it was cancelled meanwhile. */
  stampRequest(id: string, now: number): void;
  /**
   * What opens the session request R asks for: null when it is up, else why not. Its line is built here, before R is
   * stamped: a line that can't be built leaves R as it was.
   */
  openerOf(r: Parameters<typeof requestLine>[0]["request"]): () => string | null;
  /** Whether SESSION is live, dead or unknown, by its record read now. */
  sessionState(session: string): LiveState["state"];
  settleRequest(id: string, fields: Parameters<typeof settleRequest>[2]): void;
  /** Changes the dispatcher's state in one write. */
  update(change: (state: DispatchState) => void): void;
}

/** A backlog session's brief, beside the SESSIONS folder. */
export const briefFileOf = (sessions: string, name: string) =>
  join(dirname(sessions), ".briefs", `${name}.md`);

/** Pushes a question just filed, or says why nothing is pushed. */
export function sayAsked(
  asked: Asked,
  door: Pick<StepDoor, "push">,
  say: Say,
  words = (f: Failed) => f.failed,
) {
  if (asked.push === null) return say(`  ${HELPER_SESSION}: ${asked.noPush}`);
  const failed = door.push(asked.push);
  if (failed !== null) say(`  ${HELPER_SESSION} didn't start (ignored): ${words(failed)}`);
}

type Ran = { ok: boolean; code: number | null; out: string; err: string };
const lastLine = (r: Ran) => (r.err || r.out).split("\n").pop() ?? "";
const whyNot = (r: Ran) => (r.ok ? null : lastLine(r));
const failedOf = (r: Ran): Failed => ({ failed: lastLine(r), exit: r.code, said: resultOf(r) });
const outcomeOf = (r: Ran): Outcome => ({ ok: r.ok, said: resultOf(r) });

/**
 * SCRIPT ARGS under bash, detached (offload-runner-0): its own process group, outliving the
 * tick, its output appended to LOG. A rotation ends the session it replaces and waits for its
 * end, longer than a tick's run may take, and needs no terminal. Ok once started; a missing
 * script or a log that can't be opened fails, said in err; a start that fails later is written
 * to LOG.
 */
function detach(
  script: string,
  args: string[],
  { cwd, env, log }: { cwd: string; env: NodeJS.ProcessEnv; log: string },
) {
  const failed = (err: string) => ({ ok: false, code: null, out: "", err });
  if (!existsSync(script)) return failed(`${script} is missing`);
  let fd: number;
  try {
    fd = openSync(log, "a");
  } catch (e) {
    return failed(`couldn't open ${log}: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    const child = spawn("bash", [script, ...args], { cwd, env, detached: true, stdio: ["ignore", fd, fd] });
    child.on("error", (e: Error) => appendFileSync(log, `bash ${script} didn't start: ${e.message}\n`));
    child.unref();
    return { ok: true, code: 0, out: `started (pid ${child.pid ?? "?"}, its output in ${log})`, err: "" };
  } finally {
    closeSync(fd);
    sessionsMayHaveChanged();
  }
}

type Asks = "ask" | "report" | "settle" | "push" | "helper" | "queuePush" | "markPushed";

/** The questions, the reports and the pushes. */
function askDoor({ p, env }: DoorFacts): Pick<StepDoor, Asks> {
  const askTool = (args: string[], pinned = false) => {
    const tool = pinned
      ? releaseAsk(launchBin({ main: p.main, env }))
      : join(HERE, "commands", "ask-front.ts");
    return run("node", [tool, "ask", ...args], {
      cwd: p.main,
      env: { ...env, RISA_ASKS_DIR: p.asks },
    });
  };
  const helper = (line: string) => launchHelper({ main: p.main, sessions: p.sessions, line, env, run });
  return {
    ask({ topic, text, session, options, recommend, pinned }) {
      const silence = recommend === undefined ? ["--waits"] : ["--recommend", recommend, "--defaults"];
      const given = options.flatMap((o) => ["--option", o]);
      const words = ["--topic", topic, "--question", text, "--session", session, ...given, ...silence];
      const r = askTool(words, pinned);
      const id = r.ok ? r.out.split("\n")[0].trim() : "";
      if (!/^a\d+$/.test(id)) return failedOf(r);
      return { id, push: pushLineOf(r.out), noPush: noPushWhy(r.out) };
    },
    report: ({ topic, text, session }) =>
      whyNot(askTool(["--topic", topic, "--report", text, "--session", session])),
    settle: (id, now) => void dismissAsk(p.asks, id, { now }),
    push(line) {
      const r = helper(line);
      return r.ok ? null : failedOf(r);
    },
    helper: (line) => outcomeOf(helper(line)),
    queuePush: (id) => void queuePush(p.asks, id),
    markPushed: (id, now) => void markPushed(p.asks, id, now),
  };
}

/** The rotations, and the nudge before one. */
function rotationDoor({
  p,
  g,
  env,
}: DoorFacts): Pick<StepDoor, "rotate" | "rotateIdle" | "rotateInto" | "nudge"> {
  const script = (name: string) => releaseScript(launchBin({ main: p.main, env }), name);
  // A rotation may have ended the session, even one refused part way: later steps read ps again (RISA-3046).
  const rotated = <R extends Ran>(r: R) => {
    g.processes.stale();
    return r;
  };
  return {
    rotate({ topic, midWave, reason }) {
      const mid = midWave ? ["--mid-wave"] : [];
      const words = [script("rotate.sh"), topic, ...mid, "--reason", reason];
      return whyNot(rotated(run("bash", words, { cwd: p.main })));
    },
    rotateIdle(topic) {
      const r = rotated(run("bash", [script("rotate.sh"), topic], { cwd: p.main, env }));
      const first = (r.out || r.err).split("\n")[0]?.trim();
      return { ok: r.ok, said: first || (r.ok ? "done" : `exit ${r.code ?? "timeout"}`) };
    },
    rotateInto({ session, pid, reason, brief }) {
      const file =
        brief === undefined ? [] : brief ? ["--brief", briefFileOf(p.sessions, session)] : ["--no-brief"];
      // The main backlog session comes back as a new captain: its Remote Control name.
      const captain = session === CAPTAIN_SESSION ? ["--captain", nextCaptain(p.sessions)] : [];
      const words = [session, String(pid), "--reason", reason, ...file, ...captain];
      const log = join(p.loops, ".rotate-into.log");
      return whyNot(rotated(detach(script("rotate-into.sh"), words, { cwd: p.main, env, log })));
    },
    nudge: ({ session, pid, limit, now }) =>
      void updateRecord(join(contextDirOf(p.sessions), `${session}.json`), (r) =>
        r?.pid === pid && r.size > limit && !r.nudgeAt ? { ...r, nudgeAt: new Date(now).toISOString() } : r,
      ),
  };
}

type Sessions =
  | "end"
  | "closeChat"
  | "wake"
  | "clearStalled"
  | "markStalled"
  | "markSwapEnded"
  | "claimSlice"
  | "restartSlice"
  | "sliceDone"
  | "supersede"
  | "reopen"
  | "writeRecord"
  | "clearIdleEnd"
  | "recordOf"
  | "swapAccount"
  | "isUp"
  | "accountAt"
  | "recordKept"
  | "openKept"
  | "finish";

/** The sessions it opens, wakes and ends, and a landed topic's end. */
function sessionDoor({ p, g, env }: DoorFacts): Pick<StepDoor, Sessions> {
  /** What a kept kind and a dead worktree's session are opened by alike. */
  const open = (what: string, ...how: string[]) => {
    const script = releaseScript(launchBin({ main: p.main, env }), "open-session.sh");
    return outcomeOf(run("bash", [script, what, ...how], { cwd: p.main }));
  };
  return {
    end: (s) => endSession(p, env, s),
    closeChat: (session) => endWaits(p.sessions, session),
    wake(worktree) {
      const r = wake(p, worktree, env);
      const said = lastLine(r) || "ok";
      return { ok: r.ok, said: r.ok ? said : `failed (exit ${r.code ?? "timeout"}): ${said}` };
    },
    clearStalled: (session) => void clearStalled(p.usage, session),
    markStalled: (session, mark) => void markStalled(p.usage, session, mark),
    markSwapEnded: (session, how) => markSwapEnded(p, session, how),
    claimSlice: (worktree) => swapDeps(p, env).claim(worktree),
    restartSlice: (topic, n, worktree) => swapDeps(p, env).restart(topic, n, worktree),
    sliceDone: (topic, n, entry) => swapDeps(p, env).done(topic, n, entry),
    recordOf: (session) => readRecord(p.sessions, session),
    swapAccount: (file, state) => writeAccountState(file, state),
    isUp(kind) {
      const record = readRecord(p.sessions, kind);
      return !!record && recordLive(record);
    },
    accountAt: () => accountStateAt(env),
    recordKept: (kind, lead) =>
      void writeRecord(p.sessions, kind, {
        ...(lead ? leadFields(lead, readRecord(p.sessions, kind)) : { kind }),
        managed: true,
        pid: undefined,
        started: undefined,
        ended: undefined,
        exit: undefined,
        rotating: undefined,
      }),
    // A lead's, never the worktree that may have its name.
    openKept: (kind) => (areaOf(kind) === null ? open(kind) : open(kind, "--main-checkout")),
    reopen: (name) => open(name),
    supersede: (session, say) => endSuperseded(p, env, session, say, g.processes),
    writeRecord: (session, fields) => void writeRecord(p.sessions, session, fields),
    clearIdleEnd: (session, at) =>
      writeRecord(p.sessions, session, { idleEnd: undefined }, { ifIdleEnd: at }) !== null,
    finish(d, name, tip) {
      const did = applyFinish(d, { main: p.main, env: { ...env, RISA_ASKS_DIR: p.asks }, name, tip });
      // An act ends sessions and removes the worktree: later steps read ps again (RISA-3046).
      if (d.kind === "act") g.processes.stale();
      return did;
    },
  };
}

/** The session requests, and the session one asks for. */
function requestDoor({
  p,
  env,
}: DoorFacts): Pick<
  StepDoor,
  "applyWatch" | "markRequest" | "takeUntold" | "stampRequest" | "openerOf" | "sessionState" | "settleRequest"
> {
  return {
    applyWatch: (due, now) => applyWatch(p.requests, due, now),
    markRequest: (id, fields) => void markRequest(p.requests, id, fields),
    takeUntold: (id, untold) => takeUntold(p.requests, id, untold),
    stampRequest: (id, now) => void stampRequest(p.requests, id, now),
    openerOf(request) {
      const wrapper = releaseScript(launchBin({ main: p.main, env }), "session.sh");
      let line: string;
      try {
        line = requestLine({ request, main: p.main, wrapper, sh });
      } catch (e) {
        // A model no program here runs, stored by another release: that request is refused, or it would
        // stay first in the queue and hold every later one (RISA-5439).
        if (!(e instanceof Refusal)) throw e;
        const { message } = e;
        return () => message;
      }
      return () => {
        // The line is the session's background launch (session.sh --headless): it exits once the
        // session is listed, and its refusal (no start) refuses the request.
        const since = Date.now();
        const r = run("bash", ["-c", line], { cwd: p.main, env, timeout: launchLimit(env) });
        if (r.ok) return null;
        // Cut off at its limit, it may have started the session all the same: a second would stop it mid-work (RISA-4787).
        const found = findLaunched(p.sessions, request.session, p.main, since);
        if (found.state === "live") {
          const { role, model, remote } = request;
          // Its mark too, set or not: an old record under the name lends it none (RISA-5728).
          const interactive = request.interactive === true;
          writeRecord(p.sessions, request.session, {
            ...{ kind: "backlog", role, interactive, model, remote, managed: true },
            ...found.fields,
          });
          return null;
        }
        // The opener's last line says why: it dies on stderr.
        const why = lastWords(r.err) || lastWords(r.out) || "the opener failed with no reason";
        return found.state === "none" ? why : `${why}; can't tell whether it came up (${found.cause})`;
      };
    },
    sessionState: (session) => liveState(readRecord(p.sessions, session)).state,
    settleRequest: (id, fields) => void settleRequest(p.requests, id, fields),
  };
}

type Filed = { id: string; at: number; hub?: boolean };
/** Where the move's report goes: this checkout's asks, or the hub's while they are still in files. */
export interface ReportDoor extends Pick<StepDoor, "update"> {
  /** Whether report FILED is done or gone; throws when it can't be read. */
  isDone(filed: Filed): boolean;
  /** Files TEXT as a report of the dispatcher's. */
  file(text: string, now: number): Filed;
  /** The same on the hub, under this machine's name; null, filing none: the project's asks have no home there yet. */
  fileOnHub(text: string, now: number): Filed | null;
}

/** The door of the move's notice (step-notice.ts). HUB: a test's, else the store's own. */
export function reportDoor(p: DoorFacts["p"], env: NodeJS.ProcessEnv, hub: HubCall | null): ReportDoor {
  const call = () => hub ?? defaultHub(env);
  const report = { kind: "report", topic: "dispatch", session: DISPATCH_SESSION };
  return {
    update: (change) => void updateState(p.state, change),
    isDone(filed) {
      const a = filed.hub
        ? call()("asks.get", { project: asksProjectOf(p.asks, env), id: filed.id })
        : getAsk(p.asks, filed.id);
      const ask = filed.hub ? a?.ask : a;
      return !a || Boolean(a.archived) || Boolean(ask?.doneAt);
    },
    file: (text, now) => ({ id: createAsk(p.asks, { ...report, text, now }).id, at: now }),
    fileOnHub(text, now) {
      const project = asksProjectOf(p.asks, env);
      const hubCall = call();
      if (!hubCall("asks.state", { project })?.home) return null;
      const ask = {
        ...report,
        text,
        options: [],
        recommended: null,
        defaults: false,
        defaultAt: null,
        askedAt: new Date(now).toISOString(),
        answer: null,
        answeredAt: null,
        defaulted: false,
        doneAt: null,
      };
      const { id } = hubCall("asks.create", { project, machine: thisMachine(env), ask });
      return { id, at: now, hub: true };
    },
  };
}

/** The door of the steps taken on FACTS. */
export function stepDoor(facts: DoorFacts): StepDoor {
  const { p, env } = facts;
  const tell = facts.tell ?? mailboxTell(p, env, (m) => facts.handed.send(m));
  return {
    ...askDoor(facts),
    ...rotationDoor(facts),
    ...sessionDoor(facts),
    ...requestDoor(facts),
    ...leadDoor(env, p),
    hotfix: (h, now, say) => openHotfix(p, h, { bin: launchBin({ main: p.main, env }), tell, out: say, now }),
    tellOnce: (key, text, now, say) => tellOnce(p, key, text, { tell, out: say, now }),
    mail: (text, to, storeId) => tell(text, to, storeId),
    tell: (request, what, say) => tellAsker(p, request, what, { tell, out: say }),
    notice: (text, now) =>
      void createNotice(p.notices, { text, session: DISPATCH_SESSION, minutes: 360, now }),
    update: (change) => void updateState(p.state, change),
  };
}
