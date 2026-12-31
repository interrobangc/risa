// What `risa check-and-land` (check-and-land.ts) does before its checks, in order: GitHub's copy of the branch
// looked at (one with commits the landing lacks refuses the push, RISA-6210), sync,
// `hooks.landPrepare`, the doc budget (on the merge with the trunk, as `pr` and `land` read it, so that a doc
// a few bytes over costs no static check: RISA-4740), the migration clash, the project's static check (where GitHub's run doesn't make it: static-by.ts). The first that
// fails ends the attempt. The PR, which asks Codex, is a step of its own (openPr): the checks open it once the code
// review has said go (check-side.ts, RISA-6200). Every step works in the landing's own worktree, a project's own command off its branch.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PREPARE_TRAILER, gitOut } from "../review/door.ts";
import { type CheckAnswer, failed } from "./check-answer.ts";
import { type Attempt, runHook, since, tail } from "./check-groups.ts";
import { TreeRefused, configOf, installIn } from "./landing-tree.ts";
import { DEFAULT_MIGRATIONS, checkBranch } from "./land-migrations.ts";
import type { CheckRun } from "./landing-report.ts";
import { LANDING_BRANCH } from "./landing-ref.ts";
import { appendEvent, readRunLog } from "./run-log.ts";
import type { StaticBy } from "./static-by.ts";
import { fullCheckPassed, plainDocs } from "./tip-checks.ts";

const LOOPS = join(import.meta.dirname, "..");

/** The files whose change means the project's packages are installed again. */
const PACKAGES = ["pnpm-lock.yaml", "package-lock.json", "yarn.lock", ":(glob)**/package.json"];

/** A prepare step that failed, which the command returns on at once. */
class Returned extends Error {
  readonly run: CheckRun;
  constructor(run: CheckRun) {
    super(run.note);
    this.run = run;
  }
}

/** How many of the last runs of the static check its expected time is read from. */
const TIMED_RUNS = 5;

/**
 * The seconds the static check CMD may be expected to hold its lease, as `lease run`'s words: the longest of its
 * last runs in EVENTS, the project's run log, the wait for the lease not counted. Unsaid, it counts as ten
 * minutes, so a check of one minute waited behind every other (RISA-5869). None timed yet: no words.
 */
export function expectedOf(events: any[], cmd: string): string[] {
  const took = events
    .filter((e) => e?.kind === "land-static" && e.cmd === cmd && Number(e.held) > 0)
    .slice(-TIMED_RUNS)
    .map((e) => Number(e.held));
  return took.length ? ["--expect", String(Math.ceil(Math.max(...took)))] : [];
}

/**
 * The docs changed since FROM, when nothing else did: their format is then all the static check could say
 * anew, as the doc budget is a step of its own (RISA-5751). FROM is the last tip of attempt A that passed
 * that check, with this tip's merge base, so no sync came between: a trunk that moved on without one is in
 * neither tree, and changes nothing the check reads. Or it is that base itself, a commit of the trunk's, for
 * a branch that is docs alone from its first call on (RISA-5787). Null: there is more to check, or git or the
 * check plan can't say.
 */
function docsSince(a: Attempt, from: string | undefined): string[] | null {
  if (!from || gitOut(a.dir, "merge-base", "--is-ancestor", from, "HEAD") === null) return null;
  const files = gitOut(a.dir, "diff", "--name-only", "--no-renames", "-z", from, "HEAD")
    ?.split("\0")
    .filter(Boolean);
  if (!files) a.out("check-and-land: git can't say what changed since: the whole static check runs");
  if (!files?.length) return null;
  try {
    return plainDocs(files, a.env, a.dir) ? files : null;
  } catch (e) {
    a.out(
      `check-and-land: the check plan can't be read (${e instanceof Error ? e.message : String(e)}): the whole static check runs`,
    );
    return null;
  }
}

/** How many of the commits only GitHub's copy has are named. */
const NAMED_COMMITS = 10;

/**
 * The commits GitHub's copy of attempt A's branch has and the landing doesn't, as a failure: `pr` never forces its
 * push, so it would be refused there, after every other step. Null: none, no copy yet, or it can't be read, which is said.
 */
