#!/usr/bin/env node
// The program of what a landing is refused for before any gate (land-preconditions.ts has the
// refusals and their order): it reads each fact where it is asked. land.sh starts it by run_phase:
//
//   first       before the drift is judged
//   last        after it
//   path        a hotfix with no --pr and no --local: who chooses, by its session's record
//   finish      the plan's finish, just before a plan's merge
//
//   node landing/land-preconditions-acts.ts first|last|path|finish --out <file> --branch <b>
//       --main <checkout> --loops <its .loops> --trunk <t> --base <the trunk as the landing sees it>
//       --worktree <the branch's> --skeptic-dir <d> [--force] [--by-user] [--skeptic <id>]…
//       [--ref <what git reads of it: a landing's own branch>] [--home <the builder's worktree>]
//       first: [--pr], a landing by PR; its go names the branch's `row`, `row_why` and `codex_off`
//       last: [--tier <t>] [--why <reason>]
//
// The config is the environment's. What pr.sh and ready.sh share with a landing (the tier's proposal, the
// merge the doc budget measures, the trunk's brake) is still the shell's: a child that sources it runs it.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

import { loadConfig } from "../config/config.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { isMain } from "../shared/is-main.mjs";
import { run as crossGate } from "./cross-gate.ts";
import { codeRow } from "./code-row.ts";
import { codexFor } from "./codex-types.ts";
import { brakeFacts, devBrake, verdictSays } from "./dev-brake.ts";
import { askFence, said } from "./fence-word.ts";
import { main as journalCommand } from "./land-journal.ts";
import {
  type Finish,
  type Landing,
  finishAnswer,
  firstPreconditions,
  hotfixPath,
  lastPreconditions,
} from "./land-preconditions.ts";
import { hotfixRecord } from "./land-target.ts";
import { type PhaseResult, writePhase } from "./phase-result.ts";
import { exitOf, gitIn, trimmed } from "./phase-run.ts";
import { codexOffBy } from "./review-need.ts";
import { type Where, lib as shell, libQuiet as shellQuiet } from "./shell-lib.ts";
import { wordFor } from "./skeptic-word.ts";

const HERE = import.meta.dirname;

type Options = {
  branch: string;
  /** what git reads of it: a landing's own branch (landing-tree.ts), else the name */
  ref: string;
  /** the builder's worktree, which holds the plan; `worktree` may be the landing's */
  home: string;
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
  pr: boolean;
};

const say = (line: string) => console.log(line);
const warn = (line: string) => console.error(line);
const once = <T>(read: () => T) => {
  let kept: { value: T } | null = null;
  return () => (kept ??= { value: read() }).value;
};

