// The batch candidate (RISA-1118): the queued members' tips merged, in join order, into
// one commit chain on the trunk tip, which one CI run judges for the whole batch.
// Each member is one merge commit: `git merge-tree --write-tree` gives the tree of the
// commit so far merged with the member's tip, and `git commit-tree` makes the commit
// (parents: the commit so far and the tip; message: the member's `-m` subject and a body
// line naming the batch). A member that conflicts with the commit so far is set aside and
// the next merges onto the commit so far. A local `batch/<stamp>` ref names the result.
// The candidate never touches a worktree, the index or HEAD: it only writes objects and
// that one ref, so it can be built in the main checkout while anything else runs there.
// candidateTier and batchOutcome are pure: the tier one run needs, and what its gate
// exit means for the batch.
import { spawnSync } from "node:child_process";
import { tierRank } from "./check-plan.mjs";

/** ci gate's exit codes (ci/gate.mjs's CODE), by the kind each one names. */
const GATE_KIND = { 1: "brake", 2: "branch", 4: "infra", 5: "unknown", 6: "time" };

/**
 * @typedef {{ branch: string, tip: string, msg: string }} Member
 * @typedef {{ branch: string, why: string }} SetAside
 * @typedef {{ sha: string | null, ref: string | null, merged: string[], setAside: SetAside[] }} Candidate
 */

/**
 * git in `repo`, never failing: its status, stdout (trimmed) and stderr.
 * @param {string} repo
 * @param {string[]} args
 */
function git(repo, args) {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: "pipe" });
  return { code: r.status ?? 1, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
}

/** @param {string} repo @param {string[]} args */
function gitOrThrow(repo, args) {
  const r = git(repo, args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.err || `exit ${r.code}`}`);
  return r.out;
}

/**
 * The body line naming the batch.
 * @param {string} stamp
 * @param {string[]} branches the members merged, in join order
 */
export const batchLine = (stamp, branches) =>
  `Batch ${stamp}: ${branches.length} landings (${branches.join(", ")})`;

/**
 * Merges each member onto the trunk tip in join order and points
 * `refs/heads/batch/<stamp>` at the last commit. No ref, and no sha, when nothing merged.
 * Throws only when the base itself can't be read or a commit can't be written.
 * @param {{ repo: string, base: string, members: Member[], stamp: string }} request
 * @returns {Candidate}
 */
export function buildCandidate({ repo, base, members, stamp }) {
  const trunk = gitOrThrow(repo, ["rev-parse", "--verify", `${base}^{commit}`]);
  /** @type {{ member: Member, tree: string }[]} */
  const clean = [];
  /** @type {SetAside[]} */
  const setAside = [];
  let soFar = trunk;
  // The first pass finds the trees: each merge needs the commit so far as a commit, so it
  // writes provisional ones. The trees don't depend on the messages, so the second pass
  // writes the real chain with a body line that names only the members that merged.
  for (const member of members) {
    const tip = git(repo, ["rev-parse", "--verify", `${member.tip}^{commit}`]);
    if (tip.code !== 0) {
      setAside.push({ branch: member.branch, why: `its tip ${member.tip} is not in this repo` });
      continue;
    }
    const merge = git(repo, ["merge-tree", "--write-tree", "--name-only", "--no-messages", soFar, tip.out]);
    if (merge.code !== 0) {
      const [, ...files] = merge.out.split("\n").filter(Boolean);
      const why =
        merge.code === 1
          ? `it conflicts with the batch so far${files.length ? ` in ${files.join(", ")}` : ""}`
          : `git merge-tree failed: ${merge.err || `exit ${merge.code}`}`;
      setAside.push({ branch: member.branch, why });
      continue;
    }
    const tree = merge.out.split("\n")[0];
    clean.push({ member: { ...member, tip: tip.out }, tree });
    soFar = gitOrThrow(repo, ["commit-tree", tree, "-p", soFar, "-p", tip.out, "-m", member.msg]);
  }
  const merged = clean.map((c) => c.member.branch);
  if (!clean.length) return { sha: null, ref: null, merged, setAside };

  const body = batchLine(stamp, merged);
  let sha = trunk;
  for (const { member, tree } of clean)
    sha = gitOrThrow(repo, ["commit-tree", tree, "-p", sha, "-p", member.tip, "-m", member.msg, "-m", body]);
  const ref = `refs/heads/batch/${stamp}`;
  gitOrThrow(repo, ["update-ref", ref, sha]);
  return { sha, ref, merged, setAside };
}

/**
 * The tier one run needs for the batch: the highest of its members' tiers.
 * @param {string[]} tiers
 * @param {(tier: string) => number} [rank] the tier order the gate uses
 */
export function candidateTier(tiers, rank = tierRank) {
  let top = tiers[0];
  for (const tier of tiers.slice(1)) if (rank(tier) > rank(top)) top = tier;
  return top;
}

/**
 * What the candidate's gate exit means for the batch: `land` only for exit 0 with at
 * least two merged; anything else falls back, each member landing alone.
 * @param {{ gateCode: number, merged: string[] }} result
 * @returns {{ outcome: "land" } | { outcome: "fallback", why: string }}
 */
export function batchOutcome({ gateCode, merged }) {
  if (merged.length < 2) return { outcome: "fallback", why: "a batch of one" };
  if (gateCode === 0) return { outcome: "land" };
  const kind = GATE_KIND[/** @type {keyof typeof GATE_KIND} */ (gateCode)] ?? `exit ${gateCode}`;
  return { outcome: "fallback", why: `the candidate's CI read ${kind}` };
}
