// An agent job's result (RISA-1202, RISA-4773): the words it is told by, the file it is left in, and
// what writes that file from inside the side session. agent-job.ts, which runs the session, reads it.
//
//   node agent-job-result.ts stop-hook
//       the side session's Stop hook (launch-facts.ts adds it for the kind side):
//       writes `result.json` ({ at, text }, atomically) in the job's folder when
//       RISA_SESSION_NAME is that job's session and the turn's message opens with
//       `Job result: <id>` alone on its first line; else nothing. Never fails the hook.
//   node agent-job-result.ts one-shot <id>
//       what the session runs (under `session.sh --plain`) for a role on a program whose sessions
//       can't be attached to: the CLI's one-shot on the job's prompt as this step's child, in a
//       process group of its own, then the same result file from the last message it left, or
//       a failed result (oneShotRun, oneShotResult). A TERM, HUP or INT ends the child first.
//
// It loads with require() too (context.ts), so with no top-level await.
import { spawn } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { jobFolder, readRecord } from "../jobs/door.ts";
import type { Jobs } from "../jobs/door.ts";
import { mainCheckout } from "../shared/checkout.ts";
import { isMain } from "../shared/is-main.mjs";
import { readRecord as readSession, writeRecord as writeSession } from "./record.ts";

type Env = Record<string, string | undefined>;

/** The kind an agent job goes by on its record. */
export const AGENT = "agent";

/** What an agent job's record keeps for it, as its `data`. */
export type AgentData = {
  session: string;
  prompt: string;
  model: string;
  /** The --model as given, when one was: the program follows it (program-choice.ts). */
  asked?: string;
  role?: string;
  /** The caller's CLAUDE_CONFIG_DIR, null for the default. */
  configDir: string | null;
};

/** An agent job, as its record holds it. */
export type AgentJob = AgentData & { id: string; label?: string; cwd: string; log: string };

/** The agent job ID in JOBS; throws when there is none. */
export function agentJob(jobs: Jobs, id: string): AgentJob {
  const record = readRecord(jobs, id);
  if (record?.kind !== AGENT) throw new Error(`no agent job ${id}`);
  return { ...(record.data as AgentData), id, label: record.label, cwd: record.cwd, log: record.log };
}

/** From a stop's TERM to oneShotRun's child to the KILL: inside STOP_END_WAIT, after which oneShotRun itself is killed. */
const CHILD_KILL_MS = 1000;
/** How long oneShotRun reads on after its child's exit, for stderr something it left running holds open. */
const STDERR_DRAIN_MS = 500;
/** How much of the child's stderr a failed result keeps: its last lines, and at most this many characters. */
const STDERR_LINES = 10;
const STDERR_CHARS = 4000;

// ---- the words and the files -----------------------------------------------------

/** The first line an agent job's final message opens with. */
export const resultLine = (id: string) => `Job result: ${id}`;

/** A result's second line that fails the job, saying why (the context watch's past its hard limit). */
export const failedLine = (why: string) => `Job failed: ${why}`;

/** Whether result TEXT fails its job: its second line (trimmed) is a failedLine. */
export const isFailedResult = (text: string) => /^Job failed:/.test((text.split("\n")[1] ?? "").trim());

/** Whether TEXT is job ID's result: its first line (trimmed) is `Job result: <id>`. */
export function isResult(text: unknown, id: string) {
  if (typeof text !== "string" || !id) return false;
  return text.split("\n")[0].trim() === resultLine(id);
}

/** The session name of job ID. */
export const sessionOf = (id: string) => `side-${id}`;

/** The result file of job ID. */
export const resultPath = (jobs: Jobs, id: string) => join(jobFolder(jobs, id), "result.json");

/** Where oneShotRun's child leaves its last message, or its stdout goes when that is its answer. */
const lastMessagePath = (jobs: Jobs, id: string) => join(jobFolder(jobs, id), "last.md");

/** Writes TEXT as job ID's result file in JOBS, atomically; returns the file. */
function writeResult(jobs: Jobs, id: string, text: string, now = Date.now()) {
  const file = resultPath(jobs, id);
  const tmp = `${file}.${process.pid}.tmp`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(tmp, `${JSON.stringify({ at: new Date(now).toISOString(), text }, null, 2)}\n`);
  renameSync(tmp, file);
  return file;
}

/**
 * Job ID's result from the last message its one-shot run left in JOBS, by the Stop hook's
 * rule (isResult), else a failed result saying why, with the message under it: WHY (how the
 * run itself failed), no message, or one that doesn't open with the result line; then SAID, the
 * run's last stderr lines. Writes the result file, drops the message's, and returns the
 * result's text.
 */
