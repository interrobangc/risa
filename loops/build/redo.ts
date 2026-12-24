// A slice made ready to rerun (RISA-2117, RISA-2851): `redo <topic> <n> <why>`. Its headless session is
// stopped if live, its uncommitted work committed to its branch, and the tip tagged (attemptTag), which
// nothing removes: it marks where the first attempt stopped. Its hand-off file goes, so the attempt's never
// reads as the rerun's, then the rerun is recorded, and the slice's model is the rerun's from then on. The
// worktree, the branch and its merges on the topic's branch are kept: the rerun continues on them.
//
// A code-blocker rerun first reads the review's blockers for the slice (none: it refuses before any change)
// and writes them to its brief file, which the start leads its prompt with and then removes (RISA-3092).
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { branchKinds, toolCommands } from "../config/config.ts";
import { stepsUpTo } from "../roles/door.ts";
import { sliceMark } from "../shared/slice-subjects.ts";
import { handoffPath } from "./handoff.ts";
import { codeBlockerBrief } from "./redo-brief.ts";
import { attemptTag, REDO_WHYS, recordRedo, redoBriefPath, RedoRefusal, redoModel } from "./redo-log.ts";
import { Failure, git } from "./slice-git.ts";
import { stopSlice, where } from "./slice-live.ts";
import { planFileModel, prdPlanModel } from "./slice-model.ts";

/** A rerun with nothing to do: a slice on the rerun's model, or one already rerun (exit 3). */
class NothingToRerun extends Error {}

/** git in DIR, or null when it fails. */
function gitOr(dir: string, ...args: string[]) {
  try {
    return git(dir, ...args);
  } catch {
    // fallback: its callers ask for a ref that may not exist (rev-parse --verify -q)
    return null;
  }
}

/** What came of a rerun: its line, that there was nothing to rerun, or why it failed. */
export type RedoOutcome = { line: string } | { nothing: string } | { failed: string };

/**
 * Readies slice N's rerun for WHY. PLAN: the file its planned model is read from, for a side's slice, whose
 * plan is the home's (RISA-2877). With nothing to rerun it changes nothing.
 */
export async function redoSlice(
  topic: string,
  n: string,
  why: string,
  options: { plan?: string } = {},
): Promise<RedoOutcome> {
  try {
    return { line: await redo(topic, n, why, options) };
  } catch (e) {
    const said = e instanceof Error ? e.message : String(e);
    return e instanceof NothingToRerun ? { nothing: said } : { failed: said };
  }
}

async function redo(topic: string, n: string, why: string, { plan }: { plan?: string }) {
  const w = where(topic, n);
  if (!(REDO_WHYS as readonly string[]).includes(why))
    throw new Failure(`rerun reason "${why ?? ""}": one of ${REDO_WHYS.join(", ")}`);
  if (redoModel(w.main, topic, n))
    throw new NothingToRerun(`slice ${n} of ${topic} has already rerun on opus: nothing to rerun`);
  const branches = branchKinds();
  const slice = branches.branch("slice", topic, n);
  const prd = branches.branch("prd", topic);
  const planned = plan ? planFileModel(plan, n) : prdPlanModel(w, prd, topic, n);
  if (stepsUpTo("slice", planned) === null)
    throw new NothingToRerun(`slice ${n} of ${topic} runs on ${planned}: nothing to rerun`);
  // A code-blocker rerun's brief: the review's blockers, read before any change.
  let blockers: Awaited<ReturnType<typeof codeBlockerBrief>> | null = null;
  if (why === "code-blocker") {
    try {
      blockers = await codeBlockerBrief(w.main, topic, n);
    } catch (e) {
      if (e instanceof RedoRefusal) throw new Failure(e.message);
      throw e;
    }
  }
  const tag = attemptTag(topic, n);
  stopSlice(w);
  // The Sonnet attempt, uncommitted work included, kept under the tag.
  if (existsSync(w.worktree) && git(w.worktree, "status", "--porcelain")) {
    git(w.worktree, "add", "-A");
    git(
      w.worktree,
      "commit",
      "-q",
      "--no-verify",
      "-m",
      `chore(${topic}): the sonnet attempt's uncommitted work ${sliceMark(n)}`,
    );
  }
  const tip = gitOr(w.main, "rev-parse", "--verify", "-q", `refs/heads/${slice}`);
  if (tip) {
    const had = gitOr(w.main, "rev-parse", "--verify", "-q", `refs/tags/${tag}^{commit}`);
    if (had && had !== tip) throw new Failure(`tag ${tag} already names another commit (${had.slice(0, 7)})`);
    if (!had) git(w.main, "tag", tag, tip);
  }
  // The attempt's last hand-off (a rerun line, a step-up's, a reviewed one) isn't the rerun's;
  // a continuing start keeps the file, so it goes here.
  rmSync(handoffPath(w.main, topic, n), { force: true });
  const kept = tip ?? gitOr(w.main, "rev-parse", "--verify", "-q", `refs/tags/${tag}^{commit}`);
  await recordRedo(w.main, topic, n, why);
  const briefFile = redoBriefPath(w.main, topic, n);
  if (blockers) {
    mkdirSync(dirname(briefFile), { recursive: true });
    writeFileSync(briefFile, blockers.text);
  }
  return [
    `slice ${n} of ${topic} reruns on opus (${why})`,
    kept ? `its sonnet attempt is tag ${tag}` : "it had no branch to keep",
    ...(blockers
      ? [
          `its brief, ${blockers.id}'s blockers, is ${briefFile} (a headless start leads with it, the slice prompt names it)`,
        ]
      : []),
    `start it on opus: ${toolCommands().prd} slice ${topic} ${n}`,
  ].join("; ");
}
