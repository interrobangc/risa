// What becomes of a session request, from values alone: what this tick does with the oldest pending one
// (requestDecision), whether an opened one's session started (watchDecision, applyWatch, waitOutcome),
// and how one is settled or withdrawn. The dispatcher gathers the facts, its own among them (the start
// grace, why the work switch holds everything), and acts; the requests are request-store.ts's.
//
// The limit (RISA_MAX_BACKLOG_SESSIONS, 4) counts every live backlog-kind session but a lead: recorded, rotating
// within the grace, opened by hand (a claude process under a backlog Remote Control name), or just opened
// and not up yet. With the repo's work switch off a pending request is refused, saying so, and nothing
// opens. A request whose session is up already (a live record or process of its name) is served by it:
// settled opened and confirmed, nothing opened (RISA-4453). A pause doesn't hold one: a request is a
// session asked for by name, not topic work (RISA-2547); the usage limit and another machine's home
// still do (the tick's own gates).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { adapters } from "../providers/door.ts";
import { CAPTAINS, CAPTAIN_SESSION, userFacing } from "./captain.ts";
import { areaOf, isLead } from "./lead-name.ts";
import { ROTATING_GRACE_MS, START_CONFIRM_MS, WATCH_LATE_MS } from "./liveness.ts";
import type { SessionRecord } from "./record.ts";
import { DEFAULT_MAX_BACKLOG_SESSIONS, RequestError } from "./request-error.ts";
import { withRequestLock } from "./request-lock.ts";
import { changeRow, hubOf, prune, pruneHub, sessionNameOf, writeRequest } from "./request-store.ts";
import type { Hub, SessionRequest } from "./request-store.ts";
import { MACHINE_TAG, PERSONA_TAG } from "./session-names.ts";

export type RequestSession = {
  name: string;
  kind?: string;
  /** Its record's role and mark: what a request for its name is compared with. */
  role?: string;
  interactive?: boolean;
  live: boolean;
  rotating?: boolean;
  rotatingAt?: number | string | null;
};

/**
 * The session name behind a claude process's backlog, researcher, lead or task Remote Control name, or
 * null. A captain's name (captain.ts) is the main session's: `backlog`.
 */
export function backlogRemoteOf(args: string, env?: NodeJS.ProcessEnv) {
  const program = adapters().find((a) => a.ours(args, { env }));
  const named = program?.remoteName(args);
  if (!named) return null;
  if (CAPTAINS.some((c) => new RegExp(`^(?:${MACHINE_TAG})?${c}(?=\\s|$)`).test(named)))
    return CAPTAIN_SESSION;
  const m = new RegExp(
    `^(?:${PERSONA_TAG})?(?:${MACHINE_TAG})?(?:(backlog|researcher|lead|task)(?: - |-)([a-z0-9]+(?:-[a-z0-9]+)*)|backlog)(?=\\s|$)`,
  ).exec(named);
  if (!m) return null;
  return m[1] && m[2] ? sessionNameOf(m[2], m[1]) : CAPTAIN_SESSION;
}

/**
 * The backlog-kind session the process ARGS is, or null. The processes are the machine's, and areas are each project's own:
 * a lead's process is another project's as well as not, so this project's records alone tell of its leads.
 */
function runningName(args: string, env?: NodeJS.ProcessEnv) {
  const name = backlogRemoteOf(args, env);
  return name && areaOf(name) === null ? name : null;
}

/** The backlog names a live record or a running process holds: sessions up now, not just starting or rotating. */
function upBacklog(sessions: RequestSession[], processes: string[], env?: NodeJS.ProcessEnv) {
  const up = new Set(sessions.filter((s) => s.kind === "backlog" && s.live).map((s) => s.name));
  for (const args of processes) {
    const name = runningName(args, env);
    if (name) up.add(name);
  }
  return up;
}

/** How many sessions hold each backlog name: a name's records and its processes are the same sessions. */
function liveBacklog({
  sessions,
  processes,
  starting,
  now,
  env,
}: {
  sessions: RequestSession[];
  processes: string[];
  starting: string[];
  now: number;
  env?: NodeJS.ProcessEnv;
}) {
  const held: Map<string, number> = new Map();
  for (const s of sessions) {
    if (s.kind !== "backlog") continue;
    const at = typeof s.rotatingAt === "string" ? Date.parse(s.rotatingAt) : s.rotatingAt;
    const rotating =
      s.rotating && (typeof at !== "number" || Number.isNaN(at) || now - at < ROTATING_GRACE_MS);
    if (s.live || rotating) held.set(s.name, 1);
  }
  const running: Map<string, number> = new Map();
  for (const args of processes) {
    const name = runningName(args, env);
    if (name) running.set(name, (running.get(name) ?? 0) + 1);
  }
  for (const [name, n] of running) held.set(name, Math.max(held.get(name) ?? 0, n));
  for (const name of starting) held.set(name, Math.max(held.get(name) ?? 0, 1));
  return held;
}

