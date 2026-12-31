// A session outside a lane that nothing brings back (RISA-6101): a hotfix, a researcher, a task or an extra backlog
// session on a program with no service of its own to keep it up (Codex's driver is its only process). Killed, it stays
// down with no end in its record, and no other step looks at it. The coordinator is told once, with the line that goes on
// with its conversation. It isn't reopened here: a turn costs usage, and what killed it isn't known.
//
// Only one that a tick saw up is told of, by its mark in the state: a record from long ago with no end is no news. The
// mark goes once the message went, so one that failed is sent again, under the same id.
import { adapterFor } from "../providers/door.ts";
import { isLead, processIdOf, releaseScript } from "../sessions/door.ts";
import { keptKinds } from "../shared/dispatch-names.ts";
import { launchBin } from "./launch-bin.ts";
import { readState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Say, Step, StepFacts } from "./step.ts";

type Seen = StepFacts["g"]["records"][number];

/** Whether R is a session of this step's: no lane's, not one the keep-alive opens, and its program keeps none up. */
const isSide = ({ name, record, unknown }: Seen, kept: string[]): boolean =>
  (record.kind === "hotfix" || (record.kind === "backlog" && !kept.includes(name) && !isLead(record))) &&
  !unknown &&
  !adapterFor(record).can.hosted;

/** The message on R, down; SESSIONSH: the script that opens a session. */
export function sideDownText({ name, record }: Seen, sessionSh: string): string {
  const { label, id } = adapterFor(record);
  const at = record.dir ? ` from its folder ${record.dir}` : " from its folder";
  return [
    `${name}, a ${label} session in no lane, is down: its process (pid ${record.pid}, up since ${record.started}) went without an end, and nothing brings it back.`,
    `Its conversation is kept. To go on with it, run${at}: \`${sessionSh} ${name} --headless --cli ${id} --resume -- "<what it does next>"\`. Not needed any more: do nothing, this is told once.`,
  ].join("\n");
}

/** Keeps which of RECORDS' side sessions are up, WAS as last kept, and tells of each that went down since. */
export function actOnSides(
  records: Seen[],
  was: Record<string, string>,
  { sessionSh, kept = keptKinds() }: { sessionSh: () => string; kept?: string[] },
  door: Pick<StepDoor, "update" | "mail">,
  say: Say,
) {
  const next: Record<string, string> = {};
  for (const r of records) {
    const { name, record, live, starting, unknown } = r;
    const mark = was[name];
    // Not known now, or on its way up: as it was.
    if (unknown || starting || record.rotating) {
      if (mark) next[name] = mark;
      continue;
    }
    // Asked only of one that is up or was: an old record may name a program this release doesn't know.
    if ((!live && !mark) || !isSide(r, kept)) continue;
    if (live) next[name] = processIdOf(record);
    else if (mark && !record.ended && !record.bye && !record.removing)
      try {
        door.mail(sideDownText(r, sessionSh()), undefined, `side-down-${name}-${mark}`);
        say(`${name}: down with no end, and nothing brings it back: told the coordinator`);
      } catch (e) {
        next[name] = mark;
        say(`${name}: down, and the coordinator wasn't told: next tick again (${(e as Error).message})`);
      }
  }
  if (JSON.stringify(next) === JSON.stringify(was)) return;
  door.update((s) => {
    s.sideUp = next;
    if (!Object.keys(next).length) delete s.sideUp;
  });
}

export const sideDownStep: Step<object> = {
  name: "side sessions",
  runs: ({ dryRun, hubDown }) => !dryRun && !hubDown,
  fails: "said",
  step(facts, _earlier, say) {
    const { p, g, env } = facts;
    const sessionSh = () => releaseScript(launchBin({ main: p.main, env }), "session.sh");
    actOnSides(g.records, readState(p.state).sideUp ?? {}, { sessionSh }, stepDoor(facts), say);
    return false;
  },
};
