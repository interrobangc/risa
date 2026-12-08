#!/usr/bin/env node
// Named backlog sessions on request. A session can't open a tab from its own
// shell, so it files a request and the dispatcher's next tick opens it.
//
//   session request backlog|researcher|task <name> [--brief <file>] [--model <m>]
//   session requests [--json]     pending ones, then those settled in the last day
//   session wait <rN> [--timeout s]   until the start watch confirms the request's
//                                 session (exit 0), refused or failed (1), or the timeout (2)
//
// One JSON file per request in the main checkout's .loops/.requests
// (RISA_REQUESTS_DIR): { id, kind, name, session (backlog-<name>), remote
// (`backlog - <name>`), role (researcher or task, absent for a plain backlog
// session: either role still runs as a backlog-kind session, so the cap, the
// drain and tidy read it as one), model (sonnet for a task, else opus), brief
// (a task's is required), from, requestedAt, state (pending, opened,
// refused or failed: opened, but its session never started), why, noticeFailed
// (why the requester's notice couldn't post), doneAt, openingAt (stamped before
// the opener runs), retried (1 once the start watch reopened it), confirmedAt
// (when its session was seen started), tellFailed (why the coordinator's mailbox
// message couldn't send), liveToldAt (when the coordinator was told a refused
// request's session came up after all) }; a file without the last five reads as
// before. A request from the coordinator (`from` coordinator) that is refused or
// fails is also told to its mailbox (coordinatorText, through message.mjs's send:
// the dispatcher's steps), since it reads no board notice (RISA-2230). Ids are r1, r2, … and never reused: the high-water mark is
// notices.mjs's (.seq.d/ files that only move up; an old .seq still reads), so
// two requests filed together can't lower it. A brief is
// copied into the store when the request is filed, so the requester's file can
// go; it is deleted with its request, a day after that settled.
//
// requestDecision is pure: the facts in, what this tick does with the oldest
// pending request out; dispatch.mjs gathers and acts. The limit
// (RISA_MAX_BACKLOG_SESSIONS, 4) counts every live backlog-kind session:
// recorded, rotating within the grace, opened by hand (a claude process under a
// backlog Remote Control name), or just opened and not up yet. With the repo's
// work switch off (machine.mjs, the dispatcher's facts.work) a pending request
// is refused, saying so, and nothing opens.
import { toolCmd } from "./config.mjs";
import {
  copyFileSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isMain } from "./is-main.mjs";
import { CAPTAINS, CAPTAIN_SESSION } from "./captain.mjs";
import { COORDINATOR } from "./coordinator-live.mjs";
import { ROTATING_GRACE_MS } from "./dispatch/dispatch-pick.mjs";
import { MACHINE_TAG, PERSONA_TAG, START_GRACE_MS, workOffWhy } from "./dispatch/keep-alive.mjs";
import { MAX_TEXT, oneLine, raiseSeq, readSeq } from "./notices.mjs";
import { CLAUDE } from "./host.mjs";
import {
  ancestorClaude,
  claudeName,
  isLive,
  START_CONFIRM_MS,
  processOf,
  processTable,
  readRecord,
  readRecords,
  runs,
} from "./sessions.mjs";

export const DEFAULT_MAX_BACKLOG_SESSIONS = 4;
/** The model a requested session runs on unless --model names another (prd.sh's agent_model). */
export const DEFAULT_REQUEST_MODEL = "opus";
/** A task's model unless --model names another: a short known run. */
export const DEFAULT_TASK_MODEL = "sonnet";
/** The roles a backlog-kind session can be requested in; none is a plain backlog session. */
export const ROLES = /** @type {const} */ (["researcher", "task"]);
/** How long an opened request's session has to be confirmed started, from its openingAt (sessions.mjs's). */
export { START_CONFIRM_MS };
/** How often `session wait` reads the request and its session's record. */
const WAIT_POLL_MS = 1000;
/** How long a settled request stays listed. */
export const KEEP_SETTLED_MS = 24 * 3600_000;
const MAX_NAME = 40;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MODEL = /^[A-Za-z0-9._[\]-]+$/;
const ID_FILE = /^r(\d+)\.json$/;

