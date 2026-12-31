// CodeRabbit's findings as fix items, and the two-week test's counts (RISA-4059). Landing
// never waits on CodeRabbit: its review mostly finishes after the merge (`coderabbit
// timing`), so what sweeps the merged PRs comes later: with `codeRabbit.topic` in the project's config each
// landing, once it is in (land-after-acts.ts, RISA-4756); without it whoever runs the command by hand.
//
//   risa coderabbit findings [--pr <n>] [--last <n>] [--file]
//                      each coderabbitai[bot] inline review comment on the merged PR (or the
//                      last n merged, 5 by default) not yet filed; --file files each as a
//                      bug in codeRabbit.topic (fixes-bug-later without it), triaged, its note naming the PR, file and line,
//                      link, severity and the comment's id (the dedupe key, in the item's note)
//   risa coderabbit stats [--since <date>]
//                      since the date (default: 14 days ago): PRs merged, those with a
//                      CodeRabbit review, findings filed, and of those fixed and dismissed
//
// The parsing (gh's JSON to findings, the filed ids, the counts) is pure; gh and the backlog
// are passed in, so the test reads fictional JSON with no network.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";

export const FINDINGS_USAGE = "usage: risa coderabbit findings [--pr <n>] [--last <n>] [--file]";
export const STATS_USAGE = "usage: risa coderabbit stats [--since <yyyy-mm-dd>]";
/** The PRs read when neither --pr nor --last is given. */
const DEFAULT_LAST = 5;
/** The merged PRs read to find the last N by merge time: gh lists them by creation. */
const SCAN = 100;
/** The stats window's default, in days. */
const DEFAULT_DAYS = 14;
/** Where a filed finding goes in a project that names no topic (`codeRabbit.topic`). */
const TOPIC = "fixes-bug-later";
/** The dedupe key in a filed item's note: the comment's id. */
const MARK = "coderabbit-comment:";
const BACKLOG = join(import.meta.dirname, "../commands/backlog-front.ts");

type Author = { login?: string } | null | undefined;
/** CodeRabbit's login, as GitHub's GraphQL (gh) or its REST API gives it. */
export const isCodeRabbit = (a: Author) => a?.login === "coderabbitai" || a?.login === "coderabbitai[bot]";

/** One inline review comment as GitHub's REST API gives it (pulls/<n>/comments). */
export type ReviewComment = {
  id: number;
  user?: Author;
  path?: string;
  line?: number | null;
  original_line?: number | null;
  /** Set on a reply in a thread: only a thread's first comment is a finding. */
  in_reply_to_id?: number | null;
  html_url?: string;
  body?: string;
};

/** One CodeRabbit inline comment, ready to file. */
export type Finding = {
  id: number;
  pr: number;
  path: string;
  line: number | null;
  url: string;
  severity: string;
  title: string;
};

/** A backlog item as `backlog list --json --notes` gives it. */
export type Item = { id: string; status: string; notes?: string };

/** gh's output: one JSON array, or one object a line (`--jq '.[]'`), or arrays a page. */
function parseMany<T>(json: string): T[] {
  const text = json.trim();
  if (!text) return [];
  try {
    const one = JSON.parse(text) as T | T[];
    return Array.isArray(one) ? one : [one];
  } catch {
    return text
      .split("\n")
      .filter((l) => l.trim())
      .flatMap((l) => {
        const v = JSON.parse(l) as T | T[];
        return Array.isArray(v) ? v : [v];
      });
  }
}

/** BODY's lines with HTML comments and tags gone, trimmed, empty ones dropped. */
const textLines = (body: string) =>
  body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]*>/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

/** The severity CodeRabbit's header line names (**Minor** · …, _🟠 Major_), else its kind (_🧹 Nitpick_). */
export function severityOf(body: string): string {
  const head = textLines(body)[0] ?? "";
  const level = head.match(/(?<![a-z])(Critical|Major|Minor|Trivial|Info)(?![a-z])/i);
  if (level) return level[1].toLowerCase();
  const kind = head.match(
    /(?<![a-z])(Potential issue|Refactor suggestion|Nitpick|Verification agent)(?![a-z])/i,
  );
  return kind ? kind[1].toLowerCase() : "unknown";
}

