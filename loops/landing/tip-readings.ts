// A landing's checkout, its records and its place in the queue, read as the judge, the sync and the gate
// of its tip ask for them (tip-judge.ts, tip-sync.ts, tip-gate.ts); tip-acts.ts is their program.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { loadConfig } from "../config/config.ts";
import { ciListPaths, driftSkipped } from "./ci-paths.ts";
import { type Brake, brakeFacts, devBrake } from "./dev-brake.ts";
import { devBrought } from "./dev-brought.ts";
import { tailOf } from "./landed-slices.ts";
import { exitOf, gitIn, runHeard, trimmed } from "./phase-run.ts";
import type { Row } from "./pr-ready.ts";
import { type Where, lib } from "./shell-lib.ts";
import { type Brought, type EntryFacts, type Tip, type TipState, broughtSays } from "./tip-judge.ts";
import type { SyncFacts } from "./tip-sync.ts";
import { conflictedFiles, syncClash, trialMerge } from "./trial-merge.ts";
import { nothingToReview } from "./review-need.ts";
import { docsOnly, must, takenListsMoved, trunkDrift } from "./trunk-drift.ts";

const HERE = import.meta.dirname;
export const QUEUE = join(HERE, "land-queue-cli.ts");
const SKEPTIC = join(HERE, "land-skeptic.ts");

export const say = (line: string) => console.log(line);
export const warn = (text: string) => console.error(text);

/** What tip-acts.ts is told (its header says of each). */
export type Options = {
  state: string;
  fresh: boolean;
  /** the branch's name: what the queue, the journal, the records and GitHub know it by */
  branch: string;
  /** what git reads of it, pushes and merges: a landing's own branch (landing-tree.ts), else the name */
  ref: string;
  /** the builder's worktree, whose git folder holds the check records; `worktree` may be the landing's */
  home: string;
  what: string;
  path: string;
  main: string;
  loops: string;
  worktree: string;
  trunk: string;
  base: string;
  docs: string;
  "skeptic-dir": string;
  row: string;
  fixes: string;
  force: boolean;
  "by-user": boolean;
  queue: boolean;
  "queue-id": string;
  "keep-file": string;
  tier: string;
  /** the user's order on which a recorded full check stands in for a run GitHub refused (local-check.ts) */
  "local-check": string;
  again: boolean;
  hot: string;
  reason: string;
  tooling: boolean;
  reruns: string;
  /** a flake's run, whose one rerun is due */
  rerun: string;
  /** the branch's changed files as land.sh read them, and the refs it read them at */
  changed: string;
  "changed-at": string;
  /** the landing check's skip, said already */
  skipped: string;
  /** the tip the gate passed */
  gated: string;
  sha: string;
};