export class RequestError extends Error {}

const USAGE = `usage: ${toolCmd.prd} session request backlog|researcher|task <name> [--brief <file>] [--model <m>] | ${toolCmd.prd} session requests [--json] | ${toolCmd.prd} session wait <rN> [--timeout s]`;

/**
 * @typedef {{ id: string, kind: "backlog", name: string, session: string, remote: string,
 *   role?: "researcher" | "task", model: string,
 *   brief: string | null, from: string | null, requestedAt: string,
 *   state: "pending" | "opened" | "refused" | "failed", why?: string, noticeFailed?: string, doneAt?: string,
 *   openingAt?: string, retried?: number, confirmedAt?: string, tellFailed?: string,
 *   liveToldAt?: string }} SessionRequest
 * @typedef {{ name: string, kind?: string, live: boolean, rotating?: boolean,
 *   rotatingAt?: number | string | null }} RequestSession
 */

export const validName = (/** @type {unknown} */ name) =>
  typeof name === "string" && name.length <= MAX_NAME && NAME.test(name);
export const sessionNameOf = (/** @type {string} */ name) => `backlog-${name}`;
export const remoteNameOf = (/** @type {string} */ name) => `backlog - ${name}`;

const idOf = (/** @type {{ id: string }} */ r) => Number(r.id.slice(1));
const tmpName = (/** @type {string} */ dir) =>
  join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
const gone = (/** @type {string} */ file) => {
  try {
    unlinkSync(file);
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT") throw e;
  }
};
const fileNames = (/** @type {string} */ dir) => {
  try {
    return readdirSync(dir);
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return [];
    throw e;
  }
};

/** Every readable request, oldest first. Writes nothing, so a dry run can use it. */
export function readRequests(/** @type {string} */ dir) {
  /** @type {SessionRequest[]} */
  const out = [];
  for (const f of fileNames(dir)) {
    if (!ID_FILE.test(f)) continue;
    try {
      out.push(JSON.parse(readFileSync(join(dir, f), "utf8")));
    } catch {
      /* unreadable: never taken */
    }
  }
  return out.sort((a, b) => Date.parse(a.requestedAt) - Date.parse(b.requestedAt) || idOf(a) - idOf(b));
}

/** Deletes requests settled over KEEP_SETTLED_MS ago, and their briefs. */
function prune(/** @type {string} */ dir, /** @type {number} */ now) {
  for (const r of readRequests(dir)) {
    if (r.state === "pending" || !(now - Date.parse(r.doneAt ?? "") > KEEP_SETTLED_MS)) continue;
    if (r.brief) gone(r.brief);
    gone(join(dir, `${r.id}.json`));
  }
}

/**
 * Files a request; returns it. The brief is copied in before the request
 * appears, so the dispatcher never sees a request whose brief isn't there yet.
 * @param {string} dir
 * @param {{ name: string, role?: string | null, brief?: string | null, model?: string | null,
 *   from?: string | null, now?: number }} request
 */
export function createRequest(
  dir,
  { name, role = null, brief = null, model = null, from = null, now = Date.now() },
) {
  if (!validName(name))
    throw new RequestError(`a session name is lowercase words and dashes, ${MAX_NAME} characters at most`);
  if (role && !ROLES.includes(/** @type {any} */ (role)))
    throw new RequestError(`not a role: ${role}. ${USAGE}`);
  if (role === "task" && !brief) throw new RequestError("a task request needs its steps: --brief <file>");
  if (model && !MODEL.test(model)) throw new RequestError(`not a model name: ${model}`);
  mkdirSync(dir, { recursive: true });
  prune(dir, now);
  let stored = null;
  if (brief) {
    stored = join(dir, `brief-${now}-${process.pid}-${Math.random().toString(36).slice(2)}.md`);
    copyFileSync(brief, stored);
  }
  const numbers = fileNames(dir).flatMap((f) => {
    const m = ID_FILE.exec(f);
    return m ? [Number(m[1])] : [];
  });
  let n = Math.max(readSeq(dir), ...numbers) + 1;
  for (;;) {
    /** @type {SessionRequest} */
    const record = {
      id: `r${n}`,
      kind: "backlog",
      name,
      session: sessionNameOf(name),
      remote: remoteNameOf(name),
      ...(role ? { role: /** @type {"researcher" | "task"} */ (role) } : {}),
      model: model || (role === "task" ? DEFAULT_TASK_MODEL : DEFAULT_REQUEST_MODEL),
      brief: stored,
      from: from || null,
      requestedAt: new Date(now).toISOString(),
      state: "pending",
    };
    const tmp = tmpName(dir);
    writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
    try {
      linkSync(tmp, join(dir, `${record.id}.json`));
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== "EEXIST") throw e;
      n++;
      continue;
    } finally {
      gone(tmp);
    }
    raiseSeq(dir, n);
    return record;
  }
}

