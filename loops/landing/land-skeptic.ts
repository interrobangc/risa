#!/usr/bin/env node
// What `land.sh` asks of the skeptic's records (review/door.ts): does a go cover
// this forced or unreviewed landing, and which Codex declines has the topic
// recorded since its last landing. A land verdict isn't spent, so a retry on the
// same tip works.
//
//   check --dir D --topic T --tip SHA --action force|no-review --id s1 [--id s2]
//         [--trunk REF --repo PATH [--docs RE]]
//       prints "s1 go: <why>" (exit 0), or the reason it doesn't count (exit 1); with
//       --trunk and --repo, a no-review go on an older tip that carries to SHA counts
//       (landCarriedGo), its line naming the carry
//   declines --dir D --topic T   one line per decline verdict since the last landing
//   round --dir D --topic T --tip SHA --repo PATH   the round the tip's code review needs next
//   landed --dir D --topic T     marks the landing, after the merge
//   code --dir D --topic T --tip SHA --trunk REF --repo PATH [--docs RE]
//       a topic wave's code review (codeGo): its go or override line (exit 0), or the
//       refusal naming the review to run (exit 1)
//   credits --dir D --topic T --tip SHA --trunk REF --repo PATH [--id s1]… [--docs RE]
//       --no-review with Codex out of credits (creditsGo): as code, the code ids given
//       deciding when there are any
//
// A crash in any command exits 2 with one line naming it on stdout, apart from a
// no-go's 1: land reads 2 as "the code gate couldn't be read" (RISA-2802).
//
// The landing mark is the skeptic module's (review/door.ts markLanded, lastLanded), in the records' store.
import { execFileSync } from "node:child_process";
import { isMain } from "../shared/is-main.mjs";

import { type CarryReport, carryReport, renamesTook } from "./carry.ts";
import { surelyStale } from "./carry-past.ts";
import { testsRefusal } from "./carry-refusals.ts";
import { CONTEXT_MAP, CONTEXT_PAIRS, TEST_TIMES, withTestTimes } from "./ci-paths.ts";
import type { Rename } from "./renumbered.ts";
import { gitIn } from "./phase-run.ts";
import { type Roles, nothingToReview, ordinaryDocs } from "./review-need.ts";
import { docsOnly } from "./trunk-drift.ts";
import { loadConfigOrExit, toolCmd } from "../config/config.ts";
import {
  FIX_FIRST,
  NO_ROUND_4,
  checkRecord,
  codeNextRound,
  getRecord,
  lastLanded,
  listRecords,
  markLanded,
} from "../review/door.ts";
import { heldHub } from "../store/hub-worker.ts";
import { withHeldHub } from "../store/tick-hub.ts";

/** The topic's landing mark (review keeps it, in the records' store). */
export { lastLanded, markLanded };

/**
 * The go that allows this action, from the ids given. A `no` on the same action
 * and tip refuses even beside a go. Pure, given the records.
 */
export function landGo(
  records: (any | null)[],
  wanted: { topic: string; tip: string; action: string },
  opts?: { now?: number; maxMin?: number },
): { ok: boolean; record?: any; reason?: string; refused?: boolean } {
  const refusal = records.find(
    (r) =>
      r?.kind === "land" &&
      r.topic === wanted.topic &&
      r.action === wanted.action &&
      r.tip === wanted.tip &&
      r.verdict === "no",
  );
  if (refusal) return { ok: false, refused: true, reason: `the skeptic said no: ${refusal.why}` };
  const reasons: string[] = [];
  for (const record of records) {
    // The repo checks with strict off, so `ok` doesn't narrow the union: both shapes in one.
    const result: { ok: boolean; reason?: string } = checkRecord(record, { use: "land", ...wanted }, opts);
    if (result.ok) return { ok: true, record };
    reasons.push(result.reason!);
  }
  return { ok: false, reason: reasons.join("; ") || "no skeptic record given" };
}

/**
 * A `--no-review` go on an older tip that carries to TIP (RISA-2534, RISA-2129): the
 * first of the records, a land go for this action whose own tip carries to TIP
 * (carryReport, overlap on: only plain TRUNK merges and docs since, the code diff the
 * reviewed one; never a renumbered migration, which only codeGo and Codex's clean carry
 * past), still fresh, unused and the topic's (checkRecord, read at its own tip).
 * A `no` for this action on TIP refuses first (landGo). Null when none carries.
 */
