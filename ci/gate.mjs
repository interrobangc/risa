// The landing gate's decision: what a verdict means for this branch at this tier.
// Pure: `ci gate` (ci.mjs) finds the verdict, runs blame when it's needed, and
// acts on what this returns. The code is the verdict kind's exit code, 0 to land.
import { toolCmd } from "../loops/config/config.ts";
import { label, setupLine } from "./blame.mjs";
import { proposedTiers, tierRank } from "../loops/check-plan.mjs";
import { ciTiers } from "./tier-data.mjs";
import { kindOf } from "./verdict-shape.mjs";

const CODE = { land: 0, brake: 1, branch: 2, infra: 4, unknown: 5 };

/**
 * One warning line per time breach: a tier over its seconds ceiling reports, never refuses.
 * @param {any} v
 */
export const timeWarnings = (v) =>
  (Array.isArray(v?.time?.breaches) ? v.time.breaches : []).map(
    (/** @type {{ measure?: string, job?: string, seconds?: number }} */ b) =>
      `warning: tier ${b.measure ?? b.job ?? "?"} over its seconds ceiling at ${b.seconds ?? "?"} s; it lands, trim it soon`,
  );

/**
 * A whole-tier verdict that ran this tier or higher, and not a proof run's. `ranTier`,
 * not `tier`: a `full` request from before its jobs existed ran less than it asked for.
 * @param {any} v
 * @param {string} tier
 */
export function verdictMeets(v, tier) {
  if (!v || v.narrowed || v.forcedFlake || typeof v.ranTier !== "string") return false;
  const ran = ciTiers().TIERS.indexOf(v.ranTier);
  const needed = ciTiers().TIERS.indexOf(/** @type {any} */ (tier));
  return ran >= 0 && needed >= 0 && ran >= needed;
}

/**
 * Whether a verdict lets this exact commit through a release gate: a whole-tier run
 * of the tier or higher that is `green`, or a `flake` with nothing on the brake list.
 * A flake that can't show its list doesn't pass. A stored `time` verdict reads as
 * green (kindOf).
 * @param {any} v
 * @param {string} tier
 * @param {string} sha
 * @returns {{ pass: boolean, why: string }}
 */
export function releasePasses(v, tier, sha) {
  const no = (/** @type {string} */ why) => ({ pass: false, why });
  if (!v) return no(`no ${tier} verdict`);
  if (v.commit !== sha) return no(`the verdict is for another commit (${String(v.commit).slice(0, 8)})`);
  if (v.narrowed) return no("the verdict is from a narrowed run");
  if (v.forcedFlake) return no("the verdict is from a proof run");
  if (!verdictMeets(v, tier)) return no(`the run reached ${v.ranTier ?? "no tier"}, below ${tier}`);
  const kind = kindOf(v);
  if (!["green", "flake"].includes(kind)) return no(`the verdict is ${v.kind}`);
  const flaky = v.flaky ?? [];
  if (!Array.isArray(flaky)) return no("the verdict's flaky list can't be read");
  const braked = flaky.filter((/** @type {{ brake?: unknown }} */ t) => t.brake !== false);
  if (braked.length)
    return no(
      `flaky on the brake list: ${braked.map((/** @type {{ file: string }} */ t) => t.file).join(", ")}`,
    );
  if (kind === "flake" && !flaky.length) return no("a flake verdict that names no flaky test");
  return { pass: true, why: kind };
}

/**
 * Whether a verdict from before a dev sync can vouch for the synced tip beside a
 * recheck: one that lands with no blame (green, or a flake outside the branch's files).
 * @param {any} v
 * @param {string[]} touched
 */
export const carries = (v, touched) =>
  kindOf(v) === "green" || (v.kind === "flake" && !touchedFlakes(v, touched).length);

/** Why a verdict BEHIND commits before the tip asks for a fresh run. */
const notCarried = (/** @type {any} */ v, /** @type {number} */ behind) =>
  `the ${v.kind} verdict on ${String(v.commit).slice(0, 8)} is not carried ` +
  `past the ${behind} commit${behind === 1 ? "" : "s"} since: a fresh run on the tip`;

