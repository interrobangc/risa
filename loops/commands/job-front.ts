// What `risa job` runs (RISA-4773): each command goes to the area that has it. jobs' door runs its
// own (start, run, wait, list, show, stop); job-watch.ts has `watch`; dispatch/job.ts still has
// `agent`, `tick` and the stop of an agent job. What jobs can't know is added here: the usage of them
// all, the session's one wait, a lost landing's way on, and the record of a project's own tooling tests.
import { wrapTooling } from "../checks/tooling-job.ts";
import { USAGE, job, lostNext } from "../dispatch/job.ts";
import { jobCommand, jobsDir, readRecord, runToExit } from "../jobs/door.ts";
import { keepsOneWait } from "../sessions/wait-words.ts";
import { isMain } from "../shared/is-main.mjs";
import { jobWatch } from "./job-watch.ts";

/** Whether dispatch/job.ts has the command ARGV. */
function isTheirs([sub, id]: string[]): boolean {
  if (sub === "agent" || sub === "tick") return true;
  return sub === "stop" && !!id && readRecord(jobsDir(process.env, process.cwd()), id)?.kind === "agent";
}

function main(argv: string[]): number {
  const [env, cwd] = [process.env, process.cwd()];
  if (isTheirs(argv)) return job(argv, env, cwd);
  if (argv[0] === "watch") return jobWatch(argv.slice(1), env, cwd, (s) => void process.stdout.write(s));
  const code = jobCommand(argv, env, cwd, {
    usage: USAGE,
    lostWords: lostNext,
    wrap: (cmd) => wrapTooling(cmd, env, cwd),
  });
  if (argv[0] === "start" && keepsOneWait(env, cwd)) console.error("run `risa wait any` in the background");
  return code;
}

if (isMain(import.meta.url)) runToExit(() => main(process.argv.slice(2)));