/** Writes a request's next form, atomically. */
function writeRequest(/** @type {string} */ dir, /** @type {string} */ file, /** @type {object} */ next) {
  const tmp = tmpName(dir);
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, file);
}

/** Stamps a request's openingAt (now), atomically: before the opener runs, so its session's start can be told from an earlier one. */
export function stampRequest(/** @type {string} */ dir, /** @type {string} */ id, now = Date.now()) {
  const file = join(dir, `${id}.json`);
  const next = { ...JSON.parse(readFileSync(file, "utf8")), openingAt: new Date(now).toISOString() };
  writeRequest(dir, file, next);
  return next;
}

/** Settles a request as opened, refused or failed, atomically. */
export function settleRequest(
  /** @type {string} */ dir,
  /** @type {string} */ id,
  /** @type {{ state: "opened" | "refused" | "failed", why?: string, noticeFailed?: string, now?: number }} */ {
    state,
    why,
    noticeFailed,
    now = Date.now(),
  },
) {
  const file = join(dir, `${id}.json`);
  const current = JSON.parse(readFileSync(file, "utf8"));
  const next = {
    ...current,
    state,
    ...(why ? { why } : {}),
    ...(noticeFailed ? { noticeFailed } : {}),
    doneAt: new Date(now).toISOString(),
  };
  writeRequest(dir, file, next);
  prune(dir, now);
  return next;
}

/** Adds FIELDS to a request's file, atomically, leaving its state alone. */
export function markRequest(
  /** @type {string} */ dir,
  /** @type {string} */ id,
  /** @type {{ tellFailed?: string, liveToldAt?: string }} */ fields,
) {
  const file = join(dir, `${id}.json`);
  const next = { ...JSON.parse(readFileSync(file, "utf8")), ...fields };
  writeRequest(dir, file, next);
  return next;
}

/** Whether a request's outcomes go to the coordinator's mailbox too: it filed it. */
export const fromCoordinator = (/** @type {SessionRequest} */ r) => r.from === COORDINATOR;

/** The command that files R again. */
export const retryCommand = (/** @type {SessionRequest} */ r) =>
  `${toolCmd.prd} session request ${r.role ?? "backlog"} ${r.name}${r.brief ? " --brief <file>" : ""}${r.model !== (r.role === "task" ? DEFAULT_TASK_MODEL : DEFAULT_REQUEST_MODEL) ? ` --model ${r.model}` : ""}`;

/**
 * The coordinator's mailbox message on a request it filed: refused (the opener or the
 * decision said no), failed (opened, never started) or up (refused, then seen live).
 * Names the id, the session, why and what clears it.
 */
export function coordinatorText(
  /** @type {SessionRequest} */ r,
  /** @type {{ outcome: "refused" | "failed" | "up", why?: string }} */ { outcome, why },
) {
  if (outcome === "up")
    return `Session request ${r.id} came up after all: ${r.session} is live; don't open it again.`;
  const what = outcome === "failed" ? "was opened but never started" : "was not opened";
  return [
    `Session request ${r.id}: ${r.session} ${what}.`,
    `Why: ${oneLine(why ?? "no reason given")}`,
    `Clears: once that is fixed, retry with \`${retryCommand(r)}\`; check \`${toolCmd.prd} session requests\` and \`${toolCmd.prd} status\` first, as a refused start can still come up (you're told if it does).`,
  ].join("\n");
}

