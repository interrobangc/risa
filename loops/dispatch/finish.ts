// The finish of a landed topic whose orchestrator stopped short (RISA-811): its
// sessions ended, its worktree and slot removed, its row done, with one report.
// Pure here: the facts are finish-facts.ts's, the act and the reported keys finish-act.ts's;
// the tick's step (step-finish.ts) and `prd finish` (landing/finish.ts) take all three.
//
//   - finishDecision(facts): what to do with one topic:
//       running  not landed, a standing topic (it never finishes), or landed with
//                work left (RISA-1248): a slice its plan still has to run
//                (landed-slices.ts planLeft) or an item not landed (itemsLeftOf), as
//                commands/rm.sh's done check reads them; the why names it, and the
//                dispatcher reopens the topic rather than finishing it. With no
//                slice left, an in-progress item isn't left (RISA-1293): rm's
//                close-out sweep lands it; an inbox one still is. Nor is a blocked
//                one (RISA-1268) or a triaged one (RISA-4392, as rm and the pick's
//                landed guard read them): the topic closes (finish removes its
//                worktree) but isn't marked done, and the why names them
//       clean    landed, and nothing is left: no worktree, no slot, its row done
//       wait     a recorded session is busy (a running call in any of its
//                heartbeat records, or an event in the last idle minutes), or a
//                landing journal names its branch, or the registry or the
//                topic's items can't be read; or, with no report reason, a live
//                claude's folder can't be read, so it may work in the worktree
//                (RISA-4588); or its row is on hold, which keeps its worktree and
//                stack as they are until the hold is lifted (RISA-6159)
//       report   kept, nothing ended: a code tail, a dirty worktree, slice
//                worktrees left, a live claude in the worktree no record names,
//                a live recorded session with no heartbeat record, or no worktree
//                left with a slot or a row not done (the line that clears it);
//                null instead when its key (reportKey: topic, reasons, tip) is
//                in facts.reported, so a kept tip is reported once
//       act      { end: [the recorded live sessions], judged: [each as
//                <session>:<process>:<pid>, for rm to end that process alone],
//                rm: true }: only once every report reason is ruled out
//   - finishPick(candidates, { paused, draining, reported }): the dispatcher's one
//     topic this tick (step-finish.ts): the first in row order whose
//     decision is act, or a report not yet filed; passing over a standing one, one
//     that waits, a report already filed (a null decision, or its key in
//     reported), and an act that failed at this tip (failedKey in reported).
//     None while paused or draining.
//   - idleOf(heartbeats, now, idleMs): the idle reading finishDecision waits on, shared
//     with land-idle.ts: the running call in any record, else the minutes since the
//     last event; idle when no call runs and that event is at least the window old.
import { branchKinds, toolCmd } from "../config/config.ts";
import { doneFlags, workItemsLeft } from "../landing/door.ts";
import { planFile } from "../planning/door.ts";

/** A recorded session is idle once its last heartbeat event is this many minutes old. */
export const IDLE_MIN = 10;
/** A session restarted or opened anew this long ago and not heard from since is told of, no longer waited for (RISA-5991). */
const UNHEARD_MS = 3 * 3_600_000;

export type Heartbeat = {
  running?: Record<string, { tool?: string; at?: string }>;
  firstAt?: string | null;
  lastStart?: string | null;
  lastEnd?: string | null;
  stoppedAt?: string | null;
  /** the start of its current turn, and its last typed prompt: a turn with no call yet */
  busyAt?: string | null;
  promptAt?: string | null;
  agent?: string | null;
};
export type FinishFacts = {
  topic: string;
  /** in landedTopics or landedWithCode */
  landed: boolean;
  /** the landing merge */
  sha?: string | null;
  /** landed.ts's tail kind */
  tail?: string | null;
  tailCommits?: number;
  branch?: string | null;
  /** the branch's tip */
  tip?: string | null;
  /** unread: git can't say whether it holds uncommitted work */
  worktree?: { name: string; dir: string; dirty: boolean; unread?: boolean } | null;
  /** the slot its worktree's name holds */
  slot?: string | null;
  sliceWorktrees?: string[];
  /** null: no row */
  row?: { topic: string; flags: string[] } | null;
  /** why the registry couldn't be read */
  registryError?: string;
  /** the plan's path in the repo, as messages name it */
  planPath?: string;
  /** the plan's slices still to run (planLeft; null: no slice table to read); left out: none */
  slicesLeft?: string[] | null;
  /** the topic's items not landed (null: unreadable); left out: none */
  itemsLeft?: string[] | null;
  /** those of them in-progress, which rm's close-out sweep lands once no slice is left (RISA-1293); left out: none */
  itemsInProgress?: string[];
  /** those of them blocked (RISA-1268): with no slice left, not work left, but the topic isn't marked done; left out: none */
  itemsBlocked?: string[];
  /** those of them triaged (RISA-4392): follow-ups awaiting rehome, read as the blocked ones are; left out: none */
  itemsTriaged?: string[];
  /** the recorded live ones; runs: the process each is and when it was opened, `<process>:<pid>:<ms>`; unheard: when it was restarted or opened anew (ms), with nothing heard from it since */
  sessions?: { name: string; pid: number; runs: string; unheard?: number; heartbeats: Heartbeat[] }[];
  /** live claude pids in the worktree no record names */
  unrecorded?: number[];
  /** live claude pids no record of the topic names, whose folder couldn't be read: they may work in the worktree */
  unread?: number[];
  journal?: { branch: string; step?: string } | null;
  /** the journal is on the hub and the hub couldn't be asked: journal stays null, and finish waits */
  journalError?: string;
  now?: number;
  idleMin?: number;
  /** the report keys already filed */
  reported?: string[];
};

