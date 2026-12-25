// A topic the dispatcher parked for sitting idle (RISA-5240, RISA-5242; dispatch's lane-idle step): what it
// was parked on, and when the pick may start it again. Pure: the dispatcher keeps the memory.
//
// It comes back on what it waited for: its question no longer open, or its wait over. Whatever it
// waited on, also on work that wasn't there when it was parked (a new waiting item), or a wave go given since.
// Parked with nothing it waited on, only on those two: never at once, or it would start, sit idle and be
// parked again for as long as nobody looks.
import type { PickFacts, PickRow } from "./pick-facts.ts";
import type { WaveGo } from "./wave-min.ts";

/** What a parked topic waits on, as its lane was read when it was parked. */
export type LanePark = {
  /** when, epoch ms */
  at: number;
  /** its waiting items' ids then */
  items: string[];
  /** the open question that held it */
  question?: string;
  /** the named wait that held it, as the waits' reader says it (PickFacts.waitHolds) */
  wait?: string;
};

export type ParkFacts = {
  rows?: PickRow[];
  /** the topics with a prd worktree */
  worktrees: Set<string>;
  /** the open questions' ids, null when unread */
  questions: Set<string> | null;
  /** the topics a named wait holds, null when unread: the one reading of a topic's wait */
  waitHolds: PickFacts["waitHolds"] | null;
  waveGo?: Record<string, WaveGo>;
};

/** Whether TOPIC's PARK is over: it has what it waited for, or work it didn't have. What is unread ends nothing. */
function over(topic: string, park: LanePark, f: ParkFacts): boolean {
  if (park.question && f.questions && !f.questions.has(park.question)) return true;
  const held = f.waitHolds?.[topic];
  if (park.wait && f.waitHolds && (!held || held.over)) return true;
  const go = f.waveGo?.[topic];
  if (go && Date.parse(go.at) > park.at) return true;
  const had = new Set(park.items);
  return !!f.rows?.find((r) => r.topic === topic)?.waitingIds?.some((id) => !had.has(id));
}

/** The parks of PARKS still in force on F: one that is over, started again or no longer in the registry is forgotten. */
export function lanePark(parks: Record<string, LanePark> = {}, f: ParkFacts): Record<string, LanePark> {
  return Object.fromEntries(
    Object.entries(parks).filter(
      ([topic, park]) =>
        !f.worktrees.has(topic) && f.rows?.some((r) => r.topic === topic) && !over(topic, park, f),
    ),
  );
}

/** Why a parked topic isn't started, and what starts it. PRD: the project's command. */
export function laneParkedWhy(topic: string, park: LanePark, prd: string): string {
  const on = [...(park.question ? [park.question] : []), ...(park.wait ? [park.wait] : [])];
  const back = `a new item or \`${prd} dispatch --wave-go ${topic}\` starts it`;
  return on.length
    ? `parked idle (${on.join("; ")}): its end, ${back}`
    : `parked idle with nothing it waited on: ${back}`;
}