/**
 * The session name behind a claude process's backlog Remote Control name, or
 * null. A captain's name (captain.mjs) is the main session's: `backlog`.
 */
export function backlogRemoteOf(/** @type {string} */ args, /** @type {string} */ claude = CLAUDE) {
  if (!runs(args, claude)) return null;
  if (
    CAPTAINS.some((c) =>
      new RegExp(`(?:^|\\s)--remote-control[ =](?:${MACHINE_TAG})?${c}(?=\\s|$)`).test(args),
    )
  )
    return CAPTAIN_SESSION;
  const m = new RegExp(
    `(?:^|\\s)--remote-control[ =](?:${PERSONA_TAG})?(?:${MACHINE_TAG})?backlog(?:( - |-)([a-z0-9]+(?:-[a-z0-9]+)*))?(?=\\s|$)`,
  ).exec(args);
  if (!m) return null;
  return m[2] ? sessionNameOf(m[2]) : "backlog";
}

/** How many sessions hold each backlog name: a name's records and its processes are the same sessions. */
function liveBacklog(
  /** @type {{ sessions: RequestSession[], processes: string[], starting: string[], now: number, claude: string }} */ {
    sessions,
    processes,
    starting,
    now,
    claude,
  },
) {
  /** @type {Map<string, number>} */
  const held = new Map();
  for (const s of sessions) {
    if (s.kind !== "backlog") continue;
    const at = typeof s.rotatingAt === "string" ? Date.parse(s.rotatingAt) : s.rotatingAt;
    const rotating =
      s.rotating && (typeof at !== "number" || Number.isNaN(at) || now - at < ROTATING_GRACE_MS);
    if (s.live || rotating) held.set(s.name, 1);
  }
  /** @type {Map<string, number>} */
  const running = new Map();
  for (const args of processes) {
    const name = backlogRemoteOf(args, claude);
    if (name) running.set(name, (running.get(name) ?? 0) + 1);
  }
  for (const [name, n] of running) held.set(name, Math.max(held.get(name) ?? 0, n));
  for (const name of starting) held.set(name, Math.max(held.get(name) ?? 0, 1));
  return held;
}

/**
 * What this tick does with the oldest pending request.
 * @param {{ requests?: SessionRequest[], sessions?: RequestSession[], processes?: string[] | null,
 *   starting?: string[], paused?: boolean, max?: number, now: number, claude?: string,
 *   work?: { on: boolean, why: string } | null }} facts
 *   starting: backlog sessions opened moments ago that aren't up yet; work: the repo's work switch
 * @returns {{ action: "none", why: string } | { action: "open", request: SessionRequest, why: string }
 *   | { action: "refuse", request: SessionRequest, why: string }}
 */
export function requestDecision({
  requests = [],
  sessions = [],
  processes = null,
  starting = [],
  paused = false,
  max = DEFAULT_MAX_BACKLOG_SESSIONS,
  now,
  claude = CLAUDE,
  work = null,
}) {
  const pending = requests.filter((r) => r.state === "pending");
  if (!pending.length) return { action: "none", why: "no pending request" };
  const workOff = workOffWhy(work);
  if (workOff) return { action: "refuse", request: pending[0], why: workOff };
  if (paused) return { action: "none", why: "the dispatcher is paused" };
  if (processes === null) return { action: "none", why: "the process list can't be read" };
  const request = pending[0];
  // A request opened moments ago holds its name until its session is up.
  const opened = requests
    .filter((r) => r.state === "opened" && now - Date.parse(r.doneAt ?? "") < START_GRACE_MS)
    .map((r) => r.session);
  const held = liveBacklog({ sessions, processes, starting: [...starting, ...opened], now, claude });
  if (held.has(request.session))
    return { action: "refuse", request, why: `\`${request.remote}\` is already live` };
  const count = [...held.values()].reduce((a, b) => a + b, 0);
  if (count >= max)
    return { action: "refuse", request, why: `${count} backlog sessions are live, the limit is ${max}` };
  return { action: "open", request, why: `${count} of ${max} backlog sessions live` };
}

