// A standing session that is down and can't open here (RISA-5515): the keep-alive holds it, on usage, a login or
// sessions turned off, and says so on a dry run only. One report for the session and its cause once that has
// lasted, ended by itself once the session is open again.
import { toolCmd } from "../config/config.ts";
import { DOWN_CAUSES, keptStands } from "./keep-alive.ts";
import type { DownCause } from "./keep-alive.ts";
import { startHeld } from "./login-check.ts";
import type { Logins } from "./login-check.ts";
import type { FleetDigest } from "./project-load.ts";
import { projectName, readState } from "./state.ts";
import type { DispatchState } from "./state.ts";
import type { Target } from "./step-claims.ts";
import { reportDoor } from "./step-door.ts";
import type { HubCall } from "./step-early.ts";
import { readKept } from "./step-keep-alive.ts";
import { tellLasting } from "./step-notice.ts";
import type { Lasting } from "./step-notice.ts";
import { othersOn } from "./step-place.ts";
import type { Say, Step } from "./step.ts";

type Earlier = {
  drain: Parameters<typeof readKept>[1]["drain"];
  logins: Logins | null | undefined;
  inboxHeld: string | null;
  fleet: FleetDigest | null;
  /** The project on its store; null: no store, so no other machine. */
  target: Target | null;
  machine: string;
  /** This machine holds the project's lease; false too where no lease is in use, so none can be taken. */
  leads: boolean;
  hub: HubCall | null;
};

/** Where KIND's mark is in the state, with its CAUSE. */
const markOf =
  (kind: string, cause: string) =>
  (s: DispatchState, mark: Lasting | null): void => {
    const { [kind]: _was, ...rest } = s.keptDown ?? {};
    s.keptDown = mark ? { ...rest, [kind]: { ...mark, cause } } : rest;
  };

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
    say(
      `keep-alive: the machines' records couldn't be read (${e instanceof Error ? e.message : String(e)}): the report offers no move`,
    );
    return "";
  }
}

/** One report per session and cause; a dry run says who is down, and records nothing. */
export const keptDownStep: Step<Earlier> = {
  name: "keep-alive",
  runs: (mode) => !mode.hubDown,
  fails: "said",
  step(facts, earlier, say) {
    const { p, g, env, mode } = facts;
    const { now } = g.facts;
    // The logins are asked apart: they are a cause, not a reason to leave the session to another machine.
    const kept = readKept(facts, { ...earlier, logins: null });
    const stands = keptStands(kept, (kind) => startHeld(earlier.logins, kind));
    const marks = readState(p.state).keptDown ?? {};
    const door = reportDoor(p, env, earlier.hub);
    const project = projectName(env) ?? "this project";
    const textOf = (kind: string, cause: DownCause, why: string) =>
      `The ${kind} session of ${project} is down on ${earlier.machine} and can't open: ${why}. ${DOWN_CAUSES[cause]}${moveWords(kind, earlier, now, say)}`;
    let filed = false;
    const tell = (kind: string, cause: string, text: (() => string) | null) => {
      const words = { by: "keep-alive", told: `the ${kind} session is down and can't open (${cause})` };
      const at = { now, prev: marks[kind] };
      filed = tellLasting(markOf(kind, cause), text, words, at, door, say, door) || filed;
    };
    for (const kind of new Set([...Object.keys(stands), ...Object.keys(marks)])) {
      // One told of and no longer kept is over too.
      const s = stands[kind] ?? { stand: "over" };
      const prev = marks[kind];
      if (mode.dryRun) {
        if (s.stand === "held") say(`keep-alive ${kind}: down and can't open: ${s.why}`);
        continue;
      }
      // Free to open, or its liveness unread: what was told stands until the session is seen open.
      if (s.stand === "down" || s.stand === "unread") continue;
      // Open again, or held by another cause, whose own time starts at the next tick.
      if (s.stand !== "held" || (prev && prev.cause !== s.cause)) tell(kind, prev?.cause ?? "", null);
      else tell(kind, s.cause, () => textOf(kind, s.cause, s.why));
    }
    return filed;
  },
};
