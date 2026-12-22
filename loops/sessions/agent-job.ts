// Agent jobs (RISA-1202, RISA-4773): side work that needs an agent, run as a side session
// (`side-<job id>`, kind `side`) as a background session with Remote Control (RISA-1926: the user
// sees and can steer it; RISA-4083: no tab), handed to jobs as an ordinary command, so a hand-off
// doesn't cut it off and the next session under the same owner re-attaches with `risa job wait`.
// Jobs doesn't know it is an agent: what an agent needs is in the job's `data` (agent-job-result.ts
// AgentData) and its folder, and the two verbs below are the command and the clean-up jobs was given.
//
//   risa job agent [--label L] [--model M] [--planner card|prd] [--role <role>] [--then "<cmd>"] -- "<prompt>"
//       starts the job (session side-<id>, model: --model, else the
//       role's (ROLE_MODELS: planner, skeptic and review opus; --planner implies
//       planner), else DEFAULT_MODEL, sonnet) and prints its id. The machine
//       config's `headless` has no say: every kind is a background session. `--role` (one of
//       machine.ts AGENT_ROLES; `--planner` implies `planner`) is kept with the job: the
//       machine config's `agents` entry for it picks the CLI and model (agent-cli.ts
//       agentFor), the entry's model winning over --model; with no entry, or no role,
//       the job runs on Claude as described here.
//   node agent-job.ts run <id>
//       the job's command (runAgent): opens the session, prints its result (so it is in the job's
//       log), ends the session, and exits 0, or 1 for a failed result or none
//   node agent-job.ts lost <id>
//       the job's clean-up, when its runner is gone or killed it (stopLost): ends what `run` left, a
//       line for each. Exits 75 while `run` or its opener is still ending: run it again
//
// `run`: `session.sh side-<id> --kind side --headless
// -- --model <m> --remote-control <outside name> "<prompt + addendum>"` in the job's cwd (sessionStart),
// which starts the background session and returns once its record is live (the
// outside name: the job's label, cleaned by outsideName, else side-<id>; RISA-2206) with
// RISA_JOB_ID, RISA_JOBS_DIR, RISA_SESSIONS_DIR, the caller's RISA_MACHINE_CONFIG (when
// set, even empty) and RISA_CLAUDE_CONFIG_DIR the job's configDir; then every RISA_JOB_POLL_MS it
// looks for the result file and at the session's record (sessions.ts isLive). A result whose second
// line is a failedLine fails the job (the context watch's past its hard limit, context.ts: a side
// never rotates, RISA-1928). The session ending first, or a failed launch: one line, exit 1.
//
// The start (RISA-2171): once the opener returns 0 the side session counts alive while a
// live wrapper holds its start claim (sessions.ts pendingPid: session.sh's steps are each
// bounded), and for the start grace (RISA_JOB_START_GRACE_MS, else sessions.ts's
// START_CONFIRM_MS) with no record yet; past it, no live record and no result is "ended with
// no result". Every end (RISA-2178: no result, a launcher failure, SIGTERM, a spawn error,
// the result itself) stops the side session whatever its stage (side-session.ts stopSide); a TERM while the
// opener still waits ends the opener first (its trap revokes an unrun launcher). This is
// the job ending its own agent: the opener's never-signal rule is the opener's.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { CLAUDE } from "../config/host.ts";
import { AGENT_ROLES, loadMachineConfig } from "../config/machine.ts";
import type { Machine } from "../config/machine.ts";
import { JobRefusal, jobFolder, jobsDir, startJob, unknownOption } from "../jobs/door.ts";
import { checkoutOf, mainCheckout } from "../shared/checkout.ts";
import { isMain } from "../shared/is-main.mjs";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { agentFor } from "./agent-cli.ts";
import { agentPrompt } from "./agent-job-prompt.ts";
import {
  AGENT,
  agentJob,
  isFailedResult,
  resultLine,
  resultPath,
  sessionOf,
  signal,
} from "./agent-job-result.ts";
import type { AgentData, AgentJob } from "./agent-job-result.ts";
import { START_CONFIRM_MS, pendingPid, processTable, readRecord, recordLive } from "./sessions.ts";
import { CLEAN_END_WAIT, OPENER_EXIT_MS, sessionsDirOf, stopSide, waitFor } from "./side-session.ts";

