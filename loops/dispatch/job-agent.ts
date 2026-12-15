// Agent jobs (RISA-1202): side work that needs an agent, run as a side session
// (`side-<job id>`, kind `side`) in a terminal tab with Remote Control (RISA-1926: the user
// sees and can steer it), under a job's runner, so a hand-off doesn't cut it off and the
// next session under the same owner re-attaches with `risa job wait`. `job.ts` owns the
// records; this module reads and writes them through its reader and writer.
//
//   risa job agent [--label L] [--model M] [--planner card|prd] [--role <role>] [--then "<cmd>"] -- "<prompt>"
//       writes a record of kind `agent` (session side-<id>, model: --model, else the
//       role's (ROLE_MODELS: planner, skeptic and review opus; --planner implies
//       planner), else DEFAULT_MODEL, sonnet; the prompt, configDir: the caller's CLAUDE_CONFIG_DIR, null for the default) and
//       starts its runner as `start` does; prints the id. Refused, one line, where no
//       terminal tab can open (host.ts canOpenTabs: iTerm2, else tmux). The machine
//       config's `headless` has no say: a `side` there is ignored. `--role` (one of
//       machine.ts AGENT_ROLES; `--planner` implies `planner`) goes on the record: the
//       machine config's `agents` entry for it picks the CLI and model (agent-cli.ts
//       agentFor), the entry's model winning over --model; with no entry, or no role,
//       the job runs on Claude as described here.
//   node job-agent.ts stop-hook
//       the side session's Stop hook (host.ts sessionSettings adds it for the kind side):
//       writes `<jobs dir>/<RISA_JOB_ID>.result.json` ({ at, text }, atomically) when
//       RISA_SESSION_NAME is that job's session and the turn's message opens with
//       `Job result: <id>` alone on its first line; else nothing. Never fails the hook.
//   node job-agent.ts codex-run <id>
//       what the tab runs (under `session.sh --plain`) for a role that isn't on Claude, which
//       has no Stop hook: the CLI's one-shot on the job's prompt as this step's child, in a
//       process group of its own, then the same result file from the last message it left, or
//       a failed result (codexRun, codexResult). A TERM, HUP or INT ends the child first.
//   node job-agent-prompt.ts prompt <jobs dir> <id>
//       (its own module) prints job ID's prompt with its addendum: the tab's command line
//       reads it so, never carrying the prompt itself.
//
// The runner, for an agent job (superviseAgent): `open-session.sh --command <tabLine>
// --title side-<id> --session side-<id> --background` in the job's cwd, which opens the
// tab and waits for the session's record to go live; the tab runs `session.sh side-<id>
// --kind side -- --model <m> --remote-control <outside name> "<prompt + addendum>"` (the
// outside name: the job's label, cleaned by outsideName, else side-<id>; RISA-2206) with
// RISA_JOB_ID, RISA_JOBS_DIR, RISA_SESSIONS_DIR, the caller's RISA_MACHINE_CONFIG (when
// set, even empty) and RISA_CLAUDE_CONFIG_DIR the record's
// configDir (so a runner the tick re-armed under the dispatcher's environment still opens
// it in the caller's folder); then every RISA_JOB_POLL_MS it looks for the result file
// and at the session's record (sessions.ts isLive). The result: its text appended to
// the log, the session ended (`end-session.sh`, which stops a headless record through
// headless.ts), state done, exit 0, or failed, exit 1, when its second line is a
// failedLine (the context watch's past its hard limit, context.ts: a side never rotates,
// RISA-1928). The session ending first, or a failed launch: one line, state failed, exit 1.
//
// The start (RISA-2171): once the opener returns 0 the side session counts alive while a
// live wrapper holds its start claim (sessions.ts pendingPid: session.sh's steps are each
// bounded), and for the start grace (RISA_JOB_START_GRACE_MS, else sessions.ts's
// START_CONFIRM_MS) with no record yet; past it, no live record and no result is "ended with
// no result". Every end (RISA-2178: no result, a launcher failure, SIGTERM, a spawn error,
// the result itself) stops the side session whatever its stage (stopSide); a TERM while the
// opener still waits ends the opener first (its trap revokes an unrun launcher). This is
// the job ending its own agent: the opener's never-signal rule is the opener's.
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  JobRefusal,
  callerIdName,
  callerOwner,
  checkoutOf,
  finishJob,
  groupLive,
  jobsDir,
  logPath,
  mainCheckout,
  newId,
  readRecord,
  runnerCmdOf,
  spawnRunner,
  unknownOption,
  writeRecord,
} from "./job.ts";
import type { JobRecord } from "./job.ts";

