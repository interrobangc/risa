// Turns that stay off the hub (turn-publish.ts, RISA-6070). A source whose turns fail for STUCK_MS on end for a reason of
// its own (a turn the hub refuses, a file that can't be read; never the hub's being out) is told once, beside the scan,
// and again STUCK_MS later where that failed. Its file is tried at each scan as before, the later ones of its thread
// waiting for it.
import { HubDown, HubOld } from "../store/hub-db.ts";

/** How long a source fails on end before it is told, and between two tries at telling. */
export const STUCK_MS = 10 * 60_000;

/** What fails: SINCE when on end, its LAST failure, and when it was last told or its telling tried (told: Infinity). */
export type Stuck = { since: number; last: number; toldAt?: number };
/** Whose turns a failure keeps from the hub. FILE: the one in the way, OWN: the session's program writes it for Risa alone. */
export type Held = { project: string; session?: string; file: string; own: boolean };
/** One stuck, as it is told. */
export type StuckTurns = Held & { why: string; since: number };

/** SQLSTATEs, which a file's own error (EPERM) never looks like; a data error or a broken constraint is the row's own. */
const SQLSTATE = /^(\d[\dA-Z]|F0|HV|P0|XX)[\dA-Z]{3}$/;
const ROWS_OWN = /^2[23]/;

/** Whether E is of the source itself: with the hub out, too old or in trouble, every source fails alike. */
function ownFault(e: unknown): boolean {
  if (e instanceof HubDown || e instanceof HubOld) return false;
  const code = String((e as { code?: unknown } | null)?.code ?? "");
  return !SQLSTATE.test(code) || ROWS_OWN.test(code);
}

/** The notes of one scan, at AT, kept in STUCK by each source's name in the log; TELL is not waited for. */
export function stuckNotes({
  stuck,
  tell,
  at,
}: {
  stuck: Map<string, Stuck>;
  tell: (what: StuckTurns) => Promise<boolean>;
  at: number;
}) {
  // One that last failed long ago is over, its file gone, or its next failure is a new one.
  for (const [who, s] of stuck) if (at - s.last > STUCK_MS) stuck.delete(who);
  return {
    /** WHO's turns went to the hub. */
    went: (who: string) => void stuck.delete(who),
    /** WHO failed with E, which keeps the turns of WHAT from the hub. */
    failed(who: string, what: Held, e: unknown) {
      if (!ownFault(e)) return;
      const s: Stuck = stuck.get(who) ?? { since: at, last: at };
      s.last = at;
      stuck.set(who, s);
      if (at - s.since < STUCK_MS || at - (s.toldAt ?? -Infinity) < STUCK_MS) return;
      s.toldAt = Infinity;
      const why = e instanceof Error ? e.message : String(e);
      void tell({ ...what, why, since: s.since }).then((told) => {
        if (!told) s.toldAt = at;
      });
    },
  };
}
