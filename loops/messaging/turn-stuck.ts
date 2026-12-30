// Turns that stay off the hub (turn-publish.ts, RISA-6070). What fails for STUCK_MS on end for a reason of its own (a
// turn the hub refuses, a file or a folder that can't be read; never the hub's being out) is told, beside the scan,
// and again each day it goes on, or STUCK_MS later where the telling failed. It is tried at each scan as before.
import { unserved } from "../store/hub-db.ts";

/** How long a source fails on end before it is told, and between two tries at telling. */
export const STUCK_MS = 10 * 60_000;

/** How long after a telling the same is told again. */
const DAY_MS = 24 * 60 * 60_000;

/** What fails: SINCE when on end, no outage of the hub counted, its LAST failure, and from when on it is to be told (again). */
export type Stuck = { since: number; last: number; tellFrom: number };
/** Whose turns a failure keeps from the hub (no session: every Codex one of the project), and the FILE or folder. */
export type Held = { project: string; session?: string; file: string };
/** One stuck, as it is told. */
export type StuckTurns = Held & { why: string; since: number };

/** SQLSTATEs, which a file's own error (EPERM) never looks like; a data error or a broken constraint is the row's own. */
const SQLSTATE = /^(\d[\dA-Z]|F0|HV|P0|XX)[\dA-Z]{3}$/;
const ROWS_OWN = /^2[23]/;

/** Whether E is of the source itself: with the hub out, too old or in trouble, every source fails alike. */
function ownFault(e: unknown): boolean {
  if (unserved(e)) return false;
  const code = String((e as { code?: unknown } | null)?.code ?? "");
  return !SQLSTATE.test(code) || ROWS_OWN.test(code);
}

/** The notes of one scan, at NOW, kept in STUCK by each source's name in the log; TELL is not waited for. */
export function stuckNotes({
  stuck,
  tell,
  now,
}: {
  stuck: Map<string, Stuck>;
  tell: (what: StuckTurns) => Promise<boolean>;
  now: number;
}) {
  // One that last failed long ago is over, its file gone, or its next failure is a new one.
  for (const [who, s] of stuck) if (now - s.last > STUCK_MS) stuck.delete(who);
  const due = new Map<string, StuckTurns>();
  /** WHO failed with E, which keeps the turns of WHAT from the hub. */
  const failed = (who: string, what: Held, e: unknown) => {
    const s: Stuck = stuck.get(who) ?? { since: now, last: now, tellFrom: 0 };
    if (!ownFault(e)) {
      // The hub's outage is no time of its own; one that was stuck before it still is.
      if (now - s.since < STUCK_MS) s.since += now - s.last;
      s.last = now;
      return;
    }
    s.last = now;
    stuck.set(who, s);
    if (now - s.since < STUCK_MS || now < s.tellFrom) return;
    due.set(who, { ...what, why: e instanceof Error ? e.message : String(e), since: s.since });
  };
  return {
    /** WORK's answer; its failure, thrown on, is noted as WHO's, which keeps the turns of WHAT from the hub. */
    async noting<T>(who: string, what: Held, work: () => Promise<T> | T): Promise<T> {
      try {
        const answer = await work();
        stuck.delete(who);
        return answer;
      } catch (e) {
        failed(who, what, e);
        throw e;
      }
    },
    /** WHO's failures so far (HAD) are TO's: its file is FILE now. */
    move(who: string, { to, file, had = stuck.get(who) }: { to: string; file: string; had?: Stuck }) {
      stuck.delete(who);
      if (had) stuck.set(to, had);
      const what = due.get(who);
      due.delete(who);
      if (what) due.set(to, { ...what, file });
    },
    /** Tells what is due, by the names the files have at the scan's end. */
    tellDue() {
      for (const [who, what] of due) {
        const s = stuck.get(who);
        if (!s) continue;
        s.tellFrom = Infinity;
        void tell(what).then((told) => {
          s.tellFrom = now + (told ? DAY_MS : STUCK_MS);
        });
      }
    },
    of: (who: string) => stuck.get(who),
    /** Whether WHO has failed for so long that nothing is to wait for it any more. */
    isStuck: (who: string) => now - (stuck.get(who)?.since ?? now) >= STUCK_MS,
  };
}
