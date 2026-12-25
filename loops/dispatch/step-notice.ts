// The move's notices as a step of the tick (cut from tick-steps.ts, RISA-5075): a checkout with a hub whose asks
// are still in files, or a moved one holding ask files nobody sends.
import { REPORT_DAYS } from "../attention/door.ts";
import { moveNote } from "../attention/asks-import.ts";
import { toolCmd } from "../config/config.ts";
import { hubOut } from "./loop.ts";
import { readState } from "./state.ts";
import type { DispatchState, pathsOf } from "./state.ts";
import { reportDoor } from "./step-door.ts";
import type { ReportDoor } from "./step-door.ts";
import type { HubCall } from "./step-early.ts";
import type { Say, Step } from "./step.ts";

const DAY_MS = 86_400_000;
/** A checkout that takes no new work is reported once it has been so this long. */
export const UNFIT_TELL_MS = 10 * 60_000;
const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
type Entry = NonNullable<DispatchState["moveNotice"]>;

/** NOTE in words, for the asks of MAIN: its kind, what tells it from another, its line and its report. Pure. */
export function noticeOf(note: NonNullable<ReturnType<typeof moveNote>>, main: string) {
  if (!("strays" in note))
    return {
      kind: "unmoved",
      key: "unmoved",
      line: `asks: still in files; run ${toolCmd.prd} asks --move in this checkout`,
      text: `The asks of ${main} are still in files while a hub is configured: run ${toolCmd.prd} asks --move in that checkout to move them to the hub.`,
    };
  const key = note.strays.join(", ");
  return {
    kind: "strays",
    key,
    line: `asks: ${key} filed as files after the move, unseen; run ${toolCmd.prd} asks --move`,
    text: `The asks folder of ${main} holds ask files filed after its move to the hub, unseen there (${key}): run ${toolCmd.prd} asks --move in that checkout to send them.`,
  };
}

/** Whether PREV, the notice said last, still stands for NOTICE: the same one, its report open or filed lately. */
function stillTold(prev: Entry | null, now: number, door: ReportDoor, say: Say) {
  const filed = prev?.report;
  if (!filed) return false;
  // One report at a time: another only once this one is done and REPORT_DAYS have passed.
  if (now - filed.at < REPORT_DAYS * DAY_MS) return true;
  try {
    return !door.isDone(filed);
  } catch (e) {
    // read again next tick
    say(`tick-steps: reading report ${filed.id} failed: ${wordsOf(e)}`);
    return true;
  }
}

/** The notice NOTE calls for, said and filed. AWAY: another machine leads the project. */
export function tellMove(
  notice: ReturnType<typeof noticeOf>,
  { prev, now, away }: { prev: Entry | null; now: number; away: boolean },
  door: ReportDoor,
  say: Say,
) {
  const { kind, key, line, text } = notice;
  const same = prev?.kind === kind && prev?.key === key ? prev : null;
  if (!same) say(line);
  if (stillTold(same, now, door, say)) return;
  const toHub = kind === "unmoved" && away;
  let report: Entry["report"] | null = null;
  try {
    report = toHub ? door.fileOnHub(text, now) : door.file(text, now);
  } catch (e) {
    // The hub down while filing on it: nothing filed, the next tick tries again.
    if (!(toHub && hubOut(e)))
      say(`asks: couldn't file the report (${wordsOf(e)}); the next tick tries again`);
  }
  door.update((s) => void (s.moveNotice = { ...(same ?? { kind, key }), ...(report ? { report } : {}) }));
}

/**
 * The move's notices (attention/asks-import.ts moveNote): a checkout with a hub whose asks are still in
 * files, or a moved one holding ask files nobody sends (strays). Each condition's line is said
 * once (`moveNotice` in the state: its kind, its key, the report filed) and filed as a report
 * (topic `dispatch`) through the store; one done (expired or dismissed) while the condition
 * holds is filed again, at most once per REPORT_DAYS. On a machine that isn't the lead an unmarked folder's files
 * reach nobody: its report goes to the hub directly (HUB, the store's own by default), once the lead has
 * moved (`asks.state`), under this machine's name; before that, or with the hub down, nothing
 * is filed and the next tick tries again. A dry run prints the line and records nothing. It
 * moves nothing.
 */
export function moveNoticeStep(
  p: ReturnType<typeof pathsOf>,
  {
    dryRun,
    env,
    now,
    away,
    hub,
    out,
  }: {
    dryRun: boolean;
    env: NodeJS.ProcessEnv;
    now: number;
    away: boolean;
    hub: HubCall | null;
    out: Say;
  },
) {
  let note;
  try {
    note = moveNote(p.asks, { env });
  } catch (e) {
    return out(`asks: couldn't read the asks folder (${wordsOf(e)})`);
  }
  const prev = readState(p.state).moveNotice ?? null;
  const door = reportDoor(p, env, hub);
  if (!note) {
    if (prev && !dryRun) door.update((s) => void delete s.moveNotice);
    return;
  }
  const notice = noticeOf(note, p.main);
  if (dryRun) return out(notice.line);
  tellMove(notice, { prev, now, away }, door, out);
}

/** NOTLEAD: another machine leads the project. HUB: a test's. */
export const noticeStep: Step<{ notLead: boolean; hub: HubCall | null }, void> = {
  name: "asks",
  runs: ({ hubDown }) => !hubDown,
  fails: "throws",
  step: ({ p, g, env, mode }, { notLead, hub }, say) =>
    moveNoticeStep(p, { dryRun: mode.dryRun, env, now: g.facts.now, away: notLead, hub, out: say }),
};

/**
 * The checkout gate's notice (fleet-reconciler): WHY this checkout takes no new work (fleet's checkoutFit), or
 * null: it is fit. A refusal that has lasted UNFIT_TELL_MS files one report naming the machine, the project's
 * checkout and the reason; none again while it lasts. A fit checkout clears it, so a later refusal is told
 * anew. The mark is `checkoutNotice` in the state. Returns whether it filed.
 */
export function tellCheckout(
  why: string | null,
  { now, machine, main }: { now: number; machine: string; main: string },
  door: Pick<ReportDoor, "file" | "update">,
  prev: DispatchState["checkoutNotice"] | null | undefined,
  say: Say,
): boolean {
  if (why === null) {
    if (prev) door.update((s) => void delete s.checkoutNotice);
    return false;
  }
  if (!prev) {
    door.update((s) => void (s.checkoutNotice = { since: now, told: false }));
    return false;
  }
  if (prev.told || now - prev.since < UNFIT_TELL_MS) return false;
  const text = `The checkout ${main} on ${machine} takes no new work: ${why}. Nothing is repaired for you: bring it back to a clean trunk level with origin's, and its dispatcher starts topics again. The other machines carry on.`;
  try {
    door.file(text, now);
  } catch (e) {
    say(`checkout: couldn't file the report (${wordsOf(e)}); the next tick tries again`);
    return false;
  }
  door.update((s) => void (s.checkoutNotice = { since: prev.since, told: true }));
  say("checkout: reported that this checkout takes no new work");
  return true;
}
