#!/usr/bin/env node
// The land gates of a topic with sides (cross.ts): what `land` asks after its
// sync refusal and before its CI gate, so a topic never lands half working and a
// side never pins a release without the topic's Risa change.
//
//   - homeGate({ homeMain, topic, planText }): the home's prd/ branch, in a
//     `tool.self` repo, of a plan whose slices name sides. For each side (in plan
//     order): it is found on this machine (cross.ts projectNamed), its topic
//     branch exists, its topic worktree is there and clean, and the branch
//     contains the side's trunk. No full local check: each side lands by its own
//     PR, whose CI runs its tests. Otherwise one line naming the side and the
//     step to run there with the home's Risa command (`<home topic
//     worktree>/bin/risa`).
//     A side with no branch passes an early landing of the home (RISA-3498: a side
//     slice waiting on a release of the home's earlier waves can't start before they
//     land), with a note naming it and its waiting slices: every slice of it has a
//     _Status_ row that reads not started (NOT_STARTED) and no slice branch there, and
//     a slice of the home's own still has to land after this landing (landed-slices.ts's
//     slicesAfter). Any other state, a missing row
//     or no table is refused, and so is the home's last landing.
//   - sideGate({ sideMain, branch, releasesDir }): a side's branch, one with a
//     marker. The home's trunk holds the topic's last landing (trunk-facts.ts's
//     lastLanding on the home's prd/ branch); the side's `risaVersion` at the
//     branch's tip (its config file there: `.risa/config.json`, else
//     `risa.json`) names a release whose tag `v<x>` in the home repo contains
//     that landing, and that is installed (`<releasesDir>/v<x>`: default
//     ~/.risa/releases, RISA_RELEASES_DIR for tests). Otherwise one line naming
//     what's missing: land the home first, ship a release, bump `risaVersion`,
//     `risa install <x>`.
//   homeGate returns { refusal, notes }, sideGate its refusal: the refusal line, or
//   null (passes). A branch with no sides and no marker passes both untouched. Both
//   only read: the cross module and the landed facts are read, never changed.
//
//   node landing/cross-gate.ts check --branch <b> [--main <main checkout>]
//       the gates for the repo whose config this process loads (RISA_CONFIG, as
//       land.sh's lib.sh sets it): exit 0, with any notes on stdout (land.sh prints
//       them), or 1 with the refusal alone on stdout; 2 on a usage error or a
//       config that doesn't load. --main defaults to the current checkout's main one.
import { dirname, join, resolve } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { ConfigError, branchKinds, loadConfig } from "../config/config.ts";
import { planText as planOf, statusRows } from "../planning/door.ts";
import { CrossError, markerFor, sideRepos, sliceRepos } from "./cross.ts";
import { type HomeFacts, type SideFacts, configAt, git, homeFacts, sideFacts } from "./cross-facts.ts";
import { slicesAfter } from "./landed-slices.ts";

/** The home's Risa command, from its topic worktree. */
export const homeRisa = (homeMain: string, topic: string) => join(homeMain, ".loops", topic, "bin", "risa");

/** A _Status_ State of a slice that never started; any other, unknown ones too, isn't. */
const NOT_STARTED = /^(not started|to ?do|to start|planned|pending|blocked|waiting|waits)\b/i;

/**
 * Side NAME's slices when, with no branch there, it may wait for a later landing of the
 * home (the header's homeGate); null when it may not. LATER: the home's slices this landing leaves.
 */
function waitingSlices(
  planText: string,
  name: string,
  { started, later }: { started: SideFacts["started"]; later: () => number[] },
): number[] | null {
  const rows = statusRows(planText) ?? [];
  const slices = sliceRepos(planText);
  const waiting = slices.filter((s) => s.repo === name).map((s) => s.n);
  const unstarted = (n: number) => {
    const states = rows.filter((r) => r.n === n).map((r) => r.state);
    return states.length > 0 && states.every((s) => NOT_STARTED.test(s)) && !started(n);
  };
  if (!waiting.every(unstarted)) return null;
  const own = new Set(slices.filter((s) => !s.repo).map((s) => s.n));
  return later().some((n) => own.has(n)) ? waiting : null;
}

/**
 * The home gate's decision on PLANTEXT: its refusal line, or null with the notes of a pass (a side that
 * waits). RISA: the home's command, as the refusals name it.
 */
export function homeDecision({
  topic,
  planText,
  risa,
  side,
  later,
}: {
  topic: string;
  planText: string;
  risa: string;
  side: (name: string) => SideFacts | { refusal: string };
  later: () => number[];
}): { refusal: string | null; notes: string[] } {
  const no = (refusal: string) => ({ refusal, notes: [] });
  const notes: string[] = [];
  let sides;
  try {
    sides = sideRepos(planText);
  } catch (e) {
    if (e instanceof CrossError) return no(`land: the plan's sides don't read: ${e.message}`);
    throw e;
  }
  for (const name of sides) {
    const facts = side(name);
    if ("refusal" in facts) return no(facts.refusal);
    const at = `side ${name} (${facts.worktree})`;
    if (!facts.hasBranch()) {
      const waiting = waitingSlices(planText, name, { started: facts.started, later });
      if (waiting) {
        notes.push(
          `cross-repo gate: side ${name} waits for a later landing (not started: slice ${waiting.join(", ")})`,
        );
        continue;
      }
      return no(
        `land: ${at} has no branch ${facts.branch}: start its slices (\`${risa} slice ${topic} <n>\`), then sync there`,
      );
    }
    if (!facts.onBranch())
      return no(
        `land: ${at} isn't a worktree on ${facts.branch}: put its topic worktree back, then \`${risa} sync\` there`,
      );
    if (facts.changed())
      return no(`land: ${at} has uncommitted changes: commit them, then \`${risa} sync\` there`);
    if (!facts.level()) return no(`land: ${at} lags its trunk ${facts.trunk}: \`${risa} sync\` there`);
  }
  return { refusal: null, notes };
}

