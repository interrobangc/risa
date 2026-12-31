// What `risa job` runs (RISA-4773): each command goes to the area that has it. jobs' door runs its
// own (start, run, wait, list, show, stop, tick); job-watch.ts has `watch`; sessions/agent-job.ts has
// `agent`. What jobs can't know is added here: the usage of them all, the session's one wait, a lost
// landing's way on, a foreground wait's mark on what the session has heard, a heavy command's turn in the check queue, who hears of a lost job at a tick, and the record of a project's own tooling tests.
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { wrapTooling } from "../checks/tooling-job.ts";
import { configPath, loadConfig } from "../config/config.ts";
import { lostNext } from "./lost-next.ts";
import { JOB_USAGE, JobRefusal, jobCommand, jobOver, readRecord, runToExit } from "../jobs/door.ts";
import { foregroundWait, keepsOneWait, recordSeen, startAgent } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { jobWatch } from "./job-watch.ts";
import { callersLease, leaveLease, queued, queuedThen } from "./queued-job.ts";

const USAGE = `usage: risa job ${JOB_USAGE} | watch --for <condition> --tell <role> [--label L] [--note "<text>"] [--blocked "<step>" --meanwhile "<work>"] [-- <command…>] | watch --stop-for <session> | watch --stop-from <worktree> | agent [--label L] [--model M] [--then "<cmd>"] -- "<prompt>"`;

/** Whether CMD is `risa check-and-land …`, by that name or the project's own for the command (`tool.prd`). */
function isLanding(cmd: string[], env: NodeJS.ProcessEnv, cwd: string): boolean {
  const i = cmd.indexOf("check-and-land");
  if (i < 1) return false;
  const tool = cmd.slice(0, i).filter((w) => w !== "--no-pin");
  if (tool.length === 1 && basename(tool[0] ?? "") === "risa") return true;
  const path = configPath(env, cwd);
  if (!existsSync(path)) return false;
  try {
    return tool.join(" ") === loadConfig({ path }).config.tool?.prd;
  } catch (e) {
    throw new JobRefusal(
      `whether \`${cmd.join(" ")}\` is a landing can't be read: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/** ARGV's words before its command. */
const ownWords = (argv: string[]): string[] =>
  argv.slice(0, argv.indexOf("--") < 0 ? undefined : argv.indexOf("--"));

/**
 * Whether ARGV is a `run` that starts now and waits for its job to the end, so a lease its caller holds
 * lasts as long. One the tick may start again (`--rearm`) is too: each start looks for the lease (RISA-5810).
 */
function waitsToEnd(argv: string[]): boolean {
  const words = ownWords(argv);
  return argv[0] === "run" && !["--timeout", "--at"].some((w) => words.includes(w));
}

function main(given: string[]): number {
  const [env, cwd] = [process.env, process.cwd()];
  const starts = given[0] === "start" || given[0] === "run" || given[0] === "agent";
  if (starts && !waitsToEnd(given)) leaveLease(env);
  const rearm = starts && ownWords(given).includes("--rearm");
  const argv = starts ? [given[0]!, ...queuedThen(given.slice(1), env, cwd, rearm)] : given;
  const out = (s: string) => void process.stdout.write(s);
  if (argv[0] === "watch") return jobWatch(argv.slice(1), env, cwd, out);
  if (argv[0] === "agent") {
    out(`${startAgent(argv.slice(1), env, cwd)}\n`);
    return 0;
  }
  const waits = argv[0] === "run" || argv[0] === "wait";
  const over = (id: string): boolean => {
    const job = readRecord({ env, cwd }, id);
    return job !== null && jobOver(job);
  };
  // Asked before `show` prints: a job that ends after that is shown running, and its end is still to tell.
  const shown = argv[0] === "show" && argv[1] && over(argv[1]) ? argv[1] : null;
  const code = jobCommand(argv, env, cwd, {
    usage: USAGE,
    lostWords: lostNext,
    wrap: (cmd) => {
      const wrapped = wrapTooling(cmd, env, cwd);
      const inQueue = queued(cmd, wrapped ?? cmd, env, cwd, rearm);
      if (inQueue && !callersLease(env, cwd))
        console.error(
          "a heavy check: it waits its turn for a check lease first (`risa status` names the holders)",
        );
      return inQueue ?? wrapped;
    },
    // Its caller goes on working once the call returns, so that is when the landing holds its commit.
    begins: (cmd) => isLanding(cmd, env, cwd),
    // A wait in a session's foreground: the job's end it prints isn't told again by the one wait.
    waiting: (waits ? foregroundWait(env, cwd, over) : null) ?? undefined,
    // A job that passed, once listed, no longer ends the one wait by itself (RISA-5933).
    onMine: (rows) =>
      recordSeen(
        env,
        cwd,
        rows.filter((r) => r.state === "done" && jobOver(r)).map((r) => r.id),
      ),
  });
  // Nor is the end of one `show` printed: the session has read it (RISA-5933).
  if (shown) foregroundWait(env, cwd, over)?.(shown)(true);
  if (argv[0] === "start" && keepsOneWait(env, cwd)) console.error("run `risa wait any` in the background");
  return code;
}

if (isMain(import.meta.url)) {
  const [sub, ...rest] = process.argv.slice(2);
  // Loaded for a tick alone: the lander's store is slow to load.
  const given = sub === "tick" ? (await import("../dispatch/door.ts")).tickWords({ env: process.env }) : [];
  runToExit(() => main(sub === undefined ? [] : [sub, ...given, ...rest]));
}
