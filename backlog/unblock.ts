// When a blocked item's wait is met, and what becomes of it. The backlog knows its own items; the
// state of anything else waited for is handed in, worked out by who has it (a word a caller adds:
// loops/dispatch/unblock-states.ts). A wait nobody gave a state is `unknown`, which never unblocks.
//
//   unblocking(run)    what is waited for, and the flips, given its states: one write
//   unblockPlan(...)   every blocked item's state, and the ones to flip, each with its note and
//                      where to. Pure
//
// `met` and `dropped` send an item back to triaged. `parked`, a wait that ended with no go for the
// work, sends it to the inbox, out of its topic (RISA-4570): a running standing topic takes every
// triaged item, and a landed topic keeps its lane for an inbox item still naming it.
import * as amend from "./storage/amend.ts";
import * as fmt from "./items.ts";
import { containment } from "./statuses.ts";
import { current } from "./storage/homes.ts";
import { write } from "./storage/write.ts";
import { by } from "./run.ts";
import type { BacklogRun } from "./run.ts";
import type { Copy } from "./storage/homes.ts";

type Item = import("./items.ts").Item;

/** The state of what an item waits for. */
export interface Wait {
  state: "met" | "dropped" | "parked" | "open" | "unknown";
  /** What it was seen as, in its own area's word (an item's: its status); null when unknown. */
  seen: string | null;
  /** The end of a flipped item's note, after the id: "landed", "was dropped". */
  how?: string;
}

const UNKNOWN: Wait = { state: "unknown", seen: null };

/** What a finished item's note says of it, by its status. */
const HOW: Record<string, string> = { landed: "landed", staging: "reached staging", live: "is live" };

/** The wait on an item with STATUS, this project's or another's. */
export function waitOnItem(status: string): Wait {
  if (HOW[status]) return { state: "met", seen: status, how: HOW[status] };
  if (status === "dropped") return { state: "dropped", seen: status, how: "was dropped" };
  return { state: "open", seen: status };
}

/** A blocked item with its wait's state. */
export interface Resolved {
  id: string;
  waits: string;
  state: Wait["state"];
  seen: string | null;
  flip: boolean;
  /** The status a flip gives it; null with no flip. An inbox one leaves its topic. */
  to: "inbox" | "triaged" | null;
  note: string | null;
}

/** An id as the items spell it, zeros before its number dropped. */
const plainId = (id: string) =>
  id
    .trim()
    .toUpperCase()
    .replace(/-0+(?=\d)/, "-");

/**
 * Every blocked item of ITEMS with its wait's state, and the ones to flip. OWN: the project's items,
 * archived ones too, with their derived statuses; STATES: what else is waited for, by the item's
 * own words for it.
 */
export function unblockPlan(
  items: { id: string; status: string; waits?: string; prd?: string }[],
  own: { id: string; status: string }[],
  states: Record<string, Wait>,
): { items: Resolved[]; flips: Resolved[] } {
  // An id in both the backlog and the archive is the backlog's: it comes first in OWN.
  const status = new Map([...own].reverse().map((i) => [i.id.toUpperCase(), i.status]));
  const resolved = items.flatMap((i): Resolved[] => {
    if (i.status !== "blocked" || !i.waits) return [];
    const { waits } = i;
    const mine = status.get(plainId(waits));
    const w = mine !== undefined ? waitOnItem(mine) : (states[waits] ?? UNKNOWN);
    const seen = { id: i.id, waits, state: w.state, seen: w.seen };
    if (w.state === "open" || w.state === "unknown") return [{ ...seen, flip: false, to: null, note: null }];
    const parked = w.state === "parked";
    const back = parked ? `; back to the inbox${i.prd ? ` from ${i.prd}` : ""}` : "";
    const note = `unblocked: ${waits} ${w.how ?? w.seen}${back}`;
    return [{ ...seen, flip: true, to: parked ? "inbox" : "triaged", note }];
  });
  return { items: resolved, flips: resolved.filter((r) => r.flip) };
}

/** `unblock`, for the word that gathers the states. */
export interface Unblocking {
  /** What the blocked items wait for, each once. */
  waits: string[];
  /** The items' prefix: an id with it is this project's. */
  prefix: string;
  /**
   * The items flipped, given STATES, in one write, and the blocked ones left; DRY: what would be,
   * with nothing written. Nothing to flip writes nothing.
   */
  unblock: (states: Record<string, Wait>, o: { dry: boolean }) => Resolved[];
}

/** ITEMS and COPY's archived ones, with their derived statuses. */
function ownWithStatuses(run: BacklogRun, items: Item[], copy: Copy): { id: string; status: string }[] {
  const all = [...items, ...(copy.archived()?.items ?? [])];
  const status = containment(run, false);
  status.prime(all);
  return all.map((i) => ({ id: i.id, status: status(i) }));
}

export function unblocking(run: BacklogRun): Unblocking {
  const now = current(run);
  const before = now.backlog().items;
  const waits = before.flatMap((i) => (i.status === "blocked" && i.waits ? [i.waits] : []));
  return {
    waits: [...new Set(waits)],
    prefix: run.form.ids.prefix,
    unblock: (states, { dry }) => {
      const planOf = (items: Item[], copy: Copy) =>
        unblockPlan(items, ownWithStatuses(run, items, copy), states);
      const plan = planOf(before, now);
      if (dry || !plan.flips.length) return plan.items;
      return write(
        run,
        "unblock",
        (p: typeof plan) => {
          const ids = p.flips.map((f) => f.id);
          return { ids, text: `unblock ${amend.idList(ids)}` };
        },
        (b, c) => {
          // Again on the copy written: what changed since the first read counts.
          const p = planOf(b.items, c.copy);
          const { by: who, date } = by(run);
          for (const f of p.flips) {
            const it = fmt.find(run.form, b, f.id);
            fmt.setField(run.form, it, "status", f.to as string);
            if (f.to === "inbox") fmt.setField(run.form, it, "prd", "");
            fmt.addNote(it, { text: f.note as string, by: who, date });
          }
          return p;
        },
      ).items;
    },
  };
}
