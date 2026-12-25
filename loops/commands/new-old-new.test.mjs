// ./new.sh beside the release before its cut, each on a scratch repository of its own
// (../test-support/old-new-fixture.ts): every refusal with nothing made, and each outcome, by what each run
// said, its exit, and the files, branches, worktrees and leases left. This part's evidence: the next part's PR
// removes it. Not here, on the new code only: a store topic's plan and a planner's detached checkout
// (new.test.mjs' store cases, which need the store's clone), and a slice another live session holds, exit 3
// (../build/slice-start.test.mjs, which needs a live stub session). Of the held items, RISA-3164 is the
// dispatcher's (no run of new.sh meets it); RISA-3825 and RISA-4227 are named at their runs.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { sides } from "../test-support/old-new-fixture.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";

vi.setConfig({ testTimeout: scaledWait(8 * BASE.testTimeout) });

const NEW = "commands/new.sh";
// What new.sh starts by a path built at run time, in either tree.
const REACHED = [
  NEW,
  "commands/new-front.ts",
  "commands/slot-front.ts",
  "commands/start-read.ts",
  "commands/close-verdict.ts",
  "commands/slice-probe-front.ts",
  "commands/slice-front.ts",
  "commands/builder-default.ts",
  "commands/backlog-front.ts",
  "commands/plan-finish-front.ts",
  "build/redo-log.ts",
  "config/config.ts",
  "landing/cross.ts",
  "landing/run-log.ts",
  "queueing/load-gate.ts",
  "roles/role.ts",
  "scheduling/slice-budget.ts",
  "scheduling/slice-claims.ts",
  "sessions/sessions.ts",
  "sessions/session.sh",
];
const both = sides("v0.48.1", REACHED);
/** @typedef {import("../test-support/old-new-fixture.ts").Scratch} Scratch */

const run = (/** @type {string[]} */ ...args) => ({ script: NEW, args });
const fields = (/** @type {string} */ more = "") => `Stack: no · Reads: none · Tests: unit${more}`;
/** A plan with a section a slice of NS, slice 2 with a stack, 3 on Sonnet, 4 in another project, 9 on no model there is. @param {number[]} ns */
const plan = (ns) =>
  `# Plan\n\n${ns
    .map(
      (n) =>
        `## Slice ${n}: Part ${n}\n\n${n === 2 ? fields().replace("Stack: no", "Stack: yes") : fields(n === 3 ? " · Model: sonnet" : n === 4 ? " · Repo: elsewhere" : n === 9 ? " · Model: nope" : "")}\n`,
    )
    .join("\n")}`;
const registry = (/** @type {string[]} */ rows) =>
  `# Backlog tracker\n\nIntro.\n\n## PRDs\n\nThe registry.\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | ----- | ----- | --------- | ------------- |\n${rows.join("\n")}\n\n## Items\n`;

/** FILES committed on dev. @param {Scratch} s @param {Record<string, string>} files */
const onDev = ({ git, put }, files, subject = "chore: fixture") => {
  for (const [path, text] of Object.entries(files)) put(path, text);
  git("add", ...Object.keys(files));
  git("commit", "-q", "-m", subject);
};

/** What each refusal is asked of: a topic with a plan, one flagged replan, a folder that is there. @param {Scratch} s */
const refused = (s) => {
  onDev(s, {
    "plans/backlog.md": registry(["| `t` | — | — | — | open |", "| `rp` | replan | — | — | to replan |"]),
    "plans/t-plan.md": plan([1, 2, 4, 9]),
    "plans/rp-plan.md": plan([1]),
  });
  for (const topic of ["t", "rp"]) s.git("branch", `prd/${topic}`, "dev");
  s.worktree("there", "prd/there", "dev");
  s.worktree("t-2", "slice/t/2", "prd/t");
};
const REFUSALS = [
  run("prd", "Bad_Topic"),
  run("--restart", "prd", "x"),
  run("--continue", "hotfix", "x"),
  run("--restart", "Bad_Topic", "x"),
  run("topic", "x"),
  run("--bogus", "prd", "x"),
  run("--slot"),
  run(),
  run("prd"),
  run("slice", "t"),
  run("slice", "t", "one"),
  run("slice", "t", "1", "--nope"),
  run("slice", "t", "1", "--redo"),
  run("slice", "t", "1", "--redo", "code-blocker", "--restart"),
  run("--continue", "slice", "t", "1", "--redo", "code-blocker"),
  run("--restart", "slice", "t", "1"),
  run("slice", "rp", "1"),
  run("--plan-file", "no-such-plan.md", "slice", "t", "1"),
  run("slice", "t", "3"),
  run("slice", "t", "9"),
  run("slice", "t", "4"),
  run("--stack", "review", "kit"),
  run("prd", "there"),
  run("slice", "t", "2"),
  run("--base", "nowhere", "prd", "nb"),
  run("--base", "nowhere", "hotfix", "nb"),
  run("slice", "nob", "1"),
  { ...run("prd", "capped"), env: { RISA_MAX_PRDS: "1" } },
  run("--slot", "40", "prd", "far"),
];

