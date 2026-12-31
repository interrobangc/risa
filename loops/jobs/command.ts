// `risa job`'s own commands (RISA-4773), from their words to control.ts and list.ts; job.ts and the
// front door (commands/job-front.ts, which adds the commands other areas own) both run them here.
//
//   start [--label L] [--then "<cmd>"] [--at <time>] [--rearm] -- <cmd…>
//       writes the record, starts the runner, prints the id. --then runs whatever the command's
//       exit, not after a stop. --at (HH:MM today or tomorrow, an ISO time, +<n>m) writes it
//       waiting until then; --rearm lets the tick start it again, once, after its runner was lost.
//       A running twin (same owner, checkout, folder, commit and command, the same --then, no --at
//       or --rearm) starts nothing: `job <id> (already running: attached)` (stderr) and the
//       twin's id (RISA-1443)
//   run [start's options] [--timeout S] -- <cmd…>
//       start, then wait: prints `job <id>` first on stdout and stderr, then the log; on a running
//       twin, waits on it. --timeout as wait's, the job running on
//   wait <id> [--timeout S]
//       prints the log from its start and follows it until the job ends (and its follow-up, if
//       any); exits with its code (a signal: 128 + its number), 1 on a lost job (and a failed one
//       with no code above 0), 75 on the timeout
//   list, show
//       list.ts. --mine: the caller's owner's jobs, started in the caller's checkout
//   stop <id>
//       TERM the job's process group, KILL after the grace; a waiting one ends before it runs
//   tick
//       tick.ts
//
// The owner is the name the caller goes by (shared/checkout.ts ownerOf), else the worktree's name, else `main`. Several worktrees may
// share an owner, so `--mine` also needs the record's `checkout` to be the caller's (RISA-1327),
// and an id is named after the worktree its job started in (RISA-1361).
import { parseAt } from "../shared/parse-at.ts";
import { unknownOption } from "../shared/unknown-option.ts";
import { startJob, stopJob, waitJob } from "./control.ts";
import type { LostWords } from "./control.ts";
import { LIST_USAGE, SHOW_USAGE, list, show } from "./list.ts";
import { JobRefusal, JobUsageError } from "./record.ts";
import type { JobRecord } from "./record.ts";
import { TICK_USAGE, tick } from "./tick.ts";

/** The words of the commands here. */
const START = '[--label L] [--then "<cmd>"] [--at <time>] [--rearm]';
export const JOB_USAGE = `start ${START} -- <cmd…> | run ${START} [--timeout S] -- <cmd…> | wait <id> [--timeout S] | ${LIST_USAGE} | ${SHOW_USAGE} | stop <id> | ${TICK_USAGE}`;

/** What a front adds to the commands. */
export type Extras = {
  /** The usage a refusal gives. */
  usage?: string;
  /** What to do about a lost job, where the front knows better than running it again. */
  lostWords?: LostWords;
  /** The command to run in place of the one typed (which is kept as `shown`), or null for that one. */
  wrap?: (cmd: string[]) => string[] | null;
  /** Whether the command typed says itself when it has begun (control.ts NewJob `begins`): its id is printed only then. */
  begins?: (cmd: string[]) => boolean;
  /**
   * Told the job's id as `run` or `wait` starts to wait on it; what it returns is told whether that
   * wait saw the job through: false when its own timeout passed first, or it threw.
   */
  waiting?: (id: string) => (sawItThrough: boolean) => void;
  /** Told the jobs `list --mine` printed a line of, each with its state now. */
  onMine?: (rows: JobRecord[]) => void;
};

