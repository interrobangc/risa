// What `check` runs (the mode, the test files the diff itself adds or
// edits, whether the tooling tests join) and the CI tier a landing should wait
// for. Pure: changed files in, a plan out. The CLI at the bottom reads them from stdin,
// or for --propose with --base computes them (git diff base...head, from base's origin
// copy when that is ahead, less the files head holds as the trunk had them: newerTrunk,
// trunkOwned). It checks its flags before reading anything, so a wrong call exits 2 at once.
//   node check-plan.mjs --mode slice|quick|full
//   → three lines: mode, tooling (2 with the browser harness test, 1 without, 0
//     for none), the diff's own integration and component test files (space-separated)
//   node check-plan.mjs --script-tests [--repo DIR] [--base REF] < changed-files
//   → three lines (scriptTests, below): narrow or full, the test files running a changed
//     script, themselves or through a fixture module they import (with --base, the
//     help-text module's command tests narrowed to the commands its diff touches, prdTests)
//     and the guard tests listing a changed file's folder (GUARD_TESTS)
//     (space-separated), and the changed scripts no test runs; on stderr a line per
//     script some tests only mention ("N tests only mention <script>: left to CI"); a test
//     reading a changed script's source (readsScript) runs it.
//     With --script-cap N (a slice check whose Check field names its files), past N
//     tests running changed scripts it keeps only the guard tests and pins (capScriptTests) and
//     adds a fourth line: how many it dropped, 0 when it kept them (RISA-1802)
//   node check-plan.mjs --guard-tests [--repo DIR] < changed-files
//   → one line: the guard tests the changed files select among the repo's tracked test
//     files (guardTests) and the tests pinning a changed file by its path (pinTests,
//     RISA-3241, RISA-3553: reading or copying a live one, running a gone one, RISA-3330),
//     space-separated; check-hook.sh keeps them past its cap and
//     bound, which may drop the other tests running a changed file (RISA-2131)
//   node check-plan.mjs [--not-docs] --script-tests --guard-tests [--repo DIR] [--base REF]
//       [--script-cap N] < changed-files
//   → a slice check's answers from one start (check-hook.sh, RISA-4617): with --not-docs, `docs`
//     (every file a doc: nothing more is read or printed) or `code` first; then --script-tests'
//     lines, always four (the fourth empty without a cap), --guard-tests' line, and the
//     "only mentions" lines, here on stdout, for the hook to say when it uses the answers
//   node check-plan.mjs --propose [--declared <tier>] [--repo DIR --base REF [--head REF]
//       [--branch NAME [--standing]]]
//   → three lines: the proposed tier, why, and ok | below | refused for the declared tier.
//     With --branch a prd/ branch and the tier data's waveTier set, the wave cap
//     (waveProposal): a wave before the PRD's last proposes at most waveTier, the last
//     the highest over the whole PRD (this diff and each earlier landing's, landing/trunk-facts.ts
//     landingsOf); the last is the plan at the head with no slice left (slicesLeft), or
//     no plan to read. --standing (a standing topic) proposes the wave's own, as today.
//     A wave before the last proposes at least the tier of a test importing a changed file
//     (one hop), its cap raised to it (RISA-1729): the importers read from the working tree
//     of the checkout the proposal runs in, not from --head.
//     A changed browser spec proposes at least the tier that runs it, past the wave cap
//     (RISA-4738); one the head no longer holds doesn't. On stderr, a warning per changed
//     browser spec a lower declared tier doesn't run, with its local command
//     (browserNotRunLines, RISA-4445).
//   node check-plan.mjs --not-docs < changed-files
//   → the files that aren't docs (isDocsFile), a line each: the rule the check hook (md_only)
//     and the landing (tooling_gate) ask, so neither holds a pattern of its own
//   node check-plan.mjs --plan <plan-file>
//   → a draft plan's mechanical rules, run before its skeptic: a line on stderr per
//     slice over its budget (planBudget in planning/plan-check.ts; `anchors` runs it too: files the
//     Build changes, only those tracked in the plan's repo or named new), with no
//     `Blocked by` field, naming a file under a running topic's hot files (not
//     one its row is After), with no Model, or Opus with no `Opus because: <test
//     number>: <evidence>` line (planRules there: drafts only, RISA-2894), and per fields error (an unknown Model, from slice-fields.ts);
//     then how its waves were read; exits 1 on any line, else 0
// The three modes (the project's check hook runs them, through check-hook.sh):
//   slice  a slice's hand-off: typecheck, lint, format, every unit test, and only
//          the integration and component test files the slice added or edited.
//   quick  a prd/ or hotfix/ branch: the same, plus the integration tests related
//          to the diff. What a diff needs beyond that is the landing's tier.
//   full   pnpm check and the build budget.
// A package.json that changed only its `scripts` asks for no tier (package-diff.ts).
// The CLI needs --base to tell: without it, any package.json proposes full.
//
// This is the engine; the rules are the project's data: the file its config's
// paths.checkPlanRules names (JSON), with the tiers from its tier data
// (paths.tierData) and CI's two lists from paths.brakeList and paths.quarantine:
//   ownTests        a pattern: the integration and component test files, the only
//                   tests a slice or quick check picks by name
//   suite           { tier, rules: [{ match, why, flags?, unsynced? }] }: what only the whole
//                   suite vouches for, and the tier that runs it (a file no rule
//                   covers asks for it too)
//   byPath          [{ match, tier, why }]: the tier by path, the first match
//   browserHarness  { tier, paths }: what the browser harness test exercises beyond
//                   the core's own files (CORE_HARNESS), and the tier a change to it asks
//                   for (optional: none, no harness)
//   tooling         paths that are tooling beyond the config's paths.tooling and the
//                   core's own folders: a change only to tooling asks for no tier,
//                   or the tier data's toolingTier when it sets one
// A diff of prompts' words, alone or with docs, asks for none (promptsAlone, RISA-6000). Else
// a file's tier is the first that answers: docs (Markdown but a prompt's words, and the
// context map, isDocsFile: none, RISA-2444), a package.json's scripts
// (none), the suite's rules, byPath, the browser harness, tooling (toolingTier, else
// none), else the suite's tier. So a byPath rule wins over tooling: a project whose tooling is its
// product (Risa itself) names those folders there to ask for a tier, and Markdown in
// them still asks for none. A changed browser spec's floor is the tier that runs it (tier data).
//   reachesCode     [{ match, why, unsynced? }]: what reaches a branch's code without an
//                   import, beyond the suite's list (landing/dev-brought.ts: a dev sync's risk;
//                   `"unsynced": "lint"` lets a landing take it unsynced, linted)
// A `match` is a regular expression's source (`flags` its flags); a path is a file
// or a folder, from the repo's root.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  PROJECT_CONFIGS,
  isMarkdownDoc,
  isPromptText,
  pinMoveFiles,
  readPackages,
  scriptsOnlyFiles,
} from "./package-diff.ts";
import { branchKinds, liveHot, loadConfig } from "./config/config.ts";
import { landingsOf } from "./landing/door.ts";
import { TierDataError, browserNotRunLines, tierData } from "../ci/tier-data.mjs";
import { planCli, planText, slicesLeft } from "./planning/door.ts";
import type { RunningRead } from "./planning/door.ts";
import { isMain } from "./shared/is-main.mjs";
import {
  ROUTES_TS,
  ROUTE_FILES,
  USAGE_TS,
  commandRoutes,
  namesCommand,
  repoOptionChanges,
  repoUsageChange,
} from "./prd-commands.ts";
import type { PrdChange } from "./prd-commands.ts";
import { importerTests, repoTexts } from "./importer-tests.ts";
import { runningTopics } from "./commands/card-facts.ts";
import { isStanding } from "./planning/door.ts";
import { hotPrefixes, loadMapOrNull } from "./context-map.ts";
import type { ContextMap } from "./context-map.ts";

/** A check plan's mode (the header's three). */
type CheckMode = "slice" | "quick" | "full";
/** A tier proposal: the tier, and why. */
type Proposal = { tier: string; reason: string };
/** Both versions of each changed package.json, by path. */
type PackageTexts = Map<string, { base: string | null; head: string | null }>;
/** A test file (or a helper module) and its text. */
type TestText = { file: string; text: string };
/** A guard test and the paths it reads (GUARD_TESTS). */
type GuardTest = { test: string; reads: RegExp; always?: boolean };
/** One git command's result. */
type GitResult = { status: number | null; stdout: string; stderr: string };
/** Git run in a repo, with its arguments, then optionally spawnSync's options. */
type GitRun = (...a: (string | { input: string })[]) => GitResult;

/** The project config's paths at the repo's root, in either form the reader takes. */

/** The core's own folders, tooling while they sit in the repo (lib.sh's exempt_re too). */
const CORE_TOOLING = ["loops", "backlog"];

/** What the browser harness test (the core's commands/browser.test.mjs, the gate's) exercises of the core. */
const CORE_HARNESS = [
  "loops/commands/browser.sh",
  "loops/commands/browser.test.mjs",
  "loops/shared/lib.sh",
  "loops/lease.sh",
  "loops/queueing/core.ts",
  "loops/queueing/estimate.ts",
  "loops/queueing/holder-lines.ts",
  "loops/queueing/kinds.ts",
  "loops/queueing/lease-admit.ts",
  "loops/queueing/lease-files.ts",
  "loops/queueing/lease-marks.ts",
  "loops/queueing/lease-queue.ts",
  "loops/queueing/lease-take.ts",
  "loops/queueing/lease.ts",
  "loops/queueing/leases.ts",
  "loops/queueing/load-gate.sh",
  "loops/queueing/load-gate.ts",
  "loops/queueing/load-reading.ts",
  "loops/queueing/owner-command.ts",
];

/** Where a changed file no import reaches (a shell script, data) is found by its tests' text. */
const SCRIPT_DIRS = ["loops", "ci", "bin"];
/** What vitest related follows by import, or no script runs (Markdown: a prompt's words have guard tests). */
const FOLLOWED = /\.([cm]?[jt]sx?|md)$/;
/** The test of every prompt's words, which Risa's own repo alone holds. */
const WORDS_TEST = "loops/shared/prompt-text.test.mjs";
/** A test file. */
const TEST_FILE = /\.(test|spec)\.[^/]*$/;

const KEYS = ["ownTests", "suite", "byPath", "browserHarness", "tooling", "reachesCode"];

