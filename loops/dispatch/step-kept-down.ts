// A standing session that is down and can't open here (RISA-5515): the keep-alive holds it, on usage, a login or
// sessions turned off, and says so on a dry run only. One report a session once that has lasted, ended by itself
// once the session is open again or another machine keeps it. The report is known by its asker (askerOf), so
// what is open is read from the asks: the mark in the state holds the clock, and that it was told.
import { createAsk, dismissUnanswered, getAsk } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import type { Drain } from "../scheduling/door.ts";
import { hubConfigured, keptKinds, workOffWhy } from "./keep-alive.ts";
import { startHeld } from "./login-check.ts";
import type { Logins } from "./login-check.ts";
import type { FleetDigest } from "./project-load.ts";
import { ROTATING_GRACE_MS } from "../sessions/door.ts";
import { projectName, readState, updateState } from "./state.ts";
import type { Target } from "./step-claims.ts";
import { UNFIT_TELL_MS } from "./step-notice.ts";
import { othersOn } from "./step-place.ts";
import type { Say, Step, StepFacts } from "./step.ts";

type Earlier = {
  drain: Drain;
  logins: Logins | null | undefined;
  /** Why the inbox session isn't kept here, or null. */
  inboxHeld: string | null;
  /** Another machine keeps the project's sessions, or the inbox's, by a lease that was read. */
  away: { project: boolean; inbox: boolean };
  fleet: FleetDigest | null;
  /** The project on its store; null: no store, so no other machine. */
  target: Target | null;
  machine: string;
  /** This machine holds the project's lease; false too where no lease is in use, so none can be moved. */
  leads: boolean;
};

/** The topic of these reports: the standing sessions', not the dispatcher's own. */
export const DOWN_TOPIC = "keep-alive";
/** The asker of KIND's report from MACHINE: what tells it from any other. */
const askerOf = (kind: string, machine: string) => `kept-down:${kind}:${machine}`;

/**
 * How a kept session stands: `over`, open or another machine's to keep; `held`, down and unable to open here, WHY,
 * and what opens it (THEN); `free`, down and free to open; `unsure`, any other: starting, rotating, unread, stopped,
 * waiting on its own question, or whose it is can't be told.
 */
type Stand = { is: "over" | "free" | "unsure" } | { is: "held"; why: string; then: string };

function standOf(kind: string, { p, g, env, mode }: StepFacts, earlier: Earlier): Stand {
  const inbox = kind === "inbox";
  if (inbox ? earlier.away.inbox : earlier.away.project) return { is: "over" };
  const { sessions, now, work } = g.facts;
  const s = sessions.find((x) => x.name === kind);
  if (s?.live && !s.starting) return { is: "over" };
  const rotatingAt = typeof s?.rotatingAt === "string" ? Date.parse(s.rotatingAt) : (s?.rotatingAt ?? NaN);
  const rotating = s?.rotating && !(now - rotatingAt >= ROTATING_GRACE_MS);
  const entry = readState(p.state).keepAlive?.[kind];
  const elsewise = inbox ? earlier.inboxHeld : mode.notLead;
  if (s?.live || s?.unknown || rotating || entry?.asked || entry?.stopped || elsewise || workOffWhy(work))
    return { is: "unsure" };
  if (env.RISA_KEEP_SESSIONS === "off")
    return {
      is: "held",
      why: "RISA_KEEP_SESSIONS is off in the dispatcher's environment",
      then: "It opens once the dispatcher is started again without it.",
    };
  const { drain } = earlier;
  if (drain.state !== "normal")
    return {
      is: "held",
      why: `usage is ${drain.state}: ${drain.why}`,
      then: "It opens by itself once the usage has room again.",
    };
  const login = startHeld(earlier.logins, kind);
  if (!login) return { is: "free" };
  return { is: "held", why: login, then: "It opens by itself once that account is logged in." };
}

/**
 * How another machine takes KIND's session over, or "": nobody else works on the project, no lease is in use, or
 * it is the inbox's, which goes by a lease of its own. Records that can't be read offer none, said.
 */
function moveWords(kind: string, { fleet, target, machine, leads }: Earlier, now: number, say: Say): string {
  if (kind === "inbox" || !leads || !target) return "";
  try {
    const others = othersOn(fleet, target, { machine, now }).map((r) => r.machine);
    if (!others.length) return "";
    return ` Or move the project's lead: \`${toolCmd.prd} lead take ${target.project}\` on ${others.join(" or ")}, which works on it too, opens it there. First end the project's sessions still running on ${machine}, or two of each run.`;
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    say(`kept down: the machines' records couldn't be read (${why}): the report offers no move`);
    return "";
  }
}

