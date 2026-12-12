#!/usr/bin/env node
// Risa's own ship steps (RISA-1053): the commands for risa.json's hooks.shipCheck,
// hooks.ship, hooks.shipSmoke and hooks.shipNotify (wired in once an installed release
// knows those keys). loops/landing/ship.ts owns the phases, the record and the report; this
// file knows only Risa's release: its v* tags on origin, its package.json and
// CHANGELOG.md, its release/ branches, and its CI. Run from the main checkout (the hook runner's cwd).
//
//   check <version>   fetches origin; refuses a v<version> tag already on origin, a
//                     version not above origin's highest v* tag, and a release base
//                     whose CI didn't pass (no run, a failed one, or one still running:
//                     try again), and a base whose CHANGELOG.md has no `## Unreleased`
//                     heading (changelogGap; ship refuses it too). An empty one though
//                     feat/fix commits came since that tag (RISA-1228) passes, printing
//                     changelog=will draft: <n> feat/fix commits since <tag> (no Claude
//                     run; ship drafts it, RISA-1800). A cancelled newest run (main's CI cancels in progress
//                     per ref, RISA-1127) is run again on ci/<top tier>/release-v<version>,
//                     which no push to main cancels: green passes. Prints tip=<sha>,
//                     the release base.
//   ship <version>    cuts release/v<version> (RISA-1165), so main keeps moving: at the
//                     release base (checking its CI again), in a temporary worktree
//                     (removed on every exit), first drafts an empty `## Unreleased` over
//                     feat/fix commits since the last tag (RISA-1800): draft (writerDrain,
//                     then a Sonnet print run on draftPrompt), placeDraft, mdChecks
//                     (Prettier on CHANGELOG.md, the worktree's docs-budget.mjs and
//                     checks/docs-headings.ts), a `docs(release): changelog for v<version>`
//                     commit; changelog=drafted (<n> lines), or changelog=kept for a
//                     filled one. A usage-limited account, a failed draft or a failed
//                     check refuses, printing the draft and saying to fill it by hand;
//                     nothing is pushed. Then sets package.json's version (that one
//                     value), turns CHANGELOG.md's `## Unreleased` into `## v<version>`
//                     under a new empty one, stamps the version into each
//                     FIRST_<NAME>_RELEASE constant of loops/store/db-cutover.ts still
//                     "unreleased" (stampFirstReleases), refuses one set above <version>
//                     (firstReleasesAbove), commits `chore(release): v<version>` and
//                     pushes the branch. CI runs on that commit (requireReleaseCi: on
//                     ci/<top tier>/release-v<version>, unless it passed already); red
//                     tags nothing. Then the annotated tag on that same commit is made and
//                     pushed, and the branch merges back into main (--no-ff, no force). A
//                     merge-back that conflicts, or a push main refuses, leaves the tag:
//                     it refuses with the branch and the command that finishes it. A tag
//                     already on origin whose commit's package.json has the version is
//                     done (the merge-back finished when main lacks it); a release branch
//                     already on origin with the release commit is reused, committing
//                     nothing, unless CI failed on it: then, with main moved past its
//                     base, the branch is dropped (lease on its sha) and built again
//                     from main, else ship refuses (RISA-2565). Prints tag=v<version>, commit=<sha> and merge=<sha>.
//                     Where the landing queue is live (shipQueue, landing-queue), the
//                     merge-back first migrates the hub (migrateForQueue), then runs
//                     between the queue's enter (kind ship) and leave, commit before the
//                     push, its entry kept by a hold child (landing/land-queue-cli.ts hold) from
//                     enter to leave; a place check before the push that finds it passed
//                     (waiting) or dropped (gone) waits or joins again and redoes the
//                     fetch and merge. Its refusals say to run the ship again and print no push, and
//                     a conflict is merged by hand on merge-back/v<version>, which the
//                     next run pushes (queuedMergeBack).
//   smoke <version>   installs the tag at $HOME/.risa/releases/v<version> (git worktree
//                     add --detach, as the README does; one already at the tag is
//                     reused, one at another commit refused), then runs from it, here:
//                     loops/machine.mjs check, bin/risa --root (it must print the
//                     install), bin/risa doc planner and bin/risa backlog list, each to
//                     exit 0 (their output kept off the facts). The install and the
//                     machine check ending only on this machine's account link problems
//                     (ACCOUNT_LINKS_EXIT) pass, each problem a note: line (RISA-1521). Then migrates the hub
//                     (migrateHub, fleet-state-2): with no hub URL here it says it skipped;
//                     else it runs the install's bin/risa db migrate, printing its output,
//                     and refuses only when the hub can't be reached or its schema is below
//                     the install's LOWEST_SCHEMA (a refused contract step at or above it is
//                     a line and a pass). Prints install=<dir> and
//                     link=<the ln line>; ~/.local/bin is untouched: the install runs
//                     with --no-link, skipping its machine steps (the busy check, the
//                     relink, the autostart job), which notify's relink and autostart do.
//   notify <version>  each other repo in the machine config whose config's risaVersion
//                     is below the version gets one report (topic risa-release) in its
//                     own asks, filed by the install's bin/risa run from that repo (with
//                     RISA_NO_PIN=1, so never the repo's pinned release: RISA-1362)
//                     without the ship's STRIP_ENV (which would file it in Risa's).
//                     Prints notified=<name> (<their version>) each. Then each project
//                     the message store knows with no checkout in the machine config
//                     (message.mjs's gather; never this one) gets one message through
//                     its send: elsewhere=<name> each, elsewhere=none for no store or
//                     none such. A failed report or send fails it, after the others.
//                     A repo here whose config doesn't load is skipped (a line on
//                     stderr), and so is the store project its config's name (read
//                     unvalidated) names; with no name to read, one more line says
//                     its store project may be messaged as well. Last, its steps
//                     (RISA-1316): step=pinned below v<version>: <name> (v<pin>), …
//                     naming each repo in the machine config (this one too) pinned below
//                     it, then the `risa` link (landing/link-check.mjs's binLink; RISA-1456):
//                     missing or running an older installed release, it is relinked to
//                     the install (relink), step=relinked ~/.local/bin/risa: v<x> → v<version>;
//                     a newer one is left, link=left …: <why>; any other link (a dev
//                     checkout's), or any with --no-link (or RISA_NO_LINK=1, which
//                     `risa ship --no-link` sets), keeps the ask when it doesn't run the
//                     install: step=this machine still runs v<x>: ask the user to link
//                     v<version>: ln -sf …. After a relink, an installed autostart job that
//                     runs another release's watchdog is reinstalled from the install in its
//                     own project dir (RISA-1463): step=autostart job now runs v<version>, or
//                     a step saying the reinstall failed (never the ship's failure); no job
//                     installed, nothing. The ship's report and output end with the steps.
//
// check and ship take the release base from RISA_SHIP_AT when it is set (RISA-1453;
// loops/landing/ship.ts sets it to check's tip=, so a push to main between them moves
// neither): a commit in origin/main's first parents that changes more than plans/,
// else a refusal naming it. Unset, both read releaseBase. Over a release commit CI
// failed, ship ignores a pin no newer than that commit's base (a plain resume's
// check tip) and reads releaseBase, so a landed fix rebuilds it (RISA-2565).
//
// The helpers: compareVersions, highestTag (origin's v* tags), releaseBase (the
// newest commit of origin/main that changes more than the backlog's files, plans/),
// shipBase (RISA_SHIP_AT's commit, else releaseBase),
// ciOn (CI's conclusion on a commit, through ci-runs.mjs's commitRuns: the repo's newest
// runs merged with --commit, RISA-1712; filtered to WORKFLOW_NAME there). Exit 0 done, 1 refused or failed, 2 usage.
import { spawn, spawnSync } from "node:child_process";

type ChildProcess = ReturnType<typeof spawn>;
type CiFail = { ok: false; cancelled?: true; why: string };
type MergeFail = { ok: false; files: string[]; err: string };
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DEFAULT_WAIT_MIN, EXIT, realIo } from "../ci/ci-io.mjs";
import { commitRuns, listRuns, requestRun } from "../ci/ci-runs.mjs";
import { ciTiers } from "../ci/tier-data.mjs";
import { ConfigError, configIn, loadConfig } from "../loops/config/config.mjs";
import { StoreError } from "../backlog/inbox-store.mjs";
import { isMain } from "../loops/shared/is-main.mjs";
import { maskUrl, storePins } from "../loops/store/db-cli.ts";
import { connect, migrate, migrationFiles, schemaOf } from "../loops/store/hub-db.mjs";
import {
  QueueDown,
  QueueRefused,
  commit as queueCommit,
  defaultCall,
  enter,
  leave,
  place,
  queueLive,
} from "../loops/landing/land-queue-wait.ts";
import { thisMachine } from "../loops/store/live-backend.mjs";
import { MachineConfigError, hubUrlOf, loadMachineConfig } from "../loops/config/machine.mjs";
import { gather, send } from "../loops/asks/message.mjs";
import { storeNameOf } from "../loops/fleet/peers.mjs";
import { MessageError } from "../loops/asks/messages.mjs";
import {
  binLink,
  compareVersions,
  linkStep,
  pinnedBelow,
  relink,
  versionParts,
} from "../loops/landing/link-check.mjs";
import { autostartScript, optionalPeers } from "../loops/landing/install.mjs";
import { probeAllowed } from "../loops/dispatch/drain-core.mjs";
import { runClaude, writerDrain } from "../loops/fleet/fleet-brief.mjs";
import { MAX_WRITE_PASSES, prettierFormat } from "../loops/checks/format-check.ts";
import { applyInMerge, splitChangelog } from "../loops/landing/sync-changelog.mjs";

