// A standing session that is down and can't open (RISA-5515): the keep-alive says of each how it stands and what
// shuts it out (keep-alive.ts `stands`), and this step keeps one report true to that. It is filed once a session has
// been shut out by one cause for ten minutes, and ended once the session is really open.
//
// Whether an outage was told is read from the reports alone, found by their asker: the kind and the cause, naming no
// machine (askerOf). One dismissed with neither mark, `ended` (this step's) nor `expired` (the tidy's), is the user's
// own dismissal. An outage begins where the last run a tick saw open did: `lastUp` in the session's record, which an
// open that is only tried leaves alone. The state holds the ten-minute clock, and losing it costs ten minutes.
import { KEPT_TOPIC, createAsk, endReport, fromHere, reportsOf } from "../attention/door.ts";
import type { Ask } from "../attention/door.ts";
import { toolCmd } from "../config/config.ts";
import type { Drain } from "../scheduling/door.ts";
import { writeRecord } from "../sessions/door.ts";
import { clock } from "../usage/door.ts";
import type { KeepDecision, ShutCause } from "./keep-alive.ts";
import type { FleetDigest } from "./project-load.ts";
import { projectName, readState, updateState } from "./state.ts";
import type { LeadNow } from "./step-lead.ts";
import { UNFIT_TELL_MS } from "./step-notice.ts";
import { machinesOn } from "./step-place.ts";
import type { Say, Step, StepFacts } from "./step.ts";

type Earlier = {
  decisions: KeepDecision[];
  drain: Drain;
  fleet: FleetDigest | null;
  /** The project on its store; null: none, so no other machine works on it. */
  target: LeadNow["target"];
  machine: string;
  /** This machine holds the project's lease; false too where none is in use, so it can't be moved. */
  leads: boolean;
};
type Shut = NonNullable<KeepDecision["shut"]>;

const CAUSES: ShutCause[] = ["off", "usage", "login"];
/** The asker of the report that KIND is shut out by CAUSE. */
const askerOf = (kind: string, cause: ShutCause) => `kept-down:${kind}:${cause}`;
const askersOf = (kind: string) => CAUSES.map((cause) => askerOf(kind, cause));
const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Clock = { cause: string; since: number };

/** Sets KIND's clock to TO, or drops it; writes only a change. */
function setClock({ p }: StepFacts, kind: string, to: Clock | null) {
  const was = readState(p.state).keptDown?.[kind];
  if (was?.cause === to?.cause && was?.since === to?.since) return;
  updateState(p.state, (s) => {
    const { [kind]: _was, ...rest } = s.keptDown ?? {};
    s.keptDown = to ? { ...rest, [kind]: to } : rest;
  });
}

const recordOf = ({ g }: StepFacts, kind: string) => g.records.find((r) => r.name === kind)?.record;

/** KIND is open: its reports end, and this run is where the next outage begins. */
function whenOpen(facts: StepFacts, kind: string) {
  const { p, g } = facts;
  const { now } = g.facts;
  setClock(facts, kind, null);
  const { pid, started, lastUp } = recordOf(facts, kind) ?? {};
  if (started && lastUp === started) {
    // This run's first tick ended them all: only one filed since, as by another machine, is left.
    const askers = askersOf(kind);
    for (const a of g.facts.asks as Ask[])
      if (a.kind === "report" && !a.doneAt && askers.includes(a.session)) endReport(p.asks, a.id, { now });
    return;
  }
  // The dismissed ones too: the next outage is told. The run is noted last, so a crash between ends them again.
  for (const a of reportsOf(p.asks, askersOf(kind))) if (!a.archived) endReport(p.asks, a.id, { now });
  if (started) writeRecord(p.sessions, kind, { lastUp: started }, { ifPid: pid });
}

/** How another machine takes the project's sessions over, or "": none works on it, or no lease is held here. */
function moveWords({ fleet, target, machine, leads }: Earlier, now: number, say: Say): string {
  if (!leads || !target) return "";
  const { others, unread } = machinesOn(fleet, target, { machine, now });
  if (unread.length)
    say(`kept down: machines' records couldn't be read, so none of them is named: ${unread.join("; ")}`);
  if (!others.length) return "";
  const names = others.map((r) => r.machine).join(" or ");
  return ` Or open it on ${names}, which works on ${target.project} too: first end ${target.project}'s sessions still running on ${machine}, or two of each run, then run \`${toolCmd.prd} lead take ${target.project}\` there.`;
}

