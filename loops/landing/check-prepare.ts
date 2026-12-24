// What `risa check-and-land` (check-and-land.ts) does before its checks, in order: sync,
// `hooks.landPrepare`, the doc budget (on the merge with the trunk, as `pr` and `land` read it, so that a doc
// a few bytes over costs no static check: RISA-4740), the migration clash, the project's static check and the PR. The first that
// fails ends the attempt.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { formatPlanCopies } from "../check-plan-format.ts";
import { PREPARE_TRAILER, gitOut } from "../review/door.ts";
import { type CheckAnswer, failed } from "./check-answer.ts";
import { type Attempt, runHook, since, tail } from "./check-groups.ts";
import { DEFAULT_MIGRATIONS, checkBranch } from "./land-migrations.ts";
import type { CheckRun } from "./landing-report.ts";
import { appendEvent, readRunLog } from "./run-log.ts";

const LOOPS = join(import.meta.dirname, "..");

/** A prepare step that failed, which the command returns on at once. */
class Returned extends Error {
  readonly run: CheckRun;
  constructor(run: CheckRun) {
    super(run.note);
    this.run = run;
  }
}

/** The steps of attempt A, its tip then the commit the checks are of: null, or the step that failed. */
export async function prepare(a: Attempt): Promise<CheckRun | null> {
  const { branch, topic, config, groups, runLog, trunk } = a;
  const dirty = () => a.git("status", "--porcelain");
  /** A prepare step: DO gives null when it passed, else what it failed on. Returned on a failure. */
  const step = async (check: string, run: () => Promise<CheckAnswer | null> | CheckAnswer | null) => {
    a.out(`check-and-land: ${check}`);
    const at = Date.now();
    const answer = await run();
    if (answer) throw new Returned(a.record({ check, ...answer, ...since(at) }));
  };
  /** CMD as a prepare step: its log NAME, its last lines the finding when it fails. */
  const command = async (name: string, cmd: string, args: string[], env = a.env) => {
    const log = a.file(`${name}.log`);
    const code = await groups.run(cmd, args, { cwd: a.dir, env, log });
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

  try {
    await step("sync", () => risa("sync"));
    if (config.hooks?.landPrepare)
      await step("landPrepare", async () => {
        const answer = await runHook(a, "landPrepare");
        if (answer || !dirty()) return answer;
        const log = a.file("landPrepare-commit.log");
        const subject = `chore(${topic}): what hooks.landPrepare changed`;
        const trailer = `${PREPARE_TRAILER}: ${topic}`;
        for (const args of [
          ["add", "-A"],
          ["commit", "-q", "-m", subject, "-m", trailer],
        ])
          if ((await groups.run("git", args, { cwd: a.dir, env: a.env, log })) !== 0)
            return failed(
              `what hooks.landPrepare changed couldn't be committed: the end of ${log}\n${tail(log)}`,
            );
        return null;
      });
    if (config.hooks?.docBudget)
      await step("doc budget", () => {
        const r = lib(
          'branch=$1 main=$2; pr_seam "$1" && doc_budget_note "$1" --refuse --merge "$drift_ref"',
          branch,
          a.main,
        );
        if (r.status === 0) return null;
        return failed(`a doc is over its budget: trim it and commit\n${(r.stdout + r.stderr).trim()}`);
      });
    await step("migrations", () => {
      const folder = config.paths?.migrations || DEFAULT_MIGRATIONS;
      const clash = checkBranch({ repo: a.dir, base: trunk, branch: "HEAD", dir: folder });
      if (clash.code === 0) return null;
      return failed(clash.lines.join("\n"));
    });
    const cmd: string = config.commands.staticCheck ?? config.commands.typecheck;
    const base = a.git("merge-base", trunk, "HEAD");
    const checked = { branch, tip: a.git("rev-parse", "HEAD"), base, cmd };
    const same = Object.entries(checked);
    const passedStatic = readRunLog(runLog).some(
      (e) => e?.kind === "land-static" && same.every(([key, value]) => e[key] === value),
    );
    if (passedStatic) a.out(`check-and-land: static check: ${checked.tip.slice(0, 7)} already passed it`);
    const staticCheck = async () => {
      try {
        // git excludes the store's plan copies, so no commit could fix one the project's formatter fails.
        for (const copy of await formatPlanCopies(a.dir, config.paths.plans))
          a.out(`check-and-land: formatted the store's plan copy ${copy}`);
      } catch (e) {
        // As check-hook.sh: a fault here fails nothing the check itself wouldn't.
        a.out(`the store's plan copies couldn't be formatted: ${e instanceof Error ? e.message : String(e)}`);
      }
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
      const lease = ["--no-pin", "lease", "run", "--label", "static check", "--", "bash", "-c", cmd];
      return command("static", a.risa, lease, env);
    };
    if (!passedStatic) await step("static check", staticCheck);
    await step("worktree", () => {
      const left = dirty();
      return left ? failed(`the static check changed files: look at them and commit\n${left}`) : null;
    });
    if (!passedStatic) appendEvent(runLog, "land-static", { topic, attempt: a.n, ...checked });
    a.tip = a.git("rev-parse", "HEAD");
    const open = lib('pr_for "$1"', branch);
    const pushed = gitOut(a.dir, "ls-remote", "origin", `refs/heads/${branch}`)?.split(/\s/)[0];
    if (open.status !== 0 || !open.stdout.trim() || pushed !== a.tip)
      await step("pr", () => risa("pr", a.name, "-m", a.subject));
    return null;
  } catch (e) {
    if (!(e instanceof Returned)) throw e;
    return e.run;
  }
}
