// Taking a lease (RISA-4798), on the core: the leases' declaration of it. A take marks itself in the
// queue, then tries each poll, in one process that ends once it has the lease or gives up; the
// lease is recorded for the process it takes it for, which outlives it.
//
// - Order: lease-queue.ts. What is open to a take: lease-admit.ts. Who is alive: leases.ts.
// - A slot is a folder, and making it is the exclusive act. The record is written into it next, and
//   the queue read again: a waiter that marked itself between the look and the claim is still ahead,
//   so the slot is given back (RISA-3706).
// - A lease whose holder is dead is freed by the first waiter to see it, whatever its place, and the
//   slot then goes by the queue (RISA-1486).
// - One taker per group (RISA-1784): a take whose group holds a lease of the kind joins it rather
//   than take a second slot, and one whose group already waits waits with it. A take of no group is
//   grouped with nobody. The look, the claim and the join are under the group's mutex.
// - At its time limit a take is refused, never let through.
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleepFor } from "node:timers/promises";
import { minSecs } from "../shared/age.ts";
import { processLive } from "../shared/live.ts";
import { mustYield, waitTurn } from "./core.ts";
import { estimate } from "./estimate.ts";
import { oldHolderLines, slotLines } from "./holder-lines.ts";
import { kindDirs, kindExpect, kindPollMs, kindSlots, kindWait, readKinds, waitVar } from "./kinds.ts";
import { freeCores, freeSlots, loadText, openTo, readMachine, standInsOpen } from "./lease-admit.ts";
import type { Machine, Open, Slots, Taker } from "./lease-admit.ts";
import {
  Processes,
  dropMutex,
  dropOwnedMutex,
  groupMutex,
  makeDir,
  makeOrKeep,
  nameFile,
  numberOf,
  readFields,
  recordText,
  takeMutex,
  takeOwnedMutex,
  testMarker,
  testPause,
  writeHolder,
  writeRecord,
} from "./lease-files.ts";
import type { Env } from "./lease-files.ts";
import { ownRecord, resultsFrom } from "./lease-marks.ts";
import type { Who } from "./lease-marks.ts";
import { loadRunsFull } from "./lease-queue.ts";
import { dropDeadMarks, dropStale, leaseLine, listLeases } from "./leases.ts";
import type { Lease } from "./leases.ts";
import { usualSecs } from "./owner-command.ts";

export type Take = Who & {
  root: string;
  /** the file declaring the kinds */
  kinds: string;
  kind: string;
  /** takes of one group in one project share a lease and a place in the queue; null: none */
  group: string | null;
  /** a landing's, ahead of every other */
  priority: boolean;
  /** the seconds it is expected to hold the lease */
  expect: number | null;
  loadRun: boolean;
  /** a take expected to hold its lease less than this many seconds is small */
  smallUnder: number;
  /** a waiter that has waited this long is passed by no later one */
  passSecs: number;
  /** null: the kind's own */
  waitSecs: number | null;
  /** when the caller began, epoch ms: the limit counts from here */
  since: number;
  /** the caller's own process: once it is gone, so is the take */
  parent: number;
  /** a file each poll writes "<pid> <kind> <seconds waited>" to, so its reader knows this is a wait, not silence (RISA-1209) */
  beat?: string;
  /** it is a quiet run, with this mark (markQuiet) */
  quiet?: string;
  env?: Env;
};

/** A lease taken: its slot and folder. */
export type Taken = {
  slot: number;
  path: string;
  /** the group's lease was another's: joined, not taken */
  joined: boolean;
  /** it waited in the queue, so its slot was freed by another (RISA-2611) */
  queued: boolean;
};

const SHORT_PAUSE_MS = 50;
/** How long a take tries for the load runs' mutex, or another group's, before it goes on without. */
const MUTEX_WAIT_MS = 5_000;
/** A wait is estimated again this long past its estimate, or sooner (reestimateSecs), at most. */
const GRACE_SECS = 60;

/** The epoch time in nanoseconds, to the microsecond: a queue key, as text (past what a number holds). */
const orderNow = (): string =>
  `${Math.trunc((performance.timeOrigin + performance.now()) * 1000)}`.padEnd(19, "0");

/** A round's end: the lease, a refusal in words, "again" for another look at once, or null to wait a poll. */
type Round = Taken | { refused: string } | "again" | null;