/** A rules file that doesn't load: every problem, each naming its field. */
export class CheckPlanRulesError extends Error {
  problems: string[];
  constructor(problems: string[]) {
    super(problems.join("\n"));
    this.name = "CheckPlanRulesError";
    this.problems = problems;
  }
}

const isObject = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);
const isPath = (v: unknown) =>
  typeof v === "string" &&
  v !== "" &&
  !/[\s\\]/.test(v) &&
  v.split("/").every((part) => part !== "" && part !== "." && part !== "..");
const isWhy = (v: unknown) => typeof v === "string" && /^\S(.*\S)?$/.test(v);

/**
 * What is wrong with a pattern's source and flags, or null.
 */
const patternProblem = (match: unknown, flags: unknown) => {
  if (typeof match !== "string" || match === "") return "must be a regular expression's source";
  if (flags !== undefined && !(typeof flags === "string" && /^[imsu]*$/.test(flags)))
    return "flags: must be some of i, m, s, u";
  try {
    new RegExp(match, flags as string | undefined);
    return null;
  } catch (e) {
    return `not a regular expression (${e instanceof Error ? e.message : e})`;
  }
};

/**
 * What is wrong with a parsed rules file: one line per problem, none when it loads.
 * @param tiers the project's tiers: a rule's tier must be one
 */
export function checkPlanRulesProblems(data: unknown, tiers?: readonly string[]): string[] {
  if (!isObject(data)) return ["the file must hold one JSON object"];
  const d = data as Record<string, any>;
  const problems: string[] = Object.keys(d)
    .filter((k) => !KEYS.includes(k))
    .map((k) => `${k}: unknown key`);
  for (const k of ["ownTests", "suite"]) if (!(k in d)) problems.push(`${k}: missing`);
  const tier = (at: string, t: unknown) => {
    if (typeof t !== "string" || (tiers && !tiers.includes(t)))
      problems.push(`${at}: not a tier${tiers ? ` (${tiers.join(", ")})` : ""}`);
  };
  /**
   * @param fields the keys each rule has (`flags` may join them)
   * @param optional the other keys a rule may have
   */
  const rules = (at: string, list: unknown, fields: string[], optional: string[] = ["flags"]) => {
    if (!Array.isArray(list)) return problems.push(`${at}: must be a list of { ${fields.join(", ")} }`);
    list.forEach((r: any, i: number) => {
      if (!isObject(r)) return problems.push(`${at}.${i}: must be { ${fields.join(", ")} }`);
      for (const k of Object.keys(r))
        if (![...fields, ...optional].includes(k)) problems.push(`${at}.${i}.${k}: unknown key`);
      const bad = patternProblem(r.match, r.flags);
      if (bad) problems.push(`${at}.${i}.match: ${bad}`);
      if (!isWhy(r.why)) problems.push(`${at}.${i}.why: must be one line of text`);
      if (fields.includes("tier")) tier(`${at}.${i}.tier`, r.tier);
      if ("unsynced" in r && r.unsynced !== "lint") problems.push(`${at}.${i}.unsynced: must be "lint"`);
    });
  };
  const paths = (at: string, list: unknown) => {
    if (!Array.isArray(list)) return problems.push(`${at}: must be a list of paths`);
    list.forEach((p, i) => {
      if (!isPath(p)) problems.push(`${at}.${i}: must be a path from the repo's root`);
    });
  };
  if ("ownTests" in d) {
    const bad = patternProblem(d.ownTests, undefined);
    if (bad) problems.push(`ownTests: ${bad}`);
  }
  if ("suite" in d) {
    if (!isObject(d.suite)) problems.push("suite: must be { tier, rules }");
    else {
      for (const k of Object.keys(d.suite))
        if (!["tier", "rules"].includes(k)) problems.push(`suite.${k}: unknown key`);
      tier("suite.tier", d.suite.tier);
      rules("suite.rules", d.suite.rules, ["match", "why"], RISKY_OPTIONAL);
    }
  }
  if ("byPath" in d) rules("byPath", d.byPath, ["match", "tier", "why"]);
  if ("browserHarness" in d) {
    if (!isObject(d.browserHarness)) problems.push("browserHarness: must be { tier, paths }");
    else {
      for (const k of Object.keys(d.browserHarness))
        if (!["tier", "paths"].includes(k)) problems.push(`browserHarness.${k}: unknown key`);
      tier("browserHarness.tier", d.browserHarness.tier);
      paths("browserHarness.paths", d.browserHarness.paths);
    }
  }
  if ("tooling" in d) paths("tooling", d.tooling);
  if ("reachesCode" in d) rules("reachesCode", d.reachesCode, ["match", "why"], RISKY_OPTIONAL);
  return problems;
}

/**
 * Whether a file is under one of these paths, or is one that isn't a folder: a
 * changed file named as a folder (a symlink or gitlink in its place) isn't in it.
 * @param folders the paths that are folders
 */
const under = (paths: readonly string[], folders: ReadonlySet<string>) => (file: string) =>
  paths.some((p) => (file === p && !folders.has(p)) || file.startsWith(`${p}/`));

/** A risky rule's keys beyond match and why: `unsynced` lets landing/dev-brought.ts pass it. */
const RISKY_OPTIONAL = ["flags", "unsynced"];

const compile = (
  list: { match: string; flags?: string; why: string; tier?: string; unsynced?: string }[] = [],
) =>
  list.map((r) => ({
    re: new RegExp(r.match, r.flags),
    why: r.why,
    tier: r.tier ?? "",
    unsynced: r.unsynced ?? null,
  }));

/**
 * The check plan for one project: its rules file and tier data, from its config.
 * Throws a CheckPlanRulesError naming every problem with the rules.
 * @param project a loaded config
 * @param where the checkout whose tooling paths are statted to tell
 *   a folder from a file (default: the config's root; the CLI passes --repo)
 */
