// `risa check-and-land`: a builder's whole landing, or a hotfix's, as one call (landing-call-0,
// landing-call-1).
//
//   check-and-land <topic>|hotfix/<name> -m "<subject>" [--wait <min>] [--stop-at-ready] [--pr]
//                  [--fixed <id>[,<id>…]] [--by-user]
//
// Run in the topic's or the hotfix's own worktree (land-target.ts). In order:
//   1. it refuses, before any work: outside that worktree, a topic that isn't a builder's, work
//      that isn't committed, a plan copy that isn't saved, a landing cut off midway (a hotfix has
//      no plan and no builder's row);
//   2. prepare, returning at once on a failure: `sync`, `hooks.landPrepare` (what it changed
//      is committed), the migration clash, the project's static check (the store's plan copies
//      formatted first; skipped when this tip already passed it: a `land-static` event), `pr` (the push, and Codex's ask; skipped when the open PR already holds the tip);
//   3. side by side on that tip: the code review (commands/code-review-front.ts), the GitHub tests
//      (ci-check.ts), Codex (`review --wait`) and `hooks.landCheck`. All end, or the time limit (--wait, 45 minutes
//      for them together, so that the whole call mostly ends within the hour its session's
//      prompt cache lives, RISA-4720) ends what is left. As each ends, a line says which are still out;
//   4. one report of everything (landing-report.ts), the whole logs in a folder under $TMPDIR;
//   5. all passed, and the branch still at the tip with a clean worktree: `land`, which decides for
//      itself, its refusals as ever. --stop-at-ready stops before it; the same call without it
//      lands later, reusing what still holds. A hotfix lands through its PR; one the user
//      started (its session record) stops there too, until --pr says they gave their word. Past
//      round-3 blockers no review is left to run: --by-user, the user's word, passes the code review
//      then, and only then, and `land` is told so (RISA-4727);
//   6. once landed, each small finding of its code reviews is filed as a backlog item
//      (file-findings.ts), but those --fixed named by the ids the report gives them, on this call
//      or an earlier one (a `land-fixed` event in the run log). The exit code stays the landing's.
// Exit 0 landed or ready; 1 a failure or a refusal; 75 a check still out at the time limit; else
// `land`'s own.
//
// Every command it starts runs in a process group of its own, so that a time limit or an
// interrupt ends all of it: TERM first, KILL after a grace. `land` alone is never killed: a signal
// is passed to it, and its journal says what it left.
//
// Each check, and each step that returned early, is a `land-check` event in the run log
// (run-log.ts), which the report's times and attempt number come from.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { readRunLog, appendEvent, runLogPath } from "./run-log.ts";
import {
  PREPARE_TRAILER,
  codeNextRound,
  codeRecordsSince,
  gitOut,
  skepticDir,
  trunkRef,
} from "../review/door.ts";
import { formatPlanCopies } from "../check-plan-format.ts";
import { loadConfig } from "../config/config.ts";
import { type HookResult, startHook } from "../config/hooks.ts";
import { builderTopic, rowFlags } from "../planning/door.ts";
import "../config/config-or-exit.ts";
import { isMain } from "../shared/is-main.mjs";
import { endGroups, groupAlive, killGroupNow, signalGroup } from "../shared/run-group.ts";
import { type CheckAnswer, type CheckFinding, failed, notRun, passed, readAnswer } from "./check-answer.ts";
import { type OpenFinding, fileFindings, openFindings } from "./file-findings.ts";
import { journalOf } from "./journal-store.ts";
import { DEFAULT_MIGRATIONS, checkBranch } from "./land-migrations.ts";
import { codeGo } from "./land-skeptic.ts";
import { hotfixRecord, landTarget } from "./land-target.ts";
import {
  type CheckRun,
  type CheckTime,
  attemptsOf,
  fixedOf,
  goalLines,
  landingsOf,
  reportText,
  timesLines,
} from "./landing-report.ts";

