// The hot files of the running topics: check-plan's rule on a draft naming one, and the code review's
// slice rules. The registry's rows and the topics already landed are handed in.
import { liveHot } from "../config/config.ts";

/** A registry row, the fields hotTopics reads. */
export interface PrdRow {
  topic: string;
  state: string;
  hot: string[];
  after?: string[];
  flags?: string[];
}
export type RunningHot = { ok: true; running: PrdRow[] } | { ok: false; error: string };

/**
 * The rows whose hot files a topic `own` can clash with: running, with hot files, other
 * than `own` and the topics `own`'s row lists in `after` (it starts only once they are
 * done; no own row: none skipped), but never a `standing` one, which is never done
 * (RISA-1737). A non-standing topic named in LANDED (landedTopics': its last wave has landed)
 * holds no files: its row reads `running` until its worktree goes (RISA-2502). Pure.
 */
export function hotTopics(rows: PrdRow[], own: string, landed: Record<string, unknown> = {}): PrdRow[] {
  const after = new Set(rows.find((x) => x.topic === own)?.after ?? []);
  return rows.filter(
    (x) =>
      x.state === "running" &&
      x.topic !== own &&
      (!after.has(x.topic) || isStanding(x)) &&
      (isStanding(x) || !Object.hasOwn(landed, x.topic)) &&
      liveHot(x.hot).length,
  );
}

/** Whether a registry row is flagged `standing` (a topic that never closes). */
export const isStanding = (row: { flags?: string[] }) => row.flags?.includes("standing") === true;

/**
 * The running topics OWN can clash with and their hot files (hotTopics), over the registry's ROWS less
 * those whose last wave has landed (LANDED, asked of the other running non-standing topics), or why
 * they can't be read (the error's first line).
 */
export function runningHot(
  own: string,
  {
    rows,
    landed,
  }: { rows: () => PrdRow[]; landed: (topics: string[], rows: PrdRow[]) => Record<string, unknown> },
): RunningHot {
  try {
    const all = rows();
    const topics = all
      .filter((x) => x.state === "running" && x.topic !== own && !isStanding(x))
      .map((x) => x.topic);
    return { ok: true, running: hotTopics(all, own, landed(topics, all)) };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return { ok: false, error: error.trim().split("\n")[0] || "prd list --json failed" };
  }
}
