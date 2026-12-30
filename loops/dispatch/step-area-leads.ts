// The open leads of areas (RISA-1427), read once a tick for the keep-alive and the resume: a lead is kept open until
// it is closed for good, so its row on the hub (sessions' area-leads.ts) is what makes it a kept session.
//
// A lead whose request isn't confirmed is the start watch's, on the machine that filed the request: left out while that
// is this one, and until that watch would have given it up for late where it is another. One whose request was given
// up or withdrawn has no lead: its row, left when it couldn't be taken back, is taken back now. One down here may be
// up on another machine: the hub's presence says so, asked for only then. Its own row there lasts up to a minute after
// a crash, which only delays the open.
import { WATCH_LATE_MS, areaOf, isLead, leadsProject, openLeads, readAllRequests } from "../sessions/door.ts";
import { thisMachine } from "../store/live-backend.ts";
import type { AreaLead } from "../sessions/door.ts";
import { hubConfigured } from "../store/hub-outage.ts";
import { readState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Say, Step, StepFacts } from "./step.ts";

/** A lead the keep-alive minds, and why it isn't opened here now, down as it is. */
export type KeptLead = { lead: AreaLead; elsewhere: string | null };
/** OPEN: every open lead's session. KEPT: those of them for the keep-alive. */
export type LeadsNow = { open: Set<string>; kept: KeptLead[] };
/** HUB: a test's call; null: the store's own. */
type Earlier = { hub: ((op: string, args?: any) => any) | null };

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Request = ReturnType<typeof readAllRequests>[number];

/** Whether the lead opened by REQUEST (none: it is long settled) is kept, still its start watch's, or none at all. */
export function standingOf(
  request: Request | undefined,
  { here, late }: { here: string; late: boolean },
): "kept" | "starting" | "none" {
  if (request?.confirmedAt) return "kept";
  if (request && ["failed", "cancelled"].includes(request.state)) return "none";
  const own = !!request && (request.machine ?? here) === here;
  // Refused, but its session came up after all: the machine that asked puts its row again, then says so (step-watch.ts).
  // Between the two only that machine can tell the row from one left behind.
  if (request?.state === "refused") return request.liveToldAt ? "kept" : own ? "none" : "starting";
  if (own) return "starting";
  return late ? "kept" : "starting";
}

/**
 * The leads the keep-alive minds, of LEADS. UP: the sessions live here; STANDING: how each one's request stands
 * (standingOf), LATE once its start is past any watch; LIVEONHUB: the sessions live anywhere, null when that can't be
 * told, asked at most once.
 */
export function leadsKept(
  leads: AreaLead[],
  {
    up,
    standing,
    liveOnHub,
    now,
  }: {
    up: Set<string>;
    standing: (lead: AreaLead, late: boolean) => ReturnType<typeof standingOf>;
    liveOnHub: () => Set<string> | null;
    now: number;
  },
): KeptLead[] {
  let read: { live: Set<string> | null } | undefined;
  const elsewhere = (session: string) => {
    if (up.has(session)) return null;
    read ??= { live: liveOnHub() };
    if (!read.live) return "whether it is live on another machine can't be read";
    return read.live.has(session) ? "live on another machine, or down here for less than a minute" : null;
  };
  return leads
    .filter((l) => standing(l, now - Date.parse(l.openedAt) >= WATCH_LATE_MS) === "kept")
    .map((lead) => ({ lead, elsewhere: elsewhere(lead.session) }));
}

/** Whether what the keep-alive remembers in ENTRY is of the open lead REQUEST (undefined: none is open). One that names no request is. */
const isOf = (entry: { request?: string }, request: string | undefined): boolean =>
  request !== undefined && (entry.request ?? request) === request;

/**
 * Drops what the keep-alive remembers of each lead not in OPEN, the open leads' requests by session: a later lead of the
 * area starts anew, one opened while this machine was away too (RISA-5971). An entry that names no request (an older
 * release's, or one the swap made) is taken for the open lead's, and names it from now on.
 */
export function forgetClosed(
  keep: Record<string, { asked?: { id: string }; request?: string }>,
  open: Map<string, string>,
  now: number,
  door: Pick<StepDoor, "settle" | "update">,
) {
  for (const [session, entry] of Object.entries(keep)) {
    if (areaOf(session) === null) continue;
    const lead = open.get(session);
    const { asked } = entry;
    if (isOf(entry, lead)) {
      if (!entry.request)
        door.update((s) => void (s.keepAlive?.[session] && (s.keepAlive[session].request = lead)));
      continue;
    }
    if (asked) door.settle(asked.id, now);
    door.update((s) => void delete s.keepAlive?.[session]);
  }
}

/** KEEP without what is another lead's than the one of LEADS: a dry run, which forgets nothing, decides without it too. */
export function keptOf<E extends { request?: string }>(
  keep: Record<string, E>,
  leads: KeptLead[],
): Record<string, E> {
  const requests = new Map(leads.map(({ lead }) => [lead.session, lead.request]));
  return Object.fromEntries(
    Object.entries(keep).filter(
      ([session, entry]) => !requests.has(session) || isOf(entry, requests.get(session)),
    ),
  );
}

/** Says each session live here under an open lead's name that is no lead: it is left alone, and the lead waits. */
function sayOthers({ g }: StepFacts, leads: AreaLead[], say: Say) {
  for (const { session } of leads) {
    const r = g.records.find((x) => x.name === session);
    if (r?.live && !isLead(r.record))
      say(`area leads: ${session} is live but no lead's session, so the lead waits until it has ended`);
  }
}

/** Null when the leads can't be read: none is opened, and none's mark is cleared. */
export const areaLeadsStep: Step<Earlier, LeadsNow | null> = {
  name: "area leads",
  runs: (mode) => !mode.hubDown,
  fails: "said",
  step(facts, { hub }, say) {
    const { p, g, env, mode, handed } = facts;
    if (!hub && !hubConfigured(env)) return { open: new Set(), kept: [] };
    const { now } = g.facts;
    const project = leadsProject(env);
    let leads: AreaLead[];
    try {
      leads = openLeads(project, { env, log: say, ...(hub ? { hub } : {}) });
    } catch (e) {
      say(`area leads: not read, so none is opened: ${wordsOf(e)}`);
      return null;
    }
    const open = new Set(leads.map((l) => l.session));
    if (!mode.dryRun) {
      const requests = new Map(leads.map((l) => [l.session, l.request]));
      forgetClosed(readState(p.state).keepAlive ?? {}, requests, now, stepDoor(facts));
    }
    if (!leads.length) return { open, kept: [] };
    sayOthers(facts, leads, say);
    const requests = readAllRequests(p.requests);
    const asked = (l: AreaLead) => requests.find((r) => r.id === l.request);
    const here = thisMachine(env);
    const standing = (l: AreaLead, late: boolean) => standingOf(asked(l), { here, late });
    if (!mode.dryRun)
      for (const l of leads.filter((x) => standing(x, true) === "none")) {
        const left = stepDoor(facts).dropLead(asked(l)!);
        say(
          `area leads: ${l.session}'s request came to nothing${left ? `, its row still there: ${left}` : ""}`,
        );
      }
    const kept = leadsKept(leads, {
      up: new Set(g.facts.sessions.filter((s) => s.live).map((s) => s.name)),
      standing,
      liveOnHub: () => handed.sessionsLiveOnHub(project, { env }),
      now,
    });
    return { open, kept };
  },
};
