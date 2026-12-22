// `onLost`, a command a job's caller hands in: it cleans up what the job's command leaves when that
// can't do so itself. Run by `stopJob` when a stopped job was lost, or was killed past the grace; by the
// runner when the command died on a signal nobody stopped it with; by the tick for a lost job.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { logPath, sleep } from "./record.ts";
import type { JobRecord } from "./record.ts";

type Env = Record<string, string | undefined>;

/** How long one run of a clean-up may take, and its exit when its work isn't done yet: run it again. */
const CLEAN_LIMIT_MS = 30_000;
const CLEAN_AGAIN = 75;

/**
 * One run of RECORD's `onLost` in its folder (else here), its id, log and jobs folder in the
 * environment, for LIMITMS at most: the lines it printed, with one saying so when it failed, and
 * whether it asks to be run AGAIN. Nothing to run is done, with no line.
 */
export function cleanOnce(dir: string, record: JobRecord, env: Env, limitMs = CLEAN_LIMIT_MS) {
  const [file, ...args] = record.onLost ?? [];
  if (!file) return { lines: [], again: false };
  const r = spawnSync(file, args, {
    cwd: existsSync(record.cwd) ? record.cwd : process.cwd(),
    env: { ...env, RISA_JOBS_DIR: dir, RISA_JOB_ID: record.id, RISA_JOB_LOG: logPath(dir, record.id) },
    encoding: "utf8",
    timeout: limitMs,
  });
  const lines = `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter((l) => l.trim());
  const again = r.status === CLEAN_AGAIN;
  if (r.status !== 0 && !again) {
    const how = r.error?.message ?? (r.status === null ? `ended by ${r.signal}` : `exit ${r.status}`);
    lines.push(`its clean-up didn't finish (${how})`);
  }
  return { lines, again };
}

/** `cleanOnce` again while it asks for it, a second apart, for CLEAN_LIMIT_MS in all; every line. */
export function cleanUp(dir: string, record: JobRecord, env: Env): string[] {
  const lines: string[] = [];
  const until = Date.now() + CLEAN_LIMIT_MS;
  for (;;) {
    const ran = cleanOnce(dir, record, env, Math.max(1000, until - Date.now()));
    lines.push(...ran.lines);
    if (!ran.again) return lines;
    if (Date.now() + 1000 >= until) return [...lines, `its clean-up didn't finish (exit ${CLEAN_AGAIN})`];
    sleep(1000);
  }
}
