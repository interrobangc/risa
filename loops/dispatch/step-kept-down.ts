// The standing sessions that are down and can't open here (RISA-5515): the keep-alive holds them, on usage, a
// login or sessions turned off, and says so on a dry run only. One report per cause once it has lasted, naming
// every session down for it, ended by itself once none is.
import { toolCmd } from "../config/config.ts";
import { keptDown } from "./keep-alive.ts";
import type { DownCause, KeptDown } from "./keep-alive.ts";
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
  hub: HubCall | null;
};

const CAUSES: DownCause[] = ["off", "usage", "login"];
/** When a session held by each cause opens again. */
const OPENS: Record<DownCause, string> = {
  off: "They open once the dispatcher is started again without it.",
  usage: "They open by themselves once the usage has room again.",
  login: "They open by themselves once that account is logged in.",
};

/** Where CAUSE's mark is in the state. */
const markOf =
  (cause: DownCause) =>
  (s: DispatchState, mark: Lasting | null): void => {
    const { [cause]: _was, ...rest } = s.keptDown ?? {};
    s.keptDown = mark ? { ...rest, [cause]: mark } : rest;
  };

/** What the report of DOWN on MACHINE says; OTHERS: the other machines that work on PROJECT. Pure. */
export function downText(
  { cause, kinds, why }: KeptDown,
  { machine, project, others }: { machine: string; project: string; others: string[] },
): string {
  const what = `Down on ${machine} and not opened again: ${kinds.map((k) => `the ${k} session`).join(", ")} of ${project}. Why: ${why}. ${OPENS[cause]} Any other standing session that ends meanwhile stays down too.`;
  // The inbox session goes by a lease of its own, which moves with no project's lead.
  if (!others.length || kinds.every((k) => k === "inbox")) return what;
  return `${what} ${others.join(", ")} works on ${project} too: \`${toolCmd.prd} lead take ${project}\` there moves them, but end the ones still running on ${machine} first, or two of each run.`;
}

/** The other machines that work on the project, by name; none, said, when their records can't be read. */
function othersNamed({ fleet, target, machine }: Earlier, now: number, say: Say): string[] {
  try {
    return othersOn(fleet, target, { machine, now }).map((r) => r.machine);
  } catch (e) {
    say(
      `keep-alive: the machines' records couldn't be read (${e instanceof Error ? e.message : String(e)}): the report names no other machine`,
    );
    return [];
  }
}

/** One report per cause while a kept session is down and can't open; a dry run says who is, and records nothing. */
export const keptDownStep: Step<Earlier> = {
  name: "keep-alive",
  runs: (mode) => !mode.hubDown,
  fails: "said",
  step(facts, earlier, say) {
    const { p, g, env, mode } = facts;
    const { now } = g.facts;
    const { machine } = earlier;
    const project = projectName(env) ?? "this project";
    // The logins are asked apart: they are a cause, not a reason to leave the session to another machine.
    const kept = readKept(facts, { ...earlier, logins: null });
    const { down, unsure } = keptDown(kept, (kind) => startHeld(earlier.logins, kind));
    if (mode.dryRun) {
      for (const d of down) say(`keep-alive: down and can't open: ${d.kinds.join(", ")} (${d.why})`);
      return false;
    }
    const marks = readState(p.state).keptDown ?? {};
    const door = reportDoor(p, env, earlier.hub);
    let filed = false;
    for (const cause of CAUSES) {
      const d = down.find((x) => x.cause === cause);
      // Who is down isn't known whole: what stands is kept until it is.
      if (!d && unsure) continue;
      const others = () => othersNamed(earlier, now, say);
      const text = d ? () => downText(d, { machine, project, others: others() }) : null;
      const words = { by: "keep-alive", told: `sessions are down and can't open (${cause})` };
      filed = tellLasting(markOf(cause), text, words, { now, prev: marks[cause] }, door, say) || filed;
    }
    return filed;
  },
};
