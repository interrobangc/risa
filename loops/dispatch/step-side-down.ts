// A session outside a lane that nothing brings back (RISA-6101): a hotfix, a researcher, a task or an extra backlog
// session. Gone without an end, it stays down with none in its record, and no other step looks at it. One whose
// program has a service of its own (Claude's background sessions) is told of only once it has been down for a while, as
// the service may bring it back, under another process (RISA-6327). The coordinator is told once, with the line that goes on
// with its conversation. It isn't reopened here: a turn costs usage, and what killed it isn't known.
//
// Only one that a tick saw up is told of, by its mark in the state: a record from long ago with no end is no news. The
// message is kept as the death is seen and goes under one id till it is sent, so one that failed, or that came with the
// hub down, is told later, whatever became of the session.
import { adapterFor } from "../providers/door.ts";
import {
  isHeadless,
  isLead,
  processIdOf,
  recordNames,
  releaseScript,
  rotatingNow,
} from "../sessions/door.ts";
import { keptKinds } from "../shared/dispatch-names.ts";
import { sh } from "../shared/shell-word.ts";
import { launchBin } from "./launch-bin.ts";
import { readState } from "./state.ts";
import type { DispatchState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Say, Step, StepFacts } from "./step.ts";

type Seen = StepFacts["g"]["records"][number];

/** How long one that its program's service may bring back is down before it is told of. */
export const SERVICE_BACK_MS = 10 * 60_000;

/** Whether R is a session of this step's: no lane's, not one the keep-alive opens, and none in a tab of a program with a service, whose own wrapper notes its end. */
const isSide = ({ name, record, unknown }: Seen, kept: string[]): boolean =>
  (record.kind === "hotfix" || (record.kind === "backlog" && !kept.includes(name) && !isLead(record))) &&
  !unknown &&
  (isHeadless(record) || !adapterFor(record).can.hosted);

/** The message on R, down; SESSIONSH: the script that opens a session. */
export function sideDownText({ name, record }: Seen, sessionSh: string): string {
  const { label, id, can } = adapterFor(record);
  // Its record takes both anew from the line.
  const flags = `${can.hosted ? "" : ` --cli ${id}`}${record.managed ? " --managed" : ""}${record.auto ? " --auto" : ""}`;
  const at = record.dir ? ` from its folder ${record.dir}` : " from its folder";
  return [
    `${name}, a ${label} session in no lane, went down: its process (pid ${record.pid}, up since ${record.started}) was gone without an end, and nothing brings it back.`,
    `Its conversation is kept. If it is still down and you want it on, run${at}: \`${sh(sessionSh)} ${name} --headless${flags} --resume -- "<what it does next>"\`. Not needed any more: do nothing, this is told once.`,
  ].join("\n");
}

/** What the step knows beside the records it read. */
type Around = {
  sessionSh: () => string;
  kept?: string[];
  /** The names with a record's file, one that couldn't be read too. */
  named: Set<string>;
  /** Whether a session is being rotated: a mark left from one long ago says nothing. */
  rotating: (r: Seen) => boolean;
  /** Whether nothing can be told now: the hub is down. */
  mute?: boolean;
  now: number;
};

/**
 * Keeps which of RECORDS' side sessions are up, WAS as last kept, and tells of each that went down since. The message
 * is kept as the death is seen, till it is sent: the session may be up again by then, under another process.
 */
export function actOnSides(
  records: Seen[],
  was: Pick<DispatchState, "sideUp" | "sideGone" | "sideDown">,
  { sessionSh, kept = keptKinds(), named, rotating, mute = false, now }: Around,
  door: Pick<StepDoor, "update" | "mail">,
  say: Say,
) {
  const { sideUp = {}, sideGone = {}, sideDown = {} } = was;
  const read = new Set(records.map((r) => r.name));
  // One whose record is there and wasn't read is as it was.
  const up = Object.fromEntries(
    Object.entries(sideUp).filter(([name]) => named.has(name) && !read.has(name)),
  );
  const down = { ...sideDown };
  const gone: Record<string, number> = {};
  for (const r of records) {
    const { name, record, live, starting, unknown } = r;
    const mark = sideUp[name];
    // Not known now, or on its way up: as it was.
    if (unknown || starting || rotating(r)) {
      if (mark) up[name] = mark;
      if (mark && sideGone[name]) gone[name] = sideGone[name];
      continue;
    }
    // Asked only of one that is up or was: an old record may name a program this release doesn't know.
    if ((!live && !mark) || !isSide(r, kept)) continue;
    if (live) up[name] = processIdOf(record);
    else if (mark && !record.ended && !record.bye && !record.removing) {
      const since = sideGone[name] ?? now;
      if (adapterFor(record).can.hosted && now - since < SERVICE_BACK_MS) {
        up[name] = mark;
        gone[name] = since;
        continue;
      }
      down[`side-down-${name}-${mark}`] = sideDownText(r, sessionSh());
    }
  }
  const keep = () =>
    door.update((s) => {
      s.sideUp = up;
      s.sideGone = gone;
      s.sideDown = down;
      if (!Object.keys(up).length) delete s.sideUp;
      if (!Object.keys(gone).length) delete s.sideGone;
      if (!Object.keys(down).length) delete s.sideDown;
    });
  if (JSON.stringify([up, gone, down]) !== JSON.stringify([sideUp, sideGone, sideDown])) keep();
  if (mute) return;
  for (const [id, text] of Object.entries(down))
    try {
      door.mail(text, undefined, id);
      delete down[id];
      keep();
      say(`${id}: a session went down with no end, and nothing brings it back: told the coordinator`);
    } catch (e) {
      say(
        `${id}: the coordinator wasn't told of a session that went down: next tick again (${(e as Error).message})`,
      );
    }
}

export const sideDownStep: Step<object> = {
  name: "side sessions",
  runs: ({ dryRun }) => !dryRun,
  fails: "said",
  step(facts, _earlier, say) {
    const { p, g, env, mode } = facts;
    const sessionSh = () => releaseScript(launchBin({ main: p.main, env }), "session.sh");
    const around: Around = {
      sessionSh,
      named: new Set(recordNames(p.sessions)),
      rotating: ({ name, record }) => rotatingNow(p.sessions, name, record),
      mute: mode.hubDown,
      now: g.facts.now,
    };
    actOnSides(g.records, readState(p.state), around, stepDoor(facts), say);
    return false;
  },
};