export { compareVersions };

export const TRUNK = "main";
/** The backlog's files: commits touching only these don't need CI to pass. */
export const BACKLOG_PREFIX = "plans/";
/** How far back origin/main is searched for the release base. */
const BASE_DEPTH = 200;

/** A version's parts (landing/link-check.mjs's versionParts). */
const parts = versionParts;

/**
 * Origin's v* tags from `git ls-remote --tags` output: tag → commit (an annotated
 * tag's peeled commit).
 */
export function parseTags(out: string): Map<string, string> {
  const tags: Map<string, string> = new Map();
  for (const line of out.split("\n")) {
    const m = /^([0-9a-f]+)\s+refs\/tags\/(v[^\s^]+)(\^\{\})?$/.exec(line.trim());
    if (!m || !parts(m[2])) continue;
    if (m[3] || !tags.has(m[2])) tags.set(m[2], m[1]);
  }
  return tags;
}

/** The highest of TAGS' names, or null. */
export function highestTag(tags: Iterable<string>) {
  let best = null;
  for (const t of tags) if (!best || compareVersions(t, best) > 0) best = t;
  return best;
}

/** Whether a commit's changed files are only the backlog's (an empty commit is too). */
export const backlogOnly = (files: string[]) => files.every((f) => f.startsWith(BACKLOG_PREFIX));

/**
 * CI's conclusion on a commit from its runs (WORKFLOW_NAME's already): ok, or why not.
 * A cancelled newest run is marked (cancelled: true): requireCi runs it again.
 */
export function ciVerdict(
  runs: import("../ci/ci-io.mjs").Run[] | null,
  sha: string,
): { ok: true } | { ok: false; cancelled?: true; why: string } {
  const short = sha.slice(0, 8);
  if (!runs) return { ok: false, why: `GitHub can't be read (gh run list failed) for ${short}` };
  if (!runs.length) return { ok: false, why: `no CI run on ${short}` };
  if (runs.some((r) => r.status !== "completed"))
    return { ok: false, why: `CI is still running on ${short}: try again when it finishes` };
  const newest = [...runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (newest.conclusion === "success") return { ok: true };
  return {
    ok: false,
    ...(newest.conclusion === "cancelled" ? { cancelled: true as const } : {}),
    why: `CI didn't pass on ${short} (${newest.conclusion || "no conclusion"}${newest.url ? `: ${newest.url}` : ""})`,
  };
}

const git = (args: string[], cwd = process.cwd()) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
};
const say = (s: string) => process.stdout.write(`${s}\n`);

export class Refusal extends Error {}
const refuse = (why: string) => {
  throw new Refusal(why);
};
const must = (args: string[], what: string, cwd = process.cwd()) => {
  const r = git(args, cwd);
  if (!r.ok) refuse(`${what} failed: ${r.err || `git ${args.join(" ")}`}`);
  return r.out;
};

/** Fetches origin's trunk into origin/<trunk>. */
const fetchTrunk = (cwd = process.cwd()) =>
  must(
    ["fetch", "-q", "origin", `+refs/heads/${TRUNK}:refs/remotes/origin/${TRUNK}`],
    `fetching origin's ${TRUNK}`,
    cwd,
  );

/** Origin's v* tags (tag → commit). */
const originTags = (cwd = process.cwd()) =>
  parseTags(must(["ls-remote", "--tags", "origin", "refs/tags/v*"], "reading origin's tags", cwd));

/** REF's last BASE_DEPTH commits, newest first (first parents). */
const firstParents = (ref: string, cwd = process.cwd()) =>
  must(["log", "--first-parent", `-n${BASE_DEPTH}`, "--format=%H", ref], `reading ${ref}`, cwd)
    .split("\n")
    .filter(Boolean);

/** Whether SHA changes only the backlog's files (against its first parent). */
const backlogOnlyAt = (sha: string, cwd = process.cwd()) => {
  const parent = git(["rev-parse", "--verify", "-q", `${sha}^`], cwd);
  const files = parent.ok
    ? must(["diff", "--name-only", parent.out, sha], `reading ${sha}`, cwd)
    : must(["ls-tree", "-r", "--name-only", sha], `reading ${sha}`, cwd);
  return backlogOnly(files.split("\n").filter(Boolean));
};

/** The newest commit of REF (first parents) that changes more than the backlog's files. */
export function releaseBase(ref = `origin/${TRUNK}`, cwd = process.cwd()) {
  for (const sha of firstParents(ref, cwd)) if (!backlogOnlyAt(sha, cwd)) return sha;
  return refuse(`no commit in ${ref}'s last ${BASE_DEPTH} changes more than ${BACKLOG_PREFIX}`);
}

/**
 * The base check and ship use (RISA-1453): RISA_SHIP_AT's commit when set (a full or
 * short sha; loops/landing/ship.ts sets it to the check phase's tip=), so a push to main
 * between the two moves neither; else releaseBase. RISA_SHIP_AT must name a commit in
 * REF's first parents that changes more than the backlog's files.
 */
export function shipBase(ref = `origin/${TRUNK}`, cwd = process.cwd(), env = process.env) {
  const at = env.RISA_SHIP_AT?.trim();
  if (!at) return releaseBase(ref, cwd);
  if (!/^[0-9a-f]{4,40}$/i.test(at)) return refuse(`RISA_SHIP_AT=${at} isn't a sha`);
  const r = git(["rev-parse", "--verify", "-q", `${at}^{commit}`], cwd);
  if (!r.ok) return refuse(`RISA_SHIP_AT=${at} names no commit here`);
  if (!firstParents(ref, cwd).includes(r.out))
    return refuse(`RISA_SHIP_AT=${at} isn't in ${ref}'s last ${BASE_DEPTH} first-parent commits`);
  if (backlogOnlyAt(r.out, cwd))
    return refuse(`RISA_SHIP_AT=${at} changes only ${BACKLOG_PREFIX}: it can't be a release base`);
  return r.out;
}

/** What requireCi reaches GitHub and the tier data through (the test fakes it). */
const CI_DEPS = {
  io: realIo,
  listRuns,
  requestRun,
  /** The project's tiers, lowest first. */
  tiers: (): readonly string[] => ciTiers().TIERS,
};

/** The ci/ ref's branch and tier VERSION's runs on request use: release-v<VERSION>, the highest tier. */
const releaseRef = (version: string, deps: typeof CI_DEPS) => ({
  branch: `release-v${version}`,
  tier: deps.tiers().at(-1) as string,
});

/**
 * Requests CI on SHA at ci/<tier>/release-v<VERSION> (releaseRef) and waits for its
 * verdict: requestRun's exit code and the run's link (its verdict's run, else the last
 * one requestRun logged).
 */