type Mark = { since: number; told: boolean; report?: string };

/** A report the tidy expired sooner than this didn't go by its age: filed again, it would go again at the next tick. */
const EXPIRED_BY_AGE_MS = 3_600_000;

/**
 * PREV with what became of its report, none of its asker's open now: one the tidy expired by its age is to be
 * filed again, the session being down still; one the user dismissed, that expired as it was filed, or that is gone, is let go, and stays told.
 */
function afterReport(dir: string, prev: Mark & { report: string }): Mark {
  const { report, ...mark } = prev;
  const ask = getAsk(dir, report);
  if (ask && !ask.doneAt) return prev;
  const lived = ask?.expired ? Date.parse(ask.doneAt ?? "") - Date.parse(ask.askedAt) : 0;
  return lived > EXPIRED_BY_AGE_MS ? { ...mark, told: false } : mark;
}

/** Brings KIND's report and mark to how it stands. Returns whether it filed. */
function tellOne(kind: string, stand: Stand, facts: StepFacts, earlier: Earlier, say: Say): boolean {
  const { p, g, env } = facts;
  const { now } = g.facts;
  const { machine } = earlier;
  const mark = (to: Mark | null) =>
    updateState(p.state, (s) => {
      const { [kind]: _was, ...rest } = s.keptDown ?? {};
      s.keptDown = to ? { ...rest, [kind]: to } : rest;
    });
  const prev = readState(p.state).keptDown?.[kind];
  const session = askerOf(kind, machine);
  const open = g.facts.asks.filter((a) => a.kind === "report" && a.session === session && !a.doneAt);
  const told = prev?.told || open.length > 0;
  if (stand.is === "over") {
    // The mark first: a tick that dies between leaves a report the next one still finds, never a mark that mutes.
    if (prev) mark(null);
    for (const { id } of open) dismissUnanswered(p.asks, id, { now });
  }
  // Not told yet: a later hold has a clock of its own. Told, it stands until the session is seen open.
  if (stand.is === "free" && prev && !told) mark(null);
  if (stand.is !== "held") return false;
  const was: Mark = { since: now, told: false, ...prev };
  if (open[0]) Object.assign(was, { told: true, report: open[0].id });
  const next = was.report && !open.length ? afterReport(p.asks, { ...was, report: was.report }) : was;
  if (next.told || now - next.since < UNFIT_TELL_MS) {
    if (!prev || prev.told !== next.told || prev.report !== next.report) mark(next);
    return false;
  }
  const project = projectName(env) ?? "this project";
  const text = `The ${kind} session of ${project} is down on ${machine} and can't open: ${stand.why}. ${stand.then}${moveWords(kind, earlier, now, say)}`;
  const { id } = createAsk(p.asks, { kind: "report", topic: DOWN_TOPIC, session, text, now });
  mark({ since: next.since, told: true, report: id });
  say(`kept down: reported that the ${kind} session is down and can't open`);
  return true;
}

/** One report a session, each apart from the others' failures; a dry run says who is down, and records nothing. */
export const keptDownStep: Step<Earlier> = {
  name: "kept down",
  runs: (mode) => !mode.hubDown,
  fails: "said",
  step(facts, earlier, say) {
    const { p, env, mode } = facts;
    const kinds = keptKinds(env, { hub: hubConfigured(env) });
    const marked = Object.keys(readState(p.state).keptDown ?? {});
    let filed = false;
    for (const kind of new Set([...kinds, ...marked])) {
      const now = standOf(kind, facts, earlier);
      // One marked and not kept now files nothing, but its report stands: a machine config that can't be read
      // leaves the coordinator out for a tick, still down.
      const stand: Stand = kinds.includes(kind) || now.is === "over" ? now : { is: "unsure" };
      if (mode.dryRun) {
        if (stand.is === "held") say(`kept down: ${kind} is down and can't open: ${stand.why}`);
        continue;
      }
      try {
        filed = tellOne(kind, stand, facts, earlier, say) || filed;
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        say(`kept down: the report on ${kind} wasn't brought up to date (${why}); the next tick tries again`);
      }
    }
    return filed;
  },
};