export function oneShotResult(id: string, jobs: Jobs, why?: string, said?: string) {
  const file = lastMessagePath(jobs, id);
  const message = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (!why && !message.trim()) why = "the run left no last message";
  if (!why && !isResult(message, id)) why = `the last message doesn't open with "${resultLine(id)}"`;
  const text = why
    ? [`${resultLine(id)}\n${failedLine(why)}`, message.trim(), said && `Its last stderr lines:\n${said}`]
        .filter(Boolean)
        .join("\n\n")
    : message;
  writeResult(jobs, id, text);
  rmSync(file, { force: true });
  return text;
}

/** Signals PID (a group: a negative one) with SIG, ignoring a gone process. */
export const signal = (pid: number, sig: NodeJS.Signals) => {
  try {
    process.kill(pid, sig);
  } catch {
    // fallback: it is gone already
  }
};

/**
 * The folders JOB's sandboxed run writes outside its cwd, read from the job's cwd: for a
 * planner the main checkout's `.loops` (its asks and plan worktree) and `.git` (it commits
 * and lands its plan branch), for any other role `.loops/.lander` (a review's verdict takes
 * the topic's lock there) and `.loops/.backlog-queue` (a `risa backlog add` or `report`
 * queues there while the hub is down). None, with a line in the job's log, when no main
 * checkout is found. What each could get run outside the sandbox: a planner, a hook or
 * config it writes in `.git`, or a job record's follow-up in `.loops/.jobs` (its
 * runner runs it with bash); a review, nothing: `.lander` holds locks, markers and job
 * ids only, and the queue entry files, locks, ids and marks, its drain running each entry
 * through the backlog commands, never as shell. Both also write Risa's home folders (agent-cli.ts
 * homeFolders: the outbox, the inbox-store clones, the test-worker registry), never the
 * installed releases or the machine config beside them.
 */
const writableFor = (job: AgentJob) => {
  const main = mainCheckout(job.cwd);
  if (!main) {
    appendFileSync(job.log, `job: no main checkout found from ${job.cwd}: the run can't write its .loops\n`);
    return [];
  }
  const loops = join(main, ".loops");
  if (job.role === "planner") return [loops, join(main, ".git")];
  // Loaded here: `risa job` starts through this module where no backlog/ is beside loops/.
  const { queueFolder }: typeof import("../../backlog/door.ts") = createRequire(import.meta.url)(
    "../../backlog/door.ts",
  );
  return [join(loops, ".lander"), queueFolder(main)];
};

/**
 * `one-shot`: job ID's prompt as a one-shot run of its role's CLI (its adapter's oneShot),
 * this process's child in a process group of its own, then its result (oneShotResult), a
 * failed one with the end of the child's stderr, which also goes on to this step's. A stop
 * signal goes on to the whole group (KILL after CHILD_KILL_MS), so this process always
 * outlives its child and writes the result. Returns the exit code: 1 for a failed result.
 */
