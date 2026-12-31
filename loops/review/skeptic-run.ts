// One reviewer as its own process, read-only and one-shot, on the model skeptic-model.ts chooses from
// what its caller's launch gives: another program's than the author's, unless one is set (`risa skeptic
// run`, a question's skeptic, the code review). A run that fails is said, naming the program and model,
// and is tried on no other program, but for one: where its program itself is out (`Adapter.outage`: logged
// out, its allowance used up, not installed), the next reviewer runs the same brief (RISA-5438).
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Effort } from "../config/machine.ts";
import { adapterFor, type OneShot } from "../providers/door.ts";
import { skepticAgents, type SkepticAgentName } from "./skeptic-agents.ts";
import { type ReviewRole, skepticModel } from "./skeptic-model.ts";
import { SkepticError } from "./verdict-values.ts";

/** The brief's closing line: a read-only run can't reach the hub. */
const NO_HUB =
  "`risa` reads of the hub aren't available in this run: the evidence holds what they would give.";

/** How a reviewer is started on this machine, its caller's to say. */
export type ReviewerLaunch = Pick<OneShot, "permissionMode" | "hook" | "hookLink" | "turnLine"> & {
  /** the programs of the sessions whose work it checks */
  authors: readonly string[];
  /** the machine's choice for the role, already made; null: the machine names none */
  machine: { cli: string; model?: string; effort?: Effort } | null;
  /** its whole environment */
  env: NodeJS.ProcessEnv;
  /** told of a PROGRAM found out, WHY and the model that runs instead, on every such run; it tells beside that model's run, never throwing, and holds this process up no longer once STOP is aborted */
  onOutage?: (program: string, why: string, model: string, stop: AbortSignal) => Promise<void>;
  /** told of a MODEL's run on PROGRAM that failed for WHY, which no adapter knows as an outage, on every such run; it tells as onOutage does */
  onFailure?: (program: string, model: string, why: string, stop: AbortSignal) => Promise<void>;
  /** told of a program that answered, and the model that did */
  onAnswer?: (program: string, model: string) => void;
};

/** A reviewer's answer, the model that gave it, and NOTE: why that isn't the model first chosen, or null. */
export type SkepticAnswer = { answer: string; model: string; note: string | null };

/** How long a stopped skeptic's process group has after SIGTERM before SIGKILL. */
const GRACE_MS = 2_000;

/** The signals that interrupt a run. */
const SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/** What a skeptic's process left: its output, and how it ended. */
type Ran = {
  stdout: string;
  stderr: string;
  status: number | null;
  signal: string | null;
  error?: Error;
  timedOut?: boolean;
};

/** Stop the process group PID leads: SIGTERM, then SIGKILL after the grace; resolves once it is gone. */
const stopGroup = (pid: number): Promise<void> =>
  new Promise((done) => {
    const kill = (signal: NodeJS.Signals | 0) => {
      try {
        process.kill(-pid, signal);
        return true;
      } catch {
        return false; // fallback: no process is left in the group
      }
    };
    kill("SIGTERM");
    const hard = Date.now() + GRACE_MS;
    const poll = setInterval(() => {
      if (kill(0) && Date.now() >= hard) kill("SIGKILL");
      if (!kill(0)) {
        clearInterval(poll);
        done();
      }
    }, 50);
  });

/**
 * Run BIN ARGS to its end. With OWN it leads a process group of its own, which ends whole with
 * it, at TIMELIMIT (ms), and when this process is interrupted, which then ends by that signal.
 */
