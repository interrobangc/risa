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
//     a slice of the home's own still has to land after this landing (landed.mjs's
//     slicesAfter). Any other state, a missing row
//     or no table is refused, and so is the home's last landing.
//   - sideGate({ sideMain, branch, releasesDir }): a side's branch, one with a
//     marker. The home's trunk holds the topic's last landing (landed.mjs's
//     lastLanding on the home's prd/ branch); the side's `risaVersion` at the
//     branch's tip (its config file there: `.risa/config.json`, else
//     `risa.json`) names a release whose tag `v<x>` in the home repo contains
//     that landing, and that is installed (`<releasesDir>/v<x>`: default
//     ~/.risa/releases, RISA_RELEASES_DIR for tests). Otherwise one line naming
//     what's missing: land the home first, ship a release, bump `risaVersion`,
//     `risa install <x>`.
//   homeGate returns { refusal, notes }, sideGate its refusal: the refusal line, or
//   null (passes). A branch with no sides and no marker passes both untouched. Both
//   only read: the cross module and landed.mjs are read, never changed.
//
//   node landing/cross-gate.ts check --branch <b> [--main <main checkout>]
//       the gates for the repo whose config this process loads (RISA_CONFIG, as
//       land.sh's lib.sh sets it): exit 0, with any notes on stdout (land.sh prints
//       them), or 1 with the refusal alone on stdout; 2 on a usage error or a
//       config that doesn't load. --main defaults to the current checkout's main one.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { ConfigError, branchKinds, loadConfig } from "../config/config.mjs";
import { configFor } from "../config/machine.mjs";
import { gitMissingPath } from "./git-missing-path.ts";
import { CrossError, markerFor, projectNamed, sideNames, sideRepos, sliceRepos } from "./cross.ts";
import { lastLanding, sliceStates, slicesAfter } from "./landed.mjs";
import { planText as planOf } from "../../backlog/plan-home.mjs";

/** git in REPO: its trimmed output, or null when it fails (said on stderr, past exit 1 and a missing path). */
const git = (repo: string, args: string[]): string | null => {
  try {
    return execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (e) {
    const { status, stderr, message } = e as { status?: number; stderr?: string; message: string };
    const said = String(stderr ?? "").trim() || message;
    // Exit 1 is git's "no"; a `show` of a config file the branch lacks exits 128.
    if (status !== 1 && !gitMissingPath(said))
      console.error(`cross-gate: git ${args[0]} in ${repo} failed: ${said.split("\n")[0]}`);
    return null;
  }
};
/** Whether git in REPO exits 0. */
const gitOk = (repo: string, args: string[]) => git(repo, args) !== null;
const hasBranch = (repo: string, b: string) =>
  gitOk(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${b}`]);

/** A project's config, from its main checkout. */
const configAt = (main: string, env: Record<string, string | undefined>) =>
  loadConfig({ path: configFor({ top: main, main }), env }).config;

/** The home's Risa command, from its topic worktree. */
export const homeRisa = (homeMain: string, topic: string) => join(homeMain, ".loops", topic, "bin", "risa");

/** A _Status_ State of a slice that never started; any other, unknown ones too, isn't. */
const NOT_STARTED = /^(not started|to ?do|to start|planned|pending|blocked|waiting|waits)\b/i;

/**
 * Side NAME's slices when, with no branch there, it may wait for a later landing of the
 * home (the header's homeGate); null when it may not.
 */
function waitingSlices({
  homeMain,
  homeConfig,
  topic,
  planText,
  name,
  started,
}: {
  homeMain: string;
  homeConfig: Record<string, any>;
  topic: string;
  planText: string;
  name: string;
  /** Whether slice N has a branch in the side. */
  started: (n: number) => boolean;
}): number[] | null {
  const rows = sliceStates(planText) ?? [];
  const slices = sliceRepos(planText);
  const waiting = slices.filter((s) => s.repo === name).map((s) => s.n);
  const unstarted = (n: number) => {
    const states = rows.filter((r) => Number(r.slice) === n).map((r) => r.state);
    return states.length > 0 && states.every((s) => NOT_STARTED.test(s)) && !started(n);
  };
  if (!waiting.every(unstarted)) return null;
  const kinds = branchKinds(homeConfig);
  const own = new Set(slices.filter((s) => !s.repo).map((s) => s.n));
  const later = slicesAfter(homeMain, kinds.branch("prd", topic), kinds.trunk, planText);
  return later.some((n) => own.has(n)) ? waiting : null;
}

/**
 * The home gate: its refusal line, or null with the notes of a pass (a side that
 * waits). HOMECONFIG: the home's config (default: its main checkout's).
 */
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
  const no = (refusal: string) => ({ refusal, notes: [] });
  const notes: string[] = [];
  let sides;
  try {
    sides = sideRepos(planText ?? "");
  } catch (e) {
    if (e instanceof CrossError) return no(`land: the plan's sides don't read: ${e.message}`);
    throw e;
  }
  if (!sides.length) return { refusal: null, notes };
  const home = homeConfig ?? configAt(homeMain, env);
  const risa = homeRisa(homeMain, topic);
  for (const name of sides) {
    const p = projectNamed(name, { env, who: "land" });
    if (!p.ok) return no((p as { ok: false; refusal: string }).refusal);
    const names = sideNames(home.name, topic, p.config);
    const trunk = branchKinds(p.config).trunk;
    const wt = join(p.main, names.worktree);
    const at = `side ${name} (${wt})`;
    if (!hasBranch(p.main, names.prd)) {
      const started = (n: number) => hasBranch(p.main, names.slice(n));
      const waiting = waitingSlices({ homeMain, homeConfig: home, topic, planText, name, started });
      if (waiting) {
        notes.push(
          `cross-repo gate: side ${name} waits for a later landing (not started: slice ${waiting.join(", ")})`,
        );
        continue;
      }
      return no(
        `land: ${at} has no branch ${names.prd}: start its slices (\`${risa} slice ${topic} <n>\`), then sync there`,
      );
    }
    if (!existsSync(wt) || git(wt, ["rev-parse", "--abbrev-ref", "HEAD"]) !== names.prd)
      return no(
        `land: ${at} isn't a worktree on ${names.prd}: put its topic worktree back, then \`${risa} sync\` there`,
      );
    if (git(wt, ["status", "--porcelain"]))
      return no(`land: ${at} has uncommitted changes: commit them, then \`${risa} sync\` there`);
    if (!gitOk(p.main, ["merge-base", "--is-ancestor", trunk, names.prd]))
      return no(`land: ${at} lags its trunk ${trunk}: \`${risa} sync\` there`);
  }
  return { refusal: null, notes };
}

