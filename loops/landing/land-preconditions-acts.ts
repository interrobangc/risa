#!/usr/bin/env node
// The program of what a landing is refused for before any gate (land-preconditions.ts has the
// refusals and their order): it reads each fact where it is asked. land.sh starts it by run_phase:
//
//   first       before the drift is judged
//   last        after it
//   authorize   whose word --no-review stands on, once Codex's state on the tip is known
//   fence       the landing check again, after a wait (the gate's, or the hub's)
//   finish      the plan's finish, just before a plan's merge
//
//   node landing/land-preconditions-acts.ts first|last|authorize|fence|finish --out <file> --branch <b>
//       --main <checkout> --loops <its .loops> --trunk <t> --base <the trunk as the landing sees it>
//       --worktree <the branch's> --skeptic-dir <d> [--force] [--by-user] [--skeptic <id>]…
//       last: [--tier <t>] [--why <reason>]
//       authorize: --action no-review --tip <sha> [--because <why>]
//       fence: [--wait] [--skipped <the skip already said>]
//
// The config is the environment's. What pr.sh and ready.sh share with a landing (the tier's proposal, the
// merge the doc budget measures, the trunk's brake) is still the shell's: a child that sources it runs it.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { loadConfig } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";
import { run as crossGate } from "./cross-gate.ts";
import { authorize } from "./land-authorize.ts";
import { run as landFence } from "./land-fence.ts";
import { main as journalCommand } from "./land-journal.ts";
import {
  type Finish,
  type Landing,
  fenceAnswer,
  finishAnswer,
  firstPreconditions,
  lastPreconditions,
} from "./land-preconditions.ts";
import { type PhaseResult, writePhase } from "./phase-result.ts";

const HERE = import.meta.dirname;
const LOOPS = join(HERE, "..");

type Options = {
  branch: string;
  main: string;
  loops: string;
  trunk: string;
  base: string;
  worktree: string;
  skepticDir: string;
  force: boolean;
  byUser: boolean;
  skeptics: string[];
  tier: string;
  why: string;
  action: string;
  tip: string;
  because: string;
  wait: boolean;
  skipped: string;
};

const trimmed = (s: string | null) => (s ?? "").replace(/\n+$/, "");
const say = (line: string) => console.log(line);
const warn = (line: string) => console.error(line);
/** A child's exit as a shell reads it: 128 + n for a signal, which is no answer of the child's own. */
const exitOf = (r: { status: number | null; signal: NodeJS.Signals | null }) =>
  r.status ?? (r.signal ? 128 + constants.signals[r.signal] : 127);
const once = <T>(read: () => T) => {
  let kept: { value: T } | null = null;
  return () => (kept ??= { value: read() }).value;
};