/** The finding's one-line title: its first all-bold line after the header, else its first plain line. */
function titleOf(body: string): string {
  const lines = textLines(body).slice(1);
  const bold = lines.find((l) => /^\*\*[^*]+\*\*$/.test(l));
  const plain = lines.find((l) => !l.startsWith("_") && !l.startsWith("```"));
  const t = (bold ?? plain ?? "CodeRabbit finding").replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
  return t.length > 120 ? `${t.slice(0, 117)}...` : t;
}

/** PR's CodeRabbit inline comments from gh's JSON, one finding each; others' and thread replies are left out. */
export function findingsFrom(pr: number, json: string): Finding[] {
  return parseMany<ReviewComment>(json)
    .filter((c) => isCodeRabbit(c.user) && typeof c.id === "number" && c.in_reply_to_id == null)
    .map((c) => ({
      id: c.id,
      pr,
      path: c.path ?? "",
      line: c.line ?? c.original_line ?? null,
      url: c.html_url ?? "",
      severity: severityOf(c.body ?? ""),
      title: titleOf(c.body ?? ""),
    }));
}

/** The comment ids items' notes already carry, with the PR each names. */
export function filedIds(items: Item[]): Map<number, number | null> {
  const ids = new Map<number, number | null>();
  for (const it of items)
    for (const m of (it.notes ?? "").matchAll(/coderabbit-comment:(\d+)(?: pr:#(\d+))?/g))
      ids.set(Number(m[1]), m[2] ? Number(m[2]) : null);
  return ids;
}

/** FINDINGS less those already filed. */
export const unfiled = (findings: Finding[], items: Item[]) => {
  const filed = filedIds(items);
  return findings.filter((f) => !filed.has(f.id));
};

/** A filed finding's note: PR, file and line, link, severity, then the dedupe key. */
export const noteOf = (f: Finding) =>
  `CodeRabbit on PR #${f.pr}, ${f.path}${f.line ? `:${f.line}` : ""}, severity ${f.severity}: ${f.url} (${MARK}${f.id} pr:#${f.pr})`;

/** Statuses an item counts as fixed by. */
const FIXED = new Set(["done", "landed", "staging", "live"]);

/** The two-week test's counts. */
export type Stats = { merged: number; reviewed: number; filed: number; fixed: number; dismissed: number };

/** One merged PR as gh's --json number,reviews gives it. */
export type MergedPr = { number: number; reviews?: { author?: Author; state?: string }[] };

/**
 * The counts over PRS (merged since the date) and ITEMS: a review is finished when
 * CodeRabbit submitted one (not pending); a filed finding counts when its PR is in PRS.
 */
export function statsOf(prs: MergedPr[], items: Item[]): Stats {
  const numbers = new Set(prs.map((p) => p.number));
  const reviewed = prs.filter((p) =>
    (p.reviews ?? []).some((r) => isCodeRabbit(r.author) && r.state !== "PENDING"),
  ).length;
  const s: Stats = { merged: prs.length, reviewed, filed: 0, fixed: 0, dismissed: 0 };
  for (const it of items) {
    const prsOf = [...filedIds([it]).values()];
    if (!prsOf.length || !prsOf.some((n) => n === null || numbers.has(n))) continue;
    s.filed++;
    if (FIXED.has(it.status)) s.fixed++;
    else if (it.status === "dropped") s.dismissed++;
  }
  return s;
}

/** A refusal: the message, exit 1. */
export class FindingsExit extends Error {}

type Gh = (args: string[]) => { ok: boolean; out: string };
type Backlog = (args: string[]) => { status: number | null; stdout: string; stderr: string };
/** RUN is gh (config/host.ts), passed in by coderabbit-timing.ts, the command's entry. */
export type Io = { run: Gh; backlog?: Backlog; today?: () => Date };
/** TOPIC: where the findings are filed. */
type FindingsIo = Io & { topic?: string };

const backlogCli: Backlog = (args) => {
  const r = spawnSync(process.execPath, [...TS_HOOK_ARGS, BACKLOG, ...args], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? r.error?.message ?? "" };
};

const ghOr = (run: Gh, args: string[]) => {
  const r = run(args);
  if (!r.ok) throw new FindingsExit(`gh ${args.slice(0, 2).join(" ")} failed${r.out ? `: ${r.out}` : ""}`);
  return r.out;
};

/** Every item, archived too, with its notes. */
function allItems(backlog: Backlog): Item[] {
  const r = backlog(["list", "--all", "--json", "--notes"]);
  if (r.status !== 0) throw new FindingsExit(`backlog list failed: ${(r.stderr || r.stdout).trim()}`);
  return parseMany<Item>(r.stdout);
}

const count = (flag: string, v: string | undefined, usage: string) => {
  if (!v || !/^[1-9]\d*$/.test(v)) throw new FindingsExit(`${flag} needs a positive number\n${usage}`);
  return v;
};

/** The N PRs merged last, by mergedAt (gh's merged list is ordered by creation). */
export const lastMerged = (prs: { number: number; mergedAt?: string | null }[], n: number) =>
  prs
    .filter((p) => p.mergedAt)
    .sort((a, b) => Date.parse(b.mergedAt as string) - Date.parse(a.mergedAt as string))
    .slice(0, n)
    .map((p) => p.number);

/** `coderabbit findings`: its output lines. */
export function findingsCommand(argv: string[], io: FindingsIo): string[] {
  const { run, backlog = backlogCli, topic = TOPIC } = io;
  let pr: string | undefined;
  let last: string | undefined;
  let file = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--pr") pr = count(a, argv[++i], FINDINGS_USAGE);
    else if (a === "--last") last = count(a, argv[++i], FINDINGS_USAGE);
    else if (a === "--file") file = true;
    else if (a === "--help" || a === "-h") return [FINDINGS_USAGE];
    else throw new FindingsExit(`unknown argument ${a}\n${FINDINGS_USAGE}`);
  }
  if (pr && last) throw new FindingsExit(`--pr and --last don't go together\n${FINDINGS_USAGE}`);
  const numbers = pr
    ? [Number(pr)]
    : lastMerged(
        parseMany<{ number: number; mergedAt?: string | null }>(
          ghOr(run, [
            "pr",
            "list",
            "--state",
            "merged",
            "--limit",
            String(SCAN),
            "--json",
            "number,mergedAt",
          ]),
        ),
        Number(last ?? DEFAULT_LAST),
      );
  const found = numbers.flatMap((n) =>
    findingsFrom(
      n,
      ghOr(run, ["api", `repos/{owner}/{repo}/pulls/${n}/comments`, "--paginate", "--jq", ".[]"]),
    ),
  );
  const todo = unfiled(found, allItems(backlog));
  const lines = [
    `${found.length} finding(s) on ${numbers.length} PR(s), ${found.length - todo.length} already filed`,
  ];
  for (const f of todo) {
    const where = `#${f.pr} ${f.path}${f.line ? `:${f.line}` : ""} [${f.severity}] ${f.title}`;
    if (!file) {
      lines.push(`would file: ${where}`);
      continue;
    }
    const title = `CodeRabbit on PR #${f.pr}: ${f.title}`;
    const r = backlog([
      "add",
      "bug",
      title,
      "--prd",
      topic,
      "--status",
      "triaged",
      "--note",
      noteOf(f),
      "--anyway",
    ]);
    if (r.status !== 0)
      throw new FindingsExit(`backlog add failed for ${f.url}: ${(r.stderr || r.stdout).trim()}`);
    lines.push(`filed: ${where}${r.stdout.trim() ? ` (${r.stdout.trim().split("\n")[0]})` : ""}`);
  }
  return lines;
}

/** `coderabbit stats`: its output lines. */
export function statsCommand(argv: string[], io: Io): string[] {
  const { run, backlog = backlogCli, today = () => new Date() } = io;
  let since: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--since") {
      since = argv[++i];
      if (!since || !/^\d{4}-\d{2}-\d{2}$/.test(since))
        throw new FindingsExit(`--since needs a date\n${STATS_USAGE}`);
    } else if (a === "--help" || a === "-h") return [STATS_USAGE];
    else throw new FindingsExit(`unknown argument ${a}\n${STATS_USAGE}`);
  }
  since ??= new Date(today().getTime() - DEFAULT_DAYS * 86_400_000).toISOString().slice(0, 10);
  const prs = parseMany<MergedPr>(
    ghOr(run, [
      "pr",
      "list",
      "--state",
      "merged",
      "--search",
      `merged:>=${since}`,
      "--limit",
      "1000",
      "--json",
      "number,reviews",
      "--jq",
      ".[] | {number, reviews: [.reviews[] | {author, state}]}",
    ]),
  );
  const s = statsOf(prs, allItems(backlog));
  return [
    `since ${since}: ${s.merged} PR(s) merged, ${s.reviewed} with a finished CodeRabbit review`,
    `findings filed ${s.filed}: fixed ${s.fixed}, dismissed ${s.dismissed}, open ${s.filed - s.fixed - s.dismissed}`,
  ];
}