export function checkPlanFor(
  project: { config: Record<string, any>; root: string },
  { repo = project.root }: { repo?: string } = {},
) {
  const rel = project.config.paths?.checkPlanRules;
  if (!rel)
    throw new CheckPlanRulesError([
      "the project config sets no paths.checkPlanRules (the check plan's rules)",
    ]);
  const file = join(project.root, rel);
  let data;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new CheckPlanRulesError([
      `${file}: can't read the check plan's rules (${e instanceof Error ? e.message : e})`,
    ]);
  }
  const { TIERS, TOOLING_TIER, PIN_TIER, isBrowserCheckFile, browserCheckFile, fileTier } = tierData(project);
  const problems = checkPlanRulesProblems(data, TIERS);
  if (problems.length) throw new CheckPlanRulesError(problems.map((p) => `${file}: ${p}`));

  const ownTest = new RegExp(data.ownTests);
  const suiteTier: string = data.suite.tier;
  const suite = compile(data.suite.rules);
  const byPath = compile(data.byPath);
  const reaches = compile(data.reachesCode);
  const harnessTier = data.browserHarness?.tier;
  const harnessPaths = harnessTier ? [...CORE_HARNESS, ...data.browserHarness.paths] : [];
  const toolingPaths = [...CORE_TOOLING, ...(project.config.paths?.tooling ?? []), ...(data.tooling ?? [])];
  const isFolder = (p: string) => {
    try {
      return statSync(join(repo, p)).isDirectory();
    } catch (e) {
      const { code, message } = e as NodeJS.ErrnoException;
      if (code !== "ENOENT" && code !== "ENOTDIR")
        console.error(`check-plan: ${p} can't be looked at: ${message}`);
      return false;
    }
  };
  const folders = new Set([...CORE_TOOLING, ...[...harnessPaths, ...toolingPaths].filter(isFolder)]);
  const isHarness = harnessTier ? under(harnessPaths, folders) : (_file: string) => false;
  const isTooling = under(toolingPaths, folders);
  const ciLists = new Set(
    [project.config.paths?.brakeList, project.config.paths?.quarantine].filter(Boolean),
  );

  /** The tiers a landing can declare, lowest first. */
  const PROPOSED_TIERS = Object.freeze(["none", ...TIERS]);
  const tierRank = (tier: string) => PROPOSED_TIERS.indexOf(tier);

  /**
   * The project config at the repo's root, in either form the reader takes: settings a
   * landing waits for no tests on (RISA-2223). A project's own rule for it comes first.
   */
  const isProjectConfig = (file: string) => PROJECT_CONFIGS.includes(file);

  /**
   * Whether FILE is code beside the browser specs, which a spec may import: no spec, doc or test of its
   * own. A change to one alone is run by no check but theirs (RISA-4741).
   */
  const specFolder = dirname(browserCheckFile("x"));
  const browserTier = fileTier(browserCheckFile("x"));
  const isBrowserHelper = (file: string) =>
    specFolder !== "." &&
    file.startsWith(`${specFolder}/`) &&
    !isBrowserCheckFile(file) &&
    !isDocsFile(file) &&
    !/\.(test|spec)\.[cm]?[jt]sx?$/.test(file);

  /**
   * One file's tier. Docs (isDocsFile) come first, so a note can't match the seeds' pattern;
   * a file no rule covers asks for the suite's.
   * @param pinMoves the files moving the Risa pin (pinMoveFiles): the tier
   *   data's pinTier is their floor, never a cap (RISA-2889)
   * @param unrun the browser specs this diff needs no run of; any other's floor is the
   *   tier that runs it, so none lands unrun (RISA-4738)
   */
  const fileProposal = (
    file: string,
    scriptsOnly: Set<string>,
    pinMoves: Set<string>,
    unrun: Set<string>,
  ): { tier: string; why: string } => {
    const own = ruleProposal(file, scriptsOnly);
    if (isBrowserCheckFile(file) && !unrun.has(file) && tierRank(fileTier(file)) > tierRank(own.tier))
      return { tier: fileTier(file), why: "a changed browser check" };
    if (isBrowserHelper(file) && tierRank(browserTier) > tierRank(own.tier))
      return { tier: browserTier, why: "a helper beside the browser checks" };
    const pin = PIN_TIER ?? "none";
    return pinMoves.has(file) && !isDocsFile(file) && tierRank(pin) > tierRank(own.tier)
      ? { tier: pin, why: "a Risa pin move" }
      : own;
  };

  /**
   * One file's tier by the rules alone, before a pin move's floor.
   */
  const ruleProposal = (file: string, scriptsOnly: Set<string>): { tier: string; why: string } => {
    if (isDocsFile(file)) return { tier: "none", why: "docs" };
    if (scriptsOnly.has(file)) return { tier: "none", why: "a package.json's scripts or description" };
    for (const r of suite) if (r.re.test(file)) return { tier: suiteTier, why: r.why };
    for (const r of byPath) if (r.re.test(file)) return { tier: r.tier, why: r.why };
    if (isHarness(file)) return { tier: harnessTier, why: "the browser harness" };
    if (isTooling(file)) return { tier: TOOLING_TIER ?? "none", why: "tooling" };
    if (isProjectConfig(file)) return { tier: "none", why: "the project config" };
    return { tier: suiteTier, why: "a file no rule covers" };
  };

  /**
   * The lowest tier a landing of this diff should wait for: its files' highest.
   * @param changed files changed against the base
   * @param packages both versions of each changed package.json; one missing here asks for the suite
   * @param unrun the changed browser specs that need no run: deleted, or vouched for elsewhere
   */
  const highestTier = (
    changed: string[],
    packages: PackageTexts = new Map(),
    unrun: string[] = [],
  ): Proposal => {
    const skip = new Set(unrun);
    const scriptsOnly = scriptsOnlyFiles(packages);
    const pinMoves = pinMoveFiles(packages);
    const quiet = !changed.length
      ? "no changes"
      : changed.every(isProjectConfig)
        ? "project config only"
        : "docs and tooling only";
    let top = { tier: "none", reason: quiet };
    for (const file of changed) {
      const { tier, why } = fileProposal(file, scriptsOnly, pinMoves, skip);
      if (tierRank(tier) > tierRank(top.tier)) top = { tier, reason: `${why} (${file})` };
    }
    return top;
  };

  /**
   * highestTier, but none for prompts' words alone (promptsAlone): the landing runs the tests that read them
   * (landing/prompt-run.ts), where the project has them and names the command for one, and its tooling gate sees
   * the files; anywhere else the tier stands. A verdict from before such a change still ran without it (keepsVerdict, syncTier).
   */
  const proposeTier = (changed: string[], packages?: PackageTexts, unrun?: string[]): Proposal =>
    promptsAlone(changed) &&
    project.config.commands?.testFile &&
    existsSync(join(repo, WORDS_TEST)) &&
    changed.filter((file) => !isDocsFile(file)).every(isTooling)
      ? { tier: "none", reason: "prompts' words alone" }
      : highestTier(changed, packages, unrun);

  /**
   * A wave's proposal under the wave cap. No waveTier, or a standing topic: the wave's
   * own. The PRD's last wave: the higher of its own and the whole PRD's. Any other: its
   * own when at or below its cap, else the cap, its reason naming what the last runs. The
   * cap is the higher of waveTier and reachTier, the tier of a test importing a changed file
   * (RISA-1729), which a wave below it is raised to, its reason REACH (the test and file).
   */
  const waveProposal = ({
    wave,
    whole,
    last,
    standing = false,
    waveTier = null,
    reachTier = null,
    reach = "",
  }: {
    wave: Proposal;
    whole: Proposal;
    last: boolean;
    standing?: boolean;
    waveTier?: string | null;
    reachTier?: string | null;
    reach?: string;
  }): Proposal => {
    if (!waveTier || standing) return wave;
    if (last)
      return tierRank(whole.tier) > tierRank(wave.tier)
        ? { tier: whole.tier, reason: `the PRD's last wave: ${whole.reason}` }
        : wave;
    const cap = reachTier && tierRank(reachTier) > tierRank(waveTier) ? reachTier : waveTier;
    if (tierRank(wave.tier) > tierRank(cap))
      return { tier: cap, reason: `capped at ${cap}: not the last wave; the last runs ${whole.tier}` };
    if (cap !== waveTier && tierRank(wave.tier) < tierRank(cap)) return { tier: cap, reason: reach };
    return wave;
  };

  /**
   * riskyKind's rule, with what its `unsynced` says a landing may do instead of a
   * sync (`"lint"`: lint the merge), or null.
   */
  const riskyRule = (file: string): { kind: string; unsynced: string | null } | null => {
    if (file.endsWith(".md") || ciLists.has(file)) return null;
    const rule = [...suite, ...reaches].find((r) => r.re.test(file));
    return rule ? { kind: rule.why, unsynced: rule.unsynced } : null;
  };

  return Object.freeze({
    PROPOSED_TIERS,
    tierRank,
    proposeTier,
    waveProposal,
    /** Whether this is one of CI's two committed lists. */
    isCiList: (file: string) => ciLists.has(file),

    /**
     * Whether a change needs the browser harness test.
     * @param changed files changed against the base
     */
    needsBrowserHarness: (changed: string[]) => changed.some(isHarness),

    /**
     * @param changed files changed against the base
     */
    planCheck(
      changed: string[],
      asked: CheckMode,
    ): { mode: CheckMode; ownTests: string[]; tooling: boolean } {
      const tooling = changed.some(isTooling);
      if (asked === "full") return { mode: "full", ownTests: [], tooling };
      return { mode: asked, ownTests: [...new Set(changed.filter((f) => ownTest.test(f)))], tooling };
    },

    /**
     * Whether commits changing these files keep a verdict from before them: what
     * proposes none (docs, and tooling without a toolingTier) and CI's two lists. The
     * browser harness doesn't, since a verdict ran it.
     */
    keepsVerdict: (changed: string[], packages: PackageTexts = new Map()) =>
      highestTier(
        changed.filter((f) => !ciLists.has(f)),
        packages,
      ).tier === "none",

    /**
     * What a dev sync (a merge of dev into the branch) asks the synced tip to recheck:
     * the tier of the files dev brought, which dev's own landing already vouched for
     * alone. The browser harness counts as tooling here, since `pnpm test:tooling` runs
     * its test, unless the branch changed that file too, and a browser spec asks for its
     * run only then; CI's two lists count for nothing.
     * @param brought files the merge changed against the branch's side
     * @param touched files the branch itself changed against dev
     */
    syncTier(brought: string[], touched: string[]) {
      const shared = new Set(touched);
      return highestTier(
        brought.filter((f) => !ciLists.has(f) && (shared.has(f) || !isHarness(f))),
        new Map(),
        brought.filter((f) => !shared.has(f)),
      );
    },

    /**
     * A declared tier against the proposal. `none` under a real proposal is no gate at
     * all, which is what --force is for, so a reason doesn't buy it.
     */
    declaredStatus(proposed: string, declared: string = proposed): "ok" | "below" | "refused" {
      if (tierRank(declared) >= tierRank(proposed)) return "ok";
      return declared === "none" ? "refused" : "below";
    },

    /**
     * The lint step `pnpm test:tooling` runs first (tooling-lint.mjs): eslint and
     * prettier on the changed tooling files, since a docs-and-tooling-only diff
     * passes the gate with no check ("none needed") and would otherwise reach dev
     * unlinted. Markdown is left to `prettier --check`, so a Markdown-only diff
     * gets no step (both lists empty).
     * @param changed files changed against the trunk
     */
    planToolingLint(changed: string[]): { eslint: string[]; prettier: string[] } {
      const files = changed.filter((f) => isTooling(f) && !f.endsWith(".md"));
      return { eslint: files.filter((f) => /\.[cm]?[jt]sx?$/.test(f)), prettier: files };
    },

    /**
     * What kind of risky file a dev sync brought, or null (landing/dev-brought.ts): what
     * only the whole suite vouches for, and what reaches code without an import.
     * Markdown never is, so a note can't match the seeds' pattern; CI's two lists
     * aren't drift at all (landing/trunk-drift.ts).
     */
    riskyKind(file: string): string | null {
      return riskyRule(file)?.kind ?? null;
    },

    riskyRule,
  });
}

/**
 * Risa's context map (context-map.ts's MAP_PATH): documentation to the test gates
 * (RISA-2444). A merge resolving a conflict in it asks no tier and pulls in no tests;
 * the context check (`pnpm contexts`, in the static step and the land gate) still reads it.
 */
export const CONTEXT_MAP = "docs/context-map.json";
/**
 * Whether a changed file is documentation to the test gates: Markdown but a prompt's
 * words (package-diff.ts), or the context map.
 */
export const isDocsFile = (file: string) => isMarkdownDoc(file) || file === CONTEXT_MAP;
/** Whether a diff is prompts' words, with nothing beside them but docs (RISA-6000). */
export const promptsAlone = (files: string[]) =>
  files.some(isPromptText) && files.every((file) => isPromptText(file) || isDocsFile(file));

/**
 * The guard tests (RISA-1439): tests that read the repo's files by listing a folder,
 * not by import or by name, so neither `vitest related` nor a test's text finds them
 * for a changed file. Each with the paths it reads; a changed file matching one selects
 * the guard (guardTests). Risa's own: a project without the test file selects none.
 * The whole-repo tree scanners (`always`) run on every non-empty diff whatever it touches
 * (RISA-3592): cheap, and a static rule the diff can break from anywhere. Their `reads`
 * stays for guardCrossings and landing/dev-brought.ts. The prompt and doc tests stay
 * picked by `reads` (not static rules, and slow). The module
 * walk (ts-modules) and the rule checks are `rules:check`'s now, not guards.
 */
