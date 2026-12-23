// The filing queue on a moved project: a queueing command writes an entry first (queue.ts holds
// them), and a drain then files every entry in number order, each through its own command's plan
// (backlog-filing.ts) and the hub's write, its number sent with it. So a write the hub took and
// whose answer was lost is never made twice, and one it never took is made by a later command.
import * as fmt from "../items.ts";
import { LookAlikeStop } from "../inbox/inbox-edit.ts";
import { storeNameOf } from "../../loops/config/config.ts";
import { parseArgs } from "../arguments.ts";
import { planOf } from "../backlog-filing.ts";
import type { LandedNames } from "../backlog-filing.ts";
import type { BacklogRun, Send } from "../backlog-context.ts";
import { onHubNow } from "./homes.ts";
import { checkHub, hubConfigured } from "./hub-home.ts";
import * as q from "./queue.ts";
import type { QueueEntry } from "./queue.ts";
import { writeQueued } from "./write.ts";

/** What the queue's commands load only when they need it. */
export interface QueueLoaded {
  /** The message sender, to tell refused entries: loaded only when the queue holds an entry. */
  send: Send | null;
  /** main's commits naming items, loaded only for a claim. */
  landed: LandedNames | null;
}

/** An entry filed: its command's lines, or `already`, the hub had stored it before. */
type Filed = { already: true } | { already: false; lines: string[]; added?: string };

/** What one drain did. */
export interface Drained {
  /** The hub was found down. */
  down: boolean;
  /** Why it stopped before the end, or null; not set where another drain held the lock. */
  stop: unknown;
  /** The outcome of the entry it was asked for, when it came to it. */
  own: Filed | { error: unknown } | null;
}

/** A number of ms from the environment variable NAME, else FALLBACK (tests set a loaded runner's). */
const msFromEnv = (name: string, fallback: number): number => {
  const v = Number(process.env[name]);
  return process.env[name] && Number.isFinite(v) && v > 0 ? v : fallback;
};
/** A drain stops after this long, leaving the rest to the next command. */
const drainBudgetMs = (): number => msFromEnv("RISA_BACKLOG_DRAIN_BUDGET_MS", 20_000);
/** One of the six waits this long for another command's drain. */
const sixLockWaitMs = (): number => msFromEnv("RISA_BACKLOG_QUEUE_WAIT_MS", 10_000);

/** An error's name, when it has one. */
const nameOf = (e: unknown): unknown => (e as { name?: unknown } | null)?.name;
/** An error's own text. */
const textOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Whether E is the backlog's own rules refusing a command (not the hub failing). */
const isRefusal = (e: unknown): e is Error => e instanceof fmt.BacklogError || e instanceof LookAlikeStop;

/** Whether E's own command still runs: it reports its outcome itself. */
const running = (e: QueueEntry): boolean => Number.isSafeInteger(e.pid) && q.alive(e.pid as number);

/**
 * Entry E run as when it was queued: its name, day, branch and commit stand in for this session's.
 * LATE: its own command is gone.
 */
function fileEntry(
  run: BacklogRun,
  e: QueueEntry,
  { key, late, landed }: { key: string; late: boolean; landed: LandedNames | null },
): Filed {
  const as: BacklogRun = { ...run, who: () => e.by, today: () => e.date, myBranch: () => e.branch };
  const [cmd = "", ...rest] = e.argv;
  const { pos, opts } = parseArgs(rest);
  const plan = planOf(as, cmd, pos, opts, landed, { commit: e.commit, late });
  const done = writeQueued(as, plan, { key, n: e.n });
  if (done.already === true) return done;
  return { already: false, lines: plan.lines(done.result), added: plan.added?.(done.result) };
}

/**
 * Tell the project's backlog session, in one message, of the refused entries not told yet
 * (as unblock --tell tells it). Without the sender loaded (the queue was empty as this
 * command began) a later command tells them.
 */
function tellRefused(run: BacklogRun, send: QueueLoaded["send"]): void {
  const { QUEUE_DIR } = run;
  // One whose command still runs is its to report (it takes the outcome); told once it's gone.
  // This command's own counts: its drain runs before it takes the outcome another left it.
  const untold = q.refused(QUEUE_DIR).filter((e) => e.told === false && !running(e));
  if (!untold.length || !send) return;
  const text = `backlog: queued while the hub was down, then refused: ${untold
    .map((e) => `f${e.n} ${e.argv.join(" ")} (${e.refused})`)
    .join("; ")}`;
  try {
    run.warn(send({ main: run.mainCheckout, project: storeNameOf(run.config), text, session: "backlog" }));
    q.markTold(
      QUEUE_DIR,
      untold.map((e) => e.n),
    );
  } catch (e) {
    run.warn(`backlog: refused filings not told: ${textOf(e)}`);
  }
}

/**
 * Refused entry E, which this command isn't filing for itself. Never removed here: its command may
 * have stopped waiting (printed `queued`) during the replay. Marked first, the outcome left after
 * when its command WAITS: a command that takes it removes the entry and prints the error; one gone
 * leaves it refused, told once and listed by doctor.
 */
function leaveRefused(run: BacklogRun, e: QueueEntry, err: Error, waits: boolean): void {
  q.markRefused(run.QUEUE_DIR, e.n, err.message, run.nowMs());
  if (waits && running(e))
    q.putResult(run.QUEUE_DIR, e.n, {
      error: err.message,
      lookAlike: err instanceof LookAlikeStop,
      matches: (err as { matches?: unknown }).matches,
    });
}

