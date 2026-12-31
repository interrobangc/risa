// `risa check-and-land`: a builder's whole landing, or a hotfix's, as one call (landing-call-0,
// landing-call-1).
//
//   check-and-land <topic>|hotfix/<name> -m "<subject>" [--wait <min>] [--stop-at-ready] [--pr]
//                  [--fixed <id>[,<id>…]] [--by-user | --order <p-id>] [--local-check <p-id>]
//   check-and-land <topic>|hotfix/<name> --review-only [--wait <min>] [--fixed <id>[,<id>…]]
//       the code review alone, ahead of the landing: run while the builder's own checks end (RISA-6200). Step 1,
//       then the review on that commit, which nothing is synced into, pushed or landed. Its record is any
//       code review's, so its go holds for the landing's call by the gate's own rules (land-skeptic.ts codeGo)
//       and its blockers count as a round; it is a `land-review` event, no attempt. Exit 0 on a go
//
// Run in the topic's or the hotfix's own worktree (land-target.ts), the builder's. In order:
//   1. it refuses, before any work: outside that worktree, a topic that isn't a builder's, work
//      that isn't committed, a plan copy that isn't saved, a landing cut off midway (a hotfix has
//      no plan and no builder's row). All of it with the landing held, at the commit the builder's worktree is
//      at (landing-tree.ts holdLanding); then it says it has begun, which is what `risa job start` returns on.
//      From there the builder goes on editing and committing, and none of it is in this landing, which gets a
//      worktree of its own at that commit, where all that follows runs;
//   2. prepare (check-prepare.ts), returning at once on a failure: GitHub's copy of the branch has no commit the landing lacks, `sync`, `hooks.landPrepare` (what it changed
//      is committed), the migration clash, the project's static check (skipped when this tip already
//      passed it: a `land-static` event);
//   3. on that tip (check-side.ts): the code review (commands/code-review-front.ts) first, which ends the call, exit 1,
//      unless it says go. Then `pr` (the push, and Codex's ask; skipped when the open PR already holds the tip), and side by side the GitHub tests
//      (ci-check.ts), Codex (`review --wait`; its findings below P1 are filed, not fixed, once the other checks have passed: codex-late.ts) and `hooks.landCheck`. All end, or the time limit (--wait, 45 minutes
//      for them together, so that the whole call mostly ends within the hour its session's
//      prompt cache lives, RISA-4720) ends what is left. The trunk moving into a conflict with the tip meanwhile is a failed check, exit 1: the builder's session is messaged at once and the checks finish (trunk-watch.ts, RISA-5195, RISA-5451); with none to message they are ended. As each ends, a line says which are still out;
//   4. one report of everything (landing-report.ts), the whole logs in a folder under $TMPDIR;
//   5. all passed: `land`, told of the landing's worktree (RISA_LANDING_TREE), which decides for
//      itself, its refusals as ever, the plan saved first if it was edited since (RISA-4948). --stop-at-ready stops before it; the same call without it
//      lands later, reusing what still holds. A hotfix lands through its PR; one the user
//      started (its session record) stops there too, until --pr says they gave their word. Past
//      round-3 blockers no review is left to run: --by-user, the user's word, passes the code review
//      then, and only then, and `land` is told so (RISA-4727);
//   6. once landed, each small finding of its code reviews is filed as a backlog item
//      (file-findings.ts), in the topic while it has more to build, else in the project's bug topic,
//      but those --fixed named by the ids the report gives them, on this call or an earlier one (a
//      `land-fixed` event in the run log). The exit code stays the landing's.
// However it ends, the builder's branch is moved up to what the landing added when nothing was committed
// there since, else its next `sync` brings it in, and the landing's worktree goes.
// Exit 0 landed or ready; 1 a failure or a refusal; 75 a check still out at the time limit; else
// `land`'s own.
//
// Every command it starts runs in a process group of its own, so that a time limit or an
// interrupt ends all of it: TERM first, KILL after a grace. `land` alone is never killed: a signal
// is passed to it, and its journal says what it left.
//
// Each check, and each step that returned early, is a `land-check` event in the run log
// (run-log.ts), which the report's times and attempt number come from.
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRunLog, appendEvent, runLogPath } from "./run-log.ts";
import { codeRecordsSince, gitOut, skepticDir, trunkRef } from "../review/door.ts";
import { configPath, loadConfig, storeNameOf } from "../config/config.ts";
import { builderTopic } from "../planning/door.ts";
import "../config/config-or-exit.ts";
import { URGENT_TOPIC } from "../scheduling/door.ts";
import { callerSession } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { isLedgerId } from "../shared/ledger-id.ts";
import { type Attempt, Groups, WAIT_MIN, tail } from "./check-groups.ts";
import { prepare } from "./check-prepare.ts";
import { LAND_ORDER, onOrder, orderRefusedIn } from "./on-order.ts";
import { type Place, TIMED_OUT, TRUNK_CHECK, runChecks } from "./check-side.ts";
import { bugTopic, lateLines, lateOf } from "./codex-late.ts";
import { type OpenFinding, fileFindings, openFindings, takesItems } from "./file-findings.ts";
import { JOB_BEGUN } from "../jobs/door.ts";
import { journalOf } from "./journal-store.ts";
import { hotfixRecord, landTarget } from "./land-target.ts";
import { LANDING_TREE, landingRef } from "./landing-ref.ts";
import { type Hold, type Tree, TreeRefused, configOf, envIn, holdLanding, openTree } from "./landing-tree.ts";
import {
  AHEAD,
  type CheckRun,
  type CheckTime,
  attemptsOf,
  fixedOf,
  goalLines,
  landingsOf,
  lateFiled,
  reportText,
  timesLines,
} from "./landing-report.ts";

