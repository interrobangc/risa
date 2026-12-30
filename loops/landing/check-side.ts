// The checks `risa check-and-land` (check-and-land.ts) runs side by side on one tip: the code review,
// the GitHub tests, Codex and `hooks.landCheck`. All end, or the time limit ends what is left; or the
// trunk moving into a conflict with the tip does, where the builder can't be told of it (trunk-watch.ts):
// `land` would refuse it then. Told, they resolve it while the checks finish. A code review that fails ends
// the others too, and cancels the GitHub run this try asked for (RISA-5770): the next tip needs them all anew.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { codeNextRound } from "../review/door.ts";
import { groupAlive, killGroupNow } from "../shared/run-group.ts";
import { type CheckAnswer, type CheckFinding, failed, notRun, passed, readAnswer } from "./check-answer.ts";
import { type Attempt, lastWord, runHook, since } from "./check-groups.ts";
import { fileLate, hasLate } from "./codex-late.ts";
import { codeGo } from "./land-skeptic.ts";
import type { CheckRun } from "./landing-report.ts";
import { LANDING_BRANCH } from "./landing-ref.ts";
import { gitIn } from "./phase-run.ts";
import { envIn, readCopy } from "./landing-tree.ts";
import { type Clash, clashNote, tellClash, watchTrunk } from "./trunk-watch.ts";

/** The check a trunk moved into a conflict is reported as. */
export const TRUNK_CHECK = "trunk";

const TESTS_CHECK = "GitHub tests";

/** How long the GitHub run's cancelling gets, GitHub maybe not answering: 30 s with the 5 its group has to end. */
const CANCEL_LIMIT_MS = 25_000;

/** The exit code for a check still out at the time limit. */
export const TIMED_OUT = 75;

/** A check that gave no answer in its time, and why. */
type Out = { out: string };

/** What `review --wait --json` said: its exit CODE, the verdict in JSON, its last words in LOG. Out when its wait ran out. */
function codexAnswer(code: number, json: string, log: string): CheckAnswer | Out {
  const said = lastWord(log);
  if (code === TIMED_OUT) return { out: said || "its wait ran out" };
  if (![0, 1, 4, 5].includes(code)) return notRun(`review ended with exit ${code}: ${said || "see its log"}`);
  let verdict: any;
  try {
    verdict = JSON.parse(readFileSync(json, "utf8"));
  } catch {
    return notRun("its verdict can't be read: see its log");
  }
  const findings: CheckFinding[] = (verdict.findings ?? []).map((f: any) => ({
    where: f.line ? `${f.path}:${f.line}` : String(f.path),
    what: [f.priority, f.body].filter(Boolean).join(" "),
    thread: f.threadId,
    priority: f.priority ?? null,
  }));
  if (code === 0) return passed(verdict.state === "not-needed" ? said || "none needed" : "clean");
  if (code === 1) {
    const codexPasses = Number(verdict.passes) || 0;
    return { result: "failed", note: `${findings.length} finding(s)`, findings, others: [], codexPasses };
  }
  return passed(`no review (${verdict.state}): the code review stands alone`, {
    others: findings,
    codexState: verdict.state,
  });
}

/** Where a command runs, and its environment. */
export type Place = { cwd: string; env: NodeJS.ProcessEnv };

/** What the checks of an attempt take beside it. */
export type SideFacts = {
  /** the two checks that are files of this release */
  reviewFile: string;
  ciFile: string;
  /** where the skeptic's records are */
  records: string;
  /** the user's word passes a code review past round-3 blockers */
  byUser: boolean;
  /** the goals of TOPIC's card a code review of TIP answers */
  goals(topic: string, tip: string, at: Place): string[];
};

/**
 * The checks of attempt A, and whether the code review passed on the user's word alone. A trunk that
 * moved into a conflict meanwhile is one more check, TRUNK_CHECK, failed, and first.
 */
