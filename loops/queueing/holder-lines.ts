// Who holds each lease, in the lines `lease holders` and `risa status` print (RISA-4798).
import { kindSlots, readKinds } from "./kinds.ts";
import { kindsUnder, leaseLine, listLeases } from "./leases.ts";
import type { Lease } from "./leases.ts";

type Slots = ReturnType<typeof kindSlots>;

/** KIND's lines: how many of each sort of slot are held, then a line a lease. */
function kindLines(kind: string, { shared, extra, short }: Slots, leases: Lease[]): string[] {
  const holders = leases.filter((l) => l.role === "holder");
  const [old, held] = [holders.filter((l) => l.old), holders.filter((l) => !l.old)];
  const within = (from: number, to: number) => held.filter((l) => l.slot! > from && l.slot! <= to).length;
  const lines = [`${kind} leases: ${within(0, shared)} of ${shared} held`];
  const extras = within(shared, shared + extra);
  if (extras)
    lines.push(
      `${kind} leases taken while the load left cores free (load-free extras): ${extras} of ${extra} held`,
    );
  const shorts = within(shared + extra, Infinity);
  if (shorts) lines.push(`${kind} leases for short checks: ${shorts} of ${short} held`);
  for (const l of held.filter((h) => h.slot! <= shared + extra + short)) {
    const own =
      l.slot! > shared + extra ? " (short checks' own)" : l.slot! > shared ? " (load-free extra)" : "";
    const joined = leases.filter((j) => j.role === "joiner" && j.slot === l.slot && j.alive).length;
    const line = leaseLine(l);
    const says = !l.alive
      ? `stale, ${line} isn't running (the next taker takes it over)`
      : joined
        ? `${line}, with ${joined} more taker(s) of its worktree joined`
        : line;
    lines.push(`  lease ${l.slot}${own}: ${says}`);
  }
  for (const l of old.filter((o) => o.alive))
    lines.push(`  old path (${l.path}): ${leaseLine(l)}, counted until that worktree syncs`);
  return lines;
}

/** Each kind's count under ROOT, then a line for each of its leases. KINDS: the file declaring the kinds; ONLY: those to print (default: every kind). */
export function holderLines(root: string, { kinds, only }: { kinds: string; only?: string[] }): string[] {
  const declared = readKinds(kinds);
  const leases = listLeases(root, { kinds, only });
  return (only ?? kindsUnder(root, Object.keys(declared))).flatMap((k) =>
    kindLines(
      k,
      kindSlots(k, declared[k]),
      leases.filter((l) => l.kind === k),
    ),
  );
}