const LOOPS = join(import.meta.dirname, "..");
const USAGE =
  'usage: check-and-land <topic>|<hotfix branch> -m "<subject>" [--wait <min>] [--stop-at-ready] [--pr (a hotfix only)] [--fixed <id>[,<id>…]] [--by-user | --order <p-id> (past round-3 blockers)] [--local-check <p-id> (while GitHub refuses the jobs for billing)]\n       check-and-land <topic>|<hotfix branch> --review-only [--wait <min>] [--fixed <id>[,<id>…]]';

type Env = NodeJS.ProcessEnv;
type Config = ReturnType<typeof loadConfig>["config"];

/** What the command starts and asks: the real ones, or a test's stand-ins. */
export type Deps = {
  /** the worktree it runs in */
  dir: string;
  /** the main checkout */
  main: string;
  env: Env;
  /** this release's own command, and the files of it that are two checks and whose the static check is (static-by.ts) */
  risa: string;
  reviewFile: string;
  ciFile: string;
  staticFile: string;
  isBuilder(topic: string): boolean;
  /** whether the user started the hotfix whose session is TOPIC */
  usersHotfix(topic: string, env: Env): boolean;
  /** whether an item filed under TOPIC, whose commit TIP just landed, is still built there (file-findings.ts takesItems) */
  takesItems(topic: string, tip: string, env: Env): boolean;
  /** the goals of TOPIC's card a code review of TIP answers (commands/skeptic-front.ts goals) */
  goals(topic: string, tip: string, at: Place): string[];
  /** why the user's order ORDER, in the ledger of their words, doesn't hold now (STANDING: as any order covering that project); null: it does */
  orderRefused(order: string, at: Place & { standing?: string }): string | null;
  /** whether a landing of BRANCH was cut off midway */
  cutOff(branch: string, config: Config): boolean;
  out(line: string): void;
  /** told once, as the landing is held at its commit: what the builder does from here on is no part of it */
  begun(): void;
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
  /** the order of the user's it lands on in place of their word (on-order.ts); "": none */
  order: string;
  /** the order on which a recorded full check stands in for a run GitHub refused (local-check.ts); "": none */
  localCheck: string;
  /** the code review alone, ahead of the landing */
  reviewOnly: boolean;
  fixed: string[];
};

/** A refusal before any work: its line, and exit 1. */
class Refused extends Error {}