/** The landing's checkout and its records, read for the judge, the sync and the gate alike. */
export function readings(o: Options, state: TipState) {
  const { config } = loadConfig();
  const { prefixes } = config.branches;
  const kind = o.branch.startsWith(prefixes.prd)
    ? "prd"
    : o.branch.startsWith(prefixes.hotfix)
      ? "hotfix"
      : "plan";
  const l: Tip = {
    ...{ branch: o.branch, what: o.what, topic: o.branch.slice(o.branch.indexOf("/") + 1), kind },
    ...{ path: o.path === "pr" ? "pr" : "local", trunk: o.trunk, base: o.base, main: o.main },
    ...{ worktree: o.worktree, home: o.home, risa: config.tool.prd, row: o.row as Row, force: o.force },
    ...{ byUser: o["by-user"], fixes: o.fixes, onlySynced: process.env.RISA_UNSYNCED === "off" },
  };
  const git = gitIn(o.main);
  const ask = gitIn(o.main, "ignore");
  const where: Where = { main: o.main, loops: o.loops, branch: o.branch, base: o.base };
  const lists = ciListPaths(config);
  const skipped = driftSkipped(config);
  const tip = () => must(git, "rev-parse", o.ref);
  const inWorktree = gitIn(o.worktree);
  const brakes = brakeFacts({ ...where, trunk: o.trunk });
  const broughtBy = (dev: string, skipRetest = config.landing?.skipRetest === true): Brought => {
    try {
      return broughtSays(devBrought(o.main, dev, o.ref), skipRetest);
    } catch (e) {
      // fallback: said as a trunk git couldn't compare, so only a sync lands it
      warn(`dev-brought: ${(e as Error).message}`);
      return broughtSays(null);
    }
  };
  /** `land-skeptic.ts code` on TIP: its exit and line; its warnings, a crash's word among them, on stderr. */
  const reviewOf = (at: string, trunk: string) => {
    const words = ["--dir", o["skeptic-dir"], "--topic", l.topic, "--tip", at, "--trunk", trunk];
    if (l.path !== "pr") words.push("--docs", o.docs);
    const r = spawnSync("node", [SKEPTIC, "code", ...words, "--repo", o.main], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const [code, out, err] = [exitOf(r), trimmed(r.stdout), trimmed(r.stderr)];
    if (code < 2) {
      if (err) warn(err);
      return { code, out };
    }
    const said = err.split("\n");
    const crash = said.find((line) => line.includes("Error")) ?? said[0] ?? "";
    warn(
      `the entry carry check couldn't run (landing/land-skeptic.ts code crashed, exit ${code}: ${out.split("\n")[0] || "no output"}${crash && `; stderr: ${crash}`}); the queue head's code review gate judges it`,
    );
    return { code, out };
  };

  const onlyDocs = () => docsOnly(git, o.base, o.ref, o.docs);
  const facts: EntryFacts & SyncFacts = {
    state,
    hasWorktree: () => existsSync(o.worktree),
    docsOnly: onlyDocs,
    // A local landing asks for its code review as it always has: what a change is decides a PR's (RISA-5872).
    noneOwed: () => (l.path === "pr" ? nothingToReview(o.main, o.base, o.ref) : onlyDocs()),
    tail() {
      try {
        return tailOf(o.main, o.ref, o.trunk, l.topic).kind;
      } catch {
        // fallback: the refusal then names the command that puts the worktree back
        return "";
      }
    },
    keepPlace() {
      if (!o["queue-id"]) return "";
      const words = ["keep", "--id", o["queue-id"], "--file", o["keep-file"]];
      const r = spawnSync("node", [QUEUE, ...words], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      return r.status === 0 ? trimmed(r.stdout) : "";
    },
    refs: () => (ask("rev-parse", o.base, o.ref) ?? "").split("\n").join(" "),
    trunkTip: () => must(git, "rev-parse", o.base),
    drifted: () => trunkDrift(git, o.ref, o.base, skipped).length > 0,
    listsMoved: () => takenListsMoved(ask, o.ref, o.base, lists),
    brought: () => broughtBy(o.base),
    merge: () => trialMerge(o.main, o.base, o.ref, lists, { settles: true }),
    brake: (sha, only): Brake => devBrake(sha, brakes, only),
    atTip: () => inWorktree("rev-parse", "HEAD") === tip(),
    isClean: () => inWorktree("status", "--porcelain") === "",
    ahead() {
      const origin = `origin/${o.trunk}`;
      const refs = [o.base];
      if (
        !o.base.startsWith("origin/") &&
        ask("fetch", "--quiet", "origin", o.trunk) !== null &&
        ask("rev-parse", "--verify", "--quiet", `refs/remotes/${origin}`) !== null
      )
        refs.push(origin);
      return refs.filter((ref) => ask("merge-base", "--is-ancestor", ref, o.ref) === null);
    },
    mergeOf: (ref) => trialMerge(o.main, ref, o.ref, lists, { settles: true }),
    conflicted: (ref) => conflictedFiles(o.main, ref, o.ref, lists, { settles: true }),
    round() {
      const words = ["--dir", o["skeptic-dir"], "--topic", l.topic, "--tip", tip(), "--repo", o.main];
      const r = spawnSync("node", [SKEPTIC, "round", ...words], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      return r.status === 0 ? trimmed(r.stdout) : "";
    },
    // Only where the tip's own review passes: a merge that stops, or a check that can't run, is the head's to judge.
    carries(ref) {
      const at = tip();
      if (reviewOf(at, o.base).code !== 0) return "";
      const tree = ask("merge-tree", "--write-tree", "--no-messages", o.ref, ref)?.split("\n")[0];
      if (!tree) return "";
      const by = { NAME: "risa", EMAIL: "risa@localhost" };
      const env = Object.fromEntries(
        Object.entries(by).flatMap(([key, value]) => [
          [`GIT_AUTHOR_${key}`, value],
          [`GIT_COMMITTER_${key}`, value],
        ]),
      );
      const made = spawnSync(
        "git",
        ["-C", o.main, "commit-tree", tree, "-p", at, "-p", ref, "-m", `land: trial merge of ${ref}`],
        { encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "ignore"] },
      );
      const trial = trimmed(made.stdout);
      if (made.status !== 0 || !trial) return "";
      const { code, out } = reviewOf(trial, ref);
      if (code !== 1) return "";
      if (!out) return "no code review it can name covers it";
      return out.replaceAll(trial, "<the synced tip>").replaceAll(trial.slice(0, 7), "the synced tip");
    },
    async sync() {
      // The launcher (bin/risa) runs the sync: it finds Node 24, and --no-pin keeps this release.
      const risa = join(HERE, "../../bin/risa");
      const { code, out } = await runHeard(risa, ["--no-pin", "sync", "--force"], { cwd: o.worktree });
      return { ok: code === 0, said: out };
    },
    clash: () => syncClash(ask, o.worktree, `${o.ref}..${o.base}`, prefixes.hotfix),
    tip: () => must(git, "rev-parse", "--short", o.ref),
    push() {
      // lib.sh's: a dropped connection is tried again, a rejection stops at once (RISA-3822).
      const push =
        'git_push_retry -C "$main" push --quiet origin "$1" && exit 0; printf "%s" "$push_err"; exit 1';
      const r = lib(where, push, `refs/heads/${o.ref}:refs/heads/${o.branch}`);
      return r.code === 0 ? "" : r.out || `exit ${r.code}`;
    },
    say,
    warn,
  };
  /** A conflict no list the branch only took explains; what a sync would settle is one here. */
  const conflictsWith = (dev: string) => trialMerge(o.main, dev, o.ref, lists, { settles: false }).conflicts;
  return { l, facts, git, where, config, broughtBy, conflictsWith, skipped, sha: tip };
}
export type Readings = ReturnType<typeof readings>;
