// ./recover.sh and ./down.sh beside the release before's, each on a scratch repository of its own
// (../test-support/old-new-fixture.ts). This part's evidence: the next part's PR removes it.
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { sides } from "../test-support/old-new-fixture.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";

// A case is a dozen program starts a side, and shares the cores with the cases beside it.
vi.setConfig({ testTimeout: scaledWait(3 * BASE.testTimeout) });

const both = sides("v0.48.0");
const DEAD = "999999\n";
const RECOVER = "commands/recover.sh";
const DOWN = "commands/down.sh";

/**
 * A machine cut off: a PRD with a stack, its merged and its active slice, a planner, each mark as a release
 * leaves it: a down record, a dead dispatcher's lock, a migrate marker, a live, a stale and a nameless slot.
 * @param {import("../test-support/old-new-fixture.ts").Scratch} s
 */
const cutOff = ({ git, put, worktree, loops, state }) => {
  git("branch", "prd/shelf");
  worktree("shelf", "wip", "prd/shelf");
  git("-C", join(loops, "shelf"), "switch", "-q", "prd/shelf");
  for (const n of ["1", "2"]) {
    worktree(`shelf-${n}`, `slice/shelf/${n}`, "prd/shelf");
    git("-C", join(loops, `shelf-${n}`), "commit", "-q", "--allow-empty", "-m", `feat(shelf): ${n}`);
  }
  git("-C", join(loops, "shelf"), "merge", "-q", "--no-ff", "-m", "merge 1", "slice/shelf/1");
  worktree("plan-mill", "plan/mill", "dev");
  for (const [name, slot] of [
    ["shelf", 1],
    ["shelf-2", 2],
  ])
    put(`.loops/${name}/.sample-stack`, `project=sample-loop${slot}\nslot=${slot}\nweb_port=6${slot}73\n`);
  put(".loops/.slots/1/name", "shelf\n");
  put(".loops/.slots/9/name", "gone-7\n");
  mkdirSync(join(loops, ".slots/5"));
  put(".loops/.dispatch.lock", DEAD);
  put(".loops/.migrate/shelf-2", "2026-12-24T08:00:00Z\n");
  put(".loops/.migrate/gone-3", "2026-12-24T08:00:00Z\n");
  writeFileSync(join(state, "running"), "sample-loop1\n");
  writeFileSync(join(state, "listen"), "6173\n");
};
/** The same, with what a `down` recorded. @param {import("../test-support/old-new-fixture.ts").Scratch} s */
const recorded = (s) => {
  cutOff(s);
  const record = { at: "2026-12-24T07:00:00.000Z", stacks: ["shelf", "gone"], servers: ["shelf"], testDb: true, dispatcher: true }; // prettier-ignore
  s.put(".loops/.down.json", `${JSON.stringify(record, null, 2)}\n`);
};
// The scratch repository's `risa` only fails: the dispatcher's reopen fails at once, and one second is waited for its lock.
const env = { RISA_RECOVER_DISPATCH_SECS: "1" };

describe.concurrent("beside v0.48.0", () => {
  it.for([
    [
      "the inventory, its facts and its text",
      cutOff,
      [
        { script: RECOVER, args: ["--dry-run", "--json"] },
        { script: RECOVER, args: ["--dry-run", "--facts"] },
        { script: RECOVER, args: ["--dry-run"] },
      ],
    ],
    [
      "a recover that can't reopen the dispatcher, then a second",
      cutOff,
      [
        { script: RECOVER, args: ["--no-agent"], env },
        { script: RECOVER, args: ["--no-agent"], env },
      ],
    ],
    [
      "a recover on a down record, a stack and a server failing",
      recorded,
      [
        {
          script: RECOVER,
          args: ["--no-agent"],
          env: { ...env, SAMPLE_STACK_FAIL: "migrate:shelf serve:shelf" },
        },
        { script: RECOVER, args: ["--no-agent"], env },
      ],
    ],
    [
      "an unattended recover's reports, filed and kept quiet",
      cutOff,
      [
        {
          script: RECOVER,
          args: ["--unattended", "--no-agent"],
          env: { ...env, RISA_RECOVER_REPORT: "dispatcher" },
        },
        {
          script: RECOVER,
          args: ["--unattended", "--no-agent"],
          env: { ...env, RISA_RECOVER_REPORT: "off" },
        },
        {
          script: RECOVER,
          args: ["--unattended", "--no-agent"],
          env: { ...env, RISA_RECOVER_STEP_SECS: "x" },
        },
      ],
    ],
    [
      "a recover while one holds the lock",
      (/** @type {any} */ s) => {
        cutOff(s);
        s.put(".loops/.recover.lock", `${process.pid}\n`);
      },
      [{ script: RECOVER, args: ["--no-agent"] }],
    ],
    [
      "a down, a second, and one that stays down until a recover by hand",
      cutOff,
      [
        { script: DOWN },
        { script: DOWN },
        { script: DOWN, args: ["--stay", "a new disk"] },
        { script: DOWN, args: ["--stay"] },
        { script: RECOVER, args: ["--unattended"] },
        { script: RECOVER, args: ["--no-agent"], env },
      ],
    ],
    [
      "arguments neither takes",
      () => {},
      [
        { script: RECOVER, args: ["--at", "25:00"] },
        { script: RECOVER, args: ["--nope"] },
        { script: DOWN, args: ["--nope"] },
      ],
    ],
  ])("%s", async ([, lay, runs], { onTestFinished }) => {
    const [before, now] = await both(lay, runs, onTestFinished);
    expect(now).toEqual(before);
    expect(before.said.map((r) => r.stdout + r.stderr).join("")).not.toMatch(/ERR_MODULE|SyntaxError/);
  });
});