function pushedAhead(a: Attempt): CheckAnswer | null {
  const unread = () => {
    a.out(
      `check-and-land: GitHub's copy of ${a.branch} can't be read: the push will say if it has other commits`,
    );
    return null;
  };
  const listed = gitOut(a.dir, "ls-remote", "origin", `refs/heads/${a.branch}`);
  if (listed === null) return unread();
  const pushed = listed.split(/\s/)[0];
  if (!pushed) return null;
  const here = () => gitOut(a.dir, "cat-file", "-e", `${pushed}^{commit}`) !== null;
  if (!here() && gitOut(a.dir, "fetch", "--quiet", "--no-tags", "origin", `refs/heads/${a.branch}`) === null)
    return unread();
  const extra = here() ? gitOut(a.dir, "log", "--format=%h %s", `HEAD..${pushed}`) : null;
  if (extra === null) return unread();
  const commits = extra.split("\n").filter(Boolean);
  if (!commits.length) return null;
  const more = commits.length - NAMED_COMMITS;
  return failed(
    [
      `GitHub's copy of ${a.branch} has ${commits.length} commit(s) yours lacks, and the push is never forced:`,
      ...commits.slice(0, NAMED_COMMITS).map((c) => `  ${c}`),
      ...(more > 0 ? [`  and ${more} more`] : []),
      `Merge them in ${a.home}: \`git merge ${pushed}\`, or \`git merge -s ours ${pushed}\` once you have seen that yours holds all of their work`,
    ].join("\n"),
  );
}

/** Whose the static check of attempt A's tip is, by FILE (static-by.ts); this machine's when it can't say. */
async function staticBy(a: Attempt, tip: string, file: string): Promise<StaticBy> {
  const [out, log] = [a.file("static-by.json"), a.file("static-by.log")];
  const args = [file, a.branch, "--base", a.trunk, "--tip", tip, "--main", a.main];
  const env = { ...a.env, [LANDING_BRANCH]: a.branch };
  const code = await a.groups.run(process.execPath, args, { cwd: a.dir, env, log, out });
  try {
    return JSON.parse(readFileSync(out, "utf8")) as StaticBy;
  } catch {
    // fallback: said in the landing's output; the check then runs here, as it did before
    return { github: false, why: `whether GitHub's run makes it can't be told (exit ${code}: ${log})` };
  }
}

/** A prepare step shorter than this many seconds isn't timed in the output. */
const TIMED_FROM = 5;

/**
 * What a prepare step says of its SECONDS, so that a slow start is told from the landing's log alone
 * (RISA-5849), and of the WAITED ones among them until its lease was given, however few. Null: too short.
 */
export function tookLine(check: string, seconds: number, waited = 0): string | null {
  if (seconds < TIMED_FROM) return null;
  const queued = waited > 0 ? `, ${waited} s of it waiting for its turn` : "";
  return `check-and-land: ${check}: took ${seconds} s${queued}`;
}