async function runOnReleaseRef(sha: string, version: string, deps: typeof CI_DEPS) {
  let link: string | undefined;
  const real = deps.io();
  const io = {
    ...real,
    log: (line: string) => {
      if (/^https?:\/\//.test(line)) link = line;
      real.log(line);
    },
  };
  const code = await deps.requestRun(
    {
      ...releaseRef(version, deps),
      sha,
      waitMin: DEFAULT_WAIT_MIN,
      onVerdict: (_v: any, run: any) => {
        link = run?.url ?? link;
      },
    },
    io,
  );
  return { code, link };
}

/**
 * Refuses unless CI passed on SHA. A cancelled newest run is requested again on
 * ci/<tier>/release-v<VERSION> at the tier data's highest tier (a ref no push to main
 * cancels, RISA-1158), waiting for its verdict:
 * green passes, anything else refuses with the run's link.
 */
export async function requireCi(sha: string, version: string, deps: typeof CI_DEPS = CI_DEPS) {
  const v = ciVerdict(commitRuns(deps.io(), sha, deps.listRuns), sha);
  if (v.ok) return;
  if (!(v as CiFail).cancelled) refuse((v as CiFail).why);
  const { branch, tier } = releaseRef(version, deps);
  say(`CI's newest run on ${sha.slice(0, 8)} was cancelled: running it again as ${branch} (tier ${tier})`);
  const { code, link } = await runOnReleaseRef(sha, version, deps);
  if (code !== EXIT.green)
    refuse(`CI's run again on ${sha.slice(0, 8)} didn't pass (exit ${code})${link ? `: ${link}` : ""}`);
}

/**
 * Refuses unless CI passed on the release commit SHA (RISA-1165): one already green
 * passes; else it is requested on releaseRef's ci/ ref, as requireCi's run again is, and
 * anything but green refuses, so nothing is tagged.
 */
export async function requireReleaseCi(sha: string, version: string, deps: typeof CI_DEPS = CI_DEPS) {
  const short = sha.slice(0, 8);
  if (ciVerdict(commitRuns(deps.io(), sha, deps.listRuns), sha).ok) {
    say(`CI already passed on the release commit ${short}`);
    return;
  }
  const { branch, tier } = releaseRef(version, deps);
  say(`running CI on the release commit ${short} as ${branch} (tier ${tier})`);
  const { code, link } = await runOnReleaseRef(sha, version, deps);
  if (code !== EXIT.green)
    refuse(
      `CI didn't pass on the release commit ${short} (exit ${code})${link ? `: ${link}` : ""}: nothing is tagged`,
    );
}

/**
 * Why a pushed release commit SHA failed CI (RISA-2565): its runs all done and the
 * newest neither green nor cancelled, as requireCi reads them; null when green, not yet
 * run, still running, cancelled (requireReleaseCi runs it again) or unreadable.
 */
function redRelease(sha: string, branch: string, deps: typeof CI_DEPS) {
  const runs = commitRuns(deps.io(), sha, deps.listRuns);
  if (!runs?.length || runs.some((r) => r.status !== "completed")) return null;
  const v = ciVerdict(runs, sha);
  return v.ok || (v as CiFail).cancelled ? null : `${branch}'s release commit failed: ${(v as CiFail).why}`;
}

/** Refuses a version that isn't above origin's highest tag (TAGS without its own). */
const requireAbove = (version: string, tags: Map<string, string>) => {
  const highest = highestTag([...tags.keys()].filter((t) => t !== `v${version}`));
  if (highest && compareVersions(version, highest) <= 0)
    refuse(`${version} isn't above ${highest}, the highest tag on origin`);
};

/** The check verb. */
export async function check(version: string) {
  fetchTrunk();
  const tags = originTags();
  if (tags.has(`v${version}`))
    refuse(`v${version} is already tagged on origin (${tags.get(`v${version}`)?.slice(0, 8)})`);
  requireAbove(version, tags);
  const base = shipBase();
  const gap = requireChangelog(base, tags);
  if (gap) say(`changelog=will draft: ${gap.noted} feat/fix commits since ${gap.since}`);
  await requireCi(base, version);
  say(`tip=${base}`);
}

/** package.json's text with its version set to VERSION, no other byte changed. */
export function bumpPackage(text: string, version: string) {
  const re = /("version"\s*:\s*")([^"]*)(")/;
  if (!re.test(text)) refuse("package.json has no version");
  const next = text.replace(re, `$1${version}$3`);
  if (JSON.parse(next).version !== version) refuse("package.json's first \"version\" isn't its own");
  return next;
}

/** The module whose `FIRST_<NAME>_RELEASE` constants the release commit stamps. */
export const STAMPED = "loops/store/db-cutover.ts";

/**
 * TEXT with every line `export const FIRST_<NAME>_RELEASE = "unreleased";` holding VERSION
 * in place of `unreleased`, no other byte changed; text with none comes back as it is.
 */
export function stampFirstReleases(text: string, version: string) {
  return text.replace(/^(export const FIRST_[A-Z0-9_]+_RELEASE = ")unreleased(";)$/gm, `$1${version}$2`);
}

/**
 * Each `FIRST_<NAME>_RELEASE` constant in TEXT holding a version above VERSION, as
 * `FIRST_<NAME>_RELEASE = "<its version>"` (RISA-1475): a hand-set first release past the
 * one shipping would make its cutover refuse every project pinning this release. One at or
 * below VERSION, or still `unreleased`, passes.
 */
export function firstReleasesAbove(text: string, version: string) {
  return [...text.matchAll(/^export const (FIRST_[A-Z0-9_]+_RELEASE) = "([^"]*)";$/gm)]
    .filter(([, , v]) => versionParts(v) && compareVersions(v, version) > 0)
    .map(([, name, v]) => `${name} = "${v}"`);
}

/** Refuses when TEXT sets a first release above VERSION (firstReleasesAbove). */
export function requireFirstReleases(text: string, version: string) {
  const above = firstReleasesAbove(text, version);
  if (above.length)
    refuse(
      `${STAMPED} sets ${above.join(", ")}, above ${version}, the version shipping: set it to the release that ships it`,
    );
}

/** CHANGELOG.md's text with `## Unreleased` become `## v<version>` under a new empty one. */
export function bumpChangelog(text: string, version: string) {
  const re = /^## Unreleased[ \t]*$/m;
  if (!re.test(text)) refuse("CHANGELOG.md has no `## Unreleased` heading");
  return text.replace(re, `## Unreleased\n\n## v${version}`);
}

/** The Conventional Commit subjects a release's notes must cover: feat and fix, `!` included. */
const NOTED = /^(feat|fix)(\([^)]*\))?!?:/;
/** How many unnoted subjects a changelog refusal names. */
const NAMED = 3;

/**
 * Why CHANGELOG.md's TEXT can't ship over SUBJECTS (the commit subjects since the last
 * tag, newest first), or null (RISA-1228): its `## Unreleased` section holds no list
 * line though a feat or fix commit is among them. Merges and `chore(release)` aren't
 * feat or fix; the section's wording is the human's, so any list line passes.
 */