export const GUARD_TESTS: GuardTest[] = [
  // Every mktemp in loops/**/*.sh and bin/risa names a TMPDIR template (RISA-1307).
  { test: "loops/mktemp-template.test.mjs", reads: /^(loops\/.+\.sh|bin\/risa)$/, always: true },
  // lib.sh is the only stat -f %m in loops/**/*.sh.
  { test: "loops/platform.test.mjs", reads: /^loops\/.+\.sh$/, always: true },
  // Every module's main guard goes through isMain (RISA-1093): a .mjs or .ts file (not a test or .d.ts)
  // in loops/, ci/, backlog/ or release/, or one folder down (a pattern cannot tell a code folder).
  {
    test: "loops/shared/is-main-guards.test.mjs",
    reads: /^(loops|ci|backlog|release)\/([^/]+\/)?[^/]+(?<!\.test|\.d)\.(mjs|ts)$/,
    always: true,
  },
  // The core's CI modules name no backlog id.
  { test: "ci/release.test.mjs", reads: /^ci\/[^/]+(?<!\.test)\.mjs$/, always: true },
  // No fixture under loops/ or ci/ lists backlog/ modules by hand (it lists backlog/*.mjs): any .mjs or .ts
  // file under loops/ or ci/, or one in backlog/.
  {
    test: "loops/test-support/test-backlog-files.test.mjs",
    reads: /^((loops|ci)\/.+|backlog\/[^/]+)\.(mjs|ts)$/,
    always: true,
  },
  // Every loops/ test file's loopsCopyFilter goes with copyLoopsFolders: it lists the test files (RISA-1997).
  { test: "loops/test-support/test-loops-files.test.mjs", reads: /^loops\/.+\.test\.mjs$/, always: true },
  // Each generic doc's pinned last heading, and the section references in the docs and prompts.
  {
    test: "loops/roles/doc-sections.test.mjs",
    reads: /^(loops\/docs\/[^/]+\.md|(docs|loops\/roles\/words)\/[^/]+\.md)$/,
  },
  // The generic docs' command placeholders.
  { test: "loops/roles/docs.test.mjs", reads: /^loops\/docs\/[^/]+\.md$/ },
  // The generic docs' byte budgets.
  { test: "loops/exports.test.mjs", reads: /^loops\/docs\/[^/]+\.md$/ },
  // The planner's words cite the handbook's headings, which its test reads.
  { test: "loops/build/topic-prompt.test.mjs", reads: /^loops\/(roles\/words\/[^/]+|docs\/planner)\.md$/ },
  { test: "loops/build/slice-prompt.test.mjs", reads: /^loops\/roles\/words\/[^/]+\.md$/ },
  // The prompts, composed from their words: no import names a Markdown file.
  { test: "loops/roles/prompt.test.mjs", reads: /^loops\/roles\/(words\/[^/]+|persona)\.md$/ },
  { test: "loops/commands/prompt-front.test.mjs", reads: /^loops\/(roles\/words\/[^/]+\.md|prompt\.sh)$/ },
  // The marks in each prompt's words, and their names against the modules that switch them (RISA-2659).
  { test: "loops/shared/prompt-text.test.mjs", reads: /^loops\/roles\/words\/[^/]+\.md$/ },
  // The sentences two prompts share (it reads the docs too, whose changes leave it to CI).
  {
    test: "loops/checks/duplicate-rules.test.mjs",
    reads: /^loops\/roles\/words\/[^/]+\.md$/,
  },
  // silent-catches.json names only files that exist, sorted: a move or rename of a module it
  // can name (loops/ or backlog/, .mjs or .ts, not a test) leaves a key stale or out of order (RISA-2131).
  {
    test: "loops/silent-catches.test.mjs",
    reads: /^(loops\/silent-catches\.json|(loops|backlog)\/.+(?<!\.test)\.(mjs|ts))$/,
    always: true,
  },
  // No code file but the listed names the skeptic records' folder or its variable: it reads each .ts, .mjs
  // and .sh under loops/, backlog/, ci/ and release/, tests left out, and bin/ whole (RISA-3730, RISA-5035).
  {
    test: "loops/review/page.test.mjs",
    reads: /^(?!.*\.test\.mjs$)((loops|backlog|ci|release)\/.+\.(mjs|ts|sh)|bin\/.+)$/,
  },
  // Every relative import of a file in loops/dispatch/ resolves to a file: it lists the folder (RISA-3730).
  { test: "loops/dispatch/dispatch.test.mjs", reads: /^loops\/dispatch\/[^/]+$/ },
  // A slice check's fixed sample for the Vitest config, which decides how every test runs
  // (RISA-4520): the tests loading it or the setup files it names, a few seconds in all.
  ...[
    "loops/checks/vitest-config-graph.test.mjs",
    "loops/scratch-tests.test.mjs",
    "loops/test-support/test-limits.test.mjs",
    "loops/test-support/test-quarantine.test.mjs",
    "loops/test-support/test-setup.test.mjs",
  ].map((test) => ({ test, reads: /^vitest\.config\.mjs$/ })),
];

/**
 * Guard crossings between a branch and what a trunk sync brought (RISA-1997, RISA-3408):
 * one side changed a guard test and the other a file it reads. File-disjointness can't
 * see them, so a crossing refuses an unsynced landing (landing/dev-brought.ts) and keeps a
 * pre-sync verdict from vouching for the synced tip (ci/ci-gate.mjs).
 */
export function guardCrossings(
  branchFiles: string[],
  devFiles: string[],
  guards: GuardTest[] = GUARD_TESTS,
): { test: string; file: string }[] {
  const own = new Set(branchFiles);
  const theirs = new Set(devFiles);
  const crossed: { test: string; file: string }[] = [];
  for (const g of guards) {
    const reads = (f: string) => f !== g.test && g.reads.test(f);
    if (own.has(g.test) && !theirs.has(g.test))
      for (const file of devFiles.filter(reads)) crossed.push({ test: g.test, file });
    if (theirs.has(g.test) && !own.has(g.test))
      for (const file of branchFiles.filter(reads)) crossed.push({ test: g.test, file });
  }
  return crossed;
}

/**
 * The guard tests a diff needs (GUARD_TESTS): among the repo's test files, every
 * `always` guard for a non-empty diff (RISA-3592) and the others whose paths a changed
 * file matches, less the changed files themselves.
 * @param changed files changed against the base
 * @param tracked the repo's test files
 */
export function guardTests(
  changed: string[],
  tracked: string[],
  guards: GuardTest[] = GUARD_TESTS,
): string[] {
  const own = new Set(changed);
  const have = new Set(tracked);
  return guards
    .filter(
      (g) =>
        have.has(g.test) &&
        !own.has(g.test) &&
        changed.length > 0 &&
        (g.always || changed.some((f) => g.reads.test(f))),
    )
    .map((g) => g.test)
    .sort();
}

/**
 * The tests of the changed files an import doesn't reach (RISA-1284): the affected-only
 * slice check (check-hook.sh) runs `vitest related`, which follows imports, so a changed
 * shell script or other file under loops/, ci/ or bin/ that isn't a module or Markdown
 * is mapped to the test files that run it (RISA-1440; runsScript): one named for it, or
 * one whose text spawns, joins, sources or copies it into a fixture. A test that only
 * mentions it (its basename, `land.sh`, or its path when it has no extension, `bin/risa`,
 * as a whole word) is left to the wave's CI and counted in `mentioned`; one reading its
 * source (readsScript, RISA-2486) runs it, as it pins its text. A script no test
 * runs makes the answer `full`: the whole tooling tests run. One pass over the tests' text.
 * Any changed file also adds the guard tests that list its folder, and any diff the
 * always-run ones (guardTests, RISA-1439, RISA-3592), and any change the tests pinning a
 * changed file by its path (pinTests, RISA-3241, RISA-3553), as `pins` too.
 * A changed route table or lookup (ROUTE_FILES, modules vitest follows) adds every test
 * starting a command by the front door (FRONT_DOOR, startsCommand, RISA-1940), themselves
 * or through a fixture they import; a changed help-text module (USAGE_TS) with USAGE (its
 * usage text's commands, usageChange) the tests prdTests picks for them, without it every
 * test starting a command. A changed command file in ROUTES (prd-commands.ts's
 * commandRoutes, RISA-3697) adds the tests starting a command that name one of its
 * command words (namesCommand): the ones bin/risa or cli.ts start it in, which import
 * nothing of it. Capped like the script tests, not kept like the guards, but for one naming
 * the command file's own basename too (`arms-checkout` for loops/commands/arms-checkout.ts, a
 * whole word), which goes in `pins` (RISA-3697): a shared word alone pins none. A changed command file whose
 * options or usage lines changed (HELP, prd-commands.ts's repoOptionChanges) adds the
 * help tests reading its text (helpTests, RISA-2393). A test importing
 * a fixture module or record harness (FIXTURE, `recover-fixture.mjs`, `arms-record.ts`)
 * that runs the script
 * (helperRuns) runs it too (RISA-1404).
 * @param changed files changed against the base
 * @param tests every test file and its text
 * @param helpers the fixture modules the tests import (helperImports), each with its text
 * @param help the changed command files whose options or usage lines changed
 * @param live whether a changed file is in the checkout (pinTests)
 * @param routes each command file and its command words (commandRoutes)
 * @param pinning the tests pinning a changed file, when the caller has them (pinTests)
 */
export function scriptTests(
  changed: string[],
  tests: TestText[],
  guards: GuardTest[] = GUARD_TESTS,
  helpers: TestText[] = [],
  usage: PrdChange | null = null,
  help: string[] = [],
  live: (file: string) => boolean = () => true,
  routes: Map<string, string[]> | null = null,
  pinning: string[] = pinTests(changed, tests, live),
): {
  mode: "narrow" | "full";
  tests: string[];
  unnamed: string[];
  mentioned: { script: string; count: number }[];
  pins: string[];
} {
  const own = new Set(changed);
  const imports = new Map(tests.map((t) => [t, helperImports(t)]));
  /** The tests running SCRIPT themselves or through a helper they import (helperRuns). */
  const running = (script: string) => {
    const via = new Set(helpers.filter((h) => helperRuns(h, script)).map((h) => h.file));
    return tests.filter(
      (t) => runsScript(t, script) || readsScript(t, script) || imports.get(t)?.some((f) => via.has(f)),
    );
  };
  /** The tests starting a command by the front door, themselves or through a helper they import. */
  const starting = () => new Set(FRONT_DOOR.flatMap(running));
  const scripts = changed.filter(
    (f) =>
      SCRIPT_DIRS.includes(f.split("/")[0] ?? "") &&
      f.includes("/") &&
      !FOLLOWED.test(f) &&
      !TEST_FILE.test(f),
  );
  const picked = new Set<string>();
  const unnamed: string[] = [];
  const mentioned: { script: string; count: number }[] = [];
  for (const script of scripts) {
    const base = basename(script);
    const name = base.includes(".") ? base : script;
    const re = new RegExp(`(^|[^\\w.-])${escapeRe(name)}(?![\\w-])`);
    const runs = running(script);
    const only = tests.filter((t) => !own.has(t.file) && !runs.includes(t) && re.test(t.text)).length;
    if (only) mentioned.push({ script, count: only });
    if (!runs.length) unnamed.push(script);
    for (const t of runs) if (!own.has(t.file)) picked.add(t.file);
  }
  for (const [script, parts] of SCRIPT_PARTS)
    if (!scripts.includes(script) && changed.some((f) => parts.includes(f)))
      for (const t of running(script)) if (!own.has(t.file)) picked.add(t.file);
  if (changed.some((f) => ROUTE_FILES.includes(f)))
    for (const t of starting()) if (!own.has(t.file)) picked.add(t.file);
  if (changed.includes(USAGE_TS))
    for (const t of usage ? prdTests(tests, usage) : starting()) if (!own.has(t.file)) picked.add(t.file);
  for (const t of helpTests(tests, help)) if (!own.has(t.file)) picked.add(t.file);
  // The front-door tests naming a changed command file's words that name its basename too (RISA-3697): pins.
  const doors = new Set<string>();
  const commands = routes ? changed.filter((f) => !TEST_FILE.test(f) && routes.get(f)?.length) : [];
  const front = commands.length ? starting() : new Set<TestText>();
  for (const f of commands) {
    const words = routes?.get(f) ?? [];
    const stem = new RegExp(`(?<![\\w-])${escapeRe(basename(f).replace(/\.[^.]*$/, ""))}(?![\\w-])`);
    for (const t of front) {
      if (own.has(t.file) || !words.some((w) => namesCommand(t, w))) continue;
      picked.add(t.file);
      if (stem.test(t.text)) doors.add(t.file);
    }
  }
  for (const f of guardTests(
    changed,
    tests.map((t) => t.file),
    guards,
  ))
    picked.add(f);
  const pins = [...new Set([...pinning, ...doors])].sort();
  for (const f of pins) picked.add(f);
  return { mode: unnamed.length ? "full" : "narrow", tests: [...picked].sort(), unnamed, mentioned, pins };
}