/**
 * @typedef {{ verdict: any, run: any }} Found
 * @typedef {{ sync: string, tip: string, kind: string, ranTier: string }} Vouched
 * @typedef {{ verdict: any, run: any, carried: Found | null, need: string, vouched: Vouched[], why?: string }} Walked
 */

/**
 * The verdicts that vouch for the tip at this tier, walking first-parent commits
 * from it. A verdict of the tier on the tip, or behind only commits that keep one
 * (docs, tooling, CI's lists, a sync that brought only those), is the verdict. Behind
 * a dev sync that brought more, the pre-sync verdict is carried when it lands with no
 * blame, and the tip needs a recheck at the tier the syncs brought (syncTier),
 * found on a commit no newer sync follows. A sync that brought the tier or more asks
 * for the tier itself on the tip, as before.
 * A trunk sync the trunk vouches for (`vouches`: its files share none with the
 * branch's, and its trunk tip has a carrying verdict of the tier or higher) asks for
 * nothing: it keeps the verdict like a tooling commit, and is listed in `vouched`
 * (the merge, the trunk tip, and that verdict's kind and ranTier). `vouches` is asked
 * only for a sync that brought some tier, after the base verdict is found and carries;
 * absent, or null for a sync, that sync is gated as above.
 * A verdict on an ancestor, a recheck's too, counts only when it carries (green, or a flake outside the
 * branch's files): a failing one asks for a fresh run on the tip, with `why`, since the
 * commits since may be its fix, vouched syncs or not.
 * `need` is the tier to request when `verdict` is null.
 * @param {{ commits: string[], tier: string, touched: string[],
 *   verdictAt: (sha: string, tier: string) => Found | null,
 *   changeOf: (sha: string) => string | { tier: string, sync: true } | null,
 *   vouches?: (sha: string) => { tip: string, kind: string, ranTier: string } | null }} request
 *   `verdictAt` is null when GitHub can't be read; `changeOf` is a commit's own tier
 *   (none keeps a verdict), `{ tier, sync: true }` for a trunk sync (a plain string is
 *   not one), null for one no carry crosses; `vouches` is null when it can't vouch
 * @returns {Walked | null} null when GitHub can't be read
 */
export function walkVerdicts({ commits, tier, touched, verdictAt, changeOf, vouches }) {
  const none = { verdict: null, run: null, carried: null, need: tier, vouched: [] };
  /** @type {{ sha: string, rank: number, sync: boolean }[]} */ const steps = [];
  /** @type {Found | null} */ let base = null;
  for (const sha of commits) {
    const found = verdictAt(sha, tier);
    if (found === null) return null;
    if (found.verdict) {
      base = found;
      break;
    }
    const change = changeOf(sha);
    const own = typeof change === "string" ? change : (change?.tier ?? null);
    if (own === null || tierRank(own) < 0) break;
    steps.push({ sha, rank: tierRank(own), sync: typeof change === "object" && change?.sync === true });
  }
  if (!base) return none;
  if (steps.length && !carries(base.verdict, touched))
    return { ...none, why: notCarried(base.verdict, steps.length) };
  /** @type {Vouched[]} */ const vouched = [];
  for (const step of steps) {
    if (!step.sync || !step.rank || !vouches) continue;
    const trunk = vouches(step.sha);
    if (!trunk) continue;
    vouched.push({ sync: step.sha, tip: trunk.tip, kind: trunk.kind, ranTier: trunk.ranTier });
    step.rank = 0;
  }
  const demand = Math.max(0, ...steps.map((s) => s.rank));
  if (!demand) return { ...base, carried: null, need: tier, vouched };
  // Never above the declared tier: dev's own landing vouched for its files alone.
  if (demand >= tierRank(tier)) return none;
  const need = /** @type {string} */ (proposedTiers()[demand]);
  const newest = steps.findIndex((s) => s.rank > 0);
  const recheck = { verdict: null, run: null, carried: base, need, vouched };
  for (const [behind, { sha }] of steps.slice(0, newest + 1).entries()) {
    const found = verdictAt(sha, need);
    if (found === null) return null;
    if (!found.verdict) continue;
    if (!behind || carries(found.verdict, touched)) return { ...recheck, ...found };
    return { ...recheck, why: notCarried(found.verdict, behind) };
  }
  return recheck;
}

