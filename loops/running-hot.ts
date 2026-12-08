// The running topics' hot files, as the registry (`backlog prd list --json`) works them out:
// check-plan's rule on a draft naming a hot file, and the code review's item 8 (skeptic.mjs).
// Its own module, importing nothing beyond loops/, so a copy of loops/ alone (the tests'
// copyLoops fixtures) still loads its callers (RISA-2870).
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { liveHot } from "./config.mjs";

/** A registry row, as `backlog prd list --json` prints it (the fields read here). */
export type PrdRow = { topic: string; state: string; hot: string[]; after?: string[] };

/** What runningTopics answers: the rows, or why they can't be read. */
export type RunningHot = { ok: true; running: PrdRow[] } | { ok: false; error: string };

/**
 * The rows whose hot files a topic `own` can clash with: running, with hot files, other
 * than `own` and the topics `own`'s row lists in `after` (it starts only once they are
 * done; no own row: none skipped). Pure.
 */
export function hotTopics(rows: PrdRow[], own: string): PrdRow[] {
  const after = new Set(rows.find((x) => x.topic === own)?.after ?? []);
  return rows.filter(
    (x) => x.state === "running" && x.topic !== own && !after.has(x.topic) && liveHot(x.hot).length,
  );
}

/**
 * The running topics `own` can clash with and their hot files (hotTopics), as
 * `backlog prd list --json` works them out (its reader, run in `cwd`'s checkout), or why
 * they can't be read.
 */
export function runningTopics(cwd: string, own: string): RunningHot {
  const r = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "../backlog/backlog.mjs"), "prd", "list", "--json"],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0)
    return {
      ok: false,
      error: (r.stderr || r.error?.message || "").trim().split("\n")[0] || `exit ${r.status}`,
    };
  try {
    return { ok: true, running: hotTopics(JSON.parse(r.stdout) as PrdRow[], own) };
  } catch {
    return { ok: false, error: "prd list --json printed no JSON" };
  }
}