/**
 * The modules a script runs its steps by: its suites start only the script, so no import leads
 * from them to a changed part (RISA-5042). A part picks what the script itself would.
 */
export const SCRIPT_PARTS: [script: string, parts: string[]][] = [
  [
    "loops/landing/land.sh",
    [
      "code-gate",
      "code-row",
      "codex-types",
      "dev-brake",
      "dev-brought",
      "fence-word",
      "land-after",
      "land-after-acts",
      "land-authorize",
      "land-preconditions",
      "land-preconditions-acts",
      "land-migrations",
      "land-report",
      "land-resume-acts",
      "landing-hook",
      "phase-result",
      "phase-run",
      "pr-ready",
      "pr-ready-acts",
      "quarantine-drop",
      "review-need",
      "shell-lib",
      "skeptic-word",
      "tip-acts",
      "prompt-run",
      "tip-checks",
      "tip-gate",
      "tip-gate-acts",
      "tip-judge",
      "tip-queue",
      "tip-readings",
      "tip-sync",
      "trial-merge",
      "trunk-drift",
    ]
      .map((name) => `loops/landing/${name}.ts`)
      .concat("loops/landing/landing-lib.sh"),
  ],
];

/** The folders whose changed non-test files pinTests looks for. */
const PIN_DIRS = ["loops", "ci", "bin", "backlog"];

/**
 * The tests pinning a changed file by its path (RISA-3241, RISA-3553), which neither the
 * cap nor the importer bound may drop: for each live changed non-test file under loops/,
 * ci/, bin/ or backlog/, a test reading its source (readsScript: routes.test.mjs reads
 * bin/risa) or copying it (copiesFile: a test copying build/lander.ts);
 * for each one no longer in the checkout (deleted or moved away), a test still running it
 * (runsScript, RISA-3330: new.test.mjs spawning a moved loops/rm.sh), which fails for sure.
 * A changed test is left out: it runs anyway.
 * @param changed files changed against the base
 * @param tests every test file and its text
 * @param live whether a changed file is in the checkout
 */
export function pinTests(
  changed: string[],
  tests: TestText[],
  live: (file: string) => boolean = () => true,
): string[] {
  const own = new Set(changed);
  const files = changed.filter(
    (f) => PIN_DIRS.includes(f.split("/")[0] ?? "") && f.includes("/") && !TEST_FILE.test(f),
  );
  const here = files.filter((f) => live(f));
  const gone = files.filter((f) => !live(f));
  const pins = new Set<string>();
  for (const t of tests) {
    if (own.has(t.file)) continue;
    if (here.some((f) => readsScript(t, f) || copiesFile(t, f)) || gone.some((f) => runsScript(t, f)))
      pins.add(t.file);
  }
  return [...pins].sort();
}

/** The calls whose string argument is a file copied into a fixture. */
const COPY_CALL = /cop(y|ies)|^cp/i;

/**
 * Whether TEST copies FILE into a fixture (RISA-3553): a string literal ending in its path
 * less its top folder (`build/lander.ts` for loops/build/lander.ts;
 * a bin/ file's whole path, `bin/risa`) passed to a copy call, itself or through the
 * `join` or `resolve` building its path, or listed in a fixture's file list (argumentRuns' list rule). Another folder's file of the same name isn't it.
 */
export function copiesFile(test: TestText, file: string) {
  const path = file.startsWith("bin/") ? file : file.slice(file.indexOf("/") + 1);
  return literalRuns(
    test.text,
    escapeRe(path),
    (t, start, end) => argumentRuns(t, start, end, COPY_CALL) || (pathPart(t, start) && copied(t, start)),
  );
}

/** Whether the path a `join` or `resolve` call builds from the literal at TEXT[start, …) is a copy call's argument. */
function copied(text: string, start: number) {
  const open = opener(text, start);
  const outer = open < 0 ? -1 : opener(text, open);
  return outer >= 0 && text[outer] === "(" && COPY_CALL.test(callee(text, outer));
}

/**
 * A slice check's script tests under its cap (RISA-1802): a slice whose Check field
 * names its own test files has its change's test there, so past CAP tests running the
 * changed scripts (34 for loops/landing/land.sh, 6 to 8 minutes of unit step against a 6-minute
 * cutoff) it keeps only the guard tests and the pins (pinTests) among PICKED, `capped`
 * saying how many runners it dropped (0 when it kept them all), and leaves them to the
 * wave's CI run and the landing's gate. The guard tests stay: cheap, and the folder rules a
 * script change breaks; the pins too: a test reading or copying a changed file by its path
 * breaks on it, and no Check field names it (RISA-3241).
 */
