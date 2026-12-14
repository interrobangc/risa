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
//     waves, which the wave cap's proposal over the whole PRD reads (check-plan.mjs).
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
//     a landing of the plan alone doesn't.
//   - slicesLeft(planText): the slices the plan's _Status_ table still has to
//     run (any State that isn't finished: merged, landed, done, dropped, moved,
//     split out, cut, skipped), and each `## Slice <n>` heading numbered above
//     the table's highest row (a slice the table never listed, RISA-1248; one
//     below it is a row status-trim moved out), or null when _Status_ has no
//     slice table to read. A row's Slice cell is read by its leading number
//     (`5 Shell and poll hook` is slice 5).
//   - planLeft(repo, branch, trunk, planText): slicesLeft, less each slice a
//     landing of the branch brought the trunk (skeptics.mjs mergedSlices over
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
//     BLOCKED then too, and less TRIAGED when given (only rm's work-left passes
//     it): a topic left with only blocked or triaged items frees its lane, never
//     marked done (itemsLeft still lists them). Inbox and open items stay left.
//   - planAt(repo, branch, topic, planning): the topic's plan at BRANCH, as
//     landedTopics reads it ("" when missing).
//   - localBranches(repo): every local branch and its sha, one `git for-each-ref`
//     (RISA-3585): landedTopics and finish's landedWithCode read a topic's branch
//     there, never a `rev-parse` per topic.
//   - trunkFactsAt(repo, trunk, heads): the trunk's history the landing search reads,
//     once per trunk sha within withTickMemo (a dispatcher tick: its gather, resume
//     and finish), never kept past it.
//
// CLI:
//   node landed.mjs tail <repo> <branch> <trunk> <topic>
//       → one line: <kind> <landing sha or -> <commits past it>
//   node landed.mjs slices-left <plan file> [<repo> <branch> <trunk>]   the
//       slices left, one line, space-separated (empty: none); exit 2 when there
//       is no table to read (with the branch: and no landing of it brought code,
//       planLeft). A plan file of - reads stdin.
//   node landed.mjs done-flags <topic>        stdin: `backlog prd list
//       --json`; prints the flags to set (exit 0), or why not (exit 1)
//   node landed.mjs held <topic>              stdin: `backlog prd list --json`;
//                                      exit 0 when the topic's row is flagged hold
//   node landed.mjs items-left        stdin: the items' JSON; prints the ids
//                                      left (exit 1), or nothing (exit 0)
//   node landed.mjs work-left         stdin: the items' JSON; prints the ids of
//                                      work left with no slice left, blocked,
//                                      triaged and in-progress ones left out
//                                      (exit 1), or nothing (exit 0)
//   node landed.mjs parked            stdin: the items' JSON; prints the
//                                      not-finished ids by status, `<ids>
//                                      blocked; <ids> triaged` (RISA-3930)
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isMarkdownDoc } from "../package-diff.ts";
import { gitMissingPath, isMain } from "../shared/is-main.mjs";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { branchKinds, loadConfig, planningStore } from "../config/config.ts";
import { mergedSlices, revertedSlices } from "../asks/skeptics.mjs";

const BACKLOG = join(import.meta.dirname, "../../backlog/backlog.mjs");

/** A State that means the slice has nothing left to run. */
const FINISHED = /^(merged|landed|done|dropped|moved|split out|cut|skipped|stopped|no-op|no op|noop)\b/i;

/** A table row's cells: "| a | b |" → ["a", "b"]. */
const cells = (/** @type {string} */ line) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

