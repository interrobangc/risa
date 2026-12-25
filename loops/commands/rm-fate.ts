// rm-fate.ts: what becomes of a branch once commands/rm.sh has removed its worktree (build's branchFate and
// originFate, build/rm-rules.ts): kept, with why, or deleted, origin's leftover too when its tip is merged or the
// same commit. Then
// a finished topic's row rm couldn't mark done ends rm non-zero (rowLeftRefusal).
//
// It reads git when a rule asks, deletes what the rule says, and prints rm's last lines. Exits 0; 1 for a row
// left, and when it fails itself; git's own exit when the branch's deletion fails (it ended the script too).
//
// CLI (commands/rm.sh's, and rm-steps.ts runs it in its own process for a slice; never through bin/risa):
//   node rm-fate.ts --main <main> --name <name> --branch <b> --parent <its parent> [--gone 1]
//     [--detached-plan <topic>] [--keep 1] [--row-left 1] [--parked <topic>] [--drop-tail empty|plan]
//     [--tail-n <commits>] [--mark-done <topic>] [--flags <its flags>] [--ends-record <record>]
//     [--hold <pid> --dir <worktree>]   the landings' tree rm held until now, let go
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { rmRules } from "../build/door.ts";
import { toolCmd } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";
import { git, merged, message } from "./rm-read.ts";

const require = createRequire(import.meta.url);
const landing = (): typeof import("../landing/door.ts") => require("../landing/door.ts");

/** The flags as given: each `--key value`. */
export type FateAsked = Record<string, string | undefined>;

/** origin's leftover of a merged branch: gone when its tip is merged too. */
function originOf(main: string, branch: string, parent: string, was: string) {
  const tip =
    (git(main, "ls-remote", "--heads", "origin", `refs/heads/${branch}`) ?? "").split("\t")[0] ?? "";
  const fate = rmRules().originFate({
    branch,
    parent,
    tip,
    // Within the removed tip: its commit or an earlier one of it (a commit origin alone has isn't an ancestor).
    same: !!tip && !!was && (tip === was || merged(main, tip, was)),
    tipMerged: () => merged(main, tip, parent),
  });
  if (!fate) return;
  if (fate.act === "keep") return console.log(fate.says);
  const pushed = spawnSync("git", ["-C", main, "push", "--quiet", "origin", "--delete", branch], {
    stdio: ["ignore", "inherit", "ignore"],
  });
  if (pushed.status === 0) console.log(fate.said);
  else console.error(fate.failed);
}

/** The branch's fate carried out and said, then the row left: the exit rm ends with. */
export function runFate(a: FateAsked): number {
  const { main = "", name = "", branch = "", parent = "" } = a;
  const rules = rmRules();
  const fate = rules.branchFate({
    name,
    branch,
    parent,
    gone: !!a.gone,
    detachedPlan: a["detached-plan"] ?? "",
    keep: !!a.keep,
    rowLeft: !!a["row-left"],
    parked: a.parked ?? "",
    dropTail: a["drop-tail"] ?? "",
    tailN: a["tail-n"] ?? "0",
    // Today's words, whatever folder the project keeps its plans in.
    planName: `plans/${a["mark-done"] ?? ""}-plan.md`,
    merged: () => merged(main, branch, parent),
  });
  // The local tip, read before the branch goes: origin's copy at the same commit goes with it.
  const was =
    fate.act === "delete"
      ? (git(main, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`) ?? "")
      : "";
  if (fate.act === "delete") {
    // First, while the branch still says what it holds: what only a landing's branch has is never dropped.
    const { dropLandingRef, landingRef } = landing();
    const { kept, why } = dropLandingRef(main, branch, parent);
    if (kept)
      console.log(
        why || `Kept ${landingRef(branch)}: commits of a landing that neither ${branch} nor ${parent} holds`,
      );
    const gone = spawnSync("git", ["-C", main, "branch", "-D", branch], {
      stdio: ["ignore", "ignore", "inherit"],
    });
    if (gone.status !== 0) return gone.status ?? 1;
  }
  console.log(fate.says);
  if (fate.act === "delete" && fate.origin) originOf(main, branch, parent, was);
  // The tool's names are read only for a row left, as the script read them in its two lines: a config that
  // won't load is then no failure of a fate already carried out.
  if (!a["row-left"]) return 0;
  const left = rules.rowLeftRefusal({
    name,
    main,
    rowLeft: true,
    markDone: a["mark-done"] ?? "",
    flags: a.flags ?? "",
    endsRecord: a["ends-record"] ?? "",
    prdCmd: toolCmd.prd,
    backlogCmd: toolCmd.backlog,
  });
  if (left) console.error(left);
  return left ? 1 : 0;
}

/** What is said when the fate itself fails. */
export const fateFailed = (e: unknown): string =>
  `rm: the branch's fate wasn't decided (${message(e)}); the worktree is gone, the branch is left as it is`;

/** `--key value` pairs; an unknown shape throws. */
export function parseFate(args: string[]): FateAsked {
  const asked: FateAsked = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    const value = args[i + 1];
    if (!key?.startsWith("--") || value === undefined) throw new Error(`rm-fate: bad argument ${key ?? ""}`);
    asked[key.slice(2)] = value;
  }
  for (const need of ["main", "name"]) if (!asked[need]) throw new Error(`rm-fate: --${need} is needed`);
  return asked;
}

if (isMain(import.meta.url)) {
  try {
    const asked = parseFate(process.argv.slice(2));
    try {
      process.exitCode = runFate(asked);
    } finally {
      const { main = "", dir = "", hold } = asked;
      if (hold) landing().releaseTree(main, dir, Number(hold));
    }
  } catch (e) {
    console.error(fateFailed(e));
    process.exitCode = 1;
  }
}
