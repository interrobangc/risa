// What `risa job` runs (RISA-4773): each command goes to the area that has it. jobs' door runs its
// own (start, run, wait, list, show, stop, tick); job-watch.ts has `watch`; sessions/agent-job.ts has
// `agent`. What jobs can't know is added here: the usage of them all, the session's one wait, a lost
// landing's way on, who hears of a lost job at a tick, and the record of a project's own tooling tests.
import { wrapTooling } from "../checks/tooling-job.ts";
import { lostNext } from "../asks/lost-next.ts";
import { JOB_USAGE, jobCommand, runToExit } from "../jobs/door.ts";
import { startAgent } from "../sessions/agent-job.ts";
import { keepsOneWait } from "../sessions/wait-words.ts";
import { isMain } from "../shared/is-main.mjs";
import { jobWatch } from "./job-watch.ts";

const USAGE = `usage: risa job ${JOB_USAGE} | watch --for <condition> --tell <role> [--label L] [--note "<text>"] [-- <command…>] | watch --stop-for <session> | watch --stop-from <worktree> | agent [--label L] [--model M] [--then "<cmd>"] -- "<prompt>"`;

function main(argv: string[]): number {
  const [env, cwd] = [process.env, process.cwd()];
  const out = (s: string) => void process.stdout.write(s);
  if (argv[0] === "watch") return jobWatch(argv.slice(1), env, cwd, out);
  if (argv[0] === "agent") {
    out(`${startAgent(argv.slice(1), env, cwd)}\n`);
    return 0;
  }
  const code = jobCommand(argv, env, cwd, {
    usage: USAGE,
    lostWords: lostNext,
    wrap: (cmd) => wrapTooling(cmd, env, cwd),
  });
  if (argv[0] === "start" && keepsOneWait(env, cwd)) console.error("run `risa wait any` in the background");
  return code;
}

if (isMain(import.meta.url)) {
  const [sub, ...rest] = process.argv.slice(2);
  // Loaded for a tick alone: the lander's store is slow to load.
  const given =
    sub === "tick" ? (await import("../dispatch/tick-jobs.ts")).tickWords({ env: process.env }) : [];
  runToExit(() => main(sub === undefined ? [] : [sub, ...given, ...rest]));
}
