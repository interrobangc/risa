// Agent jobs (RISA-1202): side work that needs an agent, run as a side session
// (`side-<job id>`, kind `side`) in a terminal tab with Remote Control (RISA-1926: the user
// sees and can steer it), under a job's runner, so a hand-off doesn't cut it off and the
// next session under the same owner re-attaches with `risa job wait`. `job.mjs` owns the
// records; this module reads and writes them through its reader and writer.
//
//   risa job agent [--label L] [--model M] [--planner card|prd] [--then "<cmd>"] -- "<prompt>"
//       writes a record of kind `agent` (session side-<id>, model, default opus, or the
//       planner kind's (PLANNER_MODELS: card opus, prd fable; --model wins), the
//       prompt, configDir: the caller's CLAUDE_CONFIG_DIR, null for the default) and
//       starts its runner as `start` does; prints the id. Refused, one line, where no
//       terminal tab can open (host.mjs canOpenTabs: iTerm2, else tmux). The machine
//       config's `headless` has no say: a `side` there is ignored.
//   node job-agent.mjs stop-hook
//       the side session's Stop hook (host.mjs sessionSettings adds it for the kind side):
//       writes `<jobs dir>/<RISA_JOB_ID>.result.json` ({ at, text }, atomically) when
//       RISA_SESSION_NAME is that job's session and the turn's message opens with
//       `Job result: <id>` alone on its first line; else nothing. Never fails the hook.
//   node job-agent.mjs prompt <jobs dir> <id>
//       prints job ID's prompt with its addendum (agentPrompt): the tab's command line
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
// and at the session's record (sessions.mjs isLive). The result: its text appended to
// the log, the session ended (`end-session.sh`, which stops a headless record through
// headless.mjs), state done, exit 0, or failed, exit 1, when its second line is a
// failedLine (the context watch's past its hard limit, context.mjs: a side never rotates,
// RISA-1928). The session ending first, or a failed launch: one line, state failed, exit 1.
//
// The start (RISA-2171): once the opener returns 0 the side session counts alive while a
// live wrapper holds its start claim (sessions.mjs pendingPid: session.sh's steps are each
// bounded), and for the start grace (RISA_JOB_START_GRACE_MS, else sessions.mjs's
// START_CONFIRM_MS) with no record yet; past it, no live record and no result is "ended with
// no result". Every end (RISA-2178: no result, a launcher failure, SIGTERM, a spawn error,
// the result itself) stops the side session whatever its stage (stopSide); a TERM while the
// opener still waits ends the opener first (its trap revokes an unrun launcher). This is
// the job ending its own agent: the opener's never-signal rule is the opener's.
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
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
} from "./job.mjs";

// machine.mjs and sessions.mjs (and what they import) load only when a function here
// needs them: job.mjs imports this module, and the tick (dispatch/job-tick.mjs) runs where only
// the job modules are copied (dispatch-fixture.mjs).
const require = createRequire(import.meta.url);
/** @returns {typeof import("../machine.mjs")} */
const machineMod = () => require("../machine.mjs");
/** @returns {typeof import("../sessions/sessions.mjs")} */
const sessionsMod = () => require("../sessions/sessions.mjs");
/** @returns {typeof import("../host.mjs")} */
const hostMod = () => require("../host.mjs");

// A side session's stop, step by step; all of it (about 9 s) fits inside `risa job stop`'s
// grace (job.mjs RISA_JOB_KILL_GRACE, 10 s), so the runner is never killed halfway.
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

const HERE = dirname(fileURLToPath(import.meta.url));
export const AGENT_USAGE =
  'usage: risa job agent [--label L] [--model M] [--planner card|prd] [--then "<cmd>"] -- "<prompt>"';
/** The model an agent job runs on unless told otherwise. */
export const DEFAULT_MODEL = "opus";
/** The model `--planner <kind>` gives (RISA-1825): both on Opus (a PRD planner on Fable only for a `design-fable` row, through `plan`). */
export const PLANNER_MODELS = Object.freeze({ card: "opus", prd: "opus" });
/** The refusal where no terminal tab can open. @param {string} where host.mjs tabsHost's */
export const noTabLine = (where) =>
  `side agents open in a terminal tab, and none can open here (iTerm2, else tmux; ${where}): use a subagent`;

