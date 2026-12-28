// The start as a step of the tick (cut from tick.ts, RISA-5075): the pick's topic or plan gets its worktree, its
// session's record and a background launch, through the start's door (start-door.ts). One that never ran is undone
// and counted; at MAX_REOPENS the pick asks instead.
import { toolCmd } from "../config/config.ts";
import { DEFAULT_PROGRAM } from "../config/names.ts";
import { adapterFor } from "../providers/door.ts";
import {
  MAX_REOPENS,
  URGENT_TOPIC,
  belowWave,
  coordinatorOrdered,
  goText,
  goUnparks,
  loneUrgent,
  standingRun,
} from "../scheduling/door.ts";
import type { Pick as DispatchPick, PickFacts } from "../scheduling/door.ts";
import { unreadSince } from "./step-act.ts";
import { clearFailed, countFailed, countOpened } from "./start-count.ts";
import { jobOf, startDoor } from "./start-door.ts";
import type { Go, Job, Launched, PlacedClaim, StartDoor } from "./start-door.ts";
import { actsOnPick } from "./step-act.ts";
import { openedOf } from "./step-limits.ts";
import type { Opened, StartAccount } from "./step-limits.ts";
import type { Say, Step, StepFacts } from "./step.ts";

type Read = StepFacts["g"]["facts"];
type Account = Pick<StartAccount, "of" | "picked" | "planMoves" | "nameOf">;

/** The go a start spends, and its line; null: it spends none. */
export type Spent = { go: Go; line: string };

/**
 * A start below the wave minimum is its go's one wave (RISA-1658): spent, and logged with who and why. So is the
 * urgent start a go turned from a lone item's hotfix into a wave (RISA-1659), and that of a standing topic parked
 * with nothing runnable (RISA-2630): kept, the go would start it again each time it closes. Pure.
 */
export function goSpent(facts: PickFacts, topic: string): Spent | null {
  const lone = topic === URGENT_TOPIC && !!loneUrgent({ ...facts, waveGo: {} });
  const unparked = goUnparks(facts, topic);
  const go = belowWave(facts, topic) || lone || unparked ? facts.waveGo?.[topic] : undefined;
  if (!go) return null;
  const what = lone
    ? "one urgent item, a wave and not a hotfix"
    : unparked
      ? "parked with nothing runnable, started"
      : "below the wave minimum";
  return { go, line: `  ${topic}: ${what} on ${goText(go)}; the go is spent` };
}

/** What a start the coordinator ordered is told to its mailbox, once until the topic runs (RISA-2257). Pure. */
export function orderFailed(topic: string, how: string, clears: string): string {
  const back = `your go kept (\`${toolCmd.prd} dispatch --wave-go ${topic} --why none\` takes it back)`;
  return [
    `Your order to start ${topic} failed: ${how}.`,
    `Clears: ${clears}, then asks to start it once more or hold ${topic}, ${back}.`,
  ].join("\n");
}

type Order = { ordered: boolean; now: number };

/**
 * Makes the worktree of a start that has none; whether it is there. A failed one counts as a failed launch does
 * (RISA-4460). A command that failed after making the worktree: it goes, forced, holding nothing but this tick's
 * half setup, so no worktree without a managed record holds a slot as one opened by hand; a later tick retries.
 */
function makeTree(job: Job, { ordered, now }: Order, door: StartDoor, say: Say): boolean {
  const { kind, topic, dir } = job;
  const what = `new.sh ${kind} ${topic}`;
  const made = door.make(job);
  if (made.ok) {
    say(`  ${what}: ${made.said}`);
    return true;
  }
  const partial = door.hasTree(dir) ? `; ${door.undo(job, true)}` : "";
  const count = countFailed(job, `${what} ${made.said}`, door);
  say(`  ${what}: ${made.said}${partial}${door.unplace(topic)} (failure ${count} of ${MAX_REOPENS})`);
  if (ordered) {
    const clears = `fix what new.sh says; the dispatcher retries up to ${MAX_REOPENS} times`;
    door.tellOnce(`start:${topic}`, orderFailed(topic, `${what} ${made.said}`, clears), now, say);
  }
  return false;
}

/** Spends its go and remembers a standing start (RISA-1569): closed again with nothing runnable, it is parked. */
function openWave(topic: string, read: Read, spent: Spent | null, door: StartDoor, say: Say) {
  if (spent && door.spendGo(topic)) say(spent.line);
  const run = standingRun(read, topic);
  door.update((s) => {
    s.standing ??= {};
    if (run) s.standing[topic] = run;
    else delete s.standing[topic];
  });
}

/**
 * The session's record before its launch: an earlier headless run's fields go (session.sh's tab path keeps a
 * record's fields, and a headless launch writes its own), so a tab session, the fallback's too, has none.
 */
function recordStart({ session, kind, topic }: Job, on: Opened | null, now: number, door: StartDoor) {
  door.writeRecord(session, {
    kind,
    topic,
    managed: true,
    auto: true,
    removing: undefined,
    headless: undefined,
    sessionId: undefined,
    bgId: undefined,
    configDir: undefined,
    settingsFile: undefined,
    account: on?.account.name,
    accountAt: on ? new Date(now).toISOString() : undefined,
  });
}

/**
 * A failed launch, whatever its program (no record in time, an untrusted folder; RISA-4112), counts as the death
 * check's deaths do (RISA-4035), so no tick makes and removes its worktree again. A start that never ran closed
 * nothing: no parking on it, and its go stays. LEFT: what adopting it found; on `none` alone may the worktree go.
 */