/**
 * Takes the lease WANT asks for, waiting its turn; null when it was refused at its limit, which it
 * says. STOPPED ends the wait: the take lets go of all it had, a slot included, and throws. SAY: a
 * line for the taker.
 */
export async function takeLease(
  want: Take,
  stopped: AbortSignal,
  say: (line: string) => void = console.error,
): Promise<Taken | null> {
  const { root, kinds, kind, pid, group, priority, loadRun, env = process.env } = want;
  const declared = readKinds(kinds)[kind] ?? {};
  const { dir } = kindDirs(root, kind, declared, env);
  const slots: Slots = kindSlots(kind, declared, env);
  const last = slots.shared + slots.extra;
  const waitSecs = want.waitSecs ?? kindWait(kind, declared, env);
  const processes = new Processes();
  const record = ownRecord(want, kind, processes);
  const waitedMs = () => Date.now() - want.since;
  const waitedText = () => minSecs(Math.floor(waitedMs() / 1000));
  const inTime = () => waitedMs() < waitSecs * 1000;
  const sleep = (ms: number) => sleepFor(ms, undefined, { signal: stopped });
  /** Throws once the take is to end: it was told to, or its caller is gone. */
  const checkStopped = () => {
    stopped.throwIfAborted();
    if (!processLive(want.parent)) throw new Error("the process the take was for is gone");
  };

  mkdirSync(dir, { recursive: true });
  // All the take holds, let go of at its end.
  const markPath = join(dir, ".waiting", String(pid));
  let claimed: string | null = null;
  let joinedPath: string | null = null;
  let groupHeld: string | null = null;
  let ownedHeld: string | null = null;
  const unlock = () => {
    if (ownedHeld) dropOwnedMutex(ownedHeld);
    if (groupHeld) dropMutex(groupHeld);
    ownedHeld = groupHeld = null;
  };
  const unmark = () => rmSync(markPath, { recursive: true, force: true });

  const order = orderNow();
  /** Marks the take in the queue; TAKING: in its first try, so nobody's waiter ahead yet. */
  const mark = (taking: boolean) => {
    const what = priority
      ? "a landing's check, waiting for a lease ahead of slice checks"
      : "waiting for a lease";
    const flags = { priority: priority ? 1 : null, expect: want.expect, group, load: loadRun ? 1 : null };
    writeRecord(
      markPath,
      recordText({ ...record(` (${what})`), order, ...flags, taking: taking ? 1 : null }),
    );
  };
  testPause("mark", env);
  mark(true);

  const me: Lease = {
    ...{ role: "waiter", kind, slot: null, path: markPath, old: false, recorded: true },
    ...{
      worktree: want.worktree,
      project: null,
      label: want.label,
      pid,
      started: null,
      expect: want.expect,
      group,
    },
    ...{ from: null, order: [Number(order.slice(0, -9)), Number(order.slice(-9))], priority },
    ...{ taking: false, loadRun, near: null, alive: true },
  };
  const small = want.expect !== null && want.expect < want.smallUnder;
  const taker: Taker = {
    ...{ me, small, smallUnder: want.smallUnder, passSecs: want.passSecs },
    ...{
      quiet: null,
      within: numberOf(env.RISA_LEASE_QUIET_RUN),
      expectSecs: kindExpect(kind, declared, env),
    },
  };

  /** Everyone on the kind's leases now but this take's own marks. */
  const look = (): Lease[] => {
    const all = listLeases(
      { main: want.main ?? "", root },
      { kinds, only: [kind], quiet: true, processes, env },
    );
    if (want.quiet) taker.quiet = all.find((l) => l.path === want.quiet) ?? taker.quiet;
    dropDeadMarks(all.filter((l) => l.role === "quiet"));
    return all.filter((l) => l.path !== markPath && l.path !== want.quiet);
  };

  /** Whether L is the take's group's: a group is one project's. */
  const inGroup = (l: Lease) => l.group === group && !l.project;

  /** Gives back the slot just made. */
  const giveBack = () => {
    // The record first: a folder with none is "being taken", never this take's still.
    if (claimed) {
      rmSync(nameFile(claimed), { force: true });
      rmSync(claimed, { recursive: true, force: true });
    }
    claimed = null;
  };

  /**
   * Claims the first free slot of LEASES numbered FROM to TO: its number, null when others have
   * them all, or "again" when FIRSTNOW finds a waiter ahead after all.
   */
  const claim = async (
    leases: Lease[],
    from: number,
    to: number,
    firstNow: (leases: Lease[]) => Lease | null,
  ): Promise<number | "again" | null> => {
    for (const n of freeSlots(leases, from, to)) {
      const path = join(dir, String(n));
      if (!makeDir(path)) continue;
      claimed = path;
      const marker = testMarker("claim", env);
      if (marker) {
        writeFileSync(marker, "");
        await sleep(30_000);
      }
      testPause("write", env);
      const text = recordText({ ...record(), expect: want.expect, group, load: loadRun ? 1 : null });
      if (!writeHolder(path, pid, text)) {
        claimed = null; // another's now, its folder with it (B-867)
        continue;
      }
      // Who marked itself between the look and the claim is ahead still; who does so from now on isn't.
      if (!mustYield(firstNow(look()) ? 1 : 0)) return n;
      giveBack();
      return "again";
    }
    return null;
  };

  /** Tries for a mutex with TRY for a while, once at least; false when another kept it. */
  const insist = async (attempt: () => boolean): Promise<boolean> => {
    for (const end = Date.now() + MUTEX_WAIT_MS; !attempt();) {
      checkStopped();
      if (Date.now() >= end || !inTime()) return false;
      await sleep(SHORT_PAUSE_MS);
    }
    return true;
  };

  /** Frees HELD, a dead holder's, to its live joiner first. */
  const takeOver = async (held: Lease) => {
    if (!existsSync(held.path)) return;
    let busy = false;
    const attempt = () => {
      busy = false;
      const went = dropStale(held.path, { groupWaitMs: 0, held: groupHeld, busy: () => (busy = true) });
      if (went === "handed")
        say(`Handing stale ${kind} lease ${held.slot} to a live taker that joined it: ${leaseLine(held)}.`);
      if (went === "removed")
        say(`Taking over stale ${kind} lease ${held.slot}: ${leaseLine(held)} isn't running.`);
      return !busy;
    };
    await insist(attempt);
    processes.fresh(pid);
  };

  /** Joins HELD, the group's lease; null when it went meanwhile. One handed to this take meanwhile is its own. */
  const joinHeld = (held: Lease): Taken | null => {
    const mine = () => numberOf(readFields(held.path)?.pid) === pid;
    const taken = { slot: held.slot!, path: held.path, queued: announced };
    if (mine()) return { ...taken, joined: false };
    makeOrKeep(join(held.path, "joined"));
    const mineIn = join(held.path, "joined", String(pid));
    if (!makeOrKeep(mineIn)) return null;
    joinedPath = mineIn;
    writeRecord(mineIn, recordText({ ...record(), load: loadRun ? 1 : null }));
    // Read once the record is in: a holder letting go from now on sees it and hands the lease on.
    if (mine()) {
      joinedPath = null;
      return { ...taken, joined: false };
    }
    const still = look().find((l) => l.role === "holder" && l.path === held.path);
    if (still?.alive && inGroup(still)) return { ...taken, joined: true };
    rmSync(mineIn, { recursive: true, force: true });
    joinedPath = null;
    return null;
  };

  let announced = false;
  /** The group's waiter this take waits with. */
  let withWaiter: string | null = null;
  let lastRound = false;
  let loadBusy = false;
  const toldOf = new Set<"over" | "quiet" | "priority">();
  const once = (what: "over" | "quiet" | "priority", line: string) => {
    if (!toldOf.has(what)) say(line);
    toldOf.add(what);
  };
  let estimated: number | null = null;
  let estimateAt: number | null = null;

  /** Says who holds the leases and, but at the END, what this take waits behind, keeping the expected wait. */
  const tellBehind = (when: "first" | "again" | "end", machine: Machine, open?: Open) => {
    const leases = look();
    const lines = slotLines(leases, slots);
    if (when === "first") lines.push(...oldHolderLines(leases));
    if (when === "end" || !open) {
      if (lines.length) say(lines.join("\n"));
      return;
    }
    // The tests' roots stand for no machine's load unless they give one.
    const load = env.RISA_LEASE_ROOT && !env.RISA_LEASE_LOAD ? null : machine.load;
    const { line, secs } = estimate([...leases, me], me, {
      slots,
      standing: {
        ...{ quiet: !!want.quiet, over: open.over, short: open.short },
        open: standInsOpen(leases, slots, me, machine),
        load: load === null ? null : { x100: load, cores: machine.cores },
      },
      rule: {
        ...{ passSecs: want.passSecs, expectSecs: taker.expectSecs },
        ...{ loadFull: loadRunsFull(leases, slots.shared), now: Date.now() },
      },
      usual: (unsaid) => usualSecs(kinds, declared, unsaid, say),
    });
    say([...lines, line].join("\n"));
    estimated = secs;
  };

  /** What a take of slot N, open for WHY, says of it; null: nothing. */
  const tookLine = (n: number, why: "shared" | "cores" | "stand-in" | "short", machine: Machine) => {
    const { shared } = slots;
    const after = announced ? `, after waiting ${waitedText()}` : "";
    if (why === "shared") return announced ? `Took ${kind} lease ${n} of ${shared} after waiting ${waitedText()}.` : null; // prettier-ignore
    if (why === "short")
      return `The ${shared} shared ${kind} leases are taken or queued for; as a short check (usual ${minSecs(want.expect!)}, under ${minSecs(want.smallUnder)}), took ${kind} lease ${n}, the short checks' own${after}.`;
    if (why === "stand-in")
      return `The ${shared} shared ${kind} leases are taken, a load run among them, and the 1-minute load ${loadText(machine.load!)} is within the light load gate's limit: took load-free ${kind} slot ${n}, standing in for the load run${after}.`;
    return `The ${shared} shared ${kind} leases are taken${loadRun ? " or kept for checks" : ""} and the 1-minute load leaves ${freeCores(machine)} of ${machine.cores} cores free: took load-free ${kind} slot ${n}${after}.`;
  };

  /** Why a take that waits does, as it says first. */
  const waitLine = (open: Open, anyFree: boolean) => {
    const upTo = `(up to ${minSecs(waitSecs)}):`;
    const { shared } = slots;
    if (open.over) {
      toldOf.add("over");
      return `Load runs hold all the shared ${kind} leases they may (${shared - 1} of ${shared}; the rest stays for checks); this load run waits for one of them to end, and checks go ahead of it meanwhile ${upTo}`;
    }
    if (open.quiet) {
      toldOf.add("quiet");
      return `A quiet run holds new ${kind} takes off while it waits for a quiet machine and runs; waiting behind it ${upTo.slice(0, -1)}: ${leaseLine(open.quiet)}`;
    }
    if (anyFree)
      return open.first?.priority
        ? `A ${kind} lease is free, but a landing's check waits for it; waiting behind it ${upTo}`
        : `A ${kind} lease is free, but an earlier waiter is ahead in the queue; waiting behind it ${upTo}`;
    if (priority)
      return `All ${shared} ${kind} leases are taken; waiting as a landing's check, ahead of slice checks ${upTo}`;
    if (open.short)
      return `All ${shared} ${kind} leases are taken, and the ${slots.short} kept for short checks too; waiting as a short check ${upTo}`;
    return `All ${shared} ${kind} leases are taken; waiting ${upTo}`;
  };

  const beat = () => {
    if (!want.beat) return;
    const tmp = `${want.beat}.${process.pid}`;
    try {
      writeFileSync(tmp, `${pid} ${kind} ${Math.floor(waitedMs() / 1000)}\n`);
      renameSync(tmp, want.beat);
    } catch (e) {
      say(`lease: can't write the wait's beat to ${want.beat}: ${(e as Error).message}`);
      want.beat = undefined;
    }
  };

  /** Has the lease in slot N: records where the run's results start, and leaves the queue. */
  const settle = (n: number, line: string | null): Taken => {
    unmark();
    unlock();
    const from = resultsFrom(kinds, kind, say);
    if (from !== undefined) {
      const text = { ...record(), from, expect: want.expect, group, load: loadRun ? 1 : null };
      writeHolder(claimed!, pid, recordText(text));
    }
    if (line) say(line);
    return { slot: n, path: claimed!, joined: false, queued: announced };
  };

  /** One look at the queue, with a claim when a slot is open to this take. */
  const round = async (): Promise<Round> => {
    checkStopped();
    processes.fresh(pid);
    if (group) {
      const mutex = groupMutex(dir, group);
      while (!takeMutex(mutex)) {
        checkStopped();
        if (!inTime()) return { refused: "; another take of its worktree held the group's lock." };
        await sleep(SHORT_PAUSE_MS);
      }
      groupHeld = mutex;
    }
    let leases = look();
    if (group) {
      const held = await groupLease(leases);
      const taken = held && joinHeld(held);
      if (taken) {
        unmark();
        unlock();
        say(
          `${held.worktree} already holds ${kind} lease ${held.slot}: joined it rather than take another slot.`,
        );
        return taken;
      }
      if (held) leases = look();
      const other = withWaiter ? null : groupWaiter(leases);
      if (other) {
        withWaiter = other.path;
        unmark();
        say(`${other.worktree} already waits for a ${kind} lease: waiting with it rather than queue again.`);
      }
      if (withWaiter) {
        unlock();
        if (leases.some((l) => l.path === withWaiter && l.alive)) {
          beat();
          return null;
        }
        // It took a lease, joined next round, or went without one: queue again by this take's own key.
        withWaiter = null;
        mark(!announced);
        return "again";
      }
    }

    const machine = readMachine(env);
    const openNow = (l: Lease[]) => openTo(l, slots, taker, machine);
    // After a claim only the queue counts: a quiet run's mark held this take off before it.
    const firstNow = (l: Lease[]) => waiting(openNow(l).first);
    const shortNow = (l: Lease[]) => waiting(openNow(l).shortFirst);
    let open = openNow(leases);
    let standBusy = false;

    if (!open.first && open.old) {
      const n = await takeCounted(open.old);
      if (typeof n === "number") return settle(n, tookLine(n, "shared", machine));
    }
    if (!open.first && !open.old) {
      loadBusy = false;
      if (loadRun) {
        const mutex = join(dir, ".load-run");
        loadBusy = !(await insist(() => takeOwnedMutex(mutex)));
        if (!loadBusy) ownedHeld = mutex;
        // Read again under it: load runs count and claim one at a time.
        leases = look();
        open = openNow(leases);
      }
      if (!loadBusy && !open.over) {
        const n = await claim(leases, 1, slots.shared, firstNow);
        if (n === "again") return n;
        if (n) return settle(n, tookLine(n, "shared", machine));
      }
      let why = open.extra;
      if (why === "stand-in" && !ownedHeld) {
        const mutex = join(dir, ".stand-in");
        standBusy = !takeOwnedMutex(mutex);
        if (!standBusy) ownedHeld = mutex;
        leases = look();
        why = standBusy ? null : openNow(leases).extra;
      }
      if (why) {
        const n = await claim(leases, slots.shared + 1, last, firstNow);
        if (n === "again") return n;
        if (n) return settle(n, tookLine(n, why, machine));
      }
    }
    if (open.short && !open.shortFirst) {
      const n = await claim(leases, last + 1, last + slots.short, shortNow);
      if (n === "again") return n;
      if (n) return settle(n, tookLine(n, "short", machine));
    }
    unlock(); // the claims are done this round

    const stale = leases.filter((l) => l.role === "holder" && !l.old && !l.alive);
    for (const l of stale) await takeOver(l);
    if (stale.length) leases = look();
    open = openNow(leases); // a dead load run's place is free now
    const free = freeSlots(leases, 1, slots.shared).length > open.old;
    const extraFree = freeSlots(leases, slots.shared + 1, last).length > 0;
    const shortFree = freeSlots(leases, last + 1, last + slots.short).length > 0;
    const freed =
      (free && !open.first && !open.over) ||
      (open.extra === "cores" && !open.first && extraFree) ||
      (open.extra === "stand-in" && !open.first && !standBusy) ||
      (open.short && !open.shortFirst && shortFree);
    // A slot was just freed: take it at once. Past the limit, one last round for it, so a take with no
    // time to wait still gets a stale lease it took over (RISA-3893).
    if (freed) {
      if (inTime()) return "again";
      if (!lastRound) {
        lastRound = true;
        return "again";
      }
      const why = loadBusy
        ? `another load run held the load runs' lock (${join(dir, ".load-run")})`
        : "a free one went to other takers each time";
      return { refused: `; ${why}.` };
    }

    if (!announced) {
      mark(false); // in the queue now: a later taker yields to it
      say(waitLine(open, free));
      tellBehind("first", machine, open);
      announced = true;
      // Said again before a long or unknown estimate ends, so a waiter sees the queue move (RISA-4039).
      const every = reestimateSecs(env);
      estimateAt = Math.min((estimated ?? every) + Math.min(GRACE_SECS, every), every) * 1000;
    }
    if (open.over)
      once("over", `Load runs hold all the shared ${kind} leases they may (${slots.shared - 1} of ${slots.shared}; the rest stays for checks); this load run waits on for one of them to end, and checks go ahead of it meanwhile.`); // prettier-ignore
    if (open.quiet)
      once(
        "quiet",
        `Waiting behind a quiet run, which holds new ${kind} takes off: ${leaseLine(open.quiet)}`,
      );
    if (open.first?.priority) once("priority", `Yielding to a landing's check: ${leaseLine(open.first)}`);
    if (estimateAt !== null && waitedMs() >= estimateAt) {
      const was = estimated === null ? "unknown" : `about ${minSecs(estimated)}`;
      say(`Still waiting after ${waitedText()} (the last estimate: ${was}):`);
      tellBehind("again", machine, open);
      estimateAt = waitedMs() + reestimateSecs(env) * 1000;
    }
    beat();
    return null;
  };

  /** The live lease the take's group holds: one whose holder died with a joiner still running is handed to that joiner first, so it is joined rather than another slot taken. */
  async function groupLease(leases: Lease[]): Promise<Lease | null> {
    const held = (l: Lease) => l.role === "holder" && !l.old && inGroup(l);
    for (const l of leases.filter(held)) {
      if (l.alive) return l;
      if (!leases.some((j) => j.role === "joiner" && j.slot === l.slot && j.alive)) continue;
      await takeOver(l);
      const now = look().find((n) => held(n) && n.path === l.path && n.alive);
      if (now) return now;
    }
    return null;
  }

  /** The waiter of the take's group and class queued before it. None waits with a load run, which its limit may hold back (RISA-2611). */
  function groupWaiter(leases: Lease[]): Lease | null {
    const earlier = (w: Lease) => {
      if (!w.order) return false;
      const by = w.order[0] - me.order![0] || w.order[1] - me.order![1];
      return by < 0 || (by === 0 && (w.pid ?? Infinity) < pid);
    };
    const fits = (w: Lease) => inGroup(w) && w.priority === priority && (!w.loadRun || loadRun);
    return leases.find((w) => w.role === "waiter" && w.alive && fits(w) && earlier(w)) ?? null;
  }

  /** Claims a shared slot while the old folder has holders, under the kind's own mutex, so two takers can't both fill the last place; null when there is none. */
  async function takeCounted(old: number): Promise<number | null> {
    const mutex = join(dir, ".take");
    if (!takeMutex(mutex)) return null;
    try {
      const leases = look();
      const heldNow = slots.shared - freeSlots(leases, 1, slots.shared).length;
      if (heldNow + old >= slots.shared) return null;
      return (await claim(leases, 1, slots.shared, () => null)) as number | null;
    } finally {
      dropMutex(mutex);
    }
  }

  let done = false;
  try {
    const waited = await waitTurn<Taken | { refused: string }>({
      attempt: async () => {
        for (let again = 0; ; again++) {
          const r = await round().finally(unlock);
          if (r !== "again") return r;
          await sleep(again ? SHORT_PAUSE_MS : 0); // a signal gets in, and a slot others race for isn't spun on
        }
      },
      pollMs: kindPollMs(kind, env),
      sleep,
      limitMs: waitSecs * 1000 - waitedMs(),
    });
    if (waited.end === "turn" && !("refused" in waited.turn)) {
      done = true;
      return waited.turn;
    }
    const gaveUp = `Gave up after ${waitedText()} waiting for a ${kind} lease (the limit: --wait, else ${waitVar(kind)})`;
    if (waited.end === "turn" && "refused" in waited.turn) say(`${gaveUp}${waited.turn.refused}`);
    else if (withWaiter) say(`${gaveUp}.`);
    else {
      say(`${gaveUp}. Holders:`);
      tellBehind("end", readMachine(env));
    }
    return null;
  } finally {
    unlock();
    if (!done) {
      giveBack();
      if (joinedPath) rmSync(joinedPath, { recursive: true, force: true });
      unmark();
    }
  }
}

/** LEASE when it is a waiter's mark; null for a quiet run's. */
const waiting = (lease: Lease | null): Lease | null => (lease?.role === "waiter" ? lease : null);

/** The seconds between two estimates of a long wait (RISA-3508). */
const reestimateSecs = (env: Env): number => numberOf(env.RISA_LEASE_REESTIMATE) ?? 300;
