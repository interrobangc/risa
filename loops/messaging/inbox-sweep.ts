// The inbox sweep (offload-last-hop-4): every live session that takes posts (its targets, handed in)
// is posted the mail it reads and was never delivered, whoever filed it, so mail reaches a session
// with no `messages --wait` running and the hook silent. It also posts mail filed with no pickup, and
// tries a failed post again. A session's own send (sentBySelf) is never posted to it.
//
// Per mailbox: at most POST_MAX messages with no `deliveredAt`, claimed (markDelivered), posted
// together (the reading's POST), then marked shown to the session (markShown). A failed
// post releases the claim (releaseDelivered) and the session is tried again after BACKOFF_FIRST_MS,
// doubling to BACKOFF_MAX_MS (the caller's BACKOFF map). A failure after a successful post is one
// line and keeps the claim, so the message is never posted twice (RISA-4257).
//
// A claim always ends: before claiming, the ids (at the stamp count the claim gives them), the
// mailbox and this process's pid are written to `.loops/.inbox-claims/<session>.json`, removed
// once the post went or the claim is released. Each sweep first releases the claims of a file
// whose writer has ended (a watcher stopped or killed between claim and post): its pid gone, a
// zombie its parent never reaped, or another process's since (claimerRuns, RISA-4583: a stopped
// watcher left a zombie kept the coordinator from every sweep for hours). A file whose writer
// runs keeps its session from this sweep, said once a file. Each post that went is a line too.
//
// In a moved checkout (messages.ts movedBox) a list is a hub call: a mailbox is listed only when
// the pickup's note (readNote) is stale or missing, or names a number never shown in its box.
import { mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { processProbe } from "../shared/processes.ts";
import {
  NOTE_STALE_MS,
  listMessages,
  markDelivered,
  markDone,
  markShown,
  movedBox,
  readNote,
  releaseDelivered,
  sentBySelf,
  stampGen,
} from "./messages.ts";

type Out = (line: string) => void;
/** A hub call: an op and its args, its answer (or a promise of it). */
type HubCall = (op: string, args?: any) => any;
export type PostResult = { ok: true } | { ok: false; reason: string };

/** One mailbox a session reads: its folder, whether what it was shown is done, whether one there can be another's to take (HELD), and the post of messages from it. */
export type Reading = {
  dir: string;
  done?: boolean;
  held?: boolean;
  post: (messages: any[]) => Promise<PostResult>;
};
/** A session that takes posts, its start, whether it is live, and the mailboxes it reads, both asked only once its turn comes. */
export type SweepTarget = { name: string; started: string; live: () => boolean; readings: () => Reading[] };

/** The most messages one post carries. */
export const POST_MAX = 10;
/** The wait before a session whose post failed is tried again, doubling up to BACKOFF_MAX_MS. */
export const BACKOFF_FIRST_MS = 5_000;
export const BACKOFF_MAX_MS = 60_000;
/** The time limit of each hub call on a moved checkout's mailboxes. */
const HUB_MS = 10_000;

/** Per session: when it may be tried again, and the wait that set it. The caller keeps it. */
export type Backoff = Map<string, { at: number; wait: number }>;

/** What one sweep posted: each session, its mailbox and the ids the post carried. */
export type SweepResult = { posted: { session: string; dir: string; ids: string[] }[] };

/** The claims folder of MAIN. */
export const claimsDirOf = (main: string): string => join(main, ".loops", ".inbox-claims");

/** The claim files this process is between writing and removing, so a sweep never takes its own. */
const inFlight = new Set<string>();

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** How much later than its claim file a process may seem to start and still be its writer (`ps` gives whole seconds). */
const START_SLACK_MS = 5_000;

/**
 * Whether PID, named in the claim FILE, is still the process that wrote it: it runs (a zombie
 * doesn't, though `kill(pid, 0)` finds one) and started no later than the file was written, else
 * the pid is another process's now. A `ps` that fails says it runs: a claim is never taken on a guess.
 */
function claimerRuns(pid: unknown, file: string): boolean {
  if (!Number.isInteger(pid) || (pid as number) <= 0) return false;
  const probe = processProbe(pid as number);
  if (probe.state !== "running") return probe.state === "unknown";
  return probe.proc.startedMs <= statSync(file).mtimeMs + START_SLACK_MS;
}

/** The held claims said already (session, pid and time written), each once a process. */
const saidHeld = new Set<string>();

/** Say once on OUT that SESSION's mail waits on the claim FILE another process holds. */
function sayHeld(file: string, session: string, out: Out): void {
  let held: string;
  try {
    const at = statSync(file).mtime.toISOString();
    held = `pid ${JSON.parse(readFileSync(file, "utf8"))?.pid}'s claim of ${at}`;
  } catch {
    // fallback: the claim ended meanwhile, or is being written: the next sweep posts or says it
    return;
  }
  if (saidHeld.has(`${session} ${held}`)) return;
  saidHeld.add(`${session} ${held}`);
  out(`inbox: ${session}'s mail waits on ${held} (${file})`);
}

const gone = (file: string): void => {
  try {
    unlinkSync(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
};

/**
 * Release the claims of each file in MAIN's claims folder whose writer has ended (or is this process,
 * outside a post of its own), then remove the file; one a release fails on stays, said in OUT.
 */
async function releaseLeft(main: string, out: Out, hubOpts: object): Promise<void> {
  const dir = claimsDirOf(main);
  let names: string[];
  try {
    names = readdirSync(dir).filter((f: string) => f.endsWith(".json"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    out(`inbox: the claims in ${dir} can't be read: ${why(e)}`);
    return;
  }
  for (const name of names) {
    const file = join(dir, name);
    if (inFlight.has(file)) continue;
    try {
      let claim: any;
      try {
        claim = JSON.parse(readFileSync(file, "utf8"));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
        if (!(e instanceof SyntaxError)) throw e;
        // A file cut short by a kill while it was written: nothing was claimed under it.
        gone(file);
        continue;
      }
      if (claim?.pid !== process.pid && claimerRuns(claim?.pid, file)) continue;
      const entries = Array.isArray(claim?.entries) ? claim.entries : [];
      if (typeof claim?.dir === "string" && entries.length)
        await releaseDelivered(claim.dir, entries, Date.now(), hubOpts);
      gone(file);
    } catch (e) {
      out(`inbox: the claim ${file} can't be released: ${why(e)}`);
    }
  }
}

/**
 * Whether the mailbox DIR is to be listed: always on files; in a moved checkout only when the
 * note is missing or stale, or names a number never shown in its box.
 */
function worthListing(dir: string, now: number): boolean {
  const at = movedBox(dir);
  if (!at) return true;
  const note = readNote(dir);
  if (!note || !(Math.abs(now - Date.parse(note.at)) < NOTE_STALE_MS)) return true;
  return (note.boxes[at.box]?.unshown?.length ?? 0) > 0;
}

/**
 * Sweep the mailboxes of TARGETS, the sessions of MAIN that take posts, once (above). HELD: which of a
 * list are kept from the session for now; OUT: a line per post and per failure; HUB and STATEDIR reach a
 * moved checkout's mailboxes; BACKOFF: the caller's, kept across sweeps. Never throws.
 */
export async function sweepInboxes({
  main,
  targets,
  held,
  out = (l) => console.log(l),
  hub,
  stateDir,
  now = Date.now(),
  backoff = new Map(),
}: {
  main: string;
  targets: () => SweepTarget[];
  held: (list: any[]) => { shown: any[] };
  out?: Out;
  hub?: HubCall;
  stateDir?: string;
  now?: number;
  backoff?: Backoff;
}): Promise<SweepResult> {
  const result: SweepResult = { posted: [] };
  // A time limit takes the call straight to the hub: a hub call that answers by a promise is
  // awaited, not read through viaHub's state as a plain answer.
  const hubOpts = { hub, stateDir, timeoutMs: HUB_MS };
  try {
    await releaseLeft(main, out, hubOpts);
    for (const { name, started, live, readings } of targets()) {
      const wait = backoff.get(name);
      if (wait && now < wait.at) continue;
      try {
        if (!live()) continue;
        const who = { session: name, started };
        for (const reading of readings()) {
          const ids = await sweepOne({ main, now, out, held, hubOpts, who, reading });
          if (ids === null) {
            const next = wait ? Math.min(wait.wait * 2, BACKOFF_MAX_MS) : BACKOFF_FIRST_MS;
            backoff.set(name, { at: now + next, wait: next });
            break;
          }
          backoff.delete(name);
          if (ids.length) result.posted.push({ session: name, dir: reading.dir, ids });
        }
      } catch (e) {
        out(`inbox: ${name}'s mail: ${why(e)}`);
      }
    }
  } catch (e) {
    out(`inbox: the sweep of ${main} failed: ${why(e)}`);
  }
  return result;
}

/**
 * One mailbox of one session: the ids posted ([] for none to post, or a claim file another
 * process holds), or null for a failed post, its claim released. Throws a failure before the
 * claim.
 */
async function sweepOne({
  main,
  now,
  out,
  held,
  hubOpts,
  who,
  reading,
}: {
  main: string;
  now: number;
  out: Out;
  held: (list: any[]) => { shown: any[] };
  hubOpts: object;
  who: { session: string; started: string };
  reading: Reading;
}): Promise<string[] | null> {
  const { dir } = reading;
  const session = who.session;
  if (!worthListing(dir, now)) return [];
  let list = ((await listMessages(dir, { now }, hubOpts)) as any[]).filter(
    (m) =>
      typeof m?.id === "string" && typeof m?.text === "string" && !m.deliveredAt && !sentBySelf(m, session),
  );
  if (reading.held && list.length) list = held(list).shown;
  const take = list.slice(0, POST_MAX);
  if (!take.length) return [];
  const claims = claimsDirOf(main);
  mkdirSync(claims, { recursive: true });
  const file = join(claims, `${session}.json`);
  // The stamp count each claim will give: a release from this file undoes only that claim.
  const entries = take.map((m) => ({ id: m.id, shown: stampGen(m) + 1 }));
  try {
    writeFileSync(file, JSON.stringify({ pid: process.pid, dir, entries }), { flag: "wx" });
  } catch (e) {
    // Another process's claim on this session, not yet ended: its own post comes first.
    if ((e as NodeJS.ErrnoException).code === "EEXIST") {
      sayHeld(file, session, out);
      return [];
    }
    throw e;
  }
  inFlight.add(file);
  let claimed: any[] | null = null;
  try {
    claimed = await markDelivered(dir, take, now, hubOpts);
    if (!claimed.length) {
      gone(file);
      return [];
    }
    const r = await reading.post(claimed);
    if (!r.ok) throw new Error((r as { reason: string }).reason);
  } catch (e) {
    out(`inbox: ${session}'s post failed (${why(e)}): tried again later`);
    // A claim that failed part way, or a release that fails, keeps the file: the next sweep
    // releases it (its pid this process's, no longer in flight).
    if (!claimed) return null;
    try {
      await releaseDelivered(dir, claimed, now, hubOpts);
      gone(file);
    } catch (e2) {
      out(`inbox: ${session}'s claim can't be released yet: ${why(e2)}`);
    }
    return null;
  } finally {
    inFlight.delete(file);
  }
  gone(file);
  const ids = claimed.map((m) => String(m.id));
  // Posted: from here a failure keeps the claim, so nothing is posted twice (RISA-4257).
  try {
    await markShown(dir, claimed, who, now, hubOpts);
    if (reading.done) for (const m of claimed) await markDone(dir, m.id, now, hubOpts);
    out(`inbox: ${session} was posted ${ids.join(", ")}`);
  } catch (e) {
    out(`inbox: ${session} was posted ${ids.join(", ")}, but ${dir} wasn't stamped: ${why(e)}`);
  }
  return ids;
}
