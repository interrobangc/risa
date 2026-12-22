// A prd/ branch's last landing in the trunk, and what the branch carries past
// it (B-431: planner-3's orchestrator committed its 'landed' status after the
// final land, so rm kept the branch, never set done, and the dispatcher started
// the topic nine times over).
//
//   - lastLanding(repo, branch, trunk): the trunk's newest first-parent merge
//     whose second parent is on the branch's own first-parent line (its own
//     commits, not the trunk's), or null when the branch never landed. A slice
//     merge or a dev sync on the branch is first-parent there too, so a sync
//     after the landing still finds it.
//   - landingsOf(repo, branch, trunk): every such merge, newest first, each with
//     the branch tip it brought ([] when the branch never landed): a PRD's earlier
//     waves, which the wave cap's proposal over the whole PRD reads (check-plan.ts).
//   - tailOf(repo, branch, trunk, topic): the kind of the branch past that
//     landing: `merged` (the trunk has all of it), `unlanded` (no landing),
//     `empty` (commits whose diff is nothing), `plan` (only its own plan file:
//     the status after the landing, dropped), `docs` (Markdown only: landed by
//     rm), `code` (anything else, a prompt's words included (package-diff.ts's
//     isMarkdownDoc, RISA-3559): the topic isn't finished).
//   - landedTopics(repo, topics, trunk): for the dispatcher's guard, the topics
//     whose last landing is in the trunk, with nothing but docs past it and no
//     slice left in the branch's plan (with inbox.planning, the plan's home's: `backlog
//     plans show <topic> plan --ref <branch>`, the store's copy for a store topic, run
//     as a child so nothing here imports backlog/): { [topic]: { sha } }. A plan with no
//     slice table left (RISA-1197: a close-out that rewrote _Status_ and dropped
//     it, or removed the plan) counts as finished once a landing brought code:
//     a landing of the plan alone doesn't. A branch with no commits of its own (the
//     dispatcher restarted the topic once its landed branch was gone, RISA-4519) is
//     read from the trunk (restartedLanding): landed only when the trunk holds its
//     slices, every planned one is finished, no item is left, not even a triaged or
//     in-progress one, and its row isn't standing (OPTS: the rows and items the
//     caller has read, else read as children, for such a branch alone).
//   - slicesLeft(planText): the slices the plan's _Status_ table still has to
//     run, or the parts of a plan of parts (any State that isn't finished: merged, landed, done, dropped, moved,
//     split out, cut, skipped), and each `## Slice <n>` heading numbered above
//     the table's highest row (a slice the table never listed, RISA-1248; one
//     below it is a row status-trim moved out), or null when _Status_ has no
//     slice table to read. A row's Slice cell is read by its leading number
//     (`5 Shell and poll hook` is slice 5).
//   - planLeft(repo, branch, trunk, planText): slicesLeft, less each slice a
//     landing of the branch brought the trunk (skeptics.ts mergedSlices over
//     its subjects, oldest first, less one a redo's revert took back out since:
//     RISA-3097, a trimmed row's heading read as unlisted; the history file is
//     never read), but a
//     plan with no slice table reads as finished ([]) once a landing of the
//     branch brought code (RISA-1197), else null: what landedTopics and rm both
//     read (RISA-1205).
//   - slicesAfter(repo, branch, trunk, planText): the slices a landing of the branch now
//     leaves to a later one: planLeft's that have a _Status_ row, less those the branch
//     already merged (a row may lag it); [] when the table or the branch can't be read
//     (cross-gate.ts, RISA-3498).
//   - doneFlags(rows, topic): the flags rm and land write to mark TOPIC done
//     (its flags plus done, less hold and replan: done wins), or why they write none: no row, a
//     standing topic, or already done. (sessions/rotate.ts re-exports both.)
//   - itemsLeft(items): the ids of a topic's items that aren't finished (landed,
//     staging, live or dropped), from `backlog list --all --prd <t> --json`.
//   - itemsOf(repo, topic): that list ({ id, status }), run as a child in REPO;
//     null when it can't be read. itemsLeftOf(repo, topic): itemsLeft of it.
//   - inProgressOf(items): the ids of the in-progress ones.
//   - blockedOf(items): the ids of the blocked ones (status blocked: waiting on
//     another item, RISA-1268).
//   - triagedOf(items): the ids of the triaged ones (follow-ups filed during the
//     run, awaiting rehome by the backlog session, RISA-2504).
//   - workItemsLeft(left, inProgress, slicesLeft, blocked, triaged): the item ids
//     truly left (RISA-1308), what finish's decision and the dispatcher's guard
//     both read: LEFT (itemsLeft), less INPROGRESS once no slice is left
//     (slicesLeft is []): rm's close-out sweep lands those (RISA-1293); less
//     BLOCKED then too, and less TRIAGED when given (rm's work-left, finish and the guard pass
//     it): a topic left with only blocked or triaged items frees its lane, never
//     marked done (itemsLeft still lists them). Inbox and open items stay left.
//   - planAt(repo, branch, topic, planning): the topic's plan at BRANCH, as
//     landedTopics reads it ("" when missing).
//   - localBranches(repo): every local branch and its sha, one `git for-each-ref`
//     (RISA-3585): landedTopics and finish's landedWithCode read a topic's branch
//     there, never a `rev-parse` per topic; once a dispatcher tick (withTickMemo,
//     RISA-4427), its gather, resume and finish sharing it.
//   - trunkFactsAt(repo, trunk, heads): the trunk's history the landing search reads,
//     once per trunk sha within withTickMemo (a dispatcher tick: its gather, resume
//     and finish), never kept past it.
//
// CLI:
//   node landed.ts tail <repo> <branch> <trunk> <topic>
//       → one line: <kind> <landing sha or -> <commits past it>
//   node landed.ts slices-left <plan file> [<repo> <branch> <trunk>]   the
//       slices left, one line, space-separated (empty: none); exit 2 when there
//       is no table to read (with the branch: and no landing of it brought code,
//       planLeft). A plan file of - reads stdin.
//   node landed.ts done-flags <topic>        stdin: `backlog prd list
//       --json`; prints the flags to set (exit 0), or why not (exit 1)
//   node landed.ts items-left        stdin: the items' JSON; prints the ids
//                                      left (exit 1), or nothing (exit 0)
//   node landed.ts work-left         stdin: the items' JSON; prints the ids of
//                                      work left with no slice left, blocked,
//                                      triaged and in-progress ones left out
//                                      (exit 1), or nothing (exit 0)
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { isMarkdownDoc } from "../package-diff.ts";
import { gitMissingPath, isMain } from "../shared/is-main.mjs";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { branchKinds, loadConfig, planningStore } from "../config/config.ts";
import { mergedSlices, revertedSlices } from "../asks/skeptics.ts";
import { planKind, sliceSections } from "../prompts/slice-fields.ts";
import { tickForget, tickRead, withTickMemo } from "../shared/tick-memo.ts";

