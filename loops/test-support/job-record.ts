// A job's record written straight to a jobs folder, for the tests of code that reads one (jobs' door
// gives a reader and no writer), and a tick as a dispatcher runs it.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runGroup } from "./test-temp.mjs";

/** The jobs of the folder DIR, as jobs' door takes them. */
export const jobsIn = (dir: string) => ({ env: { RISA_JOBS_DIR: dir }, cwd: dir });

/** Writes RECORD into the jobs folder DIR. */
export function writeRecord(dir: string, record: { id: string; [field: string]: unknown }) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${record.id}.json`), JSON.stringify(record));
}

/** What `risa job tick` prints, run for real in CWD with ENV; throws when it fails. */
export function tickNow(env: Record<string, string | undefined>, cwd: string): string {
  const front = join(import.meta.dirname, "..", "commands", "job-front.ts");
  const r = runGroup(process.execPath, [front, "tick"], { cwd, env, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`job tick exited ${r.status}: ${r.stderr}`);
  return String(r.stdout);
}