export function capScriptTests(
  picked: ReturnType<typeof scriptTests>,
  cap: number,
  guards: GuardTest[] = GUARD_TESTS,
): ReturnType<typeof scriptTests> & { capped: number } {
  const guard = new Set([...guards.map((g) => g.test), ...picked.pins]);
  const runners = picked.tests.filter((t) => !guard.has(t)).length;
  if (runners <= cap) return { ...picked, capped: 0 };
  return { ...picked, tests: picked.tests.filter((t) => guard.has(t)), capped: runners };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The repo paths of the fixture modules and record harnesses (FIXTURE) TEST imports by a relative path
 * (`./test-support/recover-fixture.mjs`): its helpers.
 */
export function helperImports(test: TestText): string[] {
  const out = new Set<string>();
  for (const m of test.text.matchAll(/\b(?:from|import)\s*\(?\s*["'](\.\.?\/[^"'\n]+\.[cm]?[jt]s)["']/g))
    if (m[1] && FIXTURE.test(m[1]) && !TEST_FILE.test(m[1])) out.add(join(dirname(test.file), m[1]));
  return [...out];
}

/**
 * A fixture module: a test helper that builds a throwaway repo and drives scripts in it,
 * or a record harness (`arms-record.ts`, `arms-logic-record.ts`) that starts commands by
 * the front door (RISA-3269).
 * Not test-loops-files.mjs or test-backlog-files.mjs, which copy only what their caller
 * names, nor a module the code imports too, whose importers vitest related already finds.
 */
const FIXTURE = /-(fixture|record)\.[cm]?[jt]s$/;

/**
 * Whether a helper module runs SCRIPT for the tests importing it (RISA-1404): its text
 * runs it as a test's would (runsScript), or it copies its own folder whole into a
 * fixture (`readdirSync(HERE)`, then copyFileSync or cpSync; HERE its own folder, or its
 * parent when set from ".."), the script's folder, or a subfolder of it when it also
 * copies loops/'s subfolders (`copyLoopsFolders(`, RISA-3216), and names the script: a fixture that copies every file can't name the ones it drives but
 * by its text (`recover-fixture.mjs` runs prd.sh recover, which runs session.sh).
 */
export function helperRuns(helper: TestText, script: string) {
  if (textRuns(helper.text, script, true)) return true;
  const up = /\bHERE\s*=\s*new URL\(\s*"\.\."/.test(helper.text);
  const here = up ? dirname(dirname(helper.file)) : dirname(helper.file);
  const dir = dirname(script);
  const sub = dir.startsWith(`${here}/`) && /\bcopyLoopsFolders\(/.test(helper.text);
  if (here !== dir && !sub) return false;
  if (!/\breaddirSync\(\s*HERE\s*\)/.test(helper.text) || !/\b(copyFileSync|cpSync)\(/.test(helper.text))
    return false;
  const base = basename(script);
  return new RegExp(`(^|[^\\w.-])${escapeRe(base)}(?![\\w-])`).test(helper.text);
}

/**
 * The scripts a test starts a command by (RISA-1940): the front door and bin/risa that runs it.
 */
export const FRONT_DOOR = ["loops/commands/cli.ts", "bin/risa"];

/**
 * Whether TEST starts a command by the front door (FRONT_DOOR, RISA-1940): it runs one of
 * its scripts (runsScript), as a spawn of the running Node or `node` on `join(LOOPS,
 * "commands/cli.ts")`, a URL to `./commands/cli.ts` or bin/risa or a stand-in for it.
 */
export const startsCommand = (test: TestText) => FRONT_DOOR.some((script) => runsScript(test, script));

/**
 * The command tests a help-text diff reaches when prd-commands.ts's usageChange read the
 * commands it touched (RISA-1515, RISA-1570): the tests starting a command (startsCommand)
 * that run help and those naming the commands. None of them: every test starting a command.
 */
export function prdTests(tests: TestText[], { help }: PrdChange): TestText[] {
  const runs = tests.filter(startsCommand);
  const picked = tests.filter(
    (t) =>
      help && ((runs.includes(t) && /["'`]help["'`]/.test(t.text)) || help.some((c) => namesCommand(t, c))),
  );
  return picked.length ? picked : runs;
}

/**
 * The help tests of FILES, command files whose options or usage lines changed (RISA-2393):
 * the tests reading the help text (importing USAGE_TS) that name one of FILES' paths as a
 * string (`usageIn("loops/job.mjs")`), so a flag added without its help line fails at the
 * slice check, not at the landing's gate. Neither an import nor a run reaches them.
 */
export function helpTests(tests: TestText[], files: string[]): TestText[] {
  if (!files.length) return [];
  const readers = new Set(importerTests([USAGE_TS], tests));
  const named = files.map((f) => new RegExp(`["'\`]${escapeRe(f)}["'\`]`));
  return tests.filter((t) => readers.has(t.file) && named.some((re) => re.test(t.text)));
}

/** The calls whose string argument naming a script runs it, builds its path or copies it into a fixture. */
const RUNNER_CALL = /spawn|exec|join|resolve|URL|run|sh$|bash|fixture|script|cop(y|ies)|^cp|link|write/i;
/** The calls whose array argument is test data, not a fixture's files. */
const DATA_CALL = /^(expect|each|to[A-Z]\w*|describe|it|test)$/;

/**
 * Whether a test runs SCRIPT (RISA-1440), not just mentions it: its file is named for the
 * script's stem (`land.test.mjs`, `land-unsynced.test.mjs` for loops/landing/land.sh), or its text
 * sources it (`source loops/shared/lib.sh`), or has a string ending in its path (`"shared/lib.sh"`,
 * `"./prd.sh"`, `"bin/risa"`) as an argument of a spawn, exec, join, URL, run or copy
 * call, or among a fixture's file list (an array of two or more file names, not inside an
 * `expect` or `it.each`, however deep). A mention in a comment, a test title or a command line held as
 * text isn't one.
 */
export function runsScript(test: TestText, script: string) {
  const base = basename(script);
  const stem = base.replace(/\.[^.]*$/, "");
  const own = basename(test.file).replace(TEST_FILE, "");
  if (own === stem || own.startsWith(`${stem}-`)) return true;
  return textRuns(test.text, script);
}

/**
 * Whether a test reads SCRIPT's source (RISA-2486), and so pins its text: a `readFile` or
 * `readFileSync` call whose arguments hold a string ending in the script's path
 * (`readFileSync(join(ROOT, "loops/prd.sh"))`) or name a constant declared with one
 * (`const PRD_SH = new URL("./prd.sh", …).pathname; … readFileSync(PRD_SH)`).
 */
export function readsScript(test: TestText, script: string) {
  const base = basename(script);
  const path = escapeRe(base.includes(".") ? base : script);
  const names = (t: string) => literalRuns(t, path, () => true);
  for (const m of test.text.matchAll(/\breadFile(?:Sync)?\s*\(/g)) {
    const open = (m.index ?? 0) + m[0].length - 1;
    const args = test.text.slice(open, closer(test.text, open) + 1);
    if (names(args)) return true;
    for (const [id] of args.matchAll(/[A-Za-z_$][\w$]*/g)) {
      const decl = new RegExp(`\\b(?:const|let|var)\\s+${escapeRe(id)}\\s*=([^;\\n]*)`).exec(test.text);
      if (decl?.[1] && names(decl[1])) return true;
    }
  }
  return false;
}

/**
 * Whether TEXT (a test's or a helper module's) sources SCRIPT or passes its path to a
 * runner call or a fixture list (runsScript). A script with no extension (`bin/risa`)
 * is also run by its path built from its parts, `join(ROOT, "bin", "risa")`, and by a
 * stand-in for it, `join(bin, "risa")`, in a text that runs the front door (loops/commands/cli.ts)
 * as the stand-in hands its commands on as bin/risa does (RISA-1404, RISA-1940).
 * A helper's text doesn't run a script it writes a stub over (`writeFileSync(scripts("prd.sh"), …)`).
 */
function textRuns(text: string, script: string, helper: boolean = false): boolean {
  const base = basename(script);
  const name = base.includes(".") ? base : script;
  const path = escapeRe(name);
  if (new RegExp(`\\bsource\\s+["']?[^\\s"';&|]*?(?<![\\w.-])${path}(?![\\w-])`).test(text)) return true;
  const runs = helper
    ? (t: string, start: number, end: number) => argumentRuns(t, start, end) && !stubbed(t, start)
    : argumentRuns;
  if (literalRuns(text, path, runs)) return true;
  if (base.includes(".")) return false;
  const dir = escapeRe(dirname(script));
  const parts = `["'\`]${dir}["'\`]\\s*,\\s*`;
  return (
    literalRuns(
      text,
      escapeRe(base),
      (t, start) => pathArgument(t, start) && new RegExp(`${parts}$`).test(t.slice(0, start)),
    ) ||
    (literalRuns(text, escapeRe(base), pathPart) && textRuns(text, FRONT_DOOR[0], helper))
  );
}

/**
 * Whether a string literal ending in PATH (a regular expression's source) is, by TAKES,
 * an argument that runs it.
 */
function literalRuns(
  text: string,
  path: string,
  takes: (text: string, start: number, end: number) => boolean,
) {
  const literal = new RegExp(`(["'\`])([^"'\`\\n]*?)(?<![\\w.-])${path}\\1`, "g");
  for (const m of text.matchAll(literal)) {
    if (m[2] && !/(^|\/)$/.test(m[2]) && !m[2].endsWith("}")) continue; // a longer word or a command line
    if (takes(text, m.index ?? 0, m.index + m[0].length)) return true;
  }
  return false;
}

/**
 * Whether the string literal at TEXT[start, end) is an argument of a call building a
 * path, not one naming where a stub is written, linked or checked (`writeFileSync(join(…))`).
 */
function pathArgument(text: string, start: number) {
  return pathPart(text, start) && !stubbed(text, start);
}

/** Whether the string literal at TEXT[start, …) builds a path a write, link, make or check call takes (STUB_CALL). */
function stubbed(text: string, start: number) {
  const open = opener(text, start);
  const outer = open < 0 ? -1 : opener(text, open);
  return outer >= 0 && text[outer] === "(" && STUB_CALL.test(callee(text, outer));
}

/** Whether the string literal at TEXT[start, …) is an argument of a `join` or `resolve` call. */
function pathPart(text: string, start: number) {
  const before = text.slice(0, start).trimEnd().at(-1);
  if (!before || !"(,".includes(before)) return false;
  const open = opener(text, start);
  return open >= 0 && text[open] === "(" && /^(join|resolve)$/.test(callee(text, open));
}

/** The calls whose path argument is where a test writes, links, makes or checks a file. */
const STUB_CALL = /write|symlink|mkdir|exists|chmod|stub/i;

/**
 * Whether the string literal at TEXT[start, end) is an argument of a call CALL names
 * (a runner call by default) or a fixture list's file name.
 */
function argumentRuns(text: string, start: number, end: number, call: RegExp = RUNNER_CALL) {
  const before = text.slice(0, start).trimEnd().at(-1);
  if (!before || !"([,".includes(before)) return false;
  const open = opener(text, start);
  if (open < 0) return false;
  if (text[open] === "(") return call.test(callee(text, open));
  if (text[open] !== "[") return false;
  const after = text.slice(end).trimStart()[0];
  if (after !== "," && after !== "]") return false;
  const close = closer(text, open);
  const files = text.slice(open, close).match(/["'`][^"'`\n]*\.(sh|[cm]?js|json)["'`]/g) ?? [];
  if (files.length < 2) return false;
  let outer = opener(text, open);
  while (outer >= 0 && text[outer] === "[") outer = opener(text, outer);
  return !(outer >= 0 && text[outer] === "(" && DATA_CALL.test(callee(text, outer)));
}

/** The index of the unmatched bracket enclosing AT, or -1 (bounded scan; strings not skipped). */
function opener(text: string, at: number) {
  let depth = 0;
  for (let i = at - 1; i >= Math.max(0, at - 4000); i--) {
    const c = text[i];
    if (c === ")" || c === "]" || c === "}") depth++;
    else if (c === "(" || c === "[" || c === "{") {
      if (!depth) return i;
      depth--;
    }
  }
  return -1;
}

/** The index of the bracket closing the one at OPEN, or the text's end. */
function closer(text: string, open: number) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") if (!--depth) return i;
  }
  return text.length;
}

/** The name called at the `(` at OPEN (`spawnSync`, `URL`, `each`), or "". */
const callee = (text: string, open: number) =>
  /([\w$]+)\s*$/.exec(text.slice(Math.max(0, open - 80), open))?.[1] ?? "";

/**
 * `--script-tests`: scriptTests on the repo's tracked test files, read once each; with
 * BASE, the help-text module's diff since its merge base read for prdTests,
 * and the command files' for helpTests; the route table's command files (commandRoutes),
 * when the repo has one.
 */
function scriptTestsCli(
  { repo, texts, pins }: RepoTests,
  changed: string[],
  base = "",
  cap: number | null = null,
) {
  const tests = changed.some(
    (f) => PIN_DIRS.includes(f.split("/")[0] ?? "") || GUARD_TESTS.some((g) => g.always || g.reads.test(f)),
  )
    ? texts()
    : [];
  const helpers: TestText[] = [];
  for (const file of new Set(tests.flatMap(helperImports)))
    try {
      helpers.push({ file, text: readFileSync(join(repo, file), "utf8") });
    } catch (e) {
      const { code, message } = e as NodeJS.ErrnoException;
      if (code !== "ENOENT" && code !== "ENOTDIR")
        console.error(`check-plan: reading ${file} failed: ${message}`);
    }
  const usage = base && changed.includes(USAGE_TS) ? repoUsageChange(repo, base) : null;
  const help = base ? repoOptionChanges(repo, base, changed) : [];
  const live = (f: string) => existsSync(join(repo, f));
  const table = join(repo, ROUTES_TS);
  // no route table: no command file adds its tests
  const routes = existsSync(table) ? commandRoutes(readFileSync(table, "utf8")) : null;
  const found = scriptTests(changed, tests, GUARD_TESTS, helpers, usage, help, live, routes, pins(changed));
  const {
    mode,
    tests: picked,
    unnamed,
    mentioned,
    capped,
  } = cap === null ? { ...found, capped: null } : capScriptTests(found, cap);
  return {
    lines: [mode, picked.join(" "), unnamed.join(" "), ...(capped === null ? [] : [`${capped}`])],
    mentions: mentioned.map(
      ({ script, count }) =>
        `${count} test${count === 1 ? " only mentions" : "s only mention"} ${script}: left to CI`,
    ),
  };
}

/**
 * A repo's tracked test files, their texts and the tests pinning a run's one list of changed
 * files (pinTests), each read on first use and kept, so two answers of one start share them.
 */
function repoTests(repo: string) {
  let files: string[] | undefined;
  let read: TestText[] | undefined;
  let pinning: string[] | undefined;
  const tracked = () => (files ??= trackedTests(repo));
  const texts = () => (read ??= testTexts(repo, tracked()));
  const pins = (changed: string[]) =>
    (pinning ??= changed.some((f) => PIN_DIRS.includes(f.split("/")[0] ?? ""))
      ? pinTests(changed, texts(), (f) => existsSync(join(repo, f)))
      : []);
  return { repo, tracked, texts, pins };
}
type RepoTests = ReturnType<typeof repoTests>;

/**
 * FILES (test files) with their text, read once each; one deleted in the working tree is left out.
 */
function testTexts(repo: string, files: string[]) {
  const tests: TestText[] = [];
  for (const file of files)
    try {
      tests.push({ file, text: readFileSync(join(repo, file), "utf8") });
    } catch (e) {
      const { code, message } = e as NodeJS.ErrnoException;
      if (code !== "ENOENT" && code !== "ENOTDIR")
        console.error(`check-plan: reading ${file} failed: ${message}`);
    }
  return tests;
}

/**
 * `--guard-tests`: the guard tests the changed files select and the tests pinning a
 * changed file (pinTests), which check-hook.sh keeps past its cap and bound alike.
 */
function guardTestsCli({ tracked, pins }: RepoTests, changed: string[]) {
  const files = changed.length ? tracked() : [];
  return [...new Set([...guardTests(changed, files), ...pins(changed)])].sort();
}

/** The repo's tracked test files (git ls-files), or exit 2 naming why. */
function trackedTests(repo: string) {
  const ls = spawnSync("git", ["-C", repo, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 << 20 });
  if (ls.status !== 0) {
    console.error(`check-plan: can't list the test files in ${repo} (${ls.stderr.trim()})`);
    process.exit(2);
  }
  return ls.stdout.split("\0").filter((f: string) => TEST_FILE.test(f));
}

export type CheckPlan = ReturnType<typeof checkPlanFor>;

let ours: CheckPlan | undefined;
/** This repo's check plan, built on first use. */
export const checkPlan = () => (ours ??= checkPlanFor(loadConfig()));

// This repo's plan, function by function: what the scripts and the CLI call.

let proposed: string[] | undefined;
/** The tiers a landing can declare, lowest first: read when first asked for, not at import, and kept. */
export const proposedTiers = () => (proposed ??= ["none", ...tierData().TIERS]);

export const tierRank = (tier: string) => proposedTiers().indexOf(tier);

export const needsBrowserHarness = (changed: string[]) => checkPlan().needsBrowserHarness(changed);
export const planCheck = (changed: string[], asked: CheckMode) => checkPlan().planCheck(changed, asked);
export const proposeTier = (changed: string[], packages?: PackageTexts, unrun?: string[]) =>
  checkPlan().proposeTier(changed, packages, unrun);
export const waveProposal = (w: Parameters<CheckPlan["waveProposal"]>[0]) => checkPlan().waveProposal(w);
export const keepsVerdict = (changed: string[], packages?: PackageTexts) =>
  checkPlan().keepsVerdict(changed, packages);
export const syncTier = (brought: string[], touched: string[]) => checkPlan().syncTier(brought, touched);
export const declaredStatus = (proposed: string, declared?: string) =>
  checkPlan().declaredStatus(proposed, declared);
export const planToolingLint = (changed: string[]) => checkPlan().planToolingLint(changed);

/** The context map of the repo at REPO (the plan check's), or null with none (or a broken one: a note says so). */
function planMap(repo: string) {
  const top = spawnSync("git", ["-C", repo, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (top.status !== 0) return null;
  try {
    return loadMapOrNull(top.stdout.trim());
  } catch (e) {
    console.error(`note: the context map wasn't read (${e instanceof Error ? e.message : e})`);
    return null;
  }
}

/** The running topics but the plan's OWN, as the plan check takes them: hot files as path prefixes, a context's claim spelled out by the repo's map. */
function runningHere(repo: string, own: string): RunningRead {
  const hot = runningTopics(repo, own);
  const map = planMap(repo);
  if (hot.ok === false) return hot;
  return {
    ok: true,
    running: hot.running.map((r) => ({
      topic: r.topic,
      standing: isStanding(r),
      hot: hotPrefixes(liveHot(r.hot), map),
    })),
  };
}

const USAGE = `usage: check-plan.mjs --mode slice|quick|full [--repo DIR --base REF --head REF] < changed-files
       check-plan.mjs --script-tests [--repo DIR] [--base REF] [--script-cap N] < changed-files
       check-plan.mjs --guard-tests [--repo DIR] < changed-files
       check-plan.mjs [--not-docs] --script-tests --guard-tests [--repo DIR] [--base REF] [--script-cap N] < changed-files
       check-plan.mjs --propose [--declared <tier>] [--repo DIR] [--base REF [--head REF] [--branch NAME [--standing]] | < changed-files]
       check-plan.mjs --not-docs < changed-files
       check-plan.mjs --plan <plan-file>`;

/** The CLI's flags, those taking a value. */
const VALUED = new Set([
  "--mode",
  "--declared",
  "--repo",
  "--base",
  "--head",
  "--plan",
  "--branch",
  "--script-cap",
]);

/**
 * The CLI's arguments, checked before anything reads stdin, so a wrong call
 * fails at once instead of waiting on a terminal's stdin.
 */
export function parseArgs(
  argv: string[],
): { ok: true; propose: boolean; opts: Record<string, string> } | { ok: false; error: string } {
  const opts: Record<string, string> = {};
  let propose = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--propose") propose = true;
    else if (arg === "--script-tests") opts.scriptTests = "1";
    else if (arg === "--guard-tests") opts.guardTests = "1";
    else if (arg === "--not-docs") opts.notDocs = "1";
    else if (arg === "--standing") opts.standing = "1";
    else if (VALUED.has(arg)) {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) return { ok: false, error: `${arg} needs a value` };
      opts[arg.slice(2)] = value;
    } else return { ok: false, error: `unknown argument ${arg}` };
  }
  if (opts.plan)
    return Object.keys(opts).length > 1 || propose
      ? { ok: false, error: "--plan goes alone" }
      : { ok: true, propose, opts };
  const together = !!opts.scriptTests && !!opts.guardTests;
  if (opts.notDocs && !together)
    return Object.keys(opts).length > 1 || propose
      ? { ok: false, error: "--not-docs goes alone" }
      : { ok: true, propose, opts };
  if (opts.guardTests && !together)
    return propose || Object.keys(opts).some((k) => !["guardTests", "repo"].includes(k))
      ? { ok: false, error: "--guard-tests takes only --repo" }
      : { ok: true, propose, opts };
  const scriptOpts = [
    "scriptTests",
    "repo",
    "base",
    "script-cap",
    ...(together ? ["guardTests", "notDocs"] : []),
  ];
  if (opts.scriptTests)
    return propose || Object.keys(opts).some((k) => !scriptOpts.includes(k))
      ? { ok: false, error: "--script-tests takes only --repo, --base and --script-cap" }
      : opts["script-cap"] !== undefined && !/^\d+$/.test(opts["script-cap"])
        ? { ok: false, error: "--script-cap needs a count" }
        : { ok: true, propose, opts };
  if (opts["script-cap"] !== undefined) return { ok: false, error: "--script-cap needs --script-tests" };
  if (!propose && !opts.mode) return { ok: false, error: "give --mode or --propose" };
  if (propose && opts.mode) return { ok: false, error: "--mode and --propose don't go together" };
  if (opts.head && !opts.base) return { ok: false, error: "--head needs --base" };
  if (opts.standing && !opts.branch) return { ok: false, error: "--standing needs --branch" };
  if (opts.branch && !(propose && opts.base))
    return { ok: false, error: "--branch needs --propose and --base" };
  return { ok: true, propose, opts };
}

/**
 * The wave cap's facts for --branch, gathered from git, then waveProposal's answer. Only a
 * prd/ branch with the tier data's waveTier gathers them; any other proposes the wave's own.
 * @param wave this diff's proposal
 */
async function capped(
  wave: Proposal,
  {
    repo,
    head,
    branch,
    standing,
    changed,
  }: { repo: string; head: string; branch: string; standing: boolean; changed: string[] },
) {
  const waveTier = tierData().WAVE_TIER;
  const kinds = branchKinds();
  const topic = kinds.nameOf(branch, "prd");
  if (!waveTier || standing || !topic) return wave;
  const git = (...a: string[]) => spawnSync("git", ["-C", repo, ...a], { encoding: "utf8" });
  // The topic's plan at HEAD, or the store's copy for a store topic (the plan's home).
  const shown = planText(loadConfig().config, repo, topic, "plan", { ref: head });
  const left = shown === null ? null : slicesLeft(shown);
  const last = !left || !left.length;
  let whole = wave; // this diff's, then each earlier landing's
  for (const { sha } of landingsOf(repo, branch, kinds.trunk)) {
    const d = git("diff", "--name-only", "--no-renames", `${sha}^1`, sha);
    const files = d.status === 0 ? d.stdout.split("\n").filter(Boolean) : [];
    const p = proposeTier(
      files,
      readPackages(files, { repo, base: `${sha}^1`, head: sha, configs: PROJECT_CONFIGS }),
      goneSpecs(repo, head, files),
    );
    if (tierRank(p.tier) > tierRank(whole.tier)) whole = p;
  }
  const { reachTier, reach } = last ? { reachTier: null, reach: "" } : reached(repo, head, changed, waveTier);
  return waveProposal({ wave, whole, last, standing, waveTier, reachTier, reach });
}

/**
 * The changed browser specs HEAD no longer holds: nothing runs them (no HEAD: none known).
 * A git that can't say ends the command: read as a deletion, it would lower the tier.
 */
function goneSpecs(repo: string, head: string, changed: string[]) {
  const specs = changed.filter(tierData().isBrowserCheckFile);
  if (!head || !specs.length) return [];
  const r = spawnSync(
    "git",
    ["-C", repo, "ls-tree", "-z", "--full-tree", "--name-only", head, "--", ...specs],
    {
      encoding: "utf8",
    },
  );
  if (r.status !== 0) {
    console.error(`can't read the browser checks at ${head}: ${r.error?.message ?? r.stderr.trim()}`);
    process.exit(1);
  }
  const held = new Set(r.stdout.split("\0"));
  return specs.filter((f) => !held.has(f));
}

/**
 * The highest tier above WAVE_TIER of a changed browser spec HEAD holds (RISA-4738), or of a
 * tracked test importing a changed file (one hop, importerTests: the slice check's reading),
 * read from REPO's working tree, and why: null when none ranks above it, so a project with
 * no such group sees no change (RISA-1729).
 */
function reached(repo: string, head: string, changed: string[], waveTier: string) {
  const { fileTier, isBrowserCheckFile } = tierData();
  const gone = goneSpecs(repo, head, changed);
  const spec = changed
    .filter((f) => isBrowserCheckFile(f) && !gone.includes(f))
    .sort((a, b) => tierRank(fileTier(b)) - tierRank(fileTier(a)))[0];
  const specTier = spec && tierRank(fileTier(spec)) > tierRank(waveTier) ? fileTier(spec) : null;
  const { tests } = repoTexts(repo);
  let top: { tier: string; test: string } | null = null;
  for (const test of importerTests(changed, tests)) {
    const tier = fileTier(test);
    if (tierRank(tier) > tierRank(top?.tier ?? specTier ?? waveTier)) top = { tier, test };
  }
  if (!top) return { reachTier: specTier, reach: specTier ? `a changed browser check (${spec})` : "" };
  const { tier, test } = top;
  const entry = tests.filter((t) => t.file === test);
  const file = changed.find((f) => importerTests([f], entry).length) ?? changed[0];
  return { reachTier: tier, reach: `a component test imports ${file}: ${test}` };
}

/**
 * The trunk ref a proposal measures from: BASE, or its upstream (else origin/BASE) when
 * that is ahead of it, so a local trunk lagging the origin's a sync merged never counts
 * the merged commits as the branch's own (RISA-1615).
 */
function newerTrunk(git: GitRun, base: string) {
  if (git("show-ref", "--verify", "--quiet", `refs/heads/${base}`).status !== 0) return base;
  for (const up of [`${base}@{upstream}`, `refs/remotes/origin/${base}`]) {
    const r = git("rev-parse", "-q", "--verify", `${up}^{commit}`);
    const sha = r.status === 0 ? r.stdout.trim() : "";
    if (sha && git("merge-base", "--is-ancestor", base, sha).status === 0) return sha;
  }
  return base;
}

/**
 * CHANGED less the files the branch holds as the trunk had them at some commit since
 * their merge base: a copy taken from the trunk (sync's "take dev's CI lists", or a
 * list a merge took dev's side of) is the trunk's change, not the branch's, so it
 * raises no tier (RISA-1615).
 */
function trunkOwned(
  git: GitRun,
  changed: string[],
  { mb, trunk, head }: { mb: string; trunk: string; head: string },
) {
  const log = git("log", "--format=%x00%H", "--name-only", "--no-renames", `${mb}..${trunk}`);
  if (log.status !== 0 || !changed.length) return changed;
  /** The trunk's commits touching each file. */
  const touched = new Map<string, string[]>();
  for (const entry of log.stdout.split("\0").filter(Boolean)) {
    const [sha, ...files] = entry.split("\n").filter(Boolean);
    for (const f of files) touched.set(f, [...(touched.get(f) ?? []), sha as string]);
  }
  const both = changed.filter((f) => touched.has(f));
  if (!both.length) return changed;
  const asks = both.flatMap((f) => [`${head}:${f}`, ...(touched.get(f) ?? []).map((c) => `${c}:${f}`)]);
  const r = git("cat-file", "--batch-check", { input: `${asks.join("\n")}\n` });
  if (r.status !== 0) return changed;
  const ids = r.stdout.split("\n").map((l) => (l.endsWith(" missing") ? "missing" : l.split(" ")[0]));
  let at = 0;
  const taken = new Set<string>();
  for (const f of both) {
    const n = (touched.get(f) ?? []).length;
    const mine = ids[at];
    if (ids.slice(at + 1, at + 1 + n).includes(mine)) taken.add(f);
    at += 1 + n;
  }
  return changed.filter((f) => !taken.has(f));
}

/**
 * The changed files piped in, or null with none coming: a terminal's stdin, or a pipe
 * left open with no byte within RISA_STDIN_WAIT_MS (5 s), as an agent's shell may hold
 * (RISA-2155). Once a byte arrives it reads to the end; a pipe closed at once gives "".
 */
function readPiped(): Promise<string | null> {
  const input = process.stdin;
  if (input.isTTY) return Promise.resolve(null);
  const set = Number(process.env.RISA_STDIN_WAIT_MS);
  const waitMs = Number.isFinite(set) && set >= 0 && process.env.RISA_STDIN_WAIT_MS !== "" ? set : 5000;
  return new Promise((resolve, reject) => {
    let text = "";
    const timer = setTimeout(() => {
      input.destroy();
      resolve(null);
    }, waitMs);
    input.setEncoding("utf8");
    input.on("data", (chunk: string) => {
      clearTimeout(timer);
      text += chunk;
    });
    input.on("end", () => {
      clearTimeout(timer);
      resolve(text);
    });
    input.on("error", (e: unknown) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

/**
 * The piped text, or exit 2 with the usage line when none comes.
 */
async function pipedOrUsage(propose: boolean): Promise<string> {
  const text = await readPiped();
  if (text !== null) return text;
  console.error(`pipe the changed files in${propose ? ", or pass --base" : ""}\n${USAGE}`);
  return process.exit(2);
}

/** The CLI, after its arguments are checked. */
async function cli({ propose, opts }: { propose: boolean; opts: Record<string, string> }) {
  const repo = opts.repo || ".";
  if (opts.notDocs || opts.guardTests || opts.scriptTests) {
    const changed = (await pipedOrUsage(false)).split("\n").filter(Boolean);
    const code = opts.notDocs ? changed.filter((f) => !isDocsFile(f)) : [];
    const tests = repoTests(repo);
    if (!opts.scriptTests) {
      if (opts.notDocs) for (const f of code) console.log(f);
      else console.log(guardTestsCli(tests, changed).join(" "));
      return;
    }
    if (opts.notDocs && !code.length) return console.log("docs");
    const cap = opts["script-cap"];
    const scripts = scriptTestsCli(tests, changed, opts.base || "", cap === undefined ? null : Number(cap));
    if (!opts.guardTests) {
      for (const line of scripts.mentions) console.error(line);
      console.log(scripts.lines.join("\n"));
      return;
    }
    const [mode, picked, unnamed, capped = ""] = scripts.lines;
    const guards = guardTestsCli(tests, changed).join(" ");
    const lines = [mode, picked, unnamed, capped, guards, ...scripts.mentions];
    console.log([...(opts.notDocs ? ["code"] : []), ...lines].join("\n"));
    return;
  }
  // Which tooling paths are folders is read in the repo the check runs on.
  if (opts.repo) ours = checkPlanFor(loadConfig(), { repo });
  const declared = opts.declared;
  if (declared && tierRank(declared) < 0) {
    console.error(`unknown tier ${declared} (${proposedTiers().join(", ")})`);
    process.exit(2);
  }
  let text;
  let base = opts.base || "";
  const head = opts.base ? opts.head || "HEAD" : "";
  if (propose && base) {
    // The diff itself (base...head: from their merge base), so a proposal never
    // depends on what was piped in; the package.json contents compare from there too.
    const git: GitRun = (...a) => {
      const o = typeof a.at(-1) === "object" ? (a.pop() as { input: string }) : {};
      return spawnSync("git", ["-C", repo, ...a], { encoding: "utf8", ...o });
    };
    const trunkRef = newerTrunk(git, base);
    const mb = git("merge-base", trunkRef, head);
    const diff = mb.status === 0 ? git("diff", "--name-only", "--no-renames", mb.stdout.trim(), head) : mb;
    if (diff.status !== 0) {
      console.error(diff.stderr.trim() || `can't diff ${base}...${head}`);
      process.exit(1);
    }
    base = mb.stdout.trim();
    text = trunkOwned(git, diff.stdout.split("\n").filter(Boolean), { mb: base, trunk: trunkRef, head }).join(
      "\n",
    );
  } else {
    text = await pipedOrUsage(propose);
  }
  const changed = text.split("\n").filter(Boolean);
  if (propose) {
    const gone = goneSpecs(repo, head, changed);
    const packages = readPackages(changed, { repo, base, head, configs: PROJECT_CONFIGS });
    const wave = proposeTier(changed, packages, gone);
    const { tier, reason } = opts.branch
      ? await capped(wave, { repo, head, branch: opts.branch, standing: !!opts.standing, changed })
      : wave;
    console.log([tier, reason, declaredStatus(tier, declared)].join("\n"));
    const specs = changed.filter((f) => !gone.includes(f));
    for (const line of browserNotRunLines(tierData(), specs, declared || tier)) console.error(line);
  } else {
    const mode = opts.mode;
    const plan = planCheck(changed, mode === "slice" || mode === "quick" ? mode : "full");
    const tooling = plan.tooling ? (needsBrowserHarness(changed) ? 2 : 1) : 0;
    console.log([plan.mode, tooling, plan.ownTests.join(" ")].join("\n"));
  }
}

/** The command: `node loops/check-plan.ts <argv>`, or through its door. */
export async function main(argv: string[]) {
  const args = parseArgs(argv);
  if (args.ok === false) {
    console.error(`${args.error}\n${USAGE}`);
    return process.exit(2);
  }
  try {
    if (args.opts.plan) planCli(args.opts.plan, runningHere);
    else await cli(args);
  } catch (e) {
    // A rules or tier data file that doesn't load: one line, never a Node stack.
    if (!(e instanceof CheckPlanRulesError || e instanceof TierDataError)) throw e;
    console.error(`check-plan: ${e.problems.join("; ")}`);
    process.exit(2);
  }
}

if (isMain(import.meta.url)) await main(process.argv.slice(2));