export { withTickMemo };

const require = createRequire(import.meta.url);
const BACKLOG = join(import.meta.dirname, "../commands/backlog-front.ts");

/** A topic's backlog item, as `backlog list --json` gives it. */
export type Item = { id: string; status: string };

/** A PRD registry row, as `backlog prd list --json` gives it. */
export type RegistryRow = { topic: string; flags: string[] };

/** A State that means the slice has nothing left to run. */
const FINISHED = /^(merged|landed|done|dropped|moved|split out|cut|skipped|stopped|no-op|no op|noop)\b/i;

/** A table row's cells: "| a | b |" → ["a", "b"]. */
const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

/** The _Status_ section's slice table (a plan of parts' part table, planKind) as {slice, state} rows, or null when it has none. */
export function sliceStates(planText: string | null | undefined): { slice: string; state: string }[] | null {
  const m = /^## Status[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(planText ?? "");
  if (!m) return null;
  const lines = (m[1] ?? "").split("\n").filter((l) => l.trim().startsWith("|"));
  const kind = planKind(planText ?? "");
  const head = lines.findIndex((l) => (cells(l)[0] ?? "").toLowerCase() === kind);
  if (head < 0) return null;
  const col = cells(lines[head] ?? "").findIndex((c) => /^state$/i.test(c));
  if (col < 0) return null;
  return lines
    .slice(head + 1)
    .map(cells)
    .flatMap((c) => {
      // The leading number: a row may carry the slice's title after it (RISA-1248),
      // after a colon too ("4: The storage card", RISA-1764).
      const n = /^\d+(?=[\s:]|$)/.exec((c[0] ?? "").replace(/[*_`]/g, ""))?.[0];
      return n ? [{ slice: n, state: (c[col] ?? "").replace(/[*_`✅]/g, "").trim() }] : [];
    });
}