// ---- pure ----------------------------------------------------------------------

/** The first line an agent job's final message opens with. @param {string} id */
export const resultLine = (id) => `Job result: ${id}`;

/**
 * The prompt the side session gets: PROMPT, then the addendum on how its result is read.
 * @param {string} prompt @param {string} id
 */
export const agentPrompt = (prompt, id) =>
  `${prompt.trimEnd()}

---
You run as a side job (${id}) in a tab of your own: work on your own, and expect no answer to a question you ask here. Never call the EnterWorktree tool and never run a bare \`cd\` (either can hang this session, RISA-1830): when the work is in another folder (a worktree the prompt names), start every Bash command with \`cd <that folder> && \`, and give Read, Edit and Write absolute paths. When the work is done, open your final message with this line alone on the first line:

${resultLine(id)}

That message, all of it, is the job's result: put in it what the one who started the job needs.`;

/** A result's second line that fails the job, saying why (the context watch's past its hard limit). @param {string} why */
export const failedLine = (why) => `Job failed: ${why}`;

/** Whether result TEXT fails its job: its second line (trimmed) is a failedLine. @param {string} text */
export const isFailedResult = (text) => /^Job failed:/.test((text.split("\n")[1] ?? "").trim());

/**
 * Whether TEXT is job ID's result: its first line (trimmed) is `Job result: <id>`.
 * @param {unknown} text @param {string} id
 */
export function isResult(text, id) {
  if (typeof text !== "string" || !id) return false;
  return text.split("\n")[0].trim() === resultLine(id);
}

/** The session name of job ID. @param {string} id */
export const sessionOf = (id) => `side-${id}`;

/** The result file of job ID. @param {string} dir @param {string} id */
export const resultPath = (dir, id) => join(dir, `${id}.result.json`);

/** The longest outside name a side session's label gives. */
export const OUTSIDE_NAME_MAX = 60;

/**
 * The name a side session goes by to the outside (its Remote Control name, which
 * session.sh qualifies with the project): LABEL on one line, trimmed to
 * OUTSIDE_NAME_MAX, else SESSION (RISA-2206). Pure.
 * @param {string | undefined} label @param {string} session
 */
