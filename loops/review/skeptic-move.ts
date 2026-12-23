// `risa skeptic move` (fleet-state-4, RISA-1528): one machine's old skeptic records
// (`<main>/.loops/.skeptic`) to the hub of a hub-backed project, once per machine.
//
//   moveSkeptics({ dir, project, machine, hub, retry }) → a Move
//     Imports DIR's records with their use marks, its plan-start stamps and its landing marks
//     (skeptic.import, hub-skeptics.ts, BATCH records a call: one call has 30 s). An id the hub
//     holds for another record gets a new one from the sequence: ids were numbered per
//     machine. Then DIR is renamed `<dir>.moved` (`.moved-2` and up when that is taken), so nothing
//     reads it again. The rename comes last: a move that stopped halfway (a hub down) is run
//     again, what is already there skipped and each renumbered id the same.
//     Nothing to move: "already" beside a moved folder, else "none"; nothing is done.
//   formatMove(move) → its lines: each renumbered id as `s5 → s100000`, then the counts.
//
// A file that doesn't read as a record or a stamp isn't imported: it is named, and kept in the
// renamed folder.
import { existsSync, renameSync } from "node:fs";
import { resolve } from "node:path";
import { type RetryOpts, withRetry } from "../store/hub-db.ts";
import { defaultHub, thisMachine, unserved } from "../store/live-backend.ts";
import { type HubCall, folderContents, holdsRecords } from "./record-store.ts";
import { SkepticError } from "./verdict-values.ts";

/** The records one import call brings: a few round trips each, well within a call's 30 s. */
export const BATCH = 50;

export type Move = {
  state: "moved" | "already" | "none";
  /** the folder named, and where a move put it */
  dir: string;
  to: string | null;
  records: number;
  renumbered: { from: string; to: string }[];
  planStarts: number;
  landed: number;
  unreadable: string[];
};

/** The first free name for DIR once moved. */
const movedName = (dir: string): string => {
  for (let n = 1; ; n++) {
    const to = n === 1 ? `${dir}.moved` : `${dir}.moved-${n}`;
    if (!existsSync(to)) return to;
  }
};

/** Moves folder DIR's skeptic records to PROJECT's on the hub, as MACHINE's. */
export function moveSkeptics({
  dir: given,
  project,
  machine = thisMachine(),
  hub = defaultHub(),
  retry,
}: {
  dir: string;
  project: string;
  machine?: string;
  /** the hub call; default this machine's hub */
  hub?: HubCall;
  retry?: RetryOpts;
}): Move {
  const dir = resolve(given);
  if (!holdsRecords(dir)) {
    const state = existsSync(`${dir}.moved`) ? "already" : "none";
    return { state, dir, to: null, records: 0, renumbered: [], planStarts: 0, landed: 0, unreadable: [] };
  }
  const { records, planStarts, landed, unreadable } = folderContents(dir);
  const call = withRetry(hub, { what: `skeptic: moving ${project}'s records to the hub`, ...retry });
  const renumbered: Move["renumbered"] = [];
  try {
    // The stamps and marks ride with the first batch, sent even with no records.
    for (let i = 0; i === 0 || i < records.length; i += BATCH) {
      const r = call("skeptic.import", {
        project,
        machine,
        records: records.slice(i, i + BATCH),
        renumber: true,
        ...(i === 0 ? { planStarts, landed } : {}),
      });
      renumbered.push(...r.renumbered);
    }
  } catch (e) {
    if (!unserved(e)) throw e;
    throw new SkepticError(
      `the move stopped, and the hub can't be asked (${
        e instanceof Error ? e.message : String(e)
      }): ${dir} stays as it is; run it again once the hub answers`,
      "hub-down",
    );
  }
  const to = movedName(dir);
  renameSync(dir, to);
  return {
    state: "moved",
    dir,
    to,
    records: records.length,
    renumbered,
    planStarts: planStarts.length,
    landed: landed.length,
    unreadable,
  };
}

/** MOVE as `risa skeptic move` prints it. */
export function formatMove(m: Move): string {
  if (m.state === "already") return `Already moved: ${m.dir}.moved holds this machine's old records.`;
  if (m.state === "none") return `Nothing to move: ${m.dir} holds no skeptic records.`;
  return [
    ...m.renumbered.map(({ from, to }) => `${from} → ${to}`),
    ...m.unreadable.map((f) => `not moved (doesn't read): ${m.to}/${f}`),
    `Moved ${m.records} skeptic records to the hub (${m.renumbered.length} renumbered), ${m.planStarts} plan starts and ${m.landed} landing marks; the old folder is ${m.to}.`,
  ].join("\n");
}
