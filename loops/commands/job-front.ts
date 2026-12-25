// What `risa job` runs (RISA-4773): each command goes to the area that has it. jobs' door runs its
// own (start, run, wait, list, show, stop, tick); job-watch.ts has `watch`; sessions/agent-job.ts has
// `agent`. What jobs can't know is added here: the usage of them all, the session's one wait, a lost
// landing's way on, a foreground wait's mark on what the session has heard, who hears of a lost job at a tick, and the record of a project's own tooling tests.
import { wrapTooling } from "../checks/tooling-job.ts";
import { atCommit } from "../landing/door.ts";
import { lostNext } from "./lost-next.ts";
import { JOB_USAGE, JobRefusal, jobCommand, jobOver, readRecord, runToExit } from "../jobs/door.ts";
import { foregroundWait, keepsOneWait, startAgent } from "../sessions/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { jobWatch } from "./job-watch.ts";

const USAGE = `usage: risa job ${JOB_USAGE} | watch --for <condition> --tell <role> [--label L] [--note "<text>"] [--blocked "<step>" --meanwhile "<work>"] [-- <command…>] | watch --stop-for <session> | watch --stop-from <worktree> | agent [--label L] [--model M] [--then "<cmd>"] -- "<prompt>"`;

function main(argv: string[]): number {
  const [env, cwd] = [process.env, process.cwd()];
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
  const code = jobCommand(argv, env, cwd, {
    usage: USAGE,
    lostWords: lostNext,
    // A landing is of the commit it is called at, whatever is committed while its job starts.
    wrap: (cmd) => {
      const tooling = wrapTooling(cmd, env, cwd);
      if (tooling) return tooling;
      try {
        return atCommit(cmd, cwd);
      } catch (e) {
        throw new JobRefusal(e instanceof Error ? e.message : String(e));
      }
    },
    // A wait in a session's foreground: the job's end it prints isn't told again by the one wait.
    waiting: (waits ? foregroundWait(env, cwd, over) : null) ?? undefined,
  });
  if (argv[0] === "start" && keepsOneWait(env, cwd)) console.error("run `risa wait any` in the background");
  return code;
}

if (isMain(import.meta.url)) {
  const [sub, ...rest] = process.argv.slice(2);
  // Loaded for a tick alone: the lander's store is slow to load.
  const given = sub === "tick" ? (await import("../dispatch/door.ts")).tickWords({ env: process.env }) : [];
  runToExit(() => main(sub === undefined ? [] : [sub, ...given, ...rest]));
}
