// How long a check usually takes: the median and the slowest of its last passing runs, by mode and by
// its branch's kind. Values in, values out: the caller reads the check log (parseLog, check-times.ts).
import { branchKinds } from "../config/config.ts";
import { median, type Run } from "./check-times.ts";

/** The usual time of some work over its last samples; the seconds are null with no sample. */
export type Usual = { samples: number; medianSeconds: number | null; slowestSeconds: number | null };

/** The usual time over the LAST of SAMPLES (seconds, oldest first). */
export function usualOfLast(samples: number[], last = 20): Usual {
  const kept = samples.slice(-last);
  return {
    samples: kept.length,
    medianSeconds: kept.length ? median(kept) : null,
    slowestSeconds: kept.length ? Math.max(...kept) : null,
  };
}

/**
 * The usual time of a check: of RUNS (the check log's) that passed, by MODE (quick, slice, full) and
 * BRANCHKIND (slice, prd, plan, hotfix, or other for a bare name), over the LAST samples by start.
 * An unset filter matches anything.
 */
export function usualCheck(
  runs: Run[],
  { mode, branchKind, last }: { mode?: string; branchKind?: string; last?: number } = {},
): Usual {
  // The config's kinds once, not found again for each of thousands of samples (RISA-4558).
  const kinds = branchKind ? branchKinds() : null;
  const kindOf = (branch: string) => kinds?.kindOf(branch) ?? "other";
  const samples = runs
    .filter(
      (r) => r.exit === 0 && (!mode || r.mode === mode) && (!branchKind || kindOf(r.branch) === branchKind),
    )
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    .map((r) => r.seconds);
  return usualOfLast(samples, last);
}