export function landCarriedGo(
  records: (any | null)[],
  wanted: { topic: string; tip: string; action: string },
  where: { trunk: string; repo: string; docs?: string },
  opts?: { now?: number; maxMin?: number },
): { ok: boolean; record?: any; reason?: string; from?: string } | null {
  if (wanted.action !== "no-review") return null;
  const carries = withTestTimes(where.docs ?? MARKDOWN);
  for (const r of records) {
    if (r?.kind !== "land" || r.action !== wanted.action || r.verdict !== "go" || !r.tip) continue;
    if (r.tip === wanted.tip) continue;
    const result: { ok: boolean; reason?: string } = checkRecord(
      r,
      { use: "land", ...wanted, tip: r.tip },
      opts,
    );
    if (!result.ok) continue;
    const seen = carryReport(where.repo, where.trunk, r.tip, wanted.tip, carries, { overlap: true });
    if (seen.why || seen.renames.length) continue;
    return { ok: true, record: r, from: r.tip };
  }
  return null;
}

/** A land record's line in the report. */
export const verdictLine = (r: any): string => `${r.id} ${r.verdict}: ${r.why}`;

/** The topic's Codex-decline verdicts since its last landing, oldest first. */
export function declinesSince(dir: string, topic: string): any[] {
  const since = lastLanded(dir, topic);
  return listRecords(dir, { topic }).filter(
    (r: any) => r.kind === "land" && r.action?.startsWith("decline ") && Date.parse(r.at) > since,
  );
}

/** What counts as docs for a land skeptic's carried go: Markdown (landing-lib.sh's docs_re). A code review's is ordinaryDocs. */
export const MARKDOWN = "\\.md$";

/** The CI durations table: a refresh of it alone carries a code go like docs (RISA-2392). */
export { TEST_TIMES };

