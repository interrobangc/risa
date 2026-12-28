// The pick's words (pick.ts): its lines, and what it tells the coordinator of a parked start. Pure.

import { toolCmd } from "../config/config.ts";
import { entryOf } from "./pick-facts.ts";
import { hotKeepers, runningTopics } from "./pick-holds.ts";
import { coordinatorOrdered, parkedBlock } from "./pick-standing.ts";
import { loneUrgent } from "./urgent-hotfix.ts";
import type { Pick, PickFacts, PickRow } from "./pick-facts.ts";

/** The note a below-minimum reason carries when running topics hold hot files (RISA-2150). */
export const hotKeepersNote = (facts: PickFacts, topic: string): string => {
  const by = hotKeepers(facts, topic);
  return by.length
    ? `; running topics holding hot files: ${by.join(", ")} (a waiting item that touches them parks the wave after a go)`
    : "";
};

/**
 * The reason a standing ROW parked with no topic holding hot files gives (RISA-2630): its N
 * waiting items unchanged since it closed.
 */
export const closedParked = (row: PickRow, n: number): string =>
  `parked: it closed with nothing runnable (${n} item${n === 1 ? "" : "s"} unchanged since); a new item or \`${toolCmd.prd} dispatch --wave-go ${row.topic}\` starts it`;

/**
 * The coordinator's mailbox messages on its parked starts (RISA-2257): one per parked
 * standing row (parkedBlock) whose start it ordered, before it (its go waits) or at it (the
 * run remembers), keyed `park:<topic>`, naming the topics it waits on and what clears it.
 */
export function parkTells(facts: PickFacts): { key: string; topic: string; text: string }[] {
  const running = runningTopics(facts);
  return (facts.rows ?? []).flatMap((r) => {
    const run = entryOf(facts.parked, r.topic);
    const by = parkedBlock(r, run, running, entryOf(facts.waveGo, r.topic));
    if (!by || !(run?.coordinator || coordinatorOrdered(facts, r.topic))) return [];
    const n = r.waiting ?? run?.items.length ?? 0;
    if (!by.length)
      return [
        {
          key: `park:${r.topic}`,
          topic: r.topic,
          text: `Your order to start ${r.topic} is ${closedParked(r, n)}.`,
        },
      ];
    const ending = by.length === 1 ? `${by[0]} ending` : "one of them ending";
    const rm = by.map((t) => `\`${toolCmd.prd} rm ${t}\` if ${t} is held with nothing of its own`).join("; ");
    return [
      {
        key: `park:${r.topic}`,
        topic: r.topic,
        text: [
          `Your order to start ${r.topic} is parked: its ${n} waiting item${n === 1 ? "" : "s"} wait${n === 1 ? "s" : ""} on ${by.join(", ")}'s hot files, so it won't start.`,
          `Clears: a new item or ${ending} starts it; ${rm}.`,
        ].join("\n"),
      },
    ];
  });
}

/**
 * The dispatcher's coordinator messages (state coordinatorTold: key → when told) brought up to
 * FACTS (RISA-2257): TOLD less each key whose cause has passed (`park:<topic>` once it isn't a
 * parked tell any more, its topic running included; `start:<topic>` once the topic runs or its
 * coordinator's go is gone; `hotfix:<name>` once its item isn't the lone urgent one waiting),
 * and the park tells not yet told, which the tick sends and keys.
 */
export function coordinatorTells(
  told: Record<string, string> | undefined = {},
  facts: PickFacts,
): { told: Record<string, string>; due: { key: string; topic: string; text: string }[] } {
  const running = runningTopics(facts);
  const parks = parkTells(facts);
  const lone = loneUrgent(facts);
  const holds = (key: string): boolean => {
    const at = key.indexOf(":");
    const kind = key.slice(0, at);
    const name = key.slice(at + 1);
    if (kind === "park") return parks.some((t) => t.key === key);
    if (kind === "start") return !running.has(name) && coordinatorOrdered(facts, name);
    if (kind === "hotfix") return lone?.name === name;
    // A pin bump's failed opening, a dead lane, a start held by a fault, a topic at rest on nothing, one git gives no
    // answer on: kept here, dropped by their own steps (step-pin.ts, dead-lane.ts, start-held.ts).
    if (["pin", "dead", "held", "rest", "landed"].includes(kind)) return true;
    // A wait past its hold that a topic ended idle still waits on (RISA-5240): until the wait is gone.
    if (kind === "idle-wait") return !facts.laneWaits || facts.laneWaits.some((w) => w.id === name);
    return false;
  };
  const kept = Object.fromEntries(Object.entries(told).filter(([k]) => holds(k)));
  return { told: kept, due: parks.filter((t) => !(t.key in kept)) };
}

/** The pick as lines a person reads: the action, then each topic passed over. */
export function formatPick(p: Pick): string[] {
  const head =
    p.action === "none"
      ? `nothing: ${p.why}`
      : `${p.action} ${p.action === "reopen" || p.action === "ask" || p.action === "resume" ? p.session : p.topic}: ${p.why}`;
  return [head, ...p.reasons.filter((r) => r.topic).map((r) => `  ${r.topic}: ${r.why}`)];
}
