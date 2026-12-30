// What one waiting for a lease waits behind, and for about how long (RISA-4798): a line to print,
// and the seconds. Pure: the leases, the load and an owner's usual times are handed in.
import { inOrder } from "./core.ts";
import { rankOf, waitersAhead } from "./lease-queue.ts";
import type { QueueRule } from "./lease-queue.ts";
import { whoseLease } from "./leases.ts";
import type { Lease } from "./leases.ts";
import { minSecs } from "../shared/age.ts";

/** The kind's slots, as kinds.ts counts them. */
type Slots = { shared: number; extra: number; short: number };

/** What the waiter's own take knows of itself and the machine. */
export type Standing = {
  /** a quiet run: it yields to no ordinary waiter */
  quiet?: boolean;
  /** a load run over the load runs' limit: it waits for a load run's slot alone (RISA-2611) */
  over?: boolean;
  /** it may take the short takes' own slots too */
  short?: boolean;
  /** load-free slots open to it now, though the load keeps them shut to others (RISA-3923) */
  open?: number;
  /** the 1-minute load in hundredths, with the cores; none: usual times count as they are */
  load?: { x100: number; cores: number } | null;
};

/**
 * How many times its usual time a hold takes at LOAD, in hundredths: 1 up to the cores, then a tenth
 * of each further multiple of them, at most 2. Measured (RISA-3877) on 2010 passing slice checks,
 * each against the time its lease would have expected: the median ran 1.0 times it at up to 1.5
 * times the cores, 1.1 at 2 to 4 times and 1.7 past 6 times. A usual time already holds the usual
 * load; the load over the cores itself told a waiter 135 minutes for a wait of 14.
 */
export const slowedBy = ({ x100, cores }: { x100: number; cores: number }): number =>
  Math.min(200, Math.max(100, 100 + Math.trunc((Math.trunc(x100 / cores) - 100) / 10)));

/**
 * The seconds a holder has left, by its USUAL ones slowed to SLOW hundredths, having run RAN: past
 * them, the longer of a minute and half its run more, never none (RISA-1824).
 */
const leftOf = (usual: number, slow: number, ran: number): number => {
  const left = Math.trunc((usual * slow) / 100) - ran;
  return left > 0 ? left : Math.max(60, Math.trunc(ran / 2));
};

/** The load's hundredths as a decimal. */
const decimal = (x100: number): string => (x100 / 100).toFixed(2);

/**
 * What the waiter ME of LEASES (one kind's) waits behind: each holder with its time left, the
 * waiters ahead, its place, and the expected wait, in which each waiter ahead takes the slot that
 * frees first and ME the next (RISA-1516). USUAL gives the usual seconds of those that record none, asked
 * once (RISA-4218); with one still unknown the wait is unknown (secs null).
 */
export function estimate(
  leases: Lease[],
  me: Lease,
  {
    slots,
    standing: { quiet = false, over = false, short = false, open = 0, load = null },
    rule,
    usual,
  }: {
    slots: Slots;
    standing: Standing;
    rule: QueueRule;
    usual: (leases: Lease[]) => (number | null)[];
  },
): { line: string; secs: number | null } {
  const now = Math.floor(rule.now / 1000);
  const slow = load ? slowedBy(load) : 100;
  const waiters = leases.filter((l) => l.role === "waiter" && l !== me);
  const ahead = waitersAhead(leases, me, { ...rule, first: me.priority || quiet });

  // A load-free slot counts only while held (the load may keep it shut) or open to this take.
  const free: number[] = Array(open).fill(0);
  const last = slots.shared + slots.extra;
  const holders: Lease[] = [];
  for (let n = 1; n <= last + (short ? slots.short : 0); n++) {
    const held = leases.find((l) => l.role === "holder" && !l.old && l.slot === n);
    if (held) {
      if (!over || held.loadRun || n > slots.shared) holders.push(held);
    } else if (!over && (n <= slots.shared || n > last)) free.push(0);
  }

  const unsaid = [...holders, ...ahead].filter((l) => l.expect === null);
  // Another project's usual times aren't in this one's records.
  const mine = unsaid.filter((l) => !l.project);
  const asked = mine.length ? usual(mine) : [];
  const usualOf = (l: Lease) => l.expect ?? asked[mine.indexOf(l)] ?? null;
  const source = (l: Lease) => (l.expect === null ? ` by recent ${l.kind}s` : "");
  let known = true;

  const held = holders.map((l) => {
    const secs = usualOf(l);
    if (secs === null) {
      known = false;
      return `lease ${l.slot}, ${whoseLease(l)} (usual time unknown)`;
    }
    const ran = now - (l.started ?? now);
    const left = leftOf(secs, slow, ran);
    free.push(left);
    const [its, more] = [`its usual ${minSecs(secs)}${source(l)}`, minSecs(left)];
    return ran > secs
      ? `lease ${l.slot}, ${whoseLease(l)} (over ${its}, ${more} left at this load)`
      : `lease ${l.slot}, ${whoseLease(l)} (${more} left of ${its})`;
  });
  const before = ahead.map((w) => {
    const secs = usualOf(w);
    if (secs === null) known = false;
    return secs === null ? whoseLease(w) : `${whoseLease(w)} (usual ${minSecs(secs)}${source(w)})`;
  });

  const behind = waiters.filter((w) => w.alive && !w.taking && !ahead.includes(w));
  const older = (w: Lease) =>
    !!w.order && !!me.order && (w.order[0] - me.order[0] || w.order[1] - me.order[1]) < 0;
  const passed = me.priority ? 0 : behind.filter((w) => !w.priority && older(w)).length;

  let line = `Waiting behind ${held.join("; ") || "no holder"}`;
  if (ahead.length) line += `; then ${ahead.length} waiter(s) ahead: ${before.join(", ")}`;
  if (passed) line += `; ahead of ${passed} longer waiter(s) queued before it (shortest expected first)`;
  line += `; place ${ahead.length + 1} of ${ahead.length + 1 + behind.length} in the queue`;
  if (!known)
    return {
      line: `${line}. Expected wait: unknown (a holder or a waiter ahead records no usual time).`,
      secs: null,
    };

  if (!free.length) free.push(0);
  for (const w of inOrder(ahead, (a) => rankOf(a, rule)))
    free[free.indexOf(Math.min(...free))]! += Math.trunc((usualOf(w)! * slow) / 100);
  const secs = Math.min(...free);
  const note =
    load && slow !== 100
      ? ` (usual times at ${decimal(slow)}x for the 1-minute load ${decimal(load.x100)} on ${load.cores} cores)`
      : "";
  return { line: `${line}. Expected wait: about ${minSecs(secs)}${note}.`, secs };
}