type Env = Record<string, string | undefined>;

/** `lost`'s exit while what it stops is still ending. */
const AGAIN = 75;

const SELF = fileURLToPath(import.meta.url);
const HERE = dirname(SELF);
export const AGENT_USAGE =
  'usage: risa job agent [--label L] [--model M] [--planner card|prd] [--role <role>] [--then "<cmd>"] -- "<prompt>"';
/** The model an agent job runs on with no --model and no role in ROLE_MODELS (RISA-2116). */
export const DEFAULT_MODEL = "sonnet";
/** The `--planner` kinds (RISA-1825) and their model: both on Opus (a PRD planner on Fable only for a `design-fable` row, through `plan`). */
export const PLANNER_MODELS = Object.freeze({ card: "opus", prd: "opus" });
/** The model a role gives with no --model (RISA-2116): judgment work keeps Opus. */
export const ROLE_MODELS: Readonly<Record<string, string>> = Object.freeze({
  planner: "opus",
  skeptic: "opus",
  review: "opus",
});

// ---- pure ----------------------------------------------------------------------

/** The longest outside name a side session's label gives. */
export const OUTSIDE_NAME_MAX = 60;

/**
 * The name a side session goes by to the outside (its Remote Control name, which
 * session.sh qualifies with the project): LABEL on one line, trimmed to
 * OUTSIDE_NAME_MAX, else SESSION (RISA-2206). Pure.
 */
