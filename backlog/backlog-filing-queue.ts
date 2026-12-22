// The filing queue of `risa backlog` on a moved project (RISA-3903): the six queueing commands
// (backlog-filing.ts) go through it, an entry first, then the queue filed in number order
// (backlog-queue.ts holds the entries). Every function takes the run (backlog-context.ts)
// first; backlog-cli.ts loads this module only with `inbox.planning`.
import * as fmt from "./format.ts";
import { LookAlikeStop } from "./inbox/inbox-edit.ts";
import { storeNameOf } from "../loops/config/config.ts";
import { Checked, FiledEarlier } from "./backlog-context.ts";
import { onHubNow, parseArgs } from "./backlog-store-io.ts";
import { six } from "./backlog-filing.ts";
import type { BacklogRun, Replaying } from "./backlog-context.ts";
import type { LandedNames } from "./backlog-filing.ts";

type Queue = typeof import("./backlog-queue.ts");
type Entry = Replaying & { argv: string[] };

/** What the queue's commands load only when they need it. */
export interface QueueLoaded {
  /** The message sender, to tell refused entries: loaded only when the queue holds an entry. */
  send: ((m: { main: string; project: string; text: string; session: string }) => string) | null;
  /** main's commits naming items, loaded only for a claim. */
  landed: LandedNames | null;
}

/** What one drain did: the hub found down, the lock held by another, why it stopped, OWN's outcome. */
export interface Drained {
  down: boolean;
  held: boolean;
  stop: unknown;
  own: { stored: true; already: boolean; lines: string[] } | { error: unknown } | null;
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

/** Whether E is the backlog's own rules refusing a command (not the hub failing). */
const isRefusal = (e: unknown): boolean =>
  e instanceof fmt.BacklogError ||
  (e as { constructor?: { name?: string } } | null)?.constructor?.name === "BacklogError" ||
  e instanceof LookAlikeStop;

/** The filing queue's module: loaded with the setting, so here always. */
const queueOf = (run: BacklogRun): Queue => run.queueing as Queue;

/** Whether the queue holds an entry: one to file, or a refused one to tell or let expire. */
export const queueWaiting = (run: BacklogRun): boolean => queueOf(run).hasEntries(run.QUEUE_DIR);

/**
 * Run queued ENTRY through its command's write, its name, date, branch and commit standing
 * in, its queue number sent with the write; its lines into LINES. Returns an add's id.
 */
function replay(run: BacklogRun, entry: Entry, lines: string[], loaded: QueueLoaded): string | undefined {
  const [cmd = "", ...rest] = entry.argv;
  const { pos, opts } = parseArgs(rest);
  run.replaying = entry;
  run.hubTexts = null;
  try {
    const id = six(run, cmd, pos, opts, (l) => void lines.push(l), loaded.landed);
    return cmd === "add" ? id : undefined;
  } catch (e) {
    if (e instanceof FiledEarlier) return undefined;
    throw e;
  } finally {
    run.replaying = null;
    run.hubTexts = null;
  }
}

/**
 * Tell the project's backlog session, in one message, of the refused entries not told yet
 * (as unblock --tell tells it). Without the sender loaded (the queue was empty as this
 * command began) a later command tells them.
 */
function tellRefused(run: BacklogRun, send: QueueLoaded["send"]): void {
  const q = queueOf(run);
  const { QUEUE_DIR } = run;
  // One whose command still runs is its to report (it takes the outcome); told once it's gone.
  // This command's own counts: its drain runs before it takes the outcome another left it.
  const untold = q
    .refused(QUEUE_DIR)
    .filter((e) => e.told === false && !(Number.isSafeInteger(e.pid) && q.alive(e.pid!)));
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
    run.warn(`backlog: refused filings not told: ${e instanceof Error ? e.message : e}`);
  }
}

/**
 * File the queue: each unfiled entry, by number, through its command's write (replay),
 * only by the holder of the drain lock (one of the six waits RISA_BACKLOG_QUEUE_WAIT_MS for
 * it, any other command not at all) and no backlog lock. Stored or answered `already`:
 * removed. The hub down: marked down (backlog-queue.ts downMark), the drain stops, the
 * entries stay. The backlog's rules refusing an entry not OWN: marked refused (its command
 * still running: the outcome left for it, which removes the entry), and the drain goes on
 * (OWN's refusal: removed, its error returned). Any other failure (a StoreError, HubOld, a
 * hub child with no result) or an entry it can't read stops it, the entry kept: a later
 * number stored first would put it out of reach. It stops after BUDGETMS too. While the hub
 * was just found down (before the lock and again once held) it tries nothing.
 */