const runChild = (
  bin: string,
  args: string[],
  { cwd, env, own, timeLimit }: { cwd: string; env: NodeJS.ProcessEnv; own: boolean; timeLimit?: number },
): Promise<Ran> =>
  new Promise((resolve) => {
    const ran: Ran = { stdout: "", stderr: "", status: null, signal: null };
    let stopping = false;
    const stop = async (then: () => void) => {
      if (stopping) return;
      stopping = true;
      if (child.pid) await stopGroup(child.pid);
      then();
    };
    const signals = own ? SIGNALS : [];
    const interrupted = (signal: NodeJS.Signals) =>
      void stop(() => {
        for (const s of signals) process.removeListener(s, interrupted);
        process.kill(process.pid, signal);
      });
    // Before the spawn: a signal between the two would end this process alone, the reviewer left running (RISA-5060).
    for (const s of signals) process.on(s, interrupted);
    const child = spawn(bin, args, { cwd, env, detached: own, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.setEncoding("utf8").on("data", (s: string) => (ran.stdout += s));
    child.stderr.setEncoding("utf8").on("data", (s: string) => (ran.stderr += s));
    const end = (more: Partial<Ran>) => {
      clearTimeout(timer);
      for (const s of signals) process.removeListener(s, interrupted);
      resolve({ ...ran, ...more });
    };
    const timer =
      timeLimit == null ? undefined : setTimeout(() => stop(() => end({ timedOut: true })), timeLimit);
    child.once("error", (error: Error) => end({ error }));
    // What an ended child left running goes too, before "close": it may hold the output open.
    let swept: Promise<void> | undefined;
    child.once("exit", () => {
      if (own && !stopping && child.pid) swept = stopGroup(child.pid);
    });
    child.once("close", async (status: number | null, signal: string | null) => {
      await swept;
      if (!stopping) end({ status, signal });
    });
  });

/** A limit in words: whole minutes, else seconds. */
const waited = (ms: number) =>
  ms % 60_000 === 0 ? `${ms / 60_000} minute${ms === 60_000 ? "" : "s"}` : `${ms / 1000} seconds`;

/** DONE's end, or UNTIL where that comes first (null: no limit). */
async function within(until: number | null, done: Promise<unknown>): Promise<void> {
  if (until == null) return void (await done);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise((r) => (timer = setTimeout(r, Math.max(0, until - Date.now()))));
  await Promise.race([done, late]);
  clearTimeout(timer);
}

/** A run whose program is out, for WHY: another reviewer may still give the answer. */
class ProgramOut extends Error {}

/** A run that failed for a reason its adapter doesn't know, SAID in the program's last line. */
class RunFailed extends SkepticError {
  readonly said: string;
  constructor(message: string, said: string) {
    super(message);
    this.said = said;
  }
}

/**
 * Run the BRIEF file's text as the skeptic in CWD and return its answer, writing it to OUT
 * when given. A failed run or an empty answer is a SkepticError; a program that is out is passed over.
 * @param launch how it is started, asked before anything is read; what it throws is the caller's
 * @param agent the skeptic agent (skeptic-agents.ts) a run is, whose tools it is held to where its program takes one
 * @param role the role it reviews as: `review` for code, else `skeptic`
 * @param flags the topic row's flags
 * @param model the model a person asked for, which wins over all else
 * @param say takes the one line that tells which model was chosen and why, before the run
 * @param question what it is asked, put below the brief by the caller, whatever the brief asks
 * @param timeLimit ms, over every program tried: past it the skeptic's whole process group ends, and so does this, with a
 *   SkepticError. With an agent or a time limit, interrupting this process ends that group too.
 */
export async function runSkeptic({
  brief,
  out,
  cwd,
  launch,
  agent,
  role = "skeptic",
  flags,
  model: asked,
  timeLimit,
  say,
  question,
}: {
  brief: string;
  out?: string;
  cwd: string;
  launch: () => ReviewerLaunch;
  agent?: SkepticAgentName;
  role?: ReviewRole;
  flags?: readonly string[];
  model?: string;
  timeLimit?: number;
  say?: (line: string) => void;
  question?: string;
}): Promise<SkepticAnswer> {
  const { authors, machine, env, onOutage, onFailure, onAnswer, ...how } = launch();
  const own = agent != null || timeLimit != null;
  let text: string;
  try {
    text = readFileSync(brief, "utf8");
  } catch {
    throw new SkepticError(`can't read the brief file ${brief}`);
  }
  const until = timeLimit == null ? null : Date.now() + timeLimit;
  const passed: string[] = [];
  const notes: string[] = [];
  const choose = () => skepticModel({ role, authors, asked, machine, flags, out: passed });
  let choice = choose();
  const telling: (Promise<void> | undefined)[] = [];
  const stop = new AbortController();
  // What still tells is in process groups of its own, which no signal to this one reaches.
  const interrupted = (signal: NodeJS.Signals) => {
    stop.abort();
    // Another listener (a reviewer's run) ends this process in its own time; with none, it ends as it would have.
    if (process.listenerCount(signal) > 1) return;
    process.removeListener(signal, interrupted);
    process.kill(process.pid, signal);
  };
  for (const s of SIGNALS) process.on(s, interrupted);
  try {
    return await answered();
  } finally {
    await within(until, Promise.all(telling));
    // What still tells would keep this process up past its limit.
    stop.abort();
    for (const s of SIGNALS) process.removeListener(s, interrupted);
  }

  /** The answer of the first reviewer whose program is there. */
  async function answered(): Promise<SkepticAnswer> {
    for (;;) {
      const { cli, model, effort, why } = choice;
      const program = adapterFor(cli);
      // What a failure names: the program and the model, so a logged-out account's line reads as that program's.
      const on = `${program.label} skeptic (${model})`;
      say?.(`skeptic: ${model}${effort ? ` at ${effort}` : ""} on ${program.label}: ${why}`);
      try {
        const answer = await runOn(on, { program, model, effort });
        onAnswer?.(cli, model);
        if (out) writeFileSync(out, answer);
        return { answer, model, note: notes.length ? `${notes.join("; ")}: ran on ${model} instead` : null };
      } catch (e) {
        if (e instanceof RunFailed) telling.push(onFailure?.(cli, model, e.said, stop.signal));
        if (!(e instanceof ProgramOut)) throw e;
        passed.push(cli);
        notes.push(e.message);
        choice = choose();
        say?.(`skeptic: ${e.message}: running on ${choice.model} instead`);
        telling.push(onOutage?.(cli, e.message, choice.model, stop.signal));
      }
    }
  }

  /** One run on PROGRAM, named ON in a failure: its answer, or a ProgramOut where the program itself is out. */
  async function runOn(
    on: string,
    { program, model, effort }: { program: ReturnType<typeof adapterFor>; model: string; effort?: Effort },
  ): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), "risa-skeptic-"));
    try {
      const lastMessage = join(dir, "last-message");
      const [bin, ...args] = program.oneShot({
        ...how,
        model,
        effort,
        agents: skepticAgents(),
        agent,
        prompt: `${[text.trimEnd(), ...(question ? [question.trim()] : []), NO_HUB].join("\n\n")}\n`,
        cwd,
        sandbox: "read-only",
        lastMessage,
      });
      const left = until == null ? undefined : Math.max(1, until - Date.now());
      const r = await runChild(bin!, args, { cwd, env, own, timeLimit: left });
      if (r.timedOut)
        throw new SkepticError(`the ${on} gave no answer in ${waited(timeLimit!)}: it was ended`);
      if (r.error || r.status !== 0) {
        // A folder that is gone fails a start with the same code as a command that isn't there.
        const missing = (r.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" && existsSync(cwd);
        // One ended by a signal says nothing of its program.
        const why = r.signal ? null : program.outage({ said: r.stderr, missing });
        if (why) throw new ProgramOut(why);
        const ended = r.error?.message ?? (r.signal ? `killed (${r.signal})` : `exit ${r.status}`);
        const said = (r.stderr || r.stdout || "").trim().split("\n").slice(-5).join("\n");
        const text = `the ${on} run failed: ${ended}${said ? `\n${said}` : ""}\nNo other program was tried: only a program that is logged out, has used up its allowance or isn't installed is passed over.`;
        // One ended by a signal, or that never started, says nothing of its model.
        if (r.error || r.signal) throw new SkepticError(text);
        throw new RunFailed(text, said.split("\n").at(-1) || ended);
      }
      let answer = r.stdout;
      if (program.can.lastMessage) {
        try {
          answer = readFileSync(lastMessage, "utf8");
        } catch {
          throw new SkepticError(`the ${on} run left no last message: no answer`);
        }
      }
      if (!answer.trim()) throw new SkepticError(`the ${on} run gave an empty answer`);
      return answer;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