export function changelogGap(text: string, subjects: string[], since = "the last tag") {
  const noted = subjects.filter((s) => NOTED.test(s));
  if (!noted.length) return null;
  const at = text.search(/^## Unreleased[ \t]*$/m);
  if (at < 0) return "CHANGELOG.md has no `## Unreleased` heading";
  const rest = text.slice(at).split("\n").slice(1);
  const end = rest.findIndex((l) => /^## /.test(l));
  const section = end < 0 ? rest : rest.slice(0, end);
  if (section.some((l) => /^\s*(?:[-*+]|\d+\.)\s+\S/.test(l))) return null;
  const named = noted
    .slice(0, NAMED)
    .map((s) => `"${s}"`)
    .join(", ");
  const more = noted.length > NAMED ? `, and ${noted.length - NAMED} more` : "";
  return (
    `CHANGELOG.md's ## Unreleased is empty, but ${noted.length} feat/fix commit${noted.length === 1 ? "" : "s"} ` +
    `came since ${since}: ${named}${more}: fill ## Unreleased first (loops/docs/ship.md)`
  );
}

/** The heading a release's act-on changes go under, first in its section. */
export const ACT_ON = "### Changes a project may need to act on";
/** The heading its other changes go under. */
export const OTHER = "### Other changes";
/** A Markdown list line. */
const LIST_LINE = /^\s*(?:[-*+]|\d+\.)\s+\S/;

/**
 * The prompt asking for a release's changelog draft from COMMITS (`{ subject, body }`,
 * from `git log --no-merges <prev>..<base>`, newest first) since SINCE (the last tag):
 * list lines only, the act-on subsection first (the `!`, `BREAKING CHANGE:` and config-
 * or command-changing commits), then the others, each from its commit's own text. Pure.
 */
export function draftPrompt(commits: { subject: string; body?: string }[], since: string) {
  const listed = commits
    .map((c, i) => {
      const body = (c.body ?? "").trim();
      return `--- commit ${i + 1}\n${c.subject.trim()}${body ? `\n\n${body}` : ""}`;
    })
    .join("\n\n");
  return [
    `Write the changelog entries for the next release of this tool from the ${commits.length} commit${commits.length === 1 ? "" : "s"} since ${since}, given below newest first (subject, then body).`,
    "",
    "Reply with the entries alone, in Markdown, nothing before or after them:",
    `- first \`${ACT_ON}\`: the changes a project using the tool may need to act on: every breaking commit (a \`!\` before the subject's colon, or \`BREAKING CHANGE:\` in its body) and every commit changing a config key, a command, its flags or its output; each line says what a project does (a config key, a command, or "A project does nothing");`,
    `- then \`${OTHER}\`: the rest worth a reader's notice;`,
    "- leave out a subsection with no line, and commits with nothing for a reader (`chore`, `test`, `ci`, `style`, `docs(release)`);",
    '- one list line per change: `- **A short title:** what changed, then the ids in the subjects in parentheses, e.g. "(RISA-12)"`; commits on one change share a line;',
    "- take each line from its commit's subject and body only: never invent work, a reason or an effect the commit doesn't state;",
    "- no `#` or `##` heading, no preamble, no closing remark.",
    "",
    listed,
    "",
  ].join("\n");
}

/**
 * CHANGELOG.md's TEXT with DRAFT (a draftPrompt reply) under its empty `## Unreleased`,
 * every other byte kept. Of the draft it keeps only list lines, `### ` headings and blank
 * lines (dropping a preamble or any other line). Refuses a missing or filled
 * _Unreleased_, and a draft with no list line or with a `## ` heading. Pure.
 */
export function placeDraft(text: string, draft: string) {
  const lines = draft.replace(/\r\n?/g, "\n").split("\n");
  if (lines.some((l) => /^##(?!#)/.test(l))) refuse("the changelog draft has a `## ` heading");
  const kept = lines.filter((l) => LIST_LINE.test(l) || /^### \S/.test(l) || !l.trim());
  if (!kept.some((l) => LIST_LINE.test(l))) refuse("the changelog draft has no list line");
  const body = kept
    .map((l) => l.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const head = /^## Unreleased[ \t]*$/m.exec(text);
  if (!head) refuse("CHANGELOG.md has no `## Unreleased` heading");
  const at = (head as RegExpExecArray).index + (head as RegExpExecArray)[0].length;
  const next = text.slice(at).search(/^## /m);
  const end = next < 0 ? text.length : at + next;
  if (text.slice(at, end).trim()) refuse("CHANGELOG.md's ## Unreleased is not empty: it is kept as written");
  return next < 0
    ? `${text.slice(0, at)}\n\n${body}\n`
    : `${text.slice(0, at)}\n\n${body}\n\n${text.slice(end)}`;
}

/**
 * CHANGELOG.md at the release base BASE against its feat/fix commits since origin's highest
 * tag: the gap (changelogGap's reason, or null), whether `## Unreleased` is there at all,
 * the noted count, the tag and the range (`<tag sha>..<base>`, or BASE alone).
 */
const changelogAt = (base: string, tags: Map<string, string>, cwd = process.cwd()) => {
  const highest = highestTag(tags.keys());
  const from = highest ? tags.get(highest) : undefined;
  if (highest && from && !git(["cat-file", "-e", `${from}^{commit}`], cwd).ok)
    must(["fetch", "-q", "origin", `refs/tags/${highest}`], `fetching ${highest}`, cwd);
  const range = from ? `${from}..${base}` : base;
  const subjects = must(["log", "--no-merges", "--format=%s", range], `reading ${range}`, cwd)
    .split("\n")
    .filter(Boolean);
  const text = must(["show", `${base}:CHANGELOG.md`], "reading CHANGELOG.md at the release base", cwd);
  const since = highest ?? "the first commit";
  return {
    gap: changelogGap(text, subjects, since),
    heading: /^## Unreleased[ \t]*$/m.test(text),
    noted: subjects.filter((s: string) => NOTED.test(s)).length,
    since,
    range,
  };
};

/**
 * Refuses a release base whose CHANGELOG.md has no `## Unreleased` heading (with feat/fix
 * commits to note); the gap (an empty section the ship drafts, RISA-1800) or null.
 */
const requireChangelog = (base: string, tags: Map<string, string>, cwd = process.cwd()) => {
  const at = changelogAt(base, tags, cwd);
  if (at.gap && !at.heading) refuse(at.gap);
  return at.gap ? at : null;
};

/** The commits in RANGE (no merges), newest first, as draftPrompt takes them. */
const commitsIn = (range: string, cwd: string) =>
  must(["log", "--no-merges", "--format=%s%x00%b%x1e", range], `reading ${range}`, cwd)
    .split("\x1e")
    .map((c: string) => c.replace(/^\n+/, ""))
    .filter((c: string) => c.trim())
    .map((c: string) => {
      const [subject, body = ""] = c.split("\0");
      return { subject, body };
    });

/**
 * The default draft (RISA-1800): refuses while the account a new session in MAIN opens on
 * is usage-limited (writerDrain), else one Sonnet print run on PROMPT; its reply.
 */
function claudeDraft(prompt: string, { main }: { main: string }) {
  const d = writerDrain(main, process.env, Date.now());
  if (!probeAllowed(d as any)) {
    const at = d.resetsAt ? new Date(d.resetsAt).toISOString() : "the limit resets";
    refuse(`usage-limited: rerun after ${at} (${d.why})`);
  }
  return runClaude(prompt, { main, model: "sonnet" });
}

/** The Markdown checks a drafted CHANGELOG.md passes, each script from the worktree's own loops/. */
const MD_SCRIPTS = ["loops/docs-budget.mjs", "loops/checks/docs-headings.ts"];

/**
 * The default mdChecks (RISA-1800): Prettier (the shipping checkout's, prettierFormat) on
 * CHANGELOG.md alone in DIR, `--write` up to MAX_WRITE_PASSES passes until `--check`
 * passes, then DIR's own docs-budget.mjs and loops/checks/docs-headings.ts (a script DIR lacks is
 * skipped with a line). Throws an Error naming the first failure.
 */
export function changelogChecks(dir: string) {
  const files = ["CHANGELOG.md"];
  let settled = false;
  for (let pass = 1; pass <= MAX_WRITE_PASSES && !settled; pass++) {
    if (prettierFormat("--write", files, dir, true) !== 0)
      throw new Error("prettier --write failed on CHANGELOG.md");
    settled = prettierFormat("--check", files, dir, true) === 0;
  }
  if (!settled) throw new Error("prettier --check still fails on CHANGELOG.md");
  for (const script of MD_SCRIPTS) {
    if (!existsSync(join(dir, script))) {
      say(`changelog=check skipped: ${script}`);
      continue;
    }
    const r = spawnSync(process.execPath, [script], { cwd: dir, encoding: "utf8" });
    if (r.status !== 0) {
      const why = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n").slice(-5).join("\n");
      throw new Error(`${script} failed${why ? `:\n${why}` : ""}`);
    }
  }
}

/** The ship's refusal for a draft it can't commit: WHY, the draft if any, and the way out. */
const draftRefusal = (why: string, draft: string | null) =>
  new Refusal(
    `the changelog draft failed: ${why}` +
      (draft ? `\nthe draft:\n${draft.trim()}\n` : "\n") +
      "fill ## Unreleased by hand (loops/docs/ship.md) and run the ship again: nothing was pushed",
  );

/**
 * Drafts DIR's empty `## Unreleased` from the commits in GAP's range (RISA-1800), formats
 * and checks it, and commits it `docs(release): changelog for v<version>`. Refuses
 * (draftRefusal) on any failure. DEPS' draft and mdChecks are read with no fallback.
 */
async function draftChangelog(
  dir: string,
  version: string,
  gap: { range: string; since: string },
  deps: any,
  main: string,
) {
  const { draft, mdChecks } = deps;
  if (typeof draft !== "function" || typeof mdChecks !== "function")
    throw new Error("ship: deps without draft and mdChecks reached the changelog draft (fail closed)");
  const prompt = draftPrompt(commitsIn(gap.range, dir), gap.since);
  let text: string | null = null;
  try {
    text = String(await draft(prompt, { main }));
    const log = join(dir, "CHANGELOG.md");
    writeFileSync(log, placeDraft(readFileSync(log, "utf8"), text));
    await mdChecks(dir);
  } catch (e) {
    throw draftRefusal(e instanceof Error ? e.message : String(e), text);
  }
  must(["add", "CHANGELOG.md"], "staging the changelog draft", dir);
  must(
    ["commit", "-q", "-m", `docs(release): changelog for v${version}`],
    "committing the changelog draft",
    dir,
  );
  const lines = must(["diff", "--numstat", "HEAD~1", "HEAD", "--", "CHANGELOG.md"], "reading the draft", dir);
  say(`changelog=drafted (${Number(lines.split(/\s/)[0]) || 0} lines)`);
}

const subjectOf = (version: string) => `chore(release): v${version}`;

/** The package.json version at a commit, or null. */
const versionAt = (sha: string, cwd = process.cwd()) => {
  const r = git(["show", `${sha}:package.json`], cwd);
  try {
    return r.ok ? String(JSON.parse(r.out).version) : null;
  } catch {
    return null;
  }
};

/** Whether SHA is VERSION's release commit: its subject, and package.json at the version. */
const isRelease = (sha: string, version: string, cwd = process.cwd()) =>
  git(["log", "-1", "--format=%s", sha], cwd).out === subjectOf(version) && versionAt(sha, cwd) === version;

/** The branch VERSION is released from (RISA-1165). */
export const releaseBranch = (version: string) => `release/v${version}`;

/** The refusal of a merge-back that didn't land: the tag stands; the one command that finishes it. */
const unmerged = (version: string, why: string) =>
  `v${version} is tagged, but ${releaseBranch(version)} didn't merge back into ${TRUNK} (${why}): ` +
  `finish it on an up-to-date ${TRUNK} with git pull --no-ff origin ${releaseBranch(version)} && git push origin ${TRUNK}`;

const CHANGELOG_FILE = "CHANGELOG.md";

/**
 * Merges COMMIT (a release) into the trunk checked out in DIR with MESSAGE (--no-ff). Clean
 * or conflicted, while HEAD's CHANGELOG.md outside `## Unreleased` still equals the merge
 * base's, the sync tool's mid-merge rebuild runs (applyInMerge: the release's sections
 * win, the trunk's newer lines stay Unreleased, RISA-2182); with HEAD's file changed there
 * since the cut, git's result stands. No unmerged file left, it commits; else, or when the
 * rebuild or the commit fails, it aborts the merge and returns the files (or the error).
 * A merge with nothing to merge is as today.
 */
export function mergeIntoTrunk(
  dir: string,
  commit: string,
  message: string,
): { ok: true } | { ok: false; files: string[]; err: string } {
  const merged = git(["merge", "-q", "--no-ff", "--no-commit", commit], dir);
  const mid = git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], dir).ok;
  if (!mid) return merged.ok ? { ok: true } : { ok: false, files: [], err: merged.err };
  const abort = (err: string) => {
    const files = git(["diff", "--name-only", "--diff-filter=U"], dir).out.split("\n").filter(Boolean);
    git(["merge", "--abort"], dir);
    return { ok: false, files, err } as const;
  };
  try {
    const base = git(["merge-base", "HEAD", "MERGE_HEAD"], dir);
    const ours = splitChangelog(git(["show", `HEAD:${CHANGELOG_FILE}`], dir).out);
    const cut = base.ok ? splitChangelog(git(["show", `${base.out}:${CHANGELOG_FILE}`], dir).out) : null;
    if (ours && cut && ours.head === cut.head && ours.rest === cut.rest) {
      const path = join(dir, CHANGELOG_FILE);
      const left = existsSync(path) ? readFileSync(path, "utf8") : "";
      if (applyInMerge(dir, CHANGELOG_FILE) && readFileSync(path, "utf8") !== left)
        say(
          `${CHANGELOG_FILE}: rebuilt the merge-back's changelog (the release's sections, ${TRUNK}'s newer lines under Unreleased)`,
        );
    }
  } catch (e) {
    return abort(e instanceof Error ? e.message : String(e));
  }
  if (git(["diff", "--name-only", "--diff-filter=U"], dir).out) return abort(merged.err);
  const done = git(["commit", "-q", "--no-edit", "-m", message], dir);
  if (!done.ok) return abort(done.err || "the merge commit failed");
  return { ok: true };
}

/**
 * Merges the release commit COMMIT back into origin's trunk from the worktree DIR
 * (--no-ff, pushed without force); nothing when the trunk has it already. A conflict
 * or a refused push refuses with unmerged's line.
 */
function mergeBack(commit: string, version: string, dir: string) {
  const branch = releaseBranch(version);
  fetchTrunk(dir);
  const trunk = must(["rev-parse", `origin/${TRUNK}`], `reading origin/${TRUNK}`, dir);
  if (git(["merge-base", "--is-ancestor", commit, trunk], dir).ok) {
    say(`${TRUNK} has ${branch} already`);
    return;
  }
  must(["checkout", "-q", "--detach", trunk], `checking out origin/${TRUNK}`, dir);
  const merged = mergeIntoTrunk(dir, commit, `chore(release): merge ${branch} into ${TRUNK}`);
  if (!merged.ok)
    refuse(
      unmerged(
        version,
        (merged as MergeFail).files.length
          ? `a conflict in ${(merged as MergeFail).files.join(", ")}`
          : (merged as MergeFail).err || "the merge failed",
      ),
    );
  const pushed = git(["push", "-q", "origin", `HEAD:refs/heads/${TRUNK}`], dir);
  if (!pushed.ok) refuse(unmerged(version, `origin refused the push: ${pushed.err || "no reason given"}`));
  say(`merge=${must(["rev-parse", "HEAD"], "reading the merge", dir)}`);
}

/** The migrate steps' line with no hub URL here. */
const NO_HUB_LINE =
  "migrate: no hub URL on this machine (RISA_HUB_URL or the machine config's hub.url): skipped; run risa db migrate where there is one before machines take the release";

/** The branch a merge-back made by hand goes on (landing-queue): cut from origin's trunk. */
export const handBranch = (version: string) => `merge-back/v${version}`;

/** The run-again line of a merge-back that didn't land with the queue live: no line that pushes. */
const unmergedQueued = (version: string, why: string) =>
  `v${version} is tagged, but ${releaseBranch(version)} didn't merge back into ${TRUNK} (${why}): run risa ship ${version} again`;

/** The queue-live conflict line: the merge by hand on handBranch, never on the local trunk. */
const conflicted = (version: string, why: string) =>
  `v${version} is tagged, but ${releaseBranch(version)} didn't merge back into ${TRUNK} (${why}): ` +
  `make the merge by hand on its own branch, never on the local ${TRUNK}: ` +
  `git switch -c ${handBranch(version)} origin/${TRUNK}, then git merge --no-ff v${version} ` +
  `(resolve and commit, then switch off the branch), and run risa ship ${version} again`;

/** The conflicted files in DIR, the merge aborted: the why of a refusal. */
const abortMerge = (dir: string, merged: { err: string }) => {
  const files = git(["diff", "--name-only", "--diff-filter=U"], dir).out.split("\n").filter(Boolean);
  git(["merge", "--abort"], dir);
  return files.length ? `a conflict in ${files.join(", ")}` : merged.err || "the merge failed";
};

/**
 * The queue a ship's merge-back takes (landing-queue): live where the landing fence is
 * (the main checkout CWD's own config, never RISA_CONFIG's), or RISA_LAND_QUEUE_FILE set.
 * OVER (the tests) replaces any field.
 */
export function shipQueue(cwd: string, over: { log?: (line: string) => void; [k: string]: unknown } = {}) {
  const env = over.env ?? process.env;
  let config: Record<string, any> | null = null;
  try {
    const path = configIn(cwd);
    config = path ? loadConfig({ path, env }).config : null;
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
  }
  return {
    env,
    live: config ? queueLive({ config, env }) : Boolean(env.RISA_LAND_QUEUE_FILE),
    project: config ? storeNameOf(config) : basename(cwd),
    machine: thisMachine(env),
    call: defaultCall(env),
    cwd,
    ...over,
  };
}

/**
 * Before a queued merge-back (landing-queue): the hub migrated, in this process, from the
 * release worktree DIR's db/migrations (its own `bin/risa db migrate` has no node_modules
 * there), with the pins risa db migrate reads. No hub URL: migrateHub's skip line. A hub
 * still below the queue's migration after it (down, a failed file, a refused contract)
 * stops the ship, the tag kept, saying to run it again.
 */
export async function migrateForQueue(
  dir: string,
  version: string,
  q: ReturnType<typeof shipQueue>,
  out = say,
) {
  let url: string | null = null;
  try {
    url = hubUrlOf(loadMachineConfig({ env: q.env }), q.env);
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    refuse(`the machine config doesn't load: ${e.problems.join("; ")}`);
  }
  if (!url) return void out(NO_HUB_LINE);
  const shown = maskUrl(url);
  const folder = join(dir, "db", "migrations");
  const needed =
    migrationFiles(folder).find((f: { n: number; name: string }) => f.name === "landing-queue")?.n ?? 0;
  const stop = (why: string) =>
    refuse(
      `v${version} is tagged, but the hub at ${shown} could not be migrated to the landing queue's schema ${needed} (${maskUrl(why)}): run risa ship ${version} again once it answers`,
    );
  let db: Awaited<ReturnType<typeof connect>> | null = null;
  try {
    const pins = storePins(q.cwd, q.env, { log: () => {} });
    db = await connect(url);
    const { applied, refused } = await migrate(db, { dir: folder, pins });
    for (const a of applied) out(`migrate: applied ${String(a.n).padStart(3, "0")}-${a.name}`);
    if (refused) out(`migrate: ${refused.n}-${refused.name} waits for ${refused.below.join(", ")}`);
    const schema = await schemaOf(db);
    if (schema < needed) stop(`its schema is ${schema}`);
    out(`migrate: the hub at ${shown} is at schema ${schema} (the landing queue needs ${needed})`);
  } catch (e) {
    if (e instanceof Refusal) throw e;
    stop(e instanceof Error ? e.message : String(e));
  } finally {
    await db?.end().catch(() => {});
  }
}

/** How often a merge-back redoes its fetch and merge after losing the head before its push. */
const REJOINS = 5;

const HOLD_CLI = fileURLToPath(new URL("../loops/landing/land-queue-cli.ts", import.meta.url));

/**
 * The hold child for entry ID (landing-queue-2): landing/land-queue-cli.ts hold renewing it for as
 * long as this process lives, in a process of its own since the merge-back's git calls are
 * synchronous and would starve an in-process timer.
 */
function startHold(id: number, q: ReturnType<typeof shipQueue>) {
  const child = spawn(
    process.execPath,
    [HOLD_CLI, "hold", "--id", String(id), "--pid", String(process.pid), "--project", q.project],
    { env: q.env, stdio: ["ignore", "ignore", "inherit"] },
  );
  child.on("error", () => {});
  return child;
}

const sleepMs = (ms: number) =>
  new Promise((r) => (setTimeout(r, ms) as unknown as { unref(): void }).unref());

/** Whether CHILD has not ended (as far as this process has heard). */
const running = (child: ChildProcess | null) =>
  Boolean(child && child.pid && child.exitCode === null && child.signalCode === null);

/** Stop the hold child CHILD and wait for its end. */
async function stopHold(child: ChildProcess | null) {
  if (!running(child)) return;
  const c = child as ChildProcess;
  const ended = new Promise((r) => c.once("exit", r));
  c.kill("SIGTERM");
  const late = await Promise.race([ended.then(() => false), sleepMs(5_000).then(() => true)]);
  if (late) {
    c.kill("SIGKILL");
    await ended;
  }
}

/** One turn of the event loop: a child's exit the synchronous git calls held back is heard. */
const turn = () => new Promise((r) => (globalThis as any).setImmediate(r));

/**
 * The merge-back with the queue live (landing-queue): the hub migrated, then fetch,
 * merge and push between enter (kind ship) and leave, commit before the push. From enter
 * to leave a hold child keeps the entry (startHold), whatever the git calls take
 * (landing-queue-2). Before the push one place: passed (waiting) it waits for the head
 * again, dropped (gone) it joins again with a new hold, and either way it fetches and
 * merges again; it never pushes without its hold running. A hand merge on handBranch is
 * used in place of its own: origin's trunk merged in when it moved since, its tip pushed,
 * the branch deleted. Its own merge is mergeIntoTrunk's (the CHANGELOG rebuilt, RISA-2182);
 * the hand branch's merge of the trunk is git's. Every refusal says to run the ship again; none prints a push. The
 * local trunk never moves.
 */
async function queuedMergeBack(
  commit: string,
  version: string,
  dir: string,
  q: ReturnType<typeof shipQueue>,
) {
  await migrateForQueue(dir, version, q);
  const branch = releaseBranch(version);
  const hand = handBranch(version);
  const base = { project: q.project, env: q.env, call: q.call, live: true };
  const down = (e: unknown) =>
    refuse(
      `v${version} is tagged, but the landing queue could not be taken (${maskUrl(
        e instanceof Error ? e.message : String(e),
      )}): run risa ship ${version} again once the hub answers`,
    );
  let id: number | null = null;
  let holder: ChildProcess | null = null;
  /** Wait to be the head; a new entry (or a hold that ended) gets a new hold child. */
  const enterHeld = async () => {
    let got: number | null;
    try {
      ({ id: got } = await enter({
        ...base,
        branch,
        kind: "ship",
        machine: q.machine,
        log: q.log,
      }));
    } catch (e) {
      if (e instanceof QueueDown) down(e);
      if (e instanceof QueueRefused) refuse(unmergedQueued(version, e.message));
      throw e;
    }
    await turn();
    if (got !== id || !running(holder)) {
      await stopHold(holder);
      id = got;
      holder = startHold(id as number, q);
    }
  };
  /** Whether the entry is still the head with its hold running: else it waits or joins again. */
  const stillHead = async () => {
    let where;
    try {
      where = await place({ ...base, id: id as number });
    } catch (e) {
      if (e instanceof QueueDown) down(e);
      throw e;
    }
    await turn();
    if (where === "head" && running(holder)) return true;
    say(
      where === "gone"
        ? `${branch}'s entry left the landing queue before its push: joining again`
        : where === "waiting"
          ? `${branch} is no longer the head of the landing queue: waiting for the head again`
          : `${branch}'s hold on the landing queue ended: holding it again`,
    );
    return false;
  };
  try {
    for (let tries = 0; ; tries++) {
      if (tries >= REJOINS)
        refuse(unmergedQueued(version, `the landing queue's head was lost ${REJOINS} times before the push`));
      await enterHeld();
      fetchTrunk(dir);
      const trunk = must(["rev-parse", `origin/${TRUNK}`], `reading origin/${TRUNK}`, dir);
      if (git(["merge-base", "--is-ancestor", commit, trunk], dir).ok) {
        say(`${TRUNK} has ${branch} already`);
        return;
      }
      const tip = git(["rev-parse", "--verify", "-q", `refs/heads/${hand}^{commit}`], dir);
      if (tip.ok) {
        if (!git(["merge-base", "--is-ancestor", commit, tip.out], dir).ok)
          refuse(conflicted(version, `${hand} doesn't hold v${version}'s release commit`));
        must(["checkout", "-q", "--detach", tip.out], `checking out ${hand}`, dir);
        if (!git(["merge-base", "--is-ancestor", trunk, tip.out], dir).ok) {
          const merged = git(
            ["merge", "-q", "--no-ff", "-m", `chore(release): merge ${TRUNK} into ${hand}`, trunk],
            dir,
          );
          if (!merged.ok) refuse(conflicted(version, abortMerge(dir, merged)));
        }
      } else {
        must(["checkout", "-q", "--detach", trunk], `checking out origin/${TRUNK}`, dir);
        const merged = mergeIntoTrunk(dir, commit, `chore(release): merge ${branch} into ${TRUNK}`);
        if (!merged.ok)
          refuse(
            conflicted(
              version,
              (merged as MergeFail).files.length
                ? `a conflict in ${(merged as MergeFail).files.join(", ")}`
                : (merged as MergeFail).err || "the merge failed",
            ),
          );
      }
      if (!(await stillHead())) continue;
      let held;
      try {
        held = await queueCommit({ ...base, id: id! });
      } catch (e) {
        if (e instanceof QueueDown) down(e);
        throw e;
      }
      if (!held.ok) {
        say(`${branch} lost the landing queue's lock (${held.refused}): joining again`);
        continue;
      }
      const pushed = git(["push", "-q", "origin", `HEAD:refs/heads/${TRUNK}`], dir);
      if (!pushed.ok)
        refuse(unmergedQueued(version, `origin refused the push: ${pushed.err || "no reason given"}`));
      say(`merge=${must(["rev-parse", "HEAD"], "reading the merge", dir)}`);
      if (tip.ok) {
        const gone = git(["branch", "-D", hand], dir);
        say(gone.ok ? `deleted ${hand}` : `${hand} is merged; delete it once you are off it (${gone.err})`);
      }
      return;
    }
  } finally {
    await stopHold(holder);
    if (id != null) await leave({ ...base, id }).catch(() => {});
  }
}

/** The merge-back, through the landing queue where it is live; else mergeBack as ever. */
async function landBack(commit: string, version: string, dir: string, q: ReturnType<typeof shipQueue>) {
  if (!q.live) return mergeBack(commit, version, dir);
  return queuedMergeBack(commit, version, dir, q);
}

/** Runs FN in a temporary worktree of CWD detached at AT, removed on every exit (a signal too). */
async function inWorktree(cwd: string, at: string, fn: (dir: string) => void | Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "risa-ship-"));
  const cleanup = () => {
    git(["worktree", "remove", "--force", dir], cwd);
    rmSync(dir, { recursive: true, force: true });
    git(["worktree", "prune"], cwd);
  };
  const onSignal = (sig: NodeJS.Signals) => {
    cleanup();
    process.exit(sig === "SIGINT" ? 130 : 143);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    must(["worktree", "add", "-q", "--detach", dir, at], "making the release worktree", cwd);
    await fn(dir);
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    cleanup();
  }
}

/** What ship reaches GitHub, the tier data and the checkout through (the test fakes it). */
const SHIP_DEPS = {
  ...CI_DEPS,
  cwd: () => process.cwd(),
  /** The landing queue's fields shipQueue takes over (the tests). */
  queue: undefined as Record<string, any> | undefined,
  /** The changelog draft's reply to a draftPrompt (RISA-1800). */
  draft: claudeDraft as (prompt: string, o: { main: string }) => string | Promise<string>,
  /** The drafted CHANGELOG.md's format and Markdown checks in the release worktree. */
  mdChecks: changelogChecks as (dir: string) => void | Promise<void>,
};

/** The ship verb. */
export async function ship(version: string, deps: typeof SHIP_DEPS = SHIP_DEPS) {
  const cwd = deps.cwd();
  const tag = `v${version}`;
  const branch = releaseBranch(version);
  fetchTrunk(cwd);
  const tags = originTags(cwd);
  const tagged = tags.get(tag);
  if (tagged) {
    must(["fetch", "-q", "origin", `refs/tags/${tag}`], `fetching ${tag}`, cwd);
    const at = versionAt(tagged, cwd);
    if (at !== version)
      refuse(`${tag} is on origin at ${tagged.slice(0, 8)}, whose package.json says ${at ?? "nothing"}`);
    say(`${tag} is already on origin`);
    say(`tag=${tag}`);
    say(`commit=${tagged}`);
    if (git(["merge-base", "--is-ancestor", tagged, `origin/${TRUNK}`], cwd).ok) return;
    await inWorktree(cwd, tagged, (dir) => landBack(tagged, version, dir, shipQueue(cwd, deps.queue)));
    return;
  }
  requireAbove(version, tags);
  const remote = must(["ls-remote", "origin", `refs/heads/${branch}`], `reading origin's ${branch}`, cwd);
  let pushed = remote.split(/\s/)[0] || null;
  let base = pushed;
  let gap: ReturnType<typeof requireChangelog> = null;
  if (pushed) {
    must(["fetch", "-q", "origin", `refs/heads/${branch}`], `fetching ${branch}`, cwd);
    if (!isRelease(pushed, version, cwd))
      refuse(
        `${branch} is on origin at ${pushed.slice(0, 8)}, which isn't ${tag}'s release commit: ` +
          `delete the branch or ship another version`,
      );
    const failed = redRelease(pushed, branch, deps);
    if (failed) {
      // A plain resume keeps check's tip= as RISA_SHIP_AT: the failed commit's own base.
      // A pin no newer than that base is stale here, so main's real tip decides.
      const behind = (sha: string) => git(["merge-base", "--is-ancestor", sha, `${pushed}^`], cwd).ok;
      base = shipBase(`origin/${TRUNK}`, cwd);
      if (behind(base)) base = releaseBase(`origin/${TRUNK}`, cwd);
      if (behind(base))
        refuse(`${failed}, and ${TRUNK} has nothing new since its base: land a fix in ${TRUNK} first`);
      gap = requireChangelog(base, tags, cwd);
      await requireCi(base, version, deps);
      must(
        [
          "push",
          "-q",
          `--force-with-lease=refs/heads/${branch}:${pushed}`,
          "origin",
          `:refs/heads/${branch}`,
        ],
        `dropping ${branch}`,
        cwd,
      );
      say(
        `${branch}'s release commit ${pushed.slice(0, 8)} failed CI: dropped it; building the release again from ${TRUNK} at ${base.slice(0, 8)}`,
      );
      pushed = null;
    }
  } else {
    base = shipBase(`origin/${TRUNK}`, cwd);
    gap = requireChangelog(base, tags, cwd);
    await requireCi(base, version, deps);
  }
  await inWorktree(cwd, base as string, async (dir) => {
    if (pushed)
      say(`${branch} is already on origin with the release commit ${pushed.slice(0, 8)}: reusing it`);
    else {
      if (gap) await draftChangelog(dir, version, gap, deps, cwd);
      else say("changelog=kept");
      const pkg = join(dir, "package.json");
      const log = join(dir, "CHANGELOG.md");
      writeFileSync(pkg, bumpPackage(readFileSync(pkg, "utf8"), version));
      writeFileSync(log, bumpChangelog(readFileSync(log, "utf8"), version));
      const staged = ["package.json", "CHANGELOG.md"];
      const cut = join(dir, STAMPED);
      if (existsSync(cut)) {
        const was = readFileSync(cut, "utf8");
        const now = stampFirstReleases(was, version);
        requireFirstReleases(now, version);
        if (now !== was) {
          writeFileSync(cut, now);
          staged.push(STAMPED);
        }
      }
      must(["add", ...staged], "staging the release", dir);
      must(["commit", "-q", "-m", subjectOf(version)], "committing the release", dir);
      must(["push", "-q", "origin", `HEAD:refs/heads/${branch}`], `pushing ${branch}`, dir);
    }
    const commit = must(["rev-parse", "HEAD"], "reading the release commit", dir);
    await requireReleaseCi(commit, version, deps);
    const local = git(["rev-parse", "--verify", "-q", `refs/tags/${tag}^{commit}`], dir);
    if (local.ok && local.out !== commit)
      refuse(
        `a local tag ${tag} is at ${local.out.slice(0, 8)}, not the release commit ${commit.slice(0, 8)}`,
      );
    if (!local.ok) must(["tag", "-a", tag, "-m", tag, commit], `making ${tag}`, dir);
    must(["push", "-q", "origin", `refs/tags/${tag}`], `pushing ${tag}`, dir);
    say(`tag=${tag}`);
    say(`commit=${commit}`);
    await landBack(commit, version, dir, shipQueue(cwd, deps.queue));
  });
}

/** Where a version is installed: HOME/.risa/releases/v<version>. */
export const installDir = (version: string, home = process.env.HOME || homedir()) =>
  join(home, ".risa", "releases", `v${version}`);

/** A path with its symlinks resolved, when it exists. */
const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/**
 * An account link note (loops/config/account-links.mjs's rowLine for an `unknown` entry): install
 * prints one per stray entry, and they would push a failed step's cause out of its tail
 * (RISA-1534).
 */
const UNKNOWN_NOTE = /\bunknown {2}.*: not an entry setup knows; left alone$/;

/** A failed step's last lines of output, for its refusal: its notes dropped, unless that leaves none. */
const tail = (r: { stdout?: string | null; stderr?: string | null }) => {
  const lines = `${r.stderr ?? ""}\n${r.stdout ?? ""}`.trim().split("\n").filter(Boolean);
  const causes = lines.filter((l) => !UNKNOWN_NOTE.test(l.trimEnd()));
  return (causes.length ? causes : lines).slice(-5).join(" | ");
};

/**
 * The machine check's exit when its only problems are this machine's account links
 * (loops/config/machine.mjs's ACCOUNT_LINKS_EXIT): a user's account folders, not the release's
 * fault, so a smoke step that ends on it notes each problem and passes (RISA-1521).
 */
const ACCOUNT_LINKS_EXIT = 3;

/**
 * Notes each account link problem in R's stderr (its `accounts: ` lines) not in SEEN,
 * as a smoke step that ended on ACCOUNT_LINKS_EXIT; one line when it named none.
 */
const noteAccountLinks = (tag: string, name: string, r: { stderr?: string | null }, seen: Set<string>) => {
  const lines = `${r.stderr ?? ""}`
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("accounts: "));
  if (!lines.length && !seen.size)
    say(`note: ${tag}'s ${name} found account link problems on this machine (not the release's): passing`);
  for (const l of lines) {
    if (seen.has(l)) continue;
    seen.add(l);
    say(`note: this machine's account links, not the release's: ${l}`);
  }
};

/** How long one smoke step may take. */
const STEP_MS = 120_000;

/**
 * The new release's own install, run on its folder DIR (RISA-1347): its
 * loops/landing/install.mjs, from the shipping repo, so the dependencies it needs (its optional
 * peers, which an older release's worktree lacks) come with it, with --no-link: the
 * relink and the autostart job are notify's (linkLine, autostartLine). A release with no
 * loops/landing/install.mjs has nothing to install. A failed run, or one that leaves an
 * optional peer missing (install only warns of that), refuses naming the step.
 */
function installRelease(version: string, dir: string, seen: Set<string> = new Set()) {
  const script = join(dir, "loops", "landing", "install.mjs");
  if (!existsSync(script)) return;
  const name = "loops/landing/install.mjs install";
  const from = must(["rev-parse", "--show-toplevel"], "finding the shipping repo");
  const r = spawnSync(process.execPath, [script, "install", version, "--from", from, "--no-link"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: STEP_MS,
  });
  const tag = `v${version}`;
  if (r.status === ACCOUNT_LINKS_EXIT) noteAccountLinks(tag, name, r, seen);
  else if (r.status !== 0)
    refuse(
      `${tag}'s ${name} failed (${r.error ? r.error.message : `exit ${r.status ?? r.signal}`}): ${tail(r)}`,
    );
  const missing = optionalPeers(dir)
    .map((p) => p.name)
    .filter(
      (n) => !existsSync(join(dir, "node_modules", n)) && !existsSync(join(dir, "loops", "node_modules", n)),
    );
  if (missing.length) refuse(`${tag}'s ${name} left ${missing.join(", ")} missing: ${tail(r)}`);
}

/** The hub's schema at URL, through this checkout's hub-db.mjs; HubDown when it can't be reached. */
export async function readHubSchema(url: string) {
  const db = await connect(url);
  try {
    return await schemaOf(db);
  } finally {
    await db.end();
  }
}

/**
 * The lowest schema the install at DIR needs: its hub-db.mjs's LOWEST_SCHEMA, read from
 * `loops/store/hub-db.mjs` when that exists, else `loops/hub-db.mjs` (an older release),
 * else 0.
 */
export async function installFloor(dir: string) {
  const stored = join(dir, "loops", "store", "hub-db.mjs");
  const file = existsSync(stored) ? stored : join(dir, "loops", "hub-db.mjs");
  if (!existsSync(file)) return 0;
  return Number((await import(pathToFileURL(file).href)).LOWEST_SCHEMA ?? 0);
}

/**
 * The smoke's migrate step (fleet-state-2, US 7): the hub's schema brought to the release
 * installed at DIR, so machines taking it don't fall into degraded mode. With no hub URL
 * here (machine.mjs hubUrlOf), it says it skipped. Else it runs the install's
 * `bin/risa db migrate`, printing its output, reads the hub's schema and refuses when the
 * hub can't be reached or the schema is below the install's floor; a migrate that fails
 * with the schema at or above it (a refused contract step) is a line and a pass.
 * DIR is the install.
 */
export async function migrateHub(
  dir: string,
  version: string,
  deps: {
    env?: Record<string, string | undefined>;
    machine?: import("../loops/config/machine.mjs").Machine | null;
    run?: (
      cmd: string,
      args: string[],
      opts: { env: Record<string, string | undefined> },
    ) => {
      status: number | null;
      stdout?: string | null;
      stderr?: string | null;
      error?: Error;
      signal?: string | null;
    };
    readSchema?: (url: string) => Promise<number>;
    lowest?: number;
    out?: (l: string) => void;
  } = {},
) {
  const env = deps.env ?? process.env;
  const out = deps.out ?? say;
  const tag = `v${version}`;
  let url: string | null = null;
  try {
    url = hubUrlOf(deps.machine !== undefined ? deps.machine : loadMachineConfig({ env }), env);
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    refuse(`the machine config doesn't load: ${e.problems.join("; ")}`);
  }
  if (!url) {
    out(NO_HUB_LINE);
    return;
  }
  const shown = maskUrl(url);
  const run =
    deps.run ??
    ((cmd, args, opts) =>
      spawnSync(cmd, args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: STEP_MS,
        ...opts,
      }));
  const r = run(join(dir, "bin", "risa"), ["db", "migrate"], { env });
  for (const l of `${r.stdout ?? ""}\n${r.stderr ?? ""}`.split("\n").filter(Boolean)) out(`migrate: ${l}`);
  const lowest = deps.lowest ?? (await installFloor(dir));
  let schema;
  try {
    schema = await (deps.readSchema ?? readHubSchema)(url);
  } catch (e) {
    refuse(
      `the hub at ${shown} can't be reached (${maskUrl(e instanceof Error ? e.message : String(e))}): once it answers, run ${tag}'s risa db migrate, then risa ship ${version}`,
    );
  }
  const exit = r.error ? r.error.message : `exit ${r.status ?? r.signal}`;
  if (schema! < lowest)
    refuse(
      `the hub at ${shown} is at schema ${schema}, below the ${lowest} ${tag} needs${r.status === 0 ? "" : ` (risa db migrate: ${exit})`}: fix it and run ${tag}'s risa db migrate, then risa ship ${version}`,
    );
  if (r.status !== 0)
    out(
      `migrate: ${tag}'s risa db migrate failed (${exit}), but the hub's schema ${schema} meets its ${lowest}: passing`,
    );
  else out(`migrate: the hub at ${shown} is at schema ${schema} (${tag} needs ${lowest})`);
}

/** The smoke verb. */
export async function smoke(version: string) {
  const tag = `v${version}`;
  const dir = installDir(version);
  const tagRef = `refs/tags/${tag}^{commit}`;
  if (!git(["rev-parse", "--verify", "-q", tagRef]).ok)
    must(["fetch", "-q", "origin", `refs/tags/${tag}:refs/tags/${tag}`], `fetching ${tag}`);
  const want = must(["rev-parse", "--verify", "-q", tagRef], `reading ${tag}`);
  if (existsSync(dir)) {
    const top = git(["rev-parse", "--show-toplevel"], dir);
    if (!top.ok || real(top.out) !== real(dir)) refuse(`${dir} is there but isn't a checkout: move it aside`);
    const at = must(["rev-parse", "HEAD"], `reading ${dir}`, dir);
    if (at !== want)
      refuse(`${dir} is at ${at.slice(0, 8)}, not ${tag} (${want.slice(0, 8)}): move it aside`);
    say(`${dir} is already at ${tag}: reusing it`);
  } else {
    mkdirSync(dirname(dir), { recursive: true });
    must(["worktree", "add", "-q", "--detach", dir, tag], `installing ${tag} at ${dir}`);
  }
  const seen: Set<string> = new Set();
  installRelease(version, dir, seen);
  const risa = join(dir, "bin", "risa");
  const steps: [string, string, string[]][] = [
    ["loops/machine.mjs check", process.execPath, [join(dir, "loops", "machine.mjs"), "check"]],
    ["bin/risa --root", risa, ["--root"]],
    ["bin/risa doc planner", risa, ["doc", "planner"]],
    ["bin/risa backlog list", risa, ["backlog", "list"]],
  ];
  for (const [name, cmd, args] of steps) {
    const r = spawnSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: STEP_MS });
    if (name === "loops/machine.mjs check" && r.status === ACCOUNT_LINKS_EXIT)
      noteAccountLinks(tag, name, r, seen);
    else if (r.status !== 0)
      refuse(
        `${tag}'s ${name} failed (${r.error ? r.error.message : `exit ${r.status ?? r.signal}`}): ${tail(r)}`,
      );
    if (name === "bin/risa --root" && real(r.stdout.trim()) !== real(dir))
      refuse(`${tag}'s ${name} printed ${r.stdout.trim() || "nothing"}, not ${dir}`);
  }
  await migrateHub(dir, version);
  say(`install=${dir}`);
  say(`link=ln -sf ${dir}/bin/risa ~/.local/bin/risa`);
}