export function outsideName(label: string | undefined, session: string) {
  const one = String(label ?? "")
    .replace(/\p{Cc}+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return one ? one.slice(0, OUTSIDE_NAME_MAX).trimEnd() : session;
}

/**
 * How a side session starts (RISA-4083): the arguments of `bash` (session.sh, from the job's
 * cwd) and the variables the job's environment adds. On Claude it is session.sh's `--headless`
 * start (a Claude Code background session with Remote Control, named by its label to the outside:
 * outsideName; session.sh's name stays SESSION) given PROMPT; the caller's RISA_MACHINE_CONFIG
 * goes along when it is set, an empty one too (machineConfig undefined: unset, left out). ROLE's
 * `agents` entry in MACHINE gives the CLI and model (agentFor): on Claude its model, when it
 * names one, else MODEL; on another CLI it is session.sh's plain mode on `codex-run`, which reads
 * the rest from the record. Pure.
 */
export function sessionStart({
  loops,
  id,
  session,
  label,
  model,
  jobs,
  sessions,
  configDir,
  machineConfig,
  role,
  machine,
  prompt,
}: {
  loops: string;
  id: string;
  session: string;
  label?: string;
  model: string;
  jobs: string;
  sessions: string;
  configDir: string;
  machineConfig?: string;
  role?: string;
  machine?: Machine | null;
  prompt: string;
}): { args: string[]; vars: Record<string, string> } {
  const vars: Record<string, string> = {
    RISA_JOB_ID: id,
    RISA_JOBS_DIR: jobs,
    RISA_SESSIONS_DIR: sessions,
    RISA_CLAUDE_CONFIG_DIR: configDir,
  };
  if (machineConfig !== undefined) vars.RISA_MACHINE_CONFIG = machineConfig;
  const start = [join(loops, "sessions", "session.sh"), session, "--kind", "side"];
  const agent = role ? agentFor(role, machine) : null;
  if (agent && agent.cli !== CLAUDE)
    return {
      args: [
        ...[...start, "--plain", "--", "node", ...TS_HOOK_ARGS],
        ...[join(loops, "sessions", "agent-job-result.ts"), "codex-run", id],
      ],
      vars,
    };
  return {
    args: [
      ...start,
      "--headless",
      "--",
      "--model",
      agent?.model ?? model,
      "--remote-control",
      outsideName(label, session),
      prompt,
    ],
    vars,
  };
}

// ---- the clean-up ---------------------------------------------------------------

/** Whether process PID (a group: a negative one) is there. */
const there = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** What `run` left in its job's folder to be stopped by: its own pid and its opener's. */
type Pids = { run: number; opener?: number };
const pidsPath = (jobs: string, id: string) => join(jobFolder(jobs, id), "pids.json");
const writePids = (jobs: string, id: string, pids: Pids) => {
  try {
    mkdirSync(jobFolder(jobs, id), { recursive: true });
    writeFileSync(pidsPath(jobs, id), JSON.stringify(pids));
  } catch (e) {
    // A full disk, say: only a loss needs them, and dying here would leave the opener running.
    console.log(`job: its pids weren't kept: ${e instanceof Error ? e.message : String(e)}`);
  }
};
function readPids(jobs: string, id: string): Partial<Pids> {
  try {
    return JSON.parse(readFileSync(pidsPath(jobs, id), "utf8"));
  } catch {
    // fallback: `run` got nowhere, so there is only the session to look for
    return {};
  }
}

/**
 * Agent JOB's leavings stopped, its runner gone or having killed it: `run` itself while it lives (so
 * it opens nothing more), its opener's group while it runs session.sh (its trap revokes an unrun
 * launcher), each given OPENER_EXIT_MS, then the side session through `stopSide`. The lines of what
 * it stopped, and whether `run` and the opener are gone.
 */
export function stopLost(job: AgentJob, jobs: string, env: Env): { stopped: string[]; gone: boolean } {
  const stopped: string[] = [];
  const pids = readPids(jobs, job.id);
  const args = processTable();
  /** TERMs TARGET (a pid, or a group) while PID's command line matches IS; whether it is gone. */
  const end = (pid: number | undefined, target: number, is: RegExp, what: string) => {
    if (!pid || pid <= 1 || !there(target) || !is.test(args.get(pid)?.args ?? "")) return true;
    signal(target, "SIGTERM");
    stopped.push(`stopped ${job.session}'s ${what} (pid ${pid})`);
    return waitFor(() => !there(target), OPENER_EXIT_MS);
  };
  const { run = 0, opener = 0 } = pids;
  const runGone = end(run, run, new RegExp(`agent-job\\.ts run ${job.id}(\\s|$)`), "job");
  const openerGone = end(opener, -opener, /(^|\/)session\.sh(\s|$)/, "opener");
  stopped.push(...stopSide(job, env));
  return { stopped, gone: runGone && openerGone };
}

// ---- the commands ----------------------------------------------------------------

/**
 * `agent`'s options and prompt, parsed; throws a JobRefusal on a bad one. The role: an
 * explicit `--role`, else `planner` with `--planner`, else undefined. The model: an
 * explicit `--model`, else the role's (ROLE_MODELS), else DEFAULT_MODEL.
 */
export function parseAgentArgs(args: string[]): {
  label: string;
  model: string;
  role?: string;
  then: string;
  prompt: string;
} {
  let label = "";
  let model = "";
  let planner = "";
  let role = "";
  let then = "";
  let i = 0;
  for (; i < args.length && args[i] !== "--"; i++) {
    if (args[i] === "--label" && i + 1 < args.length) label = args[++i];
    else if (args[i] === "--model" && i + 1 < args.length) model = args[++i];
    else if (args[i] === "--planner" && i + 1 < args.length) {
      planner = args[++i];
      if (!Object.hasOwn(PLANNER_MODELS, planner))
        throw new JobRefusal(`--planner takes card or prd, not ${planner}; ${AGENT_USAGE}`);
    } else if (args[i] === "--role" && i + 1 < args.length) {
      role = args[++i];
      const roles = AGENT_ROLES as readonly string[];
      if (!roles.includes(role))
        throw new JobRefusal(`--role takes one of ${roles.join(", ")}, not ${role}; ${AGENT_USAGE}`);
    } else if (args[i] === "--then" && i + 1 < args.length) then = args[++i];
    else throw new JobRefusal(unknownOption(args[i], AGENT_USAGE));
  }
  const prompt = args
    .slice(i + 1)
    .join(" ")
    .trim();
  if (i >= args.length || !prompt) throw new JobRefusal(`give a prompt after --; ${AGENT_USAGE}`);
  const theRole = role || (planner ? "planner" : undefined);
  const roleModel = theRole && Object.hasOwn(ROLE_MODELS, theRole) ? ROLE_MODELS[theRole] : "";
  return {
    label,
    model: model || roleModel || DEFAULT_MODEL,
    role: theRole,
    then,
    prompt,
  };
}

/** `agent`: starts the job; returns its id. */
export function startAgent(args: string[], env: Env, cwd: string): string {
  const { label, model, role, then, prompt } = parseAgentArgs(args);
  // A machine config that doesn't load refuses; its `headless` has no say here (RISA-1926).
  let machine;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    throw new JobRefusal(e instanceof Error ? e.message : String(e));
  }
  // Sandboxed, a planner can't write a worktree's own files under the main checkout's
  // `.git`, so it could neither commit nor land its plan (RISA-3754).
  if (role === "planner" && agentFor(role, machine).cli !== CLAUDE) {
    const main = mainCheckout(cwd);
    if (main && checkoutOf(cwd) !== realpathSync(main))
      throw new JobRefusal(
        `a planner job on this machine's planner CLI can't commit or land from a worktree: start it from the main checkout (${main})`,
      );
  }
  const verb = (v: "run" | "lost") => (id: string) => [process.execPath, ...TS_HOOK_ARGS, SELF, v, id];
  const data = (id: string): AgentData => ({
    session: sessionOf(id),
    prompt,
    model,
    ...(role ? { role } : {}),
    configDir: env.CLAUDE_CONFIG_DIR || null,
  });
  return startJob(
    {
      cmd: verb("run"),
      onLost: verb("lost"),
      kind: AGENT,
      label: label || prompt.replace(/\s+/g, " ").slice(0, 60),
      // The prompt is in `data`: a line that names the command again doesn't repeat it.
      shown: ["risa", "job", "agent", ...args.slice(0, args.indexOf("--")), "--", "<its prompt>"],
      then,
      data,
    },
    { env, cwd },
  ).id;
}

