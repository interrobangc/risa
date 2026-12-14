// checks/new-modules.ts: the module-kind check (RISA-2459). New code under loops/ is
// TypeScript: a non-test .mjs file a change adds there fails it. Existing .mjs files,
// edits to them and renames of them are left alone, like the line check
// (line-limit.ts); tests (*.test.mjs, scratch ones included) stay .mjs for now.
// A door (DOORS) is allowed: a short .mjs left at a converted module's old path, which the
// check reads as an existing file.
//   node loops/checks/new-modules.ts
//     HEAD against its merge-base with origin/main, else main (one skip line with
//     neither). Exit 1 on a failure, 2 when git fails.
import { execFileSync } from "node:child_process";
import { isMain } from "../shared/is-main.mjs";
import { firstRef } from "./git-refs.ts";

/**
 * The .mjs paths that stay once their module is a .ts (mjs-to-ts), each a door to it, not a
 * module still to convert. `node_modules`: run or imported from a project's node_modules, so it
 * loads the ts hook first. `release`: another release of Risa starts it by this path.
 */
export const DOORS: Readonly<Record<string, { kind: "node_modules" | "release"; why: string }>> =
  Object.freeze({
    "loops/check-plan.mjs": { kind: "node_modules", why: "CT runs it from node_modules" },
    "loops/tooling-lint.mjs": { kind: "node_modules", why: "CT runs it from node_modules" },
    "loops/tooling-tests.mjs": { kind: "node_modules", why: "CT runs it from node_modules" },
    "loops/project-check.mjs": { kind: "node_modules", why: "a module CT runs from node_modules reaches it" },
    "loops/time-gate.mjs": { kind: "node_modules", why: "a module CT runs from node_modules reaches it" },
    "loops/docs-budget.mjs": { kind: "node_modules", why: "CT runs it from node_modules" },
    "loops/tooling-record.mjs": {
      kind: "node_modules",
      why: "ci/ci-runs.mjs, a package export CT imports, reaches it through loops/dispatch/job.mjs",
    },
    "ci/ci-runs.mjs": {
      kind: "node_modules",
      why: "a package export CT imports; it loads the hook before its other imports",
    },
    "ci/tier-data.mjs": {
      kind: "node_modules",
      why: "a package export CT can import; it loads the hook before its other imports",
    },
    "loops/machine.mjs": {
      kind: "release",
      why: "an older release's install runs the new release's machine.mjs check",
    },
    "loops/dispatch.mjs": {
      kind: "release",
      why: "an older dispatcher restarts through <root>/loops/dispatch.mjs",
    },
    "loops/cost/usage.mjs": {
      kind: "release",
      why: "Claude's status line and stop hook run this path with plain node (context-settings.json)",
    },
    "loops/config/host.mjs": {
      kind: "release",
      why: "bin/risa and lib.sh's use_node run `host.mjs node-dir` on a Node too old to strip types, to find nvm's Node",
    },
  });

/** git ARGS in REPO, its stdout; throws on a failure. */
const git = (repo: string, args: string[]): string =>
  execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });

/** Whether PATH is a module the check refuses when new: a non-test .mjs under loops/. */
export const refused = (path: string): boolean =>
  path.startsWith("loops/") && path.endsWith(".mjs") && !path.endsWith(".test.mjs");

/**
 * The .mjs modules added under loops/ between BASE and HEAD, in git's order. A rename
 * (git's -M) is an existing file, not a new one; so is a module moved with a short door
 * left at its old path, which git sees only when -B first splits the rewritten old file.
 */
export function newMjsModules({ repo, base, head }: { repo: string; base: string; head: string }): string[] {
  const out = git(repo, ["diff", "--name-only", "-z", "-B", "-M", "--diff-filter=A", base, head]);
  return out.split("\0").filter(refused);
}

/** The check: HEAD against the trunk's merge-base in the current checkout. */
const runCheck = (): number => {
  const repo = process.cwd();
  const trunk = firstRef(repo, ["origin/main", "main"]);
  if (!trunk) {
    console.log("modules check: skipped, no origin/main or main to compare HEAD with");
    return 0;
  }
  const base = git(repo, ["merge-base", trunk, "HEAD"]).trim();
  const found = newMjsModules({ repo, base, head: "HEAD" });
  for (const path of found) console.log(`${path}: a new .mjs module; new modules are .ts (tests stay .mjs)`);
  if (!found.length) console.log("modules check: no new .mjs module under loops/");
  return found.length ? 1 : 0;
};

if (isMain(import.meta.url)) {
  let code;
  try {
    code = runCheck();
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    console.error(`modules check: git failed: ${String(err.stderr || err.message || "").trim()}`);
    code = 2;
  }
  process.exit(code);
}
