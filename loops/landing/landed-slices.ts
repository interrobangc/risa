// What a landed branch still carries, and which of its plan's slices the trunk holds (cut from
// landed.ts, RISA-5042). A landing leaves commits past it: a status written after the final land kept
// a branch for ever and the dispatcher started its topic nine times over (B-431).
//
//   - tailOf(repo, branch, trunk, topic): the kind of the branch past its last
//     landing: `merged` (the trunk has all of it), `unlanded` (no landing),
//     `empty` (commits whose diff is nothing), `plan` (only its own plan file:
//     the status after the landing, dropped), `docs` (Markdown only: landed by
//     rm), `code` (anything else, a prompt's words included (package-diff.ts's
//     isMarkdownDoc, RISA-3559): the topic isn't finished).
//   - landedWithCode(repo, topics, trunk): the topics whose last landing is in the trunk and with code
//     past it (tailOf `code`): { [topic]: { sha } }. The caller leaves standing topics out, as for
//     landedTopics.
//   - planLeft(repo, branch, trunk, planText): slicesLeft (planning's), less each slice a
//     landing of the branch brought the trunk (shared/slice-subjects.ts mergedSlices over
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
import { isMarkdownDoc } from "../package-diff.ts";
import { branchKinds, loadConfig } from "../config/config.ts";
import { mergedSlices, revertedSlices } from "../shared/slice-subjects.ts";
import { planFile, sliceSections, slicesLeft, statusRows } from "../planning/door.ts";
import {
  type Bounds,
  type TrunkFacts,
  eachTopic,
  gitWithin,
  landingIn,
  lines,
  localBranches,
  ownLine,
  trunkFacts,
  trunkFactsAt,
  trunkNames,
  tryGit,
  unreadHere,
} from "./trunk-facts.ts";

export type Config = Record<string, any>;

/** The plan's `## Slice <n>` headings (`## Part <n>` in a plan of parts), as numbers. */
const sliceHeadings = (planText: string): number[] => sliceSections(planText).map((s) => s.n);

export type TailKind = "merged" | "unlanded" | "empty" | "plan" | "docs" | "code";

/** The project's config; empty, so the defaults, with none, or with one that doesn't load, which is said. */
export const configOrNone = (): Config => {
  try {
    return loadConfig().config;
  } catch (e) {
    if ((e as { code?: string }).code !== "ENOENT")
      console.error(
        `landed: the config doesn't load, so plans are taken to be in plans/: ${(e as Error).message}`,
      );
    return {};
  }
};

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
  return { landing, commits, ...ownChanges(repo, branch, trunk, topic) };
}

/**
 * The files the branch changed itself since it and the trunk last met (three dots: a sync after a landing included),
 * and their kind, whether it landed before or not.
 */
function ownChanges(
  repo: string,
  branch: string,
  trunk: string,
  topic: string,
): { kind: "empty" | "plan" | "docs" | "code"; files: string[] } {
  const files = lines(tryGit(repo, ["diff", "--name-only", "--no-renames", `${trunk}...${branch}`, "--"]));
  const plan = files.length ? planFile(configOrNone(), topic, "plan") : "";
  const kind = !files.length
    ? "empty"
    : files.every((f) => f === plan)
      ? "plan"
      : files.every(isMarkdownDoc)
        ? "docs"
        : "code";
  return { kind, files };
}

/**
 * MAIN's trunk to compare a branch with, no fetch: origin's as last fetched when it holds all of the local one (a
 * landing is there first, and a start is cut from it), else the local one.
 */
function trunkHere(main: string, trunk: string): string {
  const origin = `refs/remotes/origin/${trunk}`;
  const fetched = tryGit(main, ["rev-parse", "--verify", "--quiet", origin]) !== null;
  return fetched && tryGit(main, ["merge-base", "--is-ancestor", trunk, origin]) !== null ? origin : trunk;
}

/**
 * Whether BRANCH's commits past TRUNK leave no file changed (a parked commit and its revert, RISA-5580), landed
 * before or not. False where git can't say.
 */