/** Topics for every kind and option. @param {Scratch} s */
const kinds = (s) => {
  onDev(s, { "plans/t-plan.md": plan([1, 2, 3, 5, 6, 7, 8, 10, 11]), "side-plan.md": plan([8]) });
  s.git("branch", "prd/t", "dev");
  // A slice branch to resume, and a hotfix branch with nothing of its own, both cut before dev moved on.
  s.git("branch", "slice/t/7", "prd/t");
  s.git("branch", "hotfix/old", "dev");
  s.git("branch", "prd/f", "dev");
  s.worktree("g", "prd/g", "dev");
  s.worktree("h", "prd/h", "dev");
  s.worktree("hotfix-own-src", "hotfix/own", "dev");
  onDev(
    s,
    { "plans/f-plan.md": plan([1]), "plans/g-plan.md": plan([1]), "plans/h-plan.md": plan([1]) },
    "docs: plans",
  );
  // g has a commit of its own and is behind; h is behind with nothing of its own, in a clean worktree.
  writeFileSync(join(s.loops, "g/own.txt"), "x\n");
  s.git("-C", join(s.loops, "g"), "add", "own.txt");
  s.git("-C", join(s.loops, "g"), "commit", "-q", "-m", "feat: own");
  writeFileSync(join(s.loops, "hotfix-own-src/own.txt"), "x\n");
  s.git("-C", join(s.loops, "hotfix-own-src"), "add", "own.txt");
  s.git("-C", join(s.loops, "hotfix-own-src"), "commit", "-q", "-m", "fix: own");
  s.git("worktree", "remove", "--force", join(s.loops, "hotfix-own-src"));
  s.put("loops/commands/show-log.sh", 'cat "$RISA_RUN_LOG"\n');
  s.put(
    "loops/commands/failing-install.sh",
    'mkdir -p "$TMPDIR/failbin"\nprintf \'#!/usr/bin/env bash\\nexit 1\\n\' >"$TMPDIR/failbin/pnpm"\nchmod 755 "$TMPDIR/failbin/pnpm"\nPATH=$TMPDIR/failbin:$PATH exec bash "$(dirname "$0")/new.sh" "$@"\n',
  );
};
/** @typedef {{ script: string; args?: string[]; env?: Record<string, string> }} Asked */
const uncapped = (/** @type {Asked} */ r) => ({ ...r, env: { RISA_MAX_PRDS: "40", ...r.env } });
const TOPICS = [
  run("prd", "shelf"),
  run("--no-stack", "prd", "plain"),
  run("--slot", "7", "prd", "pinned"),
  run("--slot", "7", "prd", "taken"),
  run("--base", "prd/shelf", "prd", "based"),
  run("plan", "mill"),
  run("--stack", "plan", "stacked"),
  run("hotfix", "leak"),
  run("hotfix", "old"),
  run("hotfix", "own"),
  run("review", "kit"),
  // Held, today's answer kept (RISA-3825): a failed install leaves the worktree and its branch, which a later
  // start takes for a ready one.
  { script: "commands/failing-install.sh", args: ["prd", "broke"] },
].map(uncapped);
const SLICES = [
  run("slice", "t", "1"),
  run("slice", "t", "2"),
  run("--stack", "slice", "t", "5"),
  { script: "commands/show-log.sh" },
].map(uncapped);
const OTHERS = [
  run("--no-stack", "--base", "dev", "slice", "t", "6"),
  run("slice", "t", "7"),
  run("--plan-file", "side-plan.md", "slice", "t", "8"),
  { script: "commands/show-log.sh" },
].map(uncapped);
const RERUNS = [
  run("--continue", "slice", "t", "3"),
  // A Sonnet slice reruns on opus, once; an Opus slice has nothing to rerun.
  run("slice", "t", "3", "--redo", "check-failed-twice"),
  run("slice", "t", "3", "--redo", "check-failed-twice"),
  run("slice", "t", "1", "--redo", "code-blocker"),
].map(uncapped);
const BEHIND = [
  run("slice", "f", "1"),
  run("slice", "g", "1"),
  run("slice", "h", "1"),
  { script: "commands/failing-install.sh", args: ["slice", "t", "10"] },
  // Held, today's answer kept (RISA-4227): a stack that won't come up ends the start with 1, the slot given
  // back, the bare worktree left and no session started.
  { ...run("--stack", "slice", "t", "11"), env: { SAMPLE_STACK_FAIL: "up:t-11" } },
  { script: "commands/show-log.sh" },
].map(uncapped);

