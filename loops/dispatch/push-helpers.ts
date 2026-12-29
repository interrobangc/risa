// The push helper's clean-up (RISA-3266): a helper (session-line.ts launchHelper) ends itself once it
// has pushed, but its stopped session stays in Claude Code's list, and it can't remove itself
// after its own stop. So each launch's job is kept on disk, beside the settings files of the
// sessions folder (a dispatcher restart loses none), and a later tick removes the ones that
// have ended with `claude rm <id>` (the Claude adapter's `remove`), under the job's own config
// folder. Only a job recorded here is ever removed, never one found by name.
import { join } from "node:path";
import { removeEnded } from "../sessions/door.ts";
import type { LaunchedJob } from "../sessions/door.ts";
import { readStateFile, updateStateFile } from "./lock-holder.ts";

/** A launched helper's job, and when it was launched (epoch ms). */
type HelperJob = LaunchedJob & { at: number };
type HelperJobs = { jobs?: HelperJob[] };

/** The file of SESSIONS's launched helpers: in .headless, as every *.json of SESSIONS itself is taken for a record. */
export const helperJobsFile = (sessions: string) => join(sessions, ".headless", "push-helpers.json");

/**
 * Keeps the job a helper's launch printed (OUT: headless.ts launch's key=value lines). A failure
 * is one line and never the launch's: the helper runs, and a retry would push twice.
 */
export function recordHelper(sessions: string, out: string, now = Date.now()) {
  const f = new Map(out.split("\n").map((l) => [l.split("=", 1)[0] as string, l.slice(l.indexOf("=") + 1)]));
  const bgId = f.get("bgId");
  const pid = Number(f.get("pid"));
  try {
    if (!bgId || !(pid > 0)) throw new Error("its launch printed no job id or pid");
    const job: HelperJob = {
      bgId,
      configDir: f.get("configDir"),
      sessionId: f.get("sessionId"),
      pid,
      started: f.get("started"),
      at: now,
    };
    updateStateFile<HelperJobs>(helperJobsFile(sessions), (s) => {
      s.jobs = [...(s.jobs ?? []), job];
    });
  } catch (e) {
    console.error(`push helper: its session won't be removed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Removes each recorded helper that has ended from its program's list, as sessions' removeEnded has it. */
export function removeEndedHelpers(sessions: string, out: (line: string) => void, now = Date.now()) {
  const file = helperJobsFile(sessions);
  for (const job of readStateFile<HelperJobs>(file).jobs ?? []) {
    const kept = removeEnded(job, "push helper", out, now);
    if (kept === job) continue;
    updateStateFile<HelperJobs>(file, (s) => {
      s.jobs = (s.jobs ?? []).flatMap((j) => (j.bgId !== job.bgId ? [j] : kept ? [kept] : []));
    });
  }
}