const LOOPS = join(import.meta.dirname, "..");
const USAGE =
  'usage: check-and-land <topic>|<hotfix branch> -m "<subject>" [--wait <min>] [--stop-at-ready] [--pr (a hotfix only)] [--fixed <id>[,<id>…]] [--by-user (past round-3 blockers)]';
/** With the steps before them, the checks end within the hour a prompt cache lives (RISA-4720). */
const WAIT_MIN = 45;
/** The lines of a failed step's log its report shows. */
const LOG_LINES = 30;
/** The exit code for a check still out at the time limit. */
const TIMED_OUT = 75;

type Env = NodeJS.ProcessEnv;

/** What the command starts and asks: the real ones, or a test's stand-ins. */
export type Deps = {
  /** the worktree it runs in */
  dir: string;
  /** the main checkout */
  main: string;
  env: Env;
  /** this release's own command, and the two checks that are files of it */
  risa: string;
  reviewFile: string;
  ciFile: string;
  isBuilder(topic: string): boolean;
  /** whether the user started the hotfix whose session is TOPIC */
  usersHotfix(topic: string): boolean;
  /** whether TOPIC's row takes a waiting item: it has one, not done */
  rowOpen(topic: string): boolean;
  /** the goals of TOPIC's card a code review of TIP answers (commands/skeptic-front.ts goals) */
  goals(topic: string, tip: string): string[];
  /** whether a landing of BRANCH was cut off midway */
  cutOff(branch: string): boolean;
  out(line: string): void;
  /** milliseconds from a group's TERM to its KILL */
  graceMs: number;
};

type Options = {
  given: string;
  subject: string;
  waitMin: number;
  stopAtReady: boolean;
  pr: boolean;
  byUser: boolean;
  fixed: string[];
};

/** A refusal before any work: its line, and exit 1. */
class Refused extends Error {}

/** A prepare step that failed, which the command returns on at once. */
class Returned extends Error {
  readonly run: CheckRun;
  constructor(run: CheckRun) {
    super(run.note);
    this.run = run;
  }
}

function optionsOf(argv: string[]): Options {
  const o: Options = {
    given: "",
    subject: "",
    waitMin: WAIT_MIN,
    stopAtReady: false,
    pr: false,
    byUser: false,
    fixed: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-m") o.subject = argv[++i] ?? "";
    else if (a === "--wait") o.waitMin = /^\d+(\.\d+)?$/.test(argv[++i] ?? "") ? Number(argv[i]) : 0;
    else if (a === "--stop-at-ready") o.stopAtReady = true;
    else if (a === "--pr") o.pr = true;
    else if (a === "--by-user") o.byUser = true;
    else if (a === "--fixed") {
      const ids = (argv[++i] ?? "").split(",").filter(Boolean);
      if (!ids.length) throw new Refused(USAGE);
      o.fixed.push(...ids);
    } else if (a.startsWith("-") || o.given)
      throw new Refused(`check-and-land: unknown argument ${a}\n${USAGE}`);
    else o.given = a;
  }
  if (!o.given || !o.subject || !(o.waitMin > 0)) throw new Refused(USAGE);
  return o;
}

/** The process groups the command has running. */
export class Groups {
  readonly #graceMs: number;
  readonly #live = new Set<number>();
  #land: number | null = null;
  #stopped = false;

  constructor(graceMs: number) {
    this.#graceMs = graceMs;
  }