/**
 * The trunk's side of a sync's vouch, for a sync that BROUGHT no file the branch
 * TOUCHED (one that did is never vouched for), past shared files that alone keep a
 * verdict (`keepsShared`: docs, as a hotfix and dev's landing both editing a runbook,
 * RISA-4229): walking the trunk's first parent from the sync's
 * second parent, the newest commit with a verdict `verdictAt` takes, past only commits
 * whose own diff keeps one (`keeps`). A landing merge with no verdict of its own reads
 * its landed branch tip's (`landedAt`: the merge's second parent when the two share a
 * tree, else no verdict), since its push run may never come (RISA-3320). An unsynced
 * landing's merge (`landedAt`'s `unsynced`) vouches only for what the landing brought:
 * the walk goes on down the trunk's side for the rest, to a commit with a verdict or one
 * the branch already holds (`held`: its own verdict covers it) (RISA-3700).
 * `verdictAt` and `landedAt` are null when GitHub can't be read.
 * @param {{ brought: string[], touched: string[], commits: string[], verdictAt: (sha: string) => Found | null,
 *   landedAt: (sha: string) => (Found & { unsynced?: boolean }) | null, keeps: (sha: string) => boolean,
 *   held?: (sha: string) => boolean, keepsShared?: (files: string[]) => boolean }} request
 * @returns {{ tip: string, kind: string, ranTier: string } | null} null when it can't vouch
 */
export function trunkVouch({
  brought,
  touched,
  commits,
  verdictAt,
  landedAt,
  keeps,
  held = () => false,
  keepsShared = () => false,
}) {
  const shared = brought.filter((f) => touched.includes(f));
  if (shared.length && !keepsShared(shared)) return null;
  /** @type {{ tip: string, kind: string, ranTier: string } | null} */ let landing = null;
  for (const commit of commits) {
    if (landing && held(commit)) return landing;
    /** @type {(Found & { unsynced?: boolean }) | null} */ let found = verdictAt(commit);
    if (found && !found.verdict) found = landedAt(commit);
    if (found === null) return null;
    const v = found.verdict;
    const vouch = v && { tip: String(v.commit), kind: v.kind, ranTier: v.ranTier };
    if (vouch && !found.unsynced) return landing ?? vouch;
    if (vouch) landing ??= vouch;
    else if (!keeps(commit)) return null;
  }
  return null;
}

/** Blame is worth running only on a failure that a flake in the branch's files hasn't already refused. */
export const needsBlame = (/** @type {any} */ v, /** @type {string[]} */ touched) =>
  (v.kind === "file" || v.kind === "brake") && !touchedFlakes(v, touched).length;

/** @returns {{ file: string, name?: string | null }[]} */
const touchedFlakes = (/** @type {any} */ v, /** @type {string[]} */ touched) =>
  (v.flaky ?? []).filter((/** @type {{ file: string }} */ t) => touched.includes(t.file));

/**
 * Whether the BRANCH's verdict calls this failure a brake. Blame's own `brake`
 * flag is dev's verdict's, and dev may run a brake list that lacks the file.
 * @param {any} v
 * @param {import("./blame.mjs").Failure} f
 */
export function branchBrake(v, f) {
  if (!f.file) return (v.brake?.jobs ?? []).includes(f.job);
  return (
    (v.brake?.files ?? []).includes(f.file) ||
    (v.brake?.tests ?? []).some(
      (/** @type {import("./blame.mjs").Failure} */ t) => t.file === f.file && (!f.name || t.name === f.name),
    )
  );
}

/**
 * The trunk comparison's run when blame gave the branch a failing test that run ran and
 * passed on the trunk's tip (RISA-3845), else null: a sync of that tip can't fix it, so
 * land refuses at once instead of RISA-1691's sync. A test file the trunk lacks (absent)
 * and a job with no file didn't run there; no usable comparison, no run.
 * @param {Blamed | null} blamed
 * @returns {string | null}
 */
