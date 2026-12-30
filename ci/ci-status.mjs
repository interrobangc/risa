// ci-status.mjs: part of `ci` (ci.mjs has the map). `ci status`: each
// branch's latest whole-tier verdict for `status`, through the status
// cache, short when GitHub is away.
import { branchKinds } from "../loops/config/config.ts";
import { EXIT, RUNS_CACHE, RUN_FIELDS, WORKFLOW_NAME } from "./ci-io.mjs";
import { readVerdict } from "./ci-runs.mjs";
import { ciTiers } from "./tier-data.mjs";

/**
 * @typedef {import("./ci-io.mjs").Io} Io
 * @typedef {import("./ci-io.mjs").Run} Run
 * @typedef {import("./ci-io.mjs").Cache} Cache
 */

/** `status` redraws every 5 s: GitHub is asked at most this often, and never for longer. */
const STATUS_TTL_MS = 30_000;
/**
 * How long the list serves the same branches at the same tips with none of their runs going
 * (RISA-4593): only a run asked for since could change it, and this machine's own drop it (forgetRuns).
 */
const STATUS_SAME_TIPS_MS = 120_000;
const STATUS_TIMEOUT_MS = 10_000;

/** A cached JSON file, or null when it's missing or broken. */
function cachedJson(/** @type {Cache | undefined} */ cache, /** @type {string} */ name) {
  try {
    return JSON.parse(cache?.read(name) ?? "null");
  } catch {
    // fallback: a broken cache entry is no entry: GitHub is asked again
    return null;
  }
}

/**
 * `ci status`: one line per branch with a whole-tier verdict. One `gh run list`,
 * cached; verdicts cached by run and attempt. Prints nothing when GitHub is away.
 * SWEEP is told of the trunk's newest whole-tier verdict until it says it was done with it, once
 * a verdict; with none, nothing is swept or remembered as swept.
 * @param {string[]} branches
 * @param {Io} io
 * @param {(verdict: any) => boolean} [sweep]
 */
export function ciStatus(branches, io, sweep) {
  const cache = io.cache?.();
  const start = io.now();
  const wanted = [...new Set(branches)];
  // Every local branch's tip from one git; a branch it doesn't list is asked for alone.
  const heads = new Map(
    io
      .git(["for-each-ref", "--format=%(refname:lstrip=2) %(objectname)", "refs/heads"])
      .out.split("\n")
      .map((l) => /** @type {[string, string]} */ (l.split(" "))),
  );
  const tips = wanted.map((b) => `${b} ${heads.get(b) ?? ""}`).join("\n");
  const names = new Set(wanted.map((b) => b.replaceAll("/", "-")));
  const nameOf = (/** @type {Run} */ x) => ciTiers().parseCiRef(x.headBranch ?? "")?.name ?? "";
  const held = cachedJson(cache, RUNS_CACHE);
  const settled =
    held?.tips === tips &&
    !held.runs.some((/** @type {Run} */ x) => x.status !== "completed" && names.has(nameOf(x)));
  const ttl = settled ? STATUS_SAME_TIPS_MS : STATUS_TTL_MS;
  /** @type {Run[] | null} */ let runs = held && start - held.at < ttl ? held.runs : null;
  if (!runs) {
    const r = io.gh(["run", "list", "--limit", "100", "--json", RUN_FIELDS], STATUS_TIMEOUT_MS);
    if (!r.ok) return EXIT.green;
    try {
      runs = /** @type {Run[]} */ (JSON.parse(r.out || "[]")).filter((x) => x.workflowName === WORKFLOW_NAME);
    } catch {
      return EXIT.green;
    }
    cache?.write(RUNS_CACHE, JSON.stringify({ at: start, tips, runs }));
  }
  /** @type {string[]} */ const lines = [];
  const { trunk } = branchKinds();
  for (const branch of wanted) {
    const name = branch.replaceAll("/", "-");
    const ours = /** @type {Run[]} */ (runs)
      .filter((x) => nameOf(x) === name)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const done = ours.find((x) => x.status === "completed" && x.conclusion !== "cancelled");
    const going = ours.some((x) => x.status !== "completed") ? " (a run is going)" : "";
    if (!done) {
      if (going) lines.push(`  ${branch}: running`);
      continue;
    }
    const slot = `v-${done.databaseId}-${done.attempt ?? 1}.json`;
    // The trunk verdict's sweep, tracked apart from the verdict (RISA-1157): `{ done: true }`
    // once it is done, else the verdict to retry with.
    const sweepSlot = `sweep-${done.databaseId}-${done.attempt ?? 1}.json`;
    const sweeps = branch === trunk && !!sweep;
    const sweepWith = (/** @type {any} */ full) => {
      const swept = sweep?.(full);
      cache?.write(sweepSlot, JSON.stringify(swept ? { done: true } : { verdict: full }));
    };
    let v = cachedJson(cache, slot);
    const left = STATUS_TIMEOUT_MS - (io.now() - start);
    if (!v && left > 0) {
      const read = readVerdict(io, done.databaseId, left);
      if (read && !read.narrowed && !read.forcedFlake) {
        v = { kind: read.kind, tier: read.tier, commit: read.commit };
        cache?.write(slot, JSON.stringify(v));
        if (sweeps) sweepWith(read);
      }
    } else if (v && sweeps) {
      const pending = cachedJson(cache, sweepSlot);
      if (!pending?.done) {
        const full = pending?.verdict ?? (left > 0 ? readVerdict(io, done.databaseId, left) : null);
        if (full) sweepWith(full);
      }
    }
    if (!v) lines.push(`  ${branch}: unknown (no verdict read)${going}`);
    else {
      const tip = heads.get(branch) ?? io.git(["rev-parse", "--verify", "--quiet", `${branch}^{commit}`]).out;
      const stale = tip && tip !== v.commit ? ", not the tip" : "";
      lines.push(`  ${branch}: ${v.kind} · ${v.tier} · ${String(v.commit).slice(0, 8)}${stale}${going}`);
    }
  }
  if (lines.length) for (const line of ["CI (latest whole-tier verdicts)", ...lines]) io.log(line);
  return EXIT.green;
}