  /**
   * CMD ARGS in a group of its own, its output in the file LOG (its stdout in OUT when given; no
   * LOG: passed on). ONSTART gets its pid. Its exit code, 127 when it didn't start. Once an
   * interrupt has come nothing starts, and nothing running answers.
   */
  run(
    cmd: string,
    args: string[],
    o: {
      cwd: string;
      env: Env;
      log?: string;
      out?: string;
      land?: boolean;
      onStart?: (pid: number) => void;
    },
  ): Promise<number> {
    return new Promise((resolve) => {
      if (this.#stopped) return;
      const log = o.log === undefined ? "inherit" : openSync(o.log, "a");
      const out = o.out === undefined ? log : openSync(o.out, "w");
      const child = spawn(cmd, args, {
        cwd: o.cwd,
        env: o.env,
        detached: true,
        stdio: ["ignore", out, log],
      });
      for (const fd of new Set([log, out])) if (typeof fd === "number") closeSync(fd);
      const pid = child.pid;
      if (pid) {
        if (o.land) this.#land = pid;
        else this.#live.add(pid);
        o.onStart?.(pid);
      }
      const ended = (code: number) => {
        if (pid && o.land) this.#land = null;
        else if (pid) this.#live.delete(pid);
        if (!this.#stopped || o.land) resolve(code);
      };
      child.on("error", () => ended(127));
      child.on("exit", (code: number | null, signal: NodeJS.Signals | null) =>
        ended(code ?? 128 + (signal ? constants.signals[signal] : 0)),
      );
    });
  }

  /** What START gives, the group it names through its callback ended with the others. */
  follow<T>(start: (onStart: (pid: number) => void) => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      if (this.#stopped) return;
      let own = 0;
      const onStart = (pid: number) => {
        own = pid;
        this.#live.add(pid);
      };
      start(onStart).then((value) => {
        this.#live.delete(own);
        if (!this.#stopped) resolve(value);
      }, reject);
    });
  }

  /** Ends the groups PIDS, after the grace for good. */
  end(pids: number[]): Promise<void> {
    return endGroups(pids, this.#graceMs);
  }

  /** On SIGNAL: passed to a running `land`, which ends as it does; else every group ended, then EXIT. */
  async interrupt(signal: NodeJS.Signals, exit: (code: number) => void): Promise<void> {
    if (this.#land !== null) return signalGroup(this.#land, signal);
    if (this.#stopped) return;
    this.#stopped = true;
    await this.end([...this.#live]);
    exit(128 + constants.signals[signal]);
  }
}

/** FILE's last LOG_LINES lines, "" when it isn't there. */
function tail(file: string): string {
  try {
    return readFileSync(file, "utf8").trimEnd().split("\n").slice(-LOG_LINES).join("\n");
  } catch {
    // fallback: a child that never started wrote no log
    return "";
  }
}

/** FILE's error line, else its last one: a crashed Node ends on its version. */
function lastWord(file: string): string {
  const lines = tail(file).split("\n");
  return lines.findLast((l) => /^\w*Error\b.*: /.test(l)) ?? lines.at(-1) ?? "";
}

/** A check that gave no answer in its time, and why. */
type Out = { out: string };

/** What `review --wait --json` said: its exit CODE, the verdict in JSON, its last words in LOG. Out when its wait ran out. */
export function codexAnswer(code: number, json: string, log: string): CheckAnswer | Out {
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
  }));
  if (code === 0) return passed(verdict.state === "not-needed" ? said || "none needed" : "clean");
  if (code === 1) return { result: "failed", note: `${findings.length} finding(s)`, findings, others: [] };
  return passed(`no review (${verdict.state}): the code review stands alone`, {
    others: findings,
    codexState: verdict.state,
  });
}

/** The command: its exit code. Throws Refused before any work. */
async function attempt(o: Options, d: Deps, groups: Groups): Promise<number> {
  const { config } = loadConfig({ env: d.env });
  const { branch, topic, name, hotfix } = landTarget(o.given, config);
  if (o.pr && !hotfix) throw new Refused("--pr is a hotfix's: a topic lands through its PR anyway");
  const git = (...args: string[]): string => {
    const text = gitOut(d.dir, ...args);
    if (text === null) throw new Refused(`git ${args.join(" ")} failed in ${d.dir}`);
    return text.trim();
  };
  const dirty = () => git("status", "--porcelain");

  if (d.dir !== join(d.main, ".loops", topic) || git("branch", "--show-current") !== branch)
    throw new Refused(`run check-and-land ${name} in its own worktree, ${join(d.main, ".loops", topic)}`);
  if (!hotfix && !d.isBuilder(topic))
    throw new Refused(`${topic} isn't a builder's topic: land it by the landing skill's steps`);
  if (dirty()) throw new Refused(`commit your work first: ${d.dir} has uncommitted changes`);
  if (!hotfix) {
    const plan = spawnSync(d.risa, ["--no-pin", "backlog", "plans", "status", topic], {
      cwd: d.dir,
      env: d.env,
      encoding: "utf8",
    });
    if (plan.status !== 0)
      throw new Refused(
        `save the plan first (risa backlog plans save ${topic}): ${(plan.stdout || plan.stderr || "").trim()}`,
      );
  }
  let cutOff;
  try {
    cutOff = d.cutOff(branch);
  } catch (e) {
    throw new Refused(
      `${branch}'s landing journal can't be read: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (cutOff)
    throw new Refused(
      `a landing of ${branch} was cut off midway: \`risa land --resume ${branch}\` finishes or undoes it first`,
    );

  const trunk = trunkRef(d.dir, config.branches.trunk);
  if (!trunk) throw new Refused(`no trunk ${config.branches.trunk} in ${d.dir}`);
  const runLog = runLogPath(d.env, d.main);
  const records = skepticDir(d.main, d.env);
  let fixed = fixedOf(readRunLog(runLog), branch);
  /** The small findings to file once the tip AT has landed. */
  const openAt = (at: string): OpenFinding[] => {
    try {
      return openFindings(codeRecordsSince(records, topic), { tip: at, repo: d.dir, fixed });
    } catch (e) {
      throw new Refused(
        `nothing landed: the code reviews' records can't be read: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };
  const named = o.fixed.filter((id) => !fixed.includes(id));
  if (named.length) {
    const ids = openAt(git("rev-parse", "HEAD")).map((f) => f.id);
    const unknown = named.filter((id) => !ids.includes(id));
    if (unknown.length)
      throw new Refused(
        `--fixed ${unknown.join(",")}: no open finding of this landing's code reviews (open: ${ids.join(", ") || "none"})`,
      );
    if (!appendEvent(runLog, "land-fixed", { topic, branch, ids: named }))
      throw new Refused(`--fixed ${named.join(",")} couldn't be kept: ${runLog} can't be written`);
    fixed = [...fixed, ...named];
  }
  const before = attemptsOf(readRunLog(runLog), branch);
  const n = before.next;
  const logs = mkdtempSync(join(tmpdir(), `risa-land-${topic}-${n}-`));
  const file = (name: string) => join(logs, name);
  const times: CheckTime[] = [...before.times];
  let tip = git("rev-parse", "HEAD");

  /** RUN in the run log and in this attempt's times. */
  const record = (run: CheckRun): CheckRun => {
    const { check, result, round, start, seconds } = run;
    const fields = { attempt: n, check, result, ...(round ? { round } : {}), start, seconds };
    times.push(fields);
    appendEvent(runLog, "land-check", { topic, branch, tip, ...fields });
    return run;
  };
  const report = (checks: CheckRun[], toFile: OpenFinding[] = []): void =>
    d.out(reportText({ topic, tip, attempt: n, checks, times, toFile, dir: logs }));
  const since = (at: number) => ({
    start: new Date(at).toISOString(),
    seconds: Math.round((Date.now() - at) / 1000),
  });

  /** A prepare step: DO gives null when it passed, else what it failed on. Returned on a failure. */
  const step = async (check: string, run: () => Promise<CheckAnswer | null> | CheckAnswer | null) => {
    d.out(`check-and-land: ${check}`);
    const at = Date.now();
    const answer = await run();
    if (answer) throw new Returned(record({ check, ...answer, ...since(at) }));
  };
  /** CMD as a prepare step: its log NAME, its last lines the finding when it fails. */
  const command = async (name: string, cmd: string, args: string[], env: Env = d.env) => {
    const log = file(`${name}.log`);
    const code = await groups.run(cmd, args, { cwd: d.dir, env, log });
    if (code === 0) return null;
    return failed(`exit ${code}: the end of ${log}\n${tail(log)}`);
  };
  const risa = (name: string, ...args: string[]) => command(name, d.risa, ["--no-pin", name, ...args]);
  /** The bash library's SCRIPT with ARGS: its status and its stdout. */
  const lib = (script: string, ...args: string[]) =>
    spawnSync("bash", ["-c", `source "$0/shared/lib.sh" && ${script}`, LOOPS, ...args], {
      cwd: d.dir,
      env: d.env,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });

  /** The project's hook NAME on the worktree: its result, its words in the log. */
  const hook = async (name: string, onStart?: (pid: number) => void): Promise<CheckAnswer | null> => {
    const limitMs = o.waitMin * 60_000;
    const args = [d.dir, config.branches.trunk];
    const r: HookResult = await groups.follow((started) =>
      startHook(name, args, {
        env: d.env,
        limitMs,
        onStart: (pid) => {
          started(pid);
          onStart?.(pid);
        },
      }),
    );
    const log = file(`${name}.log`);
    writeFileSync(log, `${[r.out, r.err].filter(Boolean).join("\n")}\n`);
    if (r.ok) return null;
    const why = r.timedOut ? `still running after ${o.waitMin} min, so it was ended` : `exit ${r.status}`;
    return failed(`hooks.${name}: ${why}: the end of ${log}\n${tail(log)}`);
  };

  try {
    await step("sync", () => risa("sync"));
    if (config.hooks?.landPrepare)
      await step("landPrepare", async () => {
        const answer = await hook("landPrepare");
        if (answer || !dirty()) return answer;
        const log = file("landPrepare-commit.log");
        const subject = `chore(${topic}): what hooks.landPrepare changed`;
        const trailer = `${PREPARE_TRAILER}: ${topic}`;
        for (const args of [
          ["add", "-A"],
          ["commit", "-q", "-m", subject, "-m", trailer],
        ])
          if ((await groups.run("git", args, { cwd: d.dir, env: d.env, log })) !== 0)
            return failed(
              `what hooks.landPrepare changed couldn't be committed: the end of ${log}\n${tail(log)}`,
            );
        return null;
      });
    await step("migrations", () => {
      const folder = config.paths?.migrations || DEFAULT_MIGRATIONS;
      const clash = checkBranch({ repo: d.dir, base: trunk, branch: "HEAD", dir: folder });
      if (clash.code === 0) return null;
      return failed(clash.lines.join("\n"));
    });
    const cmd: string = config.commands.staticCheck ?? config.commands.typecheck;
    const base = git("merge-base", trunk, "HEAD");
    const checked = { branch, tip: git("rev-parse", "HEAD"), base, cmd };
    const same = Object.entries(checked);
    const passedStatic = readRunLog(runLog).some(
      (e) => e?.kind === "land-static" && same.every(([key, value]) => e[key] === value),
    );
    if (passedStatic) d.out(`check-and-land: static check: ${checked.tip.slice(0, 7)} already passed it`);
    const staticCheck = async () => {
      try {
        // git excludes the store's plan copies, so no commit could fix one the project's formatter fails.
        for (const copy of await formatPlanCopies(d.dir, config.paths.plans))
          d.out(`check-and-land: formatted the store's plan copy ${copy}`);
      } catch (e) {
        // As check-hook.sh: a fault here fails nothing the check itself wouldn't.
        d.out(`the store's plan copies couldn't be formatted: ${e instanceof Error ? e.message : String(e)}`);
      }
      // What check-hook.sh's static_check hands the project's command.
      const changed = lib('own_changes "$PWD" "$1"', base);
      if (changed.status !== 0)
        return failed(
          `the branch's changed files can't be read: ${changed.stderr.trim() || "no reason given"}`,
        );
      const env = {
        ...d.env,
        RISA_STATIC_CHANGED: changed.stdout.trimEnd(),
        RISA_STATIC_BASE: base,
      };
      const lease = ["--no-pin", "lease", "run", "--label", "static check", "--", "bash", "-c", cmd];
      return command("static", d.risa, lease, env);
    };
    if (!passedStatic) await step("static check", staticCheck);
    await step("worktree", () => {
      const left = dirty();
      return left ? failed(`the static check changed files: look at them and commit\n${left}`) : null;
    });
    if (!passedStatic) appendEvent(runLog, "land-static", { topic, attempt: n, ...checked });
    tip = git("rev-parse", "HEAD");
    const open = lib('pr_for "$1"', branch);
    const pushed = gitOut(d.dir, "ls-remote", "origin", `refs/heads/${branch}`)?.split(/\s/)[0];
    if (open.status !== 0 || !open.stdout.trim() || pushed !== tip)
      await step("pr", () => risa("pr", name, "-m", o.subject));
  } catch (e) {
    if (!(e instanceof Returned)) throw e;
    report([e.run]);
    return 1;
  }

  /** One side-by-side check: started at once, its group ended when it answers or at the limit. */
  const ends: (() => void)[] = [];
  const pids: number[] = [];
  const running = new Set<string>();
  const beside = async (
    check: string,
    run: (onStart: (pid: number) => void) => Promise<CheckAnswer | Out>,
  ): Promise<CheckRun> => {
    const at = Date.now();
    running.add(check);
    let own: number | null = null;
    const limit = new Promise<Out>((resolve) =>
      ends.push(() => resolve({ out: `no answer within ${o.waitMin} min` })),
    );
    const onStart = (pid: number) => {
      own = pid;
      pids.push(pid);
    };
    const answer = await Promise.race([
      run(onStart).catch((e: unknown) => notRun(e instanceof Error ? e.message : String(e))),
      limit,
    ]);
    // What a check that ended left running (a killed reviewer's own commands) goes with it.
    if (own !== null && !("out" in answer)) killGroupNow(own);
    const ended: Omit<CheckRun, "check" | "start" | "seconds"> =
      "out" in answer ? { result: "out", note: answer.out, findings: [], others: [] } : answer;
    const run_ = record({ check, ...ended, ...since(at) });
    running.delete(check);
    const left = running.size ? `; still out: ${[...running].join(", ")}` : "";
    d.out(`check-and-land: ${check}: ${run_.result} after ${Math.round(run_.seconds / 60)} min${left}`);
    return run_;
  };
  const minutes = String(Math.ceil(o.waitMin));
  /** A check that is a file of this release, answering in a file. */
  const child = (name: string, script: string, args: string[]) => async (onStart: (pid: number) => void) => {
    const answer = file(`${name}.json`);
    const log = file(`${name}.log`);
    const code = await groups.run(
      process.execPath,
      [script, ...args, "--tip", tip, "--main", d.main, "--answer", answer, "--minutes", minutes],
      { cwd: d.dir, env: d.env, log, onStart },
    );
    return readAnswer(answer) ?? notRun(`it gave no answer (exit ${code}): ${lastWord(log) || log}`);
  };

  /** The code review passed on the user's word alone, which `land` is then told. */
  let onTheirWord = false;
  const review = async (onStart: (pid: number) => void): Promise<CheckAnswer> => {
    const go = codeGo(records, topic, tip, trunk, d.dir);
    const { round, goals } = go.record ?? {};
    onTheirWord = !go.ok && o.byUser && codeNextRound(records, topic, tip, d.dir) === 4;
    const answer = go.ok
      ? passed(go.line, { ...(goals ? { goals } : {}), ...(round ? { round } : {}) })
      : onTheirWord
        ? passed("no review is left to run past round-3 blockers: on the user's word (--by-user)")
        : await child("code-review", d.reviewFile, [topic, "--dir", logs])(onStart);
    // A verdict with no goals answered (an override, an older record) names those it leaves open.
    if (hotfix || answer.goals || answer.result === "not-run") return answer;
    const open = d.goals(topic, tip).map((goal, i) => ({ n: i + 1, goal, state: "unanswered" as const }));
    return { ...answer, goals: open };
  };
  const codex = async (onStart: (pid: number) => void) => {
    const [json, log] = [file("codex.json"), file("codex.log")];
    const args = ["--no-pin", "review", name, "--wait", minutes, "--json"];
    const code = await groups.run(d.risa, args, { cwd: d.dir, env: d.env, log, out: json, onStart });
    return codexAnswer(code, json, log);
  };

  d.out(`check-and-land: the checks, side by side on ${tip.slice(0, 7)}, for up to ${o.waitMin} min`);
  const limit = setTimeout(() => ends.forEach((end) => end()), o.waitMin * 60_000);
  const checks = await Promise.all([
    beside("code review", review),
    beside("GitHub tests", child("github-tests", d.ciFile, [branch])),
    beside("Codex", codex),
    ...(config.hooks?.landCheck
      ? [beside("landCheck", async (onStart) => (await hook("landCheck", onStart)) ?? passed("exit 0"))]
      : []),
  ]);
  clearTimeout(limit);
  if (checks.some((c) => c.result === "out")) await groups.end(pids.filter(groupAlive));
  let toFile: OpenFinding[];
  try {
    toFile = openAt(tip);
  } catch (e) {
    report(checks);
    throw e;
  }
  report(checks, toFile);
  writeFileSync(file("report.json"), `${JSON.stringify({ tip, attempt: n, checks, toFile }, null, 2)}\n`);
  if (checks.some((c) => c.result === "out")) return TIMED_OUT;
  if (checks.some((c) => c.result !== "passed")) return 1;

  const left = dirty();
  const now = git("rev-parse", "HEAD");
  if (left || now !== tip) {
    d.out(
      `nothing landed: the checks passed ${tip.slice(0, 7)}, and ${
        left ? `${d.dir} has uncommitted changes since:\n${left}` : `${branch} is at ${now.slice(0, 7)} now`
      }\nCommit what you mean to land, then run the same command again.`,
    );
    return 1;
  }
  // The user chooses how a hotfix they started lands: --pr is their word for it.
  const word = hotfix && !o.pr && d.usersHotfix(topic);
  if (o.stopAtReady || word) {
    const how = [
      ...(o.stopAtReady ? ["without --stop-at-ready"] : []),
      ...(word
        ? ["with --pr, once the user, who started this hotfix, has said to land it through a PR"]
        : []),
    ].join(" and ");
    d.out(`ready: ${branch} at ${tip.slice(0, 7)}. The same command ${how}, lands it.`);
    return 0;
  }
  const noCredits = checks.some((c) => c.codexState === "out-of-credits");
  // A hotfix's land takes the user's word only beside --no-review.
  const noReview = hotfix && (noCredits || onTheirWord);
  const land = ["--no-pin", "land", name, ...(hotfix ? ["--pr"] : []), ...(noReview ? ["--no-review"] : [])];
  if (onTheirWord) land.push("--by-user");
  land.push("-m", o.subject);
  const landings = () => landingsOf(readRunLog(runLog), branch);
  const earlier = landings();
  const code = await groups.run(d.risa, land, { cwd: d.dir, env: d.env, land: true });
  d.out(
    [...goalLines(checks), "For the landing report, the times of each attempt:", ...timesLines(times)].join(
      "\n",
    ),
  );
  if (code !== 0) d.out(`risa land ended with exit ${code}: its words are above`);
  // `land` can merge and still end non-zero (a flake it couldn't file): its run log's end says which.
  const landed = code === 0 || landings() > earlier;
  if (toFile.length && !landed) d.out("It didn't land, so the small findings above aren't filed.");
  else if (toFile.length) {
    // Read now: the landing marks the row of a topic it was the last of done. One that merged and
    // stopped short hasn't yet, and an item under the topic would keep its resume from doing it.
    const stopped = () => {
      try {
        return d.cutOff(branch);
      } catch (e) {
        d.out(`${branch}'s landing journal can't be read: ${e instanceof Error ? e.message : String(e)}`);
        return true;
      }
    };
    const under = !hotfix && (code === 0 || !stopped()) && d.rowOpen(topic) ? topic : null;
    const run = (args: string[]) =>
      spawnSync(d.risa, ["--no-pin", "backlog", ...args], { cwd: d.dir, env: d.env, encoding: "utf8" });
    const lines = fileFindings(toFile, { branch, topic: under, run });
    d.out(["The code reviews' small findings, as backlog items:", ...lines].join("\n"));
  }
  return code;
}

/** `check-and-land` with ARGV and D: its exit code. */
export async function checkAndLand(argv: string[], d: Deps, groups = new Groups(d.graceMs)): Promise<number> {
  try {
    return await attempt(optionsOf(argv), d, groups);
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    d.out(e.message);
    return 1;
  }
}

/** checkAndLand as this process: a TERM, INT or HUP ends its children first. */
export async function runAsProcess(argv: string[], d: Deps): Promise<void> {
  const groups = new Groups(d.graceMs);
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
    process.on(signal, () => void groups.interrupt(signal, (code) => process.exit(code)));
  process.exit(await checkAndLand(argv, d, groups));
}

/** The goals of a topic's card a code review of a tip answers, asked in worktree CWD: a failed read throws, never none. */
export const goalsIn =
  (cwd: string, env: NodeJS.ProcessEnv): Deps["goals"] =>
  (topic, tip) => {
    const args = [join(LOOPS, "commands", "skeptic-front.ts"), "goals", "--topic", topic, "--tip", tip];
    const r = spawnSync(process.execPath, args, { cwd, env, encoding: "utf8" });
    if (r.status !== 0)
      throw new Error(`${topic}'s goals can't be read: ${(r.stderr || `exit ${r.status}`).trim()}`);
    return JSON.parse(r.stdout) as string[];
  };

if (isMain(import.meta.url)) {
  const env = process.env;
  const top = gitOut(process.cwd(), "rev-parse", "--show-toplevel")?.trim();
  const common = gitOut(process.cwd(), "rev-parse", "--path-format=absolute", "--git-common-dir")?.trim();
  if (!top || !common) throw new Error("check-and-land: run it in the topic's worktree");
  const main = realpathSync(join(common, ".."));
  await runAsProcess(process.argv.slice(2), {
    dir: realpathSync(top),
    main,
    env,
    risa: join(LOOPS, "..", "bin", "risa"),
    reviewFile: join(LOOPS, "commands", "code-review-front.ts"),
    ciFile: join(import.meta.dirname, "ci-check.ts"),
    isBuilder: (topic) => builderTopic(topic, main, { env }),
    goals: goalsIn(top, env),
    usersHotfix: (topic) => hotfixRecord(topic, main, env).users,
    rowOpen: (topic) => {
      try {
        const flags = rowFlags(topic, main, env);
        return flags.includes("builder") && !flags.includes("done");
      } catch (e) {
        console.error(
          `check-and-land: ${topic}'s row can't be read (${e instanceof Error ? e.message : e}), so its findings go to the inbox`,
        );
        return false;
      }
    },
    cutOff: (branch) =>
      journalOf({ config: loadConfig({ env }).config, env, root: join(main, ".loops") }).get(branch) !== null,
    out: (line) => console.log(line),
    graceMs: 5000,
  });
}