/** What attempt A's steps are made of. */
function stepsOf(a: Attempt) {
  /** landing-lib.sh's SCRIPT, lib.sh's with it, with ARGS: its status and its stdout. */
  const lib = (script: string, ...args: string[]) =>
    spawnSync("bash", ["-c", `source "$0/landing/landing-lib.sh" && ${script}`, LOOPS, ...args], {
      cwd: a.dir,
      env: a.env,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  /** CMD as a step: its log NAME, its last lines the finding when it fails. */
  const command = async (name: string, cmd: string, args: string[], env = a.env, alone = false) => {
    const log = a.file(`${name}.log`);
    const code = await a.groups.run(cmd, args, { cwd: a.dir, env, log, alone });
    if (code === 0) return null;
    return failed(`exit ${code}: the end of ${log}\n${tail(log)}`);
  };
  /** Says how long CHECK took since AT, WAITED seconds of it for a lease. */
  const timed = (check: string, at: number, waited = 0) => {
    const line = tookLine(check, since(at).seconds, waited);
    if (line) a.out(line);
  };
  /** A step: RUN gives null when it passed, else what it failed on. Thrown (Returned) on a failure. */
  const step = async (
    check: string,
    run: () => Promise<CheckAnswer | null> | CheckAnswer | null,
    { at = Date.now(), waited = (): number => 0 } = {},
  ) => {
    a.out(`check-and-land: ${check}`);
    const answer = await run();
    timed(check, at, waited());
    if (answer) throw new Returned(a.record({ check, ...answer, ...since(at) }));
  };
  return { lib, command, timed, step };
}

/** The step that failed among STEPS, or null. */
async function failedOf(steps: () => Promise<void>): Promise<CheckRun | null> {
  try {
    await steps();
    return null;
  } catch (e) {
    if (!(e instanceof Returned)) throw e;
    return e.run;
  }
}

/** The PR of attempt A at its tip, pushed, and Codex asked; nothing where the open PR already holds the tip. Null, or how it failed. */
export function openPr(a: Attempt): Promise<CheckRun | null> {
  const { lib, command, timed, step } = stepsOf(a);
  return failedOf(async () => {
    const at = Date.now();
    const open = lib('pr_for "$1"', a.branch);
    const pushed = gitOut(a.dir, "ls-remote", "origin", `refs/heads/${a.branch}`)?.split(/\s/)[0];
    if (open.status !== 0 || !open.stdout.trim() || pushed !== a.tip)
      await step("pr", () => command("pr", a.risa, ["--no-pin", "pr", a.name, "-m", a.subject], a.landEnv), {
        at,
      });
    else timed("pr", at);
  });
}

/** The steps of attempt A, its tip then the commit the checks are of: null, or the step that failed. */
export async function prepare(a: Attempt, staticFile: string): Promise<CheckRun | null> {
  const { branch, ref, topic, groups, runLog, trunk } = a;
  const { lib, command, step } = stepsOf(a);
  const dirty = () => a.git("status", "--porcelain");
  /** The seconds the static check ran, once it had its lease; null when it didn't run here. */
  let held: number | null = null;
  /** The seconds from its asking for that lease to its start. */
  let waited = 0;
  const risa = (name: string, ...args: string[]) => command(name, a.risa, ["--no-pin", name, ...args]);

  /** What a failed step left changed since the commit FROM, committed or not, for the log's folder: the landing's worktree goes. */
  const kept = async (name: string, from: string): Promise<string> => {
    const [diff, log] = [a.file(`${name}.diff`), a.file(`${name}-diff.log`)];
    const o = { cwd: a.dir, env: a.env, log };
    const back = (await groups.run("git", ["reset", "--soft", from], o)) === 0;
    if (back && !dirty()) return "";
    const kept =
      back &&
      (await groups.run("git", ["add", "-A"], o)) === 0 &&
      (await groups.run("git", ["diff", "--cached", "--binary", "HEAD"], { ...o, out: diff })) === 0;
    return kept ? `\nwhat it changed is in ${diff}` : `\nwhat it changed couldn't be kept: see ${log}`;
  };
  const leaving = async (name: string, from: string, answer: CheckAnswer): Promise<CheckAnswer> => ({
    ...answer,
    note: `${answer.note}${await kept(name, from)}`,
  });

  return failedOf(async () => {
    const before = a.git("rev-parse", "HEAD");
    /** The commit as a step left it is the landing's own, and so is its config: read again. */
    const moved = (): CheckAnswer | null => {
      try {
        a.config = configOf(a.env, a.dir);
        return null;
      } catch (e) {
        if (!(e instanceof TreeRefused)) throw e;
        return failed(e.message);
      }
    };
    await step("pushed copy", () => pushedAhead(a));
    await step("sync", async () => {
      const answer = await risa("sync");
      if (!answer) return moved();
      return {
        ...answer,
        note: `${answer.note}\na conflict: run \`risa sync --force\` in ${a.home} and resolve it there`,
      };
    });
    if (a.git("diff", "--name-only", before, "HEAD", "--", ...PACKAGES))
      await step("install", async () => {
        a.apart();
        const why = await installIn(a.dir, {
          config: a.config,
          env: a.env,
          groups,
          log: a.file("install.log"),
          tail,
        });
        if (!why) a.rejoin();
        return why ? failed(why) : null;
      });
    if (a.config.hooks?.landPrepare)
      await step("landPrepare", async () => {
        const own = a.git("rev-parse", "HEAD");
        a.apart();
        const answer = await runHook(a, "landPrepare");
        if (answer) return leaving("landPrepare", own, answer);
        // What it committed itself is its change too: all of it is the one commit that says so.
        a.git("reset", "--soft", own);
        if (!dirty()) {
          a.rejoin();
          return moved();
        }
        const log = a.file("landPrepare-commit.log");
        const subject = `chore(${topic}): what hooks.landPrepare changed`;
        const trailer = `${PREPARE_TRAILER}: ${topic}`;
        for (const args of [
          ["add", "-A"],
          ["commit", "-q", "-m", subject, "-m", trailer],
        ])
          if ((await groups.run("git", args, { cwd: a.dir, env: a.env, log })) !== 0)
            return leaving(
              "landPrepare",
              own,
              failed(`what hooks.landPrepare changed couldn't be committed: the end of ${log}\n${tail(log)}`),
            );
        a.adopt();
        return moved();
      });
    if (a.config.hooks?.docBudget)
      await step("doc budget", () => {
        const r = lib(
          'branch=$1 main=$2; pr_seam "$1" && doc_budget_note "$1" --refuse --merge "$drift_ref"',
          ref,
          a.main,
        );
        if (r.status === 0) return null;
        return failed(`a doc is over its budget: trim it and commit\n${(r.stdout + r.stderr).trim()}`);
      });
    await step("migrations", () => {
      const folder = a.config.paths?.migrations || DEFAULT_MIGRATIONS;
      const clash = checkBranch({ repo: a.dir, base: trunk, branch: "HEAD", dir: folder });
      if (clash.code === 0) return null;
      return failed(clash.lines.join("\n"));
    });
    const cmd: string = a.config.commands.staticCheck ?? a.config.commands.typecheck;
    const base = a.git("merge-base", trunk, "HEAD");
    const checked = { branch, tip: a.git("rev-parse", "HEAD"), base, cmd };
    const tips = readRunLog(runLog)
      .filter((e) => e?.kind === "land-static" && e.branch === branch && e.base === base && e.cmd === cmd)
      .map((e) => String(e.tip));
    const again = tips.includes(checked.tip);
    // The whole check has the static one in it (RISA-6013): the builder's worktree holds its record.
    const passedStatic = again || fullCheckPassed(a.home, a.dir, a.config, a.out);
    if (passedStatic)
      a.out(
        `check-and-land: static check: ${checked.tip.slice(0, 7)} already passed ${again ? "it" : "a full check, which holds it"}`,
      );
    const staticCheck = async () => {
      // What check-hook.sh's static_check hands the project's command.
      const changed = lib('own_changes "$PWD" "$1"', base);
      if (changed.status !== 0)
        return failed(
          `the branch's changed files can't be read: ${changed.stderr.trim() || "no reason given"}`,
        );
      const env = {
        ...a.env,
        RISA_STATIC_CHANGED: changed.stdout.trimEnd(),
        RISA_STATIC_BASE: base,
      };
      a.apart();
      const expected = expectedOf(readRunLog(runLog), cmd);
      // It says when it starts, its turn come: what the next one is expected to take is without the wait.
      const started = a.file("static.started");
      const marked = ["bash", "-c", ': > "$0" && exec bash -c "$1"', started, cmd];
      const lease = ["--no-pin", "lease", "run", "--label", "static check", ...expected, "--", ...marked];
      const asked = Date.now();
      const failure = await command("static", a.risa, lease, env, true);
      if (existsSync(started)) {
        const began = statSync(started).mtimeMs;
        held = Math.max(1, Math.round((Date.now() - began) / 1000));
        waited = Math.max(0, Math.round((began - asked) / 1000));
      }
      return failure;
    };
    const passedAt = tips.at(-1);
    const since = passedStatic ? null : docsSince(a, passedAt);
    const docs = passedStatic ? null : (since ?? docsSince(a, base));
    if (!passedStatic && !docs) {
      const by = await staticBy(a, checked.tip, staticFile);
      a.staticOnGithub = by.github;
      a.out(`check-and-land: static check: ${by.github ? "left to GitHub" : "on this machine"}: ${by.why}`);
    }
    const here = !passedStatic && !a.staticOnGithub;
    const prettier = join(a.dir, "node_modules/.bin/prettier");
    if (docs && existsSync(prettier)) {
      a.out(
        `check-and-land: static check: ${since ? `${passedAt!.slice(0, 7)} passed it, and only docs changed since` : "the branch changes docs alone"}: their format alone`,
      );
      const there = docs.filter((file) => existsSync(join(a.dir, file)));
      a.apart();
      if (there.length)
        await step("static check", () =>
          command("static", prettier, ["--check", "--ignore-unknown", ...there], a.env, true),
        );
    } else if (here) await step("static check", staticCheck, { waited: () => waited });
    await step("worktree", async () => {
      const left = dirty() || (a.git("rev-parse", "HEAD") === checked.tip ? "" : "commits of its own");
      if (!left) return null;
      return leaving(
        "static",
        checked.tip,
        failed(`the static check changed files: make its changes and commit\n${left}`),
      );
    });
    if (here) a.rejoin();
    if (here)
      appendEvent(runLog, "land-static", { topic, attempt: a.n, ...checked, ...(held ? { held } : {}) });
    a.tip = a.git("rev-parse", "HEAD");
  });
}