/** Whether a commit of the branch's own in FROM..TO (not TRUNK's) changes the table. */
function refreshedTimes(repo: string, trunk: string, from: string, to: string): boolean {
  try {
    return !!execFileSync(
      "git",
      ["-C", repo, "rev-list", "-1", `${from}..${to}`, "--not", trunk, "--", TEST_TIMES],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  } catch (e) {
    console.error(`land-skeptic: git rev-list for the ${TEST_TIMES} refresh failed: ${(e as Error).message}`);
    return false;
  }
}

/**
 * Whether TRUNK...TIP is owed no code review: only docs and the durations table (RISA-4203), and moves of the Risa
 * pin by review-need.ts's rule, never by a local landing's DOCS (codeGo).
 */
function noneOwed(repo: string, trunk: string, tip: string, docs: string | Roles | undefined): boolean {
  try {
    return typeof docs === "string"
      ? docsOnly(gitIn(repo), trunk, tip, withTestTimes(docs, false))
      : nothingToReview(repo, trunk, tip, withTestTimes(ordinaryDocs(docs), false));
  } catch (e) {
    console.error(`land-skeptic: whether the change is owed a review can't be read: ${(e as Error).message}`);
    return false;
  }
}

/** What the code gate's walk asks of the checkout, each as it needs it. FROM: an older, reviewed tip. */
export type CodeFacts = {
  /** whether a review at FROM carries to the tip, and what the carry took */
  carry: (from: string) => CarryReport;
  /** why more than the reviewed diff's own tests and docs changed since FROM (null: only they), and those tests */
  tests: (from: string) => { why: string | null; tests: string[] };
  /** whether the branch refreshed the durations table since FROM */
  refreshed: (from: string) => boolean;
  /** whether the branch's diff is owed no review (noneOwed) */
  nothingToReview: () => boolean;
  /** the round the gate needs next (review's codeNextRound) */
  nextRound: () => number;
};

/** A code gate's answer: its line, the record it found, and on a refusal the round to run. */
export type CodeAnswer = { ok: boolean; line: string; record?: any; round?: number };

/**
 * A topic wave's code review on TIP: the topic's code records, newest first, give the
 * first whose tip is TIP, or whose older tip carries to TIP (carryRefusal: only plain
 * TRUNK merges and commits changing only ordinary docs (review-need.ts), ci/test-times.json or docs/context-map.json
 * since (a map or CI list the carry took is named in the line: RISA-2711, RISA-2708), the code diff
 * the reviewed one, even where TRUNK changed the topic's own files: RISA-2606, or where TRUNK
 * made the branch's own change in the reviewed content: RISA-2353; context-pairs.json counts
 * carry too, named: RISA-3672; so does a merge that only renumbered the branch's migration,
 * both names in the line: RISA-4659), or where that refuses, testsRefusal: only the reviewed
 * diff's own test files and docs since, on plain commits, named in the line (RISA-4056;
 * a non-test file or a test file new to the diff still needs its own review), so an older go
 * never carries past a newer blockers. A go or override passes, as does no record on a diff
 * with nothing to review (nothingToReview: RISA-4203); blockers or no record else refuses,
 * naming the review to run and its round (codeNextRound; none past round-3 blockers). RECORDS
 * are the topic's code records, newest first; FACTS are asked as the walk needs them. Pure.
 */
export function codeDecision(
  { records, topic, tip }: { records: any[]; topic: string; tip: string },
  facts: CodeFacts,
): CodeAnswer {
  const short = (sha: string) => sha.slice(0, 7);
  let found: any = null;
  let carried: string | null = null;
  let tookMap = false;
  let tookPairs = false;
  let tookLists: string[] = [];
  let tookRenames: Rename[] = [];
  let shifted = false;
  let tookTests: string[] = [];
  for (const r of records) {
    if (r.tip === tip) {
      found = r;
      break;
    }
    // Any verdict carries: a newer blockers on an older tip stops the walk before an
    // older go could carry past it.
    const seen = facts.carry(r.tip as string);
    if (!seen.why) {
      [found, carried, tookMap, tookLists, shifted] = [r, r.tip, seen.map, seen.lists, seen.context];
      tookPairs = seen.pairs;
      tookRenames = seen.renames;
      break;
    }
    // A fix to the reviewed diff's own tests only (a baseline, say) keeps the review, as
    // Codex's clean does (RISA-4056, RISA-4051).
    const tests = facts.tests(r.tip as string);
    if (!tests.why) {
      [found, carried, tookTests] = [r, r.tip, tests.tests];
      break;
    }
  }
  const took = [
    carried && facts.refreshed(carried) && `a ${TEST_TIMES} refresh`,
    tookMap && CONTEXT_MAP,
    tookPairs && `${CONTEXT_PAIRS} counts`,
    tookLists.length && `the trunk's CI lists (${tookLists.join(", ")})`,
    tookRenames.length && renamesTook(tookRenames),
  ].filter(Boolean);
  const since = tookTests.length
    ? `only docs and ${[...took, `the reviewed diff's tests (${tookTests.join(", ")})`].join(" and ")}`
    : took.length
      ? `only trunk merges, docs and ${took.join(" and ")}`
      : "only trunk merges and docs";
  // A clean sync merge that only shifted the hunks' context lines (RISA-2947).
  const past = shifted ? ", past a clean sync merge that only shifted context lines" : "";
  const from = carried ? `, carried from ${short(carried)}: ${since} since${past}` : "";
  if (found?.verdict === "go")
    return { ok: true, record: found, line: `code review: go on ${short(tip)} (${found.id})${from}` };
  if (found?.verdict === "override")
    return { ok: true, record: found, line: `code review: override ${found.id}: ${found.why}${from}` };
  if (!found && facts.nothingToReview())
    return {
      ok: true,
      line: `code review: none needed on ${short(tip)}, the diff is only ordinary docs, a move of the Risa pin or a ${TEST_TIMES} refresh`,
    };
  // The round the gate needs next: 3 on a fix once round 2 is spent, none at its blockers'
  // tip (a fix first: RISA-3137) or past round-3 blockers (RISA-2975).
  const round = facts.nextRound();
  const why = found
    ? `${found.id} found blockers${carried ? ` on ${short(carried)}, and ${since} came since` : ""}`
    : "no code review is recorded";
  const next =
    round > 3
      ? NO_ROUND_4
      : round === 0
        ? FIX_FIRST
        : `Review it: \`${toolCmd.prd} prompt skeptic code --topic ${topic} --tip ${tip} --round ${round} --evidence <diff file>\` prints the brief, \`${toolCmd.prd} skeptic run --kind code --topic ${topic} --brief <file> --out <file>\` runs it; then record the verdict`;
  return {
    ok: false,
    record: found,
    round,
    line: `code review: ${why} for ${topic} at ${short(tip)}: a topic wave lands on a go for its tip. ${next}`,
  };
}

/** What an old review that surelyStale names is answered with, by either rule. */
const STALE = {
  ...{ why: "landed, and more than docs and tests changed since", tests: [], merges: 0, docs: 0 },
  ...{ lists: [], map: false, pairs: false, context: false, renames: [] },
};

/**
 * codeDecision on the records in DIR and the checkout REPO, which holds the tip and the trunk; `docs` the
 * config whose roles tell the ordinary docs (review-need.ts; the project's own by default), or a local landing's docs
 * files as a RegExp source; `lists` CI's lists (ci-paths.ts's ciListPaths by default).
 */
export function codeGo(
  dir: string,
  topic: string,
  tip: string,
  trunk: string,
  repo: string,
  docs?: string | Roles,
  lists?: string[],
): CodeAnswer {
  // A commit changing only the durations table (its refresh before the last landing)
  // carries the review like a docs commit; one changing any other file with it doesn't.
  const carries = withTestTimes(typeof docs === "string" ? docs : ordinaryDocs(docs));
  const records = listRecords(dir, { topic })
    .filter((r: any) => r.kind === "code")
    .reverse();
  // Past the newest, which mostly answers, a standing topic's old reviews are told stale all at once (RISA-5958).
  let stale: Set<string> | null = null;
  const past = (from: string): boolean => {
    if (from === records[0].tip) return false;
    const older = () => records.map((r: any) => r.tip as string).filter((t) => t !== tip);
    stale ??= surelyStale(repo, trunk, older(), tip, carries, lists);
    return stale.has(from);
  };
  return codeDecision(
    { records, topic, tip },
    {
      carry: (from) =>
        past(from) ? STALE : carryReport(repo, trunk, from, tip, carries, { overlap: true, lists }),
      tests: (from) => (past(from) ? STALE : testsRefusal(repo, trunk, from, tip, carries)),
      refreshed: (from) => refreshedTimes(repo, trunk, from, tip),
      nothingToReview: () => noneOwed(repo, trunk, tip, docs),
      nextRound: () => codeNextRound(dir, topic, tip, repo),
    },
  );
}

/**
 * `--no-review` with Codex out of credits (code-gate.ts creditsGate, RISA-2329, RISA-2656): the
 * code skeptic's review of TIP stands in for Codex. The code ids given (`--skeptic`) decide
 * when there are any: one whose go or override is for TIP, or the record codeGo carries to
 * TIP, passes, unless a newer code record codeGo finds for TIP found blockers (named); a
 * code record on another tip refuses, naming both tips. Given no code id
 * (none, or only land records, no stand-in), codeGo finds the review on its own. OWN is codeGo's
 * answer, GIVEN the code records of the ids. Pure.
 */
export function creditsDecision({
  given,
  topic,
  tip,
  own,
}: {
  given: any[];
  topic: string;
  tip: string;
  own: CodeAnswer;
}): CodeAnswer {
  if (!given.length) return own;
  const short = (sha?: string) => String(sha ?? "").slice(0, 7);
  const reasons: string[] = [];
  for (const r of given) {
    const passes = r.verdict === "go" || r.verdict === "override";
    if (r.topic !== topic) reasons.push(`${r.id} is ${r.topic}'s code review, not ${topic}'s`);
    else if (!passes) reasons.push(`${r.id} found ${r.verdict} on ${short(r.tip)}`);
    // codeGo walks newest first and stops at r at the latest, so a record it found
    // other than r is newer; its blockers stand over the given go.
    else if (r.tip === tip && own.record && own.record.id !== r.id && !own.ok)
      reasons.push(`${own.record.id}, newer than ${r.id}, found ${own.record.verdict} on ${short(tip)}`);
    else if (r.tip === tip)
      return { ok: true, record: r, line: `code review: ${r.verdict} on ${short(tip)} (${r.id}, given)` };
    else if (own.ok && own.record?.id === r.id) return { ...own, line: `${own.line} (given)` };
    else
      reasons.push(
        `${r.id} judged ${short(r.tip)}, and the tip is ${short(tip)}, with more than trunk merges and docs since`,
      );
  }
  return { ok: false, record: own.record, line: `code review: ${reasons.join("; ")}. ${own.line}` };
}

/** creditsDecision on the records in DIR and the checkout REPO (as codeGo). */
export function creditsGo(
  dir: string,
  topic: string,
  tip: string,
  trunk: string,
  repo: string,
  ids: string[] = [],
  docs?: string | Roles,
): CodeAnswer {
  const own = codeGo(dir, topic, tip, trunk, repo, docs);
  const given = ids.map((id) => getRecord(dir, id)).filter((r: any) => r?.kind === "code");
  return creditsDecision({ given, topic, tip, own });
}

type Opts = {
  id: string[];
  dir?: string;
  topic?: string;
  tip?: string;
  action?: string;
  trunk?: string;
  repo?: string;
  docs?: string;
};

function parse(argv: string[]): Opts {
  const opts: Opts = { id: [] };
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i]?.replace(/^--/, "");
    if (
      !["dir", "topic", "tip", "action", "id", "trunk", "repo", "docs"].includes(name) ||
      argv[i + 1] == null
    )
      throw new Error(`land-skeptic: bad argument ${argv[i]}`);
    if (name === "id") opts.id.push(argv[i + 1]);
    else opts[name as Exclude<keyof Opts, "id">] = argv[i + 1];
  }
  return opts;
}

