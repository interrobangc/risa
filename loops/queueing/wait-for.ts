// `lease wait` (RISA-4798): until a worktree holds no lease of a kind and waits for none, then what
// its run recorded, in the words of the kind's owner. What a run records, and where, is the owner's:
// its `mark` says where a run's results start, its `results` prints them.
import { minSecs } from "../shared/age.ts";
import { waitTurn } from "./core.ts";
import { kindPollMs, readKinds } from "./kinds.ts";
import type { OwnerCommand } from "./kinds.ts";
import { dropDeadMarks, leaseLine, listLeases } from "./leases.ts";
import type { Lease } from "./leases.ts";
import { askOwner } from "./owner-command.ts";

/** The exits of an owner's `results` command: recorded, recorded and failed, nothing recorded. */
const [RECORDED, FAILED, NONE] = [0, 1, 3];
/** What printResults answers for a command that broke. */
const BROKEN = -1;
/** The exit of a wait given up. */
const REFUSED = 75;

export type WaitFor = {
  root: string;
  /** the file declaring the kinds */
  kinds: string;
  kind: string;
  worktree: string;
  timeoutMs: number;
  /** when the caller began, epoch ms: the timeout counts from here */
  since?: number;
};

/**
 * Where the kind's results end now, by its owner's MARK command. A failed one is never read as 0:
 * an older run's result would pass for this one's (RISA-2000).
 */
function markNow(kinds: string, mark: OwnerCommand): number {
  const { out, code } = askOwner(kinds, mark, []);
  if (code !== 0 || !/^\d+$/.test(out))
    throw new Error(`${mark.join(" ")} gave no mark (exit ${code}): "${out}"`);
  return Number(out);
}

/** Prints what the kind's RESULTS command says with ARGS, and answers its exit; a command that broke says so, never a failed run's. */
function printResults({ kinds, kind }: WaitFor, results: OwnerCommand, args: string[]): number {
  const { out, code } = askOwner(kinds, results, args);
  if (out) console.log(out);
  // Node ends a module that throws with FAILED's exit: a failed run always has words.
  const known = code === RECORDED || code === NONE || (code === FAILED && out);
  if (known) return code;
  console.error(
    `can't tell what the ${kind} recorded: its owner's command, ${results.join(" ")}, failed (exit ${code})`,
  );
  return BROKEN;
}

/** WORKTREE's live holds and waits of the kind. A hold whose holder was killed is its while a taker that joined it runs (RISA-1784). */
function mineNow({ root, kinds, kind, worktree }: WaitFor): Lease[] {
  const leases = listLeases(root, { kinds, only: [kind], unleased: true }).filter((l) => !l.old);
  dropDeadMarks(leases);
  const joined = new Set(leases.flatMap((l) => (l.role === "joiner" && l.alive ? [l.slot] : [])));
  return leases.filter(
    (l) =>
      l.role !== "joiner" &&
      l.recorded &&
      l.worktree === worktree &&
      (l.alive || (l.role === "holder" && joined.has(l.slot))),
  );
}

/**
 * Waits, printing what it waits for and what the run recorded, and answers the exit: 0 once it's
 * over; 1 when the run recorded nothing (it died first: rerun it, RISA-1034) or its owner says it
 * failed; 75 past the timeout. The results are those since the run's lease was taken, so a wait
 * begun mid-run still sees its first ones (RISA-1042). With no run to wait for it prints the last
 * result recorded, if any, and answers 0.
 */
export async function waitFor(want: WaitFor): Promise<number> {
  const { kinds, kind, worktree, timeoutMs, since = Date.now() } = want;
  const { mark, results } = readKinds(kinds)[kind] ?? {};
  const waited = () => minSecs(Math.floor((Date.now() - since) / 1000));
  const theirs = (mine: Lease[]) => mine.map((l) => `  ${leaseLine(l)}`).join("\n");

  // Taken before the first look: a queued run could take its turn and record its result between the two.
  const start = mark ? markNow(kinds, mark) : 0;
  let mine = mineNow(want);
  if (!mine.length) {
    console.log(`${worktree} holds no ${kind} lease.`);
    if (!results) return 0;
    return printResults(want, results, ["--worktree", worktree, "--last"]) === BROKEN ? 1 : 0;
  }

  // From where its results count: what its leases recorded, else (only a waiter, or a lease from
  // before they recorded it) where they ended as this wait began.
  const recorded = () => {
    const marks = mine.flatMap((l) => (l.role === "waiter" || l.from === null ? [] : [l.from]));
    return marks.length ? Math.min(...marks) : null;
  };
  let from = recorded();

  // The heading goes out with the holders in one write, so no reader sees it without them (RISA-1026).
  console.log(
    `Waiting (up to ${minSecs(Math.floor(timeoutMs / 1000))}) for ${worktree}'s ${kind}:\n${theirs(mine)}`,
  );
  let first = true;
  const { end } = await waitTurn({
    attempt: () => {
      if (!first) mine = mineNow(want);
      first = false;
      from ??= recorded();
      return mine.length ? null : true;
    },
    pollMs: kindPollMs(kind),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    limitMs: timeoutMs - (Date.now() - since),
  });
  if (end !== "turn") {
    console.error(`Gave up after ${waited()}: ${worktree}'s ${kind} is still running:\n${theirs(mine)}`);
    return REFUSED;
  }
  console.log(`${worktree}'s ${kind} is done (waited ${waited()}).`);
  if (!results) return 0;
  const code = printResults(want, results, ["--worktree", worktree, "--since", String(from ?? start)]);
  if (code === NONE) console.error(`the ${kind} ended with no result recorded: rerun it`);
  return code === RECORDED ? 0 : 1;
}