/** What opens a session shut out by CAUSE. */
function opensWhen(cause: ShutCause, { drain }: Earlier, now: number): string {
  if (cause === "off") return "It opens once the dispatcher is started again without that variable.";
  if (cause === "login") return "It opens by itself once that account is logged in.";
  const reset = drain.resetsAt === null ? "" : ` (the limit resets ${clock(drain.resetsAt, now)})`;
  return `It opens by itself once the usage has room again${reset}.`;
}

/** Files the report that KIND is shut out by SHUT. */
function fileReport(facts: StepFacts, kind: string, { cause, why }: Shut, earlier: Earlier, say: Say) {
  const { p, g, env } = facts;
  const { now } = g.facts;
  const project = earlier.target?.project ?? projectName(env) ?? "this project";
  const down = `The ${kind} session of ${project} is down on ${earlier.machine} and can't open: ${why}.`;
  const text = `${down} ${opensWhen(cause, earlier, now)}${moveWords(earlier, now, say)}`;
  createAsk(p.asks, { kind: "report", topic: KEPT_TOPIC, session: askerOf(kind, cause), text, now });
  say(`kept down: reported that the ${kind} session is down and can't open: ${why}`);
}

/** KIND is down and shut out: told once its clock has run, unless it was. Returns whether it filed. */
function whenShut(facts: StepFacts, kind: string, shut: Shut, earlier: Earlier, say: Say): boolean {
  const { p, g } = facts;
  const { now } = g.facts;
  const { cause } = shut;
  const { machine } = earlier;
  // NaN with none, and then no time is before it.
  const lastUp = Date.parse(String(recordOf(facts, kind)?.lastUp));
  const prev = readState(p.state).keptDown?.[kind];
  // A clock from before that run was brought back by another write of the state.
  const at = prev?.cause === cause && !(prev.since <= lastUp) ? prev : { cause, since: now };
  setClock(facts, kind, at);
  if (now - at.since < UNFIT_TELL_MS) return false;

  const read = () => reportsOf(p.asks, askersOf(kind));
  const ours = (a: Ask) => a.session === askerOf(kind, cause);
  const mine = (a: Ask) => fromHere(a, machine);
  /** Whether the user dismissed A, one of this cause, in this outage. */
  const dismissed = (a: Ask) =>
    ours(a) &&
    Boolean(a.doneAt) &&
    !a.ended &&
    !a.expired &&
    (mine(a) ? !(Date.parse(a.askedAt) <= lastUp) : !a.archived);
  const openOurs = (a: Ask) => ours(a) && !a.doneAt;

  let reports = read();
  let filed = false;
  let keep: Ask | undefined;
  if (!reports.some(dismissed)) {
    keep = reports.find((a) => openOurs(a) && mine(a));
    if (!keep) {
      const before = new Set(reports.map((a) => a.id));
      fileReport(facts, kind, shut, earlier, say);
      filed = true;
      // Another dispatcher may have filed it at the same moment: both keep the oldest.
      reports = read();
      keep = reports.find((a) => openOurs(a) && !before.has(a.id));
    }
  }
  // Last, so one that couldn't be filed leaves what stood: another cause's, another machine's, a second of this one.
  for (const a of reports) if (!a.doneAt && a.id !== keep?.id) endReport(p.asks, a.id, { now });
  return filed;
}

/** Brings KIND's report to how it stands. Returns whether it filed. */
function keepTrue(facts: StepFacts, { kind, stands, shut }: KeepDecision, earlier: Earlier, say: Say) {
  if (stands === "open") whenOpen(facts, kind);
  // Down with nothing in its way, or another machine's: no outage runs here, and its report isn't this one's to end.
  if (stands === "free" || stands === "elsewhere") setClock(facts, kind, null);
  return stands === "shut" && shut ? whenShut(facts, kind, shut, earlier, say) : false;
}

/** Paused or not. The inbox session has a report of its own (step-keep-alive.ts). */
export const keptDownStep: Step<Earlier> = {
  name: "kept down",
  runs: (mode) => !mode.hubDown,
  fails: "said",
  step(facts, earlier, say) {
    let filed = false;
    for (const d of earlier.decisions) {
      if (d.kind === "inbox") continue;
      if (facts.mode.dryRun) {
        if (d.shut) say(`kept down: ${d.kind} is down and can't open: ${d.shut.why}`);
        continue;
      }
      try {
        filed = keepTrue(facts, d, earlier, say) || filed;
      } catch (e) {
        say(
          `kept down: ${d.kind}'s report wasn't brought up to date (${wordsOf(e)}); the next tick tries again`,
        );
      }
    }
    return filed;
  },
};