/** The `risaVersion` in a branch's config file at its tip, or null. */
export function risaVersionAt(main: string, branch: string): string | null {
  for (const file of [".risa/config.json", "risa.json"]) {
    const text = git(main, ["show", `${branch}:${file}`]);
    if (text === null) continue;
    try {
      const v = JSON.parse(text).risaVersion;
      return v ? String(v).replace(/^v/, "") : null;
    } catch (e) {
      console.error(`cross-gate: can't parse ${branch}:${file}: ${(e as Error).message}`);
      return null;
    }
  }
  return null;
}

/**
 * The side gate: null, or the refusal line. SIDECONFIG: the side's config
 * (default: its main checkout's).
 */
export function sideGate({
  sideMain,
  branch,
  releasesDir,
  sideConfig,
  env = process.env,
}: {
  sideMain: string;
  branch: string;
  releasesDir?: string;
  sideConfig?: Record<string, any>;
  env?: Record<string, string | undefined>;
}): string | null {
  const marker = markerFor(sideMain, branch, sideConfig ?? configAt(sideMain, env));
  if (!marker) return null;
  const dir = releasesDir ?? env.RISA_RELEASES_DIR ?? join(env.HOME || homedir(), ".risa", "releases");
  const at = `${branch} is a side of ${marker.home}'s ${marker.topic}`;
  let home;
  try {
    home = branchKinds(configAt(marker.homeMain, env));
  } catch (e) {
    if (e instanceof ConfigError)
      return `land: ${at}, and its home's config (${marker.homeMain}) doesn't load: ${e.problems.join("; ")}`;
    throw e;
  }
  const homePrd = home.branch("prd", marker.topic);
  const landing = hasBranch(marker.homeMain, homePrd)
    ? lastLanding(marker.homeMain, homePrd, home.trunk)
    : null;
  if (!landing)
    return `land: ${at}, and ${home.trunk} there holds no landing of ${homePrd}: land the home first (\`risa land ${marker.topic}\` in ${marker.homeMain})`;
  const short = landing.sha.slice(0, 8);
  const x = risaVersionAt(sideMain, branch);
  if (!x)
    return `land: ${at}, and its config sets no risaVersion: ship a release carrying ${short}, then bump risaVersion to it`;
  const tag = `v${x}`;
  if (!gitOk(marker.homeMain, ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`]))
    return `land: ${at}, and its risaVersion ${x} has no tag ${tag} in ${marker.homeMain}: ship a release carrying ${short} (\`risa ship <version>\`), then bump risaVersion to it`;
  if (!gitOk(marker.homeMain, ["merge-base", "--is-ancestor", landing.sha, tag]))
    return `land: ${at}, and its risaVersion ${x} (${tag}) doesn't contain the home's landing ${short}: ship a release after it, then bump risaVersion to it`;
  if (!existsSync(join(dir, tag)))
    return `land: ${at}, and its risaVersion ${x} isn't installed (${join(dir, tag)}): \`risa install ${x}\``;
  return null;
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
    return { out: "usage: landing/cross-gate.ts check --branch <b> [--main <main checkout>]\n", code: 2 };
  let config;
  try {
    config = loadConfig({ env }).config;
  } catch (e) {
    if (e instanceof ConfigError) return { out: `cross-gate: ${e.problems.join("; ")}\n`, code: 2 };
    throw e;
  }
  const main = opts.main || mainOf(cwd);
  const kinds = branchKinds(config);
  let line = null;
  let notes: string[] = [];
  const topic = kinds.nameOf(opts.branch, "prd");
  if (config.tool?.self === true && topic) {
    // The branch's plan, or the store's copy for a store topic (the plan's home).
    const planText = planOf(config, main, topic, "plan", { ref: opts.branch, env }) ?? "";
    ({ refusal: line, notes } = homeGate({ homeMain: main, topic, planText, homeConfig: config, env }));
  }
  line ??= sideGate({ sideMain: main, branch: opts.branch, sideConfig: config, env });
  return line ? { out: `${line}\n`, code: 1 } : { out: notes.map((n) => `${n}\n`).join(""), code: 0 };
}

if (isMain(import.meta.url)) {
  const r = run(process.argv.slice(2));
  process.stdout.write(r.out);
  process.exitCode = r.code;
}