/** The ship's variables a report filed in another repo must not inherit. */
export const STRIP_ENV = [
  "RISA_ASKS_DIR",
  "RISA_SHIPS_DIR",
  "RISA_SKEPTIC_DIR",
  "RISA_NOTICES_DIR",
  "RISA_CONFIG",
  "RISA_CONFIG_FOUND",
];
/** The asks topic of a release's reports. */
export const NOTIFY_TOPIC = "risa-release";

/** The report a pinned project gets. */
export const releaseReport = (version: string, theirs: string, dir: string) =>
  `Risa v${version} is out; this project pins ${theirs} (risaVersion). To take it: read ` +
  `v${version} in ${dir}/CHANGELOG.md, run risa install ${version}, then set risaVersion to ` +
  `${version} in the project config.`;

/** The message a project on another machine gets (ship can't read its pin). */
export const releaseMessage = (version: string) =>
  `Risa v${version} is out. If this project pins a lower risaVersion, to take it: read ` +
  `v${version} in Risa's CHANGELOG.md, run risa install ${version}, then set risaVersion to ` +
  `${version} in the project config.`;

/** The errors a store read or a send refuses with. */
const sendError = (e: unknown) =>
  e instanceof MessageError ||
  e instanceof StoreError ||
  e instanceof ConfigError ||
  e instanceof MachineConfigError;

