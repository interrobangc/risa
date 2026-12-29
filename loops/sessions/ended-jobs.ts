// Background sessions that have ended, taken out of their program's list (RISA-3266, RISA-5727): a stop leaves one
// there, and nothing else takes it out. Only a job Risa recorded at its launch is ever removed, never one found by
// name, and only once it is known to have ended.
//
// The push helper's jobs are the dispatcher's to keep (dispatch/push-helpers.ts). An inbox session's are kept here, a
// file a job, as its record names only the newest:
//   <sessions>/.headless/inbox-jobs/<bgId>.json
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { adapterFor } from "../providers/door.ts";
import { liveState } from "./liveness.ts";
import { launchFolder, readRecordStrict } from "./record.ts";
import type { SessionRecord } from "./record.ts";

/** A launched job: its record's fields, and what became of its removal. */
export type LaunchedJob = {
  bgId: string;
  configDir?: string;
  sessionId?: string;
  pid: number;
  started?: string;
  /** Since when its state can't be read (epoch ms), and the removals that failed. */
  unreadSince?: number;
  tries?: number;
};

/** How many times a job's removal is tried, one a tick. */
export const REMOVE_TRIES = 3;
/** How long a job whose state can't be read is kept. */
const UNREAD_KEEP_MS = 24 * 3600_000;

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * JOB taken out of its program's list if it has ended: the job as it is to be kept for the next look, or null when
 * nothing is left to do. One still running is left alone, as is one whose state can't be read, until that has lasted
 * a day. A failed removal is said once, at the first, and tried REMOVE_TRIES times in all. WHAT names it to OUT.
 */
export function removeEnded<J extends LaunchedJob>(
  job: J,
  what: string,
  out: (line: string) => void,
  now = Date.now(),
): J | null {
  const live = liveState({ ...job, headless: "true" });
  if (live.state === "live") return job.unreadSince ? { ...job, unreadSince: undefined } : job;
  if (live.state === "unknown") {
    const since = job.unreadSince ?? now;
    if (now - since < UNREAD_KEEP_MS) return job.unreadSince ? job : { ...job, unreadSince: since };
    out(`${what}: ${job.bgId} left in the list, its state unreadable for a day: ${live.cause}`);
    return null;
  }
  const r = adapterFor(null).remove(job);
  if (r.ok) return null;
  const tries = (job.tries ?? 0) + 1;
  if (tries === 1)
    out(`${what}: removing ${job.bgId} failed (tried ${REMOVE_TRIES} times in all): ${r.said}`);
  return tries < REMOVE_TRIES ? { ...job, tries } : null;
}

type InboxJob = LaunchedJob & { name: string };

const inboxJobs = (sessions: string) => join(launchFolder(sessions), "inbox-jobs");

function writeJob(sessions: string, job: InboxJob) {
  const file = join(inboxJobs(sessions), `${job.bgId}.json`);
  writeFileSync(`${file}.${process.pid}.tmp`, `${JSON.stringify(job, null, 2)}\n`);
  renameSync(`${file}.${process.pid}.tmp`, file);
}

/**
 * Keeps the job a launch of inbox session NAME started, by its record's FIELDS; one GUESSED may be
 * another session's, so it isn't kept. A failure is one line and never the
 * launch's: the session runs, and only stays in the list once it has ended.
 */
export function keepInboxJob(
  sessions: string,
  name: string,
  fields: Record<string, unknown>,
  guessed = false,
) {
  const text = (k: string) => (fields[k] ? String(fields[k]) : undefined);
  const bgId = text("bgId");
  try {
    if (guessed || !bgId || !/^[\w-]+$/.test(bgId)) throw new Error("its launch gave no job id");
    mkdirSync(inboxJobs(sessions), { recursive: true });
    writeJob(sessions, {
      name,
      bgId,
      configDir: text("configDir"),
      sessionId: text("sessionId"),
      pid: Number(fields.pid),
      started: text("started"),
    });
  } catch (e) {
    console.error(`${name}: it will stay in its program's list once it has ended: ${said(e)}`);
  }
}

/**
 * Whether RECORD says JOB's launch is over: it has that launch's end, or is a later launch's, on whatever program. One
 * with no process is no launch's: the dispatcher writes it before it opens a session, and the last job's id stays in it.
 */
const isOver = (record: SessionRecord | null, job: InboxJob): boolean =>
  !!record?.pid &&
  (record.bgId === job.bgId
    ? !!record.ended
    : Date.parse(record.started ?? "") > Date.parse(job.started ?? ""));

/**
 * Takes each inbox session launched from SESSIONS that has ended out of its program's list, once the record says its
 * launch is over (isOver): till then it runs, or is to be opened again on its conversation.
 */
export function removeEndedInboxes(sessions: string, out: (line: string) => void, now = Date.now()) {
  let files: string[];
  try {
    files = readdirSync(inboxJobs(sessions)).filter((f: string) => f.endsWith(".json"));
  } catch (e) {
    // No folder: none was launched here.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
  for (const f of files) {
    const file = join(inboxJobs(sessions), f);
    try {
      const job = JSON.parse(readFileSync(file, "utf8")) as InboxJob;
      if (!isOver(readRecordStrict(sessions, job.name), job)) continue;
      const kept = removeEnded(job, "inbox session", out, now);
      if (!kept) rmSync(file, { force: true });
      else if (kept !== job) writeJob(sessions, kept);
    } catch (e) {
      out(`inbox session: ${file} can't be handled, so its session may stay in the list: ${said(e)}`);
    }
  }
}