/** The words of `start` and `run` before `--`, and the command after it; TIMEOUT (ms) is `run`'s alone. */
function startWords(args: string[], run: boolean, usage: string) {
  const got = { label: "", then: "", at: null as string | null, rearm: false, timeout: Infinity };
  let i = 0;
  for (; i < args.length && args[i] !== "--"; i++) {
    const [option, value] = [args[i], args[i + 1]];
    if (option === "--rearm") got.rearm = true;
    else if (value === undefined) throw new JobRefusal(unknownOption(option, usage));
    else if (option === "--label") got.label = args[++i];
    else if (option === "--then") got.then = args[++i];
    else if (option === "--at") {
      got.at = parseAt(value, new Date());
      if (!got.at) throw new JobRefusal(`--at ${value}: give HH:MM, an ISO time or +<n>m`);
      i++;
    } else if (option === "--timeout" && run) {
      if (!(Number(value) > 0)) throw new JobRefusal(`--timeout ${value}: give seconds, above 0`);
      got.timeout = Number(value) * 1000;
      i++;
    } else throw new JobRefusal(unknownOption(option, usage));
  }
  const cmd = args.slice(i + 1);
  if (!cmd.length) throw new JobRefusal(`give a command after --; ${usage}`);
  return { ...got, cmd };
}

/** The line naming an attached twin. */
const attachedLine = (id: string) => `job ${id} (already running: attached)`;

/** One of the commands above: returns the exit code (wait's own; else 0). */
export function jobCommand(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
  {
    usage = `usage: risa job ${JOB_USAGE}`,
    lostWords,
    wrap = () => null,
    begins = () => false,
    waiting,
    onMine,
  }: Extras = {},
): number {
  const out = (s: string | Uint8Array) => void process.stdout.write(s);
  const err = (s: string) => console.error(s);
  const place = { env, cwd };
  /** The wait on job ID, for up to TIMEOUT ms, the front told of its start and its end. */
  const waited = (id: string, timeout: number): number => {
    const ended = waiting?.(id);
    let through = false;
    try {
      let timedOut = false;
      const code = waitJob(id, {
        ...place,
        out,
        err,
        timeout,
        lostWords,
        onTimeout: () => (timedOut = true),
      });
      through = !timedOut;
      return code;
    } finally {
      ended?.(through);
    }
  };
  const [sub, ...args] = argv;
  switch (sub) {
    case "start":
    case "run": {
      const run = sub === "run";
      const { cmd, timeout, ...words } = startWords(args, run, usage);
      const wrapped = wrap(cmd);
      const from = Date.now();
      const { id, attached, late } = startJob(
        {
          ...words,
          ...(wrapped ? { cmd: wrapped, shown: cmd } : { cmd }),
          begins: begins(cmd),
          within: timeout,
          // Without the id, which is a caller's word to go on.
          onBegin: () => err("job started: its id comes once its command has begun"),
        },
        place,
      );
      // `run`: the id first on stdout too, before the log: a caller keeping only stdout (`| tail`, a
      // task's output) can wait on it at once (RISA-1629, RISA-1616).
      out(run ? `job ${id}\n` : `${id}\n`);
      if (attached) err(attachedLine(id));
      else if (run) err(`job ${id}`);
      if (late) err(`job ${id}: its command hasn't begun yet: change nothing it reads until it has`);
      return run ? waited(id, Math.max(0, timeout - (Date.now() - from))) : 0;
    }
    case "wait": {
      const [id, option, value, ...more] = args;
      if (!id || id.startsWith("-")) throw new JobRefusal(usage);
      const timed = option === "--timeout" && value !== undefined;
      if (option !== undefined && (!timed || more.length))
        throw new JobRefusal(`unknown option ${timed ? more[0] : option}; ${usage}`);
      return waited(id, timed ? Number(value) * 1000 : Infinity);
    }
    case "list":
      list(args, env, cwd, out, onMine);
      return 0;
    case "show":
      show(args, env, cwd, out);
      return 0;
    case "stop":
      if (!args[0] || args.length > 1) throw new JobRefusal(usage);
      stopJob(args[0], { ...place, out });
      return 0;
    case "tick":
      return tick(args, env, cwd, out);
    default:
      throw new JobRefusal(sub ? `unknown subcommand ${sub}; ${usage}` : usage);
  }
}

/** Runs COMMAND as a process's whole work: its exit code, or a refusal's one line and its own. */
export function runToExit(command: () => number) {
  try {
    const code = command();
    process.stdout.write("", () => process.exit(code));
  } catch (e) {
    if (!(e instanceof JobRefusal)) throw e;
    console.error(`job: ${e.message}`);
    process.exit(e instanceof JobUsageError ? e.exitCode : 1);
  }
}