/**
 * Messages each project the store knows with no checkout in the machine config (nor
 * this one), through message.mjs's send; pushes each failure's name to FAILED. SKIPPED
 * names the checkouts here whose config doesn't load (gather's peers leave them out):
 * their store projects have a checkout here too, so get no message (RISA-1111).
 */
function notifyElsewhere(version: string, main: string, failed: string[], skipped: string[] = []) {
  let facts;
  try {
    facts = gather(main, process.env);
  } catch (e) {
    if (!sendError(e)) throw e;
    process.stderr.write(`ship notify: the message store can't be read: ${(e as Error).message}\n`);
    failed.push("the message store");
    return;
  }
  const here = new Set([...facts.peers.map((p) => p.name), ...skipped]);
  const away = (facts.storeProjects ?? []).filter((n) => n !== facts.self && !here.has(n)).sort();
  if (!away.length) say("elsewhere=none");
  for (const project of away) {
    try {
      send({ main, project, text: releaseMessage(version) });
      say(`elsewhere=${project}`);
    } catch (e) {
      if (!sendError(e)) throw e;
      process.stderr.write(`ship notify: messaging ${project} failed: ${(e as Error).message}\n`);
      failed.push(project);
    }
  }
}

/**
 * The store name of the repo whose config is at PATH, read without validating it (as
 * peers.mjs's storeNameOf derives it from a valid one); null when the file isn't JSON
 * or gives no name.
 */
