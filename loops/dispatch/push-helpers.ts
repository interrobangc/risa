// The push helper's clean-up (RISA-3266): a helper (base.ts launchHelper) ends itself once it
// has pushed, but its stopped session stays in Claude Code's list, and it can't remove itself
// after its own stop. So each launch's job is kept on disk, beside the settings files of the
// sessions folder (a dispatcher restart loses none), and a later tick removes the ones that
// have ended with `claude rm <id>` (the Claude adapter's `remove`), under the job's own config
// folder. Only a job recorded here is ever removed, never one found by name.
import { join } from "node:path";
import { CLAUDE } from "../config/host.ts";
import { adapterFor } from "../providers/door.ts";
import { liveState } from "../sessions/sessions.ts";
import { readStateFile, updateStateFile } from "./lock-holder.ts";

/** A launched helper's job: its record's fields, when it was launched (epoch ms), and the removals that failed. */
type HelperJob = {
  bgId: string;
  configDir?: string;
  sessionId?: string;
  pid: number;
  started?: string;
  at: number;
  tries?: number;
};
type HelperJobs = { jobs?: HelperJob[] };

/** How many times a job's removal is tried, one a tick. */
export const REMOVE_TRIES = 3;
/** How long a job whose state can't be read is kept. */
const UNREAD_KEEP_MS = 24 * 3600_000;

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

/**
 * Removes each recorded helper that has ended. One still running is left alone, as is one whose
 * state can't be read, until it is a day old. A failed removal is said once, at the first, and
 * tried REMOVE_TRIES times in all.
 */
export function removeEndedHelpers(sessions: string, out: (line: string) => void, now = Date.now()) {
  const file = helperJobsFile(sessions);
  for (const job of readStateFile<HelperJobs>(file).jobs ?? []) {
    const live = liveState({ ...job, headless: "true" });
    if (live.state === "live") continue;
    let keep: HelperJob | null = null;
    if (live.state === "unknown") {
      if (now - job.at < UNREAD_KEEP_MS) continue;
      out(`push helper: ${job.bgId} left in the list, its state unreadable for a day: ${live.cause}`);
    } else {
      const r = adapterFor(CLAUDE).remove(job);
      const tries = (job.tries ?? 0) + 1;
      if (!r.ok && tries === 1)
        out(`push helper: removing ${job.bgId} failed (tried ${REMOVE_TRIES} times in all): ${r.said}`);
      if (!r.ok && tries < REMOVE_TRIES) keep = { ...job, tries };
    }
    updateStateFile<HelperJobs>(file, (s) => {
      s.jobs = (s.jobs ?? []).flatMap((j) => (j.bgId !== job.bgId ? [j] : keep ? [keep] : []));
    });
  }
}
