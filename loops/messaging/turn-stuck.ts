// Turns that stay off the hub (turn-publish.ts, RISA-6070). A source whose turns fail for STUCK_MS on end for a reason of
// its own (a turn the hub refuses, a file that can't be read; never the hub's being out) is told once, beside the scan,
// and again STUCK_MS later where that failed. Its file is tried at each scan as before, the later ones of its thread
// waiting for it.
import { unserved } from "../store/hub-db.ts";

/** How long a source fails on end before it is told, and between two tries at telling. */
export const STUCK_MS = 10 * 60_000;

/** What fails: SINCE when on end, its LAST failure, and when it was last told or its telling tried (told: Infinity). */
export type Stuck = { since: number; last: number; toldAt?: number };
/**
 * Whose turns a failure keeps from the hub, and the FILE in the way. KIND: a file of turns kept for Risa, of a session
 * that runs (`live`), of one that `ended` and that can't be set aside, or set `aside` after one; the program's own `log`; or the `folder` of a project's such files.
 */
export type Held = {
  project: string;
  session?: string;
  file: string;
  kind: "live" | "ended" | "aside" | "log" | "folder";
};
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
  /** WHO failed with E, which keeps the turns of WHAT from the hub. */
  const failed = (who: string, what: Held, e: unknown) => {
    if (!ownFault(e)) return;
    const s: Stuck = stuck.get(who) ?? { since: now, last: now };
    s.last = now;
    stuck.set(who, s);
    if (now - s.since < STUCK_MS || now - (s.toldAt ?? -Infinity) < STUCK_MS) return;
    s.toldAt = Infinity;
    const why = e instanceof Error ? e.message : String(e);
    void tell({ ...what, why, since: s.since }).then((told) => {
      if (!told) s.toldAt = now;
    });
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
  };
}
