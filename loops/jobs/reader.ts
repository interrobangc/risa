// The record reader other code gets (door.ts): it finds the records' folder itself, and gives with
// each record where its log is. Inside this folder record.ts reads them.
import { realpathSync } from "node:fs";
import { join } from "node:path";
import * as records from "./record.ts";
import { keptFolder } from "../shared/kept-files.ts";
import { inRound } from "../shared/tick-memo.ts";
import type { JobRecord } from "./record.ts";

type Env = Record<string, string | undefined>;

/**
 * Whose jobs: those of the checkout a command runs in (CWD), or of a MAIN checkout already known
 * (git isn't asked). RISA_JOBS_DIR in ENV wins over both.
 */
export type Jobs = { env?: Env; cwd: string } | { env?: Env; main: string };

/** A record as read here: `log`, its log's path; `checkout`, its folder's own when it was kept without one. */
export type ReadJob = JobRecord & { log: string };

/** The records' folder of JOBS; throws a JobRefusal outside a repo. */
export function folderOf(jobs: Jobs): string {
  const env = jobs.env ?? {};
  if ("main" in jobs && !env.RISA_JOBS_DIR) return join(jobs.main, ".loops", ".jobs");
  return records.jobsDir(env, "main" in jobs ? jobs.main : jobs.cwd);
}

function realOf(path: string | undefined) {
  try {
    return path ? realpathSync(path) : null;
  } catch {
    // fallback: its folder is gone, so it is no checkout's
    return null;
  }
}

const readIn = (dir: string, record: JobRecord): ReadJob => ({
  ...record,
  checkout: record.checkout || realOf(record.cwd),
  log: records.logPath(dir, record.id),
});

/** Job ID's record, or null when it is missing or unreadable (UNREAD hears why it couldn't be read). */
export function readRecord(jobs: Jobs, id: string, unread?: (why: unknown) => void): ReadJob | null {
  const dir = folderOf(jobs);
  const record = records.readRecord(dir, id, unread);
  return record && readIn(dir, record);
}

/** What the state tender's rounds have read, kept from round to round: each reads every folder twice, for the facts and for who is at work (RISA-6106). */
const roundFiles = keptFolder<JobRecord>();

/**
 * Every record, oldest first; UNREAD hears the id of each that is there and can't be read. In a round of the
 * state tender a record's file is opened again only once it changed.
 */
export function readRecords(jobs: Jobs, unread?: (id: string) => void): ReadJob[] {
  const dir = folderOf(jobs);
  return records.readRecords(dir, unread, inRound() ? roundFiles : undefined).map((r) => readIn(dir, r));
}

/** The folder of job ID its caller may keep files in: jobs never reads it, and prunes it with the job. */
export const jobFolder = (jobs: Jobs, id: string) => records.jobFolder(folderOf(jobs), id);