export async function runPreconditions(stage: string, o: Options): Promise<PhaseResult> {
  const { config } = loadConfig();
  const { prd: risa, backlog } = config.tool;
  const prefixes = config.branches.prefixes;
  const topic = o.branch.slice(o.branch.indexOf("/") + 1);
  const l: Landing = {
    ...{ branch: o.branch, topic, trunk: o.trunk, base: o.base, risa, backlog },
    kind: o.branch.startsWith(prefixes.prd)
      ? "prd"
      : o.branch.startsWith(prefixes.hotfix)
        ? "hotfix"
        : "plan",
    worktree: o.worktree,
    hasWorktree: existsSync(o.worktree),
    ...{ force: o.force, byUser: o.byUser },
  };
  // Null where git failed, its own words on stderr; `ask` is for a question whose no is an answer.
  const gitAt = (dir: string, args: string[], stderr: "inherit" | "ignore" = "inherit") => {
    const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", stderr] });
    return r.status === 0 ? trimmed(r.stdout) : null;
  };
  const git = (...args: string[]) => gitAt(o.main, args);
  const ask = (...args: string[]) => gitAt(o.main, args, "ignore");

  /** BODY in a shell that has lib.sh and unsynced.sh, as land.sh's own: $main, $branch and $drift_ref set, WORDS its arguments. */
  const lib = (body: string, ...words: string[]) => {
    const script = `set -euo pipefail
source "$1/shared/lib.sh"; source "$1/landing/unsynced.sh"
main=$2 loops=$3 branch=$4 drift_ref=$5; shift 5
${body}`;
    const own = [LOOPS, o.main, o.loops, o.branch, o.base];
    const r = spawnSync("bash", ["-c", script, "preconditions", ...own, ...words], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    });
    return { code: exitOf(r), out: trimmed(r.stdout) };
  };

  const skepticWord = (action: "force" | "no-review", tip: string, because: string) =>
    authorize({
      ...{ action, tip, because, risa, say },
      byUser: o.byUser,
      skeptics: o.skeptics,
      // land-skeptic.ts as a program: a crash in it is told from its no-go by its exit.
      ask() {
        const words = ["--dir", o.skepticDir, "--topic", topic, "--tip", tip, "--action", action];
        // A no-review go carries over a sync (land-skeptic.ts landCarriedGo; RISA-2534).
        if (action === "no-review") words.push("--trunk", o.base, "--repo", o.main);
        const ids = o.skeptics.flatMap((id) => ["--id", id]);
        const r = spawnSync("node", [join(HERE, "land-skeptic.ts"), "check", ...words, ...ids], {
          encoding: "utf8",
        });
        const code = r.status ?? 2;
        const err = r.stderr ?? "";
        // Its warnings name the cause of a no-go; a crash's one line goes in the refusal.
        if (code < 2) process.stderr.write(err);
        const lines = err.split("\n");
        const crash =
          code < 2 ? "" : (lines.find((line: string) => line.includes("Error")) ?? lines[0] ?? "");
        return { code, out: trimmed(r.stdout), crash };
      },
    });

  const finishPlan = ({ branch, check }: { branch: boolean; check: boolean }): Finish =>
    lib(
      `source "$loops_lib_dir/backlog-config.sh"
backlog_config "$loops_lib_dir/.." || exit 2
cd "$main" && exec node "$loops_lib_dir/commands/plan-finish-front.ts" "$@" 2>&1`,
      ...[topic, "--repo", o.main, "--trunk", o.base, "--skeptic-dir", o.skepticDir],
      ...(branch ? ["--branch", o.branch] : []),
      ...(check ? ["--check"] : []),
    );

  const fence = () =>
    fenceAnswer(
      l.kind === "prd"
        ? said(() =>
            landFence(["check", "--branch", o.branch, "--main", o.main, ...(o.wait ? ["--wait"] : [])]),
          )
        : { code: 0, out: "" },
      { force: o.force, byUser: o.byUser, skipped: o.skipped, say },
    );
  if (stage === "authorize") return skepticWord("no-review", o.tip, o.because);
  if (stage === "fence") return fence();
  if (stage === "finish") {
    const done = finishPlan({ branch: true, check: false });
    if (done.code === 0 && done.out) say(done.out);
    return finishAnswer(done);
  }
  if (stage === "last")
    return lastPreconditions(
      { ...l, tier: o.tier, why: o.why },
      {
        dirty() {
          const changes = gitAt(o.worktree, ["status", "--porcelain"]);
          return changes === null ? null : changes !== "";
        },
        crossGate: () => said(() => crossGate(["check", "--branch", o.branch, "--main", o.main])),
        fence,
        noWorkflow: () => lib('no_ci_workflow "$main" "$drift_ref" "$branch"').code === 0,
        propose() {
          const r = lib('propose_tier "$drift_ref" "$branch" "$1"', o.tier);
          const [tier = "", why = "", status = ""] = r.out.split("\n");
          return r.code === 0 ? { tier, why, status } : null;
        },
        say,
      },
    );
  if (stage !== "first") throw new Error(`land-preconditions: no stage ${stage}`);

  // The main checkout's git folder, the ref its HEAD is on and the branch, in one read (RISA-3465);
  // where that fails, the branch alone is what may be missing.
  const seen = once(() => {
    const head = ["rev-parse", "--absolute-git-dir", "--symbolic-full-name", "HEAD"];
    const all = ask(...head, o.branch);
    const hasBranch = all !== null || ask("rev-parse", "--verify", "--quiet", o.branch) !== null;
    const [gitDir = "", ref = ""] = (all ?? (hasBranch ? ask(...head) : null) ?? "").split("\n");
    return { hasBranch, gitDir, ref };
  });
  const hook = config.hooks?.docBudget;
  return firstPreconditions(l, {
    journal() {
      let err = "";
      const code = journalCommand(["has", "--branch", o.branch, "--root", o.loops], {
        out: () => {},
        err: (s) => void (err += `${s}\n`),
      });
      return code === 0 ? "held" : code === 1 ? "none" : { unread: trimmed(err) || `exit ${code}` };
    },
    hasBranch: () => seen().hasBranch,
    mainHead: () => seen().ref,
    midMerge: () => existsSync(join(seen().gitDir, "MERGE_HEAD")),
    storePlans: config.inbox?.planning === true,
    planSaved: () =>
      lib('cd "$main" && backlog_run plans status "$1" --dir "$2" 2> /dev/null', topic, o.worktree).out,
    commits: once(() => {
      const count = git("rev-list", "--count", `${o.base}..${o.branch}`);
      return count === null ? null : Number(count);
    }),
    finishPlan,
    budget: hook
      ? {
          synced: () => git("merge-base", "--is-ancestor", o.base, o.branch) !== null,
          merge: () => lib("budget_merge || true").out,
          run(base, head) {
            const top = trimmed(
              spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout,
            );
            const words = ["land", base, "--head", head, "--repo", o.main];
            // Evaluated, as lib.sh's run_hook does, so one that can't be parsed exits as it does there; in a
            // shell of its own, with none of land.sh's names: one that reads them has failed, 127.
            const evaluated = `set -uo pipefail; c=$1; shift; eval "$c" '"$@"'`;
            const shell = ["-c", evaluated, "docBudget", hook, ...words];
            return exitOf(spawnSync("bash", shell, { cwd: top || o.main, stdio: "inherit" }));
          },
        }
      : null,
    authorize: () => skepticWord("force", git("rev-parse", o.branch) ?? "", ""),
    brake() {
      const trunkTip = git("rev-parse", o.base) ?? "";
      const read = lib('unsynced_dev_brake "$1"; printf "%s\\n" "$dev_brake" "$dev_brake_unread"', trunkTip);
      const [known = "", unread = ""] = read.out.split("\n");
      if (known) return { known };
      const tip = git("rev-parse", o.branch) ?? "";
      const ci = spawnSync("node", [join(HERE, "../../ci/ci.mjs"), tip], { cwd: o.main, encoding: "utf8" });
      const at = tip.slice(0, 8);
      if (ci.status === 1 && new RegExp(`^verdict: brake · [^ ]* · ${at} · `, "m").test(ci.stdout))
        return { known: `CI reads a brake on ${o.branch}'s tip ${at}` };
      if (read.code !== 0) return { unread: `reading it stopped (exit ${read.code})` };
      return unread ? { unread } : null;
    },
    say,
    warn,
  });
}

/** A gate's command in this process, its crash an exit past its refusal's. */
function said(run: () => { code: number; out: string }): { code: number; out: string } {
  try {
    const { code, out } = run();
    return { code, out: trimmed(out) };
  } catch (e) {
    return { code: 2, out: (e as Error).message };
  }
}

if (isMain(import.meta.url)) {
  const text = { type: "string", default: "" } as const;
  const flag = { type: "boolean", default: false } as const;
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      ...{ out: text, branch: text, main: text, loops: text, trunk: text, base: text, worktree: text },
      ...{ "skeptic-dir": text, tier: text, why: text, action: text, tip: text, because: text },
      ...{ skipped: text, force: flag, "by-user": flag, wait: flag },
      skeptic: { type: "string", multiple: true, default: [] },
    },
  });
  const o = { ...v, skepticDir: v["skeptic-dir"], byUser: v["by-user"], skeptics: v.skeptic };
  writePhase(v.out, await runPreconditions(positionals[0] ?? "", o));
}