async function oneShotRun(id: string, env: Env = process.env): Promise<number> {
  const jobs = { env, cwd: process.cwd() };
  const job = agentJob(jobs, id);
  let stopped = "";
  let said = "";
  let group: number | undefined;
  // A closed tab takes stderr with it: the result is still written.
  process.stderr.on("error", () => {});
  const stop = (sig: NodeJS.Signals) => {
    if (stopped) return;
    stopped = sig;
    if (!group) return;
    const pgid = group;
    signal(-pgid, "SIGTERM");
    setTimeout(() => signal(-pgid, "SIGKILL"), CHILD_KILL_MS);
  };
  for (const sig of ["SIGTERM", "SIGHUP", "SIGINT"] as const) process.on(sig, () => stop(sig));
  const run = async () => {
    // Only here: the Stop hook and the context watch load this module for its words alone, and the
    // prompt's module imports it.
    const { agentPrompt } = await import("./agent-job-prompt.ts");
    const { CONTEXT_LINK, DEFAULT_HOOK, ONE_SHOT_TURN_LINE, homeFolders } = await import("./agent-cli.ts");
    const { programFor } = await import("./program-choice.ts");
    const { loadMachineConfig, permissionModeOf } = await import("../config/machine.ts");
    const { adapterFor } = await import("../providers/door.ts");
    const machine = loadMachineConfig({ env });
    const lastMessage = lastMessagePath(jobs, id);
    rmSync(lastMessage, { force: true });
    mkdirSync(dirname(lastMessage), { recursive: true });
    // Codex refuses a missing --add-dir, and a fresh machine has no outbox or worker registry yet.
    for (const dir of homeFolders(env)) mkdirSync(dir, { recursive: true });
    // Nor the main checkout's folders, as a backlog queue no add has made yet.
    const writable = writableFor(job);
    for (const dir of writable) mkdirSync(dir, { recursive: true });
    // The job's chosen model: the one asked for, else its role's entry's.
    const { cli, model, effort } = programFor({ role: job.role ?? null, asked: job.asked, machine });
    const program = adapterFor(cli);
    // session.sh's plain start names no program: whoever asks whose work this is reads it here (RISA-5426).
    try {
      if (env.RISA_SESSIONS_DIR) writeSession(env.RISA_SESSIONS_DIR, job.session, { program: cli });
    } catch (e) {
      console.error(`job: its record doesn't say it runs on ${cli}: ${e instanceof Error ? e.message : e}`);
    }
    const [cmd, ...args] = program.oneShot({
      model,
      effort,
      prompt: agentPrompt(job.prompt, id),
      cwd: job.cwd,
      sandbox: "workspace-write",
      lastMessage,
      homeFolders: homeFolders(env),
      writable,
      env,
      permissionMode: permissionModeOf(machine),
      hook: DEFAULT_HOOK,
      hookLink: CONTEXT_LINK,
      turnLine: ONE_SHOT_TURN_LINE,
    });
    if (stopped) return "";
    const out = program.can.lastMessage ? null : openSync(lastMessage, "w");
    const child = spawn(cmd, args, {
      cwd: job.cwd,
      env,
      detached: true,
      stdio: ["ignore", out ?? "inherit", "pipe"],
    });
    if (out !== null) closeSync(out);
    group = child.pid;
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      process.stderr.write(chunk);
      said = (said + chunk).slice(-STDERR_CHARS);
    });
    return new Promise<string>((done) => {
      child.on("error", (e: Error) => done(`${cmd} didn't start: ${e.message}`));
      child.on("exit", (code: number | null, sig: NodeJS.Signals | null) => {
        const end = () => done(code === 0 ? "" : `${cmd} ended with ${sig ?? `exit ${code}`}`);
        // Its stderr may still hold lines; a stop has no time to wait for them.
        child.on("close", end);
        setTimeout(end, stopped ? 0 : STDERR_DRAIN_MS);
      });
    });
  };
  let why = await run().catch((e) => (e instanceof Error ? e.message : String(e)));
  if (stopped) {
    why = `stopped (${stopped})`;
    // What the child started and left behind.
    if (group) signal(-group, "SIGKILL");
  }
  const text = oneShotResult(
    id,
    jobs,
    why || undefined,
    said.trim().split("\n").slice(-STDERR_LINES).join("\n"),
  );
  console.log(text);
  return isFailedResult(text) ? 1 : 0;
}

/**
 * The Stop hook: writes the result file for this turn's message when it is the job's
 * session's and opens with the result line. Returns the file written, or null.
 * @param input the hook's input (JSON text or parsed)
 */
export function stopHook(input: string | Record<string, unknown>, env: Env = process.env, now = Date.now()) {
  const id = env.RISA_JOB_ID;
  const name = env.RISA_SESSION_NAME;
  if (!id || !name || name !== sessionOf(id)) return null;
  const parsed = typeof input === "string" ? JSON.parse(input) : input;
  if (!parsed || typeof parsed !== "object") return null;
  const jobs = { env, cwd: typeof parsed.cwd === "string" && parsed.cwd ? parsed.cwd : process.cwd() };
  const job = readRecord(jobs, id);
  if (job?.kind !== AGENT || job.data?.session !== name) return null;
  if (env.RISA_SESSIONS_DIR) {
    const s = readSession(env.RISA_SESSIONS_DIR, name) as any;
    if (!s || s.kind !== "side") return null;
    const sid = parsed.session_id;
    if (typeof sid === "string" && sid && s.sessionId && sid !== s.sessionId) return null;
  }
  const text = parsed.last_assistant_message;
  if (!isResult(text, id)) return null;
  return writeResult(jobs, id, text, now);
}

if (isMain(import.meta.url)) {
  const [cmd, id] = process.argv.slice(2);
  if (cmd === "stop-hook") {
    // The hook can never hurt a session: exit 0 on any error.
    try {
      stopHook(readFileSync(0, "utf8"));
    } catch {
      // fallback: no result, as for any other message
    }
    process.exit(0);
  }
  if (cmd === "one-shot" && id) {
    oneShotRun(id).then(
      (code) => process.exit(code),
      (e) => {
        console.error(`agent-job: ${e instanceof Error ? e.message : String(e)}`);
        process.exit(1);
      },
    );
  } else {
    console.error("usage: agent-job-result.ts stop-hook | one-shot <id>");
    process.exit(1);
  }
}