/** A machine that starts slices headless, where no claude answers: each start fails and says so. @param {Scratch} s */
const headless = (s) => {
  onDev(s, { "plans/t-plan.md": plan([1, 2]) });
  s.git("branch", "prd/t", "dev");
  writeFileSync(
    join(s.root, "machine.json"),
    JSON.stringify({ repos: [{ path: s.main }], headless: ["slice"] }),
  );
  s.put(
    "loops/commands/headless-new.sh",
    'RISA_MACHINE_CONFIG=$TMPDIR/machine.json exec bash "$(dirname "$0")/new.sh" "$@"\n',
  );
};
const hl = (/** @type {string[]} */ ...args) => ({ script: "commands/headless-new.sh", args });
const HEADLESS = [
  hl("slice", "t", "1"),
  hl("slice", "t", "1", "--continue"),
  hl("--restart", "slice", "t", "1"),
  hl("slice", "t", "2", "--restart"),
];

/**
 * The slot wait, the budget one slice and held by another's claim: a start that waits until the claim is given
 * back, one that gives up, and one ended in its wait by TERM, then by INT as a terminal sends it.
 * @param {Scratch} s
 */
const waiting = (s) => {
  onDev(s, { "plans/t-plan.md": plan([1, 5, 6, 7]) });
  s.git("branch", "prd/t", "dev");
  // SIG to new.sh once it stands in the queue; then what is left: the queue, the claims, the processes.
  s.put(
    "loops/commands/ended-in-wait.ts",
    `import { spawn, execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
const [sig, ...args] = process.argv.slice(2);
const here = import.meta.dirname;
const root = process.env.TMPDIR;
const queue = join(process.cwd(), ".loops/.slice-queue");
const { readClaims } = await import(join(here, "../scheduling/slice-claims.ts"));
const waiters = () => (existsSync(queue) ? readdirSync(queue).filter((f) => /^\\d{12}-\\d+$/.test(f)) : []);
const child = spawn("bash", [join(here, "new.sh"), ...args], { detached: true, stdio: ["ignore", "inherit", "inherit"] });
// A watchdog in a group of its own: if this program is killed before it signals (a cancelled test), the
// detached new.sh and all it started end with it, within a fifth of a second.
spawn("sh", ["-c", 'cd /; while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; kill -KILL -- "-$2" 2>/dev/null', "risa-test-watchdog", String(process.pid), String(child.pid)], { detached: true, stdio: "ignore" }).unref();
const ended = new Promise((done) => child.on("close", (code, signal) => done(code ?? signal)));
while (!waiters().length) await sleep(50);
// INT as a terminal sends it, to the whole group; TERM to the script alone.
process.kill(sig === "INT" ? -child.pid : child.pid, "SIG" + sig);
console.log("ended:", await ended);
await sleep(2500);
console.log("waiting:", waiters().map((f) => f.replace(/\\d+/g, "N")).join(" "));
console.log("claims:", readClaims(queue).map((c) => c.path.replace(root, "")).sort().join(" "));
const left = execFileSync("ps", ["-axo", "command"], { encoding: "utf8" }).split("\\n").filter((l) => l.includes(root + "/repo/loops") && !l.includes("ended-in-wait"));
console.log("processes left:", left.length);
`,
  );
  s.put(
    "loops/commands/freed-new.sh",
    '(until ls "$PWD/.loops/.slice-queue" 2>/dev/null | grep -q "^[0-9]\\{12\\}-"; do sleep 0.2; done; sleep 1; node "$(dirname "$0")/../scheduling/slice-budget.ts" --release "$PWD/.loops/other-1" --state "$PWD/.loops/.slice-queue") &\nbash "$(dirname "$0")/new.sh" "$@"\nrc=$?\nwait\nexit "$rc"\n',
  );
  s.put(
    "loops/commands/claim-other.sh",
    'node "$(dirname "$0")/../scheduling/slice-budget.ts" --main "$PWD" --claim "$PWD/.loops/other-1" --state "$PWD/.loops/.slice-queue" >/dev/null\n',
  );
  s.put("loops/commands/show-queue.sh", 'ls "$PWD/.loops/.slice-queue" | sed "s/[0-9][0-9]*/N/g"\n');
};
const WAIT_ENV = {
  RISA_LOAD_GATE: "",
  RISA_LOAD_BUSY: "100000",
  RISA_MAX_SLICES: "1",
  RISA_LOAD_POLL: "1",
  RISA_SLICE_WAIT: "600",
  RISA_SLICE_WAIT_EVERY: "600",
};
const queued = (/** @type {Asked} */ r) => ({
  ...r,
  env: { ...WAIT_ENV, ...r.env },
});
const WAITING = [
  { script: "commands/claim-other.sh" },
  { script: "commands/ended-in-wait.ts", args: ["TERM", "slice", "t", "1"] },
  { script: "commands/ended-in-wait.ts", args: ["INT", "slice", "t", "5"] },
  { ...run("slice", "t", "6"), env: { RISA_SLICE_WAIT: "2" } },
  { script: "commands/claim-other.sh" },
  { script: "commands/freed-new.sh", args: ["slice", "t", "7"] },
  { script: "commands/show-queue.sh" },
].map(queued);