/**
 * The tab's command for an accepted request. A brief that went bad costs the
 * brief, never the session; a task's has no fallback (its brief is its steps),
 * so a bad one fails the prompt, never opening a task without them.
 */
export function requestLine(
  /** @type {{ request: SessionRequest, main: string, wrapper: string, sh: (s: string) => string }} */ {
    request: r,
    main,
    wrapper,
    sh,
  },
) {
  // The prompt script beside the wrapper: the tool's own, which the project doesn't have.
  const script = sh(join(dirname(wrapper), "prompt.sh"));
  const plain = r.role ? `${script} ${r.role} ${sh(r.name)}` : `${script} backlog`;
  const briefed = r.brief ? `${plain} --brief ${sh(r.brief)}` : plain;
  const prompt = r.brief && r.role !== "task" ? `${briefed} || ${plain}` : briefed;
  const role = r.role ? ` --role ${r.role}` : "";
  // The prompt is rendered in a checked assignment first: as an argument, a failing
  // "$(…)" doesn't stop the wrapper, so a task with a bad brief would open with none.
  // The line execs the wrapper itself: the tab's opener can't put exec before an
  // assignment (open-session.sh tab_line), and the tab closes when the session ends.
  return `cd ${sh(main)} && prompt="$(${prompt})" && exec ${sh(wrapper)} ${r.session} --kind backlog${role} --managed -- --model ${sh(r.model)} --remote-control ${sh(r.remote)} "$prompt"`;
}

/** `s` in at most `n` characters, its end cut to an ellipsis. */
const clip = (/** @type {string} */ s, /** @type {number} */ n) =>
  s.length <= n ? s : `${s.slice(0, Math.max(0, n - 1))}…`;

/**
 * The notice for the requester: one line within the board's MAX_TEXT. The id
 * and the outcome always stay; past the bound the variable parts (the
 * requester, the remote name, why) are cut, the longest first, to an ellipsis.
 */
export function requestNotice(
  /** @type {SessionRequest} */ r,
  /** @type {{ opened: boolean, failed?: boolean, why?: string }} */ { opened, failed = false, why },
) {
  /** @type {string[]} */
  const parts = (opened ? [r.from, r.remote] : [r.from, r.remote, why]).map((p) => oneLine(p));
  const text = (/** @type {string[]} */ [from, remote, reason]) => {
    const to = from ? ` (for ${from})` : "";
    return opened
      ? `request ${r.id}${to}: opened \`${remote}\``
      : `request ${r.id}${to}: \`${remote}\` ${failed ? "not started" : "not opened"}: ${reason}`;
  };
  const full = text(parts);
  if (full.length <= MAX_TEXT) return full;
  // The widest cap on each part that fits: the room left over the fixed text.
  const room = MAX_TEXT - (full.length - parts.reduce((n, p) => n + p.length, 0));
  let cap = Math.max(...parts.map((p) => p.length));
  while (cap > 1 && parts.reduce((n, p) => n + Math.min(p.length, cap), 0) > room) cap--;
  return text(parts.map((p) => clip(p, cap)));
}

/** `status`'s part: the pending requests under a heading, or "". */
export function pendingPart(/** @type {string} */ dir) {
  const pending = readRequests(dir).filter((r) => r.state === "pending");
  if (!pending.length) return "";
  return [
    `SESSION REQUESTS: ${pending.length} pending (${toolCmd.prd} session requests)`,
    ...pending.map((r) => `${r.id}  ${r.remote}  from ${r.from ?? "-"}, ${r.requestedAt}`),
    "",
  ].join("\n");
}

