// May this start here (fleet-reconciler, RISA-1333): the one question a machine asks before it claims a topic,
// answered from plain values. Every machine with work on asks it for its own free lanes; nobody places a start
// on another machine, and a start refused here is simply left for the next tick or another machine.

/**
 * What a plan's slices need of a machine: `["stack"]` when a slice reads `Stack: yes`. Null, a plan that can't be
 * read, is taken to need every tag there is (RISA-5484); a topic with no plan is the empty text. Pure.
 */
export const needsOf = (planText: string | null) =>
  planText === null || /\bStack:\s*yes\b/i.test(planText) ? ["stack"] : [];

/** Who else has a tag: another machine's name, null (nobody), or `unread`: why that can't be told. */
export type OtherWith = string | null | { unread: string };

export type StartHere = { ok: true } | { ok: false; why: string };

/**
 * Whether a start fits this machine. BUSY: the load gate. CAP and RUNNING: the machine's set lane cap (null:
 * none) and its running lanes. NEEDS against HAS: the topic's tags and this machine's; an unmet tag refuses only
 * when OTHERSHAVE names another machine with work on for the project that has it, or can't tell, so a project on
 * one machine never waits for a machine that isn't there. ACCOUNT: whether an account signed in here has room (null or
 * unset: not judged). Pure.
 */
export function mayStartHere({
  busy = false,
  cap = null,
  running = 0,
  needs = [],
  has = [],
  othersHave = () => null,
  account = null,
}: {
  busy?: boolean;
  cap?: number | null;
  running?: number;
  needs?: string[];
  has?: string[];
  othersHave?: (tag: string) => OtherWith;
  account?: { ok: boolean; why: string | null } | null;
}): StartHere {
  if (busy) return { ok: false, why: "the machine is busy" };
  if (cap !== null && running >= cap)
    return { ok: false, why: `the machine's lane cap is full (${running} of ${cap})` };
  for (const tag of needs) {
    if (has.includes(tag)) continue;
    const other = othersHave(tag);
    if (other !== null && typeof other === "object")
      return {
        ok: false,
        why: `it needs ${tag}, which this machine doesn't have, and who does can't be told (${other.unread})`,
      };
    if (other) return { ok: false, why: `it needs ${tag}, which ${other} has and this machine doesn't` };
  }
  if (account && !account.ok) return { ok: false, why: `no account signed in here has room: ${account.why}` };
  return { ok: true };
}
