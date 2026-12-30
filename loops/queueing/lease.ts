// The lease commands' own process (RISA-4798), started by loops/lease.sh; the door never imports it.
// Each command takes --main <the project's main checkout>, whose leases are the machine's
// (shared/lease-root.ts) unless --root <folder> says others, and --kinds <the file declaring the kinds>. A take is for
// the process --pid P, which outlives this one: nothing here runs while a lease is held.
//
//   node loops/queueing/lease.ts take KIND <who> <take>
//     waits its turn and takes a lease; prints what it got, a key=value line each: n, path, joined=1,
//     queued=1, slots (the shared ones), cores (those the load leaves free). Exit 75: refused
//   node loops/queueing/lease.ts quiet KIND <who> <take>
//     the same for a quiet run: its mark first, then the take, then the wait for a quiet machine; adds
//     load (what it starts at) and quiet=1 or 0. --off: no lease, the wait alone
//   node loops/queueing/lease.ts release KIND [N] --pid P [--since MS] [--marks]
//     lets go of P's lease N, or of all it has or joined (since MS); --marks: and its marks beside them.
//     Prints a line for each it let go of
//   node loops/queueing/lease.ts give KIND N --pid P
//     lets go of P's lease N while P runs on, recorded as running without one. Exit 1: not P's
//   node loops/queueing/lease.ts mark KIND <who> --why W      P runs without a lease; prints the mark's folder
//   node loops/queueing/lease.ts label KIND N <who>           P's lease N is for LABEL now. Exit 3: not P's
//   node loops/queueing/lease.ts slots KIND                   how many shared slots it has
//   node loops/queueing/lease.ts cores                        the cores every load bound here is counted by
//   node loops/queueing/lease.ts holders [KIND…]
//     each kind's count, then who holds each of its leases (default: every kind)
//   node loops/queueing/lease.ts wait KIND --worktree W --timeout S [--since MS]
//     until WORKTREE's leases of KIND are gone, then what its run recorded (wait-for.ts)
//
// <who>: --pid P [--cmd C] --worktree W --label L. <take>: --parent P --since MS (epoch, when the
// caller began) --small-under S --pass S [--wait S] [--expect S] [--group G] [--priority]
// [--load-run] [--beat FILE] (lease-take.ts, Take).
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleepFor } from "node:timers/promises";
import { parseArgs } from "node:util";
import { isMain } from "../shared/is-main.mjs";
import { leaseRoot } from "../shared/lease-root.ts";
import { processLive } from "../shared/live.ts";
import { holderLines } from "./holder-lines.ts";
import { kindDirs, kindPollMs, kindSlots, readKinds } from "./kinds.ts";
import { freeCores, readMachine } from "./lease-admit.ts";
import {
  linesOf,
  nameFile,
  numberOf,
  readFields,
  recordText,
  slotsIn,
  writeHolder,
  writeRecord,
} from "./lease-files.ts";
import { markQuiet, markUnleased } from "./lease-marks.ts";
import type { Who } from "./lease-marks.ts";
import { takeLease } from "./lease-take.ts";
import type { Take } from "./lease-take.ts";
import { leaseLine, letGo, listLeases } from "./leases.ts";
import type { Place } from "./leases.ts";
import { quietBounds, quietWait } from "./quiet.ts";
import { waitFor } from "./wait-for.ts";

const USAGE =
  "usage: lease.ts take|quiet|release|give|mark|label|slots|cores|holders|wait KIND … --main <main checkout> --kinds <file> (the head of loops/queueing/lease.ts)";
/** A refused turn's exit, and nothing else's. */
const REFUSED = 75;
const env = process.env;

const TEXT = { type: "string" } as const;
const FLAG = { type: "boolean" } as const;
const OPTIONS = {
  ...{
    main: TEXT,
    root: TEXT,
    kinds: TEXT,
    worktree: TEXT,
    timeout: TEXT,
    since: TEXT,
    pid: TEXT,
    cmd: TEXT,
  },
  ...{ label: TEXT, why: TEXT, parent: TEXT, wait: TEXT, expect: TEXT, group: TEXT, beat: TEXT },
  ...{ "small-under": TEXT, pass: TEXT, priority: FLAG, "load-run": FLAG, off: FLAG, marks: FLAG },
};