export function drainQueue(
  run: BacklogRun,
  loaded: QueueLoaded,
  { own = null, budgetMs = drainBudgetMs() }: { own?: number | null; budgetMs?: number } = {},
): Drained {
  const q = queueOf(run);
  const { QUEUE_DIR, nowMs } = run;
  const result: Drained = { down: false, held: false, stop: null, own: null };
  if (q.recentlyDown(QUEUE_DIR, nowMs())) return { ...result, down: true };
  const lock = q.drainLock(QUEUE_DIR, { waitMs: own === null ? 0 : sixLockWaitMs() });
  if (!lock) return { ...result, held: true };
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
      const waiting = !mine && Number.isSafeInteger(e.pid) && e.pid !== process.pid && q.alive(e.pid!);
      const lines: string[] = [];
      const entry = { ...e, own: mine || waiting, queue: { key, n: e.n } } as unknown as Entry;
      try {
        const id = replay(run, entry, lines, loaded);
        const already = !!entry.queue.already;
        if (waiting) q.putResult(QUEUE_DIR, e.n, { lines, already });
        q.remove(QUEUE_DIR, e.n);
        if (mine) result.own = { stored: true, already, lines };
        else filed.push(`f${e.n}${already ? " earlier" : id ? ` as ${id}` : ""}`);
      } catch (err) {
        if (nameOf(err) === "HubDown") {
          q.downMark(QUEUE_DIR, nowMs());
          result.down = true;
          result.stop = err;
          break;
        }
        if (isRefusal(err)) {
          if (mine) {
            q.remove(QUEUE_DIR, e.n);
            result.own = { error: err };
          } else {
            // Never removed here: its command may have stopped waiting (printed `queued`)
            // during the replay. Marked first, the outcome left after: a command that takes
            // it removes the entry and prints the error; one gone leaves it refused, told
            // once and listed by doctor.
            const { message, matches } = err as { message: string; matches?: unknown };
            q.markRefused(QUEUE_DIR, e.n, message, nowMs());
            if (waiting && q.alive(e.pid!))
              q.putResult(QUEUE_DIR, e.n, {
                error: message,
                lookAlike: err instanceof LookAlikeStop,
                matches,
              });
          }
          continue;
        }
        if (nameOf(err) !== "HubOld")
          run.warn(
            `backlog: filing the queue stopped at f${e.n}: ${err instanceof Error ? err.message : err}`,
          );
        result.stop = err;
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
  if (run.queueing && queueWaiting(run) && onHubNow(run) && run.home?.hubConfigured(run.config))
    drainQueue(run, loaded);
}

/**
 * One of the six on a moved project: the arguments checked as today (nothing written), no
 * hub configured refused (NoHub), then the entry queued and the queue filed, this entry
 * last. Stored: what the command prints. Refused by the backlog's rules: the entry removed,
 * the command's error. HubOld: the entry removed, the error. Else `queued f<n>: …`, exit 0.
 * ARGV: the command and its arguments.
 */
export function queueCommand(run: BacklogRun, argv: string[], loaded: QueueLoaded): void {
  const q = queueOf(run);
  const { QUEUE_DIR, nowMs } = run;
  (run.home as NonNullable<BacklogRun["home"]>).checkHub(run.config);
  const [cmd = "", ...rest] = argv;
  const { pos, opts } = parseArgs(rest);
  run.checking = true;
  run.doneCommit = null;
  try {
    six(run, cmd, pos, opts, () => {}, loaded.landed);
  } catch (e) {
    if (!(e instanceof Checked)) throw e;
  } finally {
    run.checking = false;
  }
  let n: number;
  try {
    n = q.put(QUEUE_DIR, {
      argv,
      pid: process.pid,
      by: run.who(),
      date: run.today(),
      branch: run.myBranch(),
      head: run.tryGit(run.here, "rev-parse", "HEAD") ?? "",
      commit: cmd === "done" ? run.doneCommit : null,
      at: new Date(nowMs()).toISOString(),
    });
  } catch (e) {
    if (e instanceof q.QueueFull) throw new fmt.BacklogError(e.message);
    throw e;
  }
  const d = drainQueue(run, loaded, { own: n });
  // Run by another command's drain while this one waited: its outcome.
  const left = d.own ? null : q.takeResult(QUEUE_DIR, n);
  if (left?.error) q.remove(QUEUE_DIR, n);
  if (left?.error) throw left.lookAlike ? new LookAlikeStop(left.matches) : new fmt.BacklogError(left.error);
  const own = left ? { stored: true as const, already: !!left.already, lines: left.lines ?? [] } : d.own;
  if (own && "error" in own) throw own.error;
  if (own && "stored" in own) {
    if (own.already) console.log(`filed f${n} earlier`);
    else for (const line of own.lines as string[]) console.log(line);
    return;
  }
  if (nameOf(d.stop) === "HubOld") {
    q.remove(QUEUE_DIR, n);
    throw d.stop;
  }
  const why = d.down ? "filed when the hub is back" : "another filing is running; filed with the next";
  console.log(`queued f${n}: ${argv.join(" ")} (${why})`);
}
