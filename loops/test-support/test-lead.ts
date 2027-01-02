// A lead for a test (fleet-reconciler, RISA-1333): who leads a project, set without a dispatcher's tick. On a
// hub, leadScene writes the lease row; with no hub, leadDoor gives fleet's door with the tick's answer fixed,
// for a tick handed its `home` door.
import { connect } from "../store/hub-db.ts";
import { SESSION_SEATS } from "../fleet/door.ts";
import type { LeadAnswer } from "../fleet/door.ts";

/**
 * MACHINE leads PROJECT (or `inbox`) on the hub at URL, its lease renewed AGOMS ago (default: now; past ten
 * minutes it has lapsed and another machine's tick takes it).
 */
export async function leadScene(
  url: string,
  { project, machine, agoMs = 0 }: { project: string; machine: string; agoMs?: number },
): Promise<void> {
  const db = await connect(url);
  try {
    await db.query(
      `insert into leads (project, machine, since, renewed_at)
       values ($1, $2, now() - make_interval(secs => $3::float8), now() - make_interval(secs => $3::float8))
       on conflict (project) do update set machine = excluded.machine, since = excluded.since,
         renewed_at = excluded.renewed_at`,
      [project, machine, agoMs / 1000],
    );
  } finally {
    await db.end();
  }
}

/** Another machine leads: the answer of a tick on a machine that isn't the lead. */
export const ledBy = (machine: string): LeadAnswer => ({ holds: false, machine });
/** This machine leads. */
export const leadsHere: LeadAnswer = { holds: true, since: "2026-12-01T09:00:00.000Z", took: false };

/**
 * DOOR (fleet's) with the lead fixed: ANSWERS by lease name (a project, or `inbox`), any other name led
 * here. The dry run's read (leadsNow) says the same, for a tick whose work switch is on.
 */
export function leadDoor<D extends object>(
  door: D,
  answers: Record<string, LeadAnswer>,
  me = "this-machine",
): D {
  const of = (project: string): LeadAnswer =>
    Object.hasOwn(answers, project) ? answers[project] : leadsHere;
  return {
    ...door,
    leadTick: ({ project }: { project: string }) => of(project),
    seatTick: ({ project }: { project: string }) => of(project),
    // Each standing session's seat is where the lead is: another machine's, or nobody's yet.
    seatsNow: (project: string) => {
      const a = of(project);
      if (!("machine" in a) || !a.machine) return { seats: [] };
      const row = { project, machine: a.machine, launch: "l1", number: 1, lapsed: false, yielded: false };
      return { seats: SESSION_SEATS.map((role) => ({ ...row, role, yieldWhy: null })) };
    },
    takeSeat: () => ({ taken: true, number: 1, since: "", changed: true }),
    yieldSeat: () => ({ changed: true }),
    seatMine: () => ({ mine: null }),
    // A lease this machine holds is left out of the read: the dry run takes a free lease for its own, whatever
    // name the tick gives this machine.
    leadsNow: () => {
      const rows: Record<string, unknown> = {};
      for (const [project, a] of Object.entries(answers)) {
        if (!("machine" in a) || !a.machine) continue;
        rows[project] = { project, machine: a.machine, since: "", renewedAt: "", lapsed: false };
      }
      return rows;
    },
    leadOf: (project: string) => {
      if (!Object.hasOwn(answers, project)) return null;
      const a = answers[project];
      return "machine" in a ? a.machine : "holds" in a ? me : null;
    },
  };
}