export type Reason = { reason: string; why: string; line?: string };
export type FinishWait = { kind: "wait"; topic: string; why: string; waits: string[] };
export type FinishDecision =
  | { kind: "running" | "clean"; topic: string; why: string }
  | FinishWait
  | { kind: "report"; topic: string; why: string; reasons: Reason[]; key: string }
  | { kind: "act"; topic: string; why: string; end: string[]; judged: string[]; rm: true };

/** The key a report is filed under: once per topic, reasons and tip. */
export const reportKey = (topic: string, reasons: string[], tip: string | null | undefined) =>
  `${topic}\t${reasons.join("+")}\t${tip || "-"}`;

/** The key a failed act is filed under, so the dispatcher tries it once per tip. */
export const failedKey = (topic: string, tip: string | null | undefined) => reportKey(topic, ["failed"], tip);

/** CANDIDATES in row order. */
export function finishPick<
  C extends { topic: string; standing?: boolean; tip?: string | null; decision: FinishDecision | null },
>(
  candidates: C[],
  {
    paused = false,
    draining = false,
    reported = [],
  }: { paused?: boolean; draining?: boolean; reported?: string[] } = {},
): C | null {
  if (paused || draining) return null;
  for (const c of candidates) {
    const d = c.decision;
    if (c.standing || !d) continue;
    if (d.kind === "act" && !reported.includes(failedKey(c.topic, c.tip))) return c;
    if (d.kind === "report" && !reported.includes(d.key)) return c;
  }
  return null;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The newest event in a session's heartbeat records, in ms (0: none). */
export const lastEvent = (hb: Heartbeat[]) =>
  Math.max(
    0,
    ...hb.flatMap((r) =>
      [r.firstAt, r.lastStart, r.lastEnd, r.stoppedAt, r.busyAt, r.promptAt].map(
        (t) => Date.parse(t ?? "") || 0,
      ),
    ),
  );

/**
 * The idle reading of one session's heartbeat records (finishDecision's, and land-idle.ts's):
 * the running call in any of them, else how long since the last event. Idle: no call running
 * and the last event at least IDLE_MS old.
 */
export function idleOf(
  hb: Heartbeat[],
  now: number,
  idleMs: number,
): { call: { tool?: string; at?: string } | null; ago: number; minutes: number; idle: boolean } {
  const call = hb.flatMap((r) => Object.values(r.running ?? {}))[0] ?? null;
  const ago = now - lastEvent(hb);
  return { call, ago, minutes: Math.max(0, Math.floor(ago / 60_000)), idle: !call && ago >= idleMs };
}

/** What the topic can't be judged past: a standing one, one not landed, or a fact that can't be read; else null. */
function notJudged(facts: FinishFacts, branch: string): FinishDecision | null {
  const { topic } = facts;
  const wait = (why: string, waits: string): FinishDecision => ({ kind: "wait", topic, why, waits: [waits] });
  if (facts.row?.flags?.includes("standing"))
    return {
      kind: "running",
      topic,
      why: `${topic} is standing: it never finishes (at rest with nothing in hand, its claim is given up by itself)`,
    };
  if (facts.registryError)
    return wait("the PRD registry can't be read", `the PRD registry can't be read (${facts.registryError})`);
  if (facts.journalError)
    return wait(
      "the landing journal can't be read",
      `the landing journal can't be read, so a landing may be under way (${facts.journalError})`,
    );
  if (!facts.landed)
    return { kind: "running", topic, why: `${branch} hasn't landed with nothing left to run` };
  // A hold keeps a topic as it is, its worktree and its stack's data too, until it is lifted (RISA-6159).
  if (facts.row?.flags?.includes("hold")) {
    const why = `${topic} is on hold, so its sessions, worktree and stack are kept: lift the hold, or ${toolCmd.prd} rm ${topic}`;
    return wait(why, why);
  }
  // Merged is not finished (RISA-1248): the plan's slices and the items, as commands/rm.sh's done check reads them.
  if (facts.itemsLeft === null)
    return wait(
      `${topic}'s items can't be read`,
      `${topic}'s items can't be read (${toolCmd.backlog} list --all --prd ${topic})`,
    );
  return null;
}

/** LEFT: the work a landed topic still has. PARKED: its items that close with it, but keep it from done. */
function workOf(facts: FinishFacts): { left: string[]; parked: string[] } {
  const left: string[] = [];
  if (facts.slicesLeft === null)
    left.push(`${facts.planPath ?? planFile({}, facts.topic, "plan")} has no _Status_ slice table to read`);
  else if (facts.slicesLeft?.length) left.push(`slices ${facts.slicesLeft.join(", ")} are still to run`);
  // No slice left: the in-progress items are the close-out sweep's (commands/rm.sh), not work left (RISA-1293).
  // Nor blocked ones (RISA-1268) or triaged ones (RISA-4392): the topic closes, its worktree freed, but
  // isn't marked done. The pick's landed guard (dispatch/landed-now.ts withItemsLanded) reads the same rule: an
  // item left here and not there is a dead lane neither reopened nor finished.
  const items = workItemsLeft(
    facts.itemsLeft ?? [],
    facts.itemsInProgress,
    facts.slicesLeft,
    facts.itemsBlocked,
    facts.itemsTriaged,
  );
  if (items.length) left.push(`${items.join(", ")} aren't landed yet`);
  const parkedAs = (word: string, ids: string[] = []) => {
    const of = facts.slicesLeft?.length === 0 ? (facts.itemsLeft ?? []).filter((id) => ids.includes(id)) : [];
    return of.length ? [`${of.join(", ")} ${word}`] : [];
  };
  return {
    left,
    parked: [...parkedAs("blocked", facts.itemsBlocked), ...parkedAs("triaged", facts.itemsTriaged)],
  };
}

/** What a finish waits for: a landing under way, a session at work. */
function waitsOf(facts: FinishFacts): string[] {
  const now = facts.now ?? Date.now();
  const idleMs = (facts.idleMin ?? IDLE_MIN) * 60_000;
  const waits: string[] = [];
  if (facts.journal)
    waits.push(
      `a landing of ${facts.journal.branch} is in flight (its journal is at ${facts.journal.step ?? "?"}; if it was cut off: ${toolCmd.prd} land --resume ${facts.journal.branch})`,
    );
  for (const s of facts.sessions ?? []) {
    const hb = s.heartbeats ?? [];
    if (!hb.length && s.unheard !== undefined && now - s.unheard < UNHEARD_MS)
      waits.push(`${s.name} was restarted (pid ${s.pid}) and hasn't been heard from since`);
    if (!hb.length) continue; // else a report reason (keptBy)
    const { call, idle, minutes } = idleOf(hb, now, idleMs);
    if (call) waits.push(`${s.name} is running a call (${call.tool ?? "a tool"})`);
    else if (!idle) waits.push(`${s.name}'s last event was ${minutes} min ago`);
  }
  return waits;
}

/** Why a topic with its worktree WT is kept. */
function keptBy(facts: FinishFacts, wt: NonNullable<FinishFacts["worktree"]>): Reason[] {
  const reasons: Reason[] = [];
  if (wt.dirty)
    reasons.push({
      reason: "dirty",
      why: `its worktree ${wt.name} has uncommitted changes`,
      line: `commit or drop them in ${wt.dir}`,
    });
  if (wt.unread)
    reasons.push({
      reason: "unread",
      why: `git can't read its worktree ${wt.name}, so whether it has uncommitted changes is unknown`,
      line: `git -C ${wt.dir} status`,
    });
  const slices = facts.sliceWorktrees ?? [];
  if (slices.length)
    reasons.push({
      reason: "slices",
      why: `slice worktrees ${slices.join(", ")} are left`,
      line: slices.map((n) => `${toolCmd.prd} rm ${n}`).join("; "),
    });
  const unrecorded = facts.unrecorded ?? [];
  if (unrecorded.length)
    reasons.push({
      reason: "unrecorded",
      why: `a claude no session record names works in ${wt.name} (pid ${unrecorded.join(", ")})`,
      line: "ask it, then close it",
    });
  for (const s of (facts.sessions ?? []).filter((s) => !(s.heartbeats ?? []).length))
    reasons.push({
      reason: "no-heartbeat",
      why:
        s.unheard === undefined
          ? `${s.name} (pid ${s.pid}) is live with no heartbeat record, so whether it is idle is unknown`
          : `${s.name} (pid ${s.pid}) was restarted or opened anew over ${UNHEARD_MS / 3_600_000} hours ago and hasn't been heard from since, so whether it is idle is unknown`,
      line: `ask it, then ${toolCmd.prd} end ${s.name}`,
    });
  return reasons;
}

/** What is left of a topic with no worktree: its slot, its row not done. PARKED: whether an item keeps the row so. */
function leftOver(facts: FinishFacts, parked: boolean): Reason[] {
  const { topic } = facts;
  const reasons: Reason[] = [];
  if (facts.slot)
    reasons.push({
      reason: "slot",
      why: `its slot ${facts.slot} is left with no worktree`,
      line: `${toolCmd.prd} tidy --yes`,
    });
  // A blocked or triaged item keeps the row from done (RISA-1268): no line offers to mark it.
  const flags = facts.row && !parked ? doneFlags([facts.row], topic) : null;
  if (flags && "flags" in flags)
    reasons.push({
      reason: "row",
      why: `its registry row isn't done`,
      line: `${toolCmd.backlog} prd set ${topic} flags=${flags.flags.join(",")}`,
    });
  return reasons;
}

/** null: a report already filed for this key. */
export function finishDecision(facts: FinishFacts): FinishDecision | null {
  const { topic } = facts;
  const branch = facts.branch ?? branchKinds().branch("prd", topic);
  const early = notJudged(facts, branch);
  if (early) return early;
  const { left, parked } = workOf(facts);
  const notDone = parked.length ? `; ${parked.join("; ")}: not marked done` : "";
  if (left.length)
    return {
      kind: "running",
      topic,
      why: `${branch} has landed, but its work isn't done: ${left.join("; ")}`,
    };
  const waits = waitsOf(facts);
  if (waits.length) return { kind: "wait", topic, why: waits.join("; "), waits };

  const wt = facts.worktree ?? null;
  const reasons = wt ? keptBy(facts, wt) : leftOver(facts, parked.length > 0);
  if (facts.tail === "code")
    reasons.unshift({
      reason: "code",
      why: `${branch} has ${plural(facts.tailCommits ?? 0, "commit")} past its last landing that aren't Markdown only`,
      line: `land it (${toolCmd.prd} land ${branch}) or drop it by hand`,
    });
  if (reasons.length) {
    const names = reasons.map((r) => r.reason);
    const key = reportKey(topic, names, facts.tip);
    if ((facts.reported ?? []).includes(key)) return null;
    return { kind: "report", topic, why: reasons.map((r) => r.why).join("; "), reasons, key };
  }
  if (!wt)
    return {
      kind: "clean",
      topic,
      why: parked.length ? `landed${notDone}` : "landed, and nothing is left",
    };
  // An unread folder is never "not here" (RISA-4588): the next try reads it again.
  if (facts.unread?.length) {
    const why = `the folder of a live claude can't be read (pid ${facts.unread.join(", ")}), so it may work in ${wt.name}`;
    return { kind: "wait", topic, why, waits: [why] };
  }
  const end = (facts.sessions ?? []).map((s) => s.name);
  const judged = (facts.sessions ?? []).map((s) => `${s.name}:${s.runs}`);
  const tail = facts.tail && facts.tail !== "merged" ? ` (a ${facts.tail} tail)` : "";
  const idle = end.length
    ? `${end.join(", ")} ${end.length === 1 ? "is" : "are"} idle`
    : "no session is live";
  return { kind: "act", topic, why: `landed${tail}, and ${idle}${notDone}`, end, judged, rm: true };
}

/** The decision as text lines. */
export function formatDecision(d: FinishDecision | null, topic: string) {
  if (!d) return [`finish ${topic}: reported already (this tip, these reasons): nothing to do`];
  const head = `finish ${topic}: ${d.kind}: ${d.why}`;
  if (d.kind === "report")
    return [head, ...d.reasons.map((r) => `  - ${r.why}${r.line ? ` (${r.line})` : ""}`)];
  if (d.kind === "act")
    return [head, `  end: ${d.end.length ? d.end.join(", ") : "none"}`, `  then: ${toolCmd.prd} rm ${topic}`];
  return [head];
}
