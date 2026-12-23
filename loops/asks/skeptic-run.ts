// One reviewer as its own process, read-only and one-shot, on the program and model its caller's
// launch gives (`risa skeptic run`, a question's skeptic, the code review).
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentCli } from "../config/machine.ts";
import { adapterFor, type OneShot } from "../providers/door.ts";
import { skepticAgents, type SkepticAgentName } from "./skeptic-agents.ts";
import { describe } from "../roles/door.ts";
import { SkepticError } from "./verdict-values.ts";

/** The brief's closing line: a read-only run can't reach the hub. */
const NO_HUB =
  "`risa` reads of the hub aren't available in this run: the evidence holds what they would give.";

/** How a reviewer is started on this machine, its caller's to say. */
export type ReviewerLaunch = Pick<OneShot, "effort" | "permissionMode" | "hook" | "hookLink" | "turnLine"> & {
  /** the program it runs on, and the model the machine names for it there */
  cli: AgentCli;
  model?: string;
  /** its whole environment */
  env: NodeJS.ProcessEnv;
};

/** How long a stopped skeptic's process group has after SIGTERM before SIGKILL. */
const GRACE_MS = 2_000;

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
    const child = spawn(bin, args, { cwd, env, detached: own, stdio: ["ignore", "pipe", "pipe"] });
    const ran: Ran = { stdout: "", stderr: "", status: null, signal: null };
    child.stdout.setEncoding("utf8").on("data", (s: string) => (ran.stdout += s));
    child.stderr.setEncoding("utf8").on("data", (s: string) => (ran.stderr += s));
    let stopping = false;
    const stop = async (then: () => void) => {
      if (stopping) return;
      stopping = true;
      if (child.pid) await stopGroup(child.pid);
      then();
    };
    const signals: NodeJS.Signals[] = own ? ["SIGINT", "SIGTERM", "SIGHUP"] : [];
    const interrupted = (signal: NodeJS.Signals) =>
      void stop(() => {
        for (const s of signals) process.removeListener(s, interrupted);
        process.kill(process.pid, signal);
      });
    for (const s of signals) process.on(s, interrupted);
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

/**
 * Run the BRIEF file's text as the skeptic in CWD and return its answer, writing it to OUT
 * when given. A failed run or an empty answer is a SkepticError.
 * @param launch how it is started, asked before anything is read; what it throws is the caller's
 * @param agent the skeptic agent (skeptic-agents.ts) a Claude run is, whose tools it is held to
 * @param model a Claude run's model where the machine config names none (default: the skeptic's own, roles/table.ts)
 * @param timeLimit ms: past it the skeptic's whole process group ends, and so does this, with a
 *   SkepticError. With an agent or a time limit, interrupting this process ends that group too.
 */
export async function runSkeptic({
  brief,
  out,
  cwd,
  launch,
  agent,
  model: asked,
  timeLimit,
}: {
  brief: string;
  out?: string;
  cwd: string;
  launch: () => ReviewerLaunch;
  agent?: SkepticAgentName;
  model?: string;
  timeLimit?: number;
}): Promise<string> {
  const { cli, model: named, env, ...how } = launch();
  const own = agent != null || timeLimit != null;
  let text;
  try {
    text = readFileSync(brief, "utf8");
  } catch {
    throw new SkepticError(`can't read the brief file ${brief}`);
  }
  const facts = { when: "job" as const, asked, machine: { cli, ...(named ? { model: named } : {}) } };
  const model = describe("skeptic", facts).model[cli];
  const dir = mkdtempSync(join(tmpdir(), "risa-skeptic-"));
  try {
    const program = adapterFor(cli);
    const lastMessage = join(dir, "last-message");
    const [bin, ...args] = program.oneShot({
      ...how,
      model,
      agents: skepticAgents(),
      agent,
      prompt: `${text.trimEnd()}\n\n${NO_HUB}\n`,
      cwd,
      sandbox: "read-only",
      lastMessage,
    });
    const r = await runChild(bin!, args, { cwd, env, own, timeLimit });
    if (r.timedOut)
      throw new SkepticError(`the ${cli} skeptic gave no answer in ${waited(timeLimit!)}: it was ended`);
    if (r.error || r.status !== 0) {
      const ended = r.error?.message ?? (r.signal ? `killed (${r.signal})` : `exit ${r.status}`);
      const said = (r.stderr || r.stdout || "").trim().split("\n").slice(-5).join("\n");
      throw new SkepticError(`the ${cli} skeptic run failed: ${ended}${said ? `\n${said}` : ""}`);
    }
    let answer = r.stdout;
    if (program.can.lastMessage) {
      try {
        answer = readFileSync(lastMessage, "utf8");
      } catch {
        throw new SkepticError(`the ${cli} skeptic run left no last message: no answer`);
      }
    }
    if (!answer.trim()) throw new SkepticError(`the ${cli} skeptic run gave an empty answer`);
    if (out) writeFileSync(out, answer);
    return answer;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