// machine.ts and sessions.ts (and what they import) load only when a function here
// needs them: job.ts imports this module, and the tick (dispatch/job-tick.ts) runs where only
// the job modules are copied (dispatch-fixture.mjs).
const require = createRequire(import.meta.url);
const machineMod = (): typeof import("../config/machine.ts") => require("../config/machine.ts");
const sessionsMod = (): typeof import("../sessions/sessions.ts") => require("../sessions/sessions.ts");
const hostMod = (): typeof import("../config/host.ts") => require("../config/host.ts");
/**
 * The URL of a .ts module at PATH from here, ts-hook.mjs loaded first under node_modules,
 * where Node strips no types. By URL, not a literal specifier, as landing/install.ts does:
 * a project's node_modules copy reaches this module, and the node_modules guard
 * (checks/node-modules-ts.ts) reads a literal, a JSDoc type's too, as a load with no hook.
 */
const tsUrl = (path: string) => {
  if (import.meta.url.includes("/node_modules/")) require("../commands/ts-hook.mjs");
  return new URL(path, import.meta.url).href;
};
/**
 * agent-cli.ts, only for a job with a role. This is a dispatch -> sessions import that
 * checks/context-pairs.json's count leaves out: the context check counts literal import
 * specifiers, and one for a .ts here fails the node_modules guard (tsUrl).
 */
const agentCliMod = (): {
  agentFor: (
    role: string,
    machine: import("../config/machine.ts").Machine | null | undefined,
  ) => { cli: string; model?: string };
  oneShot: (run: Record<string, unknown>) => string[];
  outboxFolder: (env?: Record<string, string | undefined>) => string;
} => require(fileURLToPath(tsUrl("../sessions/agent-cli.ts")));

// A side session's stop, step by step; all of it (about 9 s) fits inside `risa job stop`'s
// grace (job.ts RISA_JOB_KILL_GRACE, 10 s), so the runner is never killed halfway.
/** How long a TERMed opener has to exit (its trap revokes an unrun launcher). */
export const OPENER_EXIT_MS = 2000;
/** From the TERM to a starting wrapper (and all under it) to the KILL. */
export const TERM_TO_KILL_MS = 2000;
/** How long a stopped wrapper's record may take to show (it is then ended too). */
export const LATE_RECORD_MS = 3000;
/** end-session.sh's own wait (RISA_END_WAIT, seconds) inside a stop. */
export const STOP_END_WAIT = "2";
/**
 * end-session.sh's wait once a side session's result is in (a clean end, no stop's grace
 * to fit): Claude Code archives a Remote Control session as it exits, taking up to about
 * 10 s, and a KILL before then leaves it unarchived (RISA-2531).
 */
export const CLEAN_END_WAIT = "15";
/** From a stop's TERM to codexRun's child to the KILL: inside STOP_END_WAIT, after which codexRun itself is killed. */
const CHILD_KILL_MS = 1000;
/** How long codexRun reads on after its child's exit, for stderr something it left running holds open. */
const STDERR_DRAIN_MS = 500;
/** How much of the child's stderr a failed result keeps: its last lines, and at most this many characters. */
const STDERR_LINES = 10;
const STDERR_CHARS = 4000;

const HERE = dirname(fileURLToPath(import.meta.url));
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
/** The refusal where no terminal tab can open. @param where host.ts tabsHost's */
export const noTabLine = (where: string) =>
  `side agents open in a terminal tab, and none can open here (iTerm2, else tmux; ${where}): use a subagent`;

// ---- pure ----------------------------------------------------------------------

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
export const resultPath = (dir: string, id: string) => join(dir, `${id}.result.json`);

/** Where codexRun's child leaves its last message. */
export const lastMessagePath = (dir: string, id: string) => join(dir, `${id}.last.md`);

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

/** S quoted for sh. */
const sq = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

