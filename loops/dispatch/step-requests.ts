// The session requests as a step of the tick (cut from steps.ts, RISA-5075), after the keep-alive (a kept session it
// opens counts) and before the starts: the oldest pending one is opened, served or refused.
import { readFileSync } from "node:fs";
import { createNotice } from "../attention/door.ts";
import {
  coordinatorText,
  DEFAULT_MAX_BACKLOG_SESSIONS,
  fromCoordinator,
  liveState,
  readRecord,
  readRequests,
  releaseScript,
  requestDecision,
  isRequestError,
  requestLine,
  requestNotice,
  settleRequest,
  stampRequest,
} from "../sessions/door.ts";
import type { LiveState } from "../sessions/door.ts";
import { COORDINATOR_KIND, DISPATCH_SESSION, TENDER_KIND } from "../shared/dispatch-names.ts";
import { processTable } from "../shared/processes.ts";
import { sh } from "../shared/shell-word.ts";
import { staleProcesses } from "./facts.ts";
import type { ProcessTable, gather } from "./facts.ts";
import { START_GRACE_MS, workOffWhy } from "./keep-alive.ts";
import { launchBin } from "./launch-bin.ts";
import { run } from "./run.ts";
import { positive, readState } from "./state.ts";
import type { pathsOf } from "./state.ts";
import type { Step } from "./step.ts";
import { mailboxTell, tellCoordinator } from "./tell.ts";
import type { Tell } from "./tell.ts";

type GatherRecord = ReturnType<typeof gather>["records"][number];

/**
 * Every process's command line from PROCESSES (the tick's table, facts.ts tickProcesses), or null
 * when they can't be read. RISA_PROCESS_FILE stands in (tests).
 */