/** The home gate over the checkouts. HOMECONFIG: the home's config (default: its main checkout's). */
export function homeGate({
  homeMain,
  topic,
  planText,
  homeConfig,
  env = process.env,
}: {
  homeMain: string;
  topic: string;
  planText: string;
  homeConfig?: Record<string, any>;
  env?: Record<string, string | undefined>;
}): { refusal: string | null; notes: string[] } {
  let config = homeConfig;
  // Read once a side is asked for: a plan with none reads no config.
  const home = () => (config ??= configAt(homeMain, env));
  return homeDecision({
    topic,
    planText: planText ?? "",
    risa: homeRisa(homeMain, topic),
    side: (name) => sideFacts(name, { home: home().name, topic, env }),
    later: () => {
      const kinds = branchKinds(home());
      return slicesAfter(homeMain, kinds.branch("prd", topic), kinds.trunk, planText);
    },
  });
}

/** The side gate's decision for BRANCH, a side of MARKER's: its refusal line, or null. */
export function sideDecision(
  branch: string,
  marker: { home: string; topic: string; homeMain: string },
  facts: HomeFacts | { problems: string[] },
): string | null {
  const at = `${branch} is a side of ${marker.home}'s ${marker.topic}`;
  if ("problems" in facts)
    return `land: ${at}, and its home's config (${marker.homeMain}) doesn't load: ${facts.problems.join("; ")}`;
  const landing = facts.landing();
  if (!landing)
    return `land: ${at}, and ${facts.trunk} there holds no landing of ${facts.prd}: land the home first (\`risa land ${marker.topic}\` in ${marker.homeMain})`;
  const short = landing.slice(0, 8);
  const x = facts.version();
  if (!x)
    return `land: ${at}, and its config sets no risaVersion: ship a release carrying ${short}, then bump risaVersion to it`;
  const tag = `v${x}`;
  if (!facts.tagged(tag))
    return `land: ${at}, and its risaVersion ${x} has no tag ${tag} in ${marker.homeMain}: ship a release carrying ${short} (\`risa ship <version>\`), then bump risaVersion to it`;
  if (!facts.carries(tag, landing))
    return `land: ${at}, and its risaVersion ${x} (${tag}) doesn't contain the home's landing ${short}: ship a release after it, then bump risaVersion to it`;
  if (!facts.installed(tag))
    return `land: ${at}, and its risaVersion ${x} isn't installed (${facts.release(tag)}): \`risa install ${x}\``;
  return null;
}

/**
 * The side gate over the checkouts: null, or the refusal line. SIDECONFIG: the side's config
 * (default: its main checkout's).
 */
export function sideGate({
  sideMain,
  branch,
  ref = branch,
  releasesDir,
  sideConfig,
  env = process.env,
}: {
  sideMain: string;
  branch: string;
  /** what git reads of it: a landing's own branch, else the name */
  ref?: string;
  releasesDir?: string;
  sideConfig?: Record<string, any>;
  env?: Record<string, string | undefined>;
}): string | null {
  const marker = markerFor(sideMain, branch, sideConfig ?? configAt(sideMain, env));
  if (!marker) return null;
  return sideDecision(
    branch,
    marker,
    homeFacts(marker, { sideMain, branch: ref, releases: releasesDir, env }),
  );
}

/** The main checkout of the checkout CWD is in. */
const mainOf = (cwd: string) => {
  const common = git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return common ? dirname(common) : resolve(cwd);
};

/** The CLI: what it prints and its exit code. */
export function run(
  argv: string[],
  { env = process.env, cwd = process.cwd() }: { env?: Record<string, string | undefined>; cwd?: string } = {},
): { out: string; code: number } {
  const [verb, ...rest] = argv;
  const opts: Record<string, string> = {};
  for (let i = 0; i < rest.length; i++)
    if (rest[i].startsWith("--")) opts[rest[i].slice(2)] = rest[++i] ?? "";
  if (verb !== "check" || !opts.branch)
    return {
      out: "usage: landing/cross-gate.ts check --branch <b> [--ref <what git reads of it>] [--main <main checkout>]\n",
      code: 2,
    };
  let config;
  try {
    config = loadConfig({ env }).config;
  } catch (e) {
    if (e instanceof ConfigError) return { out: `cross-gate: ${e.problems.join("; ")}\n`, code: 2 };
    throw e;
  }
  const main = opts.main || mainOf(cwd);
  const kinds = branchKinds(config);
  const ref = opts.ref || opts.branch;
  let line = null;
  let notes: string[] = [];
  const topic = kinds.nameOf(opts.branch, "prd");
  if (config.tool?.self === true && topic) {
    // The branch's plan, or the store's copy for a store topic (the plan's home).
    const planText = planOf(config, main, topic, "plan", { ref, env }) ?? "";
    ({ refusal: line, notes } = homeGate({ homeMain: main, topic, planText, homeConfig: config, env }));
  }
  line ??= sideGate({ sideMain: main, branch: opts.branch, ref, sideConfig: config, env });
  return line ? { out: `${line}\n`, code: 1 } : { out: notes.map((n) => `${n}\n`).join(""), code: 0 };
}

if (isMain(import.meta.url)) {
  const r = run(process.argv.slice(2));
  process.stdout.write(r.out);
  process.exitCode = r.code;
}
