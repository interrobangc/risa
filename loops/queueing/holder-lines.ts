// Who holds each lease, in the lines `lease holders` and `risa status` print (RISA-4798).
import { kindSlots, readKinds } from "./kinds.ts";
import { kindsUnder, leaseLine, listLeases, rootOf } from "./leases.ts";
import type { Lease, Place } from "./leases.ts";

type Slots = ReturnType<typeof kindSlots>;

/** The holders of LEASES, one kind's, in its own folder. */
const heldNow = (leases: Lease[]) => leases.filter((l) => l.role === "holder" && !l.old);

/** A line for each held slot of LEASES, one kind's: "  lease N: …". */
export function slotLines(leases: Lease[], { shared, extra, short }: Slots): string[] {
  return heldNow(leases)
    .filter((h) => h.slot! <= shared + extra + short)
    .map((l) => {
      const own =
        l.slot! > shared + extra ? " (short checks' own)" : l.slot! > shared ? " (load-free extra)" : "";
      const joined = leases.filter((j) => j.role === "joiner" && j.slot === l.slot && j.alive).length;
      const line = leaseLine(l);
      const says = !l.alive
        ? `stale, ${line} isn't running (the next taker takes it over)`
        : joined
          ? `${line}, with ${joined} more taker(s) of its worktree joined`
          : line;
      return `  lease ${l.slot}${own}: ${says}`;
    });
}

/** A line for each live holder of LEASES in the kind's old folder. */
export const oldHolderLines = (leases: Lease[]): string[] =>
  leases
    .filter((l) => l.role === "holder" && l.old && l.alive)
    .map((l) => `  old path (${l.path}): ${leaseLine(l)}, counted until that worktree syncs`);

/** KIND's lines: how many of each sort of slot are held, then a line a lease. */
function kindLines(kind: string, slots: Slots, leases: Lease[]): string[] {
  const { shared, extra, short } = slots;
  const within = (from: number, to: number) =>
    heldNow(leases).filter((l) => l.slot! > from && l.slot! <= to).length;
  const lines = [`${kind} leases: ${within(0, shared)} of ${shared} held`];
  const extras = within(shared, shared + extra);
  if (extras)
    lines.push(
      `${kind} leases taken while the load left cores free (load-free extras): ${extras} of ${extra} held`,
    );
  const shorts = within(shared + extra, Infinity);
  if (shorts) lines.push(`${kind} leases for short checks: ${shorts} of ${short} held`);
  return [...lines, ...slotLines(leases, slots), ...oldHolderLines(leases)];
}

/** Each kind's count at PLACE, then a line for each of its leases. KINDS: the file declaring the kinds; ONLY: those to print (default: every kind). */
export function holderLines(
  place: Place,
  { kinds, only, env = process.env }: { kinds: string; only?: string[]; env?: NodeJS.ProcessEnv },
): string[] {
  const declared = readKinds(kinds);
  const leases = listLeases(place, { kinds, only, env });
  return (only ?? kindsUnder(rootOf(place, env), Object.keys(declared))).flatMap((k) =>
    kindLines(
      k,
      kindSlots(k, declared[k], env),
      leases.filter((l) => l.kind === k),
    ),
  );
}