const listLine = (/** @type {SessionRequest} */ r) =>
  `${r.id}  ${r.state}  ${r.remote}  from ${r.from ?? "-"}, ${r.requestedAt}${r.why ? `: ${r.why}` : ""}` +
  (r.noticeFailed ? ` (its notice failed: ${r.noticeFailed})` : "") +
  (r.tellFailed ? ` (its coordinator message failed: ${r.tellFailed})` : "");

/** A stamp's whole second: session records stamp theirs to the second. */
const secondOf = (/** @type {string | undefined} */ at) => Math.floor(Date.parse(at ?? "") / 1000);

/** How long a session's record must live to confirm its start (or end with exit 0 sooner). */
export const CONFIRM_LIVED_MS = 60_000;
/** Past this from openingAt a no-record miss is never reopened: the watch ran late. */
export const WATCH_LATE_MS = 15 * 60_000;

/**
 * @typedef {{ name: string, record: import("./sessions.mjs").SessionRecord, live: boolean }} WatchRecord
 * @typedef {{ name: string, pid: number, started: string, live: boolean }} WatchClaim
 *   a start claim as written (sessions.mjs readPending), live while its wrapper is
 * @typedef {{ action: "confirm" | "wait" | "retry" | "fail", request: SessionRequest, why: string }} WatchDecision
 */

/**
 * The start watch, pure: per opened request with openingAt and no confirmedAt (a
 * file without openingAt is never watched), what this tick does with it. Only
 * its session's record started at or after openingAt counts, cut to the second
 * as records stamp `started`. confirm: the record lived CONFIRM_LIVED_MS (live,
 * or ended that long after its start whatever its exit), or ended with exit 0;
 * wait: a live record younger than that, a claim held by a live wrapper younger
 * than START_CONFIRM_MS, or nothing yet inside START_CONFIRM_MS of openingAt; a
 * miss (a record that ended non-zero sooner, or nothing past START_CONFIRM_MS
 * and within WATCH_LATE_MS) is a retry, or a fail once retried. fail without a
 * retry: nothing past WATCH_LATE_MS (the watch ran late), a claim whose wrapper
 * died with no record, or one held past START_CONFIRM_MS from the claim (its
 * wrapper is left running).
 * @param {{ requests?: SessionRequest[], sessions?: WatchRecord[], claims?: WatchClaim[], now: number }} facts
 * @returns {WatchDecision[]}
 */
export function watchDecision({ requests = [], sessions = [], claims = [], now }) {
  /** @type {WatchDecision[]} */
  const out = [];
  for (const request of requests) {
    if (request.state !== "opened" || !request.openingAt || request.confirmedAt) continue;
    const since = secondOf(request.openingAt);
    if (Number.isNaN(since)) continue;
    const at = since * 1000;
    const miss = (/** @type {string} */ why) =>
      out.push(
        request.retried
          ? { action: "fail", request, why: `no session confirmed within 3 minutes, twice: ${why}` }
          : { action: "retry", request, why },
      );
    const s = sessions.find((x) => x.name === request.session && secondOf(x.record.started) >= since);
    if (s) {
      const started = secondOf(s.record.started) * 1000;
      if (s.live) {
        if (now - started >= CONFIRM_LIVED_MS)
          out.push({ action: "confirm", request, why: "live 60 seconds" });
        else out.push({ action: "wait", request, why: "live, not yet 60 seconds" });
        continue;
      }
      const ended = s.record.ended ? secondOf(s.record.ended) * 1000 : NaN;
      if (ended - started >= CONFIRM_LIVED_MS)
        out.push({
          action: "confirm",
          request,
          why: `lived ${Math.round((ended - started) / 1000)} seconds`,
        });
      else if (s.record.ended && s.record.exit === 0)
        out.push({ action: "confirm", request, why: "ended with exit 0" });
      else miss(`${request.session} ended with exit ${s.record.exit ?? "unknown"}`);
      continue;
    }
    const c = claims.find((x) => x.name === request.session && secondOf(x.started) >= since);
    if (c?.live) {
      if (now - secondOf(c.started) * 1000 > START_CONFIRM_MS)
        out.push({ action: "fail", request, why: `still starting 3 minutes after its claim (pid ${c.pid})` });
      else out.push({ action: "wait", request, why: `its wrapper (pid ${c.pid}) is starting it` });
      continue;
    }
    if (c) {
      out.push({
        action: "fail",
        request,
        why: `its start claim's wrapper (pid ${c.pid}) died with no record`,
      });
      continue;
    }
    if (now - at > WATCH_LATE_MS)
      out.push({ action: "fail", request, why: "no record found; the watch ran late" });
    else if (now - at > START_CONFIRM_MS) miss("no session confirmed within 3 minutes");
    else out.push({ action: "wait", request, why: "no record yet" });
  }
  return out;
}

