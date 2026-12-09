// Who starts a ship (self-healing-3, US 12): the user, any version; the coordinator alone
// only an urgent fix's patch. Pure: `risa ship` (ship.ts runShip) gathers the facts and
// asks it after its version and config checks, before the lock; a dry run doesn't ask.
//
//   starterProblem({ by, version, last, for, item, inRange, breaking, record })   null when
//       BY may start this ship, else why not. `user` passes. `coordinator` passes a rerun
//       (or a --from) of a version whose RECORD holds `by: "coordinator"` and the same `for`
//       (its tag may already be pushed); otherwise only when VERSION is the next patch of
//       LAST (the highest v* tag or finished record below it; none refuses: a first release
//       is the user's), nothing since v<last> is BREAKING (a breaking change is a minor, the
//       user's), FOR names an ITEM, the item is urgent (its prd `fixes-urgent`, or a claim note
//       `Hotfix hotfix-<name> opened by <who>` with <who> not `user`), it is landed, staging,
//       live or archived (not dropped), and INRANGE (its id among the subjects since v<last>;
//       the caller passes true when there is no such tag). Any other BY refuses. Every
//       refusal names the flags.
//   STARTERS   the starters `--by` knows
import { URGENT_TOPIC } from "../dispatch/urgent-hotfix.mjs";

/** The starters `risa ship --by` knows. */
export const STARTERS = Object.freeze(["user", "coordinator"]);

/** What every refusal ends with. */
export const STARTER_RULE =
  "only the user starts a ship (`--by user`), or the coordinator an urgent patch (`--by coordinator --for <id>`)";

/** The statuses past landing: the item's fix is on the trunk. */
const FINISHED = ["landed", "staging", "live"];

/** The starters an item's hotfix claims name (prd.sh hotfix --item's note). */
const claimers = (notes: string = "") =>
  [...notes.matchAll(/Hotfix hotfix-[a-z0-9-]+ opened by ([A-Za-z0-9_-]+)/g)].map((m) => m[1]);

/** Whether ITEM is urgent: the urgent topic's, or claimed by a hotfix an agent opened. */
const urgent = (item: { prd?: string; notes?: string }) =>
  item.prd === URGENT_TOPIC || claimers(item.notes).some((who) => who !== "user");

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
};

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
}: StarterFacts): string | null {
  const no = (why: string) => `${why}: ${STARTER_RULE}`;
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
  if (!urgent(item))
    return no(`${item.id} isn't urgent (not ${URGENT_TOPIC}, and no hotfix an agent opened claimed it)`);
  const done = FINISHED.includes(item.status ?? "") || (item.archived && item.status !== "dropped");
  if (!done) return no(`${item.id} is ${item.status || "not landed"}, not landed`);
  if (!inRange) return no(`${item.id}'s fix isn't among the commits since v${last}`);
  return null;
}