export async function runPreconditions(stage: string, o: Options): Promise<PhaseResult> {
  if (stage === "path") {
    const session = basename(o.worktree);
    return hotfixPath(session, hotfixRecord(session, o.main));
  }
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
    home: o.home,
    ref: o.ref,
    hasWorktree: existsSync(o.worktree),
    ...{ force: o.force, byUser: o.byUser },
  };
  const git = gitIn(o.main);
  const ask = gitIn(o.main, "ignore");

  const where: Where = { main: o.main, loops: o.loops, branch: o.branch, base: o.base };
  const lib = (body: string, ...words: string[]) => shell(where, body, ...words);

  const skepticWord = (tip: string) =>
    wordFor(
      { ...{ action: "force", tip, because: "", risa, say }, byUser: o.byUser, skeptics: o.skeptics },
      { dir: o.skepticDir, topic, base: o.base, main: o.main },
    );

  const finishPlan = ({ branch, check }: { branch: boolean; check: boolean }): Finish =>
    lib(
      `source "$loops_lib_dir/backlog-config.sh"
backlog_config "$loops_lib_dir/.." || exit 2
cd "$main" && exec node "$loops_lib_dir/commands/plan-finish-front.ts" "$@" 2>&1`,
      ...[topic, "--repo", o.main, "--trunk", o.base, "--skeptic-dir", o.skepticDir],
      ...(branch ? ["--branch", o.branch] : []),
      ...(check ? ["--check"] : []),
    );

  const fence = () => askFence({ ...o, prd: l.kind === "prd", wait: false, skipped: "", say });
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
          const changes = gitIn(o.worktree)("status", "--porcelain");
          return changes === null ? null : changes !== "";
        },
        crossGate: () =>
          said(() => crossGate(["check", "--branch", o.branch, "--ref", o.ref, "--main", o.main])),
        fence,
        noWorkflow: () => lib('no_ci_workflow "$main" "$drift_ref" "$1"', o.ref).code === 0,
        propose() {
          const r = lib('propose_tier "$drift_ref" "$1" "$2" "$branch"', o.ref, o.tier);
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
    const all = ask(...head, o.ref);
    const hasBranch = all !== null || ask("rev-parse", "--verify", "--quiet", o.ref) !== null;
    const [gitDir = "", ref = ""] = (all ?? (hasBranch ? ask(...head) : null) ?? "").split("\n");
    return { hasBranch, gitDir, ref };
  });
  const hook = config.hooks?.docBudget;
  // What the branch's reviews hang on, read once a landing: its row, and whether its PR asks Codex.
  const reviewers = () => {
    const shown = () => shellQuiet(where, 'cd "$main" && backlog_run prd show "$1" --json', topic);
    const { row, why } = l.kind === "prd" ? codeRow(topic, shown()) : { row: "" as const, why: "" };
    const kind = l.kind === "prd" ? "prd" : "hotfix";
    const asked = o.pr ? codexFor(kind, row, config, loadMachineConfig()) : null;
    // What the change is turns it off too, whatever its type asks (RISA-5872).
    const byChange = () => {
      try {
        return codexOffBy(o.main, o.base, o.ref);
      } catch {
        // fallback: git has said why on stderr; a change it can't read is Codex's to review
        return "";
      }
    };
    return { row, row_why: why, codex_off: asked ? (asked.on ? byChange() : asked.why) : "" };
  };
  const answer = firstPreconditions(l, {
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
      lib('cd "$main" && backlog_run plans status "$1" --dir "$2" 2> /dev/null', topic, o.home).out,
    commits: once(() => {
      const count = git("rev-list", "--count", `${o.base}..${o.ref}`);
      return count === null ? null : Number(count);
    }),
    finishPlan,
    budget: hook
      ? {
          synced: () => git("merge-base", "--is-ancestor", o.base, o.ref) !== null,
          merge: () => lib('budget_merge "$1" "$drift_ref" || true', o.ref).out,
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
    authorize: () => skepticWord(git("rev-parse", o.ref) ?? ""),
    brake() {
      const trunkTip = git("rev-parse", o.base) ?? "";
      const read = devBrake(trunkTip, brakeFacts({ ...where, trunk: o.trunk }));
      if (read.why) return { known: read.why };
      const tip = git("rev-parse", o.ref) ?? "";
      const ci = spawnSync("node", [join(HERE, "../../ci/ci.mjs"), tip], { cwd: o.main, encoding: "utf8" });
      if (verdictSays(exitOf(ci), ci.stdout ?? "", tip) === "brake")
        return { known: `CI reads a brake on ${o.branch}'s tip ${tip.slice(0, 8)}` };
      return read.unread ? { unread: read.unread } : null;
    },
    say,
    warn,
  });
  if (answer.outcome !== "go" || answer.values?.ended || l.kind === "plan") return answer;
  return { ...answer, values: { ...answer.values, ...reviewers() } };
}

if (isMain(import.meta.url)) {
  const text = { type: "string", default: "" } as const;
  const flag = { type: "boolean", default: false } as const;
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      ...{
        out: text,
        branch: text,
        ref: text,
        home: text,
        main: text,
        loops: text,
        trunk: text,
        base: text,
        worktree: text,
      },
      ...{ "skeptic-dir": text, tier: text, why: text },
      ...{ force: flag, "by-user": flag, pr: flag },
      skeptic: { type: "string", multiple: true, default: [] },
    },
  });
  const at = { ref: v.ref || v.branch, home: v.home || v.worktree };
  const o = { ...v, ...at, skepticDir: v["skeptic-dir"], byUser: v["by-user"], skeptics: v.skeptic };
  writePhase(v.out, await runPreconditions(positionals[0] ?? "", o));
}
