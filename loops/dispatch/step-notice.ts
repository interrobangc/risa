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
/** A checkout that takes no new work, or a lead nobody can tell here, is reported once it has been so this long. */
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
 * Since when a fault has lasted, and whether it was reported. For one whose end ends its report: the text it is
 * filed with, which finds it again (an id can name another ask once the asks moved to the hub), and whether the
 * fault is OVER and its report still to be ended.
 */
export type Lasting = { since: number; told: boolean; text?: string; over?: boolean };

/** Where a fault's mark is in the state: put there, or taken out (null). */
type PutMark = (s: DispatchState, mark: Lasting | null) => void;
const markAt =
  (name: "checkoutNotice" | "leadNotice"): PutMark =>
  (s, mark) => {
    if (mark) s[name] = mark;
    else delete s[name];
  };

/** What ends a report, and finds one that was filed though its mark says not. */
type Ending = Pick<ReportDoor, "isDone" | "settle" | "filed">;

/** Ends PREV's report, its fault over, unless the user did. False, said: it couldn't, and is tried again. */
function endReport(prev: Lasting, now: number, door: Ending, say: Say) {
  try {
    const id = prev.text ? door.filed(prev.text, prev.since) : null;
    if (id && !door.isDone({ id, at: now })) door.settle(id, now);
    return true;
  } catch (e) {
    say(`a report whose fault is over couldn't be ended (${wordsOf(e)}); the next tick tries again`);
    return false;
  }
}

/**
 * One report of a fault that lasts: TEXT (null: no fault now) is filed once it has been so for UNFIT_TELL_MS, and
 * not again while it lasts; without it the mark PUT keeps in the state is cleared, so a later one is told anew.
 * PREV is the mark as it stands. With ENDING the report ends with the fault, and is filed once whatever fails: its
 * text goes in the mark first, and a tick that finds it there looks for the report before it files. Returns
 * whether it filed.
 */
export function tellLasting(
  put: PutMark,
  text: (() => string) | null,
  { by, told }: { by: string; told: string },
  { now, prev }: { now: number; prev: Lasting | null | undefined },
  door: Pick<ReportDoor, "file" | "update">,
  say: Say,
  ending: Ending | null = null,
): boolean {
  // A fault back before its last report was ended is a new one: that report first.
  if (text === null || prev?.over) {
    if (prev && ending && !endReport(prev, now, ending, say)) {
      if (!prev.over) door.update((s) => put(s, { ...prev, over: true }));
      return false;
    }
    if (prev) door.update((s) => put(s, null));
    return false;
  }
  if (!prev) {
    door.update((s) => put(s, { since: now, told: false }));
    return false;
  }
  const { since } = prev;
  if (prev.told || now - since < UNFIT_TELL_MS) return false;
  const words = prev.text ?? text();
  if (ending && !prev.text) door.update((s) => put(s, { since, told: false, text: words }));
  try {
    if (!(ending && prev.text && ending.filed(words, since))) door.file(words, now);
  } catch (e) {
    say(`${by}: couldn't file the report (${wordsOf(e)}); the next tick tries again`);
    return false;
  }
  door.update((s) => put(s, { since, told: true, ...(ending ? { text: words } : {}) }));
  say(`${by}: reported that ${told}`);
  return true;
}

/**
 * The checkout gate's notice (fleet-reconciler): WHY this checkout takes no new work (fleet's checkoutFit), or
 * null: it is fit. Its report names the machine, the project's checkout and the reason. Returns whether it filed.
 */
export function tellCheckout(
  why: string | null,
  { now, machine, main }: { now: number; machine: string; main: string },
  door: Pick<ReportDoor, "file" | "update">,
  prev: Lasting | null | undefined,
  say: Say,
): boolean {
  const text =
    why === null
      ? null
      : () =>
          `The checkout ${main} on ${machine} takes no new work: ${why}. Nothing is repaired for you: bring it back to a clean trunk level with origin's, and its dispatcher starts topics again. The other machines carry on.`;
  const words = { by: "checkout", told: "this checkout takes no new work" };
  return tellLasting(markAt("checkoutNotice"), text, words, { now, prev }, door, say);
}

/**
 * The lead's notice (RISA-5512): ANSWER unknown because the inbox store's marker can't be read here, which lasts
 * until someone mends it; null: that isn't so (a hub that can't say has its own notice). Its report names the
 * machine, the reason, the mend and what stops here meanwhile. Returns whether it filed.
 */
export function tellLead(
  answer: { unknown: string; mend: string } | null,
  { now, machine, project }: { now: number; machine: string; project: string },
  door: Pick<ReportDoor, "file" | "update">,
  prev: Lasting | null | undefined,
  say: Say,
): boolean {
  const text =
    answer &&
    (() =>
      `${machine} can't tell which machine leads ${project}: ${answer.unknown}. To mend it, ${answer.mend}. Until then ${machine} reopens none of ${project}'s standing sessions that end, does no release chore, takes no mail that names no session, and starts no hotfix that takes no claim.`);
  const words = { by: "lead", told: `${project}'s lead can't be told here` };
  return tellLasting(markAt("leadNotice"), text, words, { now, prev }, door, say);
}
