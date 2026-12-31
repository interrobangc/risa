// CodeRabbit's timing against a PR's merge (RISA-4058): `risa land` merges a wave PR
// minutes after opening it, and CodeRabbit's review takes longer, so this reads, for a PR
// or the last N merged PRs, when CodeRabbit last spoke (a review or a comment by
// coderabbitai[bot]) and whether that was before or after the merge. Landing neither
// waits on nor reads it; .coderabbit.yaml's reviews.abort_on_close: false lets a review
// finish after the merge.
//
//   risa coderabbit timing [--pr <n>] [--last <n>]
//                      one line a PR: number, merged at, CodeRabbit's last at (none),
//                      before or after the merge and the minutes between
//   risa coderabbit findings | stats   CodeRabbit's inline findings filed as fix items, and
//                      the two-week test's counts (coderabbit-findings.ts, RISA-4059)
//
// gh's JSON (`gh pr view`/`gh pr list --json number,mergedAt,comments,reviews`) is parsed
// into lines by timingLines, a pure function; a gh failure exits 1.
import { loadConfig } from "../config/config.ts";
import { gh } from "../config/host.ts";
import { isMain } from "../shared/is-main.mjs";
import {
  FINDINGS_USAGE,
  FindingsExit,
  findingsCommand,
  isCodeRabbit,
  STATS_USAGE,
  statsCommand,
} from "./coderabbit-findings.ts";

const USAGE = "usage: risa coderabbit timing [--pr <n>] [--last <n>]";
/** gh's fields each PR is read with. */
const FIELDS = "number,mergedAt,comments,reviews";
/** The PRs read when neither --pr nor --last is given. */
const DEFAULT_LAST = 10;

type Author = { login?: string } | null | undefined;
type Note = { author?: Author; createdAt?: string; submittedAt?: string; updatedAt?: string };
/** One PR as gh's --json gives it. */
export type PrJson = { number: number; mergedAt?: string | null; comments?: Note[]; reviews?: Note[] };

/** When a review or comment last moved: submitted, else edited, else created. */
const noteAt = (n: Note) => n.submittedAt || n.updatedAt || n.createdAt || "";

/** The latest time CodeRabbit spoke on PR, or null. */
export function lastCodeRabbit(pr: PrJson): string | null {
  let last: string | null = null;
  for (const n of [...(pr.reviews ?? []), ...(pr.comments ?? [])]) {
    if (!isCodeRabbit(n.author)) continue;
    const at = noteAt(n);
    if (at && (!last || Date.parse(at) > Date.parse(last))) last = at;
  }
  return last;
}

/** One PR's line: number, merged at, CodeRabbit's last at (none), before/after and the minutes. */
export function timingLine(pr: PrJson): string {
  const merged = pr.mergedAt || "unmerged";
  const last = lastCodeRabbit(pr);
  if (!last) return `#${pr.number}  merged ${merged}  coderabbit none`;
  if (!pr.mergedAt) return `#${pr.number}  merged unmerged  coderabbit ${last}`;
  const mins = Math.round((Date.parse(last) - Date.parse(pr.mergedAt)) / 60_000);
  const when = mins > 0 ? `after, ${mins} min` : `before, ${-mins} min`;
  return `#${pr.number}  merged ${merged}  coderabbit ${last}  ${when}`;
}

/** gh's JSON (one PR object or a list of them) as one line a PR. */
export function timingLines(json: string): string[] {
  const parsed = JSON.parse(json) as PrJson | PrJson[];
  return (Array.isArray(parsed) ? parsed : [parsed]).map(timingLine);
}

/** A refusal: the message, exit 1. */
class TimingExit extends Error {}

/** A positive whole number from FLAG's value. */
const count = (flag: string, v: string | undefined) => {
  if (!v || !/^[1-9]\d*$/.test(v)) throw new TimingExit(`${flag} needs a positive number\n${USAGE}`);
  return v;
};

/** The command: its output lines. */
export function coderabbit(argv: string[], run = gh): string[] {
  const [verb, ...rest] = argv;
  if (verb === "--help" || verb === "-h") return [USAGE, FINDINGS_USAGE, STATS_USAGE];
  if (verb === "findings")
    return findingsCommand(rest, { run, topic: loadConfig().config.codeRabbit?.topic });
  if (verb === "stats") return statsCommand(rest, { run });
  if (verb !== "timing") throw new TimingExit(USAGE);
  let pr: string | undefined;
  let last: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--pr") pr = count(a, rest[++i]);
    else if (a === "--last") last = count(a, rest[++i]);
    else if (a === "--help" || a === "-h") return [USAGE];
    else throw new TimingExit(`unknown argument ${a}\n${USAGE}`);
  }
  if (pr && last) throw new TimingExit(`--pr and --last don't go together\n${USAGE}`);
  const args = pr
    ? ["pr", "view", pr, "--json", FIELDS]
    : ["pr", "list", "--state", "merged", "--limit", last ?? String(DEFAULT_LAST), "--json", FIELDS];
  const r = run(args);
  if (!r.ok) throw new TimingExit(`gh ${args.slice(0, 2).join(" ")} failed${r.out ? `: ${r.out}` : ""}`);
  return timingLines(r.out);
}

if (isMain(import.meta.url)) {
  try {
    for (const line of coderabbit(process.argv.slice(2))) console.log(line);
  } catch (e) {
    if (!(e instanceof TimingExit || e instanceof FindingsExit || e instanceof SyntaxError)) throw e;
    console.error(`coderabbit: ${e.message}`);
    process.exit(1);
  }
}
