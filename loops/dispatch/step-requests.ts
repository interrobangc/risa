// The session requests as a step of the tick (cut from steps.ts, RISA-5075), after the keep-alive (a kept session it
// opens counts) and before the starts: the oldest pending one is opened, served or refused.
import { readFileSync } from "node:fs";
import {
  askerOf,
  DEFAULT_MAX_BACKLOG_SESSIONS,
  readRequests,
  requestDecision,
  isLead,
  LEAD_ROLE,
  isRequestError,
  requestNotice,
} from "../sessions/door.ts";
import { toolCmd } from "../config/config.ts";
import { COORDINATOR_KIND, TENDER_KIND } from "../shared/dispatch-names.ts";
import { processTable } from "../shared/processes.ts";
import { staleProcesses } from "./facts.ts";
import type { ProcessTable, gather } from "./facts.ts";
import { START_GRACE_MS, workOffWhy } from "./keep-alive.ts";
import { positive, readState } from "./state.ts";
import type { LeadDoor } from "./lead-door.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor, WatchDue } from "./step-door.ts";
import type { Say, Step, StepFacts } from "./step.ts";

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
type Request = WatchDue["request"];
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

/** What this step reads and acts through (step-door.ts). */
type Door = Pick<
  StepDoor,
  | "sessionState"
  | "stampRequest"
  | "openerOf"
  | "settleRequest"
  | "tell"
  | "notice"
  | "writeRecord"
  | "recordOf"
  | keyof LeadDoor
>;
type Facts = Pick<StepFacts, "p" | "g" | "env">;
type Outcome = Parameters<StepDoor["settleRequest"]>[1];
type Decision = ReturnType<typeof requestDecision>;

/**
 * What to do with the oldest pending request. OPENING: the kept sessions opened this tick. PINNEDALONE: of the
 * pending ones only a lead asked for with `--here`, as another machine leads the project.
 * A request the tick's gathered record would serve is served only when a fresh read of that
 * record doesn't find its session ended: a rotation earlier in the tick can leave the gathered one
 * stale, and an ended one goes the open path (RISA-4513), judged on a fresh process list: the
 * gathered one may still hold its line (RISA-4537).
 */
function decided(
  { p, g, env }: Facts,
  opening: string[],
  door: Pick<Door, "sessionState">,
  pinnedAlone: boolean,
): Decision {
  const now = g.facts.now;
  // A kept session opened moments ago counts until it is up.
  const requests = readRequests(p.requests).filter((r) => !pinnedAlone || r.state !== "pending" || r.here);
  // Not one whose request the start watch put back: that open came to nothing, and holds no name against its own retry.
  const again = new Set(requests.filter((r) => r.state === "pending" && r.retried).map((r) => r.session));
  const justOpened = Object.entries(readState(p.state).keepAlive ?? {})
    .filter(([, e]) => typeof e.openedAt === "number" && now - e.openedAt < START_GRACE_MS)
    .map(([kind]) => kind)
    .filter((kind) => !again.has(kind));
  const decide = (ended: string | null) =>
    requestDecision({
      requests,
      sessions: g.records.map((r: GatherRecord) => ({
        name: r.name,
        kind: r.record.kind,
        role: r.record.role,
        interactive: r.record.interactive,
        live: r.live && r.name !== ended,
        rotating: r.record.rotating === true,
        rotatingAt: r.rotatingAt,
      })),
      processes: processLines(env, g.processes),
      // The tender and the coordinator are no backlog sessions: their opens never count toward the limit.
      starting: [...opening, ...justOpened].filter((k) => k !== TENDER_KIND && k !== COORDINATOR_KIND),
      max: positive(env.RISA_MAX_BACKLOG_SESSIONS, DEFAULT_MAX_BACKLOG_SESSIONS),
      now,
      env,
      startGraceMs: START_GRACE_MS,
      workOff: workOffWhy(g.facts.work),
    });
  const d = decide(null);
  // Served by a gathered live record: read it again now; ended, the request is decided without it.
  const servedBy = d.action === "serve" ? d.request.session : null;
  const gathered = servedBy && g.records.some((r: GatherRecord) => r.name === servedBy && r.live);
  if (!gathered || door.sessionState(servedBy) !== "dead") return d;
  staleProcesses(g.processes);
  return decide(servedBy);
}

/** Why the lead R asks for isn't served by the live session of its name; null: it is, or R asks for no lead. */
const notServed = (r: Request, door: Door): string | null =>
  isLead(r) && !(door.ownsLead(r) && door.recordOf(r.session)?.leadRequest === r.id)
    ? `\`${r.remote}\` is still up and was closed, or was never opened as a lead: ask again once it has ended`
    : null;