/** A side's answer with what differs by the run alone written alike: the shell's own line numbers, seconds waited, a temp file's name, a session's id, a pid, milliseconds, a short commit, a session's compile cache. @param {unknown} side */
const alike = (side) =>
  JSON.parse(
    JSON.stringify(side)
      .replace(/new\.sh: line \d+:/g, "new.sh: line N:")
      .replace(/after \d+s/g, "after Ns")
      .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "<id>")
      .replace(/\(pid \d+\)/g, "(pid N)")
      .replace(/HEAD is now at [0-9a-f]{7,}/g, "HEAD is now at <short>")
      .replace(/"[^"]*node-compile-cache\/[^"]*",?/g, "")
      .replace(/\b\d+ms\b/g, "Nms")
      .replace(/\b\d+s for a slice slot/g, "Ns for a slice slot")
      .replace(/risa-(side-plan|slice-start|row-flags|slice-budget)\.\w{6}/g, "risa-$1.XXXXXX"),
  );

describe.concurrent("beside the new before its cut", () => {
  it("each refusal says the same, and makes nothing", async ({ onTestFinished }) => {
    const [before, now] = await both(refused, REFUSALS, onTestFinished);
    expect(alike(now)).toEqual(alike(before));
    expect(now.said.map((/** @type {any} */ r) => r.status)).toEqual(REFUSALS.map(() => 1));
    const all = now.said.map((/** @type {any} */ r) => r.stdout + r.stderr).join("");
    expect(all).not.toMatch(/ERR_MODULE|SyntaxError|new-front\.ts \w+ failed/);
    for (const line of [
      /refused: topic "Bad_Topic"/,
      /--restart and --continue are a slice's/,
      /kind must be prd, slice, plan, hotfix or review/,
      /unknown option --bogus/,
      /new\.sh: line \d+: 1: kind: prd, slice, plan, hotfix or review/,
      /new\.sh: line \d+: 3: slice number/,
      /slice number: digits/,
      /slice takes --restart, --continue or --redo <why>, not --nope/,
      /new\.sh: line \d+: 2: --redo check-failed-twice, code-blocker or stepped-up/,
      /--redo continues the slice itself/,
      /--restart: no worktree .*\.loops\/t-1/,
      /refused: rp is flagged replan/,
      /--plan-file no-such-plan\.md: no such file/,
      /refused: slice t-3: no "Slice 3" section in the committed plan \(prd\/t:plans\/t-plan\.md\)/,
      /refused: slice t-9: its CLI is unknown|nope/,
      /refused: slice t-4: Repo: elsewhere is another project/,
      /refused: a review worktree is stackless/,
      /\.loops\/there already exists/,
      /\.loops\/t-2 already exists/,
      /no branch nowhere/,
      /no branch prd\/nob/,
      /already \d+ PRD worktrees \(cap 1; from RISA_MAX_PRDS/,
      /slot must be 1-19/,
    ])
      expect(all).toMatch(line);
    // As it was laid: no worktree, branch, slot or record more.
    const [, untouched] = await both(refused, [], onTestFinished);
    expect(now.left).toEqual(untouched.left);
  });

  it.for([
    ["a topic, a plan, a hotfix and a review, each option, a failed install", kinds, TOPICS, /Worktree shelf ready \(slot 1\)[\s\S]*slot 7 is taken[\s\S]*Worktree based ready[\s\S]*hotfix\/old was 1 commit\(s\) behind dev with nothing of its own: moved to dev[\s\S]*hotfix\/own has 1 commit\(s\) of its own[\s\S]*Worktree review-kit ready[\s\S]*install failed for broke/], // prettier-ignore
    ["a slice: new, with a stack from its plan and from --stack", kinds, SLICES, /plan: slice 1 says Stack: no[\s\S]*plan: slice 2 says Stack: yes[\s\S]*Worktree t-5 ready \(slot \d+\)[\s\S]*"kind":"slice-start"/], // prettier-ignore
    ["a slice on another base, resumed on its branch, and from a plan file", kinds, OTHERS, /Worktree t-6 ready \(no stack\)[\s\S]*branch slice\/t\/7 exists: checking it out[\s\S]*Worktree t-8 ready[\s\S]*"kind":"slice-start"/], // prettier-ignore
    ["a slice continued, then rerun on opus once, and one with nothing to rerun", kinds, RERUNS, /reruns on opus \(check-failed-twice\)[\s\S]*has already rerun on opus[\s\S]*slice 1 of t runs on opus: nothing to rerun/], // prettier-ignore
    ["a slice whose base is behind, a failed install and a failed stack", kinds, BEHIND, /prd\/f was 1 commit behind dev with nothing of its own: fast-forwarded[\s\S]*prd\/g is 1 commit behind dev[\s\S]*install failed for t-10[\s\S]*up failed for t-11[\s\S]*"kind":"slice-start"/], // prettier-ignore
    ["a machine that starts slices headless, with no claude to answer", headless, HEADLESS, /headless launch failed[\s\S]*--restart: no worktree/], // prettier-ignore
    ["the wait for a slice slot: ended by a signal, given up, and a slot come free", waiting, WAITING, /waiting up to 600s for a slot before slice t-1[\s\S]*ended: [\s\S]*processes left: 0[\s\S]*Gave up waiting for a slice slot[\s\S]*A slice slot came free/], // prettier-ignore
  ])("%s", async ([, lay, runs, says], { onTestFinished }) => {
    const [before, now] = await both(/** @type {any} */ (lay), /** @type {any} */ (runs), onTestFinished);
    expect(alike(now)).toEqual(alike(before));
    const all = before.said.map((/** @type {any} */ r) => r.stdout + r.stderr).join("");
    expect(all).toMatch(/** @type {RegExp} */ (says));
    expect(all).not.toMatch(/ERR_MODULE|SyntaxError|new-front\.ts \w+ failed/);
  });
});