function launchFailed(
  job: Job,
  { why, said, cli }: Launched,
  { left, fresh, spent, ordered, now }: Order & { left: string; fresh: boolean; spent: Spent | null },
  door: StartDoor,
  say: Say,
) {
  const { session, kind, topic } = job;
  const count = countFailed(job, why, door);
  const failed =
    cli === DEFAULT_PROGRAM
      ? `its launch failed (${said})`
      : `its ${adapterFor(cli).label} launch failed (${why})`;
  const next = count >= MAX_REOPENS ? ": not started again until an ask's answer" : "; a later tick retries";
  const gone = left === "none" ? `${fresh ? `; ${door.undo(job, false)}` : ""}${door.unplace(topic)}` : "";
  say(`  ${session}: ${failed}, so nothing started (failure ${count} of ${MAX_REOPENS}${next})${gone}`);
  if (kind === "prd") door.update((s) => void delete s.standing?.[topic]);
  if (spent) door.keepGo(topic, spent.go);
  if (!ordered) return;
  const clears = `fix what the launch says; the dispatcher retries up to ${MAX_REOPENS} times`;
  door.tellOnce(`start:${topic}`, orderFailed(topic, `its launch failed (${why})`, clears), now, say);
}

/** What a start reads: the facts, and the account it opens on. */
export type StartRead = { read: Read; account: Account };

/** Starts JOB through DOOR. */
export function actOnStart(job: Job, { read, account }: StartRead, door: StartDoor, say: Say) {
  const { session, kind, topic, dir } = job;
  const { now } = read;
  // A folder there is the topic's worktree only when git lists it on the kind's branch
  // (RISA-2232); a stray one refuses the start, logged once while the folder stays.
  const there = door.folder(job);
  if (there.state === "refused") {
    if (door.refusedBefore(dir)) return;
    say(`  ${session}: ${there.line}`);
    door.update((s) => void (s.strayFolders = [...(s.strayFolders ?? []), dir]));
    return;
  }
  const fresh = there.state !== "worktree";
  const wave = kind === "prd";
  // A wave asks for its account before anything is made (RISA-1782): with none that has room it is held, with
  // no worktree, no record and no launch. The home's step holds it first where the project has a store.
  // A plan takes the account it always does, and asks only where that one is logged out (RISA-4269) or its
  // model's limit is spent there (RISA-5612).
  const held = wave || account.planMoves(topic) ? account.of(topic, kind) : null;
  if (held && "none" in held) return say(`  ${session}: no account has room (${held.none})`);
  // An earlier session of the topic still live (its worktree gone) is ended first (RISA-1249).
  if (!door.supersede(session, say)) return;
  if (there.state === "stray") say(`  ${session}: ${there.clear()}`);
  // Decided before the go is spent, so a spent one still names the coordinator.
  const ordered = wave && coordinatorOrdered(read, topic);
  if (fresh && !makeTree(job, { ordered, now }, door, say)) return;
  // The account it opens on: every launch of the session, rotations included, takes the record's. None: today's
  // choice.
  const on = openedOf(held);
  const spent = wave ? goSpent(read, topic) : null;
  if (wave) openWave(topic, read, spent, door, say);
  if (on) say(`  ${session}: on account ${on.account.name} (${on.why})`);
  // Read before this start's: a wave handed back (`landerBack`) opens on the usual model.
  const before = door.recordOf(session);
  recordStart(job, on, now, door);
  // A planner on its usual account launches on the one its claim names, whatever a swap since made current
  // (RISA-5612); only its launch does: its record names none after it, so a later swap moves it as ever.
  const carried = !wave && !held ? account.nameOf(topic, kind) : null;
  if (carried) door.writeRecord(session, { account: carried });
  const launchedOn = () => {
    if (carried) door.writeRecord(session, { account: undefined });
  };
  const row = read.rows.find((r) => r.topic === topic);
  const launched = door.launch(job, row, before);
  // It came up: the failed starts before it no longer count, and a plan of a draft row restarted its stopped
  // planner: counted now (rule 6), against the count rule 2's reopens share.
  const up = () => {
    clearFailed(job, read.codexFailed, door);
    if (!wave && row?.state === "draft") countOpened(job, door);
  };
  if (launched.ok) {
    launchedOn();
    up();
    return say(`  ${session}: started headless (${launched.said})`);
  }
  // One cut off at its limit may have started its session first (RISA-4610): never removed under it.
  // An earlier run's process and end go first: the record of a failed launch names no pid.
  door.writeRecord(session, { pid: undefined, started: undefined, ended: undefined, exit: undefined });
  const left = door.adopt(job, say);
  launchedOn();
  if (left === "live") return up();
  launchFailed(job, launched, { left, fresh, spent, ordered, now }, door, say);
}

type Earlier = { choice: DispatchPick; account: Account; placed: PlacedClaim | null };

/** The pick's start or plan. */
export const startStep: Step<Earlier, void> = {
  name: "start",
  runs: actsOnPick,
  fails: "throws",
  step(facts, { choice, account, placed }, say) {
    const { p, g } = facts;
    const job = jobOf(choice.action === "start" ? "prd" : "plan", choice.topic as string, p.loops);
    const door = startDoor(facts, placed);
    const unread = unreadSince(g.facts, choice);
    if (unread) return say(`  ${job.session}: ${unread}, so nothing started${door.unplace(job.topic)}`);
    actOnStart(job, { read: g.facts, account }, door, say);
  },
};