export function changesNothing(repo: string, branch: string, trunk: string): boolean {
  const files = tryGit(repo, ["diff", "--name-only", "--no-renames", `${trunk}...${branch}`, "--"]);
  return files !== null && files.trim() === "";
}

/** Whether TOPIC's prd branch in MAIN holds code the trunk (trunkHere) lacks: tailOf's `code`, or a change with nothing landed yet. */
export const holdsCode = (main: string, topic: string) => {
  const kinds = branchKinds();
  const branch = kinds.branch("prd", topic);
  const trunk = trunkHere(main, kinds.trunk);
  const { kind } = tailOf(main, branch, trunk, topic);
  return kind === "code" || (kind === "unlanded" && !changesNothing(main, branch, trunk));
};

/**
 * Whether TOPIC's prd branch in MAIN holds a commit that isn't landed (RISA-5225), or null where git can't say within
 * MS. Compared with one trunk, trunkHere's. Commits that change nothing, or only the topic's own plan, are none, landed or not.
 */
export function unlandedWork(main: string, topic: string, ms = 20_000): boolean | null {
  try {
    return gitWithin(ms, () => {
      const kinds = branchKinds();
      const branch = kinds.branch("prd", topic);
      const trunk = trunkHere(main, kinds.trunk);
      const tail = tailOf(main, branch, trunk, topic);
      const { kind } = tail.kind === "unlanded" ? ownChanges(main, branch, trunk, topic) : tail;
      return kind === "code" || kind === "docs";
    });
  } catch (e) {
    console.error(`landed: whether ${topic} has commits not landed can't be read: ${(e as Error).message}`);
    return null;
  }
}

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
 * (`<merge>^1..<merge>`), oldest first, a slice merge (shared/slice-subjects.ts mergedSlices) adding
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
export function restartedLanding(
  repo: string,
  trunk: string,
  topic: string,
  planText: string,
  t: TrunkFacts,
): string | null {
  const rows = statusRows(planText);
  if (!rows) return null;
  const landed = trunkSlices(repo, trunk, topic, t);
  const newest = [...landed.values()].at(-1);
  if (!newest) return null;
  const need = [
    ...(slicesLeft(planText) ?? []).map(Number),
    ...rows.filter((r) => /^merged\b/i.test(r.state)).map((r) => r.n),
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
  const listed = new Set((statusRows(planText) ?? []).map((r) => r.n));
  return (planLeft(repo, branch, trunk, planText) ?? [])
    .map(Number)
    .filter((n) => listed.has(n) && !now.has(n));
}

/** The topics whose last landing is in the trunk with code past it. Never throws; BOUNDS as eachTopic has them. */
export function landedWithCode(
  repo: string,
  topics: string[],
  trunk?: string,
  bounds?: Bounds,
): Record<string, { sha: string }> {
  try {
    const kinds = branchKinds();
    const tr = trunk ?? kinds.trunk;
    return eachTopic(
      topics,
      // One read of the branches, not a rev-parse per topic (RISA-3585); no topic, no read.
      () => factsFor(repo, tr, topics),
      (topic, { heads, t }) => {
        const branch = kinds.branch("prd", topic);
        if (!t || !heads.has(branch)) return undefined;
        const tail = tailOf(repo, branch, tr, topic, t);
        return tail.landing && tail.kind === "code" ? { sha: tail.landing } : undefined;
      },
      bounds,
    );
  } catch (e) {
    unreadHere(`the landed topics with code: ${(e as Error).message}`);
    console.error(`finish: couldn't read the landed topics with code: ${(e as Error).message}`);
    return {};
  }
}

/** The branches of REPO, and the facts of its TRUNK where one of TOPICS has a branch (else null: nothing asks for them). */
export function factsFor(
  repo: string,
  trunk: string,
  topics: string[],
): { heads: Map<string, string>; t: TrunkFacts | null } {
  const heads = localBranches(repo);
  const kinds = branchKinds();
  const asked = topics.some((topic) => heads.has(kinds.branch("prd", topic)));
  return { heads, t: asked ? trunkFactsAt(repo, trunk, heads) : null };
}