export function processLines(env = process.env, processes: () => ProcessTable = processTable) {
  try {
    if (env.RISA_PROCESS_FILE) return readFileSync(env.RISA_PROCESS_FILE, "utf8").split("\n").filter(Boolean);
    return [...processes().values()].map((r) => r.args);
  } catch (e) {
    console.error(`steps: the process list couldn't be read: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/**
 * The oldest pending session request: opened or refused, with a notice either way, and a
 * refusal of the coordinator's told to its mailbox (TELL). Returns whether it acted.
 * A request the tick's gathered record would serve is served only when a fresh read of that
 * record (RECHECK, liveState by default) doesn't find its session ended: a rotation earlier in
 * the tick can leave the gathered one stale, and an ended one goes the open path (RISA-4513),
 * judged on a fresh process list: the gathered one may still hold its line (RISA-4537).
 */
export function requestStep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  {
    dryRun,
    env,
    out,
    starting,
    tell = mailboxTell(p, env),
    recheck = (record) => liveState(record).state,
  }: {
    dryRun: boolean;
    env: NodeJS.ProcessEnv;
    out: (l: string) => void;
    starting: string[];
    tell?: Tell;
    recheck?: (record: ReturnType<typeof readRecord>) => LiveState["state"];
  },
) {
  const now = g.facts.now;
  const state = readState(p.state);
  // A kept session opened moments ago counts until it is up.
  const opening = Object.entries(state.keepAlive ?? {})
    .filter(([, e]) => typeof e.openedAt === "number" && now - e.openedAt < START_GRACE_MS)
    .map(([kind]) => kind);
  const requests = readRequests(p.requests);
  const decide = (ended: string | null) =>
    requestDecision({
      requests,
      sessions: g.records.map((r: GatherRecord) => ({
        name: r.name,
        kind: r.record.kind,
        live: r.live && r.name !== ended,
        rotating: r.record.rotating === true,
        rotatingAt: r.rotatingAt,
      })),
      processes: processLines(env, g.processes),
      // The tender and the coordinator are no backlog sessions: their opens never count toward the limit.
      starting: [...starting, ...opening].filter((k) => k !== TENDER_KIND && k !== COORDINATOR_KIND),
      max: positive(env.RISA_MAX_BACKLOG_SESSIONS, DEFAULT_MAX_BACKLOG_SESSIONS),
      now,
      env,
      startGraceMs: START_GRACE_MS,
      workOff: workOffWhy(g.facts.work),
    });
  let d = decide(null);
  // Served by a gathered live record: read it again now; ended, the request is decided without it.
  const servedBy = d.action === "serve" ? d.request.session : null;
  if (
    servedBy &&
    g.records.some((r: GatherRecord) => r.name === servedBy && r.live) &&
    recheck(readRecord(p.sessions, servedBy)) === "dead"
  ) {
    staleProcesses(g.processes);
    d = decide(servedBy);
  }
  if (d.action === "none") {
    if (dryRun && d.why !== "no pending request") out(`session request: waits (${d.why})`);
    return false;
  }
  const { request } = d;
  if (dryRun) {
    out(`session request ${request.id}: would ${d.action} ${request.session} (${d.why})`);
    return false;
  }
  // A request whose session is up already is served by it: opened and confirmed at once (RISA-4453).
  const served = d.action === "serve";
  let opened = served;
  let why = d.why;
  if (d.action === "open") {
    const bin = launchBin({ main: p.main, env });
    const line = requestLine({ request, main: p.main, wrapper: releaseScript(bin, "session.sh"), sh });
    // Stamped first, so its session's start is told from any earlier one (session wait).
    // A request cancelled since this tick read it is passed over: no open, no settle (RISA-3790).
    try {
      stampRequest(p.requests, request.id, now);
    } catch (e) {
      if (!isRequestError(e)) throw e;
      out(`session request ${request.id}: skipped (${e.message})`);
      return false;
    }
    // The line is the session's background launch (session.sh --headless): it exits once the
    // session is listed, and its refusal (no start) refuses the request.
    const r = run("bash", ["-c", line], { cwd: p.main, env });
    opened = r.ok;
    // The opener's last line says why: it dies on stderr.
    const last = (t: string) =>
      t
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .pop();
    if (!r.ok) why = last(r.err) ?? last(r.out) ?? "the opener failed with no reason";
  }
  settleRequest(p.requests, request.id, {
    state: opened ? "opened" : "refused",
    ...(opened && !served ? {} : { why }),
    confirmed: served,
    now,
  });
  out(
    `session request ${request.id}: ${served ? `served (${why})` : opened ? `opened ${request.session}` : `refused (${why})`}`,
  );
  // The coordinator reads no board notice: its refused request is told to its mailbox too (RISA-2230).
  if (!opened && fromCoordinator(request))
    tellCoordinator(p, request, coordinatorText(request, { outcome: "refused", why }), { tell, out });
  try {
    createNotice(p.notices, {
      text: requestNotice(request, { opened, why }),
      session: DISPATCH_SESSION,
      minutes: 360,
      now,
    });
  } catch (e) {
    // The requester reads it in `session requests`.
    const noticeFailed = e instanceof Error ? e.message : String(e);
    out(`  its notice failed: ${noticeFailed}`);
    try {
      settleRequest(p.requests, request.id, {
        state: opened ? "opened" : "refused",
        ...(opened && !served ? {} : { why }),
        confirmed: served,
        noticeFailed,
        now,
      });
    } catch (err) {
      // fallback: the request is gone; only its note is lost
      if ((err as NodeJS.ErrnoException).code !== "ENOENT")
        out(
          `steps: settling request ${d.request.id} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
  }
  return true;
}

/**
 * Not while limited: opening one would spend extra usage. Another machine's home: a requested session waits with
 * the rest. OPENING: the kept sessions opened this tick. Returns whether it acted.
 */
export const requestsStep: Step<{ opening: string[] }> = {
  name: "session request",
  runs: ({ limited, hubDown }) => !limited && !hubDown,
  fails: "said",
  step({ p, g, env, mode, tell }, { opening }, say) {
    const { dryRun, homeBlocked } = mode;
    if (homeBlocked) {
      if (dryRun) say(`session request: waits (${homeBlocked})`);
      return false;
    }
    return requestStep(p, g, { dryRun, env, out: say, starting: opening, ...(tell ? { tell } : {}) });
  },
};