export function rawStoreName(path: string | null): string | null {
  if (!path) return null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const name = storeNameOf(raw);
    return typeof name === "string" && name ? name : null;
  } catch {
    return null;
  }
}

/**
 * Notify's link line: the relinked step (landing/link-check.mjs's relink), the reason a newer
 * link is left, or nothing when it runs the install; with NO_LINK, or a link relink
 * leaves for any other reason (a dev checkout's), linkStep's ask, or null.
 */
function linkLine(version: string, dir: string, noLink: boolean) {
  const link = binLink();
  if (!noLink && link) {
    const r = relink(link, dir);
    if (r.relinked) return { line: `step=${r.line}`, relinked: true };
    if (/^left .*: it runs v.* already$/.test(r.line)) return { line: null, relinked: false };
    if (/^left .*: it runs v/.test(r.line)) return { line: `link=${r.line}`, relinked: false };
  }
  const ask = linkStep(version, dir);
  return { line: ask ? `step=${ask}` : null, relinked: false };
}

/**
 * After a relink (RISA-1463): an installed autostart job that runs another release's
 * watchdog (the release's autostart installer's otherRelease, autostartScript) is reinstalled from the
 * install, in the job's own project dir (jobMainOf), as step=autostart job now runs
 * v<version>; a failure is a step line too, never the ship's. No job, or one on this
 * release: null (nothing else installs one).
 */
