// What the courier (courier.ts) does next, as a pure step over what it sees: which names have mail to be told
// of, which idle sessions to wake and when, which pictures to fetch, and which messages no program here can take.
import { noChatWords } from "./hub-console.ts";
import type { CourierRun, Owner, QueuedRow } from "./hub-console.ts";

/** A live session of this machine, as the areas that know it say. */
export type RunHere = {
  project: string;
  /** Its records' folder, which with its name and launch names its run. */
  folder: string;
  name: string;
  launch: string;
  /** What a person calls its program, and whether that program's sessions can take phone chat. */
  program: string;
  chat: boolean;
  conversation: string | null;
  /** Whose the conversation is on the hub: null: not asked yet. */
  owner: null | "ours" | Owner;
  /** Where its process listens for a wake. */
  socket: string | null;
  /** When the turn it is in began; null: it is idle. */
  turnAt: number | null;
  /** Whether a question is open in it. */
  asking: boolean;
  /** Why it may take no mail now; null: it may. */
  closed: string | null;
};
/** A run, and whether this machine may take for its name: no other machine's claim holds its topic. */
export type SeenRun = RunHere & { mayTake: boolean };

const SECOND = 1000;
/** How long after a wake the next comes, by how many went before; then WAKE_LATER. */
const WAKE_GAPS = [5 * SECOND, 15 * SECOND, 60 * SECOND];
const WAKE_LATER = 5 * 60 * SECOND;
/** A session in a turn is woken only after this long: a turn that was cut off never says so. */
const BUSY_MS = 60 * SECOND;

/** Of each run with mail waiting: since when, how many wakes went, and the last one's time. */
export type Waiting = Record<string, { since: number; wakes: number; at: number }>;

export type Step = {
  waiting: Waiting;
  /** For each run, whether its name's flag is up: mail waits, and it may take. */
  flags: { run: SeenRun; up: boolean }[];
  wakes: SeenRun[];
  refuse: { id: string; reason: string }[];
  /** The messages with pictures that a session here may take. */
  pictured: QueuedRow[];
};

const keyOf = (r: RunHere) => `${r.folder}\n${r.name}\n${r.launch}`;

/** Whether RUN may be given mail now. */
const open = (run: SeenRun) =>
  run.chat && run.mayTake && run.closed === null && (run.owner === null || run.owner === "ours");

/** Whether RUN, with mail waiting as W says, is woken NOW. */
function wakeDue(run: SeenRun, w: { since: number; wakes: number; at: number }, now: number): boolean {
  if (!run.socket || !run.conversation || run.asking) return false;
  const gap = w.wakes ? (WAKE_GAPS[w.wakes - 1] ?? WAKE_LATER) : 0;
  const from = w.wakes ? w.at : w.since;
  return now - from >= (run.turnAt === null ? gap : Math.max(gap, BUSY_MS));
}

/**
 * The next step from BEFORE, the last one's `waiting`: RUNS live here now, QUEUED, what waits for their projects, and
 * READY, the messages whose pictures are here or lost. The hub gives out messages in their order, up to one that isn't
 * ready, so a session is told only once its oldest can be given.
 */
export function courierPass(
  before: Waiting,
  { now, runs, queued, ready = [] }: { now: number; runs: SeenRun[]; queued: QueuedRow[]; ready?: string[] },
): Step {
  const waiting: Waiting = {};
  const flags: Step["flags"] = [];
  const wakes: SeenRun[] = [];
  const refuse: Step["refuse"] = [];
  const pictured: QueuedRow[] = [];
  for (const run of runs) {
    const rows = queued.filter((q) => q.project === run.project && q.to === run.name);
    if (!run.chat) {
      if (run.mayTake) refuse.push(...rows.map((q) => ({ id: q.id, reason: noChatWords(run.program) })));
      continue;
    }
    const may = open(run);
    if (may) pictured.push(...rows.filter((q) => q.pictures.length));
    const [oldest] = rows;
    const up = may && !!oldest && (!oldest.pictures.length || ready.includes(oldest.id));
    flags.push({ run, up });
    if (!up) continue;
    const w = before[keyOf(run)] ?? { since: now, wakes: 0, at: now };
    const due = wakeDue(run, w, now);
    if (due) wakes.push(run);
    waiting[keyOf(run)] = due ? { ...w, wakes: w.wakes + 1, at: now } : w;
  }
  return { waiting, flags, wakes, refuse, pictured };
}

/** RUN as the machine's beat tells it; BEHIND: since when it has had turns the hub hasn't got (ms). */
export const beatRun = (run: SeenRun, behind: number | null = null): CourierRun => ({
  project: run.project,
  name: run.name,
  program: run.program,
  chat: run.chat,
  mayTake: run.mayTake,
  idle: run.turnAt === null,
  pictures: true,
  ...(run.owner !== null && run.owner !== "ours"
    ? { otherOwner: `${run.owner.project}/${run.owner.name}` }
    : {}),
  ...(run.closed !== null ? { closed: run.closed } : {}),
  ...(behind !== null ? { behindSince: new Date(behind).toISOString() } : {}),
});