/** Opens R's session by OPEN, a lead's row put first; null when it is up, else why not. */
function openedBy(open: () => string | null, r: Request, now: number, door: Door): string | null {
  if (!isLead(r)) return open();
  const why = door.putLead(r, now);
  if (why !== null) return why;
  // Before the open, so however that is cut off its session is known for this request's: its own `bye` and charter
  // change this request's row alone, never a later lead's of the area.
  const { id: leadRequest, effort, here: leadHere } = r;
  door.writeRecord(r.session, { kind: "backlog", role: LEAD_ROLE, leadRequest, effort, leadHere });
  return open();
}

/**
 * Does D: opens, serves or refuses its request, with a notice either way; a refusal, and one asked of the
 * coordinator that is served, told to its asker's mailbox (one opened is, once the start watch confirms it). Returns whether it acted.
 */
export function actOnRequest(d: Exclude<Decision, { action: "none" }>, now: number, door: Door, say: Say) {
  const { request } = d;
  // A request whose session is up already is served by it: opened and confirmed at once (RISA-4453).
  const unserved = d.action === "serve" ? notServed(request, door) : null;
  const served = d.action === "serve" && unserved === null;
  let opened = served;
  let why = unserved ?? d.why;
  if (d.action === "open") {
    const open = door.openerOf(request);
    // Stamped first, so its session's start is told from any earlier one (session wait).
    // A request cancelled since this tick read it is passed over: no open, no settle (RISA-3790).
    try {
      door.stampRequest(request.id, now);
    } catch (e) {
      if (!isRequestError(e)) throw e;
      say(`session request ${request.id}: skipped (${e.message})`);
      return false;
    }
    const failed = openedBy(open, request, now, door);
    opened = failed === null;
    if (failed !== null) why = failed;
  }
  // A lead that didn't open is no open lead: the keep-alive would bring it up later, told of as refused.
  const left = !opened && isLead(request) ? door.dropLead(request) : null;
  if (left !== null)
    why = `${why}; its row may still be on the hub (${left}): close it with \`${toolCmd.prd} session close ${request.session}\``;
  // The coordinator reads no board notice: its refused request is told to its mailbox too (RISA-2230).
  const untold = !opened && askerOf(request) ? "refused" : served && request.askedAt ? "opened" : undefined;
  const outcome: Outcome & { state: "opened" | "refused" } = {
    state: opened ? "opened" : "refused",
    ...(opened && !served ? {} : { why }),
    ...(unserved === null ? {} : { closed: true }),
    ...(untold ? { untold } : {}),
    confirmed: served,
    now,
  };
  door.settleRequest(request.id, outcome);
  say(
    `session request ${request.id}: ${served ? `served (${why})` : opened ? `opened ${request.session}` : `refused (${why})`}`,
  );
  if (untold) door.tell(request, { outcome: untold, why }, say);
  try {
    door.notice(requestNotice(request, { opened, why }), now);
  } catch (e) {
    noteUnsent(request.id, { ...outcome, untold: undefined, noticeFailed: wordsOf(e) }, door, say);
  }
  return true;
}

/** Notes on request ID that its notice failed: the requester reads it in `session requests`. */
function noteUnsent(id: string, outcome: Outcome, door: Pick<Door, "settleRequest">, say: Say) {
  say(`  its notice failed: ${outcome.noticeFailed}`);
  try {
    door.settleRequest(id, outcome);
  } catch (e) {
    // fallback: the request is gone; only its note is lost
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      say(`steps: settling request ${id} failed: ${wordsOf(e)}`);
  }
}

/** The step on FACTS through DOOR. OPENING, PINNEDALONE: as decided() takes them. Returns whether it acted. */
export function takeRequest(
  facts: Facts,
  dryRun: boolean,
  { opening, pinnedAlone = false }: { opening: string[]; pinnedAlone?: boolean },
  door: Door,
  say: Say,
): boolean {
  const d = decided(facts, opening, door, pinnedAlone);
  if (d.action === "none") {
    if (dryRun && d.why !== "no pending request") say(`session request: waits (${d.why})`);
    return false;
  }
  if (!dryRun) return actOnRequest(d, facts.g.facts.now, door, say);
  say(`session request ${d.request.id}: would ${d.action} ${d.request.session} (${d.why})`);
  return false;
}

/**
 * Not while limited: opening one would spend extra usage. Another machine's home: a requested session waits with
 * the rest, but for a lead asked for here with `--here`. OPENING: the kept sessions opened this tick. Returns whether it acted.
 */
export const requestsStep: Step<{ opening: string[] }> = {
  name: "session request",
  runs: ({ limited, hubDown }) => !limited && !hubDown,
  fails: "said",
  step(facts, { opening }, say) {
    const { dryRun, notLead, workOff } = facts.mode;
    const waits = (r: Request) => r.state === "pending" && !r.here;
    if (notLead && dryRun && readRequests(facts.p.requests).some(waits))
      say(`session request: waits (${notLead})`);
    if (workOff && notLead) return false;
    return takeRequest(facts, dryRun, { opening, pinnedAlone: !!notLead }, stepDoor(facts), say);
  },
};