/** The _Status_ section's slice table as {slice, state} rows, or null when it has none. */
export function sliceStates(/** @type {string} */ planText) {
  const m = /^## Status[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(planText ?? "");
  if (!m) return null;
  const lines = m[1].split("\n").filter((l) => l.trim().startsWith("|"));
  const head = lines.findIndex((l) => /^slice$/i.test(cells(l)[0] ?? ""));
  if (head < 0) return null;
  const col = cells(lines[head]).findIndex((c) => /^state$/i.test(c));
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

/** The plan's `## Slice <n>` headings (status-trim's SLICE_HEADING), as numbers. */
const sliceHeadings = (/** @type {string} */ planText) =>
  [...(planText ?? "").matchAll(/^#{2,4}[ \t]+Slice[ \t]+(\d+)\b/gim)].map((m) => Number(m[1]));

/**
 * The slices still to run, or null when the plan's _Status_ has no slice table: the rows
 * not finished, then the headings above the table's highest row (never listed in it).
 */
export function slicesLeft(/** @type {string} */ planText) {
  const rows = sliceStates(planText);
  if (!rows) return null;
  const left = rows.filter((r) => !FINISHED.test(r.state)).map((r) => r.slice);
  if (!rows.length) return left;
  const top = Math.max(...rows.map((r) => Number(r.slice)));
  const unlisted = [...new Set(sliceHeadings(planText).filter((n) => n > top))].sort((a, b) => a - b);
  return [...left, ...unlisted.map(String)];
}

/**
 * @param {{ topic: string, flags: string[] }[]} rows the registry (`list --json`)
 * @param {string} topic
 * @returns {{ flags: string[] } | { skip: string }}
 */
export function doneFlags(rows, topic) {
  const row = rows.find((r) => r.topic === topic);
  if (!row) return { skip: `the PRD table has no row ${topic}` };
  if (row.flags.includes("standing")) return { skip: `${topic} is standing: it never finishes` };
  if (row.flags.includes("done")) return { skip: `${topic} is already done` };
  return { flags: [...row.flags.filter((f) => f !== "hold" && f !== "replan"), "done"] };
}

/** The backlog statuses that need no more work (backlog/format.mjs FINISHED). */
const ITEM_FINISHED = ["landed", "staging", "live", "dropped"];

const git = (/** @type {string} */ repo, /** @type {string[]} */ args) =>
  execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
const tryGit = (/** @type {string} */ repo, /** @type {string[]} */ args) => {
  try {
    return git(repo, args);
  } catch (e) {
    // git's exit 1 ("no such ref") and a path the ref doesn't hold are normal absences.
    const { status, stderr, message } = /** @type {Error & { status?: number, stderr?: string }} */ (e);
    if (status !== 1 && !gitMissingPath(stderr ?? ""))
      console.error(`landed: git ${args[0]} failed: ${message}`);
    return null;
  }
};
const lines = (/** @type {string | null} */ s) => (s ? s.split("\n").filter(Boolean) : []);

/**
 * The trunk's history the landing search reads, once for many branches.
 * @param {string} repo @param {string} trunk
 */
function trunkFacts(repo, trunk) {
  return {
    firstParent: new Set(lines(tryGit(repo, ["rev-list", "--first-parent", trunk, "--"]))),
    merges: lines(tryGit(repo, ["rev-list", "--first-parent", "--merges", "--parents", trunk, "--"])).map(
      (l) => l.split(" "),
    ),
  };
}

/**
 * Every local branch of REPO and its sha, by short name, from one `git for-each-ref`
 * (RISA-3585): a topic's branch is looked up here, never with a `rev-parse` per topic.
 * Throws when REPO can't be read.
 * @param {string} repo @returns {Map<string, string>}
 */
export function localBranches(repo) {
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const l of lines(git(repo, ["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads/"]))) {
    const at = l.indexOf(" ");
    out.set(l.slice(at + 1).replace(/^refs\/heads\//, ""), l.slice(0, at));
  }
  return out;
}

/** The open tick's trunk facts, by repo and trunk sha (withTickMemo); null: none open. */
/** @type {Map<string, ReturnType<typeof trunkFacts>> | null} */
let tickMemo = null;

/**
 * FN's result, with the trunk's facts (trunkFactsAt) read once per trunk sha while it runs:
 * a dispatcher tick's gather, resume and finish share them (RISA-3585). Keyed by the sha, so
 * a trunk moved mid-tick is read again; dropped when FN returns, never kept across ticks.
 * A call inside an open one shares it.
 * @template T @param {() => T} fn @returns {T}
 */
export function withTickMemo(fn) {
  if (tickMemo) return fn();
  tickMemo = new Map();
  try {
    return fn();
  } finally {
    tickMemo = null;
  }
}

/**
 * The trunk's facts (trunkFacts) at the sha HEADS (localBranches) gives TRUNK: within
 * withTickMemo read once per sha; a trunk that isn't a local branch is read each time.
 * @param {string} repo @param {string} trunk @param {Map<string, string>} heads
 */
export function trunkFactsAt(repo, trunk, heads) {
  const sha = heads.get(trunk);
  if (!tickMemo || !sha) return trunkFacts(repo, trunk);
  const key = `${repo}\0${sha}`;
  let t = tickMemo.get(key);
  if (!t) tickMemo.set(key, (t = trunkFacts(repo, sha)));
  return t;
}

/**
 * The branch's own first-parent line: its commits, not the trunk's.
 * @param {string} repo @param {string} branch @param {ReturnType<typeof trunkFacts>} t
 */
const ownLine = (repo, branch, t) =>
  new Set(
    lines(tryGit(repo, ["rev-list", "--first-parent", branch, "--"])).filter((c) => !t.firstParent.has(c)),
  );

/**
 * @param {string} repo @param {string} branch @param {ReturnType<typeof trunkFacts>} t
 * @returns {{ sha: string, tip: string } | null} the landing merge, and the branch's tip it brought
 */
function landingIn(repo, branch, t) {
  const own = ownLine(repo, branch, t);
  if (!own.size) return null;
  const m = t.merges.find((parts) => parts.slice(2).some((p) => own.has(p)));
  return m ? { sha: m[0], tip: m.slice(2).find((p) => own.has(p)) ?? "" } : null;
}

/**
 * Every landing of the branch on the trunk, newest first.
 * @param {string} repo @param {string} branch @param {string} trunk
 * @returns {{ sha: string, tip: string }[]}
 */
export function landingsOf(repo, branch, trunk) {
  const t = trunkFacts(repo, trunk);
  const own = ownLine(repo, branch, t);
  return t.merges.flatMap((parts) => {
    const tip = parts.slice(2).find((p) => own.has(p));
    return tip ? [{ sha: /** @type {string} */ (parts[0]), tip }] : [];
  });
}

/** @param {string} repo @param {string} branch @param {string} trunk */
export function lastLanding(repo, branch, trunk) {
  return landingIn(repo, branch, trunkFacts(repo, trunk));
}

/**
 * @typedef {"merged" | "unlanded" | "empty" | "plan" | "docs" | "code"} TailKind
 * @param {string} repo @param {string} branch @param {string} trunk @param {string} topic
 * @param {ReturnType<typeof trunkFacts>} [t]
 * @returns {{ kind: TailKind, landing: string | null, commits: number, files: string[] }}
 */
export function tailOf(repo, branch, trunk, topic, t = trunkFacts(repo, trunk)) {
  const landing = landingIn(repo, branch, t)?.sha ?? null;
  const commits = Number(tryGit(repo, ["rev-list", "--count", `${trunk}..${branch}`, "--"]) ?? NaN);
  if (commits === 0) return { kind: "merged", landing, commits, files: [] };
  if (!landing) return { kind: "unlanded", landing, commits, files: [] };
  // Three dots: the branch's own changes since it and the trunk last met (a sync after the landing included).
  const files = lines(tryGit(repo, ["diff", "--name-only", "--no-renames", `${trunk}...${branch}`, "--"]));
  /** @type {TailKind} */
  const kind = !files.length
    ? "empty"
    : files.every((f) => f === `plans/${topic}-plan.md`)
      ? "plan"
      : files.every(isMarkdownDoc)
        ? "docs"
        : "code";
  return { kind, landing, commits, files };
}

/**
 * Whether any landing of the branch brought the trunk something other than
 * Markdown (isMarkdownDoc): its work, not just its plan.
 * @param {string} repo @param {string} branch @param {ReturnType<typeof trunkFacts>} t
 */
function landedCode(repo, branch, t) {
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
 * (`<merge>^1..<merge>`), oldest first, a slice merge (skeptics.mjs mergedSlices) adding
 * its slice and a redo's revert (revertedSlices) taking it back out until a later merge.
 * @param {string} repo @param {string} branch @param {string} topic @param {ReturnType<typeof trunkFacts>} t
 */
function landedSlices(repo, branch, topic, t) {
  const own = ownLine(repo, branch, t);
  /** @type {Set<number>} */
  const out = new Set();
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
 * The slices the branch's plan still has to run, as slicesLeft reads them, less those
 * a landing of the branch brought the trunk whatever the plan says (RISA-3097: a slice
 * whose row status-trim moved out reads as unlisted); with no slice table, [] (finished)
 * once a landing of the branch brought code, else null.
 * @param {string} repo @param {string} branch @param {string} trunk @param {string} planText
 * @param {ReturnType<typeof trunkFacts>} [t]
 * @returns {string[] | null}
 */
export function planLeft(repo, branch, trunk, planText, t = trunkFacts(repo, trunk)) {
  const left = slicesLeft(planText);
  if (!left) return landedCode(repo, branch, t) ? [] : null;
  if (!left.length) return left;
  const landed = landedSlices(repo, branch, branch.slice(branch.lastIndexOf("/") + 1), t);
  return left.filter((n) => !landed.has(Number(n)));
}

/**
 * The slices a landing of the branch now leaves to a later one (the header's slicesAfter).
 * @param {string} repo @param {string} branch @param {string} trunk @param {string} planText
 * @returns {number[]}
 */
export function slicesAfter(repo, branch, trunk, planText) {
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
 * @param {string} repo @param {string} branch @param {string} topic @param {boolean} planning
 */
export function planAt(repo, branch, topic, planning) {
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
    const { status, message } = /** @type {Error & { status?: number }} */ (e);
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
 * no landing or a code tail isn't one. Never throws: an unreadable repo gives {}.
 * @param {string} repo @param {string[]} topics @param {string} [trunk]
 * @returns {Record<string, { sha: string }>}
 */
export function landedTopics(repo, topics, trunk) {
  /** @type {Record<string, { sha: string }>} */
  const out = {};
  if (!topics.length) return out;
  try {
    const kinds = branchKinds();
    const tr = trunk ?? kinds.trunk;
    const planning = planningStore(loadConfig().config) !== null;
    const heads = localBranches(repo);
    let t = null;
    for (const topic of topics) {
      const branch = kinds.branch("prd", topic);
      if (!heads.has(branch)) continue;
      t ??= trunkFactsAt(repo, tr, heads);
      const tail = tailOf(repo, branch, tr, topic, t);
      if (!tail.landing || tail.kind === "unlanded" || tail.kind === "code") continue;
      const left = planLeft(repo, branch, tr, planAt(repo, branch, topic, planning), t);
      if (left && !left.length) out[topic] = { sha: tail.landing };
    }
  } catch {
    // fallback: the repo can't be read: no guard, as before
  }
  return out;
}

/** The ids of the items not finished. @param {{ id: string, status: string }[]} items */
export function itemsLeft(items) {
  return items.filter((i) => !ITEM_FINISHED.includes(i.status)).map((i) => i.id);
}

/** The ids of the in-progress items. @param {{ id: string, status: string }[]} items */
export function inProgressOf(items) {
  return items.filter((i) => i.status === "in-progress").map((i) => i.id);
}

/** The ids of the blocked items (RISA-1268). @param {{ id: string, status: string }[]} items */
export function blockedOf(items) {
  return items.filter((i) => i.status === "blocked").map((i) => i.id);
}

/** The ids of the triaged items (RISA-2504). @param {{ id: string, status: string }[]} items */
export function triagedOf(items) {
  return items.filter((i) => i.status === "triaged").map((i) => i.id);
}

/**
 * The blocked and triaged ids, as rm's close line names them (RISA-3930): `<ids> blocked; <ids>
 * triaged`, either part left out when empty. @param {{ id: string, status: string }[]} items
 */
export function parkedPhrase(items) {
  return [
    [blockedOf(items), "blocked"],
    [triagedOf(items), "triaged"],
  ]
    .filter(([ids]) => ids.length)
    .map(([ids, word]) => `${/** @type {string[]} */ (ids).join(", ")} ${word}`)
    .join("; ");
}

/**
 * The item ids truly left of a topic's work (RISA-1308): LEFT (itemsLeft), less INPROGRESS when the
 * plan has no slice left (SLICES_LEFT is []), since rm's close-out sweep lands those (RISA-1293),
 * and less BLOCKED then too: a topic left with only blocked items is closed, not done (RISA-1268);
 * less TRIAGED as well when given (rm's work-left only, RISA-2504): follow-ups awaiting rehome.
 * A slice left, or no table to read (null), keeps them left.
 * @param {string[]} left @param {string[] | undefined} inProgress
 * @param {string[] | null | undefined} slicesLeft @param {string[]} [blocked] @param {string[]} [triaged]
 */
export function workItemsLeft(left, inProgress, slicesLeft, blocked = [], triaged = []) {
  const out = new Set(slicesLeft?.length === 0 ? [...(inProgress ?? []), ...blocked, ...triaged] : []);
  return left.filter((id) => !out.has(id));
}

/**
 * The topic's items (`backlog list --all --prd <topic> --json`, run in REPO as a child), or null
 * when the list can't be read. @param {string} repo @param {string} topic
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ id: string, status: string }[] | null}
 */
export function itemsOf(repo, topic, env = process.env) {
  try {
    const out = execFileSync(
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
    console.error(`landed: couldn't list the items of ${topic}: ${/** @type {Error} */ (e).message}`);
    return null;
  }
}

/**
 * The topic's items not finished (itemsOf), or null when the list can't be read.
 * @param {string} repo @param {string} topic @param {NodeJS.ProcessEnv} [env]
 * @returns {string[] | null}
 */
export function itemsLeftOf(repo, topic, env = process.env) {
  const items = itemsOf(repo, topic, env);
  return items && itemsLeft(items);
}

if (isMain(import.meta.url)) {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === "tail" && args.length === 4) {
    const [repo, branch, trunk, topic] = /** @type {[string, string, string, string]} */ (args);
    const t = tailOf(repo, branch, trunk, topic);
    console.log(`${t.kind} ${t.landing ?? "-"} ${t.commits}`);
  } else if (cmd === "slices-left") {
    let text = "";
    try {
      text = readFileSync(args[0] === "-" ? 0 : (args[0] ?? ""), "utf8");
    } catch (e) {
      // fallback: no plan: no table
      const { code, message } = /** @type {NodeJS.ErrnoException} */ (e);
      if (code !== "ENOENT") console.error(`landed: couldn't read the plan: ${message}`);
    }
    const [repo, branch, trunk] = args.slice(1);
    const left = repo && branch && trunk ? planLeft(repo, branch, trunk, text) : slicesLeft(text);
    if (!left) process.exit(2);
    console.log(left.join(" "));
  } else if (cmd === "done-flags") {
    const d = doneFlags(JSON.parse(readFileSync(0, "utf8")), args[0] ?? "");
    if ("skip" in d) {
      console.log(d.skip);
      process.exit(1);
    }
    console.log(d.flags.join(","));
  } else if (cmd === "held") {
    /** @type {{ topic: string, flags: string[] }[]} */
    const rows = JSON.parse(readFileSync(0, "utf8"));
    process.exit(rows.find((r) => r.topic === args[0])?.flags.includes("hold") ? 0 : 1);
  } else if (cmd === "items-left") {
    const left = itemsLeft(JSON.parse(readFileSync(0, "utf8")));
    if (left.length) {
      console.log(left.join(", "));
      process.exit(1);
    }
  } else if (cmd === "work-left") {
    const items = JSON.parse(readFileSync(0, "utf8"));
    const left = workItemsLeft(itemsLeft(items), inProgressOf(items), [], blockedOf(items), triagedOf(items));
    if (left.length) {
      console.log(left.join(", "));
      process.exit(1);
    }
  } else if (cmd === "parked") {
    console.log(parkedPhrase(JSON.parse(readFileSync(0, "utf8"))));
  } else {
    console.error(
      "usage: landed.mjs tail <repo> <branch> <trunk> <topic> | slices-left <plan> [<repo> <branch> <trunk>] | done-flags <topic> | held <topic> | items-left | work-left | parked",
    );
    process.exit(2);
  }
}