export function outsideName(label, session) {
  const one = String(label ?? "")
    .replace(/\p{Cc}+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return one ? one.slice(0, OUTSIDE_NAME_MAX).trimEnd() : session;
}

/** S quoted for sh. @param {string} s */
const sq = (s) => `'${s.replace(/'/g, "'\\''")}'`;

/**
 * The command line a side session's tab runs: from the job's cwd, session.sh with the
 * job's environment, the prompt read from the record (`job-agent.mjs prompt`). A tab
 * starts from the terminal's environment, not the caller's, so the caller's
 * RISA_MACHINE_CONFIG goes along when it is set, an empty one too (machineConfig
 * undefined: unset, left out). The session goes by its label to the outside
 * (outsideName); session.sh's name stays SESSION. Pure.
 * @param {{ loops: string, cwd: string, id: string, session: string, label?: string, model: string, jobs: string, sessions: string, configDir: string, machineConfig?: string }} o
 */
export function tabLine({ loops, cwd, id, session, label, model, jobs, sessions, configDir, machineConfig }) {
  /** @type {Record<string, string>} */
  const vars = {
    RISA_JOB_ID: id,
    RISA_JOBS_DIR: jobs,
    RISA_SESSIONS_DIR: sessions,
    RISA_CLAUDE_CONFIG_DIR: configDir,
  };
  if (machineConfig !== undefined) vars.RISA_MACHINE_CONFIG = machineConfig;
  const env = Object.entries(vars).map(([k, v]) => `${k}=${sq(v)}`);
  const prompt = `"$(node ${sq(join(loops, "dispatch", "job-agent.mjs"))} prompt ${sq(jobs)} ${sq(id)})"`;
  return [
    `cd ${sq(cwd)} &&`,
    "env",
    ...env,
    "bash",
    sq(join(loops, "sessions", "session.sh")),
    sq(session),
    "--kind side --",
    `--model ${sq(model)}`,
    `--remote-control ${sq(outsideName(label, session))}`,
    prompt,
  ].join(" ");
}

/**
 * A new agent record, before its runner starts.
 * @param {{ id: string, label: string, prompt: string, model: string, configDir: string | null, cwd: string, owner: string, now: Date, then?: string }} o
 */
export const newAgentRecord = ({ id, label, prompt, model, configDir, cwd, owner, now, then }) => ({
  id,
  kind: "agent",
  label,
  prompt,
  model,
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

/** The session records' folder for a job in CWD. @param {Record<string, string | undefined>} env @param {string} cwd */
export function sessionsDirOf(env, cwd) {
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
 * @param {Record<string, string | undefined>} env @param {string} cwd
 * @returns {(r: any) => boolean}
 */
export function workAlive(env, cwd) {
  /** @type {string | undefined} */
  let dir;
  return (r) => {
    if (r?.kind !== "agent") return groupLive(r?.pid);
    if (!r.session) return false;
    dir ??= sessionsDirOf(env, cwd);
    const { isLive, pendingPid, processOf, readRecord: readSession } = sessionsMod();
    try {
      const s = /** @type {any} */ (readSession(dir, r.session));
      return Boolean((s && isLive(s, processOf(s.pid ?? 0))) || pendingPid(dir, r.session));
    } catch {
      return false;
    }
  };
}

/**
 * `end-session.sh <session>` for an agent record (a headless one's through headless.mjs
 * stop); returns its last line.
 * @param {any} record @param {Record<string, string | undefined>} env
 */
export function stopSession(record, env) {
  const cwd = record.cwd && existsSync(record.cwd) ? record.cwd : process.cwd();
  const r = spawnSync("bash", [join(HERE, "..", "sessions", "end-session.sh"), record.session], {
    cwd,
    env: { ...env, RISA_SESSIONS_DIR: sessionsDirOf(env, cwd) },
    encoding: "utf8",
  });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n").pop() ?? "";
}

const sleep = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Polls OK every 100 ms for up to MS; whether it came true. @param {() => boolean} ok @param {number} ms */
function waitFor(ok, ms) {
  for (const until = Date.now() + ms; ; sleep(100)) {
    if (ok()) return true;
    if (Date.now() >= until) return false;
  }
}

/** Signals PID with SIG, ignoring a gone process. @param {number} pid @param {NodeJS.Signals} sig */
const signal = (pid, sig) => {
  try {
    process.kill(pid, sig);
  } catch {
    // gone
  }
};

/**
 * Whether ps ARGS run NAME's launcher (`bash <sessions>/<name>.<n>.launch`, its pid the
 * `.ran` file's) or, past its exec, `env … session.sh <name>`. Pure.
 * @param {string} args @param {string} name
 */
export function runsLauncher(args, name) {
  const words = (args ?? "").trim().split(/\s+/);
  const base = (words[1] ?? "").split("/").pop() ?? "";
  if (base.startsWith(`${name}.`) && base.endsWith(".launch")) return true;
  return (
    words[0]?.split("/").pop() === "env" &&
    words.some((w, i) => w.endsWith("/session.sh") && words[i + 1] === name)
  );
}

/** The pid in NAME's newest `.ran` file in DIR (the launcher's stamp), or null. @param {string} dir @param {string} name */
function newestRanPid(dir, name) {
  let files;
  try {
    files = readdirSync(dir).filter((f) => f.startsWith(`${name}.`) && f.endsWith(".ran"));
  } catch {
    return null;
  }
  const newest = files
    .map((f) => ({ f, at: statSync(join(dir, f), { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a, b) => b.at - a.at)[0];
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
 * or CLEAN_END_WAIT for a session whose result is in). A
 * start claim held by a live wrapper with no live record: the wrapper, only when its pid
 * runs `session.sh <name>`, else it is left alone; neither: the newest launcher stamp's pid
 * (`.ran`), only while it runs the launcher or `session.sh <name>`. A wrapper or launcher
 * so found gets TERM with every process under it, KILL after TERM_TO_KILL_MS, and then a
 * live record that showed meanwhile (within LATE_RECORD_MS) is ended too.
 * @param {any} record the agent job's @param {Record<string, string | undefined>} env
 * @param {string} [endWait]
 * @returns {string[]}
 */
export function stopSide(record, env, endWait = STOP_END_WAIT) {
  const name = record?.session;
  if (!name) return [];
  const cwd = record.cwd && existsSync(record.cwd) ? record.cwd : process.cwd();
  const dir = sessionsDirOf(env, cwd);
  const S = sessionsMod();
  const liveRecord = () => {
    try {
      const s = /** @type {any} */ (S.readRecord(dir, name));
      return Boolean(s && S.isLive(s, S.processOf(s.pid ?? 0)));
    } catch {
      return false;
    }
  };
  const end = () => stopSession(record, { ...env, RISA_END_WAIT: endWait }) || `ended ${name}`;
  if (liveRecord()) return [end()];
  /** TERM PID and all under it, KILL what is left, then end a record that showed. @param {number} pid @param {string} what */
  const stopTree = (pid, what) => {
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
 * @param {any} job @param {Record<string, string | undefined>} env
 * @returns {{ stopped: string[], openerGone: boolean }}
 */
export function stopLostAgent(job, env) {
  /** @type {string[]} */
  const stopped = [];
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
 * `agent`'s options and prompt, parsed; throws a JobRefusal on a bad one. The model: an
 * explicit `--model`, else `--planner`'s (PLANNER_MODELS), else DEFAULT_MODEL.
 * @param {string[]} args
 * @returns {{ label: string, model: string, then: string, prompt: string }}
 */
export function parseAgentArgs(args) {
  let label = "";
  let model = "";
  let planner = "";
  let then = "";
  let i = 0;
  for (; i < args.length && args[i] !== "--"; i++) {
    if (args[i] === "--label" && i + 1 < args.length) label = args[++i];
    else if (args[i] === "--model" && i + 1 < args.length) model = args[++i];
    else if (args[i] === "--planner" && i + 1 < args.length) {
      planner = args[++i];
      if (!Object.hasOwn(PLANNER_MODELS, planner))
        throw new JobRefusal(`--planner takes card or prd, not ${planner}; ${AGENT_USAGE}`);
    } else if (args[i] === "--then" && i + 1 < args.length) then = args[++i];
    else throw new JobRefusal(unknownOption(args[i], AGENT_USAGE));
  }
  const prompt = args
    .slice(i + 1)
    .join(" ")
    .trim();
  if (i >= args.length || !prompt) throw new JobRefusal(`give a prompt after --; ${AGENT_USAGE}`);
  const kind = /** @type {keyof typeof PLANNER_MODELS} */ (planner);
  return { label, model: model || (planner ? PLANNER_MODELS[kind] : DEFAULT_MODEL), then, prompt };
}

/**
 * `agent`: the record, the detached runner; returns the id.
 * @param {string[]} args @param {Record<string, string | undefined>} env @param {string} cwd
 */
export function startAgent(args, env, cwd) {
  const { label, model, then, prompt } = parseAgentArgs(args);
  // A machine config that doesn't load refuses; its `headless` has no say here (RISA-1926).
  try {
    machineMod().loadMachineConfig({ env });
  } catch (e) {
    throw new JobRefusal(e instanceof Error ? e.message : String(e));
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

/**
 * The runner for an agent record: the launch, then the poll for its result or end.
 * @param {any} record @param {Record<string, string | undefined>} env
 */
export function superviseAgent(record, env) {
  const id = record.id;
  const dir = jobsDir(env, process.cwd());
  const log = openSync(logPath(dir, id), "a");
  const close = () => {
    closeSync(log);
    process.exit(0);
  };
  const say = (/** @type {string} */ line) => writeFileSync(log, `${line}\n`, { flag: "a" });
  writeRecord(dir, { ...record, runnerPid: process.pid, runnerCmd: runnerCmdOf(id) });
  const cwd = record.cwd && existsSync(record.cwd) ? record.cwd : process.cwd();
  const sessions = sessionsDirOf(env, cwd);
  const poll = Math.max(1, Number(env.RISA_JOB_POLL_MS) || 1000);
  let ended = false;
  let stopping = false;
  /** @type {number | null | undefined} */ let thenPid = null;
  /** @type {NodeJS.Timeout | undefined} */ let timer;
  const end = (/** @type {object} */ result) => {
    if (ended) return;
    ended = true;
    if (timer) clearInterval(timer);
    thenPid = finishJob(id, env, dir, log, result, close);
  };
  /** The side session stopped, whatever its stage, each thing stopped logged. @param {string} [endWait] */
  const stopAgent = (endWait) => {
    for (const line of stopSide(record, env, endWait)) say(`--- ${line}`);
  };
  /** A failed end: its line, the side session stopped, state failed. @param {string} line */
  const fail = (line) => {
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
  launcher.on("error", (e) => {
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
  launcher.on("exit", (code) => {
    launching = false;
    if (ended || stopping) return;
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
      const { isLive, pendingPid, processOf, readRecord: readSession } = sessionsMod();
      const s = /** @type {any} */ (readSession(sessions, record.session));
      if (s && isLive(s, processOf(s.pid ?? 0))) return;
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

/**
 * The Stop hook: writes the result file for this turn's message when it is the job's
 * session's and opens with the result line. Returns the file written, or null.
 * @param {string | Record<string, unknown>} input the hook's input (JSON text or parsed)
 * @param {Record<string, string | undefined>} env
 */
export function stopHook(input, env = process.env, now = Date.now()) {
  const id = env.RISA_JOB_ID;
  const name = env.RISA_SESSION_NAME;
  if (!id || !name || name !== sessionOf(id)) return null;
  const parsed = typeof input === "string" ? JSON.parse(input) : input;
  if (!parsed || typeof parsed !== "object") return null;
  const dir = jobsDir(env, typeof parsed.cwd === "string" && parsed.cwd ? parsed.cwd : process.cwd());
  const job = readRecord(dir, id);
  if (!job || job.kind !== "agent" || job.session !== name) return null;
  if (env.RISA_SESSIONS_DIR) {
    const s = /** @type {any} */ (sessionsMod().readRecord(env.RISA_SESSIONS_DIR, name));
    if (!s || s.kind !== "side") return null;
    const sid = parsed.session_id;
    if (typeof sid === "string" && sid && s.sessionId && sid !== s.sessionId) return null;
  }
  const text = parsed.last_assistant_message;
  if (!isResult(text, id)) return null;
  const file = resultPath(dir, id);
  const tmp = join(dir, `.${id}.result.json.${process.pid}.tmp`);
  writeFileSync(tmp, `${JSON.stringify({ at: new Date(now).toISOString(), text }, null, 2)}\n`);
  renameSync(tmp, file);
  return file;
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
  const [cmd] = process.argv.slice(2);
  if (cmd === "stop-hook") {
    // The hook can never hurt a session: exit 0 on any error.
    try {
      stopHook(readFileSync(0, "utf8"));
    } catch {
      /* swallowed */
    }
    process.exit(0);
  }
  if (cmd === "prompt") {
    const [, dir, id] = process.argv.slice(2);
    const job = dir && id ? readRecord(dir, id) : null;
    if (job?.kind !== "agent") {
      console.error(`job-agent: no agent job ${id ?? ""} in ${dir ?? ""}`);
      process.exit(1);
    }
    process.stdout.write(agentPrompt(String(job.prompt ?? ""), /** @type {string} */ (id)));
    process.exitCode = 0;
  } else {
    console.error("usage: job-agent.mjs stop-hook | prompt <jobs dir> <id>");
    process.exit(1);
  }
}
