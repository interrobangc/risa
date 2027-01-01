// May this start here (fleet-reconciler, RISA-1333): the one question a machine asks before it claims a topic,
// answered from plain values. Every machine with work on asks it for its own free lanes; nobody places a start
// on another machine, and a start refused here is simply left for the next tick or another machine.
//
// Two kinds of need, kept apart (RISA-6299): the strict ones are marks on the topic's row (`needs-<id>`, and the one
// machine it is kept for, `on-<machine>`), and hold a start wherever they aren't met; the loose one is `stack`, read
// from the plan, which holds it only while another machine has the tag.
import { toolCmd } from "../config/config.ts";
import { needWords, onFlag } from "../config/machine-needs.ts";

/** What a plan's slices need of a machine: `["stack"]` when a slice reads `Stack: yes`. Pure. */
export const needsOf = (planText: string) => (/\bStack:\s*yes\b/i.test(planText ?? "") ? ["stack"] : []);

/**
 * WHOLE: the machine takes no start at all now, whatever the topic; else another topic may fit. FAULT: something
 * that should be readable isn't, so the no lasts until it is mended.
 */
export type StartHere = { ok: true } | { ok: false; why: string; whole?: true; fault?: true };

/** Who else has a tag: another machine's name, null (nobody), or `unread`: why that can't be told. */
export type OtherWith = string | null | { unread: string };

/** Who offers a tag, by name, this machine left out; UNREAD: why a machine's record, which may offer it too, can't be told. */
export type Offering = { machines: string[]; unread: string | null };

/** The machines of RECORDS that offer TAG; UNREAD: what of the records couldn't be read. Pure. */
export const offering = (
  { records, unread }: { records: { machine: string; tags: string[] }[]; unread: string[] },
  tag: string,
): Offering => ({
  machines: records.filter((r) => r.tags.includes(tag)).map((r) => r.machine),
  unread: unread.length ? `the machines' records couldn't be read: ${unread.join("; ")}` : null,
});

/** Who offers a need, or that none does or that it can't be told, as a clause. */
export function offeredBy({ machines, unread }: Offering): string {
  if (machines.length) return `${machines.join(" and ")} ${machines.length > 1 ? "offer" : "offers"} it`;
  return unread ? `who offers it can't be told: ${unread}` : `no machine working on the project offers it`;
}

/** The machine a row is kept for, asked for only when it isn't this one: whether it works on the project now. */
export type OnlyOn = { machine: string; works: () => boolean | { unread: string } };

/** The machine that TOPIC is kept for, whether it works on the project, and the command that lets another take it. */
export function keptFor(topic: string, { machine, works }: OnlyOn): string {
  const on = works();
  const now =
    on === true
      ? "which works on the project now"
      : on === false
        ? "which isn't working on the project now"
        : `and whether it works on the project can't be told (${on.unread})`;
  return `${machine}, ${now}: ${toolCmd.backlog} prd set ${topic} flags-=${onFlag(machine)} lets any machine take it`;
}

/**
 * Whether a start fits this machine. CAP and RUNNING: the machine's set lane cap (null:
 * none) and its running lanes; both refuse every topic. ACCOUNT: whether an account signed in here has room (null
 * or unset: not judged). NEEDS against HAS: the topic's tags, asked for only now, and this machine's; an unmet tag
 * refuses only when OTHERSHAVE names another machine with work on for the project that has it, or can't tell, so a
 * project on one machine never waits for a machine that isn't there. A plan whose tags can't be read refuses
 * whatever this machine has. ONLY: another machine TOPIC's row is kept for (null: none, or this one). MUST: the row's
 * own needs, each met here (HAS) or the start refused, WHOOFFERS naming the machines that do; neither no is a fault,
 * nor one to every topic. Pure, but for what it asks.
 */
export function mayStartHere({
  topic = "",
  cap = null,
  running = 0,
  only = null,
  must = [],
  whoOffers = () => ({ machines: [], unread: null }),
  needs = () => [],
  has = [],
  othersHave = () => null,
  account = null,
}: {
  topic?: string;
  cap?: number | null;
  running?: number;
  only?: OnlyOn | null;
  must?: string[];
  whoOffers?: (tag: string) => Offering;
  needs?: () => string[] | { unread: string; whole?: true };
  has?: string[];
  othersHave?: (tag: string) => OtherWith;
  account?: { ok: boolean; why: string | null } | null;
}): StartHere {
  if (cap !== null && running >= cap)
    return { ok: false, why: `the machine's lane cap is full (${running} of ${cap})`, whole: true };
  if (only) return { ok: false, why: `it is kept for ${keptFor(topic, only)}` };
  const lacking = must.filter((tag) => !has.includes(tag));
  if (lacking.length) {
    const each = lacking.map(
      (tag) =>
        `it needs ${needWords(tag)}, which this machine doesn't offer, and ${offeredBy(whoOffers(tag))}`,
    );
    return { ok: false, why: each.join("; ") };
  }
  if (account && !account.ok) return { ok: false, why: `no account signed in here has room: ${account.why}` };
  const tags = needs();
  if (!Array.isArray(tags)) {
    const why = `what it needs can't be told: ${tags.unread}`;
    return { ok: false, why, fault: true, ...(tags.whole ? { whole: true } : {}) };
  }
  for (const tag of tags) {
    if (has.includes(tag)) continue;
    const other = othersHave(tag);
    if (other !== null && typeof other === "object")
      return {
        ok: false,
        why: `it needs ${tag}, which this machine doesn't have, and who does can't be told: ${other.unread}`,
        fault: true,
      };
    if (other) return { ok: false, why: `it needs ${tag}, which ${other} has and this machine doesn't` };
  }
  return { ok: true };
}