/**
 * File the queue: each unfiled entry, by number, only by the holder of the drain lock (a command
 * waiting on its OWN entry waits RISA_BACKLOG_QUEUE_WAIT_MS for it, any other not at all) and with
 * no backlog lock. Stored, or answered `already`: removed. The hub down: marked down (queue.ts
 * downMark), the drain stops, the entries stay. The backlog's rules refusing an entry: OWN's
 * removed, its error returned; another's marked, and the drain goes on. Any other failure (a
 * StoreError, HubOld, a hub child with no result) or an entry it can't read stops it, the entry
 * kept: a later number stored first would put it out of reach. It stops after BUDGETMS too. While
 * the hub was just found down (before the lock and again once held) it tries nothing.
 */
export function drainQueue(
  run: BacklogRun,
  loaded: QueueLoaded,
  { own = null, budgetMs = drainBudgetMs() }: { own?: number | null; budgetMs?: number } = {},
): Drained {
  const { QUEUE_DIR, nowMs } = run;
  const result: Drained = { down: false, stop: null, own: null };
  if (q.recentlyDown(QUEUE_DIR, nowMs())) return { ...result, down: true };
  const lock = q.drainLock(QUEUE_DIR, { waitMs: own === null ? 0 : sixLockWaitMs() });
  if (!lock) return result;
  const filed: string[] = [];
  try {
    // Waited behind a drain that found the hub dead: its timeout isn't paid again.
    if (q.recentlyDown(QUEUE_DIR, nowMs())) return { ...result, down: true };
    q.expire(QUEUE_DIR, nowMs());
    const key = q.queueOf(QUEUE_DIR, { now: nowMs() }).id;
    const start = Date.now();
    for (const e of q.unfiled(QUEUE_DIR)) {
      if (Date.now() - start >= budgetMs) {
        result.stop = "budget";
        break;
      }
      if (e.unreadable) {
        run.warn(
          `backlog: the filing queue's f${e.n}.json can't be read (${e.unreadable}); filing stops there (${QUEUE_DIR})`,
        );
        result.stop = "unreadable";
        break;
      }
      const mine = e.n === own;
      // Its own command still waits for the lock: run as its own, the outcome left for it.
      const waits = !mine && e.pid !== process.pid && running(e);
      try {
        const done = fileEntry(run, e, { key, late: !mine && !waits, landed: loaded.landed });
        if (waits)
          q.putResult(QUEUE_DIR, e.n, {
            lines: done.already === true ? [] : done.lines,
            already: done.already,
          });
        q.remove(QUEUE_DIR, e.n);
        if (mine) result.own = done;
        else
          filed.push(`f${e.n}${done.already === true ? " earlier" : done.added ? ` as ${done.added}` : ""}`);
      } catch (err) {
        if (isRefusal(err)) {
          if (mine) {
            q.remove(QUEUE_DIR, e.n);
            result.own = { error: err };
          } else leaveRefused(run, e, err, waits);
          continue;
        }
        result.stop = err;
        if (nameOf(err) === "HubDown") {
          q.downMark(QUEUE_DIR, nowMs());
          result.down = true;
        } else if (nameOf(err) !== "HubOld")
          run.warn(`backlog: filing the queue stopped at f${e.n}: ${textOf(err)}`);
        break;
      }
    }
  } finally {
    lock.release();
  }
  if (filed.length) run.warn(`backlog: filed ${filed.length} queued (${filed.join(", ")})`);
  tellRefused(run, loaded.send);
  return result;
}

/**
 * The queue filed first by a command that isn't one of the six, on a moved project with a hub
 * configured, waiting for no one; a drain skipped or stopped changes nothing for it.
 */
export function fileWaiting(run: BacklogRun, loaded: QueueLoaded): void {
  if (run.PLANNING && q.hasEntries(run.QUEUE_DIR) && onHubNow(run) && hubConfigured())
    drainQueue(run, loaded);
}

/**
 * One of the six on a moved project: no hub configured refused (NoHub), the words checked by
 * making the plan (nothing written), then the entry queued and the queue filed, this entry last.
 * Stored: what the command prints. Refused by the backlog's rules: the entry removed, the
 * command's error. HubOld: the entry removed, the error. Else `queued f<n>: …`, exit 0.
 * ARGV: the command and its arguments.
 */
export function queueCommand(run: BacklogRun, argv: string[], loaded: QueueLoaded): void {
  const { QUEUE_DIR } = run;
  checkHub(run.config);
  const [cmd = "", ...rest] = argv;
  const { pos, opts } = parseArgs(rest);
  const { commit = null } = planOf(run, cmd, pos, opts, loaded.landed);
  let n: number;
  try {
    n = q.put(QUEUE_DIR, {
      argv,
      pid: process.pid,
      by: run.who(),
      date: run.today(),
      branch: run.myBranch(),
      head: run.tryGit(run.here, "rev-parse", "HEAD") ?? "",
      commit,
      at: new Date(run.nowMs()).toISOString(),
    });
  } catch (e) {
    if (e instanceof q.QueueFull) throw new fmt.BacklogError(e.message);
    throw e;
  }
  const { own, down, stop } = drainQueue(run, loaded, { own: n });
  if (own && "error" in own) throw own.error;
  // Run by another command's drain while this one waited: its outcome.
  const left = own ? null : q.takeResult(QUEUE_DIR, n);
  if (left?.error) {
    q.remove(QUEUE_DIR, n);
    throw left.lookAlike ? new LookAlikeStop(left.matches) : new fmt.BacklogError(left.error);
  }
  const done = own ?? left;
  if (done?.already) return console.log(`filed f${n} earlier`);
  if (done) {
    for (const line of done.lines ?? []) console.log(line);
    return;
  }
  if (nameOf(stop) === "HubOld") {
    q.remove(QUEUE_DIR, n);
    throw stop;
  }
  const why = down ? "filed when the hub is back" : "another filing is running; filed with the next";
  console.log(`queued f${n}: ${argv.join(" ")} (${why})`);
}
