// ./tidy-cli.ts beside the one before its cut, each on a scratch repository of its own
// (../test-support/old-new-fixture.ts): the lists, the facts, a --yes, and every kind of act in its order. This
// part's evidence: the next part's PR removes it.
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { sides } from "../test-support/old-new-fixture.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";

vi.setConfig({ testTimeout: scaledWait(3 * BASE.testTimeout) });

// The main fixes-perf landed RISA-4746 on, the last to change tidy: no release holds it yet.
const TIDY = "commands/tidy-cli.ts";
// every-act.ts (laid down by its scenario) imports tidy; a --yes runs rm.sh, and its report ask-front.ts, by paths built at run time.
const both = sides("f63ca916b", [TIDY, "commands/rm.sh", "commands/ask-front.ts"]);
const env = { RISA_JOB_KEEP_DAYS: "" };
const OLD = new Date(Date.now() - 30 * 86400_000);
/** @typedef {import("../test-support/old-new-fixture.ts").Scratch} Scratch */

/** PATH, holding TEXT, a month old. @param {string} path @param {string} text */
const old = (path, text) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  for (const p of [path, join(path, "..")]) utimesSync(p, OLD, OLD);
};

/** A month's leftovers: a slice landed with its wave and one merged only, records, tickets, a loose file, a job. @param {Scratch} s */
const leftovers = ({ git, worktree, loops, root }) => {
  // This machine's own claudes work in none of these worktrees.
  writeFileSync(join(root, "bin/ps"), '#!/usr/bin/env bash\n/bin/ps "$@" | grep -v claude\n', {
    mode: 0o755,
  });
  git("branch", "prd/shelf");
  worktree("shelf", "wip", "prd/shelf");
  git("-C", join(loops, "shelf"), "switch", "-q", "prd/shelf");
  for (const n of ["1", "2", "3"]) {
    worktree(`shelf-${n}`, `slice/shelf/${n}`, "prd/shelf");
    git("-C", join(loops, `shelf-${n}`), "commit", "-q", "--allow-empty", "-m", `feat(shelf): ${n}`);
  }
  const merge = (/** @type {string} */ n) =>
    git("-C", join(loops, "shelf"), "merge", "-q", "--no-ff", "-m", `merge ${n}`, `slice/shelf/${n}`);
  merge("1");
  git("merge", "-q", "--no-ff", "-m", "land shelf", "prd/shelf");
  merge("2");
  git("branch", "slice/mill/1", "dev");
  git("branch", "wild", "slice/shelf/3");
  worktree("plan-mill", "plan/mill", "dev");
  const record = (/** @type {object} */ r) => JSON.stringify({ started: OLD.toISOString(), ...r });
  old(join(loops, ".sessions/plan-gone.json"), record({ name: "plan-gone", kind: "planner", pid: 999999 }));
  old(join(loops, ".sessions/prd-shelf.json"), record({ name: "prd-shelf", pid: 999999, headless: "true" }));
  old(join(loops, ".slots/4/name"), "gone-7\n");
  old(join(loops, ".browser-hangs/a.log"), "hung\n");
  old(join(loops, "notes.txt"), "loose\n");
  mkdirSync(join(loops, "strange"));
  old(join(root, "leases/check/1/name"), "pid=999999\nworktree=shelf-3\ncheck=pnpm check\n");
  const job = { id: "j-1", kind: "command", label: "j-1", state: "done", exit: 0, started: OLD.toISOString(), ended: OLD.toISOString() }; // prettier-ignore
  old(join(root, "jobs/j-1.json"), JSON.stringify(job));
  old(join(root, "jobs/j-1.log"), "output\n");
  old(join(root, "tmp/prd-gone/a"), "x");
};

// One finding of each kind and two of the once-only ones, the session's folder first; what an act starts only
// says its arguments.
const KINDS = ["session-tmp", "worktree", "record", "ended", "branch", "remote", "remote", "ci-ref", "quarantine", "quarantine", "slot", "lease", "test-db", "volume", "hang-log", "loose", "job", "archive", "registry-archive", "asks", "release", "unknown"]; // prettier-ignore
const everyAct = `import { existsSync } from "node:fs";
const at = new URL("./tidy-acts.ts", import.meta.url);
const { act } = await import(existsSync(at) ? at.href : new URL("./tidy-cli.ts", import.meta.url).href);
const of = (kind, i) => ({ kind, target: kind + "-" + i, why: "", ids: ["I-1"], paths: [], pid: 5, sha: "abc" });
const ask = [];
const failed = act(${JSON.stringify(KINDS)}.map(of), process.cwd(), ask);
console.log(JSON.stringify({ failed, ask }));
`;
/** @param {Scratch} s */
const stubbed = ({ put }) => {
  put("loops/commands/every-act.ts", everyAct);
  put("loops/commands/rm.sh", 'echo "rm.sh $*"\n');
  put("loops/commands/backlog-front.ts", 'console.log("backlog", ...process.argv.slice(2));\n');
};

describe.concurrent("beside the tidy before its cut", () => {
  it.for([
    ["the lists as text", leftovers, [{ script: TIDY, env }], /slot .*shelf|Safe to remove \(/],
    ["the lists and the facts as JSON", leftovers, [{ script: TIDY, args: ["--json"], env }, { script: TIDY, args: ["--facts"], env }], /"kind": "lease"/], // prettier-ignore
    ["a --yes and one after it", leftovers, [{ script: TIDY, args: ["--yes"], env }, { script: TIDY, args: ["--yes"], env }], /removed worktree shelf-1[\s\S]*tidy: went through/], // prettier-ignore
    ["every kind of act, in its order", stubbed, [{ script: "commands/every-act.ts" }], /rm\.sh worktree-1/],
    ["arguments it doesn't take, and its help", () => {}, [{ script: TIDY, args: ["--nope"] }, { script: TIDY, args: ["--yes", "--json"] }, { script: TIDY, args: ["--help"] }], /unknown argument --nope/], // prettier-ignore
  ])("%s", async ([, lay, runs, says], { onTestFinished }) => {
    const [before, now] = await both(/** @type {any} */ (lay), /** @type {any} */ (runs), onTestFinished);
    expect(now).toEqual(before);
    const all = before.said.map((/** @type {any} */ r) => r.stdout + r.stderr).join("");
    expect(all).toMatch(/** @type {RegExp} */ (says));
    expect(all).not.toMatch(/ERR_MODULE|SyntaxError/);
  });
});