/** The signals that end a take, and the exit each gives. */
const STOPS = { SIGTERM: 143, SIGHUP: 129, SIGINT: 130 } as const;

/** Runs WORK, stopped by a signal: its answer, or the signal's exit once it has let go of all it had. */
async function stoppable(work: (stopped: AbortSignal) => Promise<number>): Promise<number> {
  const stop = new AbortController();
  let code: number | null = null;
  for (const [signal, exit] of Object.entries(STOPS))
    process.on(signal, () => {
      code ??= exit;
      stop.abort();
    });
  try {
    return await work(stop.signal);
  } catch (e) {
    if (code !== null) return code;
    throw e;
  }
}

/** Prints VALUES, a key=value line each that has one. */
const answer = (values: Record<string, string | number | null>) => process.stdout.write(recordText(values));

async function main(args: string[]): Promise<number> {
  const { values: o, positionals } = parseArgs({ args, allowPositionals: true, options: OPTIONS });
  const [command, kind, ...more] = positionals;
  const { main, kinds } = o;
  const root = o.root ?? (main === undefined ? "" : leaseRoot(main, env));
  if (!root || !kinds) throw new Error(USAGE);
  const place = { main: main ?? "", root };
  if (command === "holders") {
    const only = kind ? [kind, ...more] : undefined;
    console.log(holderLines(place, { kinds, only }).join("\n"));
    return 0;
  }
  if (command === "cores") {
    console.log(readMachine(env).cores);
    return 0;
  }
  if (!kind) throw new Error(USAGE);
  const declared = readKinds(kinds)[kind];
  if (command === "slots") {
    console.log(kindSlots(kind, declared).shared);
    return 0;
  }
  if (command === "wait") {
    if (!o.worktree || !o.timeout) throw new Error(USAGE);
    const since = o.since ? Number(o.since) : Date.now();
    return waitFor({
      main,
      root,
      kinds,
      kind,
      worktree: o.worktree,
      timeoutMs: Number(o.timeout) * 1000,
      since,
    });
  }

  const pid = numberOf(o.pid);
  if (!pid) throw new Error(USAGE);
  const { dir } = kindDirs(root, kind, declared);
  const [slot] = more;
  /** Lets go of the lease in slot N, saying what came of it; it goes even if its group's mutex can't be had. */
  const release = (n: string) => {
    const path = join(dir, n);
    const held = readFields(path);
    const own = numberOf(held?.pid) === pid ? held : readFields(join(path, "joined", String(pid)));
    if (!own || (o.since && Number(own.started) < Math.floor(Number(o.since) / 1000))) return;
    const went = letGo({ path, pid }, { busy: "go" });
    if (went === "handed") console.log(`Handed ${kind} lease ${n} to a taker that joined it.`);
    else if (went === "removed") console.log(`Released ${kind} lease ${n}.`);
    else console.log(`Left ${kind} lease ${n} to its holder.`);
  };
  if (command === "release") {
    if (o.marks)
      for (const at of [".waiting", ".unleased", ".quiet"])
        rmSync(join(dir, at, String(pid)), { recursive: true, force: true });
    for (const n of slot ? [slot] : slotsIn(dir)) release(n);
    return 0;
  }
  if (command === "give") {
    if (!slot) throw new Error(USAGE);
    const lines = linesOf(nameFile(join(dir, slot)));
    if (!lines || numberOf(readFields(join(dir, slot))?.pid) !== pid) {
      console.error(`lease give: ${kind} lease ${slot} isn't pid ${pid}'s; nothing given`);
      return 1;
    }
    // Its record without a lease first, so nobody waiting for it sees it gone between the two.
    const kept = lines.filter((l) => l && !/^(expect|group)=/.test(l));
    writeRecord(join(dir, ".unleased", String(pid)), `${kept.join("\n")}\n`);
    release(slot);
    return 0;
  }
  if (command === "label") {
    const path = join(dir, slot ?? "");
    const was = readFields(path);
    if (!slot || o.label === undefined) throw new Error(USAGE);
    return was && writeHolder(path, pid, recordText({ ...was, check: o.label })) ? 0 : 3;
  }

  if (!o.worktree || o.label === undefined) throw new Error(USAGE);
  const who: Who = { pid, cmd: o.cmd, worktree: o.worktree, main, label: o.label };
  if (command === "mark") {
    console.log(markUnleased({ ...who, root, kinds, kind }, o.why ?? "no lease"));
    return 0;
  }
  if (command !== "take" && command !== "quiet") throw new Error(USAGE);
  const [since, parent, smallUnder, passSecs] = [o.since, o.parent, o["small-under"], o.pass].map(Number);
  if (![since, parent, smallUnder, passSecs].every(Number.isFinite)) throw new Error(USAGE);
  const want: Take = {
    ...{ ...who, root, kinds, kind, group: o.group ?? null, priority: !!o.priority },
    ...{ expect: numberOf(o.expect), loadRun: !!o["load-run"], beat: o.beat },
    ...{ since: since!, parent: parent!, smallUnder: smallUnder!, passSecs: passSecs! },
    waitSecs: o.wait ? Number(o.wait) : null,
  };
  return stoppable(async (stopped) => {
    const bounds = command === "quiet" ? quietBounds(env, readMachine(env).cores) : null;
    if (bounds) want.quiet = markQuiet({ ...who, root, kinds, kind }, bounds.near);
    let path = "";
    let ready = false; // its mark stays for its command, and goes with any other end
    try {
      const taken = o.off ? null : await takeLease(want, stopped);
      if (!taken && !o.off) return REFUSED;
      path = taken?.path ?? "";
      const flags = { joined: taken?.joined ? 1 : null, queued: taken?.queued ? 1 : null };
      const got = { n: taken?.slot ?? null, path, ...flags, slots: kindSlots(kind, declared).shared };
      if (!bounds) {
        answer({ ...got, cores: freeCores(readMachine(env)) });
        return 0;
      }
      // Told before the wait: the caller lets go of the lease whatever ends it.
      answer(got);
      const { load, quiet } = await quietWait({
        ...{ kind, bounds, cores: readMachine(env).cores, since: want.since, pollMs: kindPollMs(kind) },
        readLoad: () => readMachine(env).load,
        holders: () => otherHolders(place, kinds, path, pid),
        sleep: async (ms) => {
          await sleepFor(ms, undefined, { signal: stopped });
          if (!processLive(want.parent)) throw new Error("the process the take was for is gone");
        },
      });
      // From here to its end its hold stands whatever the load: its own work raises it.
      writeFileSync(join(want.quiet!, "running"), "");
      answer({ load, quiet: quiet ? 1 : 0, cores: freeCores(readMachine(env)) });
      ready = true;
      return 0;
    } catch (e) {
      if (path) letGo({ path, pid }, { busy: "go" });
      throw e;
    } finally {
      if (want.quiet && !ready) rmSync(want.quiet, { recursive: true, force: true });
    }
  });
}

/** The live leases of every kind but PID's and the one in PATH (empty: none), a line each. */
function otherHolders(place: Place, kinds: string, path: string, pid: number): string[] {
  const leases = listLeases(place, { kinds }).filter(
    (l) => l.pid !== pid && (!path || (l.path !== path && !l.path.startsWith(`${path}/`))),
  );
  const joined = (l: { kind: string; slot: number | null }) =>
    leases.some((j) => j.role === "joiner" && j.alive && j.kind === l.kind && j.slot === l.slot);
  return leases
    .filter((l) => l.role === "holder" && !l.old && (l.alive || joined(l)))
    .map((l) => leaseLine(l));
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
