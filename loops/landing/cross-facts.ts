// What the cross-repo gates (cross-gate.ts) read of a side and of a home. Each fact is read when it is asked,
// and not before: the first refusal decides, and nothing past it is read.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { gitMissingPath } from "../shared/is-main.mjs";
import { ConfigError, branchKinds, loadConfig } from "../config/config.ts";
import { configFor } from "../config/machine.ts";
import { type markerFor, projectNamed, sideNames } from "./cross.ts";
import { lastLanding } from "./trunk-facts.ts";

/** What the home gate asks of a side, each when it is asked. */
export type SideFacts = {
  /** its topic worktree, its topic branch and its trunk */
  worktree: string;
  branch: string;
  trunk: string;
  hasBranch: () => boolean;
  /** whether slice N has a branch there */
  started: (n: number) => boolean;
  /** whether the worktree is there, on the branch */
  onBranch: () => boolean;
  /** whether it has uncommitted changes */
  changed: () => boolean;
  /** whether the branch contains the trunk */
  level: () => boolean;
};

/** What the side gate asks of the home and of the side's pin, each when it is asked. */
export type HomeFacts = {
  trunk: string;
  prd: string;
  /** the topic's last landing on the trunk */
  landing: () => string | null;
  /** the side's `risaVersion` */
  version: () => string | null;
  tagged: (tag: string) => boolean;
  /** whether TAG contains the commit SHA */
  carries: (tag: string, sha: string) => boolean;
  /** where TAG's release is installed, and whether it is */
  release: (tag: string) => string;
  installed: (tag: string) => boolean;
};

/** git in REPO: its trimmed output, or null when it fails (said on stderr, past exit 1 and a missing path). */
export const git = (repo: string, args: string[]): string | null => {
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
export const configAt = (main: string, env: Record<string, string | undefined>) =>
  loadConfig({ path: configFor({ top: main, main }), env }).config;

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

/** A side's facts for the home's landing of TOPIC, by its NAME in the plan, or why it isn't found here. */
export function sideFacts(
  name: string,
  { home, topic, env }: { home: string; topic: string; env: Record<string, string | undefined> },
): SideFacts | { refusal: string } {
  const p = projectNamed(name, { env, who: "land" });
  if (!p.ok) return { refusal: (p as { ok: false; refusal: string }).refusal };
  const names = sideNames(home, topic, p.config);
  const trunk = branchKinds(p.config).trunk;
  const worktree = join(p.main, names.worktree);
  return {
    worktree,
    branch: names.prd,
    trunk,
    hasBranch: () => hasBranch(p.main, names.prd),
    started: (n) => hasBranch(p.main, names.slice(n)),
    onBranch: () =>
      existsSync(worktree) && git(worktree, ["rev-parse", "--abbrev-ref", "HEAD"]) === names.prd,
    changed: () => !!git(worktree, ["status", "--porcelain"]),
    level: () => gitOk(p.main, ["merge-base", "--is-ancestor", trunk, names.prd]),
  };
}

/** The facts of the home MARKER names, for its side BRANCH in SIDEMAIN; a home whose config doesn't load has PROBLEMS. */
export function homeFacts(
  marker: NonNullable<ReturnType<typeof markerFor>>,
  {
    sideMain,
    branch,
    releases,
    env,
  }: { sideMain: string; branch: string; releases?: string; env: Record<string, string | undefined> },
): HomeFacts | { problems: string[] } {
  const dir = releases ?? env.RISA_RELEASES_DIR ?? join(env.HOME || homedir(), ".risa", "releases");
  const at = marker.homeMain;
  let home;
  try {
    home = branchKinds(configAt(at, env));
  } catch (e) {
    if (e instanceof ConfigError) return { problems: e.problems };
    throw e;
  }
  const prd = home.branch("prd", marker.topic);
  return {
    trunk: home.trunk,
    prd,
    landing: () => (hasBranch(at, prd) ? (lastLanding(at, prd, home.trunk)?.sha ?? null) : null),
    version: () => risaVersionAt(sideMain, branch),
    tagged: (tag) => gitOk(at, ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`]),
    carries: (tag, sha) => gitOk(at, ["merge-base", "--is-ancestor", sha, tag]),
    release: (tag) => join(dir, tag),
    installed: (tag) => existsSync(join(dir, tag)),
  };
}