async function autostartLine(version: string, dir: string): Promise<string | null> {
  const script = autostartScript(join(dir, "loops"));
  if (!script) return null;
  let a: any;
  try {
    a = await import(pathToFileURL(script).href);
  } catch (e) {
    return `step=couldn't check the autostart job: ${(e as Error).message}`;
  }
  const other = a.otherRelease();
  if (!other) return null;
  const was = other.runs ?? other.file;
  let main = null;
  try {
    main = a.jobMainOf(a.where().kind, readFileSync(other.file, "utf8"));
  } catch {
    /* unread: said below */
  }
  if (!main)
    return `step=the autostart job runs another release's watchdog (${was}) and its project dir can't be read: run risa autostart install in it`;
  const r = spawnSync(process.execPath, [script, "install", "--main", main], {
    cwd: existsSync(main) ? main : undefined,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: STEP_MS,
  });
  return r.status === 0
    ? `step=autostart job now runs v${version}`
    : `step=the autostart job still runs another release's watchdog (${was}): reinstalling it failed: ${tail(r)}`;
}

/** The notify verb; NO_LINK (--no-link, or RISA_NO_LINK=1) leaves the `risa` link alone. */
export async function notify(version: string, noLink = process.env.RISA_NO_LINK === "1") {
  const dir = installDir(version);
  const risa = join(dir, "bin", "risa");
  if (!existsSync(risa)) refuse(`no install at ${dir} (the smoke phase makes it)`);
  let machine;
  try {
    machine = loadMachineConfig();
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    refuse(`the machine config doesn't load: ${e.problems.join("; ")}`);
  }
  const self = real(
    must(["worktree", "list", "--porcelain"], "finding the main checkout")
      .split("\n")[0]
      .replace(/^worktree /, ""),
  );
  const env = { ...process.env };
  for (const k of STRIP_ENV) delete env[k];
  // The shipped release files each report, never the peer's pin (RISA-1362): an
  // older pinned release may refuse this machine's config.
  env.RISA_NO_PIN = "1";
  const failed: string[] = [];
  /** The store names of the repos skipped here. */
  const skipped: string[] = [];
  for (const repo of machine?.repos ?? []) {
    if (real(repo.path) === self) continue;
    let config;
    let path: string | null = null;
    try {
      path = configIn(repo.path);
      if (!path) continue;
      config = loadConfig({ path }).config;
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      process.stderr.write(`ship notify: ${repo.path} skipped: ${e.problems.join("; ")}\n`);
      const name = rawStoreName(path);
      if (name) skipped.push(name);
      else
        process.stderr.write(
          `ship notify: ${repo.path}'s name can't be read, so a store project matching it may be messaged as well\n`,
        );
      continue;
    }
    const theirs = config.risaVersion;
    if (!theirs || compareVersions(theirs, version) >= 0) continue;
    const r = spawnSync(
      risa,
      ["ask", "--topic", NOTIFY_TOPIC, "--report", releaseReport(version, theirs, dir)],
      {
        cwd: repo.path,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: STEP_MS,
      },
    );
    if (r.status === 0) say(`notified=${config.name} (${theirs})`);
    else {
      process.stderr.write(`ship notify: filing ${config.name}'s report failed: ${tail(r)}\n`);
      failed.push(config.name);
    }
  }
  notifyElsewhere(version, self, failed, skipped);
  const pinned = pinnedBelow(version, [self, ...(machine?.repos ?? []).map((r) => r.path)]);
  if (pinned) say(`step=${pinned}`);
  const link = linkLine(version, dir, noLink);
  if (link.line) say(link.line);
  const job = link.relinked ? await autostartLine(version, dir) : null;
  if (job) say(job);
  if (failed.length) refuse(`no report or message reached ${failed.join(", ")}`);
}

const USAGE = "usage: release/ship.ts check|ship|smoke|notify <version> (notify: [--no-link])";
const VERBS = { check, ship, smoke, notify } as unknown as Record<
  string,
  (v: string, noLink?: boolean) => void | Promise<void>
>;

if (isMain(import.meta.url)) {
  const [verb, version, ...more] = process.argv.slice(2);
  const run = VERBS[verb ?? ""];
  const noLink = verb === "notify" && more[0] === "--no-link";
  const rest = noLink ? more.slice(1) : more;
  if (!run || !version || rest.length || !parts(version) || version.startsWith("v")) {
    process.stderr.write(`ship: ${!run ? `no verb ${verb ?? ""}` : "which version (1.2.3)?"}\n${USAGE}\n`);
    process.exit(2);
  }
  try {
    await run(version, noLink || undefined);
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    process.stderr.write(`ship ${verb}: ${e.message}\n`);
    process.exit(1);
  }
}