/** Whether the live session UP is what REQUEST asked for: its role and its mark. */
export const isAsked = (request: SessionRequest, up: RequestSession): boolean => !otherThan(request, up);

/** Why the live session UP isn't what REQUEST asks for, or null: its role and its mark are the request's. */
function otherThan(request: SessionRequest, up: RequestSession): string | null {
  const words = (role: string | undefined, interactive: boolean) =>
    `${interactive ? "an interactive" : "an unmarked"} ${role ?? "backlog session"}`;
  const is = words(up.role, userFacing(up));
  const { session: name, kind, role, interactive = false } = request;
  const asked = words(role, userFacing({ name, kind, role, interactive }));
  return is === asked
    ? null
    : `\`${request.remote}\` is already live as ${is}, not ${asked}: it is left as it is; end it first, or ask under another name`;
}

/**
 * What this tick does with the oldest pending request. A request whose session is up
 * already (a live record or a running process of its name) is served, never refused:
 * that session is the one it asked for (RISA-4453), unless its record has another role or mark, which
 * a request never changes: refused, saying what it is. One only starting or rotating is refused.
 * @param facts starting: backlog sessions opened moments ago that aren't up yet; startGraceMs: how long
 *   an opened request holds its name before its session is up; workOff: why nothing opens, or null
 */
export function requestDecision({
  requests = [],
  sessions = [],
  processes = null,
  starting = [],
  max = DEFAULT_MAX_BACKLOG_SESSIONS,
  now,
  env,
  startGraceMs,
  workOff = null,
}: {
  requests?: SessionRequest[];
  sessions?: RequestSession[];
  processes?: string[] | null;
  starting?: string[];
  max?: number;
  now: number;
  env?: NodeJS.ProcessEnv;
  startGraceMs: number;
  workOff?: string | null;
}):
  | { action: "none"; why: string }
  | { action: "open"; request: SessionRequest; why: string }
  | { action: "refuse"; request: SessionRequest; why: string }
  | { action: "serve"; request: SessionRequest; why: string } {
  const pending = requests.filter((r) => r.state === "pending");
  if (!pending.length) return { action: "none", why: "no pending request" };
  if (workOff) return { action: "refuse", request: pending[0], why: workOff };
  if (processes === null) return { action: "none", why: "the process list can't be read" };
  const request = pending[0];
  // A request opened moments ago holds its name until its session is up.
  const opened = requests
    .filter((r) => r.state === "opened" && now - Date.parse(r.doneAt ?? "") < startGraceMs)
    .map((r) => r.session);
  const held = liveBacklog({ sessions, processes, starting: [...starting, ...opened], now, env });
  const up = sessions.find((s) => s.name === request.session && s.kind === "backlog" && s.live);
  const other = up && otherThan(request, up);
  if (other) return { action: "refuse", request, why: other };
  if (upBacklog(sessions, processes, env).has(request.session))
    return { action: "serve", request, why: `served by the live \`${request.remote}\`` };
  if (held.has(request.session))
    return { action: "refuse", request, why: `\`${request.remote}\` is already live` };
  // A lead takes none of the places: each was opened on the user's word, to stay (RISA-1427).
  const count = [...held].reduce((n, [name, holds]) => (areaOf(name) ? n : n + holds), 0);
  if (count >= max && !isLead(request))
    return { action: "refuse", request, why: `${count} backlog sessions are live, the limit is ${max}` };
  return { action: "open", request, why: `${count} of ${max} backlog sessions live` };
}

/** A stamp's whole second: session records stamp theirs to the second. */
const secondOf = (at: string | undefined) => Math.floor(Date.parse(at ?? "") / 1000);

/** How long a session's record must live to confirm its start (or end with exit 0 sooner). */
export const CONFIRM_LIVED_MS = 60_000;

export type WatchRecord = { name: string; record: SessionRecord; live: boolean };

/** A start claim as written (start-claim.ts readPending), live while its wrapper is. */
export type WatchClaim = { name: string; pid: number; started: string; live: boolean };

