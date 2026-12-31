#!/usr/bin/env node
// The project's `hooks.landCheck` on the tip a plain `risa land` is about to land (RISA-4968). `check-and-land`
// runs it itself, on a worktree of its own, and takes no topic built in slices; land.sh starts this one by
// run_phase before the landing joins the queue, so a long check holds nobody up.
//
//   node landing/land-check-acts.ts --out <file> --branch <b> --main <checkout> --loops <its .loops>
//       --worktree <the branch's> --trunk <t> [--force] [--ran]
//
// A go names `land_check`, the report's line of it: that it passed and on what, that check-and-land had run it
// (--ran), or that --force skipped it; "" where the project sets none. Only a pass recorded for this very tip is not run again: any other answer
// refuses. It runs in the topic's worktree, which must hold the tip and must hold it still once it ends.
// Its result is a `land-check` event in the run log.
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { hasHook } from "../config/hooks.ts";
import { isMain } from "../shared/is-main.mjs";
import { runLogIn } from "../shared/run-log-path.ts";
import { Groups, WAIT_MIN, hookFault, since, tail } from "./check-groups.ts";
import { attemptsOf } from "./landing-report.ts";
import { type PhaseResult, writePhase } from "./phase-result.ts";
import { type GitIn, gitIn } from "./phase-run.ts";
import { appendEvent, readRunLog } from "./run-log.ts";

const HOOK = "landCheck";
/** Between the TERM and the KILL of what the hook runs. */
const GRACE_MS = 5000;

/** What a run reads and runs. */
export type Deps = {
  branch: string;
  worktree: string;
  force: boolean;
  /** check-and-land started this landing, and lands only once the hook has passed */
  ran: boolean;
  /** whether the config of the worktree sets the hook */
  set: () => boolean;
  /** the branch's tip in the main checkout */
  tip: () => string | null;
  /** git in the worktree */
  git: GitIn;
  events: () => Record<string, any>[];
  /** the hook run, its words in the file LOG: "" when it passed, else why not */
  run: (log: string) => Promise<string>;
  /** the file for its words */
  log: () => string;
  record: (fields: Record<string, unknown>) => void;
  say: (line: string) => void;
};

const refuse = (cause: "ci" | "precondition", why: string): PhaseResult => ({
  outcome: "refuse",
  cause,
  why,
  exit: 1,
});
const go = (land_check: string): PhaseResult => ({ outcome: "go", values: { land_check } });

export async function landCheck(d: Deps): Promise<PhaseResult> {
  if (!d.set()) return go("");
  if (d.ran) return go(`hooks.${HOOK} passed in check-and-land`);
  if (d.force) return go(`hooks.${HOOK} wasn't run (--force)`);
  const tip = d.tip();
  if (!tip) return refuse("precondition", `${d.branch}'s tip can't be read: nothing landed`);
  const short = tip.slice(0, 7);
  const events = d.events();
  const same = (e: Record<string, any>) =>
    e.kind === "land-check" && e.check === HOOK && e.branch === d.branch && e.tip === tip;
  if (events.findLast(same)?.result === "passed") {
    d.say(`hooks.${HOOK}: passed on ${short} already`);
    return go(`hooks.${HOOK} passed on ${short}`);
  }
  /** Why the worktree doesn't hold the tip with no change to it, "" when it does. A git that fails is a reason too. */
  const astray = (): string => {
    const head = d.git("rev-parse", "HEAD");
    if (head === null) return "isn't there, or git can't read it";
    if (head !== tip) return `isn't on ${short}`;
    const changed = d.git("status", "--porcelain", "--untracked-files=no");
    return changed === null
      ? "can't be read by git"
      : changed && `has changes: ${changed.split("\n").join(", ")}`;
  };
  /** The files git doesn't know: some may lie there already, but the hook must leave no more. */
  const strays = () => d.git("ls-files", "--others", "--exclude-standard");
  const before = astray();
  if (before)
    return refuse(
      "precondition",
      `hooks.${HOOK} needs ${d.branch}'s worktree on the tip, and ${d.worktree} ${before}`,
    );
  d.say(`hooks.${HOOK} on ${short}, for up to ${WAIT_MIN} min`);
  const known = strays();
  const at = Date.now();
  const log = d.log();
  const fault = await d.run(log);
  const after = fault ? "" : astray() || (strays() === known ? "" : "has files that weren't there before");
  const why = fault || (after && `passed, but it left a worktree that ${after}`);
  d.record({
    branch: d.branch,
    tip,
    attempt: attemptsOf(events, d.branch).next,
    check: HOOK,
    result: why ? "failed" : "passed",
    ...since(at),
  });
  if (!why) return go(`hooks.${HOOK} passed on ${short}`);
  d.say(tail(log));
  return refuse("ci", `hooks.${HOOK} on ${short}: ${why}: nothing landed (its log: ${log})`);
}

if (isMain(import.meta.url)) {
  const text = { type: "string", default: "" } as const;
  const { values: v } = parseArgs({
    options: {
      out: text,
      branch: text,
      main: text,
      loops: text,
      worktree: text,
      trunk: text,
      force: { type: "boolean", default: false },
      ran: { type: "boolean", default: false },
    },
  });
  try {
    const { env } = process;
    // A landing stopped while the hook runs ends the hook with it: it has a group of its own.
    const groups = new Groups(GRACE_MS);
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
      process.on(signal, () => void groups.interrupt(signal, (code) => process.exit(code)));
    const log = runLogIn(env, v.loops);
    // With no worktree here the main checkout says whether there is a hook, and the landing is told what it lacks.
    const from = existsSync(v.worktree) ? v.worktree : v.main;
    const result = await landCheck({
      ...{ branch: v.branch, worktree: v.worktree, force: v.force, ran: v.ran },
      set: () => hasHook(HOOK, env, from),
      tip: () => gitIn(v.main)("rev-parse", "--verify", `${v.branch}^{commit}`),
      git: gitIn(v.worktree),
      events: () => readRunLog(log),
      run: (file) =>
        hookFault(groups, HOOK, {
          ...{ dir: v.worktree, trunk: v.trunk, env, waitMin: WAIT_MIN, log: file },
        }),
      log: () => join(mkdtempSync(join(tmpdir(), "risa-land-check-")), `${HOOK}.log`),
      record: (fields) => void appendEvent(log, "land-check", fields),
      say: (line) => console.error(line),
    });
    writePhase(v.out, result);
  } catch (e) {
    // No answer, which run_phase reads as a refusal with no cause.
    console.error(`land-check-acts: ${(e as Error).message}`);
    process.exit(1);
  }
}