export async function sideBySide(
  a: Attempt,
  f: SideFacts,
): Promise<{ checks: CheckRun[]; onTheirWord: boolean }> {
  const { tip, groups, trunk, topic } = a;
  // Until the caller puts it back (check-and-land.ts): what a check commits is then on no branch.
  a.reset(tip);
  a.apart();
  /** One side-by-side check: started at once, its group ended when it answers or at the limit. */
  const ends: ((why: string) => void)[] = [];
  const pids: number[] = [];
  /** The late filing's commands, among PIDS. */
  const filing: number[] = [];
  let filingEnded: Promise<unknown> | null = null;
  const running = new Set<string>();
  /** Whether the time limit has fired. */
  let over = false;
  /** The trunk's move into a conflict with the tip, and whether the builder was told as it came. */
  let clash: Clash | null = null;
  let told = false;
  const beside = async (
    check: string,
    run: (onStart: (pid: number) => void) => Promise<CheckAnswer | Out>,
    /** what its answer becomes once the other checks have ended: no part of its own time; it ends by itself at the limit */
    after?: (answer: CheckAnswer) => Promise<CheckAnswer>,
  ): Promise<CheckRun> => {
    const at = Date.now();
    running.add(check);
    let own: number | null = null;
    const limit = new Promise<Out>((resolve) => ends.push((why) => resolve({ out: why })));
    const onStart = (pid: number) => {
      own = pid;
      pids.push(pid);
    };
    const unrun = (e: unknown) => notRun(e instanceof Error ? e.message : String(e));
    let answer = await Promise.race([run(onStart).catch(unrun), limit]);
    const took = since(at);
    // What a check that ended left running (a killed reviewer's own commands) goes with it.
    if (own !== null && !("out" in answer)) killGroupNow(own);
    // Never raced against the limit: its answer, and what it had filed by then, must outlast it.
    if (after && !("out" in answer)) answer = await after(answer).catch(unrun);
    const ended: Omit<CheckRun, "check" | "start" | "seconds"> =
      "out" in answer ? { result: "out", note: answer.out, findings: [], others: [] } : answer;
    const run_ = a.record({ check, ...ended, ...took });
    running.delete(check);
    const left = running.size ? `; still out: ${[...running].join(", ")}` : "";
    a.out(`check-and-land: ${check}: ${run_.result} after ${Math.round(run_.seconds / 60)} min${left}`);
    return run_;
  };
  /** Told by name which branch it is of, as the worktree is on none: this release's own commands alone. */
  const named = { [LANDING_BRANCH]: a.branch };
  const here: Place = { cwd: a.dir, env: { ...a.env, ...named } };
  const minutes = String(Math.ceil(a.waitMin));
  let copied: Place | null = null;
  /** Where the commit is read: a copy of it where `hooks.landCheck` may write to the worktree, one for all who read. */
  const reading = (): Place => {
    if (!a.config.hooks?.landCheck) return here;
    if (copied) return copied;
    const cwd = readCopy(a.main, a.home, tip);
    return (copied = { cwd, env: { ...envIn(a.env, cwd), ...named } });
  };
  /** A check that is a file of this release, answering in a file, run where the commit is read. */
  const child = (name: string, script: string, args: string[]) => async (onStart: (pid: number) => void) => {
    const at = reading();
    const answer = a.file(`${name}.json`);
    const log = a.file(`${name}.log`);
    const code = await groups.run(
      process.execPath,
      [script, ...args, "--tip", tip, "--main", a.main, "--answer", answer, "--minutes", minutes],
      { ...at, log, onStart },
    );
    return readAnswer(answer) ?? notRun(`it gave no answer (exit ${code}): ${lastWord(log) || log}`);
  };

  /** What a review keeps for the next: in the builder's worktree's own git folder, as the landing's tree and its logs go. */
  const refusedFile = (): string => {
    const own = gitIn(a.home)("rev-parse", "--absolute-git-dir");
    if (!own) throw new Error(`git can't name the git folder of ${a.home}`);
    return join(own, "risa-review-refused");
  };
  /** The code review passed on the user's word alone, which `land` is then told. */
  let onTheirWord = false;
  const review = async (onStart: (pid: number) => void): Promise<CheckAnswer> => {
    // What it reads first holds this process: the other checks are started before it (RISA-5958).
    await nextTurn();
    const go = codeGo(f.records, topic, tip, trunk, a.dir, a.config);
    const { round, goals } = go.record ?? {};
    onTheirWord = !go.ok && f.byUser && codeNextRound(f.records, topic, tip, a.dir) === 4;
    const answer = go.ok
      ? passed(go.line, { ...(goals ? { goals } : {}), ...(round ? { round } : {}) })
      : onTheirWord
        ? passed(
            "no review is left to run past round-3 blockers: on the word this call names (--by-user or --order)",
          )
        : await child("code-review", f.reviewFile, [topic, "--dir", a.logs, "--refused", refusedFile()])(
            onStart,
          );
    // A verdict with no goals answered (an override, an older record) names those it leaves open.
    if (a.hotfix || answer.goals || answer.result === "not-run") return answer;
    const open = f
      .goals(topic, tip, here)
      .map((goal, i) => ({ n: i + 1, goal, state: "unanswered" as const }));
    return { ...answer, goals: open };
  };
  let lateCalls = 0;
  const codex = async (onStart: (pid: number) => void) => {
    const [json, log] = [a.file("codex.json"), a.file("codex.log")];
    const args = ["--no-pin", "review", a.name, "--wait", minutes, "--json"];
    const code = await groups.run(a.risa, args, {
      cwd: a.dir,
      env: { ...a.landEnv, ...named },
      log,
      out: json,
      onStart,
    });
    return codexAnswer(code, json, log);
  };
  /**
   * Codex's ANSWER with its findings below P1 filed, once every other check, REST, has passed: a
   * finding filed and its thread resolved on a PR that then doesn't land as it is helps no one (RISA-5167).
   */
  const late = async (answer: CheckAnswer, rest: Promise<CheckRun[]>): Promise<CheckAnswer> => {
    if (!hasLate(answer)) return answer;
    // REST ends at the limit at the latest, each check still out an `out`.
    const not = (await rest).filter((c) => c.result !== "passed").map((c) => c.check);
    // Its group among the attempt's (`pids`), never the check's own (`onStart`), whose group is ended as
    // it answers; and among `filing`, which the limit ends at once, so that fileLate goes on to say what
    // it filed and what it didn't.
    const cli = (command: string) => async (more: string[]) => {
      const n = (lateCalls += 1);
      const [out, err] = [a.file(`codex-late-${n}.out`), a.file(`codex-late-${n}.log`)];
      const o = {
        cwd: a.dir,
        env: a.env,
        log: err,
        out,
        onStart: (pid: number) => void (pids.push(pid), filing.push(pid)),
      };
      const status = await groups.run(a.risa, ["--no-pin", command, ...more], o);
      return { status, stdout: readFileSync(out, "utf8"), stderr: readFileSync(err, "utf8") };
    };
    return fileLate(answer, {
      branch: a.branch,
      name: a.name,
      backlog: cli("backlog"),
      review: cli("review"),
      say: a.out,
      notNow: not.length ? `${not.join(", ")} didn't pass` : null,
      stopped: () => (over ? "the time limit" : clash ? "a conflict with the trunk" : null),
    });
  };

  /** The project's hook, on the landing's worktree: nobody else changes a file there. */
  const landCheck = async (onStart: (pid: number) => void): Promise<CheckAnswer> =>
    (await runHook(a, "landCheck", onStart)) ?? passed("exit 0");

  a.out(`check-and-land: the checks, side by side on ${tip.slice(0, 7)}, for up to ${a.waitMin} min`);
  /** Ends the late filing's commands at once: fileLate then says what it filed and what it didn't. */
  const endFiling = () => {
    filingEnded = groups.end(filing.filter(groupAlive));
  };
  /** Ends what is still out, each saying WHY, and the late filing's commands. */
  const endAll = (why: string) => {
    over = true;
    ends.forEach((end) => end(why));
    endFiling();
  };
  const began = Date.now();
  const limit = setTimeout(() => endAll(`no answer within ${a.waitMin} min`), a.waitMin * 60_000);
  const unwatch = watchTrunk(a, (found) => {
    clash = found;
    // First: a tip that won't land files nothing more, told or not.
    endFiling();
    const moved = `${a.config.branches.trunk} moved into a conflict with the tip`;
    told = tellClash(a, found);
    if (told) a.out(`check-and-land: ${moved}, so it won't land: the builder is told, and the checks finish`);
    else endAll(`ended: ${moved}`);
  });
  const left = a.staticOnGithub ? ["--static", "yes"] : [];
  /** The code review said no: the tip won't land, so the other checks end at once (RISA-5770). */
  let refused = false;
  const reviewed = beside("code review", review).then((run) => {
    if (run.result === "failed" && running.size) {
      refused = true;
      a.out("check-and-land: the code review failed, so this try ends here: the other checks are ended");
      endAll("ended: the code review failed");
    }
    return run;
  });
  const two = [
    reviewed,
    beside(TESTS_CHECK, child("github-tests", f.ciFile, [a.branch, "--base", trunk, ...left])),
  ];
  const hook = a.config.hooks?.landCheck ? [beside("landCheck", landCheck)] : [];
  const rest = Promise.all([...two, ...hook]);
  const checks = await Promise.all([...two, beside("Codex", codex, (answer) => late(answer, rest)), ...hook]);
  clearTimeout(limit);
  const watching = unwatch();
  // What a filing ended at the limit left running is gone before the call goes on.
  await filingEnded;
  await groups.end(watching.filter(groupAlive));
  if (checks.some((c) => c.result === "out")) await groups.end(pids.filter(groupAlive));
  if (refused && checks.some((c) => c.check === TESTS_CHECK && c.result === "out")) {
    const log = a.file("cancel.log");
    const args = [f.ciFile, a.branch, "--cancel", a.file("github-tests.json"), "--tip", tip];
    let late: NodeJS.Timeout | undefined;
    const onStart = (pid: number) => {
      late = setTimeout(() => void groups.end([pid]), Number(a.env.RISA_LAND_CANCEL_MS) || CANCEL_LIMIT_MS);
    };
    const code = await groups.run(process.execPath, args, { ...here, log, onStart });
    clearTimeout(late);
    if (code !== 0)
      a.out(`check-and-land: its GitHub run couldn't be cancelled, and may go on: ${lastWord(log) || log}`);
  }
  const moved = clash as Clash | null;
  if (!moved) return { checks, onTheirWord };
  const stopped = a.record({ check: TRUNK_CHECK, ...failed(clashNote(a, moved, told)), ...since(began) });
  return { checks: [stopped, ...checks], onTheirWord };
}