function optionsOf(argv: string[]): Options {
  const o: Options = {
    given: "",
    subject: "",
    waitMin: WAIT_MIN,
    stopAtReady: false,
    pr: false,
    byUser: false,
    order: "",
    localCheck: "",
    reviewOnly: false,
    fixed: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-m") o.subject = argv[++i] ?? "";
    else if (a === "--wait") o.waitMin = /^\d+(\.\d+)?$/.test(argv[++i] ?? "") ? Number(argv[i]) : 0;
    else if (a === "--stop-at-ready") o.stopAtReady = true;
    else if (a === "--pr") o.pr = true;
    else if (a === "--review-only") o.reviewOnly = true;
    else if (a === "--by-user") o.byUser = true;
    else if (a === "--order") {
      o.order = argv[++i] ?? "";
      if (!isLedgerId(o.order)) throw new Refused(USAGE);
    } else if (a === "--local-check") {
      o.localCheck = argv[++i] ?? "";
      if (!isLedgerId(o.localCheck)) throw new Refused(USAGE);
    } else if (a === "--fixed") {
      const ids = (argv[++i] ?? "").split(",").filter(Boolean);
      if (!ids.length) throw new Refused(USAGE);
      o.fixed.push(...ids);
    } else if (a.startsWith("-") || o.given)
      throw new Refused(`check-and-land: unknown argument ${a}\n${USAGE}`);
    else o.given = a;
  }
  const lands = o.subject || o.stopAtReady || o.pr || o.byUser || o.order || o.localCheck;
  if (!o.given || !(o.waitMin > 0) || (o.byUser && o.order) || (o.reviewOnly ? lands : !o.subject))
    throw new Refused(USAGE);
  return o;
}

/** Git ARGS in DIR, trimmed; one that fails is a refusal. */
function gitIn(dir: string, args: string[]): string {
  const text = gitOut(dir, ...args);
  if (text === null) throw new Refused(`git ${args.join(" ")} failed in ${dir}`);
  return text.trim();
}

/** The orders a landing by hand takes too, named for TOPIC's own commands (RISA-6040); "" with none on the call. */
function stepsWith({ order, localCheck }: Options, risa: string, topic: string): string {
  const flags = [order && ` --order ${order}`, localCheck && ` --local-check ${localCheck}`].join("");
  return flags && `: \`${risa} pr ${topic}\`, then \`${risa} land ${topic}${flags} -m "<subject>"\``;
}

/** The command: its exit code. Throws Refused before any work. */
async function attempt(o: Options, d: Deps, groups: Groups): Promise<number> {
  const { config } = loadConfig({ path: configPath(d.env, d.dir) });
  const { branch, topic, name, hotfix } = landTarget(o.given, config);
  if (o.pr && !hotfix) throw new Refused("--pr is a hotfix's: a topic lands through its PR anyway");
  const git = (...args: string[]) => gitIn(d.dir, args);

  if (d.dir !== join(d.main, ".loops", topic) || git("branch", "--show-current") !== branch)
    throw new Refused(`run check-and-land ${name} in its own worktree, ${join(d.main, ".loops", topic)}`);
  if (!hotfix && !d.isBuilder(topic))
    throw new Refused(
      `${topic} isn't a builder's topic: land it by the landing skill's steps${stepsWith(o, config.tool.prd, topic)}`,
    );
  const target = { config, branch, topic, name, hotfix };
  let hold: Hold;
  try {
    hold = holdLanding({ main: d.main, home: d.dir, branch, say: d.out });
  } catch (e) {
    if (!(e instanceof TreeRefused)) throw e;
    throw new Refused(`nothing landed: ${e.message}`);
  }
  // Ended before it has a worktree, whose close is then what hears of it.
  groups.watch({ started() {}, ended() {}, stopped: async () => hold.letGo() });
  try {
    return await landHeld(o, d, groups, hold, target);
  } finally {
    // Closed with its worktree, it is let go of already.
    hold.letGo();
  }
}

type Target = { config: Config; branch: string; topic: string; name: string; hotfix: boolean };