/** `run`: job ID's agent, from the launch to its result or end, then this process's exit. */
function runAgent(id: string, env: Env): void {
  const jobs = jobsDir(env, process.cwd());
  const job = agentJob(jobs, id);
  const { session, cwd } = job;
  const sessions = sessionsDirOf(env, cwd);
  const poll = Math.max(1, Number(env.RISA_JOB_POLL_MS) || 1000);
  let ended = false;
  let stopping = false;
  let launching = false;
  let launcher: ReturnType<typeof spawn> | undefined;
  let timer: NodeJS.Timeout | undefined;
  /** The side session stopped, whatever its stage, each thing stopped said. */
  const stopAgent = (endWait?: string) => {
    for (const line of stopSide(job, env, endWait)) console.log(`--- ${line}`);
  };
  /** The end, unless a stop came while the session was being ended: it shows once the loop turns. */
  const end = async (code: number) => {
    await setImmediate();
    await setImmediate();
    if (!stopping) process.exit(code);
  };
  /** A failed end: its line, the side session stopped, exit 1. */
  const fail = (line: string) => {
    if (ended || stopping) return;
    ended = true;
    clearInterval(timer);
    console.log(line);
    stopAgent();
    void end(1);
  };
  process.on("SIGHUP", () => {});
  process.on("SIGINT", () => {});
  // A stop: the opener first, whose trap revokes a launcher it wrote that hasn't run; then whatever
  // claim or record showed in the race. Then this ends by the signal it got.
  process.on("SIGTERM", () => {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    let done = false;
    const stopped = () => {
      if (done) return;
      done = true;
      stopAgent();
      process.removeAllListeners("SIGTERM");
      process.kill(process.pid, "SIGTERM");
    };
    if (!launcher?.pid || !launching) return stopped();
    const wait = setTimeout(stopped, OPENER_EXIT_MS);
    launcher.once("exit", () => {
      clearTimeout(wait);
      stopped();
    });
    signal(-launcher.pid, "SIGTERM");
  });
  writePids(jobs, id, { run: process.pid });
  const why = (e: unknown) => `job: ${session} didn't start: ${e instanceof Error ? e.message : String(e)}`;
  let started;
  try {
    started = sessionStart({
      loops: join(HERE, ".."),
      id,
      session,
      label: job.label,
      model: job.model,
      jobs,
      sessions,
      configDir: job.configDir || join(env.HOME || homedir(), ".claude"),
      machineConfig: env.RISA_MACHINE_CONFIG,
      role: job.role,
      machine: job.role ? loadMachineConfig({ env }) : null,
      prompt: agentPrompt(job.prompt, id),
    });
  } catch (e) {
    return fail(why(e));
  }
  const { RISA_MACHINE_CONFIG: _callerMachine, ...rest } = env;
  launcher = spawn("bash", started.args, {
    cwd,
    detached: true,
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...rest, ...started.vars },
  });
  launching = true;
  if (launcher.pid) writePids(jobs, id, { run: process.pid, opener: launcher.pid });
  launcher.on("error", (e: Error) => {
    launching = false;
    fail(why(e));
  });
  /** The result, once its file is there: printed, the session ended. */
  const result = () => {
    let text;
    try {
      text = String(JSON.parse(readFileSync(resultPath(jobs, id), "utf8")).text ?? "");
    } catch {
      // fallback: no result yet
      return false;
    }
    ended = true;
    clearInterval(timer);
    console.log(text.replace(/\n$/, ""));
    stopAgent(CLEAN_END_WAIT);
    void end(isFailedResult(text) ? 1 : 0);
    return true;
  };
  launcher.on("exit", (code: number | null) => {
    launching = false;
    if (ended || stopping) return;
    // A codex-run that failed at once (no such CLI, a refused flag) ends before the opener
    // sees it up, its result saying why.
    if (code !== 0 && result()) return;
    if (code !== 0) return fail(`job: ${session} didn't start (session.sh exited ${code})`);
    const opened = Date.now();
    const graceMs = Number(env.RISA_JOB_START_GRACE_MS);
    const grace =
      env.RISA_JOB_START_GRACE_MS && Number.isFinite(graceMs) && graceMs >= 0 ? graceMs : START_CONFIRM_MS;
    const check = () => {
      if (ended || stopping || result()) return;
      const s = readRecord(sessions, session);
      if (s && recordLive(s)) return;
      // Still starting: a live wrapper holds the claim (each of its steps is bounded), or
      // the start grace hasn't run out with no record yet.
      if (pendingPid(sessions, session)) return;
      if (!s && Date.now() - opened < grace) return;
      if (result()) return;
      fail(`job: ${session} ended with no result (no message opening "${resultLine(id)}")`);
    };
    timer = setInterval(check, poll);
    check();
  });
}

if (isMain(import.meta.url)) {
  const [verb, id] = process.argv.slice(2);
  if (verb === "run" && id) runAgent(id, process.env);
  else if (verb === "lost" && id) {
    const jobs = jobsDir(process.env, process.cwd());
    const { stopped, gone } = stopLost(agentJob(jobs, id), jobs, process.env);
    for (const line of stopped) console.log(line);
    process.exitCode = gone ? 0 : AGAIN;
  } else {
    console.error("usage: agent-job.ts run <id> | lost <id>");
    process.exitCode = 1;
  }
}