export function trunkPassed(blamed) {
  if (!blamed || blamed.code !== 2 || blamed.trunkRunId == null || blamed.trunkRunId === "") return null;
  return blamed.split.branch.some((f) => f.file && !f.absent) ? String(blamed.trunkRunId) : null;
}

/**
 * @typedef {{ code: number, split: import("./blame.mjs").Split, ids: Map<string, string>,
 *   failures?: { setup?: { job: string, step: string }[] }, runId?: number | string,
 *   trunkRunId?: number | string | null }} Blamed
 *   `failures.setup` and `runId` (splitAgainstDev's) name a code 4's setup failures;
 *   `trunkRunId` is the trunk comparison's run, when one was usable
 * @param {{ verdict: any, tier: string, branch: string, touched: string[], blamed?: Blamed | null, fixes?: string[] }} request
 * @returns {{ land: boolean, code: number, lines: string[], fileFlakes: boolean }}
 */
export function decideGate({ verdict, tier, branch, touched, blamed = null, fixes = [] }) {
  const retry = `${toolCmd.prd} ci run ${tier} --ref ${branch} --wait`;
  const refuse = (/** @type {number} */ code, /** @type {string[]} */ lines) => ({
    land: false,
    code,
    lines,
    fileFlakes: false,
  });
  const land = (/** @type {string[]} */ lines) => ({
    land: true,
    code: CODE.land,
    lines: [...lines, ...timeWarnings(verdict)],
    fileFlakes: (verdict.flaky ?? []).length > 0,
  });
  const names = (/** @type {import("./blame.mjs").Failure[]} */ list) => list.map((f) => `  ${label(f)}`);
  // A second land on the same tip reads the same verdict, so a branch refusal says how to get a fresh one (RISA-2382).
  const fresh = `if these are flakes, a fresh run of the tip: ${retry}; the gate reads the newest verdict`;

  if (kindOf(verdict) === "green") return land([`green at ${verdict.ranTier}`]);
  if (verdict.kind === "infra")
    return refuse(CODE.infra, [`infra: the run died before its tests. Retry: ${retry}`]);
  if (!["flake", "file", "brake"].includes(verdict.kind))
    return refuse(CODE.unknown, [`an unknown verdict (${verdict.kind}). Retry: ${retry}`]);

  const ownFlakes = touchedFlakes(verdict, touched);
  if (ownFlakes.length)
    return refuse(CODE.branch, ["flaky in files this branch touched:", ...names(ownFlakes), fresh]);
  if (verdict.kind === "flake") return land(["flake: none in this branch's files; filed after the merge"]);

  if (!blamed) return refuse(CODE.unknown, [`${verdict.kind}: blame could not run. Retry: ${retry}`]);
  const { split, ids } = blamed;
  if (blamed.code === 2)
    return refuse(CODE.branch, ["this branch's failures:", ...names(split.branch), fresh]);
  // Exit 4 is only a job that failed in its setup step: name it and its rerun (RISA-3685).
  if (blamed.code === 4)
    return refuse(CODE.infra, [
      ...(blamed.failures?.setup ?? []).map(({ job, step }) => setupLine(job, step, blamed.runId)),
      `then a fresh run of the tip: ${retry}`,
    ]);
  if (blamed.code !== 0 || !split.dev.length)
    return refuse(CODE.unknown, [
      `${verdict.kind}: blame can't say whose these are, so they aren't dev's${split.unknown.some((f) => f.passedOnTrunk) ? "; one clean trunk run can't clear a flake" : ""}. Retry: ${retry}`,
      ...names(split.unknown),
    ]);
  const unfiled = split.dev.filter((f) => !ids.get(f.key));
  if (unfiled.length)
    return refuse(CODE.unknown, ["dev's failures that have no backlog item:", ...names(unfiled)]);
  const open = split.dev.filter((f) => branchBrake(verdict, f) && !fixes.includes(`${ids.get(f.key)}`));
  if (open.length)
    return refuse(CODE.brake, [
      "a brake on dev; a landing that fixes it passes --fixes <item>:",
      ...open.map((f) => `  ${label(f)} (${ids.get(f.key)})`),
    ]);
  return land([`${verdict.kind}: every failure is dev's`, ...names(split.dev)]);
}
