// The open leads of areas (RISA-1427), read once a tick for the keep-alive and the resume: a lead is kept open until
// it is closed for good, so its row on the hub (sessions' area-leads.ts) is what makes it a kept session.
//
// A lead whose request isn't confirmed is the start watch's to open again, and so is left out until the watch has
// given it up for late. One down here may be up on another machine: the hub's presence says so, asked for only then.
// Its own row there lasts up to a minute after a crash, which only delays the open.
import { WATCH_LATE_MS, areaOf, isLead, leadsProject, openLeads, readRequests } from "../sessions/door.ts";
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

/**
 * The leads the keep-alive minds, of LEADS. UP: the sessions live here; CONFIRMED: whether a request's session came
 * up; LIVEONHUB: the sessions live anywhere, null when that can't be told, asked at most once.
 */
export function leadsKept(
  leads: AreaLead[],
  {
    up,
    confirmed,
    liveOnHub,
    now,
  }: {
    up: Set<string>;
    confirmed: (id: string) => boolean;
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
    .filter((l) => now - Date.parse(l.openedAt) >= WATCH_LATE_MS || confirmed(l.request))
    .map((lead) => ({ lead, elsewhere: elsewhere(lead.session) }));
}

/** Drops what the keep-alive remembers of each lead not in OPEN: a later lead of the area starts anew. */
export function forgetClosed(
  keep: Record<string, { asked?: { id: string } }>,
  open: Set<string>,
  now: number,
  door: Pick<StepDoor, "settle" | "update">,
) {
  for (const [session, { asked }] of Object.entries(keep)) {
    if (areaOf(session) === null || open.has(session)) continue;
    if (asked) door.settle(asked.id, now);
    door.update((s) => void delete s.keepAlive?.[session]);
  }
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
    if (!mode.dryRun) forgetClosed(readState(p.state).keepAlive ?? {}, open, now, stepDoor(facts));
    if (!leads.length) return { open, kept: [] };
    sayOthers(facts, leads, say);
    const kept = leadsKept(leads, {
      up: new Set(g.facts.sessions.filter((s) => s.live).map((s) => s.name)),
      confirmed: (id) => readRequests(p.requests).some((r) => r.id === id && !!r.confirmedAt),
      liveOnHub: () => handed.sessionsLiveOnHub(project, { env }),
      now,
    });
    return { open, kept };
  },
};
