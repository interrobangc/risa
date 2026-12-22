// The lease commands' own process (RISA-4798), started by loops/lease.sh; the door never imports it.
// Each command takes --root <lease root> and --kinds <the file declaring the kinds>.
//
//   node loops/queueing/lease.ts holders [KIND…]
//     each kind's count, then who holds each of its leases (default: every kind)
//   node loops/queueing/lease.ts wait KIND --worktree W --timeout S [--since MS]
//     until WORKTREE's leases of KIND are gone, then what its run recorded (wait-for.ts); the
//     timeout counts from MS (epoch), when the caller began
//   node loops/queueing/lease.ts behind KIND --say first|again|end [--pid P --pass S …]
//     for a take that waits as process P: who holds the leases and, but at its end, what it waits
//     behind, on stderr; the expected wait in seconds on stdout, nothing when it's unknown. What
//     the take knows of itself: --quiet, --over, --short, --open N, --load X100 --cores N
//     (estimate.ts, Standing); --pass: the age bound
import { parseArgs } from "node:util";
import { isMain } from "../shared/is-main.mjs";
import { estimate } from "./estimate.ts";
import { holderLines, oldHolderLines, slotLines } from "./holder-lines.ts";
import { kindExpect, kindSlots, readKinds } from "./kinds.ts";
import type { Kind } from "./kinds.ts";
import { loadRunsFull } from "./lease-queue.ts";
import { listLeases } from "./leases.ts";
import type { Lease } from "./leases.ts";
import { askOwner } from "./owner-command.ts";
import { waitFor } from "./wait-for.ts";

const USAGE =
  "usage: lease.ts holders [KIND…] | wait KIND --worktree W --timeout S | behind KIND --say first|again|end; each with --root <lease root> --kinds <file>";

/** What the owner of KINDS' KIND says the usual seconds of each of LEASES are, by its label; null for one it doesn't know. */
function usualSecs(kinds: string, kind: Kind, leases: Lease[]): (number | null)[] {
  if (!kind.usual) return leases.map(() => null);
  // "--": a label is the taker's own words, and never an option.
  const { out, code } = askOwner(kinds, kind.usual, ["--", ...leases.map((l) => l.label)]);
  const lines = code === 0 ? out.split("\n") : [];
  return leases.map((_, i) => (/^\d+$/.test(lines[i] ?? "") ? Number(lines[i]) : null));
}

async function main(args: string[]): Promise<number> {
  const { values: o, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      root: { type: "string" },
      kinds: { type: "string" },
      worktree: { type: "string" },
      timeout: { type: "string" },
      since: { type: "string" },
      say: { type: "string" },
      pid: { type: "string" },
      pass: { type: "string" },
      quiet: { type: "boolean" },
      over: { type: "boolean" },
      short: { type: "boolean" },
      open: { type: "string" },
      load: { type: "string" },
      cores: { type: "string" },
    },
  });
  const [command, kind, ...more] = positionals;
  const { root, kinds } = o;
  if (!root || !kinds) throw new Error(USAGE);
  if (command === "holders") {
    const only = kind ? [kind, ...more] : undefined;
    console.log(holderLines(root, { kinds, only }).join("\n"));
    return 0;
  }
  if (!kind) throw new Error(USAGE);
  if (command === "wait" && o.worktree && o.timeout) {
    const since = o.since ? Number(o.since) : Date.now();
    return waitFor({ root, kinds, kind, worktree: o.worktree, timeoutMs: Number(o.timeout) * 1000, since });
  }
  if (command !== "behind" || !o.say) throw new Error(USAGE);

  const declared = readKinds(kinds)[kind] ?? {};
  const slots = kindSlots(kind, declared);
  const leases = listLeases(root, { kinds, only: [kind] });
  const lines = slotLines(leases, slots);
  if (o.say === "first") lines.push(...oldHolderLines(leases));
  if (o.say === "end") {
    if (lines.length) console.error(lines.join("\n"));
    return 0;
  }
  const me = leases.find((l) => l.role === "waiter" && l.pid === Number(o.pid));
  if (!me) throw new Error(`no process ${o.pid} waits for a ${kind} lease`);
  const { line, secs } = estimate(leases, me, {
    slots,
    standing: {
      quiet: o.quiet,
      over: o.over,
      short: o.short,
      open: Number(o.open ?? 0),
      load: o.load && o.cores ? { x100: Number(o.load), cores: Number(o.cores) } : null,
    },
    rule: {
      passSecs: Number(o.pass),
      expectSecs: kindExpect(kind),
      loadFull: loadRunsFull(leases, slots.shared),
      now: Date.now(),
    },
    usual: (unsaid) => usualSecs(kinds, declared, unsaid),
  });
  console.error([...lines, line].join("\n"));
  if (secs !== null) console.log(secs);
  return 0;
}

if (isMain(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (e) {
    // Never 75, a refused turn's.
    console.error(`lease: ${(e as Error).message}`);
    process.exitCode = 1;
  }
}