/** The plan's `## Slice <n>` headings (`## Part <n>` in a plan of parts), as numbers. */
const sliceHeadings = (planText: string | null | undefined): number[] =>
  sliceSections(planText ?? "").map((s) => s.n);

/**
 * The slices still to run, or null when the plan's _Status_ has no slice table: the rows
 * not finished, then the headings above the table's highest row (never listed in it).
 */
export function slicesLeft(planText: string | null | undefined): string[] | null {
  const rows = sliceStates(planText);
  if (!rows) return null;
  const left = rows.filter((r) => !FINISHED.test(r.state)).map((r) => r.slice);
  if (!rows.length) return left;
  const top = Math.max(...rows.map((r) => Number(r.slice)));
  const unlisted = [...new Set(sliceHeadings(planText).filter((n) => n > top))].sort((a, b) => a - b);
  return [...left, ...unlisted.map(String)];
}

/** The flags to mark TOPIC done, from ROWS, the registry (`list --json`), or why none. */
export function doneFlags(rows: RegistryRow[], topic: string): { flags: string[] } | { skip: string } {
  const row = rows.find((r) => r.topic === topic);
  if (!row) return { skip: `the PRD table has no row ${topic}` };
  if (row.flags.includes("standing")) return { skip: `${topic} is standing: it never finishes` };
  if (row.flags.includes("done")) return { skip: `${topic} is already done` };
  return { flags: [...row.flags.filter((f) => f !== "hold" && f !== "replan"), "done"] };
}

const git = (repo: string, args: string[]): string =>
  execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
const tryGit = (repo: string, args: string[]): string | null => {
  try {
    return git(repo, args);
  } catch (e) {
    // git's exit 1 ("no such ref") and a path the ref doesn't hold are normal absences.
    const { status, stderr, message } = e as Error & { status?: number; stderr?: string };
    if (status !== 1 && !gitMissingPath(stderr ?? ""))
      console.error(`landed: git ${args[0]} failed: ${message}`);
    return null;
  }
};
const lines = (s: string | null): string[] => (s ? s.split("\n").filter(Boolean) : []);

/** The trunk's first-parent commits, its merges (each `<merge> <parents…>`, split) and their subjects. */
export type TrunkFacts = { firstParent: Set<string>; merges: string[][]; subjects: string[] };

/** The trunk's history the landing search reads, once for many branches. */
function trunkFacts(repo: string, trunk: string): TrunkFacts {
  const firstParent = new Set(lines(tryGit(repo, ["rev-list", "--first-parent", trunk, "--"])));
  // rev-list heads each entry with a `commit <sha>` line, which holds no tab.
  const read = ["rev-list", "--first-parent", "--merges", "--format=%H %P%x09%s", trunk, "--"];
  const merges = lines(tryGit(repo, read)).filter((l) => l.includes("\t"));
  return {
    firstParent,
    merges: merges.map((l) => l.slice(0, l.indexOf("\t")).split(" ")),
    subjects: merges.map((l) => l.slice(l.indexOf("\t") + 1)),
  };
}