/**
 * Writes the watch's decisions, each only while its file still reads as decided
 * on (opened, unconfirmed, the same openingAt to the second): confirm stamps
 * confirmedAt; retry puts it back to pending with retried 1 (the request step
 * reopens it); fail settles it failed with why. A wait writes nothing. Returns
 * the decisions written.
 * @param {string} dir
 * @param {WatchDecision[]} decisions
 * @param {number} now
 */
export function applyWatch(dir, decisions, now = Date.now()) {
  /** @type {WatchDecision[]} */
  const done = [];
  for (const d of decisions) {
    if (d.action === "wait") continue;
    const file = join(dir, `${d.request.id}.json`);
    /** @type {SessionRequest} */
    let current;
    try {
      current = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    if (
      current.state !== "opened" ||
      current.confirmedAt ||
      secondOf(current.openingAt) !== secondOf(d.request.openingAt)
    )
      continue;
    if (d.action === "confirm")
      writeRequest(dir, file, { ...current, confirmedAt: new Date(now).toISOString() });
    else if (d.action === "retry") {
      const { doneAt: _done, why: _why, ...rest } = current;
      writeRequest(dir, file, { ...rest, state: "pending", retried: 1 });
    } else settleRequest(dir, d.request.id, { state: "failed", why: d.why, now });
    done.push(d);
  }
  return done;
}

/**
 * What `session wait` says of a request now, or null while it waits (pending, a
 * retry, or opened and not yet confirmed). A stamped request (openingAt) is
 * confirmed only by the start watch's confirmedAt. An older file is not watched:
 * its session's record started at or after its doneAt and live, or ended with
 * exit 0, confirms it; such a record that ended otherwise fails it.
 * @param {SessionRequest} r
 * @param {import("./sessions.mjs").SessionRecord | null} record the session's record
 * @param {boolean} live whether that record is live (sessions.mjs isLive)
 * @returns {{ code: 0 | 1, line: string } | null}
 */
export function waitOutcome(r, record, live) {
  if (r.state === "refused" || r.state === "failed")
    return { code: 1, line: `${r.state}: ${r.why ?? "no reason given"}` };
  if (r.state !== "opened") return null;
  if (r.confirmedAt) return { code: 0, line: "confirmed" };
  if (r.openingAt) return null;
  const since = secondOf(r.doneAt);
  if (!record || Number.isNaN(since) || !(secondOf(record.started) >= since)) return null;
  if (live || (record.ended && record.exit === 0)) return { code: 0, line: "confirmed" };
  // Its session ended with a failure: nothing more will start for this open.
  if (record.ended)
    return { code: 1, line: `failed: ${r.session} ended with exit ${record.exit ?? "unknown"}` };
  return null;
}

/** `session wait <rN> [--timeout s]`: polls until waitOutcome says, or the timeout (exit 2, `waiting`). */
async function waitFor(/** @type {string} */ dir, /** @type {string[]} */ args) {
  const usage = `usage: ${toolCmd.prd} session wait <rN> [--timeout s]`;
  const [id, ...opts] = args;
  if (!id || !/^r\d+$/.test(id)) throw new RequestError(usage);
  let timeout = Infinity;
  if (opts.length) {
    if (opts.length !== 2 || opts[0] !== "--timeout" || !/^\d+$/.test(opts[1])) throw new RequestError(usage);
    timeout = Number(opts[1]) * 1000;
  }
  const sessionsDir = process.env.RISA_SESSIONS_DIR;
  if (!sessionsDir) throw new RequestError(`RISA_SESSIONS_DIR isn't set (run this through ${toolCmd.prd})`);
  const file = join(dir, `${id}.json`);
  const end = Date.now() + timeout;
  for (;;) {
    /** @type {SessionRequest} */
    let r;
    try {
      r = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT")
        throw new RequestError(`no request ${id}`);
      throw e;
    }
    const record = r.state === "opened" && !r.openingAt ? readRecord(sessionsDir, r.session) : null;
    const live = Boolean(record?.pid && isLive(record, processOf(/** @type {number} */ (record.pid))));
    const outcome = waitOutcome(r, record, live);
    if (outcome) {
      console.log(outcome.line);
      return outcome.code;
    }
    if (Date.now() >= end) {
      console.log("waiting");
      return 2;
    }
    await new Promise((res) => setTimeout(res, Math.min(WAIT_POLL_MS, Math.max(0, end - Date.now()))));
  }
}

/** The live session record of the calling shell's ancestor claude, by name, or null. */
function callerName(/** @type {string | undefined} */ sessionsDir) {
  if (!sessionsDir) return null;
  try {
    const pid = ancestorClaude(process.pid, processTable(), claudeName());
    if (!pid) return null;
    const proc = processOf(pid);
    return (
      readRecords(sessionsDir).find((x) => x.record?.pid === pid && isLive(x.record, proc))?.name ?? null
    );
  } catch {
    return null;
  }
}

async function cli(/** @type {string[]} */ argv) {
  const dir = process.env.RISA_REQUESTS_DIR;
  if (!dir) throw new RequestError(`RISA_REQUESTS_DIR isn't set (run this through ${toolCmd.prd})`);
  const [cmd, ...rest] = argv;
  if (cmd === "wait") {
    process.exitCode = await waitFor(dir, rest);
    return;
  }
  if (cmd === "requests") {
    if (rest.length > 1 || (rest[0] && rest[0] !== "--json")) throw new RequestError(USAGE);
    const all = readRequests(dir);
    const now = Date.now();
    const shown = all.filter(
      (r) => r.state === "pending" || now - Date.parse(r.doneAt ?? "") <= KEEP_SETTLED_MS,
    );
    if (rest[0]) console.log(JSON.stringify(shown));
    else console.log(shown.length ? shown.map(listLine).join("\n") : "No session requests.");
    return;
  }
  if (cmd !== "request") throw new RequestError(USAGE);
  const [kind, name, ...opts] = rest;
  if (kind !== "backlog" && !ROLES.includes(/** @type {any} */ (kind)))
    throw new RequestError(`only backlog, researcher and task sessions can be requested. ${USAGE}`);
  if (!name || name.startsWith("-")) throw new RequestError(USAGE);
  let brief = null;
  let model = null;
  for (let i = 0; i < opts.length; i++) {
    const value = opts[i + 1];
    if ((opts[i] !== "--brief" && opts[i] !== "--model") || !value) throw new RequestError(USAGE);
    if (opts[i] === "--brief") brief = value;
    else model = value;
    i++;
  }
  if (!validName(name))
    throw new RequestError(`a session name is lowercase words and dashes, ${MAX_NAME} characters at most`);
  if (brief) {
    const { briefProblem } = await import("./sessions/rotate.ts");
    const why = briefProblem(brief);
    if (why) throw new RequestError(why);
  }
  const role = kind === "backlog" ? null : kind;
  if (role === "task" && !brief) throw new RequestError("a task request needs its steps: --brief <file>");
  const r = createRequest(dir, { name, role, brief, model, from: callerName(process.env.RISA_SESSIONS_DIR) });
  console.log(r.id);
  console.error(
    `Requested \`${r.remote}\`: the dispatcher's next tick opens it and posts the outcome (${toolCmd.prd} notices).`,
  );
}

if (isMain(import.meta.url)) {
  cli(process.argv.slice(2)).catch((e) => {
    console.error(`${toolCmd.prd}: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(e instanceof RequestError ? 2 : 1);
  });
}