/** The landing HOLD begins, of TARGET: its last refusals, then its work. Its exit code. */
async function landHeld(o: Options, d: Deps, groups: Groups, hold: Hold, target: Target): Promise<number> {
  const { config, branch, topic, name, hotfix } = target;
  const { at } = hold;
  const git = (...args: string[]) => gitIn(d.dir, args);
  if (git("status", "--porcelain"))
    throw new Refused(`commit your work first: ${d.dir} has uncommitted changes`);
  // On the commit's config once there is a worktree for it: the builder may be editing theirs.
  let backlogEnv = d.env;
  const backlog = (args: string[]) =>
    spawnSync(d.risa, ["--no-pin", "backlog", ...args], { cwd: d.dir, env: backlogEnv, encoding: "utf8" });
  const planStatus = () => backlog(["plans", "status", topic]);
  /** The plan, edited since the landing was called, saved: "" or why it couldn't be. */
  const savePlan = (): string => {
    const saved = backlog(["plans", "save", topic, "-m", `docs(${topic}): the plan as its landing starts`]);
    if (saved.status !== 0) return (saved.stderr || saved.stdout || "it gave no reason").trim();
    d.out(`saved ${topic}'s plan, edited since the landing was called`);
    return "";
  };
  const plan = hotfix ? null : planStatus();
  if (plan && plan.status !== 0) {
    const why = (plan.stdout || plan.stderr || "").trim() || "unsaved";
    throw new Refused(`save the plan first (risa backlog plans save ${topic}): ${why}`);
  }
  let cutOff;
  try {
    cutOff = d.cutOff(branch, config);
  } catch (e) {
    throw new Refused(
      `${branch}'s landing journal can't be read: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (cutOff)
    throw new Refused(
      `a landing of ${branch} was cut off midway: \`risa land --resume ${branch}\` finishes or undoes it first`,
    );

  const found = trunkRef(d.dir, config.branches.trunk);
  if (!found) throw new Refused(`no trunk ${config.branches.trunk} in ${d.dir}`);
  const trunk: string = found;
  const runLog = runLogPath(d.env, d.main);
  const records = skepticDir(d.main, d.env);
  /** What a landing of TIP on the user's order is said to land on (on-order.ts); "" with no order. */
  const orderWord = (tip: string, place: Place): string => {
    if (!o.order) return "";
    const asked = { order: o.order, topic, tip, trunk, repo: place.cwd, records };
    const said = onOrder(asked, (order) => d.orderRefused(order, place));
    if ("no" in said) throw new Refused(`nothing landed: ${said.no}`);
    return said.word;
  };
  orderWord(at, { cwd: d.dir, env: d.env });
  const unheld = o.localCheck
    ? d.orderRefused(o.localCheck, { cwd: d.dir, env: d.env, standing: storeNameOf(config) })
    : null;
  if (unheld) throw new Refused(`nothing landed: --local-check ${o.localCheck} doesn't hold: ${unheld}`);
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
    const ids = openAt(at).map((f) => f.id);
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
  const n = o.reviewOnly ? AHEAD : before.next;
  const logs = mkdtempSync(join(tmpdir(), `risa-land-${topic}-${n}-`));
  const file = (name: string) => join(logs, name);
  // Named here, in the builder's worktree: in the landing's its folder names no session, and the code review
  // would take the author for the default program's.
  const session = callerSession(d.main, d.env, d.dir);
  const env = session ? { ...d.env, RISA_SESSION_NAME: session } : d.env;
  let tree: Tree;
  try {
    d.begun();
    d.out(`check-and-land: a worktree of its own for ${branch} at ${at.slice(0, 7)}: go on working in yours`);
    const home = { main: d.main, home: d.dir, branch };
    const log = file("install.log");
    tree = await openTree({ ...home, hold, env, groups, log, tail, say: d.out });
  } catch (e) {
    if (!(e instanceof TreeRefused)) throw e;
    throw new Refused(`nothing landed: ${e.message}`);
  }
  try {
    return await landTree();
  } finally {
    await tree.close();
  }

  /** The rest, in the landing's worktree, which holds the commit alone and which nobody else touches. */
  async function landTree(): Promise<number> {
    const { dir } = tree;
    const inTree = (...args: string[]) => gitIn(dir, args);
    const treeEnv = envIn(env, dir);
    // The commit's own config, as every command started there reads it.
    const config = configOf(env, dir);
    backlogEnv = { ...treeEnv, RISA_CONFIG_FOUND: "" };
    const times: CheckTime[] = [...before.times];
    const a: Attempt = {
      dir,
      main: d.main,
      home: d.dir,
      env: treeEnv,
      landEnv: { ...treeEnv, [LANDING_TREE]: dir },
      risa: d.risa,
      config,
      apart: tree.apart,
      rejoin: tree.rejoin,
      reset: tree.reset,
      adopt: tree.adopt,
      branch,
      ref: landingRef(branch),
      topic,
      name,
      hotfix,
      trunk,
      subject: o.subject,
      waitMin: o.waitMin,
      n,
      tip: inTree("rev-parse", "HEAD"),
      runLog,
      groups,
      out: d.out,
      logs,
      file,
      git: inTree,
      staticOnGithub: false,
      record(run) {
        const { check, result, unreviewed, round, start, seconds } = run;
        const more = { ...(unreviewed ? { unreviewed } : {}), ...(round ? { round } : {}) };
        const fields = { attempt: n, check, result, ...more, start, seconds };
        times.push(fields);
        const { attempt: _, ...ahead } = fields;
        if (o.reviewOnly) appendEvent(runLog, "land-review", { topic, branch, tip: a.tip, ...ahead });
        else appendEvent(runLog, "land-check", { topic, branch, tip: a.tip, ...fields });
        return run;
      },
    };
    const report = (checks: CheckRun[], toFile: OpenFinding[] = []): void =>
      d.out(reportText({ topic, tip: a.tip, attempt: n, checks, times, toFile, dir: logs }));

    const failedStep = o.reviewOnly ? null : await prepare(a, d.staticFile);
    if (failedStep) {
      report([failedStep]);
      d.out(`Fix it in ${d.dir} and commit, then run the same command again.`);
      return 1;
    }
    const { tip } = a;
    const { reviewFile, ciFile, goals } = d;
    const byUser = o.byUser || Boolean(o.order);
    const { reviewOnly, localCheck } = o;
    const side = { reviewFile, ciFile, goals, records, byUser, reviewOnly, localCheck };
    const { checks, onTheirWord } = await runChecks(a, side);
    // What a check wrote in the worktree, or committed there, is no part of the commit they were given.
    const left =
      inTree("status", "--porcelain") || (inTree("rev-parse", "HEAD") === tip ? "" : "commits of its own");
    if (left) d.out(`left out of this landing, what a check changed in its worktree:\n${left}`);
    a.reset(tip);
    // Kept for the report of the call that lands: this one may hold yet, or stop at ready (RISA-5169).
    for (const filed of lateOf(checks))
      if (!appendEvent(runLog, "land-late", { topic, branch, ...filed }))
        d.out(
          `${runLog} can't be written, so a later call's report won't name this late Codex finding, filed and its thread resolved: name it in the landing report yourself:\n  - ${filed.item}: ${filed.where}: ${filed.what}`,
        );
    let toFile: OpenFinding[];
    try {
      toFile = openAt(tip);
    } catch (e) {
      report(checks);
      throw e;
    }
    report(checks, toFile);
    writeFileSync(a.file("report.json"), `${JSON.stringify({ tip, attempt: n, checks, toFile }, null, 2)}\n`);
    // The trunk moved into a conflict: a check still out is no reason to call again, as waiting on it lands nothing.
    if (checks.some((c) => c.check === TRUNK_CHECK)) return 1;
    if (checks.some((c) => c.result === "out")) return TIMED_OUT;
    if (checks.some((c) => c.result !== "passed")) return 1;

    if (o.reviewOnly) {
      d.out(
        `reviewed: ${branch} at ${tip.slice(0, 7)}. Its go holds for the landing's call, past a sync or a commit of ordinary docs alone.`,
      );
      return 0;
    }

    // The user chooses how a hotfix they started lands: --pr is their word for it.
    const word = hotfix && !o.pr && d.usersHotfix(topic, a.env);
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
    // The plan's _Status_ is edited while the checks run: saved where it can be. The plan the landing was called
    // with is saved already, so an edit since (half made, or the store out of reach) stops nothing.
    const unsaved = !hotfix && planStatus().status !== 0 ? savePlan() : "";
    if (unsaved)
      d.out(
        `${topic}'s plan, edited since the landing was called, couldn't be saved: ${unsaved}\nIt lands by the plan saved before it. Save yours when it is whole (risa backlog plans save ${topic}).`,
      );
    const noCredits = checks.some((c) => c.codexState === "out-of-credits");
    // A hotfix's land takes the user's word only beside --no-review; an order (LAND_ORDER) stands in for its code
    // review alone, never for a review of Codex's that can be had (RISA-5767).
    const noReview = hotfix && (noCredits || (onTheirWord && !o.order));
    const land = [
      "--no-pin",
      "land",
      name,
      ...(hotfix ? ["--pr"] : []),
      ...(noReview ? ["--no-review"] : []),
    ];
    // An order named stays the ground it lands on, whatever is recorded meanwhile (an override, say).
    if (onTheirWord || o.order) land.push("--by-user");
    if (localCheck) land.push("--local-check", localCheck);
    land.push("-m", o.subject);
    // Again: the order may be dropped, or one who said yes say no, while the checks ran.
    const landsOn = orderWord(tip, { cwd: dir, env: a.env });
    const landings = () => landingsOf(readRunLog(runLog), branch);
    const earlier = landings();
    const logged = readRunLog(runLog);
    const late = lateFiled(logged, branch);
    const code = await groups.run(d.risa, land, {
      cwd: dir,
      env: landsOn ? { ...a.landEnv, [LAND_ORDER]: o.order } : a.landEnv,
      land: true,
    });
    // What `land` itself filed, after its own sync (codex-late-acts.ts): its landing's end hides them from a later read.
    const since = readRunLog(runLog).slice(logged.length);
    late.push(
      ...lateFiled(
        since.filter((e) => e.kind === "land-late"),
        branch,
      ),
    );
    d.out(
      [
        ...goalLines(checks),
        ...lateLines(late),
        "For the landing report, the times of each attempt:",
        ...timesLines(times),
      ].join("\n"),
    );
    if (code !== 0) d.out(`risa land ended with exit ${code}: its words are above`);
    // `land` can merge and still end non-zero (a flake it couldn't file): its run log's end says which.
    const landed = code === 0 || landings() > earlier;
    if (landed && landsOn) {
      const text = `${branch} landed past its code review rounds ("${o.subject}", ${tip.slice(0, 7)}), on ${landsOn}`;
      const args = ["--no-pin", "ask", "--topic", topic, "--report", text];
      const told = spawnSync(d.risa, args, {
        cwd: d.dir,
        env: backlogEnv,
        encoding: "utf8",
        timeout: 120_000,
      });
      // Its own words, whole: with the hub down it queues the report, which the user can't see yet.
      const said = [told.stdout, told.stderr, told.error?.message].map((t) => t?.trim()).filter(Boolean);
      d.out(
        told.status === 0
          ? [`The user's report: ${text}`, ...said].join("\n")
          : `NOT TOLD the user (${said.join("; ") || `exit ${told.status}`}): file it yourself, risa ask --topic ${topic} --report "<this>": ${text}`,
      );
    }
    if (toFile.length && !landed) d.out("It didn't land, so the small findings above aren't filed.");
    else if (toFile.length) {
      // Read now: the landing marks the row of a topic it was the last of done. One that merged and
      // stopped short hasn't yet, and an item under the topic would keep its resume from doing it.
      const stopped = () => {
        try {
          return d.cutOff(branch, a.config);
        } catch (e) {
          d.out(`${branch}'s landing journal can't be read: ${e instanceof Error ? e.message : String(e)}`);
          return true;
        }
      };
      let under: string | null = null;
      if (!hotfix && (code === 0 || !stopped())) {
        // What a review leaves is never urgent: filed there, each batch's findings opened the next (RISA-5863).
        const own = topic !== URGENT_TOPIC && d.takesItems(topic, tip, a.env);
        // A topic with nothing left to build is never started again, so nobody would build them there (RISA-6291).
        under = own ? topic : ((await bugTopic({ backlog, say: d.out }))[1] ?? null);
      }
      const lines = fileFindings(toFile, { branch, topic: under, run: backlog });
      d.out(["The code reviews' small findings, as backlog items:", ...lines].join("\n"));
    }
    return code;
  }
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

/** The goals of a topic's card a code review of a tip answers, asked at a place: a failed read throws, never none. */
export const goalsIn: Deps["goals"] = (topic, tip, { cwd, env }) => {
  const args = [join(LOOPS, "commands", "skeptic-front.ts"), "goals", "--topic", topic, "--tip", tip];
  const r = spawnSync(process.execPath, args, { cwd, env, encoding: "utf8" });
  if (r.status !== 0)
    throw new Error(`${topic}'s goals can't be read: ${(r.stderr || `exit ${r.status}`).trim()}`);
  return JSON.parse(r.stdout) as string[];
};

if (isMain(import.meta.url)) {
  const env = process.env;
  // Its job's alone: what the landing starts may run jobs of its own.
  const begun = env[JOB_BEGUN];
  delete env[JOB_BEGUN];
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
    staticFile: join(import.meta.dirname, "static-by.ts"),
    isBuilder: (topic) => builderTopic(topic, main, { env }),
    goals: goalsIn,
    orderRefused: orderRefusedIn,
    usersHotfix: (topic, env) => hotfixRecord(topic, main, env).users,
    takesItems: (topic, tip, env) => takesItems(topic, { main, tip, env }),
    cutOff: (branch, config) => journalOf({ config, env, root: join(main, ".loops") }).get(branch) !== null,
    out: (line) => console.log(line),
    begun: () => void (begun && writeFileSync(begun, "")),
    graceMs: 5000,
  });
}
