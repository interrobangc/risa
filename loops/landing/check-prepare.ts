// What `risa check-and-land` (check-and-land.ts) does before its checks, in order: sync,
// `hooks.landPrepare`, the doc budget (on the merge with the trunk, as `pr` and `land` read it, so that a doc
// a few bytes over costs no static check: RISA-4740), the migration clash, the project's static check and the PR. The first that
// fails ends the attempt. Every step works in the landing's own worktree, a project's own command off its branch.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { checkPlanFor } from "../check-plan.ts";
import { configPath, loadConfig } from "../config/config.ts";
import { isMarkdownDoc } from "../package-diff.ts";
import { PREPARE_TRAILER, gitOut } from "../review/door.ts";
import { type CheckAnswer, failed } from "./check-answer.ts";
import { type Attempt, runHook, since, tail } from "./check-groups.ts";
import { TreeRefused, configOf, installIn } from "./landing-tree.ts";
import { DEFAULT_MIGRATIONS, checkBranch } from "./land-migrations.ts";
import type { CheckRun } from "./landing-report.ts";
import { appendEvent, readRunLog } from "./run-log.ts";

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

/**
 * The docs changed since FROM, the last tip of attempt A that passed the static check, when nothing else
 * did: their format is then all that check could say anew, as the doc budget is a step of its own
 * (RISA-5751). Null: there is more to check, or git or the check plan can't say. Markdown under the
 * project's tooling is no such doc: its checks may read it (Risa's own read its role docs' headings).
 */
function docsSince(a: Attempt, from: string | undefined): string[] | null {
  if (!from || gitOut(a.dir, "merge-base", "--is-ancestor", from, "HEAD") === null) return null;
  const files = gitOut(a.dir, "diff", "--name-only", "--no-renames", "-z", from, "HEAD")
    ?.split("\0")
    .filter(Boolean);
  if (!files?.length || !files.every(isMarkdownDoc)) return null;
  try {
    const plan = checkPlanFor(loadConfig({ path: configPath(a.env, a.dir) }), { repo: a.dir });
    return plan.planCheck(files, "quick").tooling ? null : files;
  } catch (e) {
    a.out(
      `check-and-land: the check plan can't be read (${e instanceof Error ? e.message : String(e)}): the whole static check runs`,
    );
    return null;
  }
}

/** The steps of attempt A, its tip then the commit the checks are of: null, or the step that failed. */
export async function prepare(a: Attempt): Promise<CheckRun | null> {
  const { branch, ref, topic, groups, runLog, trunk } = a;
  const dirty = () => a.git("status", "--porcelain");
  /** A prepare step: DO gives null when it passed, else what it failed on. Returned on a failure. */
  const step = async (check: string, run: () => Promise<CheckAnswer | null> | CheckAnswer | null) => {
    a.out(`check-and-land: ${check}`);
    const at = Date.now();
    const answer = await run();
    if (answer) throw new Returned(a.record({ check, ...answer, ...since(at) }));
  };
  /** CMD as a prepare step: its log NAME, its last lines the finding when it fails. */
  const command = async (name: string, cmd: string, args: string[], env = a.env, alone = false) => {
    const log = a.file(`${name}.log`);
    const code = await groups.run(cmd, args, { cwd: a.dir, env, log, alone });
    if (code === 0) return null;
    return failed(`exit ${code}: the end of ${log}\n${tail(log)}`);
  };
  const risa = (name: string, ...args: string[]) => command(name, a.risa, ["--no-pin", name, ...args]);
  /** landing-lib.sh's SCRIPT, lib.sh's with it, with ARGS: its status and its stdout. */
  const lib = (script: string, ...args: string[]) =>
    spawnSync("bash", ["-c", `source "$0/landing/landing-lib.sh" && ${script}`, LOOPS, ...args], {
      cwd: a.dir,
      env: a.env,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });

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

  try {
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
    const passedStatic = tips.includes(checked.tip);
    if (passedStatic) a.out(`check-and-land: static check: ${checked.tip.slice(0, 7)} already passed it`);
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
      const lease = ["--no-pin", "lease", "run", "--label", "static check", "--", "bash", "-c", cmd];
      return command("static", a.risa, lease, env, true);
    };
    const docs = passedStatic ? null : docsSince(a, tips.at(-1));
    const prettier = join(a.dir, "node_modules/.bin/prettier");
    if (docs && existsSync(prettier)) {
      a.out(
        `check-and-land: static check: ${tips.at(-1)!.slice(0, 7)} passed it, and only docs changed since: their format alone`,
      );
      const there = docs.filter((file) => existsSync(join(a.dir, file)));
      a.apart();
      if (there.length)
        await step("static check", () =>
          command("static", prettier, ["--check", "--ignore-unknown", ...there]),
        );
    } else if (!passedStatic) await step("static check", staticCheck);
    await step("worktree", async () => {
      const left = dirty() || (a.git("rev-parse", "HEAD") === checked.tip ? "" : "commits of its own");
      if (!left) return null;
      return leaving(
        "static",
        checked.tip,
        failed(`the static check changed files: make its changes and commit\n${left}`),
      );
    });
    if (!passedStatic) a.rejoin();
    if (!passedStatic) appendEvent(runLog, "land-static", { topic, attempt: a.n, ...checked });
    a.tip = a.git("rev-parse", "HEAD");
    const open = lib('pr_for "$1"', branch);
    const pushed = gitOut(a.dir, "ls-remote", "origin", `refs/heads/${branch}`)?.split(/\s/)[0];
    if (open.status !== 0 || !open.stdout.trim() || pushed !== a.tip)
      await step("pr", () => command("pr", a.risa, ["--no-pin", "pr", a.name, "-m", a.subject], a.landEnv));
    return null;
  } catch (e) {
    if (!(e instanceof Returned)) throw e;
    return e.run;
  }
}