function main([cmd, ...argv]: string[]): number {
  const { dir, topic, tip, action, id, trunk, repo, docs } = parse(argv);
  if (!dir || !topic) throw new Error("land-skeptic: needs --dir and --topic");
  if (cmd === "check") {
    const records = id.map((i) => getRecord(dir, i));
    const wanted = { topic, tip: tip!, action: action! };
    const result = landGo(records, wanted);
    if (result.ok) {
      console.log(verdictLine(result.record));
      return 0;
    }
    // A no for this action on TIP refuses before any carry; --force stays exact-tip.
    const carried =
      !result.refused && trunk && repo ? landCarriedGo(records, wanted, { trunk, repo, docs }) : null;
    if (carried) {
      console.log(`${verdictLine(carried.record)}, carried from ${carried.from!.slice(0, 7)}`);
      return 0;
    }
    console.log(result.reason);
    return 1;
  }
  if (cmd === "code") {
    if (!tip || !trunk || !repo) throw new Error("land-skeptic: code needs --tip, --trunk and --repo");
    const result = codeGo(dir, topic, tip, trunk, repo, docs);
    console.log(result.line);
    return result.ok ? 0 : 1;
  }
  if (cmd === "credits") {
    if (!tip || !trunk || !repo) throw new Error("land-skeptic: credits needs --tip, --trunk and --repo");
    const result = creditsGo(dir, topic, tip, trunk, repo, id, docs);
    console.log(result.line);
    return result.ok ? 0 : 1;
  }
  // The code review round a tip descending from TIP needs next (codeNextRound; none past
  // round-3 blockers): land names it before a sync it can't make itself (RISA-2723). A
  // merge on a spent round-2 blockers tip is past it: round 3 (RISA-3137).
  if (cmd === "round") {
    if (!tip || !repo) throw new Error("land-skeptic: round needs --tip and --repo");
    const round = codeNextRound(dir, topic, tip, repo);
    if (round <= 3) console.log(round || 3);
    return 0;
  }
  if (cmd === "declines") {
    for (const r of declinesSince(dir, topic))
      console.log(`${r.action.replace("decline ", "declining Codex thread ")}: ${verdictLine(r)}`);
    return 0;
  }
  if (cmd === "landed") {
    markLanded(dir, topic);
    return 0;
  }
  throw new Error(`land-skeptic: unknown command ${cmd}`);
}

/** main, with a crash as exit 2 and one line naming it, never a no-go's 1. */
export function run(argv: string[]): number {
  try {
    return main(argv);
  } catch (e) {
    console.log(
      `land-skeptic ${argv[0] ?? ""} crashed: ${String((e as Error | null | undefined)?.message ?? e).split("\n")[0]}`,
    );
    return 2;
  }
}

if (isMain(import.meta.url)) {
  // land.sh reads the exit: a broken config is a 2 with one line, never a no-go's 1.
  loadConfigOrExit("land-skeptic");
  // One connection for its dozen reads, not a Node each (RISA-5671).
  process.exit(withHeldHub(heldHub, () => run(process.argv.slice(2))));
}
