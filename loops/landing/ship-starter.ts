// Who starts a ship (self-healing-3, US 12): the user, any version; the coordinator alone
// only an urgent fix's patch. Pure: `risa ship` (ship.ts runShip) gathers the facts and
// asks it after its version and config checks, before the lock; a dry run doesn't ask.
//
//   starterProblem({ by, version, last, for, item, inRange, breaking, record, urgentTopic })   null when
//       BY may start this ship, else why not. `user` passes. `coordinator` passes a rerun
//       (or a --from) of a version whose RECORD holds `by: "coordinator"` and the same `for`
//       (its tag may already be pushed); otherwise only when VERSION is the next patch of
//       LAST (the highest v* tag or finished record below it; none refuses: a first release
//       is the user's), nothing since v<last> is BREAKING (a breaking change is a minor, the
//       user's), FOR names an ITEM, the item is urgent (its prd URGENTTOPIC, or a claim note
//       `Hotfix hotfix-<name> opened by <who>` with <who> not `user`), it is landed, staging,
//       live or archived (not dropped), and INRANGE (its id among the subjects since v<last>, no revert after it;
//       the caller passes true when there is no such tag). Any other BY refuses. Every
//       refusal names the flags. Before `user` passes (RISA-1779): a backlog-kind SESSION
//       (`backlog`, `backlog-<stamp>`) is refused `--by user` while COORDINATORLIVE: the
//       coordinator ships, and a backlog session passes the ship on. No session (the user's
//       terminal) and any other session pass as before. So does the ship task the user's tag yes
//       opened for VERSION (SHIPTASKYES: ship-request.ts shipTaskYes, RISA-4560), no other.
//   STARTERS   the starters `--by` knows
import { kindOfName } from "../roles/door.ts";

/** The starters `risa ship --by` knows. */
export const STARTERS = Object.freeze(["user", "coordinator"]);

/** What every refusal ends with. */
export const STARTER_RULE =
  "only the user starts a ship (`--by user`), or the coordinator an urgent patch (`--by coordinator --for <id>`)";

/** The statuses past landing: the item's fix is on the trunk. */
const FINISHED = ["landed", "staging", "live"];

/** Whether ITEM's work is on the trunk: past landing, or archived and not dropped. */
export const isLanded = (item: { status?: string; archived?: boolean }): boolean =>
  FINISHED.includes(item.status ?? "") || (item.archived === true && item.status !== "dropped");

/** The starters an item's hotfix claims name (prd.sh hotfix --item's note). */
const claimers = (notes: string = "") =>
  [...notes.matchAll(/Hotfix hotfix-[a-z0-9-]+ opened by ([A-Za-z0-9_-]+)/g)].map((m) => m[1]);

/** Whether ITEM is urgent: the urgent TOPIC's, or claimed by a hotfix an agent opened. */
const urgent = (item: { prd?: string; notes?: string }, topic: string) =>
  item.prd === topic || claimers(item.notes).some((who) => who !== "user");

/** VERSION's [major, minor, patch], or null. */
const parts = (v: string | null | undefined) => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v ?? "").trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

/** The facts starterProblem judges. */
export type StarterFacts = {
  by: string;
  version: string;
  last?: string | null;
  for?: string | null;
  item?: { id: string; prd?: string; status?: string; notes?: string; archived?: boolean } | null;
  inRange?: boolean;
  breaking?: boolean;
  record?: { by?: string; for?: string } | null;
  /** The caller's session name (RISA_SESSION_NAME, else RISA_SESSION), or null. */
  session?: string | null;
  /** Whether a coordinator is live in the project's records. */
  coordinatorLive?: boolean;
  /** Whether the session is VERSION's ship task with the user's recorded yes (ship-request.ts shipTaskYes). */
  shipTaskYes?: boolean;
  /** The topic of the fixes that go before all other work. */
  urgentTopic: string;
};

/** Whether SESSION is a backlog-kind session: the main one or a job's `backlog-<stamp>`. */
export const backlogSession = (session: string | null | undefined) => kindOfName(session ?? "") === "backlog";

/** Why BY may not start this ship, or null when it may. Pure. */
export function starterProblem({
  by,
  version,
  last,
  for: forId,
  item,
  inRange,
  breaking,
  record,
  session,
  coordinatorLive,
  shipTaskYes,
  urgentTopic,
}: StarterFacts): string | null {
  const no = (why: string) => `${why}: ${STARTER_RULE}`;
  if (by === "user" && coordinatorLive && backlogSession(session) && !shipTaskYes)
    return no(
      "a coordinator is live and ships (a backlog session passes the ship on): `risa message <project> --to coordinator`",
    );
  if (by === "user") return null;
  if (by !== "coordinator") return no(`${by || "an unnamed starter"} can't start a ship`);
  if (record?.by === "coordinator" && forId && record.for === forId) return null;
  if (!forId) return no("the coordinator names its urgent item (--for <id>)");
  if (!last) return no(`no release before ${version}: a first release is the user's`);
  const v = parts(version);
  const l = parts(last);
  if (!v || !l || v[0] !== l[0] || v[1] !== l[1] || v[2] !== l[2] + 1)
    return no(`${version} isn't the next patch of ${last} (${l ? `${l[0]}.${l[1]}.${l[2] + 1}` : "?"})`);
  if (breaking) return no(`a commit since v${last} is breaking: a minor, the user's`);
  if (!item) return no(`no item ${forId}`);
  if (!urgent(item, urgentTopic))
    return no(`${item.id} isn't urgent (not ${urgentTopic}, and no hotfix an agent opened claimed it)`);
  if (!isLanded(item)) return no(`${item.id} is ${item.status || "not landed"}, not landed`);
  if (!inRange) return no(`${item.id}'s fix isn't among the commits since v${last}`);
  return null;
}