/**
 * The command line a side session's tab runs: from the job's cwd, session.sh with the
 * job's environment, the prompt read from the record (`job-agent-prompt.ts prompt`, with
 * ts-hook.mjs preloaded when LOOPS is under node_modules, as bin/risa does). A tab
 * starts from the terminal's environment, not the caller's, so the caller's
 * RISA_MACHINE_CONFIG goes along when it is set, an empty one too (machineConfig
 * undefined: unset, left out). The session goes by its label to the outside
 * (outsideName); session.sh's name stays SESSION. ROLE's `agents` entry in MACHINE gives
 * the CLI and model (agentFor): on Claude its model, when it names one, else MODEL; on
 * another CLI the line is session.sh's plain mode on `codex-run`, which reads the rest
 * from the record. Pure.
 */
export function tabLine({
  loops,
  cwd,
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
}: {
  loops: string;
  cwd: string;
  id: string;
  session: string;
  label?: string;
  model: string;
  jobs: string;
  sessions: string;
  configDir: string;
  machineConfig?: string;
  role?: string;
  machine?: import("../config/machine.ts").Machine | null;
}) {
  const vars: Record<string, string> = {
    RISA_JOB_ID: id,
    RISA_JOBS_DIR: jobs,
    RISA_SESSIONS_DIR: sessions,
    RISA_CLAUDE_CONFIG_DIR: configDir,
  };
  if (machineConfig !== undefined) vars.RISA_MACHINE_CONFIG = machineConfig;
  const env = Object.entries(vars).map(([k, v]) => `${k}=${sq(v)}`);
  const start = [
    `cd ${sq(cwd)} &&`,
    "env",
    ...env,
    "bash",
    sq(join(loops, "sessions", "session.sh")),
    sq(session),
    "--kind side",
  ];
  const agent = role ? agentCliMod().agentFor(role, machine) : null;
  if (agent && agent.cli !== hostMod().CLAUDE)
    return [
      ...start,
      "--plain -- node",
      sq(join(loops, "dispatch", "job-agent.ts")),
      "codex-run",
      sq(id),
    ].join(" ");
  // Node strips no types under node_modules, and this node starts before session.sh adds
  // the hook to the tab's environment.
  const hook = loops.includes("/node_modules/")
    ? ` --import ${sq(join(loops, "commands", "ts-hook.mjs"))}`
    : "";
  const script = sq(join(loops, "dispatch", "job-agent-prompt.ts"));
  const prompt = `"$(node${hook} ${script} prompt ${sq(jobs)} ${sq(id)})"`;
  return [
    ...start,
    "--",
    `--model ${sq(agent?.model ?? model)}`,
    `--remote-control ${sq(outsideName(label, session))}`,
    prompt,
  ].join(" ");
}

/** A new agent record, before its runner starts. */
export const newAgentRecord = ({
  id,
  label,
  prompt,
  model,
  role,
  configDir,
  cwd,
  owner,
  now,
  then,
}: {
  id: string;
  label: string;
  prompt: string;
  model: string;
  role?: string;
  configDir: string | null;
  cwd: string;
  owner: string;
  now: Date;
  then?: string;
}) => ({
  id,
  kind: "agent",
  label,
  prompt,
  model,
  ...(role ? { role } : {}),
  session: sessionOf(id),
  configDir,
  cwd,
  owner,
  started: now.toISOString(),
  runnerPid: null,
  runnerCmd: null,
  pid: null,
  state: "running",
  ...(then ? { then: { cmd: then } } : {}),
});

// ---- helpers -------------------------------------------------------------------

/** The session records' folder for a job in CWD. */
export function sessionsDirOf(env: Record<string, string | undefined>, cwd: string) {
  if (env.RISA_SESSIONS_DIR) return env.RISA_SESSIONS_DIR;
  const main = mainCheckout(cwd);
  return join(main ?? cwd, ".loops", ".sessions");
}

/**
 * Whether a job's work still runs, for the tick and tidy (RISA-1223): an `agent` job's
 * side session (its `session` record live, as `superviseAgent` reads it: its `pid` is
 * session.sh's launcher, gone once the session is up; or its start claim held by a live
 * wrapper, RISA-2178), else the command's process group
 * (`groupLive` on its `pid`).
 */
export function workAlive(env: Record<string, string | undefined>, cwd: string): (r: any) => boolean {
  let dir: string | undefined;
  return (r) => {
    if (r?.kind !== "agent") return groupLive(r?.pid);
    if (!r.session) return false;
    const at = (dir ??= sessionsDirOf(env, cwd));
    const { pendingPid, readRecord: readSession, recordLive } = sessionsMod();
    try {
      const s = readSession(at, r.session) as any;
      return Boolean((s && recordLive(s)) || pendingPid(at, r.session));
    } catch {
      return false;
    }
  };
}