/**
 * Whether a merge on the trunk names TOPIC, as a whole word (its scope, its branch, `<topic> wave 2`):
 * with none it never landed, which T, already read for every topic, answers with no git call (the
 * dispatcher asks each tick).
 */
const trunkNames = (t: TrunkFacts, topic: string): boolean =>
  t.subjects.some((s) => s.split(/[^\w-]+/).includes(topic));

/**
 * Every local branch of REPO and its sha, by short name, from one `git for-each-ref`
 * (RISA-3585): a topic's branch is looked up here, never with a `rev-parse` per topic.
 * Throws when REPO can't be read.
 */
export const localBranches = (repo: string): Map<string, string> =>
  tickRead(branchesKey(repo), () => readBranches(repo));

/** The key localBranches' read has within a tick. */
const branchesKey = (repo: string) => `local-branches\0${repo}`;

/** Drops the tick's read of REPO's branches: the next localBranches reads them as they are now. */
export const forgetLocalBranches = (repo: string) => tickForget(branchesKey(repo));

function readBranches(repo: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const l of lines(git(repo, ["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads/"]))) {
    const at = l.indexOf(" ");
    out.set(l.slice(at + 1).replace(/^refs\/heads\//, ""), l.slice(0, at));
  }
  return out;
}

/**
 * The trunk's facts (trunkFacts) at the sha HEADS (localBranches) gives TRUNK: within
 * withTickMemo read once per sha; a trunk that isn't a local branch is read each time.
 */
export function trunkFactsAt(repo: string, trunk: string, heads: Map<string, string>): TrunkFacts {
  const sha = heads.get(trunk);
  if (!sha) return trunkFacts(repo, trunk);
  return tickRead(`trunk-facts\0${repo}\0${sha}`, () => trunkFacts(repo, sha));
}

/** The branch's own first-parent line: its commits, not the trunk's. */
const ownLine = (repo: string, branch: string, t: TrunkFacts): Set<string> =>
  new Set(
    lines(tryGit(repo, ["rev-list", "--first-parent", branch, "--"])).filter((c) => !t.firstParent.has(c)),
  );

/** The landing merge, and the branch's tip it brought, or null. */
function landingIn(repo: string, branch: string, t: TrunkFacts): { sha: string; tip: string } | null {
  const own = ownLine(repo, branch, t);
  if (!own.size) return null;
  const m = t.merges.find((parts) => parts.slice(2).some((p) => own.has(p)));
  return m ? { sha: m[0] ?? "", tip: m.slice(2).find((p) => own.has(p)) ?? "" } : null;
}

/** Every landing of the branch on the trunk, newest first. */
export function landingsOf(repo: string, branch: string, trunk: string): { sha: string; tip: string }[] {
  const t = trunkFacts(repo, trunk);
  const own = ownLine(repo, branch, t);
  return t.merges.flatMap((parts) => {
    const tip = parts.slice(2).find((p) => own.has(p));
    return tip ? [{ sha: parts[0] as string, tip }] : [];
  });
}

/** The branch's newest landing on the trunk (landingIn), or null. */
export function lastLanding(
  repo: string,
  branch: string,
  trunk: string,
): { sha: string; tip: string } | null {
  return landingIn(repo, branch, trunkFacts(repo, trunk));
}

export type TailKind = "merged" | "unlanded" | "empty" | "plan" | "docs" | "code";

/** The kind of the branch past its last landing (the header's tailOf). */
export function tailOf(
  repo: string,
  branch: string,
  trunk: string,
  topic: string,
  t: TrunkFacts = trunkFacts(repo, trunk),
): { kind: TailKind; landing: string | null; commits: number; files: string[] } {
  const landing = landingIn(repo, branch, t)?.sha ?? null;
  const commits = Number(tryGit(repo, ["rev-list", "--count", `${trunk}..${branch}`, "--"]) ?? NaN);
  if (commits === 0) return { kind: "merged", landing, commits, files: [] };
  if (!landing) return { kind: "unlanded", landing, commits, files: [] };
  // Three dots: the branch's own changes since it and the trunk last met (a sync after the landing included).
  const files = lines(tryGit(repo, ["diff", "--name-only", "--no-renames", `${trunk}...${branch}`, "--"]));
  const kind: TailKind = !files.length
    ? "empty"
    : files.every((f) => f === `plans/${topic}-plan.md`)
      ? "plan"
      : files.every(isMarkdownDoc)
        ? "docs"
        : "code";
  return { kind, landing, commits, files };
}

/** Whether TOPIC's prd branch in MAIN holds code the trunk lacks (tailOf: `code`, or nothing landed yet). */
export const holdsCode = (main: string, topic: string) => {
  const kinds = branchKinds();
  const { kind } = tailOf(main, kinds.branch("prd", topic), kinds.trunk, topic);
  return kind === "code" || kind === "unlanded";
};

/**
 * Whether any landing of the branch brought the trunk something other than
 * Markdown (isMarkdownDoc): its work, not just its plan.
 */
function landedCode(repo: string, branch: string, t: TrunkFacts): boolean {
  const own = ownLine(repo, branch, t);
  return t.merges.some(
    (parts) =>
      parts.slice(2).some((p) => own.has(p)) &&
      lines(tryGit(repo, ["diff", "--name-only", "--no-renames", `${parts[0]}^1`, parts[0], "--"])).some(
        (f) => !isMarkdownDoc(f),
      ),
  );
}

/**
 * The slice numbers the branch's landings brought the trunk: the commits of each landing
 * (`<merge>^1..<merge>`), oldest first, a slice merge (skeptics.ts mergedSlices) adding
 * its slice and a redo's revert (revertedSlices) taking it back out until a later merge.
 * A branch with no commits of its own reads them from the trunk (trunkSlices, RISA-4519).
 */
function landedSlices(
  repo: string,
  branch: string,
  trunk: string,
  topic: string,
  t: TrunkFacts,
): Set<number> {
  const own = ownLine(repo, branch, t);
  if (!own.size) return new Set(trunkSlices(repo, trunk, topic, t).keys());
  const out = new Set<number>();
  for (const parts of [...t.merges].reverse()) {
    if (!parts.slice(2).some((p) => own.has(p))) continue;
    const range = `${parts[0]}^1..${parts[0]}`;
    for (const s of lines(tryGit(repo, ["log", "--reverse", "--format=%s", range, "--"]))) {
      for (const n of mergedSlices([s], topic)) out.add(n);
      for (const n of revertedSlices([s], topic)) out.delete(n);
    }
  }
  return out;
}

/**
 * The slices of TOPIC the trunk holds, each with its merge, whatever branch landed them: the
 * slice merges reachable from TRUNK but not on its first-parent line (a landing brought them),
 * oldest first, a redo's revert taking its slice back out, as landedSlices reads a landing.
 */
function trunkSlices(repo: string, trunk: string, topic: string, t: TrunkFacts): Map<number, string> {
  const out = new Map<number, string>();
  if (!trunkNames(t, topic)) return out;
  const log = ["log", "--reverse", "--topo-order", "--format=%H%x09%P%x09%s"];
  for (const l of lines(tryGit(repo, [...log, "--fixed-strings", `--grep=${topic}`, trunk, "--"]))) {
    const [sha = "", parents = "", ...rest] = l.split("\t");
    if (t.firstParent.has(sha)) continue;
    const s = rest.join("\t");
    if (parents.includes(" "))
      for (const n of mergedSlices([s], topic)) {
        out.delete(n);
        out.set(n, sha);
      }
    for (const n of revertedSlices([s], topic)) out.delete(n);
  }
  return out;
}

/**
 * The trunk's landing of TOPIC's work, for a branch with no commits of its own (RISA-4519), or
 * null: the merge that brought its newest slice, only when PLANTEXT's slice table has nothing
 * left to run. A row only `merged` (into a branch that may be gone) counts when the trunk holds
 * its slice, and so does each heading of a table with no rows.
 */
function restartedLanding(
  repo: string,
  trunk: string,
  topic: string,
  planText: string,
  t: TrunkFacts,
): string | null {
  const rows = sliceStates(planText);
  if (!rows) return null;
  const landed = trunkSlices(repo, trunk, topic, t);
  const newest = [...landed.values()].at(-1);
  if (!newest) return null;
  const need = [
    ...(slicesLeft(planText) ?? []).map(Number),
    ...rows.filter((r) => /^merged\b/i.test(r.state)).map((r) => Number(r.slice)),
    ...(rows.length ? [] : sliceHeadings(planText)),
  ];
  if (need.some((n) => !landed.has(n))) return null;
  const after = new Set(lines(tryGit(repo, ["rev-list", "--ancestry-path", `${newest}..${trunk}`, "--"])));
  // Newest first: the oldest merge holding the slice is its landing.
  return t.merges.filter((m) => after.has(m[0] ?? "")).at(-1)?.[0] ?? null;
}

/**
 * The slices the branch's plan still has to run, as slicesLeft reads them, less those
 * a landing of the branch brought the trunk whatever the plan says (RISA-3097: a slice
 * whose row status-trim moved out reads as unlisted); with no slice table, [] (finished)
 * once a landing of the branch brought code, else null.
 */
export function planLeft(
  repo: string,
  branch: string,
  trunk: string,
  planText: string,
  t: TrunkFacts = trunkFacts(repo, trunk),
): string[] | null {
  const left = slicesLeft(planText);
  if (!left) return landedCode(repo, branch, t) ? [] : null;
  if (!left.length) return left;
  const landed = landedSlices(repo, branch, trunk, branch.slice(branch.lastIndexOf("/") + 1), t);
  return left.filter((n) => !landed.has(Number(n)));
}

/**
 * The slices a landing of the branch now leaves to a later one (the header's slicesAfter).
 */
export function slicesAfter(repo: string, branch: string, trunk: string, planText: string): number[] {
  const subjects = tryGit(repo, ["log", "--format=%s", `${trunk}..${branch}`, "--"]);
  if (subjects === null) return [];
  const now = mergedSlices(lines(subjects), branch.slice(branch.lastIndexOf("/") + 1));
  const listed = new Set((sliceStates(planText) ?? []).map((r) => Number(r.slice)));
  return (planLeft(repo, branch, trunk, planText) ?? [])
    .map(Number)
    .filter((n) => listed.has(n) && !now.has(n));
}

/**
 * The topic's plan at BRANCH: with PLANNING, `backlog plans show` (the store's copy for a
 * store topic, else the branch's), else the branch's own copy; "" when missing.
 */
export function planAt(repo: string, branch: string, topic: string, planning: boolean): string {
  if (!planning) return tryGit(repo, ["show", `${branch}:plans/${topic}-plan.md`]) ?? "";
  try {
    return execFileSync(
      process.execPath,
      [...TS_HOOK_ARGS, BACKLOG, "plans", "show", topic, "plan", "--ref", branch],
      {
        cwd: repo,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        maxBuffer: 64 * 1024 * 1024,
      },
    );
  } catch (e) {
    const { status, message } = e as Error & { status?: number };
    // `plans show` exits 1 for a missing plan.
    if (status !== 1) console.error(`landed: couldn't read the plan of ${topic}: ${message}`);
    return "";
  }
}

/**
 * The topics the dispatcher must never start or reopen: a prd/ branch whose last
 * landing is in the trunk, nothing but docs past it, and no slice left in its
 * plan (the branch's copy; with inbox.planning, the plan's home's). With no slice table to read (a close-out dropped it,
 * RISA-1197), a landing that brought code stands for the plan: a topic whose
 * landings brought only Markdown (its plan) isn't one. A topic with no branch,
 * no landing or a code tail isn't one. A branch with no commits of its own is read
 * from the trunk (restartedLanding), never a standing topic's nor one with an item
 * left, an unreadable row or item list counting as either; ROWS and ITEMS stand in
 * for those reads. Never throws: an unreadable repo gives {}.
 */
export function landedTopics(
  repo: string,
  topics: string[],
  trunk?: string,
  opts: {
    rows?: { topic: string; flags?: string[] }[] | null;
    items?: (topic: string) => Item[] | null;
  } = {},
): Record<string, { sha: string }> {
  const out: Record<string, { sha: string }> = {};
  if (!topics.length) return out;
  let rows = opts.rows;
  const mayFinish = (topic: string) => {
    rows ??= rowsOf(repo);
    return !!rows && !rows.find((r) => r.topic === topic)?.flags?.includes("standing");
  };
  const noItemLeft = (topic: string) => {
    const items = opts.items ? opts.items(topic) : itemsOf(repo, topic);
    return !!items && !itemsLeft(items).length;
  };
  try {
    const kinds = branchKinds();
    const tr = trunk ?? kinds.trunk;
    const planning = planningStore(loadConfig().config) !== null;
    const heads = localBranches(repo);
    let t: TrunkFacts | null = null;
    for (const topic of topics) {
      const branch = kinds.branch("prd", topic);
      if (!heads.has(branch)) continue;
      t ??= trunkFactsAt(repo, tr, heads);
      const tail = tailOf(repo, branch, tr, topic, t);
      if (!tail.landing && tail.kind === "merged") {
        if (!trunkNames(t, topic) || !mayFinish(topic)) continue;
        const sha = restartedLanding(repo, tr, topic, planAt(repo, branch, topic, planning), t);
        if (sha && noItemLeft(topic)) out[topic] = { sha };
        continue;
      }
      if (!tail.landing || tail.kind === "unlanded" || tail.kind === "code") continue;
      const left = planLeft(repo, branch, tr, planAt(repo, branch, topic, planning), t);
      if (left && !left.length) out[topic] = { sha: tail.landing };
    }
  } catch {
    // fallback: the repo can't be read: no guard, as before
  }
  return out;
}

/** The ids of the items not finished. */
export function itemsLeft(items: Item[]): string[] {
  // Loaded here: project-check.ts reads this module in a copy of loops/ with no backlog/ beside it.
  const { isFinished }: typeof import("../../backlog/door.ts") = require("../../backlog/door.ts");
  return items.filter((i) => !isFinished(i)).map((i) => i.id);
}

/** The ids of the in-progress items. */
export function inProgressOf(items: Item[]): string[] {
  return items.filter((i) => i.status === "in-progress").map((i) => i.id);
}

/** The ids of the blocked items (RISA-1268). */
export function blockedOf(items: Item[]): string[] {
  return items.filter((i) => i.status === "blocked").map((i) => i.id);
}

/** The ids of the triaged items (RISA-2504). */
export function triagedOf(items: Item[]): string[] {
  return items.filter((i) => i.status === "triaged").map((i) => i.id);
}

/**
 * The blocked and triaged ids, as rm's close line names them (RISA-3930): `<ids> blocked; <ids>
 * triaged`, either part left out when empty.
 */
export function parkedPhrase(items: Item[]): string {
  const parts: [string[], string][] = [
    [blockedOf(items), "blocked"],
    [triagedOf(items), "triaged"],
  ];
  return parts
    .filter(([ids]) => ids.length)
    .map(([ids, word]) => `${ids.join(", ")} ${word}`)
    .join("; ");
}

/**
 * The item ids truly left of a topic's work (RISA-1308): LEFT (itemsLeft), less INPROGRESS when the
 * plan has no slice left (SLICES_LEFT is []), since rm's close-out sweep lands those (RISA-1293),
 * and less BLOCKED then too: a topic left with only blocked items is closed, not done (RISA-1268);
 * less TRIAGED as well when given (RISA-2504; rm, finish and the guard alike, RISA-4392): follow-ups awaiting rehome.
 * A slice left, or no table to read (null), keeps them left.
 */
export function workItemsLeft(
  left: string[],
  inProgress: string[] | undefined,
  slicesLeft: string[] | null | undefined,
  blocked: string[] = [],
  triaged: string[] = [],
): string[] {
  const out = new Set(slicesLeft?.length === 0 ? [...(inProgress ?? []), ...blocked, ...triaged] : []);
  return left.filter((id) => !out.has(id));
}

/**
 * The topic's items (`backlog list --all --prd <topic> --json`, run in REPO as a child), or null
 * when the list can't be read.
 */
export function itemsOf(repo: string, topic: string, env: NodeJS.ProcessEnv = process.env): Item[] | null {
  try {
    const out: string = execFileSync(
      process.execPath,
      [...TS_HOOK_ARGS, BACKLOG, "list", "--all", "--prd", topic, "--json"],
      {
        cwd: repo,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    return JSON.parse(out);
  } catch (e) {
    console.error(`landed: couldn't list the items of ${topic}: ${(e as Error).message}`);
    return null;
  }
}

/** The registry's rows (`backlog prd list --json`, run in REPO as a child), or null when unreadable. */
function rowsOf(repo: string): RegistryRow[] | null {
  try {
    const out = execFileSync(process.execPath, [...TS_HOOK_ARGS, BACKLOG, "prd", "list", "--json"], {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
    return JSON.parse(out);
  } catch (e) {
    console.error(`landed: couldn't list the PRD rows: ${(e as Error).message}`);
    return null;
  }
}

/**
 * The topic's items not finished (itemsOf), or null when the list can't be read.
 */
export function itemsLeftOf(
  repo: string,
  topic: string,
  env: NodeJS.ProcessEnv = process.env,
): string[] | null {
  const items = itemsOf(repo, topic, env);
  return items && itemsLeft(items);
}

if (isMain(import.meta.url)) {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === "tail" && args.length === 4) {
    const [repo, branch, trunk, topic] = args as [string, string, string, string];
    const t = tailOf(repo, branch, trunk, topic);
    console.log(`${t.kind} ${t.landing ?? "-"} ${t.commits}`);
  } else if (cmd === "slices-left") {
    let text = "";
    try {
      text = readFileSync(args[0] === "-" ? 0 : (args[0] ?? ""), "utf8");
    } catch (e) {
      // fallback: no plan: no table
      const { code, message } = e as NodeJS.ErrnoException;
      if (code !== "ENOENT") console.error(`landed: couldn't read the plan: ${message}`);
    }
    const [repo, branch, trunk] = args.slice(1);
    const left = repo && branch && trunk ? planLeft(repo, branch, trunk, text) : slicesLeft(text);
    if (!left) process.exit(2);
    else console.log(left.join(" "));
  } else if (cmd === "done-flags") {
    const d = doneFlags(JSON.parse(readFileSync(0, "utf8")) as RegistryRow[], args[0] ?? "");
    if ("skip" in d) {
      console.log(d.skip);
      process.exit(1);
    } else console.log(d.flags.join(","));
  } else if (cmd === "items-left") {
    const left = itemsLeft(JSON.parse(readFileSync(0, "utf8")) as Item[]);
    if (left.length) {
      console.log(left.join(", "));
      process.exit(1);
    }
  } else if (cmd === "work-left") {
    const items: Item[] = JSON.parse(readFileSync(0, "utf8"));
    const left = workItemsLeft(itemsLeft(items), inProgressOf(items), [], blockedOf(items), triagedOf(items));
    if (left.length) {
      console.log(left.join(", "));
      process.exit(1);
    }
  } else {
    console.error(
      "usage: landed.ts tail <repo> <branch> <trunk> <topic> | slices-left <plan> [<repo> <branch> <trunk>] | done-flags <topic> | items-left | work-left",
    );
    process.exit(2);
  }
}
