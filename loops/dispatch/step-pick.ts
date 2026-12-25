// The pick as steps of the tick (RISA-5075): the choice (scheduling's nextPick), a hold's words, and the lines that
// say it, which the resume's and the home's follow. What the home or the placing makes of it is step-place.ts's.
import { heldText } from "../../backlog/door.ts";
import { formatPick, nextPick } from "../scheduling/door.ts";
import type { Pick as DispatchPick } from "../scheduling/door.ts";
import { noRowLines } from "./facts.ts";
import type { FleetDigest } from "./project-load.ts";
import type { ResumeAct } from "./resume-decision.ts";
import type { PickFacts } from "./step-claims.ts";
import type { limitsOf } from "./step-limits.ts";
import type { Resumed } from "./step-resume.ts";
import type { Step, StepFacts } from "./step.ts";

/**
 * What the tick does next. PICKREASONS: the pick's own reasons, before a resume or the home gate rewrites them;
 * LANECARE: it is a claimed lane's reopen, ask or resume, which another machine's home doesn't hold, and which
 * placement waits on.
 */
export type Next = ReturnType<typeof nextPick>;
type Open = Extract<ResumeAct, { type: "open" }>;

/** With the hub down the resume's open is the tick's one action; another machine's home passes only a claimed lane's. Pure. */
export function outagePick(open: Open | null, lanes: string[], homeBlocked: string | null): Next {
  const ours = (t: string) => open?.session === `prd-${t}` || open?.session === `plan-${t}`;
  const laneCare = open !== null && Boolean(homeBlocked) && lanes.some(ours);
  const choice: DispatchPick =
    open && (!homeBlocked || laneCare)
      ? { action: "resume", session: open.session, worktree: open.worktree, why: open.why, reasons: [] }
      : { action: "none", why: "the hub is out", reasons: [] };
  return { choice, pickReasons: [], laneCare, behindLoad: null, behindLock: null };
}

/** READ: the pick's facts, by the ranks, the budget and the claims. LANES: the topics this machine claims. */
export const nextStep: Step<
  { read: PickFacts; resume: Resumed; lanes: string[]; away: FleetDigest["awayFacts"] },
  Next
> = {
  name: "pick",
  runs: () => true,
  fails: "throws",
  step({ mode }, { read, resume, lanes, away }) {
    const { homeBlocked } = mode;
    const open = resume.decision.acts.find((a) => a.type === "open") ?? null;
    return mode.hubDown
      ? outagePick(open, lanes, homeBlocked)
      : nextPick(read, { resume: open, lanes, homeBlocked, away });
  },
};

type Held = { topic: string; held?: { date: string; why: string } };

/** CHOICE with a hold's date and reason beside it (the list rows carry them; a bare hold stays as it was). Pure. */
export function withHolds(choice: DispatchPick, rows: Held[]): DispatchPick {
  const held = new Map(rows.filter((r) => r.held).map((r) => [r.topic, r]));
  return {
    ...choice,
    reasons: choice.reasons.map((r) => {
      const row = r.topic ? held.get(r.topic) : undefined;
      if (!row || !r.why.startsWith("on hold")) return r;
      const why = `on hold since ${heldText(row)}${r.why.slice("on hold".length)}`;
      return { ...r, why, held: row.held };
    }),
  };
}

/** A dry run's alone. */
export const holdWordsStep: Step<{ choice: DispatchPick; read: PickFacts }, DispatchPick> = {
  name: "pick",
  runs: ({ dryRun, hubDown }) => dryRun && !hubDown,
  fails: "throws",
  step: (_facts, { choice, read }) => withHolds(choice, read.rows),
};

/** The tick's result as fields (`dispatch --json`): the pick and the facts that shaped it. Pure. */
export function summaryOf(
  { facts, gate }: Pick<StepFacts["g"], "facts" | "gate">,
  {
    choice,
    read,
    auto,
  }: { choice: DispatchPick; read: PickFacts } & Pick<ReturnType<typeof limitsOf>, "auto">,
) {
  const { action, topic, session, reasons } = choice;
  return {
    pick: { action, topic, session, reasons },
    caps: { prds: read.caps?.prds, fixesMin: read.caps?.fixesMin },
    busy: gate.busy ? { load: gate.load ?? null, threshold: gate.threshold } : null,
    work: facts.work ?? null,
    drain: facts.drain?.state ?? "normal",
    swap: auto?.decision ? { to: auto.decision.swap.name, from: auto.auto.current.name } : null,
  };
}

/**
 * The pick's words. A dry run names each triaged item whose topic has no row: nothing picks it up (RISA-1291),
 * from the gather's own backlog read (RISA-3725). With the hub down only a resume is said.
 */
export const pickWordsStep: Step<Parameters<typeof summaryOf>[1], ReturnType<typeof summaryOf> | null> = {
  name: "pick",
  runs: () => true,
  fails: "throws",
  step({ g, mode }, earlier, say) {
    const { choice } = earlier;
    if (mode.hubDown) {
      if (choice.action === "resume") formatPick(choice).forEach(say);
      return null;
    }
    const { load, threshold, busy } = g.gate;
    const [head, ...reasons] = formatPick(choice);
    say(head);
    if (busy) say(`  (the 5-minute load ${Math.round((load ?? 0) * 10) / 10} is over ${threshold})`);
    reasons.forEach(say);
    if (mode.dryRun && g.items) noRowLines(g.items, g.facts.rows).forEach(say);
    return summaryOf(g, earlier);
  },
};

/** The last line of a dry run. */
export const dryWordsStep: Step<object, void> = {
  name: "dry run",
  runs: ({ dryRun }) => dryRun,
  fails: "throws",
  step: (_facts, _earlier, say) => say("(dry run: nothing written, nothing opened)"),
};