export type WatchDecision = {
  action: "confirm" | "wait" | "retry" | "fail";
  request: SessionRequest;
  why: string;
  /** Confirmed, and over already: it started, and isn't up now. */
  ended?: true;
  /** What its asker is to be told of it (the step's). */
  untold?: SessionRequest["untold"];
};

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
 */
export function watchDecision({
  requests = [],
  sessions = [],
  claims = [],
  now,
}: {
  requests?: SessionRequest[];
  sessions?: WatchRecord[];
  claims?: WatchClaim[];
  now: number;
}): WatchDecision[] {
  const out: WatchDecision[] = [];
  for (const request of requests) {
    if (request.state !== "opened" || !request.openingAt || request.confirmedAt) continue;
    const since = secondOf(request.openingAt);
    if (Number.isNaN(since)) continue;
    const at = since * 1000;
    const miss = (why: string) =>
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
          ended: true,
        });
      else if (s.record.ended && s.record.exit === 0)
        out.push({ action: "confirm", request, why: "ended with exit 0", ended: true });
      else miss(`${request.session} ended with exit ${s.record.exit ?? "unknown"}`);
      continue;
    }
    // Its session live on a record whose pid started before the open (a `claude --bg`
    // session's pid can predate its launch, RISA-4453): up all the same, timed from the open.
    if (sessions.some((x) => x.name === request.session && x.live)) {
      if (now - at >= CONFIRM_LIVED_MS) out.push({ action: "confirm", request, why: "live 60 seconds" });
      else out.push({ action: "wait", request, why: "live, not yet 60 seconds" });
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
 * confirmedAt; retry puts it back to pending with retried 1 and no openingAt (the
 * request step reopens it); fail settles it failed with why. A wait writes nothing. Returns
 * the decisions written.
 */
export function applyWatch(dir: string, decisions: WatchDecision[], now: number = Date.now()) {
  const hub = hubOf(dir);
  if (hub) return applyWatchHub(hub, dir, decisions, now);
  const done: WatchDecision[] = [];
  for (const d of decisions) {
    if (d.action === "wait") continue;
    const file = join(dir, `${d.request.id}.json`);
    let current: SessionRequest;
    try {
      current = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      // A request gone since the watch read it is a lost race; any other unreadable one is skipped.
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(
          `session-requests: request ${d.request.id} didn't re-read: ${e instanceof Error ? e.message : String(e)}`,
        );
      continue;
    }
    if (
      current.state !== "opened" ||
      current.confirmedAt ||
      secondOf(current.openingAt) !== secondOf(d.request.openingAt)
    )
      continue;
    if (d.action === "confirm")
      writeRequest(dir, file, { ...current, confirmedAt: new Date(now).toISOString(), untold: d.untold });
    else if (d.action === "retry") {
      // Its old stamp goes too: pending again, the reopen stamps it afresh (RISA-3790).
      const { doneAt: _done, why: _why, openingAt: _opening, ...rest } = current;
      writeRequest(dir, file, { ...rest, state: "pending", retried: 1 });
    } else settleRequest(dir, d.request.id, { state: "failed", why: d.why, untold: d.untold, now });
    done.push(d);
  }
  return done;
}

/** applyWatch on the hub: each decision one change of this machine's row, read as decided on. */
function applyWatchHub(hub: Hub, dir: string, decisions: WatchDecision[], now: number) {
  const done: WatchDecision[] = [];
  let failed = false;
  for (const d of decisions) {
    if (d.action === "wait") continue;
    let changed: SessionRequest | null;
    try {
      changed = changeRow(hub, dir, d.request.id, (current) => {
        if (
          current.state !== "opened" ||
          current.confirmedAt ||
          secondOf(current.openingAt) !== secondOf(d.request.openingAt)
        )
          return null;
        if (d.action === "confirm")
          return { ...current, confirmedAt: new Date(now).toISOString(), untold: d.untold };
        if (d.action === "retry") {
          const { doneAt: _done, why: _why, openingAt: _opening, ...rest } = current;
          return { ...rest, state: "pending", retried: 1 };
        }
        failed = true;
        return {
          ...current,
          state: "failed",
          why: d.why,
          untold: d.untold,
          doneAt: new Date(now).toISOString(),
        };
      });
    } catch (e) {
      // A row gone, or another machine's (never this watch's to settle), is left as it is.
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw e;
    }
    if (changed) done.push(d);
  }
  if (failed) pruneHub(hub, dir, now);
  return done;
}

/** Settles a request as opened, refused, failed or cancelled, atomically. */
export function settleRequest(
  dir: string,
  id: string,
  {
    state,
    why,
    noticeFailed,
    untold,
    closed,
    confirmed = false,
    now = Date.now(),
  }: {
    state: "opened" | "refused" | "failed" | "cancelled";
    why?: string;
    noticeFailed?: string;
    untold?: SessionRequest["untold"];
    closed?: true;
    /** opened and confirmed at once: served by its session already live (RISA-4453) */
    confirmed?: boolean;
    now?: number;
  },
) {
  const settled = (current: any) => ({
    ...current,
    state,
    ...(why ? { why } : {}),
    ...(noticeFailed ? { noticeFailed } : {}),
    ...(untold ? { untold } : {}),
    ...(closed ? { closed } : {}),
    ...(confirmed ? { confirmedAt: new Date(now).toISOString() } : {}),
    doneAt: new Date(now).toISOString(),
  });
  const hub = hubOf(dir);
  if (hub) {
    // A row settled otherwise since it was read keeps its state: pending settles any way,
    // opened only as failed (the watch), and a settled one again only as itself (a note).
    const next = changeRow(hub, dir, id, (current) => {
      if (
        current.state !== "pending" &&
        current.state !== state &&
        !(current.state === "opened" && state === "failed")
      )
        throw new RequestError(`request ${id} is already ${current.state}`);
      return settled(current);
    });
    pruneHub(hub, dir, now);
    return next as SessionRequest;
  }
  const file = join(dir, `${id}.json`);
  const next = settled(JSON.parse(readFileSync(file, "utf8")));
  writeRequest(dir, file, next);
  prune(dir, now);
  return next;
}

/** Whether R waits still: for the dispatcher, or for the coordinator to open it. */
const isOpen = (r: SessionRequest) => r.state === "pending" || r.state === "asked";

/**
 * Withdraws a request still pending, or asked and not yet opened (RISA-3766): settles it cancelled with WHY, so the
 * dispatcher never opens it and it prunes a day later like any settled one. Refuses
 * a missing request, a settled one, and one the dispatcher has stamped (openingAt):
 * it is being opened, so its session is stopped instead.
 */
export function cancelRequest(
  dir: string,
  id: string,
  why: string = "withdrawn by the requester",
  now: number = Date.now(),
) {
  const hub = hubOf(dir);
  if (hub) {
    const next = changeRow(
      hub,
      dir,
      id,
      (current) => {
        if (!isOpen(current))
          throw new RequestError(`request ${id} is already ${current.state}; nothing to cancel`);
        if (current.openingAt)
          throw new RequestError(
            `request ${id} is being opened (since ${current.openingAt}); it can't be withdrawn now: stop its session, ${current.session}, instead`,
          );
        return { ...current, state: "cancelled", why, doneAt: new Date(now).toISOString() };
      },
      { own: false },
    );
    pruneHub(hub, dir, now);
    return next as SessionRequest;
  }
  let r: SessionRequest;
  try {
    r = JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new RequestError(`no request ${id}`);
    throw e;
  }
  // Re-read under the lock: the dispatcher's stamp takes the same one (RISA-3790).
  return withRequestLock(dir, id, () => {
    r = JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));
    if (!isOpen(r)) throw new RequestError(`request ${id} is already ${r.state}; nothing to cancel`);
    if (r.openingAt)
      throw new RequestError(
        `request ${id} is being opened (since ${r.openingAt}); it can't be withdrawn now: stop its session, ${r.session}, instead`,
      );
    return settleRequest(dir, id, { state: "cancelled", why, now });
  });
}

/**
 * What `session wait` says of a request now, or null while it waits (asked, pending, a
 * retry, or opened and not yet confirmed); refused, failed or cancelled ends it (1). A stamped request (openingAt) is
 * confirmed only by the start watch's confirmedAt. An older file is not watched:
 * its session's record started at or after its doneAt and live, or ended with
 * exit 0, confirms it; such a record that ended otherwise fails it.
 * @param record the session's record
 * @param live whether that record is live (liveness.ts recordLive)
 */
export function waitOutcome(
  r: SessionRequest,
  record: SessionRecord | null,
  live: boolean,
): { code: 0 | 1; line: string } | null {
  if (r.state === "refused" || r.state === "failed" || r.state === "cancelled")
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