/**
 * `end-session.sh <session>` for an agent record (a headless one's through headless.ts
 * stop); returns its last line.
 */
export function stopSession(record: JobRecord, env: Record<string, string | undefined>) {
  const cwd = record.cwd && existsSync(record.cwd) ? record.cwd : process.cwd();
  const r = spawnSync("bash", [join(HERE, "..", "sessions", "end-session.sh"), record.session], {
    cwd,
    env: { ...env, RISA_SESSIONS_DIR: sessionsDirOf(env, cwd) },
    encoding: "utf8",
  });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n").pop() ?? "";
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Polls OK every 100 ms for up to MS; whether it came true. */
function waitFor(ok: () => boolean, ms: number) {
  for (const until = Date.now() + ms; ; sleep(100)) {
    if (ok()) return true;
    if (Date.now() >= until) return false;
  }
}

/** Signals PID with SIG, ignoring a gone process. */
const signal = (pid: number, sig: NodeJS.Signals) => {
  try {
    process.kill(pid, sig);
  } catch {
    // gone
  }
};

/**
 * Whether ps ARGS run NAME's launcher (`bash <sessions>/<name>.<n>.launch`, its pid the
 * `.ran` file's) or, past its exec, `env … session.sh <name>`. Pure.
 */
export function runsLauncher(args: string, name: string) {
  const words = (args ?? "").trim().split(/\s+/);
  const base = (words[1] ?? "").split("/").pop() ?? "";
  if (base.startsWith(`${name}.`) && base.endsWith(".launch")) return true;
  return (
    words[0]?.split("/").pop() === "env" &&
    words.some((w, i) => w.endsWith("/session.sh") && words[i + 1] === name)
  );
}

/** The pid in NAME's newest `.ran` file in DIR (the launcher's stamp), or null. */
function newestRanPid(dir: string, name: string) {
  let files;
  try {
    files = readdirSync(dir).filter((f: string) => f.startsWith(`${name}.`) && f.endsWith(".ran"));
  } catch {
    return null;
  }
  const newest = files
    .map((f: string) => ({ f, at: statSync(join(dir, f), { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a: { at: number }, b: { at: number }) => b.at - a.at)[0];
  if (!newest) return null;
  try {
    const pid = Number(readFileSync(join(dir, newest.f), "utf8").split("\n")[0].trim());
    return Number.isInteger(pid) && pid > 1 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Stops a side session whatever its stage (RISA-2178); returns a line per thing stopped
 * or left. A live record: `stopSession` (end-session.sh, RISA_END_WAIT the given endWait: STOP_END_WAIT,
 * or CLEAN_END_WAIT for a session whose result is in). A record no longer live: nothing,
 * its wrapper records the end (RISA-2256). No record, a
 * start claim held by a live wrapper: the wrapper, only when its pid
 * runs `session.sh <name>`, else it is left alone; neither: the newest launcher stamp's pid
 * (`.ran`), only while it runs the launcher or `session.sh <name>`. A wrapper or launcher
 * so found gets TERM with every process under it, KILL after TERM_TO_KILL_MS, and then a
 * live record that showed meanwhile (within LATE_RECORD_MS) is ended too.
 * @param record the agent job's
 */
export function stopSide(
  record: JobRecord,
  env: Record<string, string | undefined>,
  endWait: string = STOP_END_WAIT,
): string[] {
  const name = record?.session;
  if (!name) return [];
  const cwd = record.cwd && existsSync(record.cwd) ? record.cwd : process.cwd();
  const dir = sessionsDirOf(env, cwd);
  const S = sessionsMod();
  const liveRecord = () => {
    try {
      const s = S.readRecord(dir, name) as any;
      return Boolean(s && S.recordLive(s));
    } catch {
      return false;
    }
  };
  const end = () => stopSession(record, { ...env, RISA_END_WAIT: endWait }) || `ended ${name}`;
  const written = S.readRecord(dir, name) as any;
  if (written && S.recordLive(written)) return [end()];
  // A record written but no longer live: its claude has exited and its wrapper is recording
  // the end (session.sh); a stop of that wrapper would cut the write, and the record would
  // never read ended (RISA-2256: `risa job stop`'s second stopSide, after the runner's).
  if (written) return [];
  /** TERM PID and all under it, KILL what is left, then end a record that showed. */
  const stopTree = (pid: number, what: string) => {
    const table = S.processTable();
    const tree = [pid];
    for (let i = 0; i < tree.length; i++)
      for (const [p, row] of table) if (row.ppid === tree[i] && !tree.includes(p)) tree.push(p);
    for (const p of tree) signal(p, "SIGTERM");
    const lines = [
      `stopped ${name}'s ${what} (pid ${pid}, ${tree.length} process${tree.length > 1 ? "es" : ""})`,
    ];
    if (!waitFor(() => tree.every((p) => !S.processOf(p)), TERM_TO_KILL_MS))
      for (const p of tree) if (S.processOf(p)) signal(p, "SIGKILL");
    waitFor(() => liveRecord() || !S.processOf(pid), LATE_RECORD_MS);
    if (liveRecord()) lines.push(end());
    return lines;
  };
  const claimPid = S.pendingPid(dir, name);
  if (claimPid) {
    const args = S.processTable().get(claimPid)?.args ?? "";
    if (S.wrapperName(args) === name) return stopTree(claimPid, "starting wrapper");
    return [
      `left ${name}'s start claim alone: its pid ${claimPid} runs ${args.slice(0, 80) || "nothing known"}`,
    ];
  }
  const ran = newestRanPid(dir, name);
  if (ran && S.processOf(ran)) {
    const args = S.processTable().get(ran)?.args ?? "";
    if (S.wrapperName(args) === name || runsLauncher(args, name)) return stopTree(ran, "launcher");
  }
  return [];
}

/**
 * A lost agent job's agent stopped (its runner gone): the job's opener group (`pid`)
 * TERMed first while it lives and runs open-session.sh (its trap revokes an unrun
 * launcher), given OPENER_EXIT_MS, then the side session through `stopSide`. Returns the
 * lines of what it stopped and whether the opener group is gone.
 */
export function stopLostAgent(
  job: JobRecord,
  env: Record<string, string | undefined>,
): { stopped: string[]; openerGone: boolean } {
  const stopped: string[] = [];
  const pid = Number(job?.pid) || 0;
  if (pid > 1 && groupLive(pid)) {
    const args = sessionsMod().processTable().get(pid)?.args ?? "";
    if (/(^|\/)open-session\.sh(\s|$)/.test(args)) {
      signal(-pid, "SIGTERM");
      stopped.push(`stopped ${job.session}'s opener (pid ${pid})`);
      waitFor(() => !groupLive(pid), OPENER_EXIT_MS);
    }
  }
  const openerGone = !(pid > 1 && groupLive(pid));
  stopped.push(...stopSide(job, env));
  return { stopped, openerGone };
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
      const roles = machineMod().AGENT_ROLES as readonly string[];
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

/**
 * Whether the agent job RECORD runs on Codex: its role (when it has one) is on Codex in the
 * machine config, as startAgent resolves it. A config that doesn't load is no, and FAILED hears
 * why (the job tick says so: the job is judged by Claude's drain); startAgent refuses it itself.
 */
export function agentOnCodex(
  record: { kind?: string; role?: string },
  env: Record<string, string | undefined>,
  failed: (why: string) => void,
): boolean {
  if (record.kind !== "agent" || !record.role) return false;
  try {
    const machine = machineMod().loadMachineConfig({ env });
    return agentCliMod().agentFor(record.role, machine).cli === "codex";
  } catch (e) {
    const problems = (e as { problems?: string[] }).problems;
    failed(problems ? `machine config: ${problems.join("; ")}` : e instanceof Error ? e.message : String(e));
    return false;
  }
}

/** `agent`: the record, the detached runner; returns the id. */
export function startAgent(args: string[], env: Record<string, string | undefined>, cwd: string) {
  const { label, model, role, then, prompt } = parseAgentArgs(args);
  // A machine config that doesn't load refuses; its `headless` has no say here (RISA-1926).
  let machine;
  try {
    machine = machineMod().loadMachineConfig({ env });
  } catch (e) {
    throw new JobRefusal(e instanceof Error ? e.message : String(e));
  }
  // Sandboxed, a planner can't write a worktree's own files under the main checkout's
  // `.git`, so it could neither commit nor land its plan (RISA-3754).
  if (role === "planner" && agentCliMod().agentFor(role, machine).cli !== hostMod().CLAUDE) {
    const main = mainCheckout(cwd);
    if (main && checkoutOf(cwd) !== realpathSync(main))
      throw new JobRefusal(
        `a planner job on this machine's planner CLI can't commit or land from a worktree: start it from the main checkout (${main})`,
      );
  }
  const tabs = hostMod().tabsHost(env);
  if (!tabs.kind) throw new JobRefusal(noTabLine(tabs.where));
  const dir = jobsDir(env, cwd);
  const owner = callerOwner(env, cwd);
  const id = newId(callerIdName(env, cwd), new Date());
  writeRecord(dir, {
    ...newAgentRecord({
      id,
      label: label || prompt.replace(/\s+/g, " ").slice(0, 60),
      prompt,
      model,
      role,
      configDir: env.CLAUDE_CONFIG_DIR || null,
      cwd,
      owner,
      now: new Date(),
      then,
    }),
    checkout: checkoutOf(cwd),
  });
  spawnRunner(dir, id, env, cwd);
  return id;
}

/** The runner for an agent record: the launch, then the poll for its result or end. */
export function superviseAgent(record: JobRecord, env: Record<string, string | undefined>) {
  const id = record.id;
  const dir = jobsDir(env, process.cwd());
  const log = openSync(logPath(dir, id), "a");
  const close = () => {
    closeSync(log);
    process.exit(0);
  };
  const say = (line: string) => writeFileSync(log, `${line}\n`, { flag: "a" });
  writeRecord(dir, { ...record, runnerPid: process.pid, runnerCmd: runnerCmdOf(id) });
  const cwd = record.cwd && existsSync(record.cwd) ? record.cwd : process.cwd();
  const sessions = sessionsDirOf(env, cwd);
  const poll = Math.max(1, Number(env.RISA_JOB_POLL_MS) || 1000);
  let ended = false;
  let stopping = false;
  let thenPid: number | null | undefined = null;
  let timer: NodeJS.Timeout | undefined;
  const end = (result: object) => {
    if (ended) return;
    ended = true;
    if (timer) clearInterval(timer);
    thenPid = finishJob(id, env, dir, log, result, close);
  };
  /** The side session stopped, whatever its stage, each thing stopped logged. */
  const stopAgent = (endWait?: string) => {
    for (const line of stopSide(record, env, endWait)) say(`--- ${line}`);
  };
  /** A failed end: its line, the side session stopped, state failed. */
  const fail = (line: string) => {
    if (ended) return;
    if (timer) clearInterval(timer);
    say(line);
    stopAgent();
    end({ state: "failed", exit: 1, signal: null });
  };
  process.on("SIGHUP", () => {});
  process.on("SIGINT", () => {});
  process.on("SIGTERM", () => {
    if (thenPid) {
      try {
        process.kill(-thenPid, "SIGTERM");
      } catch {
        // the follow-up is gone
      }
      return;
    }
    if (ended || stopping) return;
    stopping = true;
    if (timer) clearInterval(timer);
    let done = false;
    const stopped = () => {
      if (done || ended) return;
      done = true;
      stopAgent();
      end({ state: "stopped", exit: null, signal: "SIGTERM" });
    };
    if (!(launcher.pid && launching)) return stopped();
    // The opener first: its trap revokes a launcher it wrote that hasn't run; then
    // whatever claim or record showed in the race.
    const wait = setTimeout(stopped, OPENER_EXIT_MS);
    launcher.once("exit", () => {
      clearTimeout(wait);
      stopped();
    });
    try {
      process.kill(-launcher.pid, "SIGTERM");
    } catch {
      // gone
    }
  });
  const configDir = record.configDir || join(env.HOME || homedir(), ".claude");
  let launching = true;
  let machine: import("../config/machine.ts").Machine | null = null;
  if (record.role)
    try {
      machine = machineMod().loadMachineConfig({ env });
    } catch (e) {
      launching = false;
      return fail(`job: ${record.session} didn't start: ${e instanceof Error ? e.message : String(e)}`);
    }
  const line = tabLine({
    loops: join(HERE, ".."),
    cwd,
    id,
    session: record.session,
    label: record.label,
    model: record.model || DEFAULT_MODEL,
    jobs: dir,
    sessions,
    configDir,
    machineConfig: env.RISA_MACHINE_CONFIG,
    role: record.role,
    machine,
  });
  const launcher = spawn(
    "bash",
    [
      join(HERE, "..", "sessions", "open-session.sh"),
      "--command",
      line,
      "--title",
      record.session,
      "--session",
      record.session,
      "--background",
    ],
    {
      cwd,
      detached: true,
      stdio: ["ignore", log, log],
      env: { ...env, RISA_JOB_ID: id, RISA_JOBS_DIR: dir, RISA_SESSIONS_DIR: sessions },
    },
  );
  writeRecord(dir, { ...readRecord(dir, id), pid: launcher.pid ?? null });
  launcher.on("error", (e: Error) => {
    launching = false;
    if (!stopping) fail(`job: ${record.session} didn't start: ${e.message}`);
  });
  /** The result, once its file is there: the log, the session stopped, done. */
  const result = () => {
    const file = resultPath(dir, id);
    if (!existsSync(file)) return false;
    let text;
    try {
      text = String(JSON.parse(readFileSync(file, "utf8")).text ?? "");
    } catch {
      return false;
    }
    if (timer) clearInterval(timer);
    say(text.replace(/\n$/, ""));
    stopAgent(CLEAN_END_WAIT);
    const failed = isFailedResult(text);
    end({ state: failed ? "failed" : "done", exit: failed ? 1 : 0, signal: null });
    return true;
  };
  launcher.on("exit", (code: number | null) => {
    launching = false;
    if (ended || stopping) return;
    // A codex-run that failed at once (no such CLI, a refused flag) ends before the opener
    // sees it up, its result saying why.
    if (code !== 0 && result()) return;
    if (code !== 0)
      return fail(`job: ${record.session} didn't open in a tab (open-session.sh exited ${code})`);
    const opened = Date.now();
    const graceMs = Number(env.RISA_JOB_START_GRACE_MS);
    const grace =
      env.RISA_JOB_START_GRACE_MS && Number.isFinite(graceMs) && graceMs >= 0
        ? graceMs
        : sessionsMod().START_CONFIRM_MS;
    const check = () => {
      if (ended || stopping || result()) return;
      const { pendingPid, readRecord: readSession, recordLive } = sessionsMod();
      const s = readSession(sessions, record.session) as any;
      if (s && recordLive(s)) return;
      // Still starting: a live wrapper holds the claim (each of its steps is bounded), or
      // the start grace hasn't run out with no record yet.
      if (pendingPid(sessions, record.session)) return;
      if (!s && Date.now() - opened < grace) return;
      if (result()) return;
      fail(`job: ${record.session} ended with no result (no message opening "${resultLine(id)}")`);
    };
    timer = setInterval(check, poll);
    check();
  });
}

/** Writes TEXT as job ID's result file in DIR, atomically; returns the file. */
function writeResult(dir: string, id: string, text: string, now = Date.now()) {
  const file = resultPath(dir, id);
  const tmp = join(dir, `.${id}.result.json.${process.pid}.tmp`);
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
export function codexResult(id: string, jobs: string, why?: string, said?: string) {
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

/** The backlog queue's folder in a main checkout's `.loops`: matches backlog-queue.ts queueDir. */
const BACKLOG_QUEUE = ".backlog-queue";

/**
 * The folders JOB's sandboxed run writes outside its cwd, read from the job's cwd: for a
 * planner the main checkout's `.loops` (its asks and plan worktree) and `.git` (it commits
 * and lands its plan branch), for any other role `.loops/.lander` (a review's verdict takes
 * the topic's lock there) and `.loops/.backlog-queue` (a `risa backlog add` or `report`
 * queues there while the hub is down). None, with a line in the job's log, when no main
 * checkout is found. What each could get run outside the sandbox: a planner, a hook or
 * config it writes in `.git`, or a job record's follow-up in `.loops/.jobs` (job.ts
 * finishJob runs it with bash); a review, nothing: `.lander` holds locks, markers and job
 * ids only, and the queue entry files, locks, ids and marks, its drain running each entry
 * through the backlog commands, never as shell. Both also write the outbox under Risa's
 * home (agent-cli.ts outboxFolder), never the installed releases beside it.
 */
const writableFor = (job: JobRecord, jobs: string) => {
  const main = mainCheckout(job.cwd);
  if (!main) {
    appendFileSync(
      logPath(jobs, job.id),
      `job: no main checkout found from ${job.cwd}: the run can't write its .loops\n`,
    );
    return [];
  }
  const loops = join(main, ".loops");
  return job.role === "planner"
    ? [loops, join(main, ".git")]
    : [join(loops, ".lander"), join(loops, BACKLOG_QUEUE)];
};

/**
 * `codex-run`: job ID's prompt as a one-shot run of its role's CLI (agent-cli.ts oneShot),
 * this process's child in a process group of its own, then its result (codexResult), a
 * failed one with the end of the child's stderr, which also goes on to this step's. A stop
 * signal goes on to the whole group (KILL after CHILD_KILL_MS), so this process always
 * outlives its child and writes the result. Returns the exit code: 1 for a failed result.
 */
export async function codexRun(
  id: string,
  env: Record<string, string | undefined> = process.env,
): Promise<number> {
  const jobs = jobsDir(env, process.cwd());
  const job = readRecord(jobs, id);
  if (job?.kind !== "agent") throw new Error(`no agent job ${id} in ${jobs}`);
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
    // Imported, not required: it imports this module, which is still loading as the script.
    const { agentPrompt }: { agentPrompt: (prompt: string, id: string) => string } = await import(
      tsUrl("./job-agent-prompt.ts")
    );
    const machine = machineMod().loadMachineConfig({ env });
    const lastMessage = lastMessagePath(jobs, id);
    rmSync(lastMessage, { force: true });
    // Codex refuses a missing --add-dir, and a fresh machine has no outbox yet.
    mkdirSync(agentCliMod().outboxFolder(env), { recursive: true });
    // Nor the main checkout's folders, as a backlog queue no add has made yet.
    const writable = writableFor(job, jobs);
    for (const dir of writable) mkdirSync(dir, { recursive: true });
    const [cmd, ...args] = agentCliMod().oneShot({
      ...agentCliMod().agentFor(job.role, machine),
      prompt: agentPrompt(String(job.prompt ?? ""), id),
      cwd: job.cwd,
      sandbox: "workspace-write",
      lastMessage,
      writable,
      env,
      machine,
    });
    if (stopped) return "";
    const child = spawn(cmd, args, {
      cwd: job.cwd,
      env,
      detached: true,
      stdio: ["ignore", "inherit", "pipe"],
    });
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
  const text = codexResult(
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
export function stopHook(
  input: string | Record<string, unknown>,
  env: Record<string, string | undefined> = process.env,
  now = Date.now(),
) {
  const id = env.RISA_JOB_ID;
  const name = env.RISA_SESSION_NAME;
  if (!id || !name || name !== sessionOf(id)) return null;
  const parsed = typeof input === "string" ? JSON.parse(input) : input;
  if (!parsed || typeof parsed !== "object") return null;
  const dir = jobsDir(env, typeof parsed.cwd === "string" && parsed.cwd ? parsed.cwd : process.cwd());
  const job = readRecord(dir, id);
  if (!job || job.kind !== "agent" || job.session !== name) return null;
  if (env.RISA_SESSIONS_DIR) {
    const s = sessionsMod().readRecord(env.RISA_SESSIONS_DIR, name) as any;
    if (!s || s.kind !== "side") return null;
    const sid = parsed.session_id;
    if (typeof sid === "string" && sid && s.sessionId && sid !== s.sessionId) return null;
  }
  const text = parsed.last_assistant_message;
  if (!isResult(text, id)) return null;
  return writeResult(dir, id, text, now);
}

/** Whether this module is the script node runs (through any symlink), as shared/is-main.mjs reads it. */
const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

if (isMain()) {
  const [cmd, id] = process.argv.slice(2);
  if (cmd === "stop-hook") {
    // The hook can never hurt a session: exit 0 on any error.
    try {
      stopHook(readFileSync(0, "utf8"));
    } catch {
      /* swallowed */
    }
    process.exit(0);
  }
  if (cmd === "codex-run" && id) {
    codexRun(id).then(
      (code) => process.exit(code),
      (e) => {
        console.error(`job-agent: ${e instanceof Error ? e.message : String(e)}`);
        process.exit(1);
      },
    );
  } else {
    console.error("usage: job-agent.ts stop-hook | codex-run <id>");
    process.exit(1);
  }
}
